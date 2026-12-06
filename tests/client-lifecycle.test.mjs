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
import {addDays, shanghaiToday, shiftMonth as shiftCommMonth} from '../lib/commission-service.mjs';
import {diff, validateState} from '../lib/shared-core.mjs';
import {
  billingIntervals,
  classifyClient,
  currentBillingStart,
  currentServiceStart,
  dueDateForMonth,
  inferCooperationMode,
  isManagedServiceClient,
  isPausedForMonth,
  isPureRebateClient,
  monthlyChargeDates,
  overlapsServiceMonth,
  serviceIntervals,
} from '../lib/client-lifecycle.mjs';

test('Slice 1.1: inferCooperationMode, orthogonal service/rebate predicates, and classifyClient routing', () => {
  // Explicit cooperationMode always wins
  assert.equal(inferCooperationMode({cooperationMode: 'service', price: 0, rebateRate: 10, packageType: '纯返点投放'}), 'service');
  assert.equal(inferCooperationMode({cooperationMode: 'rebate', price: 3800, rebateRate: 0, packageType: '15口播+15混剪'}), 'rebate');

  // Legacy managed-service client paying monthly fee who ALSO gets customer ad rebate -> 'service' (NOT 'rebate'!)
  const managedWithRebate = {
    id: 'c-managed-rebate',
    name: '代运营加返点客户',
    stage: '已成交',
    price: 3800,
    rebateRate: 8,
    packageType: '15口播+15混剪',
    start: '2026-11-10',
  };
  assert.equal(inferCooperationMode(managedWithRebate), 'service');
  assert.equal(isManagedServiceClient(managedWithRebate), true);
  assert.equal(isPureRebateClient(managedWithRebate), false);

  // Legacy pure-rebate clients
  const zeroFeeRebate = {id: 'c-zero', stage: '已成交', price: 0, rebateRate: 8};
  const pkgPureRebate = {id: 'c-pkg', stage: '已成交', packageType: '纯返点投放', rebateRate: 0};
  const rebateOnlyNoPrice = {id: 'c-reb-only', stage: '已成交', rebateRate: 6};
  const legacyPlanWithRebate = {id: 'c-plan', stage: '已成交', plan: '标准版', rebateRate: 5};
  assert.equal(inferCooperationMode(zeroFeeRebate), 'rebate');
  assert.equal(inferCooperationMode(pkgPureRebate), 'rebate');
  assert.equal(inferCooperationMode(rebateOnlyNoPrice), 'rebate');
  assert.equal(inferCooperationMode(legacyPlanWithRebate), 'service');
  assert.equal(isPureRebateClient(zeroFeeRebate), true);
  assert.equal(isManagedServiceClient(zeroFeeRebate), false);

  // Presales and stopped clients are neither active managed-service nor active pure-rebate
  const presales = {id: 'c-lead', stage: '已报价', cooperationMode: 'service', price: 3800};
  const stopped = {id: 'c-stop', stage: '已停投', cooperationMode: 'service', price: 3800};
  assert.equal(isManagedServiceClient(presales), false);
  assert.equal(isPureRebateClient(presales), false);
  assert.equal(isManagedServiceClient(stopped), false);
  assert.equal(isPureRebateClient(stopped), false);

  // classifyClient produces view bucket, phaseLabel, and routeLabel
  const cManaged = classifyClient(managedWithRebate, {asOf: '2026-11-20'});
  assert.equal(cManaged.cooperationMode, 'service');
  assert.equal(cManaged.view, 'service');
  assert.equal(cManaged.phaseLabel, '首月服务');
  assert.equal(cManaged.routeLabel, '在服务客户 · 首月服务');

  const cManagedRenewed = classifyClient(managedWithRebate, {asOf: '2026-12-15'});
  assert.equal(cManagedRenewed.phaseLabel, '已合作');
  assert.equal(cManagedRenewed.routeLabel, '在服务客户 · 已合作');

  const cRebate = classifyClient(zeroFeeRebate, {asOf: '2026-11-20'});
  assert.equal(cRebate.cooperationMode, 'rebate');
  assert.equal(cRebate.view, 'rebate');
  assert.equal(cRebate.phaseLabel, '纯返点代投');
  assert.equal(cRebate.routeLabel, '无服务客户 · 纯返点代投');

  const cStopped = classifyClient(stopped, {asOf: '2026-11-20'});
  assert.equal(cStopped.view, 'stopped');
  assert.equal(cStopped.phaseLabel, '已停投');
  assert.equal(cStopped.routeLabel, '无服务客户 · 已停投');

  const cPresales = classifyClient(presales, {asOf: '2026-11-20'});
  assert.equal(cPresales.view, 'presales');
  assert.equal(cPresales.phaseLabel, '已报价');
  assert.equal(cPresales.routeLabel, '销售跟进 · 已报价');
});

