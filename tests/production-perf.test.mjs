import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {deflateRawSync} from 'node:zlib';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {
  DEFAULT_COMMISSION_RULES,
  computeMonthlyPayroll,
  resolveShootTier,
  shanghaiToday,
} from '../lib/commission-service.mjs';

function buildMinimalXlsx(sheets) {
  const entries = [];
  const encoder = new TextEncoder();
  const xmlEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const colLetter = idx => String.fromCharCode(65 + idx);

  const wbSheets = sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  entries.push({
    name: 'xl/workbook.xml',
    data: encoder.encode(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/relationships/officeDocument"><sheets>${wbSheets}</sheets></workbook>`),
  });
  const rels = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('');
  entries.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: encoder.encode(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`),
  });
  sheets.forEach((s, i) => {
    const rowXml = s.rows.map((r, rIdx) => {
      const cells = r.cells.map((v, cIdx) => {
        if (v === '' || v === undefined || v === null) return '';
        const ref = `${colLetter(cIdx)}${r.rowNum || (rIdx + 1)}`;
        if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(v)}</t></is></c>`;
      }).join('');
      return `<row r="${r.rowNum || (rIdx + 1)}">${cells}</row>`;
    }).join('');
    entries.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`),
    });
  });

  // Pack minimal stored ZIP
  const parts = [];
  const cds = [];
  let offset = 0;
  for (const e of entries) {
    const nameBytes = encoder.encode(e.name);
    const compressed = deflateRawSync(e.data);
    const lh = Buffer.alloc(30 + nameBytes.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(compressed.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameBytes.length, 26);
    Buffer.from(nameBytes).copy(lh, 30);

    const cd = Buffer.alloc(46 + nameBytes.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(nameBytes.length, 28);
    cd.writeUInt32LE(offset, 42);
    Buffer.from(nameBytes).copy(cd, 46);

    parts.push(lh, compressed);
    cds.push(cd);
    offset += lh.length + compressed.length;
  }
  const cdBuf = Buffer.concat(cds);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}

test('editor piece-rate points, deliveryCount sync, photographer tiers, reserved 0% spend, actor-fee reimbursement linkage, and Nov 2026 import', async () => {
  // 1. Unit checks for photographer tier helper & task normalization
  assert.deepEqual(resolveShootTier(DEFAULT_COMMISSION_RULES, 5), {bonusCents: 0, currentMin: 0, nextMin: 6, nextBonusCents: 30000});
  assert.deepEqual(resolveShootTier(DEFAULT_COMMISSION_RULES, 12), {bonusCents: 100000, currentMin: 12, nextMin: 15, nextBonusCents: 150000});
  assert.deepEqual(resolveShootTier(DEFAULT_COMMISSION_RULES, 21), {bonusCents: 280000, currentMin: 20, nextMin: null, nextBonusCents: null});
  const dir = mkdtempSync(join(tmpdir(), 'zl-prod-'));
  const dbPath = join(dir, 'prod.db');
  const DB = openDatabase(dbPath);
  let server;
  try {
    const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
    initial.people.push(
      {id: 'ed-1', name: '唐宁', role: '剪辑'},
      {id: 'ed-2', name: '陆遥', role: '剪辑'},
      {id: 'ph-1', name: '沈禾', role: '摄影'}
    );
    const today = shanghaiToday();
    const curMonth = today.slice(0, 7);
    // Give test-active 7 distinct filmed batches across 7 distinct clients? Better: create 6 clients & batches for photographer tier 1 (6 -> ¥300)
    for (let i = 1; i <= 6; i++) {
      const cid = `shoot-cli-${i}`;
      initial.clients.push({
        id: cid,
        name: `外拍客户${i}`,
        stage: '已成交',
        owner: 'test-sales',
        opsOwner: 'test-ops',
        price: 3800,
        rebateRate: 0,
        requiresFilming: true,
      });
      initial.batches.push({
        id: `shoot-batch-${i}`,
        client: cid,
        month: curMonth,
        name: `外拍第${i}场`,
        talk: 5,
        mix: 0,
        shootCount: 5,
        date: `${curMonth}-0${Math.min(i, 9)}`,
        slot: '上午',
        owner: 'test-ops',
        shootOwner: 'ph-1',
        status: i === 1 ? '已拍摄' : (i === 2 ? '素材加工' : '已发布'),
        actor: i === 1 ? '需要' : '不需要',
        actorFeeStatus: i === 1 ? '未付' : '无演员费',
        actorFeeCents: i === 1 ? 60000 : 0,
      });
    }
    // Same client second shoot should not double count distinct client count!
    initial.batches.push({
      id: 'shoot-batch-dup',
      client: 'shoot-cli-1',
      month: curMonth,
      name: '外拍第1客户复拍',
      talk: 3,
      date: `${curMonth}-15`,
      slot: '下午',
      owner: 'test-ops',
      shootOwner: 'ph-1',
      status: '已拍摄',
      actor: '不需要',
      actorFeeStatus: '无演员费',
    });

    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initial), 1, new Date().toISOString());

    const editorPass = 'EditorPass#2026';
    const staffPass = 'StaffPass#2026';
    setFinanceAccount(DB, 'admin', '林默', 'editor', editorPass);
    setFinanceAccount(DB, 'editor1', '唐宁', 'staff', staffPass, {personId: 'ed-1'});
    setFinanceAccount(DB, 'photo1', '沈禾', 'staff', staffPass, {personId: 'ph-1'});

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
    const postFin = (path, payload, cookie = '') => fetch(origin + path, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify(payload),
    });

    const login = async (username, password) => {
      const r = await postFin('/api/finance/login', {username, password});
      assert.equal(r.status, 200);
      return r.headers.get('set-cookie').split(';')[0];
    };
    const adminCookie = await login('admin', editorPass);
    const editorCookie = await login('editor1', staffPass);
    const phCookie = await login('photo1', staffPass);

    // 2. Staff editor creates logs: RBAC blocks logging for another editor or self-confirming
    const log1Res = await postWs('/api/production/logs', {
      action: 'save',
      workDate: today,
      editorId: 'ed-2', // should be ignored and forced to ed-1 for staff editor1
      clientId: 'test-new',
      projectName: '测试首月客户',
      taskType: '真人口播', // 1.4, countsDelivery = 1
      quantity: 10,
      note: '首月正片',
    }, editorCookie);
    assert.equal(log1Res.status, 201);
    const log1 = await log1Res.json();
    assert.equal(log1.points, 14);
    assert.equal(log1.status, '待核对');

    // Non-delivery auxiliary item (小贴片设计 0.7) -> does not increase deliveredCount
    const log2Res = await postWs('/api/production/logs', {
      action: 'save',
      workDate: today,
      clientId: 'test-new',
      projectName: '测试活跃客户贴片',
      taskType: '小贴片设计', // 0.7, countsDelivery = 0
      quantity: 10,
    }, editorCookie);
    assert.equal(log2Res.status, 201);
    const log2 = await log2Res.json();
    assert.equal(log2.points, 7);

    // Pending (待核对) must NOT increment deliveredCount yet
    const stateAfterCreate = (await (await get('/api/state', editorCookie)).json()).state;
    const baseDelivered = (initial.periods[`test-new:${curMonth}`]?.deliveredCount || 0);
    assert.equal(stateAfterCreate.periods[`test-new:${curMonth}`]?.deliveredCount || 0, baseDelivered);

    // Staff cannot confirm or batch_confirm or access /api/finance*
    assert.equal((await postWs('/api/production/logs', {action: 'review', id: log1.id, status: '已确认'}, editorCookie)).status, 403);
    assert.equal((await postWs('/api/production/logs', {action: 'batch_confirm', month: curMonth}, editorCookie)).status, 403);
    assert.equal((await get('/api/finance/commission', editorCookie)).status, 403);

    // Admin confirms log1 -> deliveredCount increments by +10, confirmed points = 14 -> 70元 (7000 cents)
    assert.equal((await postFin('/api/production/logs', {action: 'review', id: log1.id, status: '已确认'}, adminCookie)).status, 200);
    const stateAfterConfirm = (await (await get('/api/state', editorCookie)).json()).state;
    assert.equal(stateAfterConfirm.periods[`test-new:${curMonth}`].deliveredCount, baseDelivered + 10);

    // Once confirmed, staff cannot edit or delete log1
    assert.equal((await postWs('/api/production/logs', {action: 'save', id: log1.id, workDate: today, projectName: '改', taskType: '真人口播', quantity: 99}, editorCookie)).status, 409);
    assert.equal((await postWs('/api/production/logs', {action: 'delete', id: log1.id}, editorCookie)).status, 409);

    // Check /my/performance for editor editor1: base 3000 + confirmed bonus 70 = 3070元 (307000 cents), pending 7 pts = 35元 (3500 cents)
    const myEd = await (await get(`/api/my/performance?month=${curMonth}`, editorCookie)).json();
    assert.equal(myEd.member.editorBaseCents, 300000);
    assert.equal(myEd.member.editorConfirmedPoints, 14);
    assert.equal(myEd.member.editorPendingPoints, 7);
    assert.equal(myEd.member.editorPointsConfirmedCents, 7000);
    assert.equal(myEd.member.editorPointsEstimatedCents, 3500);
    assert.equal(myEd.member.confirmedTotalCents, 307000);
    assert.equal(myEd.member.estimatedExtraCents, 3500);

    // Create log3 (待核对 -> still baseDelivered+10), confirm (+5 -> baseDelivered+15), then reject (-5 -> baseDelivered+10)
    const log3 = await (await postWs('/api/production/logs', {
      action: 'save',
      workDate: today,
      clientId: 'test-new',
      projectName: '测试首月客户',
      taskType: '普通混剪',
      quantity: 5,
    }, editorCookie)).json();
    assert.equal((await (await get('/api/state', editorCookie)).json()).state.periods[`test-new:${curMonth}`].deliveredCount, baseDelivered + 10);
    assert.equal((await postFin('/api/production/logs', {action: 'review', id: log3.id, status: '已确认'}, adminCookie)).status, 200);
    assert.equal((await (await get('/api/state', editorCookie)).json()).state.periods[`test-new:${curMonth}`].deliveredCount, baseDelivered + 15);
    assert.equal((await postFin('/api/production/logs', {action: 'review', id: log3.id, status: '已驳回', reviewNote: '重复提交'}, adminCookie)).status, 200);
    assert.equal((await (await get('/api/state', editorCookie)).json()).state.periods[`test-new:${curMonth}`].deliveredCount, baseDelivered + 10);

    // 2.5 Test 文案库 5-step workflow: 文案定稿 -> 制作中 (claim) -> 待核对 (submit) -> 已确认 (confirm) / 已驳回 (reject)
    const batchScriptsRes = await postFin('/api/production/logs', {
      action: 'batch_create_scripts',
      workDate: today,
      clientId: 'test-new',
      projectName: '测试首月客户',
      batchLabel: '第一批',
      taskType: '真人口播',
      items: [
        {seqNo: 1, scriptTitle: '文案A：种植牙避坑', scriptBody: '口播正文A', footageCode: 'A01'},
        {seqNo: 2, scriptTitle: '文案B：老客户回访', scriptBody: '口播正文B', footageCode: 'B02'},
      ],
    }, adminCookie);
    assert.equal(batchScriptsRes.status, 201);
    const {ids: scriptIds} = await batchScriptsRes.json();
    assert.equal(scriptIds.length, 2);

    // 文案定稿 does NOT count toward points or deliveredCount
    assert.equal((await (await get('/api/state', editorCookie)).json()).state.periods[`test-new:${curMonth}`].deliveredCount, baseDelivered + 10);
    const claimRes = await postWs('/api/production/logs', {action: 'transition', step: 'claim', id: scriptIds[0]}, editorCookie);
    assert.equal(claimRes.status, 200);
    assert.equal((await claimRes.json()).status, '制作中');

    const submitRes = await postWs('/api/production/logs', {
      action: 'transition',
      step: 'submit',
      id: scriptIds[0],
      workDate: today,
      quantity: 1,
      footageCode: 'A01-done',
      deliverableUrl: 'https://example.com/a01.mp4',
    }, editorCookie);
    assert.equal(submitRes.status, 200);
    assert.equal((await submitRes.json()).status, '待核对');
    assert.equal((await (await get('/api/state', editorCookie)).json()).state.periods[`test-new:${curMonth}`].deliveredCount, baseDelivered + 10);

    const confScriptRes = await postFin('/api/production/logs', {action: 'transition', step: 'confirm', id: scriptIds[0]}, adminCookie);
    assert.equal(confScriptRes.status, 200);
    assert.equal((await (await get('/api/state', editorCookie)).json()).state.periods[`test-new:${curMonth}`].deliveredCount, baseDelivered + 11);

    const rejScriptRes = await postFin('/api/production/logs', {action: 'transition', step: 'reject', id: scriptIds[1], reviewNote: '不剪'}, adminCookie);
    assert.equal(rejScriptRes.status, 200);
    assert.equal((await rejScriptRes.json()).status, '已驳回');

    // 2.6 Test 1:N workspace_scripts library API (batch_create, 1:N deliveries, confirm_script_deliveries, hot cases, delete guard)
    const scBatchRes = await postFin('/api/production/scripts', {
      action: 'batch_create',
      clientId: 'test-new',
      batchLabel: '第二批',
      taskType: '真人口播',
      tags: 'C端·竖屏',
      items: [
        {seqNo: 1, title: '主文案1：板材对比', scriptBody: '正文1'},
        {seqNo: 2, title: '主文案2：临时删', scriptBody: '正文2'},
      ],
    }, adminCookie);
    assert.equal(scBatchRes.status, 201);
    const {ids: newScriptIds} = await scBatchRes.json();
    assert.equal(newScriptIds.length, 2);

    // 1:N deliveries linked to newScriptIds[0]: 1x 真人口播 + 2x AI数字人裂变
    const deliv1Res = await postWs('/api/production/logs', {
      action: 'save',
      scriptId: newScriptIds[0],
      workDate: today,
      taskType: '真人口播',
      quantity: 1,
      note: '原版',
    }, editorCookie);
    assert.equal(deliv1Res.status, 201);
    const deliv2Res = await postWs('/api/production/logs', {
      action: 'save',
      scriptId: newScriptIds[0],
      workDate: today,
      taskType: 'AI数字人裂变',
      quantity: 2,
      note: '裂变2条',
    }, editorCookie);
    assert.equal(deliv2Res.status, 201);

    const beforeConfirmScripts = await (await get('/api/production/scripts', editorCookie)).json();
    const s0Before = beforeConfirmScripts.scripts.find(s => s.id === newScriptIds[0]);
    assert.equal(s0Before.pendingCount, 3);
    assert.equal(s0Before.confirmedCount, 0);
    assert.equal(s0Before.status, '待制作');

    const confScRes = await postFin('/api/production/scripts', {action: 'confirm_script_deliveries', id: newScriptIds[0]}, adminCookie);
    assert.equal(confScRes.status, 200);
    assert.equal((await confScRes.json()).confirmed, 2);

    assert.equal((await postFin('/api/production/scripts', {
      action: 'update_meta',
      id: newScriptIds[0],
      shootStatus: '已拍',
      footageCode: 'A01',
      isHot: true,
      hotUrl: 'https://ad.oceanengine.com/material/1',
    }, adminCookie)).status, 200);

    const hotScripts = await (await get('/api/production/scripts?hotOnly=1', editorCookie)).json();
    const s0After = hotScripts.scripts.find(s => s.id === newScriptIds[0]);
    assert.ok(s0After);
    assert.equal(s0After.confirmedCount, 3);
    assert.equal(s0After.status, '已交付');
    assert.equal(s0After.isHot, true);
    assert.equal(s0After.footageCode, 'A01');
    assert.equal(hotScripts.clientCycleStats['test-new'].totalScripts, 2);
    assert.equal(hotScripts.clientCycleStats['test-new'].delivered, 14); // 10 + 1 + 3 confirmed

    // Deleting confirmed script now succeeds (unlinks script_id without affecting confirmed points)
    assert.equal((await postFin('/api/production/scripts', {action: 'delete', id: newScriptIds[0]}, adminCookie)).status, 200);
    assert.equal((await postFin('/api/production/scripts', {action: 'delete', id: newScriptIds[1]}, adminCookie)).status, 200);

    // 2.7 Seed pure-archive script (cycleNo=0, isHot=0) and verify summaryOnly/projectName/id API
    const histSeedIso = new Date().toISOString();
    DB.sql.prepare(
      `INSERT INTO workspace_scripts(id,client_id,project_name,cycle_no,batch_label,seq_no,title,task_type,tags,shoot_status,footage_code,subtitle_text,script_body,action_notes,is_hot,is_edited,hot_url,disabled,created_by,created_at,updated_at)
       VALUES('hist-script-a','','测试历史客户A',0,'',1,'在江城做全屋定制一定要来工厂实地看','真人口播','C端 · 竖屏','已拍','','','在江城做全屋定制一定要来工厂实地看一看板材细节和五金配置，别光听报价！','',0,0,'',0,'test',?,?)`
    ).run(histSeedIso, histSeedIso);

    const summaryRes = await (await get('/api/production/scripts?summaryOnly=1', editorCookie)).json();
    assert.equal(summaryRes.scripts.length, 0);
    assert.ok(summaryRes.projectGroups.some(g => g.projectName === '测试历史客户A' && g.historyCount === 1));

    const histListRes = await (await get('/api/production/scripts?projectName=' + encodeURIComponent('测试历史客户A'), editorCookie)).json();
    assert.equal(histListRes.scripts.length, 1);
    assert.equal(histListRes.scripts[0].cycleNo, 0);

    // Pure-archive script edit without passing clientId/projectName/cycleNo preserves existing projectName & cycleNo
    const histId = histListRes.scripts[0].id;
    const histSaveRes = await postFin('/api/production/scripts', {
      action: 'save',
      id: histId,
      title: '测试历史客户A-修改标题',
      scriptBody: '修改后的纯文案档案正文内容',
      isHot: true,
      hotUrl: 'https://ad.oceanengine.com/material/hist1',
    }, editorCookie);
    assert.equal(histSaveRes.status, 200);
    const histAfterSave = await (await get('/api/production/scripts?id=' + encodeURIComponent(histId), editorCookie)).json();
    assert.equal(histAfterSave.scripts[0].title, '测试历史客户A-修改标题');
    assert.equal(histAfterSave.scripts[0].projectName, '测试历史客户A');
    assert.equal(histAfterSave.scripts[0].cycleNo, 0);
    assert.equal(histAfterSave.scripts[0].isHot, true);
    assert.equal(histListRes.scripts[0].isHot, false);
    assert.equal(histListRes.scripts[0].hotUrl, '');

    const byIdRes = await (await get('/api/production/scripts?id=' + encodeURIComponent(histListRes.scripts[0].id), editorCookie)).json();
    assert.equal(byIdRes.scripts.length, 1);

    // 3. Photographer performance & unpaid actor-fee reimbursement push + writeback
    const myPhBefore = await (await get(`/api/my/performance?month=${curMonth}`, phCookie)).json();
    assert.equal(myPhBefore.member.shootBaseCents, 300000);
    assert.equal(myPhBefore.member.shootClientCount, 6);
    assert.equal(myPhBefore.member.shootBatchCount, 7); // 6 clients + 1 dup shoot
    assert.equal(myPhBefore.member.shootClientBonusCents, 30000); // 6 -> 300元
    assert.equal(myPhBefore.member.shootNextTierMin, 9);
    assert.equal(myPhBefore.member.shootNextTierBonusCents, 60000);
    assert.equal(myPhBefore.member.shootSpendConfirmedCents, 0); // default 0% per Q2
    assert.equal(myPhBefore.member.unpaidActorFeeCount, 1);
    assert.equal(myPhBefore.member.confirmedTotalCents, 330000);

    // Push actor fee to finance reimbursement
    const pushRes = await postWs('/api/production/batch-actor-reimburse', {
      batchId: 'shoot-batch-1',
      actorFeeCents: 60000,
      applicant: '沈禾',
      note: '演员王某出场费',
    }, phCookie);
    assert.equal(pushRes.status, 201);
    const pushed = await pushRes.json();
    assert.equal(pushed.actorFeeStatus, '未付');

    // Duplicate push rejected
    assert.equal((await postWs('/api/production/batch-actor-reimburse', {
      batchId: 'shoot-batch-1',
      actorFeeCents: 60000,
    }, phCookie)).status, 409);

    // Finance marks reimbursement 已打款 -> batch actorFeeStatus becomes 已付 & unpaidActorFeeCount drops to 0
    const finBefore = await (await get('/api/finance', adminCookie)).json();
    const reimb = finBefore.reimbursements.find(r => r.id === pushed.reimbursementId);
    assert.ok(reimb);
    assert.equal(reimb.linkedBatchId, 'shoot-batch-1');
    const payRes = await postFin('/api/finance/reimbursement', {
      ...reimb,
      revision: 1,
      status: '已打款',
      account: '公司对私',
      paidDate: today,
    }, adminCookie);
    assert.equal(payRes.status, 200);

    const myPhPaid = await (await get(`/api/my/performance?month=${curMonth}`, phCookie)).json();
    assert.equal(myPhPaid.member.unpaidActorFeeCount, 0);
    const updatedBatch = (await (await get('/api/state', adminCookie)).json()).state.batches.find(b => b.id === 'shoot-batch-1');
    assert.equal(updatedBatch.actorFeeStatus, '已付');

    // Deleting the reimbursement reverts batch actorFeeStatus to 未付 & clears linkedReimbursementId
    assert.equal((await postFin('/api/finance/reimbursement', {action: 'delete', id: reimb.id}, adminCookie)).status, 200);
    const revertedBatch = (await (await get('/api/state', adminCookie)).json()).state.batches.find(b => b.id === 'shoot-batch-1');
    assert.equal(revertedBatch.actorFeeStatus, '未付');
    assert.equal(revertedBatch.linkedReimbursementId, '');

    // 4. Test reserved shootSpendRate when explicitly enabled via rules
    const mCycleId = 'test-shoot-cycle';
    DB.sql.prepare(
      `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
       VALUES(?,?,?,1,?,?,?,?,?,0,12,0,'test-sales','test-ops',380000,1,1000000,'已核算','','',?,?)`
    ).run(mCycleId, 'shoot-cli-1', '外拍客户1', today, today, curMonth, '本地推', '15口播+15混剪', new Date().toISOString(), 'test');

    assert.equal((await postFin('/api/finance/commission/rules', {
      effectiveMonth: curMonth,
      rules: {...DEFAULT_COMMISSION_RULES, shootSpendRate: 0.003},
    }, adminCookie)).status, 200);
    const payrollWithSpend = computeMonthlyPayroll(DB, curMonth);
    const phWithSpend = payrollWithSpend.members.find(m => m.personId === 'ph-1');
    assert.equal(phWithSpend.shootSpendConfirmedCents, 2991); // 10,000 - 10,000/1.003 = 29.91元

    // Reset back to 0% before testing lock
    assert.equal((await postFin('/api/finance/commission/rules', {
      effectiveMonth: curMonth,
      rules: DEFAULT_COMMISSION_RULES,
    }, adminCookie)).status, 200);

    // 5. Lock month freezes payroll and rejects new/edited production logs in that month
    assert.equal((await postFin('/api/finance/commission/lock', {month: curMonth}, adminCookie)).status, 200);
    assert.equal((await postWs('/api/production/logs', {
      action: 'save',
      workDate: today,
      projectName: '锁账后不可添',
      taskType: '普通混剪',
      quantity: 1,
    }, editorCookie)).status, 409);

  } finally {
    await new Promise(r => server ? server.close(r) : r());
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
