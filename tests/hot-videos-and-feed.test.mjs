import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';

test('hot videos CRUD/import, script folder maximum freedom, and attendance leave team notifications + privacy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-hv-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server;
  try {
    const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initial), 5, new Date().toISOString());

    setFinanceAccount(DB, 'editor', '管理员', 'editor', 'EditorPass#2026', {personId: 'test-ops'});
    setFinanceAccount(DB, 'sales-user', '测试销售', 'staff', 'SalesPass#2026', {personId: 'test-sales', minPasswordLength: 8});
    setFinanceAccount(DB, 'editor-user', '测试剪辑', 'staff', 'ClipPass#2026', {personId: 'test-editor', minPasswordLength: 8});
    setFinanceAccount(DB, 'viewer-user', '只读账号', 'viewer', 'ViewerPass#2026', {minPasswordLength: 8});

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const {port} = probe.address();
    await new Promise(r => probe.close(r));
    const origin = 'http://127.0.0.1:' + port;
    server = createWorkspaceServer({DB, origin});
    await new Promise(r => server.listen(port, '127.0.0.1', r));

    const get = (path, cookie = '') => fetch(origin + path, {headers: {Cookie: cookie}});
    const postWs = (path, payload, cookie = '') => fetch(origin + path, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
      body: JSON.stringify(payload),
    });
    const login = async (username, password) => {
      const res = await fetch(origin + '/api/finance/login', {
        method: 'POST',
        headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
        body: JSON.stringify({username, password}),
      });
      assert.equal(res.status, 200);
      return res.headers.get('set-cookie').split(';')[0];
    };

    const editorCookie = await login('editor', 'EditorPass#2026');
    const salesCookie = await login('sales-user', 'SalesPass#2026');
    const clipCookie = await login('editor-user', 'ClipPass#2026');
    const viewerCookie = await login('viewer-user', 'ViewerPass#2026');

    // 1. Hot Videos: XSS link rejected, Douyin share text extracted, duplicate rejected, batch import (TSV + CSV)
    const badRes = await postWs('/api/production/hot-videos', {
      action: 'save',
      videoUrl: 'javascript:alert(1)',
    }, salesCookie);
    assert.equal(badRes.status, 400);

    const shareRes = await postWs('/api/production/hot-videos', {
      action: 'save',
      videoUrl: '4.12 gBt:/ 08/19 【测试首月客户】全屋定制避坑指南 #装修干货 https://v.douyin.com/iRNxyz12/ 复制此链接，打开Dou音搜索，直接观看视频！',
      clientName: '测试首月客户',
      tier: '高端',
      videoType: '口播',
      perfTags: ['高消耗', '高转化'],
      note: '单日消耗 8500 元，表单成本 32 元',
    }, salesCookie);
    assert.equal(shareRes.status, 201);
    const {video: v1} = await shareRes.json();
    assert.equal(v1.videoUrl, 'https://v.douyin.com/iRNxyz12/');
    assert.equal(v1.title, '【测试首月客户】全屋定制避坑指南');
    assert.equal(v1.industry, '仅用于服务器验收'); // auto-filled from fixture client

    // Duplicate URL rejected
    const dupRes = await postWs('/api/production/hot-videos', {
      action: 'save',
      videoUrl: 'https://v.douyin.com/iRNxyz12',
    }, salesCookie);
    assert.equal(dupRes.status, 409);

    // Viewer blocked from write
    assert.equal((await postWs('/api/production/hot-videos', {
      action: 'save',
      videoUrl: 'https://v.douyin.com/viewer99/',
    }, viewerCookie)).status, 403);

    // Batch import TSV (including 1 duplicate & 1 new)
    const tsvImport = await postWs('/api/production/hot-videos', {
      action: 'batch_import',
      text: [
        '客户姓名\t视频链接\t行业\t档次\t视频类型\t标签\t备注',
        '测试已成交客户\thttps://v.douyin.com/iRNxyz12/\t餐饮美食\t高端\t口播\t高消耗\t重复链接',
        '外部意向客户\thttps://v.douyin.com/newcase99/\t医疗服务\t中端\t情景剧\t高互动,自然流爆款\t互动率 8.2%',
      ].join('\n'),
    }, clipCookie);
    assert.equal(tsvImport.status, 201);
    const tsvBody = await tsvImport.json();
    assert.equal(tsvBody.created, 1);
    assert.equal(tsvBody.skippedDuplicates, 1);

    // CSV upload import
    const csvB64 = Buffer.from('客户,链接,备注\n新客A,https://v.douyin.com/csv01/,日耗4200\n', 'utf8').toString('base64');
    const csvImport = await postWs('/api/production/hot-videos', {
      action: 'batch_import',
      fileBase64: csvB64,
      format: 'csv',
      defaultIndustry: '家居生活',
    }, salesCookie);
    assert.equal(csvImport.status, 201);
    assert.equal((await csvImport.json()).created, 1);

    const hvList = await (await get('/api/production/hot-videos', salesCookie)).json();
    assert.equal(hvList.videos.length, 3);

    // Inline field update + custom drag reorder
    const inlineUpd = await postWs('/api/production/hot-videos', {
      action: 'save',
      id: v1.id,
      note: '更新后消耗 1.2w',
      tier: '中端',
    }, salesCookie);
    assert.equal(inlineUpd.status, 200);
    assert.equal((await inlineUpd.json()).video.note, '更新后消耗 1.2w');

    const reversedIds = [...hvList.videos].reverse().map(x => x.id);
    assert.equal((await postWs('/api/production/hot-videos', {
      action: 'reorder',
      orderedIds: reversedIds,
    }, salesCookie)).status, 200);
    const hvReordered = await (await get('/api/production/hot-videos', salesCookie)).json();
    assert.deepEqual(hvReordered.videos.map(x => x.id), reversedIds);

    // Batch delete 1
    assert.equal((await postWs('/api/production/hot-videos', {
      action: 'batch_delete',
      ids: [v1.id],
    }, salesCookie)).status, 200);
    assert.equal((await (await get('/api/production/hot-videos', salesCookie)).json()).videos.length, 2);

    // 2. Script Library Maximum Freedom
    const folderCreate = await postWs('/api/production/scripts', {
      action: 'folder_create',
      name: '样片灵感库',
    }, salesCookie);
    assert.equal(folderCreate.status, 201);

    const sNew = await postWs('/api/production/scripts', {
      action: 'save',
      clientId: '',
      projectName: '样片灵感库',
      title: '开篇三秒钩子文案',
      scriptBody: '如果你也在装修避坑...',
    }, salesCookie);
    assert.equal(sNew.status, 201);
    const {id: scriptId} = await sNew.json();

    const batchMonthRes = await postWs('/api/production/scripts', {
      action: 'batch_set_month',
      ids: [scriptId],
      batchLabel: '2026-10',
    }, salesCookie);
    assert.equal(batchMonthRes.status, 200);
    assert.equal((await batchMonthRes.json()).updated, 1);
    const updatedRow = DB.sql.prepare('SELECT batch_label FROM workspace_scripts WHERE id=?').get(scriptId);
    assert.equal(updatedRow.batch_label, '2026-10');

    // Seed a confirmed production log pointing at scriptId -> deleting script must SUCCEED (no 409 lock) and keep log points!
    DB.sql.prepare(
      `INSERT INTO workspace_production_logs(id,work_date,month,editor_id,client_id,script_id,project_name,task_type,quantity,weight,points,counts_delivery,status,created_at,updated_at)
       VALUES('log-confirmed-1','2026-12-01','2026-12','test-editor','','${scriptId}','样片灵感库','真人口播',2,1.4,2.8,1,'已确认','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')`
    ).run();

    const sDel = await postWs('/api/production/scripts', {action: 'delete', id: scriptId}, salesCookie);
    assert.equal(sDel.status, 200);
    const keptLog = DB.sql.prepare("SELECT points, script_id FROM workspace_production_logs WHERE id='log-confirmed-1'").get();
    assert.equal(keptLog.points, 2.8);
    assert.equal(keptLog.script_id, '');

    // Delete CRM folder in scripts library -> hides folder in scripts summary, NEVER touches CRM client!
    const crmFolderDel = await postWs('/api/production/scripts', {
      action: 'folder_delete',
      clientId: 'test-new',
    }, salesCookie);
    assert.equal(crmFolderDel.status, 200);

    const scSumAfterDel = await (await get('/api/production/scripts?summaryOnly=1', salesCookie)).json();
    assert.ok(!scSumAfterDel.folders.some(f => f.clientId === 'test-new'));
    assert.ok(scSumAfterDel.hiddenClients.some(h => h.clientId === 'test-new'));
    const crmAfterFolderDel = await (await get('/api/state', salesCookie)).json();
    assert.ok(crmAfterFolderDel.state.clients.some(c => c.id === 'test-new' && !c.deletedAt));

    // Restore hidden CRM client folder
    assert.equal((await postWs('/api/production/scripts', {
      action: 'folder_create',
      clientId: 'test-new',
    }, salesCookie)).status, 201);

    // 3. Attendance Leave Team Notifications + Privacy
    const attCreate = await postWs('/api/attendance', {
      workDate: '2026-12-05',
      personId: 'test-sales',
      kind: '事假',
      slot: '全天',
      note: '个人私事处理',
    }, salesCookie);
    assert.equal(attCreate.status, 201);
    const {record: attRec} = await attCreate.json();

    // Manager receives notification WITH note; colleague receives notification WITHOUT note; actor does not receive duplicate
    const mgrNotifs = await (await get('/api/notifications?tab=all', editorCookie)).json();
    const mgrAttNotif = mgrNotifs.items.find(n => n.targetType === 'calendar' && n.targetId === '2026-12-05');
    assert.ok(mgrAttNotif);
    assert.match(mgrAttNotif.body, /个人私事处理/);

    const colNotifs = await (await get('/api/notifications?tab=all', clipCookie)).json();
    const colAttNotif = colNotifs.items.find(n => n.targetType === 'calendar' && n.targetId === '2026-12-05');
    assert.ok(colAttNotif);
    assert.doesNotMatch(colAttNotif.body, /个人私事处理/);

    const selfNotifs = await (await get('/api/notifications?tab=all', salesCookie)).json();
    assert.ok(!selfNotifs.items.some(n => n.targetType === 'calendar' && n.targetId === '2026-12-05'));

    // Colleague GET /api/attendance hides note on sales leave, admin sees note
    const colAttList = await (await get('/api/attendance?month=2026-12', clipCookie)).json();
    assert.equal(colAttList.records.find(r => r.id === attRec.id).note, '');
    const mgrAttList = await (await get('/api/attendance?month=2026-12', editorCookie)).json();
    assert.equal(mgrAttList.records.find(r => r.id === attRec.id).note, '个人私事处理');

    // Admin adds 其他扣款 -> notifies ONLY target employee + admin, NOT colleague
    const dedRes = await postWs('/api/attendance', {
      workDate: '2026-12-06',
      personId: 'test-sales',
      kind: '其他扣款',
      deductOverrideCents: 3000,
      note: '迟到',
    }, editorCookie);
    assert.equal(dedRes.status, 201);
    const salesNotifsAfterDed = await (await get('/api/notifications?tab=all', salesCookie)).json();
    assert.ok(salesNotifsAfterDed.items.some(n => n.title.includes('考勤扣款登记')));
    const colNotifsAfterDed = await (await get('/api/notifications?tab=all', clipCookie)).json();
    assert.ok(!colNotifsAfterDed.items.some(n => n.title.includes('考勤扣款登记')));

    // Deleting leave record revokes its unread notification
    assert.equal((await postWs('/api/attendance/delete', {id: attRec.id}, salesCookie)).status, 200);
    const colNotifsAfterDel = await (await get('/api/notifications?tab=all', clipCookie)).json();
    assert.ok(!colNotifsAfterDel.items.some(n => n.targetType === 'calendar' && n.targetId === '2026-12-05'));

    // 4. Scripts isEdited + actionNotes + per-month seqNo & Production Logs toggle_complete
    const scCreate1 = await postWs('/api/production/scripts', {
      action: 'save',
      clientId: 'test-new',
      projectName: '新签客户A',
      batchLabel: '2026-09',
      tags: '口播',
      scriptBody: '九月第一条口播文案',
      actionNotes: '第一条剪辑备注',
    }, clipCookie);
    assert.equal(scCreate1.status, 201);
    const {id: scId1} = await scCreate1.json();

    const scCreate2 = await postWs('/api/production/scripts', {
      action: 'save',
      clientId: 'test-new',
      projectName: '新签客户A',
      batchLabel: '2026-09',
      tags: '混剪',
      scriptBody: '九月第二条口播文案',
      actionNotes: '',
    }, clipCookie);
    assert.equal(scCreate2.status, 201);
    const {id: scId2} = await scCreate2.json();

    // Mark first script as clipped (isEdited: true)
    const clipRes = await postWs('/api/production/scripts', {
      action: 'update_meta',
      id: scId1,
      isEdited: true,
    }, clipCookie);
    assert.equal(clipRes.status, 200);
    const clipJson = await clipRes.json();
    assert.equal(clipJson.isEdited, true);

    // Edit scriptBody & actionNotes via save -> preserves isEdited = true and sequential seqNo (1, 2)
    assert.equal((await postWs('/api/production/scripts', {
      action: 'save',
      id: scId1,
      clientId: 'test-new',
      projectName: '新签客户A',
      batchLabel: '2026-09',
      tags: '口播',
      scriptBody: '九月第一条口播文案（微调）',
      actionNotes: '已补拍门店空镜',
    }, clipCookie)).status, 200);

    const scDetail = await (await get('/api/production/scripts?clientId=test-new', clipCookie)).json();
    const septScripts = scDetail.scripts.filter(s => s.batchLabel === '2026-09').sort((a, b) => a.seqNo - b.seqNo);
    assert.equal(septScripts.length, 2);
    assert.equal(septScripts[0].id, scId1);
    assert.equal(septScripts[0].seqNo, 1);
    assert.equal(septScripts[0].isEdited, true);
    assert.equal(septScripts[0].actionNotes, '已补拍门店空镜');
    assert.equal(septScripts[1].id, scId2);
    assert.equal(septScripts[1].seqNo, 2);
    assert.equal(septScripts[1].isEdited, false);

    // Production sheet: save row -> toggle_complete -> subsequent batch_save_sheet preserves isCompleted
    const sheetSave1 = await postWs('/api/production/logs', {
      action: 'batch_save_sheet',
      editorId: 'test-clip',
      items: [{
        clientTempId: 'new:1',
        workDate: '2026-12-03',
        editorId: 'test-clip',
        projectName: '川洋家居',
        taskType: '口播',
        quantity: 2,
        weight: 1.4,
        seqNo: 1,
      }],
    }, clipCookie);
    assert.equal(sheetSave1.status, 200);
    const {saved: savedLogs} = await sheetSave1.json();
    const logId1 = savedLogs[0].id;

    const togRes = await postWs('/api/production/logs', {
      action: 'toggle_complete',
      id: logId1,
      isCompleted: true,
    }, clipCookie);
    assert.equal(togRes.status, 200);
    assert.equal((await togRes.json()).isCompleted, true);

    // Update quantity via batch_save_sheet WITHOUT explicit isCompleted -> still preserves isCompleted = true
    assert.equal((await postWs('/api/production/logs', {
      action: 'batch_save_sheet',
      editorId: 'test-clip',
      items: [{
        id: logId1,
        workDate: '2026-12-03',
        editorId: 'test-clip',
        projectName: '川洋家居',
        taskType: '口播',
        quantity: 3,
        weight: 1.4,
        seqNo: 1,
      }],
    }, clipCookie)).status, 200);

    const logsAfter = await (await get('/api/production/logs?month=2026-12', clipCookie)).json();
    const targetLog = logsAfter.logs.find(l => l.id === logId1);
    assert.ok(targetLog);
    assert.equal(targetLog.quantity, 3);
    assert.equal(targetLog.isCompleted, true);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