test('Slice 1.2: serviceIntervals, overlapsServiceMonth, and isPausedForMonth handle rebateRate and serviceBreaks orthogonally', () => {
  const managedWithRebate = {
    id: 'm1',
    stage: '已成交',
    cooperationMode: 'service',
    price: 3800,
    rebateRate: 8,
    start: '2026-10-05',
  };
  assert.deepEqual(serviceIntervals(managedWithRebate), [{start: '2026-10-05', end: ''}]);
  assert.equal(currentServiceStart(managedWithRebate), '2026-10-05');
  assert.equal(overlapsServiceMonth(managedWithRebate, '2026-11', '2026-11-20'), true);
  assert.equal(isPausedForMonth(managedWithRebate, '2026-09'), true);
  assert.equal(isPausedForMonth(managedWithRebate, '2026-10'), false);
  assert.equal(isPausedForMonth(managedWithRebate, '2026-11'), false);

  const activePureRebate = {
    id: 'r1',
    stage: '已成交',
    cooperationMode: 'rebate',
    price: 0,
    rebateRate: 8,
    start: '2026-10-05',
  };
  // Pure rebate does not enter managed content-service view, yet is NOT paused for commission cycles
  assert.deepEqual(serviceIntervals(activePureRebate), []);
  assert.equal(overlapsServiceMonth(activePureRebate, '2026-11', '2026-11-20'), false);
  assert.equal(isPausedForMonth(activePureRebate, '2026-09'), true);
  assert.equal(isPausedForMonth(activePureRebate, '2026-10'), false);
  assert.equal(isPausedForMonth(activePureRebate, '2026-11'), false);

  // Pure-rebate client with serviceBreaks (paused throughout Nov, resumed in Dec)
  const pausedThenResumedRebate = {
    ...activePureRebate,
    serviceBreaks: [{id: 'b1', pausedOn: '2026-10-25', resumedOn: '2026-12-03'}],
  };
  assert.equal(isPausedForMonth(pausedThenResumedRebate, '2026-10'), false);
  assert.equal(isPausedForMonth(pausedThenResumedRebate, '2026-11'), true);
  assert.equal(isPausedForMonth(pausedThenResumedRebate, '2026-12'), false);

  // Stopped client after pause
  const stoppedManaged = {
    ...managedWithRebate,
    stage: '已停投',
    serviceBreaks: [{id: 'b1', pausedOn: '2026-10-25', resumedOn: ''}],
  };
  assert.deepEqual(serviceIntervals(stoppedManaged), [{start: '2026-10-05', end: '2026-10-25'}]);
  assert.equal(currentServiceStart(stoppedManaged), '');
  assert.equal(overlapsServiceMonth(stoppedManaged, '2026-10', '2026-11-20'), true);
  assert.equal(overlapsServiceMonth(stoppedManaged, '2026-11', '2026-11-20'), false);
  assert.equal(isPausedForMonth(stoppedManaged, '2026-11'), true);
});

test('Slice 1.3: billingIntervals, currentBillingStart, monthlyChargeDates, and dueDateForMonth respect resumed serviceBreaks anchors', () => {
  assert.equal(dueDateForMonth('2026-01-31', '2026-02'), '2026-02-28');
  assert.equal(dueDateForMonth('2026-03-15', '2026-02'), null);

  const resumedClient = {
    id: 'c-resumed',
    stage: '已成交',
    cooperationMode: 'service',
    price: 3800,
    rebateRate: 8,
    serviceStartedOn: '2026-09-01',
    start: '2026-09-05',
    serviceBreaks: [{id: 'b1', pausedOn: '2026-10-10', resumedOn: '2026-11-20'}],
  };

  assert.deepEqual(billingIntervals(resumedClient), [
    {start: '2026-09-05', end: '2026-10-10'},
    {start: '2026-11-20', end: ''},
  ]);
  assert.equal(currentBillingStart(resumedClient), '2026-11-20');
  assert.deepEqual(monthlyChargeDates(resumedClient, '2026-09'), ['2026-09-05']);
  assert.deepEqual(monthlyChargeDates(resumedClient, '2026-10'), ['2026-10-05']);
  assert.deepEqual(monthlyChargeDates(resumedClient, '2026-11'), ['2026-11-20']);
  assert.deepEqual(monthlyChargeDates(resumedClient, '2026-12'), ['2026-12-20']);

  const pausedMidMonthBeforeAnchor = {
    ...resumedClient,
    stage: '已停投',
    serviceBreaks: [{id: 'b1', pausedOn: '2026-10-03', resumedOn: ''}],
  };
  assert.equal(currentBillingStart(pausedMidMonthBeforeAnchor), '');
  assert.deepEqual(monthlyChargeDates(pausedMidMonthBeforeAnchor, '2026-10'), []);

  const pureRebate = {
    id: 'c-pure',
    stage: '已成交',
    cooperationMode: 'rebate',
    price: 0,
    rebateRate: 8,
    start: '2026-09-05',
  };
  assert.deepEqual(billingIntervals(pureRebate), []);
  assert.equal(currentBillingStart(pureRebate), '');
  assert.deepEqual(monthlyChargeDates(pureRebate, '2026-10'), []);
});

