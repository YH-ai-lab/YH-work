import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {parseMaterialSheetCsv, replaceAllMaterialLogs} from '../lib/material-sheet-import.mjs';

const SAMPLE_CSV = `日期,,,,,,,,长,短,,,
2026-07-01,客户A口播2条,客户B混剪3条,,,,,,2,3,,,
2026-07-02,请假,,,,,,,,,,,
2026-08-01,,,,,,,,2,3,5.8,/250*1000,23.2
日期,项目,数量,类型,基数,,,,,,,,
2026-09-01,客户A,2,口播,1.4,2.8,,,,,,,
,客户B,1,混剪,1,1,,,,,,,
2026-10-01,,,,,3.8,15.2,,,,,,
2026-10-13,客户C,2,口播,,0,,,,,,,
2026-11-06,客户D,2,口播,1.4,B段,,,,,,,
2026-12-06,客户E口播5条,客户F混剪3条,,,,,,,,,,
2026-07-27,示例客户M混剪2条,,,,,,长,短,,,,
2026-07-28,客户X混剪3条,,,,,,0,3,,,,
2026-08-01,,,,,,,0,3,3,,,
日期,项目,数量,类型,基数,,,,,,,,
2026-10-02,木野全屋定制,2,口播,1.4,2.8,,,,,,,
`;

test('material sheet CSV parser handles legacy/standard/memo rows and sheet API supports immediate confirm & batch save', async () => {
  const parsed = parseMaterialSheetCsv(SAMPLE_CSV);
  const sums = {};
  for (const r of parsed) {
    sums[r.editorName] ??= {};
    sums[r.editorName][r.month] = Math.round(((sums[r.editorName][r.month] || 0) + r.points) * 100) / 100;
  }
  assert.equal(sums['剪辑师A']['2026-07'], 5.8);
  assert.equal(sums['剪辑师A']['2026-09'], 3.8);
  assert.equal(sums['剪辑师A']['2026-10'], 0);
  assert.equal(sums['剪辑师A']['2026-11'], 2.8);
  assert.equal(sums['剪辑师A']['2026-12'], 0);
  assert.equal(sums['剪辑师B']['2026-07'], 3);
  assert.equal(sums['剪辑师B']['2026-10'], 2.8);

  const dir = mkdtempSync(join(tmpdir(), 'zl-sheet-'));
  const dbPath = join(dir, 'sheet.db');
  const DB = openDatabase(dbPath);
  let server;
  try {
    const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
    initial.people.push(
      {id: 'ed-1', name: '剪辑师A', role: '剪辑'},
      {id: 'ed-2', name: '剪辑师B', role: '剪辑'}
    );
    initial.clients.push({id: 'cli-muye', name: '木野全屋定制', stage: '已成交', price: 3800, rebateRate: 0});
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initial), 1, new Date().toISOString());

    DB.sql.prepare(
      `INSERT INTO workspace_production_logs(id,work_date,month,editor_id,client_id,script_id,project_name,task_type,quantity,weight,points,counts_delivery,status,created_at,updated_at)
       VALUES('old-log','2026-11-01','2026-11','ed-1','','','旧记录','口播',5,1.4,7,0,'待核对','2026-11-01','2026-11-01')`
    ).run();

    const imported = replaceAllMaterialLogs(DB, SAMPLE_CSV);
    assert.equal(imported.inserted, parsed.length);
    assert.equal(DB.sql.prepare("SELECT COUNT(*) as c FROM workspace_production_logs WHERE id='old-log'").get().c, 0);
    assert.equal(DB.sql.prepare("SELECT COUNT(*) as c FROM workspace_production_logs WHERE status<>'已确认'").get().c, 0);

    const staffPass = 'SheetPass#2026';
    setFinanceAccount(DB, 'editor1', '剪辑师A', 'staff', staffPass, {personId: 'ed-1'});

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const {port} = probe.address();
    await new Promise(r => probe.close(r));
    const origin = 'http://127.0.0.1:' + port;
    server = createWorkspaceServer({DB, origin});
    await new Promise(r => server.listen(port, '127.0.0.1', r));

    const postWs = (path, payload, cookie) => fetch(origin + path, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
      body: JSON.stringify(payload),
    });
    const loginRes = await fetch(origin + '/api/finance/login', {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'editor1', password: staffPass}),
    });
    const editorCookie = loginRes.headers.get('set-cookie').split(';')[0];

    const sepRes = await (await fetch(origin + '/api/production/logs?month=2026-09', {headers: {Cookie: editorCookie}})).json();
    assert.equal(sepRes.rules.editorPointsTarget, 250);
    const octRes = await (await fetch(origin + '/api/production/logs?month=2026-10', {headers: {Cookie: editorCookie}})).json();
    assert.equal(octRes.rules.editorPointsTarget, 200);

    const batchRes = await postWs('/api/production/logs', {
      action: 'batch_save_sheet',
      items: [{clientTempId: 'tmp-1', workDate: '2026-12-03', projectName: '木野全屋定制', quantity: 2, taskType: '口播', seqNo: 1}],
    }, editorCookie);
    assert.equal(batchRes.status, 200);
    const batchData = await batchRes.json();
    assert.equal(batchData.saved.length, 1);
    assert.equal(batchData.saved[0].weight, 1.4);
    assert.equal(batchData.saved[0].points, 2.8);

    const newId = batchData.saved[0].id;
    const updRes = await postWs('/api/production/logs', {
      action: 'batch_save_sheet',
      items: [{id: newId, workDate: '2026-12-03', projectName: '木野全屋定制', quantity: 3, taskType: '口播', weight: 1.4, seqNo: 1}],
    }, editorCookie);
    assert.equal(updRes.status, 200);
    assert.equal((await updRes.json()).saved[0].points, 4.2);

    const delRes = await postWs('/api/production/logs', {
      action: 'batch_save_sheet',
      deletedIds: [newId],
      items: [],
    }, editorCookie);
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).deletedCount, 1);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
