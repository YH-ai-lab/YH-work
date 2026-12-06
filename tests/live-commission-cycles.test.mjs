import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import vm from 'node:vm';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {addDays, shanghaiToday, shiftMonth} from '../lib/commission-service.mjs';
import {diff} from '../lib/shared-core.mjs';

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

function createApiHelpers(origin) {
  const get = (path, cookie = '') => fetch(origin + path, {headers: cookie ? {Cookie: cookie} : {}});
  const postState = (operations, cookie = '') => fetch(origin + '/api/state', {
    method: 'POST',
    headers: {
      ...(cookie ? {Cookie: cookie} : {}),
      Origin: origin,
      'Content-Type': 'application/json',
      'X-YHWork-Edit': 'public-workspace',
    },
    body: JSON.stringify({operations}),
  });
  const postFin = (path, payload, cookie = '') => fetch(origin + path, {
    method: 'POST',
    headers: {
      ...(cookie ? {Cookie: cookie} : {}),
      Origin: origin,
      'Content-Type': 'application/json',
      'X-YHWork-Finance': '1',
    },
    body: JSON.stringify(payload),
  });
  const login = async (username, password) => {
    const res = await postFin('/api/finance/login', {username, password});
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  };
  return {get, postState, postFin, login};
}

test('Slice 1: CRM contract edits dynamically update un-settled, unlocked cycles (including cycle 2+) and estimated payroll, and stopping client cleans up phantom future cycles', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-live-cy-s1-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const seed = structuredClone(initialFixture);
    seed.clients = [];
    seed.periods = {};
    seed.people.push({id: 'ops-2', name: '新接手运营', role: '运营'});
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 1, new Date().toISOString());

    const adminPass = 'FinAdmin#2026';
    setFinanceAccount(DB, 'finadmin', '财务主管', 'editor', adminPass);

    const started = await startTempServer(DB);
    server = started.server;
    const {get, postState, postFin, login} = createApiHelpers(started.origin);
    const cookie = await login('finadmin', adminPass);

    const today = shanghaiToday();
    // Pick a launch date ~65 days ago whose +30d, +60d, +90d fall in distinct months when possible, or read their exact settle_months
    const launch = addDays(today, -65);
    const mat1 = addDays(launch, 30);
    const mat2 = addDays(launch, 60);
    const mat3 = addDays(launch, 90);
    const sm1 = mat1.slice(0, 7);
    const sm2 = mat2.slice(0, 7);

    const st0 = (await (await get('/api/state', cookie)).json()).state;
    const st1 = structuredClone(st0);
    st1.clients.push({
      id: 'c-live',
      name: '动态契约测试品牌',
      stage: '已成交',
      cooperationMode: 'service',
      owner: 'test-sales',
      firstWonBy: 'test-sales',
      opsOwner: 'test-ops',
      firstWonAt: launch,
      paymentDate: launch,
      start: launch,
      platform: '本地推',
      packageType: '15口播+15混剪',
      price: 5800,
      firstAmount: 5800,
      platformRebateRate: 12,
      rebateRate: 0,
      actor: '不需要',
    });
    assert.equal((await postState(diff(st0, st1), cookie)).status, 200);

    const commInit = await (await get(`/api/finance/commission?month=${sm1}`, cookie)).json();
    const deal = commInit.deals.find(d => d.client_id === 'c-live');
    assert.ok(deal);
    assert.equal((await postFin('/api/finance/deal/verify', {
      id: deal.id,
      action: 'verify',
      verifiedFeeCents: 580000,
      verifiedDate: launch,
    }, cookie)).status, 200);

    const cy1Before = commInit.cycles.find(c => c.client_id === 'c-live' && c.cycle_index === 1);
    const cy2Before = commInit.cycles.find(c => c.client_id === 'c-live' && c.cycle_index === 2);
    const cy3Before = commInit.cycles.find(c => c.client_id === 'c-live' && c.cycle_index === 3);
    assert.ok(cy1Before && cy2Before && cy3Before, 'expected cycles 1, 2, 3 to exist');
    assert.equal(cy1Before.status, '待核算');
    assert.equal(cy2Before.status, '待核算');
    assert.equal(cy3Before.status, '执行中');

    // Confirm renewal fee ¥5,800 for cycle 2's renewalMonth and record interim spend ¥10,000 while keeping status 待核算
    const renMonth2 = shiftMonth(launch.slice(0, 7), 1);
    assert.equal((await postFin('/api/finance/entry', {
      date: mat2,
      customer: '动态契约测试品牌',
      customerId: 'c-live',
      direction: '+',
      amountCents: 580000,
      performanceCents: 580000,
      category: '续费服务费',
      type: '续费服务费',
      renewalMonth: renMonth2,
      status: '已确认',
      account: '公司对公',
    }, cookie)).status, 200);

    assert.equal((await postFin('/api/finance/commission/cycle', {
      id: cy2Before.id,
      adSpendCents: 1000000,
      status: '待核算',
    }, cookie)).status, 200);

    // Baseline estimated payroll before CRM contract edit:
    // Cycle 1: (580000 - 120000 [15+15 cost]) * 0.5 = 230000
    const commSm1Before = await (await get(`/api/finance/commission?month=${sm1}`, cookie)).json();
    const salesSm1Before = commSm1Before.members.find(m => m.personId === 'test-sales');
    assert.equal(salesSm1Before.salesFirstFeeEstimatedCents, 230000);

    // Cycle 2: renewal fee 10% of 580000 = 58000 + ongoing spend 本地推 1% of 1000000 = 10000 -> 68000; test-ops spend 1% = 10000
    const commSm2Before = await (await get(`/api/finance/commission?month=${sm2}`, cookie)).json();
    const salesSm2Before = commSm2Before.members.find(m => m.personId === 'test-sales');
    const ops1Sm2Before = commSm2Before.members.find(m => m.personId === 'test-ops');
    const ops2Sm2Before = commSm2Before.members.find(m => m.personId === 'ops-2');
    assert.equal(salesSm2Before.salesRenewalEstimatedCents, 67901);
    assert.equal(ops1Sm2Before.opsSpendEstimatedCents, 9901);
    assert.equal(ops2Sm2Before.opsSpendEstimatedCents, 0);

    // Edit CRM contract: opsOwner -> ops-2, platform -> 高德, packageType -> 25口播+25混剪, rebateRate -> 6, actor -> 需要
    const st2 = (await (await get('/api/state', cookie)).json()).state;
    const st3 = structuredClone(st2);
    const cli = st3.clients.find(c => c.id === 'c-live');
    cli.name = '动态契约测试品牌（升级版）';
    cli.opsOwner = 'ops-2';
    cli.platform = '高德';
    cli.packageType = '25口播+25混剪';
    cli.rebateRate = 6;
    cli.actor = '需要';
    assert.equal((await postState(diff(st2, st3), cookie)).status, 200);

    // Verify ALL un-settled cycles (1, 2, 3) inherited the latest CRM contract
    const commSm1After = await (await get(`/api/finance/commission?month=${sm1}`, cookie)).json();
    for (const idx of [1, 2, 3]) {
      const cy = commSm1After.cycles.find(c => c.client_id === 'c-live' && c.cycle_index === idx);
      assert.ok(cy, `cycle ${idx} should exist`);
      assert.equal(cy.client_name, '动态契约测试品牌（升级版）');
      assert.equal(cy.ops_id, 'ops-2');
      assert.equal(cy.platform, '高德');
      assert.equal(cy.package_type, '25口播+25混剪');
      assert.equal(cy.pass_through_rate, 6);
      assert.equal(cy.is_rebate, 0);
      assert.equal(cy.has_actor, 1);
    }

    // Cycle 1 estimated fee commission reflects 25口播+25混剪 + 需要演员 cost (230000): (580000 - 230000) * 0.5 = 175000
    const salesSm1After = commSm1After.members.find(m => m.personId === 'test-sales');
    assert.equal(salesSm1After.salesFirstFeeEstimatedCents, 175000);

    // Cycle 2 estimated commissions reflect ops-2, 高德 (5%), and pass-through 6/12 (margin 0.5):
    // sales renewal: 58000 + 1000000 * 5% * 0.5 (25000) = 83000; ops-2 spend: 1000000 * 1% * 0.5 = 5000; test-ops spend: 0
    const commSm2After = await (await get(`/api/finance/commission?month=${sm2}`, cookie)).json();
    const salesSm2After = commSm2After.members.find(m => m.personId === 'test-sales');
    const ops1Sm2After = commSm2After.members.find(m => m.personId === 'test-ops');
    const ops2Sm2After = commSm2After.members.find(m => m.personId === 'ops-2');
    assert.equal(salesSm2After.salesRenewalEstimatedCents, 82390);
    assert.equal(ops1Sm2After.opsSpendEstimatedCents, 0);
    assert.equal(ops2Sm2After.opsSpendEstimatedCents, 4975);

    // Switch client to 已停投 -> phantom future Cycle 3 (0 renewal fee, 0 spend, 执行中) is cleaned up, while Cycles 1 & 2 remain
    const st4 = (await (await get('/api/state', cookie)).json()).state;
    const st5 = structuredClone(st4);
    const cliStop = st5.clients.find(c => c.id === 'c-live');
    cliStop.stage = '已停投';
    cliStop.serviceBreaks = [{id: 'brk-stop', pausedOn: today, resumedOn: ''}];
    assert.equal((await postState(diff(st4, st5), cookie)).status, 200);

    const commAfterStop = await (await get(`/api/finance/commission?month=${mat3.slice(0, 7)}`, cookie)).json();
    assert.ok(commAfterStop.cycles.some(c => c.client_id === 'c-live' && c.cycle_index === 1));
    assert.ok(commAfterStop.cycles.some(c => c.client_id === 'c-live' && c.cycle_index === 2));
    assert.equal(commAfterStop.cycles.some(c => c.client_id === 'c-live' && c.cycle_index === 3), false);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Slice 2: Auditing a cycle (已核算) with slim 3-field payload or locking a month materializes and permanently freezes live snapshot against subsequent CRM edits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-live-cy-s2-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const seed = structuredClone(initialFixture);
    seed.clients = [];
    seed.periods = {};
    seed.people.push(
      {id: 'ops-2', name: '二号运营', role: '运营'},
      {id: 'ops-3', name: '三号运营', role: '运营'},
    );
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 1, new Date().toISOString());

    const adminPass = 'FinAdmin#2026';
    setFinanceAccount(DB, 'finadmin', '财务主管', 'editor', adminPass);

    const started = await startTempServer(DB);
    server = started.server;
    const {get, postState, postFin, login} = createApiHelpers(started.origin);
    const cookie = await login('finadmin', adminPass);

    const launch = '2026-09-10';
    const mat1 = addDays(launch, 30); // 2026-10-10 -> 2026-10
    const mat2 = addDays(launch, 60); // 2026-11-09 -> 2026-11
    const mat3 = addDays(launch, 90); // 2026-12-09 -> 2026-12

    const st0 = (await (await get('/api/state', cookie)).json()).state;
    const st1 = structuredClone(st0);
    st1.clients.push({
      id: 'c-freeze',
      name: '快照固化品牌',
      stage: '已成交',
      cooperationMode: 'service',
      owner: 'test-sales',
      firstWonBy: 'test-sales',
      opsOwner: 'test-ops',
      firstWonAt: launch,
      paymentDate: launch,
      start: launch,
      platform: '本地推',
      packageType: '15口播+15混剪',
      price: 5800,
      firstAmount: 5800,
      platformRebateRate: 12,
      rebateRate: 0,
      actor: '不需要',
    });
    assert.equal((await postState(diff(st0, st1), cookie)).status, 200);

    const comm0 = await (await get('/api/finance/commission?month=2026-10', cookie)).json();
    const deal = comm0.deals.find(d => d.client_id === 'c-freeze');
    assert.equal((await postFin('/api/finance/deal/verify', {
      id: deal.id,
      action: 'verify',
      verifiedFeeCents: 580000,
      verifiedDate: launch,
    }, cookie)).status, 200);

    const cy1 = comm0.cycles.find(c => c.client_id === 'c-freeze' && c.cycle_index === 1);
    const cy2 = comm0.cycles.find(c => c.client_id === 'c-freeze' && c.cycle_index === 2);
    assert.ok(cy1 && cy2);

    // Simulate live workspace_state update to ops-2 / 高德 / 25口播+25混剪 / rebateRate 6 / actor 需要 BEFORE sync runs,
    // then immediately audit cy1 using the slim 3-field payload (omitting opsId, platform, packageType, passThroughRate, hasActor, serviceFeeCents)
    const wsBeforeAudit = JSON.parse(DB.sql.prepare('SELECT payload FROM workspace_state WHERE id=?').get('main').payload);
    const cBeforeAudit = wsBeforeAudit.clients.find(c => c.id === 'c-freeze');
    cBeforeAudit.opsOwner = 'ops-2';
    cBeforeAudit.platform = '高德';
    cBeforeAudit.packageType = '25口播+25混剪';
    cBeforeAudit.rebateRate = 6;
    cBeforeAudit.actor = '需要';
    DB.sql.prepare('UPDATE workspace_state SET payload=?, revision=revision+1 WHERE id=?')
      .run(JSON.stringify(wsBeforeAudit), 'main');

    assert.equal((await postFin('/api/finance/commission/cycle', {
      id: cy1.id,
      adSpendCents: 2000000,
      status: '已核算',
    }, cookie)).status, 200);

    // Prepare cy2 (2026-11) with live workspace_state change to ops-2 + interim adSpend, then lock 2026-11 WITHOUT auditing cy2
    assert.equal((await postFin('/api/finance/commission/cycle', {
      id: cy2.id,
      adSpendCents: 1000000,
      status: '待核算',
    }, cookie)).status, 200);
    // Update workspace_state directly right before lock_month to verify lock_month itself materializes live attributes onto cy2
    const wsBeforeLock = JSON.parse(DB.sql.prepare('SELECT payload FROM workspace_state WHERE id=?').get('main').payload);
    const cBeforeLock = wsBeforeLock.clients.find(c => c.id === 'c-freeze');
    cBeforeLock.name = '锁账瞬间品牌名';
    cBeforeLock.opsOwner = 'ops-2';
    cBeforeLock.platform = '小红书';
    cBeforeLock.packageType = '15混剪';
    cBeforeLock.rebateRate = 4;
    DB.sql.prepare('UPDATE workspace_state SET payload=?, revision=revision+1 WHERE id=?')
      .run(JSON.stringify(wsBeforeLock), 'main');

    assert.equal((await postFin('/api/finance/commission/lock', {month: '2026-11'}, cookie)).status, 200);

    // Now radically mutate CRM via POST /api/state to ops-3 / 本地推 / 自定义 / rebateRate 10 / actor 不需要
    const stNow = (await (await get('/api/state', cookie)).json()).state;
    const stMut = structuredClone(stNow);
    const cMut = stMut.clients.find(c => c.id === 'c-freeze');
    cMut.name = '锁账后大改名';
    cMut.opsOwner = 'ops-3';
    cMut.platform = '本地推';
    cMut.packageType = '自定义';
    cMut.rebateRate = 10;
    cMut.actor = '不需要';
    assert.equal((await postState(diff(stNow, stMut), cookie)).status, 200);

    // 1) Audited Cycle 1 (2026-10, unlocked month!) must stay 100% frozen at audit-time snapshot
    const commOct = await (await get('/api/finance/commission?month=2026-10', cookie)).json();
    const cy1After = commOct.cycles.find(c => c.id === cy1.id);
    assert.equal(cy1After.status, '已核算');
    assert.equal(cy1After.ops_id, 'ops-2');
    assert.equal(cy1After.platform, '高德');
    assert.equal(cy1After.package_type, '25口播+25混剪');
    assert.equal(cy1After.pass_through_rate, 6);
    assert.equal(cy1After.has_actor, 1);
    assert.equal(cy1After.service_fee_cents, 580000);
    const salesOct = commOct.members.find(m => m.personId === 'test-sales');
    // Fee comm: (580000 - 230000) * 0.5 = 175000; Spend comm: 2000000 * 7% (高德 tier 0~2) * 0.5 (margin 6/12) = 70000
    assert.equal(salesOct.salesFirstFeeConfirmedCents, 175000);
    assert.equal(salesOct.salesSpendConfirmedCents, 67633);
    const ops2Oct = commOct.members.find(m => m.personId === 'ops-2');
    assert.equal(ops2Oct.opsSpendConfirmedCents, 9950); // 2000000 - 2000000 / 1.005
    assert.equal(commOct.members.find(m => m.personId === 'ops-3').opsSpendConfirmedCents, 0);

    // 2) Locked Month 2026-11 payroll AND Cycle 2 row (even when viewed from unlocked 2026-12!) must stay frozen at lock-time snapshot
    const commNov = await (await get('/api/finance/commission?month=2026-11', cookie)).json();
    assert.equal(commNov.locked, true);
    const ops2Nov = commNov.members.find(m => m.personId === 'ops-2');
    // margin = (12 - 4) / 12 = 2/3 -> 1000000 - 1000000 / (1 + 0.01 * 2/3) = 6623
    assert.equal(ops2Nov.opsSpendEstimatedCents, 6623);
    assert.equal(commNov.members.find(m => m.personId === 'ops-3').opsSpendEstimatedCents, 0);

    const commDec = await (await get(`/api/finance/commission?month=${mat3.slice(0, 7)}`, cookie)).json();
    const cy2ViewedFromDec = commDec.cycles.find(c => c.id === cy2.id);
    assert.equal(cy2ViewedFromDec.client_name, '锁账瞬间品牌名');
    assert.equal(cy2ViewedFromDec.ops_id, 'ops-2');
    assert.equal(cy2ViewedFromDec.platform, '小红书');
    assert.equal(cy2ViewedFromDec.package_type, '15混剪');
    assert.equal(cy2ViewedFromDec.pass_through_rate, 4);

    // Meanwhile, Cycle 3 (2026-12, un-settled & unlocked) DOES inherit the latest post-lock CRM edits!
    const cy3ViewedFromDec = commDec.cycles.find(c => c.client_id === 'c-freeze' && c.cycle_index === 3);
    assert.ok(cy3ViewedFromDec);
    assert.equal(cy3ViewedFromDec.client_name, '锁账后大改名');
    assert.equal(cy3ViewedFromDec.ops_id, 'ops-3');
    assert.equal(cy3ViewedFromDec.platform, '本地推');
    assert.equal(cy3ViewedFromDec.pass_through_rate, 10);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Slice 3: computeMonthlyPayroll attaches exact 30-day windowFromDate, windowToDate, and confirmed windowSpendCents per cycle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-live-cy-s3-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const seed = structuredClone(initialFixture);
    seed.clients = [];
    seed.periods = {};
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 1, new Date().toISOString());

    const adminPass = 'FinAdmin#2026';
    setFinanceAccount(DB, 'finadmin', '财务主管', 'editor', adminPass);

    const started = await startTempServer(DB);
    server = started.server;
    const {get, postState, postFin, login} = createApiHelpers(started.origin);
    const cookie = await login('finadmin', adminPass);

    const st0 = (await (await get('/api/state', cookie)).json()).state;
    const st1 = structuredClone(st0);
    st1.clients.push({
      id: 'c-spend',
      name: '窗口消耗参考品牌',
      stage: '已成交',
      cooperationMode: 'rebate',
      owner: 'test-sales',
      firstWonBy: 'test-sales',
      opsOwner: 'test-ops',
      firstWonAt: '2026-10-10',
      paymentDate: '2026-10-10',
      start: '2026-10-10',
      platform: '本地推',
      packageType: '纯返点投放',
      price: 0,
      firstAmount: 0,
      platformRebateRate: 12,
      rebateRate: 6,
    });
    assert.equal((await postState(diff(st0, st1), cookie)).status, 200);

    const entries = [
      {date: '2026-10-09', direction: '-', amountCents: -500000, category: '投放消耗', status: '已确认'}, // before cy1
      {date: '2026-10-10', direction: '-', amountCents: -350000, category: '投放消耗', status: '已确认'}, // cy1 start
      {date: '2026-11-08', direction: '-', amountCents: -650000, category: '投放消耗', status: '已确认'}, // cy1 end
      {date: '2026-10-20', direction: '-', amountCents: -999900, category: '投放消耗', status: '待复核'}, // unconfirmed
      {date: '2026-10-25', direction: '+', amountCents: 1000000, category: '广告充值', status: '已确认'}, // non-spend
      {date: '2026-11-09', direction: '-', amountCents: -420000, category: '投放消耗', status: '已确认'}, // cy2 start
    ];
    for (const e of entries) {
      const res = await postFin('/api/finance/entry', {
        ...e,
        type: e.category,
        customer: '窗口消耗参考品牌',
        customerId: 'c-spend',
        account: '渠道B对公备款',
      }, cookie);
      assert.equal(res.status, 200);
    }

    const comm11 = await (await get('/api/finance/commission?month=2026-11', cookie)).json();
    const cy1 = comm11.cycles.find(c => c.client_id === 'c-spend' && c.cycle_index === 1);
    const cyTail11 = comm11.cycles.find(c => c.client_id === 'c-spend' && c.cycle_index === 202611);
    const cy2 = comm11.cycles.find(c => c.client_id === 'c-spend' && c.cycle_index === 2);
    assert.ok(cy1 && cyTail11 && cy2);

    assert.equal(cy1.windowFromDate, '2026-10-10');
    assert.equal(cy1.windowToDate, '2026-11-08');
    assert.equal(cy1.windowSpendCents, 1000000);
    assert.equal(cy1.windowSpendEntryCount, 2);

    // Ongoing tail after cycle 1 maturity (2026-11-09 .. 2026-11-30) picks up the 2026-11-09 spend
    assert.equal(cyTail11.windowFromDate, '2026-11-09');
    assert.equal(cyTail11.windowToDate, '2026-11-30');
    assert.equal(cyTail11.windowSpendCents, 420000);
    assert.equal(cyTail11.windowSpendEntryCount, 1);

    // Cycle 2 settling in 2026-12 uses calendar month [2026-12-01, 2026-12-31]
    assert.equal(cy2.windowFromDate, '2026-12-01');
    assert.equal(cy2.windowToDate, '2026-12-31');
    assert.equal(cy2.windowSpendCents, 0);
    assert.equal(cy2.windowSpendEntryCount, 0);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Slice 4: GET /api/finance/commission, GET /api/sales-board, and GET /api/my/performance perform zero SQLite writes even on un-synced seeded workspace_state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-live-cy-s4-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const today = shanghaiToday();
    const launch = addDays(today, -35);
    const dealMonth = launch.slice(0, 7);
    const settle1Month = addDays(launch, 30).slice(0, 7);

    const seed = structuredClone(initialFixture);
    seed.clients = [
      {
        id: 'c-seeded',
        name: '纯只读投影测试客户',
        stage: '已成交',
        cooperationMode: 'service',
        owner: 'test-sales',
        firstWonBy: 'test-sales',
        opsOwner: 'test-ops',
        firstWonAt: launch,
        paymentDate: launch,
        start: launch,
        platform: '本地推',
        packageType: '15口播+15混剪',
        price: 3800,
        firstAmount: 3800,
        platformRebateRate: 12,
        rebateRate: 0,
        actor: '不需要',
      },
    ];
    seed.periods = {};
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 1, new Date().toISOString());

    const adminPass = 'FinAdmin#2026';
    setFinanceAccount(DB, 'finadmin', '财务主管', 'editor', adminPass);

    const started = await startTempServer(DB);
    server = started.server;
    const {get, postFin, login} = createApiHelpers(started.origin);
    const cookie = await login('finadmin', adminPass);

    // Confirm no deals or cycles exist in SQLite yet
    assert.equal(DB.sql.prepare('SELECT COUNT(*) AS c FROM sales_deals').get().c, 0);
    assert.equal(DB.sql.prepare('SELECT COUNT(*) AS c FROM finance_commission_cycles').get().c, 0);

    const tcBefore = DB.sql.prepare('SELECT total_changes() AS tc').get().tc;
    DB.sql.exec('PRAGMA query_only = ON');
    let boardBody;
    let commBody;
    let myPerfBody;
    try {
      const boardRes = await get(`/api/sales-board?month=${dealMonth}`, cookie);
      assert.equal(boardRes.status, 200);
      boardBody = await boardRes.json();

      const commRes = await get(`/api/finance/commission?month=${settle1Month}`, cookie);
      assert.equal(commRes.status, 200);
      commBody = await commRes.json();

      const myRes = await get(`/api/my/performance?month=${settle1Month}&personId=test-sales`, cookie);
      assert.equal(myRes.status, 200);
      myPerfBody = await myRes.json();
    } finally {
      DB.sql.exec('PRAGMA query_only = OFF');
    }

    const tcAfter = DB.sql.prepare('SELECT total_changes() AS tc').get().tc;
    assert.equal(tcAfter, tcBefore, 'GET endpoints must execute zero SQLite mutations');
    assert.equal(DB.sql.prepare('SELECT COUNT(*) AS c FROM sales_deals').get().c, 0);
    assert.equal(DB.sql.prepare('SELECT COUNT(*) AS c FROM finance_commission_cycles').get().c, 0);

    // Assert projected read-only data is 100% accurate
    assert.equal(boardBody.totalDeals, 1);
    assert.equal(boardBody.pendingDeals, 1);
    const salesRank = boardBody.rankings.find(r => r.salesId === 'test-sales');
    assert.equal(salesRank.dealCount, 1);

    const seededDeal = commBody.deals.find(d => d.client_id === 'c-seeded');
    const seededCy1 = commBody.cycles.find(c => c.client_id === 'c-seeded' && c.cycle_index === 1);
    assert.ok(seededDeal && seededCy1);
    assert.equal(seededCy1.status, '待核算');
    const salesMember = commBody.members.find(m => m.personId === 'test-sales');
    assert.equal(salesMember.salesFirstFeeEstimatedCents, 130000);
    assert.equal(myPerfBody.member.salesFirstFeeEstimatedCents, 130000);

    // Subsequent POST write endpoints seamlessly materialize and verify/audit using the projected IDs
    const verifyRes = await postFin('/api/finance/deal/verify', {
      id: seededDeal.id,
      action: 'verify',
      verifiedFeeCents: 380000,
      verifiedDate: launch,
    }, cookie);
    assert.equal(verifyRes.status, 200);

    const auditRes = await postFin('/api/finance/commission/cycle', {
      id: seededCy1.id,
      adSpendCents: 1000000,
      status: '已核算',
    }, cookie);
    assert.equal(auditRes.status, 200);

    DB.sql.exec('PRAGMA query_only = ON');
    try {
      const commAfter = await (await get(`/api/finance/commission?month=${settle1Month}`, cookie)).json();
      const salesAfter = commAfter.members.find(m => m.personId === 'test-sales');
      assert.equal(salesAfter.salesFirstFeeConfirmedCents, 130000);
      assert.equal(salesAfter.salesSpendConfirmedCents, 29126);
    } finally {
      DB.sql.exec('PRAGMA query_only = OFF');
    }
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