test('Slice 1.4: shared-core validateState enforces cooperationMode enum and serviceBreaks resume rule on managed-service clients with rebateRate > 0', () => {
  const base = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));

  for (const mode of [undefined, '', 'service', 'rebate']) {
    const valid = structuredClone(base);
    if (mode === undefined) delete valid.clients[0].cooperationMode;
    else valid.clients[0].cooperationMode = mode;
    assert.doesNotThrow(() => validateState(valid));
  }

  const invalidMode = structuredClone(base);
  invalidMode.clients[0].cooperationMode = 'hybrid';
  assert.throws(() => validateState(invalidMode), /合作模式/);

  // Managed-service client paying ¥3,800 with 8% customer rebate CANNOT stay in 已成交 with an unresumed serviceBreak
  const unresumedManagedWithRebate = structuredClone(base);
  unresumedManagedWithRebate.clients[0] = {
    ...unresumedManagedWithRebate.clients[0],
    stage: '已成交',
    cooperationMode: 'service',
    price: 3800,
    rebateRate: 8,
    start: '2026-10-01',
    serviceBreaks: [{id: 'b1', pausedOn: '2026-10-20', resumedOn: ''}],
  };
  assert.throws(() => validateState(unresumedManagedWithRebate), /请先记录恢复服务日期/);

  // Pure-rebate client with open serviceBreak is allowed
  const unresumedPureRebate = structuredClone(base);
  unresumedPureRebate.clients[0] = {
    ...unresumedPureRebate.clients[0],
    stage: '已成交',
    cooperationMode: 'rebate',
    price: 0,
    rebateRate: 8,
    start: '2026-10-01',
    serviceBreaks: [{id: 'b1', pausedOn: '2026-10-20', resumedOn: ''}],
  };
  assert.doesNotThrow(() => validateState(unresumedPureRebate));
});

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

