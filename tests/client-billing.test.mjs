import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import vm from 'node:vm';
import {openDatabase} from '../database.mjs';
import {
  queryClientBillingHistory,
  queryClientBillingMonth,
  queryClientWindowSpend,
} from '../lib/client-billing.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {createWorkspaceServer} from '../server.mjs';

const initialFixture = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));

export async function startTempServer(createWorkspaceServer, DB) {
  const probe = createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const {port} = probe.address();
  await new Promise(r => probe.close(r));
  const origin = `http://127.0.0.1:${port}`;
  const server = createWorkspaceServer({DB, origin});
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return {server, origin};
}

test('Slice 1: finance_entries structured index columns, startup backfill, triggers, and client-billing aggregation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-cb-s1-'));
  const dbPath = join(dir, 'legacy.db');

  // Simulate pre-existing legacy SQLite database BEFORE structured columns existed
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE finance_entries (
      id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 1,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL
    );
  `);
  raw.prepare('INSERT INTO finance_entries(id, revision, payload, updated_at, updated_by) VALUES(?,?,?,?,?)').run(
    'legacy-ren-1',
    1,
    JSON.stringify({
      date: '2026-11-05',
      customer: '代运营客户A',
      customerId: 'c-svc',
      direction: '+',
      amountCents: 380000,
      rechargeCents: 500000,
      category: '续费服务费',
      type: '续费服务费',
      renewalMonth: '2026-11',
      settlementStatus: '已结清',
      status: '已确认',
      account: '公司对公',
    }),
    '2026-11-05T08:00:00.000Z',
    '财务主管',
  );
  raw.close();

  const DB = openDatabase(dbPath);
  try {
    // 1. Startup migration added columns and backfilled pre-existing row idempotently
    const backfilled = DB.sql.prepare(
      'SELECT customer_id, entry_date, entry_month, renewal_month, category, status, settlement_status, direction, deleted_at, amount_cents, recharge_cents, linked_type, linked_id FROM finance_entries WHERE id=?'
    ).get('legacy-ren-1');
    assert.deepEqual({...backfilled}, {
      customer_id: 'c-svc',
      entry_date: '2026-11-05',
      entry_month: '2026-11',
      renewal_month: '2026-11',
      category: '续费服务费',
      status: '已确认',
      settlement_status: '已结清',
      direction: '+',
      deleted_at: '',
      amount_cents: 380000,
      recharge_cents: 500000,
      linked_type: '',
      linked_id: '',
    });

    // 2. Customer/month/date-window queries use B-tree indexes instead of full-table scan
    const plan = DB.sql.prepare(
      "EXPLAIN QUERY PLAN SELECT amount_cents FROM finance_entries WHERE customer_id='c-svc' AND status='已确认' AND deleted_at=''"
    ).all();
    assert.match(JSON.stringify(plan), /INDEX/i);

    // 3. Seed workspace_state with managed-service, pure-rebate, paused, pre-launch, and legacy-only clients
    const state = structuredClone(initialFixture);
    state.clients = [
      {
        id: 'c-svc',
        name: '代运营客户A',
        stage: '已成交',
        cooperationMode: 'service',
        price: 3800,
        rebateRate: 5,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        start: '2026-10-05',
      },
      {
        id: 'c-rebate',
        name: '纯返点客户B',
        stage: '已成交',
        cooperationMode: 'rebate',
        price: 0,
        rebateRate: 8,
        packageType: '纯返点投放',
        owner: 'test-sales',
        opsOwner: 'test-ops',
        start: '2026-10-10',
      },
      {
        id: 'c-paused',
        name: '整月暂停客户C',
        stage: '已成交',
        cooperationMode: 'service',
        price: 5800,
        rebateRate: 0,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        start: '2026-09-01',
        serviceBreaks: [{id: 'br1', pausedOn: '2026-10-20', resumedOn: '2026-12-10'}],
      },
      {
        id: 'c-prelaunch',
        name: '服务中待上线客户D',
        stage: '已成交',
        cooperationMode: 'service',
        price: 2000,
        rebateRate: 0,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        serviceStartedOn: '2026-11-15',
        start: '2026-12-02',
      },
      {
        id: 'c-legacy',
        name: '历史兜底客户E',
        stage: '已成交',
        cooperationMode: 'service',
        price: 3800,
        rebateRate: 0,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        start: '2026-08-12',
      },
    ];
    state.periods = {
      'c-legacy:2026-11': {
        fee: 3800,
        received: 3800,
        recharge: 12000,
        rechargeRecorded: true,
        renewal: '已续费',
        tasks: Array.from({length: 5}, () => ({owner: '', status: '进行中'})),
      },
      // Shadow values on c-svc MUST be ignored in 2026-11 because c-svc has confirmed ledger entries!
      'c-svc:2026-11': {
        fee: 3800,
        received: 9999,
        recharge: 99999,
        rechargeRecorded: true,
        renewal: '待续费',
        tasks: Array.from({length: 5}, () => ({owner: '', status: '进行中'})),
      },
    };
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(state), 1, '2026-11-01T00:00:00.000Z');

    // Insert live entries via SQL to verify AFTER INSERT & AFTER UPDATE triggers
    const ins = DB.sql.prepare('INSERT INTO finance_entries(id,payload,updated_at,updated_by) VALUES(?,?,?,?)');
    // Pure rebate ad recharge via category='广告充值' (rechargeCents=null -> abs(amountCents)=2000000)
    ins.run('reb-rech-1', JSON.stringify({
      date: '2026-11-08',
      customer: '纯返点客户B',
      customerId: 'c-rebate',
      direction: '-',
      amountCents: -2000000,
      rechargeCents: null,
      category: '广告充值',
      settlementStatus: '已结清',
      status: '已确认',
      account: '渠道B对公备款',
    }), '2026-11-08T00:00:00.000Z', '财务主管');

    // Uncharged ('未充值') and unconfirmed ('待复核') entries MUST be excluded from rechargeCents
    ins.run('reb-uncharged', JSON.stringify({
      date: '2026-11-09',
      customer: '纯返点客户B',
      customerId: 'c-rebate',
      direction: '+',
      amountCents: 900000,
      rechargeCents: 900000,
      category: '广告充值',
      settlementStatus: '未充值',
      status: '已确认',
      account: '公司对公',
    }), '2026-11-09T00:00:00.000Z', '财务主管');

    ins.run('reb-pending', JSON.stringify({
      date: '2026-11-10',
      customer: '纯返点客户B',
      customerId: 'c-rebate',
      direction: '+',
      amountCents: 800000,
      rechargeCents: 800000,
      category: '广告充值',
      settlementStatus: '',
      status: '待复核',
      account: '公司对公',
    }), '2026-11-10T00:00:00.000Z', '财务主管');

    // Ad spend entries inside and outside 30-day window [2026-10-10, 2026-11-09]
    ins.run('spend-in-1', JSON.stringify({
      date: '2026-10-15',
      customer: '纯返点客户B',
      customerId: 'c-rebate',
      direction: '-',
      amountCents: -350000,
      category: '投放消耗',
      status: '已确认',
      account: '渠道B对公备款',
    }), '2026-10-15T00:00:00.000Z', '财务主管');

    ins.run('spend-in-2', JSON.stringify({
      date: '2026-11-09',
      customer: '纯返点客户B',
      customerId: 'c-rebate',
      direction: '-',
      amountCents: -650000,
      category: '投放消耗',
      status: '已确认',
      account: '渠道B对公备款',
    }), '2026-11-09T00:00:00.000Z', '财务主管');

    ins.run('spend-out', JSON.stringify({
      date: '2026-11-10',
      customer: '纯返点客户B',
      customerId: 'c-rebate',
      direction: '-',
      amountCents: -990000,
      category: '投放消耗',
      status: '已确认',
      account: '渠道B对公备款',
    }), '2026-11-10T00:00:00.000Z', '财务主管');

    // Update payload on spend-in-2 to verify AFTER UPDATE OF payload trigger
    DB.sql.prepare('UPDATE finance_entries SET payload=?, revision=revision+1 WHERE id=?').run(
      JSON.stringify({
        date: '2026-11-09',
        customer: '纯返点客户B',
        customerId: 'c-rebate',
        direction: '-',
        amountCents: -750000,
        category: '投放消耗',
        status: '已确认',
        account: '渠道B对公备款',
      }),
      'spend-in-2',
    );

    const monthProj = queryClientBillingMonth(DB, {month: '2026-11', asOf: '2026-11-20'});
    const byId = new Map(monthProj.items.map(i => [i.clientId, i]));

    // c-svc: ledger overrides shadow periods (380000 fee, 380000 received, 500000 recharge)
    assert.equal(byId.get('c-svc').expectedCents, 380000);
    assert.equal(byId.get('c-svc').receivedCents, 380000);
    assert.equal(byId.get('c-svc').balanceCents, 0);
    assert.equal(byId.get('c-svc').rechargeCents, 500000);
    assert.equal(byId.get('c-svc').rechargeRecorded, true);
    assert.equal(byId.get('c-svc').renewalStatus, '已续费');
    assert.deepEqual(byId.get('c-svc').dueDates, ['2026-11-05']);

    // c-rebate: 0 expected fee, 2000000 recharge (uncharged & pending excluded)
    assert.equal(byId.get('c-rebate').expectedCents, 0);
    assert.equal(byId.get('c-rebate').receivedCents, 0);
    assert.equal(byId.get('c-rebate').rechargeCents, 2000000);
    assert.equal(byId.get('c-rebate').rechargeRecorded, true);

    // c-paused: paused across entire 2026-11 -> 0 expected fee, empty dueDates
    assert.equal(byId.get('c-paused').expectedCents, 0);
    assert.deepEqual(byId.get('c-paused').dueDates, []);

    // c-prelaunch: serviceStartedOn in 2026-11, start in 2026-12 -> 0 expected fee, feePendingLaunch=true
    assert.equal(byId.get('c-prelaunch').expectedCents, 0);
    assert.equal(byId.get('c-prelaunch').feePendingLaunch, true);

    // c-legacy: no ledger entries in 2026-11 -> falls back read-only to state.periods
    assert.equal(byId.get('c-legacy').expectedCents, 380000);
    assert.equal(byId.get('c-legacy').receivedCents, 380000);
    assert.equal(byId.get('c-legacy').rechargeCents, 1200000);
    assert.equal(byId.get('c-legacy').rechargeRecorded, true);
    assert.equal(byId.get('c-legacy').renewalStatus, '已续费');

    // Window spend: 350000 + 750000 = 1100000 within [2026-10-10, 2026-11-09]
    const spend = queryClientWindowSpend(DB, {
      clientId: 'c-rebate',
      fromDate: '2026-10-10',
      toDate: '2026-11-09',
    });
    assert.equal(spend.windowSpendCents, 1100000);
    assert.equal(spend.entryCount, 2);

    // History for c-svc includes 2026-11 with confirmed receipt & recharge
    const hist = queryClientBillingHistory(DB, {clientId: 'c-svc'});
    const novHist = hist.find(h => h.month === '2026-11');
    assert.ok(novHist);
    assert.equal(novHist.receivedCents, 380000);
    assert.equal(novHist.rechargeCents, 500000);
  } finally {
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Slice 2: GET /api/client-billing enforces workspace auth, allows staff role, strictly redacts company/bank secrets, and supports legacy fallback + clientId history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-cb-s2-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const state = structuredClone(initialFixture);
    state.clients = [
      {
        id: 'c-active',
        name: '机密隔离测试客户',
        stage: '已成交',
        cooperationMode: 'service',
        price: 3800,
        rebateRate: 6,
        platformRebateRate: 14,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        start: '2026-09-10',
      },
      {
        id: 'c-hist-fallback',
        name: '早期无流水历史客户',
        stage: '已成交',
        cooperationMode: 'service',
        price: 2000,
        rebateRate: 0,
        platformRebateRate: 12,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        start: '2026-07-15',
      },
    ];
    state.periods = {
      'c-hist-fallback:2026-10': {
        fee: 2000,
        received: 2000,
        recharge: 6000,
        rechargeRecorded: true,
        renewal: '已续费',
        tasks: Array.from({length: 5}, () => ({owner: '', status: '进行中'})),
      },
    };
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(state), 1, '2026-11-01T00:00:00.000Z');

    setFinanceAccount(DB, 'finboss', '财务总监', 'editor', 'BossPass#2026');
    setFinanceAccount(DB, 'opsstaff', '普通运营员工', 'staff', 'StaffPass#2026', {personId: 'test-ops'});

    // Seed sensitive company finance data: bank accounts, agency names, fixed expenses, reimbursements
    const nowIso = '2026-10-12T00:00:00.000Z';
    DB.sql.prepare('INSERT INTO finance_entries(id,payload,updated_at,updated_by) VALUES(?,?,?,?)').run(
      'sec-entry-1',
      JSON.stringify({
        date: '2026-10-10',
        customer: '机密隔离测试客户',
        customerId: 'c-active',
        accountName: '抖音敏感子户998',
        accountId: 'ACT-SECRET-998',
        agency: '上游绝密代理商X',
        account: '公司对公',
        direction: '+',
        amountCents: 380000,
        rechargeCents: 1000000,
        rebateRate: '14%',
        customerRebate: '6%',
        category: '续费服务费',
        renewalMonth: '2026-10',
        settlementStatus: '已结清',
        status: '已确认',
        note: '绝密银行流水备注不可泄露',
      }),
      nowIso,
      '财务总监',
    );
    DB.sql.prepare('INSERT INTO finance_fixed_expenses(id,payload,updated_at,updated_by) VALUES(?,?,?,?)').run(
      'sec-fixed-1',
      JSON.stringify({
        month: '2026-10',
        category: '办公室房租（含押金）',
        title: '绝密总部房租支出',
        amountCents: 2500000,
        dueDate: '2026-10-05',
        paidDate: '2026-10-05',
        account: '公司对公',
        status: '已付款',
      }),
      nowIso,
      '财务总监',
    );
    DB.sql.prepare('INSERT INTO finance_reimbursements(id,payload,updated_at,updated_by) VALUES(?,?,?,?)').run(
      'sec-reimb-1',
      JSON.stringify({
        date: '2026-10-08',
        applicant: '王总',
        category: '业务招待费（烟酒 / 餐饮）',
        title: '绝密高管招待报销',
        amountCents: 188000,
        account: '公司对私',
        paidDate: '2026-10-08',
        status: '已打款',
      }),
      nowIso,
      '财务总监',
    );

    const started = await startTempServer(createWorkspaceServer, DB);
    server = started.server;
    const origin = started.origin;

    // 1. Unauthenticated request is rejected with 401
    assert.equal((await fetch(`${origin}/api/client-billing?month=2026-10`)).status, 401);

    // 2. Staff login succeeds; staff is blocked from /api/finance (403) yet CAN read /api/client-billing (200)
    const staffLogin = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'opsstaff', password: 'StaffPass#2026'}),
    });
    assert.equal(staffLogin.status, 200);
    const staffCookie = staffLogin.headers.get('set-cookie').split(';')[0];

    assert.equal((await fetch(`${origin}/api/finance`, {headers: {Cookie: staffCookie}})).status, 403);

    const billRes = await fetch(`${origin}/api/client-billing?month=2026-10`, {headers: {Cookie: staffCookie}});
    assert.equal(billRes.status, 200);
    const billRawText = await billRes.text();
    const bill = JSON.parse(billRawText);

    // 3. Strict privacy redaction: ZERO sensitive strings or keys anywhere in payload
    for (const secret of [
      '公司对公',
      '公司对私',
      '上游绝密代理商X',
      '抖音敏感子户998',
      'ACT-SECRET-998',
      '绝密银行流水备注不可泄露',
      '绝密总部房租支出',
      '绝密高管招待报销',
      'platformRebateRate',
      'accountBalances',
      'fixedExpenses',
      'reimbursements',
      '"account"',
      '"agency"',
    ]) {
      assert.equal(billRawText.includes(secret), false, `must not leak secret "${secret}"`);
    }

    const activeRow = bill.items.find(i => i.clientId === 'c-active');
    const legacyRow = bill.items.find(i => i.clientId === 'c-hist-fallback');
    assert.ok(activeRow && legacyRow);
    assert.equal(activeRow.expectedCents, 380000);
    assert.equal(activeRow.receivedCents, 380000);
    assert.equal(activeRow.balanceCents, 0);
    assert.equal(activeRow.rechargeCents, 1000000);
    assert.equal(activeRow.rechargeRecorded, true);
    assert.equal(activeRow.renewalStatus, '已续费');

    assert.equal(legacyRow.expectedCents, 200000);
    assert.equal(legacyRow.receivedCents, 200000);
    assert.equal(legacyRow.rechargeCents, 600000);
    assert.equal(legacyRow.renewalStatus, '已续费');

    // 4. Requesting ?clientId=c-active returns redacted per-month history without leaking sensitive fields
    const detailRes = await fetch(`${origin}/api/client-billing?month=2026-10&clientId=c-active`, {
      headers: {Cookie: staffCookie},
    });
    assert.equal(detailRes.status, 200);
    const detailText = await detailRes.text();
    assert.equal(detailText.includes('公司对公'), false);
    assert.equal(detailText.includes('上游绝密代理商X'), false);
    const detail = JSON.parse(detailText);
    assert.equal(detail.client.clientId, 'c-active');
    assert.ok(Array.isArray(detail.history) && detail.history.length >= 1);
    assert.equal(detail.history[0].month, '2026-10');
    assert.equal(detail.history[0].receivedCents, 380000);
    assert.equal(detail.history[0].rechargeCents, 1000000);

    // Invalid month returns 400; non-GET returns 405
    assert.equal((await fetch(`${origin}/api/client-billing?month=2026-99`, {headers: {Cookie: staffCookie}})).status, 400);
    assert.equal((await fetch(`${origin}/api/client-billing?month=2026-10`, {method: 'POST', headers: {Cookie: staffCookie}})).status, 405);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Slice 3: confirming renewal, ad recharge, or deal in /api/finance reflects in /api/client-billing, celebrations, cycles, and notifications WITHOUT mutating workspace_state.periods', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-cb-s3-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const state = structuredClone(initialFixture);
    state.clients = [
      {
        id: 'c-unidir-ren',
        name: '单向续费不改periods客户',
        stage: '已成交',
        cooperationMode: 'service',
        price: 3800,
        rebateRate: 0,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        firstWonAt: '2026-09-10',
        paymentDate: '2026-09-10',
        start: '2026-09-10',
      },
      {
        id: 'c-unidir-deal',
        name: '首单改期同步打款日客户',
        stage: '已成交',
        cooperationMode: 'service',
        price: 5800,
        rebateRate: 0,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        firstWonAt: '2026-11-02',
        paymentDate: '2026-11-02',
        start: '2026-11-05',
      },
    ];
    state.periods = {};
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(state), 5, '2026-11-01T00:00:00.000Z');

    setFinanceAccount(DB, 'finboss', '财务总监', 'editor', 'BossPass#2026');

    const started = await startTempServer(createWorkspaceServer, DB);
    server = started.server;
    const origin = started.origin;

    const loginRes = await fetch(`${origin}/api/finance/login`, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'finboss', password: 'BossPass#2026'}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const postFin = (path, body) => fetch(`${origin}${path}`, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify(body),
    });

    // 1. Confirm renewal + ad recharge in /api/finance/entry for 2026-10
    const renRes = await postFin('/api/finance/entry', {
      date: '2026-10-10',
      customer: '单向续费不改periods客户',
      customerId: 'c-unidir-ren',
      direction: '+',
      amountCents: 380000,
      performanceCents: 380000,
      rechargeCents: 600000,
      category: '续费服务费',
      type: '续费服务费',
      renewalMonth: '2026-10',
      status: '已确认',
      account: '公司对公',
    });
    assert.equal(renRes.status, 200);
    const renCreated = await renRes.json();

    // workspace_state revision & periods MUST remain completely untouched!
    const wsAfterRen = await (await fetch(`${origin}/api/state`, {headers: {Cookie: cookie}})).json();
    assert.equal(wsAfterRen.revision, 5);
    assert.deepEqual(wsAfterRen.state.periods, {});

    // /api/client-billing immediately reflects receivedCents=380000, rechargeCents=600000, renewalStatus='已续费'
    const billOct = await (await fetch(`${origin}/api/client-billing?month=2026-10`, {headers: {Cookie: cookie}})).json();
    const renProj = billOct.items.find(i => i.clientId === 'c-unidir-ren');
    assert.equal(renProj.expectedCents, 380000);
    assert.equal(renProj.receivedCents, 380000);
    assert.equal(renProj.balanceCents, 0);
    assert.equal(renProj.rechargeCents, 600000);
    assert.equal(renProj.renewalStatus, '已续费');

    // earliestRenewalMonth in /api/finance advances past 2026-10 -> 2026-11 without periods write-back
    const finSnap = await (await fetch(`${origin}/api/finance`, {headers: {Cookie: cookie}})).json();
    const custSnap = finSnap.customers.find(c => c.id === 'c-unidir-ren');
    assert.equal(custSnap.earliestRenewalMonth, '2026-11');

    // Receipt celebration + cycle 2 service_fee_cents ARE still emitted/updated!
    const praise = await (await fetch(`${origin}/api/praise`, {headers: {Cookie: cookie}})).json();
    assert.equal(praise.celebrations.some(c => c.eventKey === 'receipt:c-unidir-ren:2026-10'), true);
    const cy2 = DB.sql.prepare('SELECT service_fee_cents FROM finance_commission_cycles WHERE client_id=? AND cycle_index=2').get('c-unidir-ren');
    assert.equal(cy2?.service_fee_cents, 380000);

    // Unconfirming reverts /api/client-billing receivedCents -> 0, renewalStatus -> '待续费', still zero periods mutation
    assert.equal((await postFin('/api/finance/entry/status', {
      id: renCreated.id,
      revision: renCreated.revision,
      status: '待复核',
    })).status, 200);
    const billOctAfterUnconfirm = await (await fetch(`${origin}/api/client-billing?month=2026-10`, {headers: {Cookie: cookie}})).json();
    const renProjUnconfirmed = billOctAfterUnconfirm.items.find(i => i.clientId === 'c-unidir-ren');
    assert.equal(renProjUnconfirmed.receivedCents, 0);
    assert.equal(renProjUnconfirmed.rechargeCents, 0);
    assert.equal(renProjUnconfirmed.renewalStatus, '待续费');
    assert.equal((await (await fetch(`${origin}/api/state`, {headers: {Cookie: cookie}})).json()).revision, 5);

    // 2. Sync deals and verify c-unidir-deal with updated dealDate='2026-11-04':
    //    syncs BOTH firstWonAt AND paymentDate on client, does NOT write workspace_state.periods,
    //    and reflects verifiedFeeCents in /api/client-billing?month=2026-11!
    const commNov = await (await fetch(`${origin}/api/finance/commission?month=2026-12`, {headers: {Cookie: cookie}})).json();
    const newDeal = commNov.deals.find(d => d.client_id === 'c-unidir-deal');
    assert.ok(newDeal);
    assert.equal((await postFin('/api/finance/deal/verify', {
      id: newDeal.id,
      action: 'verify',
      dealDate: '2026-11-04',
      verifiedFeeCents: 580000,
      financeAccount: '公司对公',
    })).status, 200);

    const wsAfterDeal = await (await fetch(`${origin}/api/state`, {headers: {Cookie: cookie}})).json();
    const updatedDealClient = wsAfterDeal.state.clients.find(c => c.id === 'c-unidir-deal');
    assert.equal(updatedDealClient.firstWonAt, '2026-11-04');
    assert.equal(updatedDealClient.paymentDate, '2026-11-04');
    assert.deepEqual(wsAfterDeal.state.periods, {});

    const billNov = await (await fetch(`${origin}/api/client-billing?month=2026-11`, {headers: {Cookie: cookie}})).json();
    const dealProj = billNov.items.find(i => i.clientId === 'c-unidir-deal');
    assert.equal(dealProj.expectedCents, 580000);
    assert.equal(dealProj.receivedCents, 580000);
    assert.equal(dealProj.balanceCents, 0);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

async function bootWorkspaceVm({workspaceCode, sharedCoreMod, lifecycleMod, cloudSnapshot, authAccount, cookie, origin, hash = '#finance'}) {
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
    setAttribute(k, v) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = String(v);
      }
    },
    removeAttribute(k) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete this.dataset[camel];
      }
    },
    replaceChildren() { this.innerHTML = ''; },
    focus() {},
    scrollIntoView() {},
  });
  const appEl = makeEl();
  const overlayEl = makeEl();
  const sheetPanelEl = makeEl();
  const sheetTabsEl = makeEl();
  const sheetFootEl = makeEl();
  const drawerEl = makeEl();
  drawerEl.querySelector = sel => {
    if (sel === '.drawer-foot') return sheetFootEl;
    return makeEl();
  };
  const bodyEl = makeEl();
  const listeners = new Map();
  const pendingTasks = [];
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
      if (sel === '#client-sheet-tabs') return overlayEl.innerHTML.includes('client-sheet-tabs') ? sheetTabsEl : null;
      if (sel === '#client-sheet-panel') return overlayEl.innerHTML.includes('client-sheet-panel') ? sheetPanelEl : null;
      if (sel === '.drawer.sheet > .drawer-foot') return overlayEl.innerHTML ? sheetFootEl : null;
      if (sel === '.drawer' || sel === '.drawer.sheet' || sel === '#overlay .drawer.sheet') return overlayEl.innerHTML ? drawerEl : null;
      return null;
    },
    querySelectorAll: () => [],
    createRange: () => ({createContextualFragment: () => ({})}),
  };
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
    location: {host: '127.0.0.1', hash, search: '', pathname: '/workspace', href: `${origin}/workspace${hash}`, reload() {}},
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
    queueMicrotask: fn => { pendingTasks.push(Promise.resolve().then(fn)); },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    fetch: (input, init = {}) => {
      const target = typeof input === 'string' && input.startsWith('/') ? `${origin}${input}` : input;
      const p = fetch(target, {
        ...init,
        headers: {...(init.headers || {}), ...(cookie ? {Cookie: cookie} : {})},
      });
      pendingTasks.push(p);
      return p;
    },
    ZL_CLOUD: structuredClone(cloudSnapshot),
    ZL_AUTH: authAccount,
    ZL_PATCH: {
      diff: sharedCoreMod.diff,
      applyOps: sharedCoreMod.applyOps,
      validateOps: sharedCoreMod.validateOps,
      validateState: sharedCoreMod.validateState,
      validateAssignments: sharedCoreMod.validateAssignments,
    },
    ZL_CLIENT_LIFECYCLE: {...lifecycleMod},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(workspaceCode, sandbox, {filename: 'workspace.js'});
  const flush = async () => {
    for (let i = 0; i < 4; i += 1) {
      const batch = pendingTasks.splice(0, pendingTasks.length);
      if (batch.length) await Promise.allSettled(batch);
      await new Promise(r => setImmediate(r));
    }
  };
  await flush();
  return {appEl, overlayEl, sheetPanelEl, sandbox, flush};
}

test('Slice 4: workspace.js renders read-only client billing projection across financeView, homeView, and client drawer while removing manual money-entry modals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-cb-s4-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const nowDay = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const curMonth = nowDay.slice(0, 7);
    const [cy, cm] = curMonth.split('-').map(Number);
    const prevMonth = new Date(Date.UTC(cy, cm - 2, 1)).toISOString().slice(0, 7);

    const state = structuredClone(initialFixture);
    state.clients = [
      {
        id: 'c-ui-svc',
        name: '代运营对账客户',
        stage: '已成交',
        cooperationMode: 'service',
        price: 3800,
        rebateRate: 0,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        start: `${prevMonth}-01`,
      },
      {
        id: 'c-ui-unpaid',
        name: '待续费跟进客户',
        stage: '已成交',
        cooperationMode: 'service',
        price: 2000,
        rebateRate: 0,
        owner: 'test-sales',
        opsOwner: 'test-ops',
        start: `${prevMonth}-01`,
      },
      {
        id: 'c-ui-rebate',
        name: '纯返点充值客户',
        stage: '已成交',
        cooperationMode: 'rebate',
        price: 0,
        rebateRate: 8,
        packageType: '纯返点投放',
        owner: 'test-sales',
        opsOwner: 'test-ops',
        start: `${prevMonth}-05`,
      },
    ];
    state.periods = {};
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(state), 1, new Date().toISOString());

    setFinanceAccount(DB, 'finboss', '财务总监', 'editor', 'BossPass#2026');
    setFinanceAccount(DB, 'opsstaff', '运营小李', 'staff', 'StaffPass#2026', {personId: 'test-ops'});

    const started = await startTempServer(createWorkspaceServer, DB);
    server = started.server;
    const origin = started.origin;

    const loginEditor = await fetch(`${origin}/api/finance/login`, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'finboss', password: 'BossPass#2026'}),
    });
    const editorCookie = loginEditor.headers.get('set-cookie').split(';')[0];
    const editorAuth = await loginEditor.json();

    const loginStaff = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'opsstaff', password: 'StaffPass#2026'}),
    });
    const staffCookie = loginStaff.headers.get('set-cookie').split(';')[0];
    const staffAuth = await loginStaff.json();

    const postFin = body => fetch(`${origin}/api/finance/entry`, {
      method: 'POST',
      headers: {Cookie: editorCookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify(body),
    });

    // Confirm renewal ¥3,800 + recharge ¥10,000 for c-ui-svc in curMonth, and recharge ¥20,000 for c-ui-rebate
    assert.equal((await postFin({
      date: `${curMonth}-01`,
      customer: '代运营对账客户',
      customerId: 'c-ui-svc',
      direction: '+',
      amountCents: 380000,
      performanceCents: 380000,
      rechargeCents: 1000000,
      category: '续费服务费',
      renewalMonth: curMonth,
      status: '已确认',
      account: '公司对公',
    })).status, 200);

    assert.equal((await postFin({
      date: `${curMonth}-02`,
      customer: '纯返点充值客户',
      customerId: 'c-ui-rebate',
      direction: '-',
      amountCents: -2000000,
      category: '广告充值',
      status: '已确认',
      account: '渠道B对公备款',
    })).status, 200);

    const workspaceCode = await (await fetch(`${origin}/workspace.js`)).text();
    const sharedCoreMod = await import('../lib/shared-core.mjs');
    const lifecycleMod = await import('../lib/client-lifecycle.mjs');
    const cloudSnapshot = await (await fetch(`${origin}/api/state`, {headers: {Cookie: staffCookie}})).json();

    // Staff view on #finance (service tab): sees projected numbers, NO manual money buttons, NO finance link
    const staffVm = await bootWorkspaceVm({
      workspaceCode,
      sharedCoreMod,
      lifecycleMod,
      cloudSnapshot,
      authAccount: staffAuth,
      cookie: staffCookie,
      origin,
      hash: '#finance',
    });
    vm.runInContext('render()', staffVm.sandbox);
    const staffServiceHtml = staffVm.appEl.innerHTML;
    assert.equal(staffServiceHtml.includes('代运营对账客户'), true);
    assert.equal(staffServiceHtml.includes('¥ 3,800'), true);
    assert.equal(staffServiceHtml.includes('调整应收'), false);
    assert.equal(staffServiceHtml.includes('登记充值'), false);
    assert.equal(staffServiceHtml.includes('登记本期收款'), false);
    assert.equal(staffServiceHtml.includes('去财务入账'), false);

    // Switch to ads tab: sees both c-ui-svc (¥10,000) and c-ui-rebate (¥20,000), zero manual recharge button
    vm.runInContext("action('ledger-tab:ads')", staffVm.sandbox);
    const staffAdsHtml = staffVm.appEl.innerHTML;
    assert.equal(staffAdsHtml.includes('代运营对账客户'), true);
    assert.equal(staffAdsHtml.includes('¥ 10,000'), true);
    assert.equal(staffAdsHtml.includes('纯返点充值客户'), true);
    assert.equal(staffAdsHtml.includes('¥ 20,000'), true);
    assert.equal(staffAdsHtml.includes('>登记充值<'), false);
    assert.equal(staffAdsHtml.includes('ledger-recharge'), false);

    // Client detail drawer (overview tab): renders projected received, recharge, and monthly history cleanly
    vm.runInContext("detail('c-ui-svc', 'overview')", staffVm.sandbox);
    await staffVm.flush();
    vm.runInContext("detail('c-ui-svc', 'overview')", staffVm.sandbox);
    const drawerHtml = staffVm.sheetPanelEl.innerHTML;
    assert.equal(drawerHtml.includes('¥ 3,800'), true);
    assert.equal(drawerHtml.includes('¥ 10,000'), true);
    assert.equal(drawerHtml.includes('调整应收'), false);
    assert.equal(drawerHtml.includes('登记充值'), false);

    // Removed manual money actions do NOT open modals, while renewForm DOES open for 不续费 / 备注
    staffVm.overlayEl.innerHTML = '';
    for (const removedAct of [
      `receipt:c-ui-unpaid:${curMonth}`,
      `finance:c-ui-unpaid`,
      `ledger-fee:c-ui-unpaid:${curMonth}`,
      `ledger-recharge:c-ui-unpaid:${curMonth}`,
    ]) {
      vm.runInContext(`action(${JSON.stringify(removedAct)})`, staffVm.sandbox);
      assert.equal(staffVm.overlayEl.innerHTML, '', `expected removed action ${removedAct} to open no modal`);
    }
    vm.runInContext(`action(${JSON.stringify(`renew:c-ui-unpaid:${curMonth}`)})`, staffVm.sandbox);
    assert.equal(staffVm.overlayEl.innerHTML.includes('月度续费跟进'), true);
    assert.equal(staffVm.overlayEl.innerHTML.includes('不续费'), true);

    // Editor view on #finance & #home: preserves 去财务入账 link and projects receivedSum on homeView
    const editorVm = await bootWorkspaceVm({
      workspaceCode,
      sharedCoreMod,
      lifecycleMod,
      cloudSnapshot,
      authAccount: editorAuth,
      cookie: editorCookie,
      origin,
      hash: '#finance',
    });
    vm.runInContext('render()', editorVm.sandbox);
    assert.equal(editorVm.appEl.innerHTML.includes('去财务入账'), true);
    assert.equal(editorVm.appEl.innerHTML.includes('调整应收'), false);

    vm.runInContext("nav('home')", editorVm.sandbox);
    const homeHtml = editorVm.appEl.innerHTML;
    // Total expected = 3800 + 2000 = 5,800; received = 3,800; only 1 unpaid renewal (c-ui-unpaid), NOT c-ui-svc!
    assert.equal(homeHtml.includes('3,800<span class="ratio-divider">/</span>5,800'), true);
    const remCount = vm.runInContext(`reminders().filter(r => r.c.id === 'c-ui-svc' && r.m === ${JSON.stringify(curMonth)}).length`, editorVm.sandbox);
    assert.equal(remCount, 0);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Regression (Review #3): cross-month sign-then-launch verified deal credits effectiveFirstMonth (launch month) and exposes expectedFeeCents / receivedFeeCents aliases', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-cb-cross-month-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const state = structuredClone(initialFixture);
    state.clients = [
      {
        id: 'c-cross-launch',
        name: '十一月签约十二月上线客户',
        stage: '已成交',
        cooperationMode: 'service',
        price: 3800,
        firstAmount: 3800,
        rebateRate: 0,
        platform: '本地推',
        packageType: '15口播+15混剪',
        owner: 'test-sales',
        firstWonBy: 'test-sales',
        opsOwner: 'test-ops',
        firstWonAt: '2026-11-25',
        paymentDate: '2026-11-25',
        start: '',
      },
    ];
    state.periods = {};
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(state), 1, '2026-11-25T00:00:00.000Z');

    setFinanceAccount(DB, 'finboss', '财务总监', 'editor', 'BossPass#2026');

    const started = await startTempServer(createWorkspaceServer, DB);
    server = started.server;
    const origin = started.origin;

    const loginRes = await fetch(`${origin}/api/finance/login`, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'finboss', password: 'BossPass#2026'}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const postFin = (path, body) => fetch(`${origin}${path}`, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify(body),
    });

    // Trigger deal sync and verify in Nov BEFORE launch date is set
    const {syncWorkspaceDeals} = await import('../lib/commission-service.mjs');
    syncWorkspaceDeals(DB, state, {asOf: '2026-11-25'});
    const deal = DB.sql.prepare('SELECT id FROM sales_deals WHERE client_id=?').get('c-cross-launch');
    assert.ok(deal);
    assert.equal((await postFin('/api/finance/deal/verify', {
      id: deal.id,
      action: 'verify',
      dealDate: '2026-11-25',
      verifiedFeeCents: 380000,
      verifiedDate: '2026-11-25',
      financeAccount: '公司对公',
    })).status, 200);

    // Phase A: Before launch date is set -> credits deal_month (2026-11) while feePendingLaunch=true
    const novBeforeLaunch = await (await fetch(`${origin}/api/client-billing?month=2026-11`, {headers: {Cookie: cookie}})).json();
    const novRowA = novBeforeLaunch.items.find(i => i.clientId === 'c-cross-launch');
    assert.equal(novRowA.expectedCents, 0);
    assert.equal(novRowA.expectedFeeCents, 0);
    assert.equal(novRowA.receivedCents, 380000);
    assert.equal(novRowA.receivedFeeCents, 380000);
    assert.equal(novRowA.balanceCents, 0);
    assert.equal(novRowA.feePendingLaunch, true);

    // Phase B: Client launches on 2026-12-03 -> 2026-12 is effectiveFirstMonth and MUST receive verified_fee_cents!
    const {diff} = await import('../lib/shared-core.mjs');
    const wsBefore = (await (await fetch(`${origin}/api/state`, {headers: {Cookie: cookie}})).json()).state;
    const wsAfter = structuredClone(wsBefore);
    wsAfter.clients.find(c => c.id === 'c-cross-launch').start = '2026-12-03';
    assert.equal((await fetch(`${origin}/api/state`, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
      body: JSON.stringify({operations: diff(wsBefore, wsAfter)}),
    })).status, 200);

    const novAfterLaunch = await (await fetch(`${origin}/api/client-billing?month=2026-11`, {headers: {Cookie: cookie}})).json();
    const novRowB = novAfterLaunch.items.find(i => i.clientId === 'c-cross-launch');
    assert.equal(novRowB.expectedCents, 0);
    assert.equal(novRowB.expectedFeeCents, 0);
    assert.equal(novRowB.balanceCents, 0);
    assert.equal(novRowB.feePendingLaunch, true);

    const decDetail = await (await fetch(`${origin}/api/client-billing?month=2026-12&clientId=c-cross-launch`, {headers: {Cookie: cookie}})).json();
    assert.equal(decDetail.client.expectedCents, 380000);
    assert.equal(decDetail.client.expectedFeeCents, 380000);
    assert.equal(decDetail.client.receivedCents, 380000);
    assert.equal(decDetail.client.receivedFeeCents, 380000);
    assert.equal(decDetail.client.balanceCents, 0);
    assert.equal(decDetail.client.feePendingLaunch, false);
    assert.deepEqual(decDetail.client.dueDates, ['2026-12-03']);

    const decHist = decDetail.history.find(h => h.month === '2026-12');
    assert.ok(decHist);
    assert.equal(decHist.expectedFeeCents, 380000);
    assert.equal(decHist.receivedFeeCents, 380000);
    assert.equal(decHist.balanceCents, 0);

    // Verify workspace.js ledgerRecord on 2026-12 asOf 2026-12-10 shows paid & NOT overdue
    const workspaceCode = await (await fetch(`${origin}/workspace.js`)).text();
    const sharedCoreMod = await import('../lib/shared-core.mjs');
    const lifecycleMod = await import('../lib/client-lifecycle.mjs');
    const cloudSnapshot = await (await fetch(`${origin}/api/state`, {headers: {Cookie: cookie}})).json();
    const vmInst = await bootWorkspaceVm({
      workspaceCode,
      sharedCoreMod,
      lifecycleMod,
      cloudSnapshot,
      authAccount: {username: 'finboss', name: '财务总监', role: 'editor'},
      cookie,
      origin,
      hash: '#finance',
    });
    vm.runInContext("month = '2026-12'; void loadClientBilling('2026-12', {force: true});", vmInst.sandbox);
    await vmInst.flush();
    const rec = vm.runInContext("ledgerRecord(client('c-cross-launch'), '2026-12', '2026-12-10')", vmInst.sandbox);
    assert.equal(rec.balance, 0);
    assert.equal(rec.status, 'paid');
    assert.equal(rec.overdue, false);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('queryClientWindowSpend aggregates 收款(+) + bound 充值(+) minus 退款(+), ignoring 投放(-)/收入(+)/unbound', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-cb-spend-'));
  const DB = openDatabase(join(dir, 'test.db'));
  try {
    const ins = DB.sql.prepare(`
      INSERT INTO finance_entries(id, revision, payload, updated_at, updated_by)
      VALUES(?, 1, ?, '2026-11-20T00:00:00.000Z', '财务')
    `);
    // 收款(+) rechargeCents 10000元
    ins.run('e1', JSON.stringify({
      date: '2026-11-05', customer: '测试户', customerId: 'c1',
      direction: '+', amountCents: 980000, rechargeCents: 1000000, category: '收款', status: '已确认', account: '公司对公',
    }));
    // 充值(+) bound to c1 (e.g. direct top-up like 示例客户): 5000元
    ins.run('e2', JSON.stringify({
      date: '2026-11-10', customer: '测试户', customerId: 'c1',
      direction: '+', amountCents: 500000, rechargeCents: 500000, category: '充值', status: '已确认', account: '渠道C对公备款',
    }));
    // 退款(+) 2000元 -> should be subtracted
    ins.run('e3', JSON.stringify({
      date: '2026-11-15', customer: '测试户', customerId: 'c1',
      direction: '+', amountCents: 180000, rechargeCents: 200000, category: '退款', status: '已确认', account: '渠道B对私备款',
    }));
    // 投放(-) 10000元 -> must NOT be double-counted
    ins.run('e4', JSON.stringify({
      date: '2026-11-05', customer: '测试户', customerId: 'c1',
      direction: '-', amountCents: -900000, rechargeCents: -1000000, category: '投放', status: '已确认', account: '渠道B对私备款',
    }));
    // 收入(+) 服务费 3000元 -> must NOT be counted as ad spend
    ins.run('e5', JSON.stringify({
      date: '2026-11-05', customer: '测试户', customerId: 'c1',
      direction: '+', amountCents: 300000, rechargeCents: 300000, category: '收入', status: '已确认', account: '公司对公',
    }));
    // Unbound 充值(+) -> must NOT be counted
    ins.run('e6', JSON.stringify({
      date: '2026-11-06', customer: '内部备款', customerId: '',
      direction: '+', amountCents: 3000000, category: '充值', status: '已确认', account: '渠道B对私备款',
    }));

    const res = queryClientWindowSpend(DB, {clientId: 'c1', fromDate: '2026-11-01', toDate: '2026-11-30'});
    // Net = 1000000 + 500000 - 200000 = 1300000
    assert.equal(res.windowSpendCents, 1300000);
    assert.equal(res.grossCents, 1500000);
    assert.equal(res.refundCents, 200000);
    assert.equal(res.entryCount, 3);
  } finally {
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