function bootFinanceCycleHarness({financeHtml, financeJs, origin, cookie}) {
  // Extract #comm-cycle-dialog markup to verify exact HTML structure
  const dialogMatch = financeHtml.match(/<dialog id="comm-cycle-dialog"[\s\S]*?<\/dialog>/);
  assert.ok(dialogMatch, 'expected #comm-cycle-dialog in finance.html');
  const dialogHtml = dialogMatch[0];

  const elements = new Map();
  const makeField = (name, value = '') => {
    const listeners = new Map();
    const base = {
      name,
      value,
      checked: false,
      disabled: false,
      hidden: false,
      readOnly: false,
      required: false,
      placeholder: '',
      options: [],
      dataset: {},
      classList: {toggle() {}, add() {}, remove() {}},
      set innerHTML(html) {
        this._innerHTML = String(html);
        const opts = [];
        for (const m of this._innerHTML.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)) {
          opts.push({value: m[1], textContent: m[2]});
        }
        this.options = opts;
      },
      get innerHTML() {
        return this._innerHTML || '';
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, extra = {}) {
        for (const fn of listeners.get(type) || []) {
          fn({type, target: proxy, currentTarget: proxy, preventDefault() {}, ...extra});
        }
      },
      closest() {
        return null;
      },
      querySelector(sel) {
        return getEl(sel);
      },
      querySelectorAll() {
        return [];
      },
    };
    const proxy = new Proxy(base, {
      get(target, prop, receiver) {
        if (prop in target || typeof prop === 'symbol') return Reflect.get(target, prop, receiver);
        const child = makeField(String(prop), '');
        target[prop] = child;
        return child;
      },
    });
    return proxy;
  };

  const getEl = id => {
    if (!elements.has(id)) {
      const el = makeField(id, '');
      el.id = id;
      el.open = false;
      el.textContent = '';
      el.className = '';
      el.files = [];
      el.showModal = () => { el.open = true; };
      el.close = () => { el.open = false; };
      el.reset = () => {};
      elements.set(id, el);
    }
    return elements.get(id);
  };

  // Wire #comm-cycle-form named controls
  const cycleForm = getEl('comm-cycle-form');
  const formFields = {
    adSpend: makeField('adSpend', '0'),
    costOverride: makeField('costOverride', ''),
    coSalesId: getEl('cycle-co-sales'),
    coSalesPct: makeField('coSalesPct', ''),
    coOpsId: getEl('cycle-co-ops'),
    coOpsPct: makeField('coOpsPct', ''),
    status: makeField('status', '已核算'),
    note: makeField('note', ''),
  };
  formFields.coSalesId.name = 'coSalesId';
  formFields.coOpsId.name = 'coOpsId';
  Object.assign(cycleForm, formFields);
  cycleForm._fields = formFields;

  // Wire other forms accessed at top-level of finance.js so script boots cleanly
  for (const fid of ['fixed-expense-form', 'reimburse-form', 'manual-cycle-form']) {
    const f = getEl(fid);
    f.status = makeField('status', '');
    f.packageType = makeField('packageType', '');
    f.passThroughRate = makeField('passThroughRate', '');
  }
  const importForm = getEl('import-form');
  importForm.querySelector = () => makeField('importMode', 'append');
  importForm.querySelectorAll = () => [];

  class MockFormData {
    constructor(form) {
      this._map = new Map();
      if (form && form._fields) {
        for (const [k, ctrl] of Object.entries(form._fields)) {
          this._map.set(k, String(ctrl.value ?? ''));
        }
      }
    }
    get(k) { return this._map.get(k) ?? null; }
    [Symbol.iterator]() { return this._map.entries(); }
  }

  const sandbox = {
    console,
    Intl,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    Error,
    Promise,
    Uint8Array,
    Blob,
    URL,
    FormData: MockFormData,
    setTimeout,
    clearTimeout,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    location: {hash: '', pathname: '/finance/', search: ''},
    window: {addEventListener() {}},
    document: {
      getElementById: id => getEl(id),
      querySelector: sel => getEl(sel),
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => makeField('tmp'),
    },
    fetch: (urlStr, opts = {}) => {
      const fullUrl = urlStr.startsWith('http') ? urlStr : origin + urlStr;
      return fetch(fullUrl, {
        ...opts,
        headers: {
          Origin: origin,
          Cookie: cookie,
          ...(opts.headers || {}),
        },
      });
    },
  };
  sandbox.window.ZLNotifications = null;
  vm.createContext(sandbox);
  // Prevent initial auto-load race by running finance.js without trailing `load();`
  const bootCode = financeJs.replace(/\bload\(\);\s*$/, '');
  vm.runInContext(bootCode, sandbox);

  return {dialogHtml, sandbox, getEl, cycleForm, formFields};
}