test('Slice 2.1: server serves /client-lifecycle.mjs to browser and production-service keeps managed-service + rebateRate clients active', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-lc-21-'));
  const DB = openDatabase(join(dir, 'test.db'));
  const state = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
  state.clients.push(
    {
      id: 'managed-with-rebate',
      name: '代运营含返点品牌',
      stage: '已成交',
      cooperationMode: 'service',
      price: 3800,
      rebateRate: 8,
      start: '2026-11-01',
      owner: 'test-sales',
      opsOwner: 'test-ops',
    },
    {
      id: 'pure-rebate-only',
      name: '纯返点代投品牌',
      stage: '已成交',
      cooperationMode: 'rebate',
      price: 0,
      rebateRate: 8,
      start: '2026-11-01',
      owner: 'test-sales',
      opsOwner: 'test-ops',
    },
  );
  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
    .run('main', JSON.stringify(state), 1, new Date().toISOString());

  const {server, origin} = await startTempServer(DB);
  try {
    const modRes = await fetch(`${origin}/client-lifecycle.mjs`);
    assert.equal(modRes.status, 200);
    assert.match(modRes.headers.get('content-type') || '', /javascript/);
    const modText = await modRes.text();
    assert.equal(modText, readFileSync(new URL('../lib/client-lifecycle.mjs', import.meta.url), 'utf8'));

    const prevWindow = globalThis.window;
    globalThis.window = {};
    try {
      const dataUrl = `data:text/javascript;base64,${Buffer.from(modText, 'utf8').toString('base64')}`;
      await import(dataUrl);
      assert.equal(typeof globalThis.window.ZL_CLIENT_LIFECYCLE?.inferCooperationMode, 'function');
      assert.equal(globalThis.window.ZL_CLIENT_LIFECYCLE.inferCooperationMode(state.clients.at(-2)), 'service');
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }

    const html = await (await fetch(`${origin}/workspace`)).text();
    assert.match(html, /client-lifecycle\.mjs/);
    const bootJs = await (await fetch(`${origin}/cloud-boot.js`)).text();
    assert.match(bootJs, /client-lifecycle\.mjs/);

    const scriptsSummary = await (await fetch(`${origin}/api/production/scripts?summaryOnly=1`)).json();
    const managedFolder = scriptsSummary.folders.find(f => f.clientId === 'managed-with-rebate');
    assert.ok(managedFolder, 'managed-service client with rebateRate > 0 should get an active script folder');
    assert.equal(managedFolder.kind, 'active');
    assert.equal(scriptsSummary.folders.some(f => f.clientId === 'pure-rebate-only'), false);
  } finally {
    await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Slice 2.2: commission-service treats managed-service + rebateRate as non-rebate deal and generates cycle 2+ for both managed-service and pure-rebate active clients', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-lc-22-'));
  const DB = openDatabase(join(dir, 'test.db'));
  const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
  // Ensure existing fixture clients have non-overlapping ops owner so we can assert exact opsActiveClientCount
  for (const c of initial.clients) c.opsOwner = '';
  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
    .run('main', JSON.stringify(initial), 1, new Date().toISOString());

  const adminPass = 'AdminPass#2026';
  setFinanceAccount(DB, 'finadmin', '财务管理员', 'editor', adminPass);

  const {server, origin} = await startTempServer(DB);
  try {
    const loginRes = await fetch(`${origin}/api/finance/login`, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'finadmin', password: adminPass}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const today = shanghaiToday();
    const curMonth = today.slice(0, 7);
    const launch65Ago = addDays(today, -65);

    const before = (await (await fetch(`${origin}/api/state`, {headers: {Cookie: cookie}})).json()).state;
    const after = structuredClone(before);
    after.clients.push(
      {
        id: 'svc-with-rebate',
        name: '服务费加返点客户',
        stage: '已成交',
        cooperationMode: 'service',
        owner: 'test-sales',
        opsOwner: 'test-ops',
        firstWonAt: launch65Ago,
        firstWonBy: 'test-sales',
        start: launch65Ago,
        platform: '本地推',
        packageType: '15口播+15混剪',
        price: 3800,
        firstAmount: 3800,
        platformRebateRate: 12,
        rebateRate: 8,
      },
      {
        id: 'pure-rebate-active',
        name: '纯返点连投客户',
        stage: '已成交',
        cooperationMode: 'rebate',
        owner: 'test-sales',
        opsOwner: 'test-ops',
        firstWonAt: launch65Ago,
        firstWonBy: 'test-sales',
        start: launch65Ago,
        platform: '本地推',
        packageType: '纯返点投放',
        price: 0,
        firstAmount: 0,
        platformRebateRate: 12,
        rebateRate: 8,
      },
      {
        id: 'pure-rebate-stopped',
        name: '纯返点已停投客户',
        stage: '已停投',
        cooperationMode: 'rebate',
        owner: 'test-sales',
        opsOwner: 'test-ops',
        firstWonAt: launch65Ago,
        firstWonBy: 'test-sales',
        start: launch65Ago,
        serviceBreaks: [{id: 'b-stop', pausedOn: addDays(launch65Ago, 20), resumedOn: ''}],
        platform: '本地推',
        packageType: '纯返点投放',
        price: 0,
        firstAmount: 0,
        platformRebateRate: 12,
        rebateRate: 8,
      },
    );

    const saveRes = await fetch(`${origin}/api/state`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: origin,
        'Content-Type': 'application/json',
        'X-YHWork-Edit': 'public-workspace',
      },
      body: JSON.stringify({operations: diff(before, after)}),
    });
    assert.equal(saveRes.status, 200);

    const comm = await (await fetch(`${origin}/api/finance/commission?month=${curMonth}`, {headers: {Cookie: cookie}})).json();

    // 1. Managed-service client with rebateRate: 8 is NOT marked is_rebate, counts as valid deal & ops active client, and generates cycle 2+
    const svcDeal = comm.deals.find(d => d.client_id === 'svc-with-rebate');
    assert.ok(svcDeal, 'expected sales_deal for svc-with-rebate');
    assert.equal(svcDeal.is_rebate, 0);
    assert.equal(svcDeal.pass_through_rate, 8);
    assert.equal(svcDeal.contract_fee_cents, 380000);
    assert.equal(svcDeal.countsAsValidDeal, true);

    const svcCycles = comm.cycles.filter(c => c.client_id === 'svc-with-rebate').sort((a, b) => a.cycle_index - b.cycle_index);
    assert.ok(svcCycles.some(c => c.cycle_index === 1));
    assert.ok(svcCycles.some(c => c.cycle_index === 2), 'svc-with-rebate must generate cycle 2+');
    for (const cy of svcCycles) {
      assert.equal(cy.is_rebate, 0);
      assert.equal(cy.pass_through_rate, 8);
    }

    const opsMember = comm.members.find(m => m.personId === 'test-ops');
    assert.equal(opsMember.opsActiveClientCount, 1);

    // 2. Pure-rebate active client generates cycle 1 AND cycle 2+ with is_rebate = 1
    const rebDeal = comm.deals.find(d => d.client_id === 'pure-rebate-active');
    assert.ok(rebDeal, 'expected sales_deal for pure-rebate-active');
    assert.equal(rebDeal.is_rebate, 1);
    assert.equal(rebDeal.countsAsValidDeal, false);

    const rebCycles = comm.cycles.filter(c => c.client_id === 'pure-rebate-active').sort((a, b) => a.cycle_index - b.cycle_index);
    assert.ok(rebCycles.some(c => c.cycle_index === 1));
    assert.ok(rebCycles.some(c => c.cycle_index === 2), 'pure-rebate-active must generate cycle 2+');
    for (const cy of rebCycles) {
      assert.equal(cy.is_rebate, 1);
      assert.equal(cy.service_fee_cents, 0);
      assert.equal(cy.pass_through_rate, 8);
    }

    // 3. Stopped pure-rebate client does NOT generate cycles
    assert.equal(comm.cycles.some(c => c.client_id === 'pure-rebate-stopped' && c.cycle_index >= 2), false);
  } finally {
    await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Slice 2.3: notification-service computes renewal reminders and summary from resumed serviceBreaks anchor and includes managed-service + rebateRate clients', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-lc-23-'));
  const DB = openDatabase(join(dir, 'test.db'));
  const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
  initial.clients = [];

  const today = shanghaiToday();
  const curMonth = today.slice(0, 7);
  const dueTarget = addDays(today, 2);
  const targetMonth = dueTarget.slice(0, 7);
  const resumedSoonAnchor = `${shiftCommMonth(targetMonth, -1)}-${dueTarget.slice(8, 10)}`;
  const farFutureDay = Number(today.slice(8, 10)) <= 15 ? '26' : '15';
  const farTargetMonth = Number(today.slice(8, 10)) <= 15 ? curMonth : shiftCommMonth(curMonth, 1);
  const resumedFarAnchor = `${shiftCommMonth(farTargetMonth, -1)}-${farFutureDay}`;

  initial.periods = {
    [`resumed-not-yet-due:${resumedFarAnchor.slice(0, 7)}`]: {
      fee: 3800,
      received: 3800,
      renewal: '待续费',
      serviceRenewals: {[resumedFarAnchor]: {renewal: '已续费'}},
      tasks: Array.from({length: 5}, () => ({owner: '', status: '进行中'})),
    },
    [`resumed-due-soon-rebate:${resumedSoonAnchor.slice(0, 7)}`]: {
      fee: 3800,
      received: 3800,
      renewal: '待续费',
      serviceRenewals: {[resumedSoonAnchor]: {renewal: '已续费'}},
      tasks: Array.from({length: 5}, () => ({owner: '', status: '进行中'})),
    },
  };

  initial.clients.push(
    {
      id: 'resumed-not-yet-due',
      name: '停服恢复未到期客户',
      stage: '已成交',
      cooperationMode: 'service',
      price: 3800,
      rebateRate: 0,
      owner: 'test-sales',
      opsOwner: 'test-ops',
      start: `${shiftCommMonth(curMonth, -3)}-01`,
      serviceBreaks: [
        {id: 'br-far', pausedOn: `${shiftCommMonth(curMonth, -2)}-05`, resumedOn: resumedFarAnchor},
      ],
    },
    {
      id: 'resumed-due-soon-rebate',
      name: '恢复即将到期含返点代运营',
      stage: '已成交',
      cooperationMode: 'service',
      price: 3800,
      rebateRate: 8,
      owner: 'test-sales',
      opsOwner: 'test-ops',
      start: `${shiftCommMonth(targetMonth, -3)}-27`,
      serviceBreaks: [
        {id: 'br-soon', pausedOn: `${shiftCommMonth(targetMonth, -2)}-10`, resumedOn: resumedSoonAnchor},
      ],
    },
    {
      id: 'pure-rebate-no-due',
      name: '纯返点不催续费客户',
      stage: '已成交',
      cooperationMode: 'rebate',
      price: 0,
      rebateRate: 8,
      owner: 'test-sales',
      opsOwner: 'test-ops',
      start: resumedSoonAnchor,
    },
  );

  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
    .run('main', JSON.stringify(initial), 1, new Date().toISOString());

  setFinanceAccount(DB, 'sales1', '测试销售', 'staff', 'StaffPass#2026', {personId: 'test-sales'});

  const {server, origin} = await startTempServer(DB);
  try {
    const loginRes = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'sales1', password: 'StaffPass#2026'}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const notif = await (await fetch(`${origin}/api/notifications?tab=all`, {headers: {Cookie: cookie}})).json();

    // 1. Client whose old start was the 1st of month but resumed on a far anchor is NOT falsely flagged overdue/due
    assert.equal(
      notif.items.some(it => it.clientId === 'resumed-not-yet-due'),
      false,
      'must not falsely report overdue using pre-break start date',
    );

    // 2. Managed-service + rebateRate: 8 client whose resumed anchor matures in 2 days DOES emit upcoming renewal with resumed due date
    const soonItem = notif.items.find(it => it.clientId === 'resumed-due-soon-rebate' && it.category === 'due');
    assert.ok(soonItem, 'expected upcoming renewal notification for resumed-due-soon-rebate');
    assert.match(soonItem.title, /续费即将到期/);
    assert.match(soonItem.body, new RegExp(`到期日 ${dueTarget}`));

    // 3. Pure-rebate client emits no renewal reminder, and renewalSummary counts only the 1 managed-service client due soon
    assert.equal(notif.items.some(it => it.clientId === 'pure-rebate-no-due'), false);
    assert.deepEqual(notif.renewalSummary, {total: 1, overdue: 0, dueToday: 0});
  } finally {
    await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

function renderWorkspaceInVm({workspaceCode, sharedCoreMod, lifecycleMod, cloudSnapshot, origin, hash = '#projects'}) {
  const makeStorage = () => {
    const map = new Map();
    return {
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: k => map.delete(k),
    };
  };
  const makeEl = () => ({
    innerHTML: '',
    textContent: '',
    hidden: false,
    dataset: {},
    style: {},
    classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute() {},
    removeAttribute() {},
    replaceChildren() { this.innerHTML = ''; },
    focus() {},
  });
  const appEl = makeEl();
  const overlayEl = makeEl();
  const drawerEl = makeEl();
  const bodyEl = makeEl();
  const listeners = new Map();
  const document = {
    body: bodyEl,
    visibilityState: 'hidden',
    activeElement: null,
    hasFocus: () => false,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    getElementById: id => (id === 'app' ? appEl : id === 'overlay' ? overlayEl : null),
    querySelector(sel) {
      if (sel === '#app') return appEl;
      if (sel === '#overlay') return overlayEl;
      if (sel === '.drawer') return overlayEl.innerHTML ? drawerEl : null;
      return null;
    },
    querySelectorAll: () => [],
    createRange: () => ({createContextualFragment: () => ({})}),
  };
  const ZL_PATCH = {
    diff: sharedCoreMod.diff,
    applyOps: sharedCoreMod.applyOps,
    validateOps: sharedCoreMod.validateOps,
    validateState: sharedCoreMod.validateState,
    validateAssignments: sharedCoreMod.validateAssignments,
  };
  const ZL_CLIENT_LIFECYCLE = {...lifecycleMod};
  const location = {host: '127.0.0.1', hash, search: '', pathname: '/workspace', href: `${origin}/workspace${hash}`, reload() {}};
  const sandbox = {
    console,
    crypto,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    structuredClone,
    Intl,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    JSON,
    Promise,
    Error,
    CSS: {escape: s => String(s)},
    Event: class Event { constructor(type, init) { this.type = type; this.bubbles = Boolean(init?.bubbles); } },
    FormData: globalThis.FormData,
    navigator: {platform: 'Win32'},
    location,
    history: {replaceState() {}},
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    document,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    scrollTo() {},
    matchMedia: () => ({matches: false, addEventListener() {}}),
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    queueMicrotask: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    fetch: async () => new Response('{}', {status: 200, headers: {'Content-Type': 'application/json'}}),
    ZL_CLOUD: structuredClone(cloudSnapshot),
    ZL_AUTH: null,
    ZL_PATCH,
    ZL_CLIENT_LIFECYCLE,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(workspaceCode, sandbox, {filename: 'workspace.js'});
  return {appEl, overlayEl, sandbox, listeners};
}

test('Slice 3.1: workspace.js wires ZL_CLIENT_LIFECYCLE across projectsView, noServiceView, CRM sheet/form cooperationMode, and resumed renewal banner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-lc-31-'));
  const DB = openDatabase(join(dir, 'test.db'));
  const today = shanghaiToday();
  const curMonth = today.slice(0, 7);
  const dueSoon = addDays(today, 2);
  const dueSoonMonth = dueSoon.slice(0, 7);
  const resumedSoonAnchor = `${shiftCommMonth(dueSoonMonth, -1)}-${dueSoon.slice(8, 10)}`;
  const farFutureDay = Number(today.slice(8, 10)) <= 15 ? '26' : '15';
  const farTargetMonth = Number(today.slice(8, 10)) <= 15 ? curMonth : shiftCommMonth(curMonth, 1);
  const resumedFarAnchor = `${shiftCommMonth(farTargetMonth, -1)}-${farFutureDay}`;

  const state = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
  state.clients = [
    {
      id: 'ui-svc-rebate',
      name: '前端代运营含返点户',
      stage: '已成交',
      cooperationMode: 'service',
      price: 3800,
      rebateRate: 8,
      owner: 'test-sales',
      opsOwner: 'test-ops',
      start: `${shiftCommMonth(dueSoonMonth, -3)}-27`,
      serviceBreaks: [{id: 'b-soon', pausedOn: `${shiftCommMonth(dueSoonMonth, -2)}-10`, resumedOn: resumedSoonAnchor}],
    },
    {
      id: 'ui-svc-resumed-far',
      name: '前端恢复未到期客户',
      stage: '已成交',
      cooperationMode: 'service',
      price: 2000,
      rebateRate: 0,
      owner: 'test-sales',
      opsOwner: 'test-ops',
      start: `${shiftCommMonth(curMonth, -3)}-01`,
      serviceBreaks: [{id: 'b-far', pausedOn: `${shiftCommMonth(curMonth, -2)}-05`, resumedOn: resumedFarAnchor}],
    },
    {
      id: 'ui-pure-rebate',
      name: '前端纯返点代投户',
      stage: '已成交',
      cooperationMode: 'rebate',
      price: 0,
      rebateRate: 6,
      packageType: '纯返点投放',
      owner: 'test-sales',
      opsOwner: 'test-ops',
      start: `${curMonth}-01`,
    },
    {
      id: 'ui-stopped',
      name: '前端已停投客户',
      stage: '已停投',
      cooperationMode: 'service',
      price: 3800,
      rebateRate: 0,
      owner: 'test-sales',
      opsOwner: 'test-ops',
      start: `${shiftCommMonth(curMonth, -2)}-05`,
      serviceBreaks: [{id: 'b-stop', pausedOn: `${shiftCommMonth(curMonth, -1)}-10`, resumedOn: ''}],
    },
  ];
  state.periods = {
    [`ui-svc-rebate:${resumedSoonAnchor.slice(0, 7)}`]: {
      fee: 3800,
      received: 3800,
      renewal: '待续费',
      serviceRenewals: {[resumedSoonAnchor]: {renewal: '已续费'}},
      tasks: Array.from({length: 5}, () => ({owner: '', status: '进行中'})),
    },
    [`ui-svc-resumed-far:${resumedFarAnchor.slice(0, 7)}`]: {
      fee: 2000,
      received: 2000,
      renewal: '待续费',
      serviceRenewals: {[resumedFarAnchor]: {renewal: '已续费'}},
      tasks: Array.from({length: 5}, () => ({owner: '', status: '进行中'})),
    },
  };
  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
    .run('main', JSON.stringify(state), 1, new Date().toISOString());

  const {server, origin} = await startTempServer(DB);
  try {
    const workspaceCode = await (await fetch(`${origin}/workspace.js`)).text();
    const sharedCoreMod = await import('../lib/shared-core.mjs');
    const lifecycleMod = await import('../lib/client-lifecycle.mjs');
    const cloudSnapshot = await (await fetch(`${origin}/api/state`)).json();

    assert.equal(workspaceCode.includes('ZL_CLIENT_LIFECYCLE'), true, 'workspace.js must consume window.ZL_CLIENT_LIFECYCLE');

    // 1. projectsView (#projects): includes managed-service + rebateRate: 8, excludes pure-rebate and stopped
    const projectsBoot = renderWorkspaceInVm({workspaceCode, sharedCoreMod, lifecycleMod, cloudSnapshot, origin, hash: '#projects'});
    assert.equal(projectsBoot.appEl.innerHTML.includes('前端代运营含返点户'), true);
    assert.equal(projectsBoot.appEl.innerHTML.includes('前端纯返点代投户'), false);
    assert.equal(projectsBoot.appEl.innerHTML.includes('前端已停投客户'), false);

    // 2. noServiceView (#nonservice): includes pure-rebate ("纯返点代投") and stopped, excludes managed-service + rebateRate: 8
    const nonServiceBoot = renderWorkspaceInVm({workspaceCode, sharedCoreMod, lifecycleMod, cloudSnapshot, origin, hash: '#nonservice'});
    assert.equal(nonServiceBoot.appEl.innerHTML.includes('前端纯返点代投户'), true);
    assert.equal(nonServiceBoot.appEl.innerHTML.includes('纯返点代投'), true);
    assert.equal(nonServiceBoot.appEl.innerHTML.includes('前端已停投客户'), true);
    assert.equal(nonServiceBoot.appEl.innerHTML.includes('前端代运营含返点户'), false);

    // 3. CRM sheet (#clients) & clientForm: exposes inline cooperationMode select and form cooperationMode field
    const crmBoot = renderWorkspaceInVm({workspaceCode, sharedCoreMod, lifecycleMod, cloudSnapshot, origin, hash: '#clients'});
    assert.match(crmBoot.appEl.innerHTML, /data-crm-cell="cooperationMode"/);
    assert.equal(crmBoot.appEl.innerHTML.includes('合作模式'), true);
    assert.equal(crmBoot.appEl.innerHTML.includes('代运营服务'), true);
    assert.equal(crmBoot.appEl.innerHTML.includes('纯返点代投'), true);

    vm.runInContext("clientForm('ui-svc-rebate')", crmBoot.sandbox);
    assert.match(crmBoot.overlayEl.innerHTML, /name="cooperationMode"/);
    assert.equal(crmBoot.overlayEl.innerHTML.includes('在服务客户 · 已合作'), true);

    vm.runInContext("clientForm('ui-pure-rebate')", crmBoot.sandbox);
    assert.equal(crmBoot.overlayEl.innerHTML.includes('无服务客户 · 纯返点代投'), true);

    // 4. homeView (#home):待续费待办 uses resumed serviceBreaks anchor (dueSoon), NOT old pre-break start!
    const homeBoot = renderWorkspaceInVm({workspaceCode, sharedCoreMod, lifecycleMod, cloudSnapshot, origin, hash: '#home'});
    assert.equal(homeBoot.appEl.innerHTML.includes('前端代运营含返点户'), true);
    assert.equal(homeBoot.appEl.innerHTML.includes(`datetime="${dueSoon}"`), true);
    assert.equal(homeBoot.appEl.innerHTML.includes('前端恢复未到期客户'), false);

    // 5. Submitting clientForm for a first-win pure-rebate client with price=0 and rebateRate=0 succeeds and persists cooperationMode='rebate'
    const submitHandlers = crmBoot.listeners.get('submit') || [];
    const fd = new FormData();
    fd.set('name', '零元纯返点新签客户');
    fd.set('contact', '');
    fd.set('industry', '教育');
    fd.set('owner', 'test-sales');
    fd.set('opsOwner', 'test-ops');
    fd.set('stage', '已成交');
    fd.set('cooperationMode', 'rebate');
    fd.set('price', '0');
    fd.set('rebateRate', '0');
    fd.set('platform', '本地推');
    fd.set('packageType', '纯返点投放');
    fd.set('paymentDate', today);
    fd.set('start', today);
    fd.set('actor', '不需要');
    fd.set('requiresFilming', 'no');
    fd.set('otherNotes', '');
    const OrigFormData = crmBoot.sandbox.FormData;
    crmBoot.sandbox.FormData = function MockFD() { return fd; };
    try {
      for (const fn of submitHandlers) {
        fn({target: {dataset: {form: 'client:'}, classList: {contains: () => false}}, preventDefault() {}});
      }
    } finally {
      crmBoot.sandbox.FormData = OrigFormData;
    }
    const createdClient = vm.runInContext("db.clients.find(c => c.name === '零元纯返点新签客户')", crmBoot.sandbox);
    assert.ok(createdClient, '0-yuan pure-rebate client should pass first-win validation and be saved');
    assert.equal(createdClient.cooperationMode, 'rebate');
    assert.equal(createdClient.price, 0);

    // 6. Inline CRM sheet edit of cooperationMode updates client contract cleanly, and packageType='纯返点投放' auto-syncs cooperationMode='rebate'
    const changeHandlers = crmBoot.listeners.get('change') || [];
    for (const fn of changeHandlers) {
      fn({
        target: {
          dataset: {crmCell: 'cooperationMode', crmSheetClient: 'ui-pure-rebate'},
          value: 'service',
          validity: {badInput: false},
          closest: sel => (sel === 'td' ? {classList: {toggle() {}, remove() {}}} : null),
        },
      });
    }
    const toggledMode = vm.runInContext("db.clients.find(c => c.id === 'ui-pure-rebate').cooperationMode", crmBoot.sandbox);
    assert.equal(toggledMode, 'service');

    const mockModeSelect = {value: 'service'};
    const mockRouteHint = {textContent: ''};
    const origQuerySelector = crmBoot.sandbox.document.querySelector;
    crmBoot.sandbox.document.querySelector = sel => {
      if (sel === '#f-cooperationMode') return mockModeSelect;
      if (sel === '#client-route-hint') return mockRouteHint;
      if (sel === '#f-stage') return {value: '已成交'};
      return origQuerySelector(sel);
    };
    try {
      for (const fn of changeHandlers) {
        fn({
          target: {
            id: 'f-packageType',
            value: '纯返点投放',
            dataset: {},
            form: {dataset: {form: 'client:'}},
            hasAttribute: () => false,
            closest: () => null,
          },
        });
      }
    } finally {
      crmBoot.sandbox.document.querySelector = origQuerySelector;
    }
    assert.equal(mockModeSelect.value, 'rebate');
    assert.equal(mockRouteHint.textContent, '无服务客户 · 纯返点代投');
  } finally {
    await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Regression (Review #2 & #4): presales price=0 rebateRate=0 stays service, shared-core avoids duplicate inferClientMode, and serviceBreaks resumed month triggers renewal in earliestUnrenewedMonth, notifications, and workspace reminders', async () => {
  // 1. Legacy presales leads with price=0, rebateRate=0 must NOT be misclassified as 'rebate'
  for (const stage of ['初步接触', '已报价', '待签约', '暂不合作']) {
    assert.equal(inferCooperationMode({id: `lead-${stage}`, stage, price: 0, rebateRate: 0}), 'service');
  }
  // Archived 0-fee pure-rebate clients (without legacy plan) and price=0 + rebateRate>0 still resolve to 'rebate'
  assert.equal(inferCooperationMode({id: 'won-0', stage: '已成交', price: 0, rebateRate: 0}), 'rebate');
  assert.equal(inferCooperationMode({id: 'stop-0', stage: '已停投', price: 0, rebateRate: 0}), 'rebate');
  assert.equal(inferCooperationMode({id: 'lead-reb', stage: '已报价', price: 0, rebateRate: 8}), 'rebate');
  assert.equal(inferCooperationMode({id: 'plan-0', stage: '已成交', plan: '标准版', price: 0, rebateRate: 0}), 'service');

  // shared-core.mjs must not keep a duplicated local inferClientMode implementation
  const sharedCoreSource = readFileSync(new URL('../lib/shared-core.mjs', import.meta.url), 'utf8');
  assert.equal(/function\s+inferClientMode\b/.test(sharedCoreSource), false, 'shared-core.mjs should import from client-lifecycle.mjs instead of duplicating inferClientMode');

  // 2. Resumed month renewal across earliestUnrenewedMonth, notifications, and workspace reminders
  const lifecycleMod = await import('../lib/client-lifecycle.mjs');
  assert.equal(typeof lifecycleMod.earliestUnrenewedMonth, 'function');
  assert.equal(typeof lifecycleMod.standardMonthlyFeeCents, 'function');
  assert.equal(typeof lifecycleMod.isPausedOnDate, 'function');

  const dir = mkdtempSync(join(tmpdir(), 'zl-lc-reg-'));
  const DB = openDatabase(join(dir, 'test.db'));
  const today = shanghaiToday();
  const curMonth = today.slice(0, 7);
  // Pick a resumedOn date in curMonth that is due within <= 2 days (or today if near month end)
  const candDue = addDays(today, 2);
  const resumedTodayOrSoon = candDue.slice(0, 7) === curMonth ? candDue : today;
  const resumedMonth = resumedTodayOrSoon.slice(0, 7);

  const state = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
  const resumedClient = {
    id: 'c-resumed-this-month',
    name: '本月恢复待收续费客户',
    stage: '已成交',
    cooperationMode: 'service',
    price: 3800,
    rebateRate: 0,
    owner: 'test-sales',
    opsOwner: 'test-ops',
    start: `${shiftCommMonth(resumedMonth, -3)}-05`,
    serviceBreaks: [{id: 'br-cur', pausedOn: `${shiftCommMonth(resumedMonth, -2)}-10`, resumedOn: resumedTodayOrSoon}],
  };
  state.clients = [resumedClient];
  state.periods = {};
  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
    .run('main', JSON.stringify(state), 1, new Date().toISOString());

  setFinanceAccount(DB, 'sales1', '测试销售', 'staff', 'StaffPass#2026', {personId: 'test-sales'});

  // earliestUnrenewedMonth must return resumedMonth ITSELF (not shiftMonth(resumedMonth, 1))
  assert.equal(lifecycleMod.earliestUnrenewedMonth(state, resumedClient, today), resumedMonth);
  assert.equal(lifecycleMod.standardMonthlyFeeCents(resumedClient, resumedMonth), 380000);

  const {server, origin} = await startTempServer(DB);
  try {
    const loginRes = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'sales1', password: 'StaffPass#2026'}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const notif = await (await fetch(`${origin}/api/notifications?tab=all`, {headers: {Cookie: cookie}})).json();
    const dueItem = notif.items.find(it => it.clientId === 'c-resumed-this-month' && it.category === 'due');
    assert.ok(dueItem, 'expected renewal notification in the resumed month itself');
    assert.match(dueItem.body, new RegExp(`到期日 ${resumedTodayOrSoon}`));
    assert.equal(notif.renewalSummary.total, 1);

    const workspaceCode = await (await fetch(`${origin}/workspace.js`)).text();
    const sharedCoreMod = await import('../lib/shared-core.mjs');
    const cloudSnapshot = await (await fetch(`${origin}/api/state`, {headers: {Cookie: cookie}})).json();
    const homeBoot = renderWorkspaceInVm({workspaceCode, sharedCoreMod, lifecycleMod, cloudSnapshot, origin, hash: '#home'});
    const rems = vm.runInContext('reminders()', homeBoot.sandbox);
    assert.equal(rems.some(r => r.c.id === 'c-resumed-this-month' && r.m === resumedMonth && r.due === resumedTodayOrSoon), true);
  } finally {
    await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
