import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {deflateRawSync} from 'node:zlib';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {CORE_BALANCE_ACCOUNTS, computeAccountBalances, importFinanceEntries, setFinanceAccount} from '../lib/finance-ledger.mjs';
import {parseFinanceSpreadsheet} from '../lib/finance-import.mjs';

function buildMinimalZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const {name, data, compress = true} of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const comp = compress ? deflateRawSync(raw) : raw;
    const method = compress ? 8 : 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, comp);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('finance imports remain private, require editor permission, and preserve source and CRM state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-finance-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server;
  try {
    const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initial), 5, new Date().toISOString());
    const editorPassword = randomBytes(24).toString('hex');
    const viewerPassword = randomBytes(24).toString('hex');
    setFinanceAccount(DB, 'editor-test', '财务编辑测试', 'editor', editorPassword);
    setFinanceAccount(DB, 'viewer-test', '财务查看测试', 'viewer', viewerPassword);
    const sample = {id: 'f'.repeat(64), entries: [{date: '2026-09-29', category: '服务费', customer: '样表客户', amountCents: 100050, direction: '+',
      source: {date: '2026-10-08', row: 945, memo: '0929打款', customer: '样表客户', candidate: '候选档案'}}]};
    assert.deepEqual(importFinanceEntries(DB, sample), {imported: 1, alreadyImported: false});
    assert.deepEqual(importFinanceEntries(DB, sample), {imported: 0, alreadyImported: true});
    const invalid = {...sample, id: 'a'.repeat(64), entries: [sample.entries[0], {...sample.entries[0], source: {row: 946, date: '2026-02-30'}}]};
    assert.throws(() => importFinanceEntries(DB, invalid));

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const {port} = probe.address();
    await new Promise(r => probe.close(r));
    const origin = 'http://127.0.0.1:' + port;
    server = createWorkspaceServer({DB, origin, financeAttachmentDir: join(dir, 'attachments')});
    await new Promise(r => server.listen(port, '127.0.0.1', r));
    const get = (path, cookie = '') => fetch(origin + path, {headers: {Cookie: cookie}});
    const post = (path, payload, cookie = '', source = origin) => fetch(origin + path, {
      method: 'POST', headers: {Cookie: cookie, Origin: source, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'}, body: JSON.stringify(payload),
    });
    const signIn = async (username, password, extra = {}) => {
      const response = await post('/api/finance/login', {username, password, ...extra});
      assert.equal(response.status, 200);
      const header = response.headers.get('set-cookie');
      assert.match(header, /HttpOnly; SameSite=Strict/);
      return {cookie: header.split(';')[0], header};
    };

    assert.equal((await get('/api/finance')).status, 401);
    assert.equal((await get('/api/finance', 'zl-finance=' + 'f'.repeat(64))).status, 401);
    assert.equal((await get('/finance/')).status, 200);
    assert.equal((await get('/finance.js')).status, 200);
    assert.equal((await get('/finance-admin.mjs')).status, 404);
    assert.equal((await post('/api/finance/login', {username: 'editor-test', password: 'wrong'})).status, 401);
    const {cookie: viewer, header: viewerHeader} = await signIn('viewer-test', viewerPassword, {remember: false});
    assert.match(viewerHeader, /Max-Age=28800/);
    const {cookie: editor, header: editorHeader} = await signIn('editor-test', editorPassword);
    assert.match(editorHeader, /Max-Age=15552000/);

    // Verify sliding session renewal when backdated by 2 days
    const sessionRow = DB.sql.prepare('SELECT token_hash, expires_at FROM finance_sessions WHERE username=?').get('editor-test');
    const twoDaysAgoExpiry = sessionRow.expires_at - 2 * 24 * 60 * 60 * 1000;
    DB.sql.prepare('UPDATE finance_sessions SET expires_at=? WHERE token_hash=?').run(twoDaysAgoExpiry, sessionRow.token_hash);
    const refreshedList = await get('/api/finance', editor);
    assert.match(refreshedList.headers.get('set-cookie') || '', /Max-Age=15552000/);
    const renewedSession = DB.sql.prepare('SELECT expires_at FROM finance_sessions WHERE token_hash=?').get(sessionRow.token_hash);
    assert.ok(renewedSession.expires_at > sessionRow.expires_at - 60000);

    const list = await get('/api/finance', editor);
    assert.match(list.headers.get('cache-control'), /no-store/);
    const {entries} = await list.json();
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.equal(entry.status, '待复核');
    assert.equal(entry.customerId, '');
    assert.equal(entry.date, '2026-09-29');
    assert.equal(entry.source.date, '2026-10-08');
    assert.equal((await get('/api/finance', viewer)).status, 200);
    const update = {...entry, status: '已确认', customerId: initial.clients[0].id, source: {date: '2026-09-29'}};
    assert.equal((await post('/api/finance/entry', update, viewer)).status, 403);
    assert.equal((await post('/api/finance/entry', update, editor, 'https://example.test')).status, 403);
    assert.equal((await post('/api/finance/entry', {...update, amountCents: null}, editor)).status, 400);
    assert.equal((await post('/api/finance/entry', update, editor)).status, 200);
    assert.equal((await post('/api/finance/entry', update, editor)).status, 409);
    const saved = (await (await get('/api/finance', editor)).json()).entries[0];
    assert.equal(saved.source.date, '2026-10-08');
    assert.equal(saved.updatedBy, '财务编辑测试');
    assert.equal(saved.status, '已确认');
    assert.deepEqual((await (await get('/api/state', editor)).json()).state, initial);
    await post('/api/finance/logout', {}, editor);
    assert.equal((await get('/api/finance', editor)).status, 401);
    setFinanceAccount(DB, 'viewer-test', '财务查看测试', 'viewer', randomBytes(24).toString('hex'));
    assert.equal((await get('/api/finance', viewer)).status, 401);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('spreadsheet parser handles 15-col CSV/XLSX, strips zero-width chars, filters placeholders, and detects unpaid/uncharged', () => {
  const csv = [
    '日期,客户名称,账户名称,账户ID,代理商,变动账户,方向,变动金额（元）,绩效金额,充值金额,返点系数,类型,备注,客户返点,是否未回款/充值',
    '2026-08-01,账户余额补入,,,,,,,,,,,,,',
    '2026-08-01,账户余额补入,,,,公司对公,+,79828.97,,,,备款,,,',
    '2026-08-20,星光美妆,星光账户,1000000000000001\u200b,渠道C,渠道C对私备款,-,-4732.14,5300,5300,0.12,未提现,"多充值了5000\n预计下周补",0.06,是',
    '2026-09-17,晨风车膜 小红书,晨风车膜 小红书,,,,,,,,,,缺对应充值消息,,',
    '2026-09-17,晨风车膜 小红书,晨风车膜 小红书,,,公司对私,+,5000,5000,,,客户回款,[客户映射待确认],,',
    '2026-10-16,青禾美肌,青禾账户,1000000000000002,渠道B,渠道B对私备款,-,-188245.61,20000,20800,0.14,投放消耗,,,',
    '2026-11-18,远山科技,,,,公司对公,+,10000,10000,10000,,客户回款,,,1119充值',
  ].join('\r\n');

  const csvRes = parseFinanceSpreadsheet({buffer: Buffer.from(csv, 'utf8'), format: 'csv', filename: 'test.csv'});
  assert.equal(csvRes.summary.placeholderSkipped, 2);
  assert.equal(csvRes.summary.importableCount, 5);
  assert.equal(csvRes.summary.unpaidCount, 2);
  assert.equal(csvRes.summary.unchargedCount, 1);
  assert.equal(csvRes.summary.crossDayCount, 1);

  const seZhuang = csvRes.entries.find(e => e.customer === '星光美妆');
  assert.equal(seZhuang.accountId, '1000000000000001');
  assert.equal(seZhuang.settlementStatus, '未回款');
  assert.equal('settlementNote' in seZhuang, false);
  assert.equal('settlementNote' in seZhuang.source, false);
  assert.match(seZhuang.note, /多充值了5000\n预计下周补/);

  const longMo = csvRes.entries.find(e => e.customer === '晨风车膜 小红书');
  assert.equal(longMo.settlementStatus, '未充值');
  assert.match(longMo.note, /缺对应充值消息/);

  const aoFeiDa = csvRes.entries.find(e => e.customer === '远山科技');
  assert.equal(aoFeiDa.settlementStatus, '跨日已核销');
  assert.equal('settlementNote' in aoFeiDa, false);
  assert.equal('settlementNote' in aoFeiDa.source, false);

  // Programmatic minimal XLSX test
  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>日期</t></si><si><t>客户名称</t></si><si><t>变动账户</t></si><si><t>方向</t></si><si><t>变动金额（元）</t></si><si><t>类型</t></si>
      <si><t>测试XLSX客户</t></si><si><t>公司对公</t></si><si><t>+</t></si><si><t>服务费</t></si>
    </sst>`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c></row>
        <row r="2"><c r="A2"><v>46235</v></c><c r="B2" t="s"><v>6</v></c><c r="C2" t="s"><v>7</v></c><c r="D2" t="s"><v>8</v></c><c r="E2"><v>3800.5</v></c><c r="F2" t="s"><v>9</v></c></row>
      </sheetData>
    </worksheet>`;
  const xlsxBuf = buildMinimalZip([
    {name: 'xl/sharedStrings.xml', data: sharedStringsXml},
    {name: 'xl/worksheets/sheet1.xml', data: sheetXml},
  ]);
  const xlsxRes = parseFinanceSpreadsheet({buffer: xlsxBuf, format: 'xlsx', filename: 'test.xlsx'});
  assert.equal(xlsxRes.entries.length, 1);
  assert.equal(xlsxRes.entries[0].date, '2026-08-01');
  assert.equal(xlsxRes.entries[0].customer, '测试XLSX客户');
  assert.equal(xlsxRes.entries[0].amountCents, 380050);
});

test('finance workflows: one-click confirm/settlement, batch trash/restore, fixed expenses, reimbursements + vouchers, and audit logs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-finance-full-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server;
  try {
    const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initial), 5, new Date().toISOString());
    const editorPwd = randomBytes(20).toString('hex');
    const viewerPwd = randomBytes(20).toString('hex');
    setFinanceAccount(DB, 'fin_editor', '陈财务', 'editor', editorPwd);
    setFinanceAccount(DB, 'fin_viewer', '李出纳', 'viewer', viewerPwd);

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const {port} = probe.address();
    await new Promise(r => probe.close(r));
    const origin = 'http://127.0.0.1:' + port;
    server = createWorkspaceServer({DB, origin, financeAttachmentDir: join(dir, 'attachments')});
    await new Promise(r => server.listen(port, '127.0.0.1', r));

    const post = (path, payload, cookie = '') => fetch(origin + path, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify(payload),
    });
    const get = (path, cookie = '') => fetch(origin + path, {headers: {Cookie: cookie}});

    const editorCookie = (await post('/api/finance/login', {username: 'fin_editor', password: editorPwd})).headers.get('set-cookie').split(';')[0];
    const viewerCookie = (await post('/api/finance/login', {username: 'fin_viewer', password: viewerPwd})).headers.get('set-cookie').split(';')[0];

    // 1. Web CSV import
    const csv = [
      '日期,客户名称,账户名称,账户ID,代理商,变动账户,方向,变动金额（元）,绩效金额,充值金额,返点系数,类型,备注,客户返点,是否未回款/充值',
      '2026-09-04,晴川美业,YH_晴川,1000000000000003,渠道D,渠道D对私备款,-,9511.11,10000,10700,0.125,投放消耗,0905到账,0.07,',
      '2026-10-16,青禾美肌,YH_青禾,1000000000000002,渠道B,渠道B对私备款,-,-188245.61,20000,20800,0.14,投放消耗,,,',
    ].join('\n');
    const impRes = await post('/api/finance/import', {
      filename: 'batch.csv', format: 'csv', mode: 'append', contentBase64: Buffer.from(csv, 'utf8').toString('base64'),
    }, editorCookie);
    assert.equal(impRes.status, 200);
    const impJson = await impRes.json();
    assert.equal(impJson.imported, 2);

    let data = await (await get('/api/finance', editorCookie)).json();
    assert.equal(data.entries.length, 2);

    // 2. One-click confirm even when direction '-' has positive amount 9511.11 (Q3)
    const signMismatchRow = data.entries.find(e => e.customer === '晴川美业');
    assert.equal((await post('/api/finance/entry/status', {id: signMismatchRow.id, revision: signMismatchRow.revision, status: '已确认'}, viewerCookie)).status, 403);
    const toggleRes = await post('/api/finance/entry/status', {id: signMismatchRow.id, revision: signMismatchRow.revision, status: '已确认'}, editorCookie);
    assert.equal(toggleRes.status, 200);
    const toggled = await toggleRes.json();
    assert.equal(toggled.status, '已确认');

    // One-click settlement update
    const jiaoDian = data.entries.find(e => e.customer === '青禾美肌');
    assert.equal(jiaoDian.settlementStatus, '未回款');
    const settleRes = await post('/api/finance/entry/settlement', {id: jiaoDian.id, revision: jiaoDian.revision, settlementStatus: '已结清'}, editorCookie);
    assert.equal(settleRes.status, 200);

    // 3. Batch soft-delete, trash, restore, purge + row reorder persistence
    assert.equal((await post('/api/finance/entries/reorder', {ids: [jiaoDian.id, signMismatchRow.id]}, viewerCookie)).status, 403);
    const reorderRes = await post('/api/finance/entries/reorder', {
      ids: [jiaoDian.id, signMismatchRow.id], movedId: jiaoDian.id, targetId: signMismatchRow.id, position: 'before',
    }, editorCookie);
    assert.equal(reorderRes.status, 200);
    const reorderJson = await reorderRes.json();
    assert.equal(reorderJson.updated, 2);
    assert.equal(typeof reorderJson.revisions[jiaoDian.id], 'number');

    data = await (await get('/api/finance', editorCookie)).json();
    const reorderedJiao = data.entries.find(e => e.id === jiaoDian.id);
    const reorderedGui = data.entries.find(e => e.id === signMismatchRow.id);
    assert.equal(reorderedJiao.sortOrder, 1);
    assert.equal(reorderedGui.sortOrder, 2);

    // Editing an entry preserves sortOrder
    const editRes = await post('/api/finance/entry', {...reorderedJiao, note: '保留排序测试'}, editorCookie);
    assert.equal(editRes.status, 200);
    data = await (await get('/api/finance', editorCookie)).json();
    const afterEditJiao = data.entries.find(e => e.id === jiaoDian.id);
    assert.equal(afterEditJiao.sortOrder, 1);

    const delRes = await post('/api/finance/entries/batch-delete', {ids: [jiaoDian.id]}, editorCookie);
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).deleted, 1);
    data = await (await get('/api/finance', editorCookie)).json();
    assert.equal(data.entries.length, 1);
    assert.equal(data.trashCount, 1);
    const trash = await (await get('/api/finance/trash', editorCookie)).json();
    assert.equal(trash.entries.length, 1);
    assert.equal((await post('/api/finance/entries/restore', {ids: [jiaoDian.id]}, editorCookie)).status, 200);
    data = await (await get('/api/finance', editorCookie)).json();
    assert.equal(data.entries.length, 2);

    // 4. Fixed template + generate month + mark paid syncs to ledger
    const tplRes = await post('/api/finance/fixed-template', {
      category: '办公室房租（含押金）', title: '10楼办公室租金', amountCents: 2413600, dayOfMonth: 1, account: '公司对公', active: true, note: '月付',
    }, editorCookie);
    assert.equal(tplRes.status, 200);
    const gen1 = await (await post('/api/finance/fixed-expense/generate', {month: '2026-11'}, editorCookie)).json();
    assert.equal(gen1.created, 1);
    const gen2 = await (await post('/api/finance/fixed-expense/generate', {month: '2026-11'}, editorCookie)).json();
    assert.equal(gen2.created, 0);

    data = await (await get('/api/finance', editorCookie)).json();
    const fixedItem = data.fixedExpenses[0];
    const paidRes = await (await post('/api/finance/fixed-expense', {
      ...fixedItem, status: '已付款', paidDate: '2026-11-05', account: '公司对公',
    }, editorCookie)).json();
    assert.ok(paidRes.linkedEntryId);

    data = await (await get('/api/finance', editorCookie)).json();
    const syncedFixed = data.entries.find(e => e.id === paidRes.linkedEntryId);
    assert.equal(syncedFixed.amountCents, -2413600);
    assert.equal(syncedFixed.category, '固定支出');
    assert.equal(syncedFixed.status, '已确认');

    // Deleting fixed expense removes synced ledger entry
    await post('/api/finance/fixed-expense', {action: 'delete', id: fixedItem.id}, editorCookie);
    data = await (await get('/api/finance', editorCookie)).json();
    assert.equal(data.entries.some(e => e.id === paidRes.linkedEntryId), false);

    // 5. Private voucher attachment + Reimbursement workflow
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const upRes = await fetch(origin + '/api/finance/attachments', {
      method: 'POST',
      headers: {Cookie: editorCookie, Origin: origin, 'Content-Type': 'image/png', 'X-YHWork-Finance': '1'},
      body: pngBytes,
    });
    assert.equal(upRes.status, 201);
    const voucher = await upRes.json();
    assert.equal((await get(`/api/finance/attachments?id=${voucher.id}`)).status, 401);
    assert.equal((await get(`/api/finance/attachments?id=${voucher.id}`, editorCookie)).status, 200);

    const reimbCreate = await (await post('/api/finance/reimbursement', {
      date: '2026-11-10', applicant: '何川', category: '业务招待费（烟酒 / 餐饮）', title: '拜访客户礼品',
      amountCents: 152600, customerId: initial.clients[0].id, status: '待审核', vouchers: [{id: voucher.id, name: '发票.png', mime: 'image/png'}],
    }, editorCookie)).json();
    data = await (await get('/api/finance', editorCookie)).json();
    const reimb = data.reimbursements.find(r => r.id === reimbCreate.id);
    const reimbPaid = await (await post('/api/finance/reimbursement', {
      ...reimb, status: '已打款', paidDate: '2026-11-12', account: '公司对私',
    }, editorCookie)).json();
    assert.ok(reimbPaid.linkedEntryId);

    data = await (await get('/api/finance', editorCookie)).json();
    assert.ok(data.entries.some(e => e.id === reimbPaid.linkedEntryId && e.amountCents === -152600));

    // 6. Audit logs recorded every action + CRM workspace untouched
    const auditRes = await (await get('/api/finance/audit?limit=100', editorCookie)).json();
    assert.ok(auditRes.logs.length >= 8);
    assert.ok(auditRes.logs.some(l => l.action === 'batch_delete'));
    assert.ok(auditRes.logs.some(l => l.action === 'toggle_status'));
    assert.ok(auditRes.logs.some(l => l.action === 'reorder'));
    assert.ok(auditRes.logs.some(l => l.module === 'reimbursement' && l.action === 'mark_paid'));
    assert.deepEqual((await (await get('/api/state', editorCookie)).json()).state, initial);

    // 7. Static finance UI hides settlementNote and exposes account-balances
    const htmlText = await (await get('/finance/')).text();
    const jsText = await (await get('/finance.js')).text();
    assert.ok(htmlText.includes('id="account-balances"'));
    assert.equal(htmlText.includes('name="settlementNote"'), false);
    assert.equal(jsText.includes("key: 'settlementNote'"), false);
    assert.equal(jsText.includes("'是否未回款/充值'"), false);

    // 8. Core 8-account balance computation & /api/finance accountBalances + legacy settlementNote stripping
    assert.equal(jsText.includes('渠道A对私备款'), true);
    assert.equal(jsText.includes('账户总计'), false);
    const balanceFixture = [
      {date: '2026-08-01', category: '备款', account: '公司对公', direction: '+', amountCents: 7982897, status: '已确认'},
      {date: '2026-08-01', category: '备款', account: '公司对私', direction: '+', amountCents: 4270952, status: '已确认'},
      {date: '2026-10-21', category: '冲平', account: '渠道A对公备款', direction: '-', amountCents: -272655, status: '已确认'},
      {date: '2026-08-01', category: '备款', account: '渠道A对私备款', direction: '+', amountCents: 1000000, status: '已确认'},
      {date: '2026-10-21', category: '冲平', account: '渠道B对公备款', direction: '+', amountCents: 596622, status: '已确认'},
      {date: '2026-10-21', category: '备款', account: '渠道B对私备款', direction: '+', amountCents: 2576352, status: '已确认'},
      {date: '2026-10-21', category: '备款', account: '渠道C对公备款', direction: '+', amountCents: 1020133, status: '已确认'},
      {date: '2026-10-21', category: '备款', account: '渠道C对私备款', direction: '+', amountCents: 2679711, status: '已确认'},
      // Excluded rows: pending, deleted, and non-core accounts
      {date: '2026-11-30', category: '客户回款', account: '公司对公', direction: '+', amountCents: 999999, status: '待复核'},
      {date: '2026-11-30', category: '客户回款', account: '公司对公', direction: '+', amountCents: 888888, status: '已确认', deletedAt: '2026-11-30T00:00:00Z'},
      {date: '2026-08-01', category: '备款', account: '渠道D备款', direction: '-', amountCents: -23125693, status: '已确认'},
      {date: '2026-08-01', category: '备款', account: '渠道A备款', direction: '+', amountCents: 14174450, status: '已确认'},
    ];
    const computed = computeAccountBalances(balanceFixture);
    assert.deepEqual(computed.accounts.map(a => a.name), CORE_BALANCE_ACCOUNTS);
    assert.equal(computed.accounts.find(a => a.name === '渠道A对公备款').cents, -272655);
    assert.equal(computed.accounts.find(a => a.name === '渠道A对私备款').cents, 1000000);
    assert.equal(computed.totalCents, 7982897 + 4270952 - 272655 + 1000000 + 596622 + 2576352 + 1020133 + 2679711);
    assert.equal(computed.totalCount, 8);

    // Insert a legacy row containing settlementNote and verify API strips it and computes accountBalances
    DB.sql.prepare('INSERT INTO finance_entries(id,payload,updated_at,updated_by) VALUES(?,?,?,?)').run(
      'legacy-balance-row',
      JSON.stringify({
        date: '2026-08-01',
        customer: '历史测试',
        account: '渠道A对公备款',
        direction: '-',
        amountCents: -50000,
        category: '冲平',
        settlementNote: '是',
        settlementStatus: '',
        status: '已确认',
        source: {row: 999, date: '2026-08-01', settlementNote: '是'},
      }),
      new Date().toISOString(),
      '测试',
    );
    const apiFinance = await (await get('/api/finance', editorCookie)).json();
    const legacyOut = apiFinance.entries.find(e => e.id === 'legacy-balance-row');
    assert.ok(legacyOut);
    assert.equal('settlementNote' in legacyOut, false);
    assert.equal('settlementNote' in legacyOut.source, false);
    assert.equal(apiFinance.accountBalances.accounts.find(a => a.name === '渠道A对公备款').cents, -50000);
    assert.equal(apiFinance.accountBalances.accounts.find(a => a.name === '公司对私').cents, -152600);
    assert.equal(apiFinance.accountBalances.totalCents, -202600);

    // 9. Settlement anomaly notifications revoke automatically when cleared or trashed, and plain 服务费 syncs existing client received/renewal
    const targetClient = initial.clients[0];
    const anomEntry = await (await post('/api/finance/entry', {
      date: '2026-11-30',
      customer: targetClient.name,
      customerId: targetClient.id,
      direction: '+',
      amountCents: 0,
      category: '客户回款',
      type: '客户回款',
      settlementStatus: '未回款',
      status: '已确认',
      account: '公司对私',
    }, editorCookie)).json();
    let companyNotifs = await (await get('/api/notifications?tab=company', editorCookie)).json();
    assert.ok(companyNotifs.items.some(n => n.title.includes('未回款异常') && n.clientName === targetClient.name));

    // Clear settlementStatus back to normal -> anomaly notification revoked immediately
    assert.equal((await post('/api/finance/entry/settlement', {
      id: anomEntry.id,
      revision: anomEntry.revision,
      settlementStatus: '',
    }, editorCookie)).status, 200);
    companyNotifs = await (await get('/api/notifications?tab=company', editorCookie)).json();
    assert.equal(companyNotifs.items.some(n => n.title.includes('未回款异常') && n.clientName === targetClient.name), false);

    // Re-mark as 未回款 then trash -> anomaly notification revoked on delete too
    assert.equal((await post('/api/finance/entry/settlement', {
      id: anomEntry.id,
      revision: anomEntry.revision + 1,
      settlementStatus: '未回款',
    }, editorCookie)).status, 200);
    companyNotifs = await (await get('/api/notifications?tab=company', editorCookie)).json();
    assert.ok(companyNotifs.items.some(n => n.title.includes('未回款异常') && n.clientName === targetClient.name));
    assert.equal((await post('/api/finance/entries/batch-delete', {ids: [anomEntry.id]}, editorCookie)).status, 200);
    companyNotifs = await (await get('/api/notifications?tab=company', editorCookie)).json();
    assert.equal(companyNotifs.items.some(n => n.title.includes('未回款异常') && n.clientName === targetClient.name), false);

    // Existing client (start in earlier month < 2026-11) receives confirmed 服务费 ¥1,000 in 2026-11 -> projects received & renewal in /api/client-billing without mutating workspace_state.periods
    const stNow = (await (await get('/api/state', editorCookie)).json()).state;
    const oldClient = stNow.clients.find(c => c.start && c.start.slice(0, 7) < '2026-11');
    assert.ok(oldClient);
    assert.equal((await post('/api/finance/entry', {
      date: '2026-11-20',
      customer: oldClient.name,
      customerId: oldClient.id,
      direction: '+',
      amountCents: 100000,
      performanceCents: 100000,
      category: '服务费',
      type: '服务费',
      status: '已确认',
      account: '公司对私',
    }, editorCookie)).status, 200);
    const billNov = await (await get('/api/client-billing?month=2026-11', editorCookie)).json();
    const pNov = billNov.items.find(i => i.clientId === oldClient.id);
    assert.ok(pNov);
    assert.equal(pNov.receivedCents, 100000);
    assert.equal(pNov.renewalStatus, '已续费');
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