test('Slice 5: Streamlined 3-field comm-cycle-dialog renders read-only CRM/billing summary, 1-click fills windowSpendCents, auto-toggles splits details, and freezes cycle cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-live-cy-s5-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const seed = structuredClone(initialFixture);
    seed.clients = [];
    seed.periods = {};
    seed.people.push({id: 'sales-2', name: '协同销售乙', role: '销售'});
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 1, new Date().toISOString());

    const adminPass = 'FinAdmin#2026';
    setFinanceAccount(DB, 'finadmin', '财务主管', 'editor', adminPass);

    const started = await startTempServer(DB);
    server = started.server;
    const {get, postState, postFin, login} = createApiHelpers(started.origin);
    const cookie = await login('finadmin', adminPass);

    const st0 = (await (await get('/api/state', cookie)).json()).state;
    const st1 = structuredClone(st0);
    st1.clients.push({
      id: 'c-modal',
      name: '极简弹窗验收品牌',
      stage: '已成交',
      cooperationMode: 'service',
      owner: 'test-sales',
      firstWonBy: 'test-sales',
      opsOwner: 'test-ops',
      firstWonAt: '2026-10-10',
      paymentDate: '2026-10-10',
      start: '2026-10-10',
      platform: '小红书',
      packageType: '25口播+25混剪',
      price: 5800,
      firstAmount: 5800,
      platformRebateRate: 12,
      rebateRate: 6,
      actor: '需要',
    });
    assert.equal((await postState(diff(st0, st1), cookie)).status, 200);

    const commInit = await (await get('/api/finance/commission?month=2026-11', cookie)).json();
    const deal = commInit.deals.find(d => d.client_id === 'c-modal');
    assert.equal((await postFin('/api/finance/deal/verify', {
      id: deal.id,
      action: 'verify',
      verifiedFeeCents: 580000,
      verifiedDate: '2026-10-10',
    }, cookie)).status, 200);

    // Confirm two 投放消耗 entries in Cycle 1 window [2026-10-10, 2026-11-08] totaling ¥13,500.00
    for (const amt of [-800000, -550000]) {
      assert.equal((await postFin('/api/finance/entry', {
        date: '2026-10-20',
        customer: '极简弹窗验收品牌',
        customerId: 'c-modal',
        direction: '-',
        amountCents: amt,
        category: '投放消耗',
        type: '投放消耗',
        status: '已确认',
        account: '渠道B对公备款',
      }, cookie)).status, 200);
    }

    const financeHtml = await (await get('/finance/')).text();
    const financeJs = await (await get('/finance.js')).text();
    const {dialogHtml, sandbox, getEl, cycleForm, formFields} = bootFinanceCycleHarness({
      financeHtml,
      financeJs,
      origin: started.origin,
      cookie,
    });

    // 1) Verify HTML form wall of 13 inputs is replaced with read-only summary + 3 core sections
    assert.match(dialogHtml, /客户契约与实收摘要/);
    assert.match(dialogHtml, /id="comm-fill-window-spend"/);
    assert.match(dialogHtml, /<details[^>]*id="comm-cycle-advanced"/);
    assert.equal(/name="serviceFee"/.test(dialogHtml), false, 'serviceFee input must be removed from comm-cycle-dialog');
    assert.equal(/name="platform"/.test(dialogHtml), false, 'platform select must be removed from comm-cycle-dialog');
    assert.equal(/name="packageType"/.test(dialogHtml), false, 'packageType select must be removed from comm-cycle-dialog');
    assert.equal(/name="passThroughRate"/.test(dialogHtml), false, 'passThroughRate input must be removed from comm-cycle-dialog');
    assert.equal(/name="hasActor"/.test(dialogHtml), false, 'hasActor checkbox must be removed from comm-cycle-dialog');
    assert.equal(/name="platformRebateRate"/.test(dialogHtml), false, 'platformRebateRate input must be removed from comm-cycle-dialog');
    assert.equal(/comm-cycle-agency-rebate-wrap/.test(dialogHtml), false, 'comm-cycle-agency-rebate-wrap must be removed from comm-cycle-dialog');

    // 2) Load commission data in VM and open Cycle 1 modal
    getEl('comm-month').value = '2026-11';
    vm.runInContext('commMonthManual = true;', sandbox);
    await vm.runInContext('loadCommission()', sandbox);
    const cy1Id = vm.runInContext("commData.cycles.find(c => c.client_id === 'c-modal' && c.cycle_index === 1).id", sandbox);
    vm.runInContext(`openCycleModal(${JSON.stringify(cy1Id)})`, sandbox);

    assert.equal(getEl('comm-cycle-dialog').open, true);
    const summaryHtml = getEl('comm-cycle-summary').innerHTML || getEl('comm-cycle-summary').textContent;
    assert.match(summaryHtml, /极简弹窗验收品牌/);
    assert.match(summaryHtml, /2026-10-10\s*~\s*2026-11-08/);
    assert.match(summaryHtml, /小红书/);
    assert.match(summaryHtml, /25口播\+25混剪/);
    assert.match(summaryHtml, /含演员/);
    assert.match(summaryHtml, /6%/);
    assert.match(summaryHtml, /5,800\.00/);
    assert.match(getEl('comm-window-spend-text').textContent, /13,500\.00/);
    assert.equal(getEl('comm-cycle-cost-wrap').hidden, false);
    assert.equal(getEl('comm-cycle-advanced').open, false);
    assert.equal(formFields.status.value, '已核算');

    // 3) Click 一键填入 (#comm-fill-window-spend) -> populates adSpend with 13500.00, then submit form!
    getEl('comm-fill-window-spend').dispatch('click');
    assert.equal(formFields.adSpend.value, '13500.00');

    let submitPromise = null;
    cycleForm.addEventListener = cycleForm.addEventListener; // already registered during boot
    // Trigger submit and wait for async request + reload
    cycleForm.dispatch('submit');
    await new Promise(r => setTimeout(r, 120));

    const commAfterSubmit = await (await get('/api/finance/commission?month=2026-11', cookie)).json();
    const cy1After = commAfterSubmit.cycles.find(c => c.id === cy1Id);
    assert.equal(cy1After.status, '已核算');
    assert.equal(cy1After.ad_spend_cents, 1350000);
    assert.equal(cy1After.platform, '小红书');
    assert.equal(cy1After.package_type, '25口播+25混剪');
    assert.equal(cy1After.pass_through_rate, 6);
    assert.equal(cy1After.has_actor, 1);

    // 4) Cycle 2 with existing co-sales split: hides costOverride and auto-opens <details id="comm-cycle-advanced">
    const cy2 = commAfterSubmit.cycles.find(c => c.client_id === 'c-modal' && c.cycle_index === 2);
    assert.ok(cy2);
    assert.equal((await postFin('/api/finance/commission/cycle', {
      id: cy2.id,
      adSpendCents: 500000,
      salesSplits: [{personId: 'test-sales', ratio: 0.6}, {personId: 'sales-2', ratio: 0.4}],
      status: '待核算',
    }, cookie)).status, 200);

    await vm.runInContext('loadCommission()', sandbox);
    vm.runInContext(`openCycleModal(${JSON.stringify(cy2.id)})`, sandbox);
    assert.equal(getEl('comm-cycle-cost-wrap').hidden, true);
    assert.equal(getEl('comm-cycle-advanced').open, true);
    assert.equal(formFields.coSalesId.value, 'sales-2');
    assert.equal(String(formFields.coSalesPct.value), '40');
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Regression (Review #1 & #4): mid-month serviceBreaks pause skips cycle whose maturity_date falls inside pause, preserves pre-pause matured cycle on stop, removes isNonServiceClient, and uses 纯返点代投', async () => {
  const commMod = await import('../lib/commission-service.mjs');
  assert.equal('isNonServiceClient' in commMod, false, 'isNonServiceClient middle-man must be removed');

  const dir = mkdtempSync(join(tmpdir(), 'zl-live-cy-reg-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const seed = structuredClone(initialFixture);
    seed.clients = [];
    seed.periods = {};
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 1, new Date().toISOString());

    const adminPass = 'FinAdmin#2026';
    setFinanceAccount(DB, 'finadmin', '财务主管', 'editor', adminPass);

    const started = await startTempServer(DB);
    server = started.server;
    const {get, postState, login} = createApiHelpers(started.origin);
    const cookie = await login('finadmin', adminPass);

    const today = shanghaiToday();
    // Launch 95 days ago:
    // Cycle 1 mat1 = today - 65 (active)
    // Cycle 2 mat2 = today - 35 (paused! Paused from mat2 - 2 to mat2 + 2 -> only 4 days paused, so calendar month of mat2 is NOT wholly paused!)
    // Cycle 3 mat3 = today - 5  (resumed! Active on mat3)
    const launch = addDays(today, -95);
    const mat2 = addDays(launch, 60);
    const pausedOn = addDays(mat2, -2);
    const resumedOn = addDays(mat2, 2);

    const st0 = (await (await get('/api/state', cookie)).json()).state;
    const st1 = structuredClone(st0);
    st1.clients.push({
      id: 'c-midpause',
      name: '月中短暂停服纯返点品牌',
      stage: '已成交',
      cooperationMode: 'rebate',
      owner: 'test-sales',
      firstWonBy: 'test-sales',
      opsOwner: 'test-ops',
      firstWonAt: launch,
      paymentDate: launch,
      start: launch,
      serviceBreaks: [{id: 'brk-mid', pausedOn, resumedOn}],
      platform: '本地推',
      packageType: '纯返点投放',
      price: 0,
      firstAmount: 0,
      platformRebateRate: 12,
      rebateRate: 8,
      actor: '不需要',
    });
    assert.equal((await postState(diff(st0, st1), cookie)).status, 200);

    // 1. Glossary term check on auto-created sales_deal finance entry note & cycle renewalStatus
    const dealEntryRow = DB.sql.prepare("SELECT payload FROM finance_entries WHERE customer_id='c-midpause' AND linked_type='sales_deal'").get();
    assert.ok(dealEntryRow);
    const dealEntry = JSON.parse(dealEntryRow.payload);
    assert.match(dealEntry.note, /纯返点代投/);
    assert.equal(dealEntry.note.includes('返点户'), false);

    // 2. Cycle 2 (mat2 inside 4-day mid-month pause) MUST be skipped, while Cycle 1 and Cycle 3 ARE generated!
    const comm = await (await get(`/api/finance/commission?month=${today.slice(0, 7)}`, cookie)).json();
    const c1 = comm.cycles.find(c => c.client_id === 'c-midpause' && c.cycle_index === 1);
    const c2 = comm.cycles.find(c => c.client_id === 'c-midpause' && c.cycle_index === 2);
    const c3 = comm.cycles.find(c => c.client_id === 'c-midpause' && c.cycle_index === 3);
    assert.ok(c1, 'Cycle 1 before pause should exist');
    assert.equal(c2, undefined, 'Cycle 2 maturing inside mid-month serviceBreak must NOT be generated');
    assert.ok(c3, 'Cycle 3 maturing after resumedOn should exist');
    assert.equal(c3.renewalStatus, '纯返点代投');

    // 3. Stopping client today (after Cycle 3 already matured 5 days ago) preserves Cycle 3 while cleaning up future Cycle 4
    const st2 = (await (await get('/api/state', cookie)).json()).state;
    const st3 = structuredClone(st2);
    const clStop = st3.clients.find(c => c.id === 'c-midpause');
    clStop.stage = '已停投';
    clStop.serviceBreaks.push({id: 'brk-end', pausedOn: today, resumedOn: ''});
    assert.equal((await postState(diff(st2, st3), cookie)).status, 200);

    const commStopped = await (await get(`/api/finance/commission?month=${today.slice(0, 7)}`, cookie)).json();
    assert.ok(commStopped.cycles.some(c => c.client_id === 'c-midpause' && c.cycle_index === 3), 'Pre-stop matured Cycle 3 must be preserved');
    assert.equal(commStopped.cycles.some(c => c.client_id === 'c-midpause' && c.cycle_index === 4), false, 'Post-stop future Cycle 4 must be cleaned up');
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});




