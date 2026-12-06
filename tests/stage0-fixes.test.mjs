import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {addDays, shanghaiToday} from '../lib/commission-service.mjs';

const initialFixture = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));

async function startTempServer(DB) {
  const probe = createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const {port} = probe.address();
  await new Promise(r => probe.close(r));
  const origin = `http://127.0.0.1:${port}`;
  const server = createWorkspaceServer({DB, origin});
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return {server, origin};
}

test('Stage 0 (Step 1): YYYYMM cycle_index (>60) guards computeCycleWindowDates and renewalMonth against +018668 overflow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-stage0-cy-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const seed = structuredClone(initialFixture);
    const salesId = seed.people[0].id;
    const opsId = seed.people[1]?.id || salesId;
    seed.clients = [{
      id: 'cli-yyyymm-1',
      name: '诚帘优品测试',
      stage: '已成交',
      cooperationMode: 'service',
      price: 3800,
      start: '2026-10-31',
      owner: salesId,
      opsOwner: opsId,
      platform: '本地推',
      packageType: '自定义',
      rebateRate: 0,
      platformRebateRate: 12,
      actor: '不需要',
    }];
    seed.periods = {};
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 1, new Date().toISOString());

    setFinanceAccount(DB, 'fin_editor', '财务', 'editor', 'Pass#12345678', {personId: opsId});
    DB.sql.prepare(
      `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      'cy-202611-test', 'cli-yyyymm-1', '诚帘优品测试', 202611, '2026-11-01', '2026-11-30', '2026-11',
      '本地推', '自定义', 0, 12, 0, salesId, opsId, 0, 0, 500000, '待核算', '', '', new Date().toISOString(), '流水自动生成',
    );

    const started = await startTempServer(DB);
    server = started.server;
    const loginRes = await fetch(started.origin + '/api/finance/login', {
      method: 'POST',
      headers: {Origin: started.origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'fin_editor', password: 'Pass#12345678'}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const entryRes = await fetch(started.origin + '/api/finance/entry', {
      method: 'POST',
      headers: {Origin: started.origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1', Cookie: cookie},
      body: JSON.stringify({
        date: '2026-11-10',
        customer: '诚帘优品测试',
        customerId: 'cli-yyyymm-1',
        direction: '+',
        amountCents: 500000,
        rechargeCents: 500000,
        category: '收款',
        type: '收款',
        status: '已确认',
        account: '公司对公',
      }),
    });
    assert.equal(entryRes.status, 200);

    const commRes = await fetch(started.origin + '/api/finance/commission?month=2026-11', {
      headers: {Cookie: cookie},
    });
    assert.equal(commRes.status, 200);
    const commText = await commRes.text();
    assert.equal(/\+0\d{4}/.test(commText), false, 'Commission JSON must never contain +0xxxx overflow year');
    const comm = JSON.parse(commText);
    const cy = comm.cycles.find(x => x.id === 'cy-202611-test');
    assert.ok(cy, 'Abnormal cycle row should be returned');
    assert.equal(cy.windowFromDate, '2026-11-01');
    assert.equal(cy.windowToDate, '2026-11-30');
    assert.equal(cy.renewalMonth, '2026-11');

    const myRes = await fetch(started.origin + `/api/my/performance?month=2026-11&personId=${salesId}`, {
      headers: {Cookie: cookie},
    });
    assert.equal(myRes.status, 200);
    const myText = await myRes.text();
    assert.equal(/\+0\d{4}/.test(myText), false, 'My performance JSON must never contain +0xxxx overflow year');
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Stage 0 (Step 2): buildRenewalSummary counts cross-month prior-month overdue renewal instead of truncating to currentMonth', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-stage0-ren-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const today = shanghaiToday();
    const lastMonthStart = addDays(today.slice(0, 7) + '-15', -45); // Guarantees an unpaid month before currentMonth
    const seed = structuredClone(initialFixture);
    const salesId = seed.people[0].id;
    const opsId = seed.people[1]?.id || salesId;
    seed.clients = [{
      id: 'cli-cross-month-overdue',
      name: '跨月逾期续费测试客户',
      stage: '已成交',
      cooperationMode: 'service',
      price: 3000,
      start: lastMonthStart,
      owner: salesId,
      opsOwner: opsId,
      platform: '本地推',
      packageType: '自定义',
      rebateRate: 0,
      actor: '不需要',
    }];
    seed.periods = {};
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 1, new Date().toISOString());

    setFinanceAccount(DB, 'boss1', '管理员', 'editor', 'Pass#12345678', {personId: salesId});
    const started = await startTempServer(DB);
    server = started.server;

    const loginRes = await fetch(started.origin + '/api/auth/login', {
      method: 'POST',
      headers: {Origin: started.origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'boss1', password: 'Pass#12345678'}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const notifRes = await fetch(started.origin + '/api/notifications?tab=all', {
      headers: {Cookie: cookie},
    });
    assert.equal(notifRes.status, 200);
    const notif = await notifRes.json();
    assert.ok(notif.renewalSummary.total >= 1, `Expected renewalSummary.total >= 1, got ${notif.renewalSummary.total}`);
    assert.ok(notif.renewalSummary.overdue >= 1, `Expected renewalSummary.overdue >= 1, got ${notif.renewalSummary.overdue}`);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Stage 0 (Steps 1, 4, 5): frontend guards cycleLabel, talk stepper=1, and debounced per-client CRM autosave', () => {
  const ws = readFileSync(new URL('../public/workspace.js', import.meta.url), 'utf8');
  const stageBody = ws.slice(ws.indexOf('function stageCrmSheetCell('), ws.indexOf('function crmSheetEdits('));
  assert.equal(stageBody.includes('saveCrmSheet('), false, 'stageCrmSheetCell must not call saveCrmSheet directly');
  assert.equal(stageBody.includes('scheduleCrmSheetAutosave()'), true, 'stageCrmSheetCell must schedule debounced autosave');
  assert.equal(ws.includes('function scheduleCrmSheetAutosave('), true);
  assert.equal(ws.includes('function flushCrmSheetAutosave('), true);
  assert.equal(ws.includes("steppedField('口播数','talk',b.talk||1,{min:1,step:1})"), true);

  const fin = readFileSync(new URL('../public/finance.js', import.meta.url), 'utf8');
  const my = readFileSync(new URL('../public/my.js', import.meta.url), 'utf8');
  assert.equal(fin.includes('cycleLabel('), true);
  assert.equal(my.includes('cycleLabel('), true);
});
