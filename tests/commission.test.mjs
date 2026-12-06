import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {
  DEFAULT_COMMISSION_RULES,
  addDays,
  firstMonthFeeCommissionCents,
  packageCostCents,
  passThroughMargin,
  shanghaiToday,
  shiftMonth,
  spendCommissionCents,
  syncWorkspaceDeals,
} from '../lib/commission-service.mjs';
import {diff} from '../lib/shared-core.mjs';
import {cleanupZeroFeeDeals} from '../scripts/cleanup-zero-fee-deals.mjs';

test('commission engine, 30-day maturity, deal sync/verify, legacy account migration, and staff isolation', async () => {
  // 1. Verify math helpers match spreadsheet exact formulas
  assert.equal(passThroughMargin(12, 8), (12 - 8) / 12);
  assert.equal(passThroughMargin(12, 0), 1);
  assert.equal(packageCostCents(DEFAULT_COMMISSION_RULES, '15口播+15混剪', false), 120000);
  assert.equal(firstMonthFeeCommissionCents(380000, 120000, 0.5), 130000);
  assert.equal(packageCostCents(DEFAULT_COMMISSION_RULES, '25口播+25混剪', true), 230000);
  assert.equal(firstMonthFeeCommissionCents(580000, 230000, 0.5), 175000);
  assert.equal(packageCostCents(DEFAULT_COMMISSION_RULES, '15混剪', false), 60000);
  assert.equal(firstMonthFeeCommissionCents(200000, 60000, 0.5), 70000);

  // 2. Verify legacy finance_accounts table (without 'staff' & 'person_id') migrates cleanly preserving active sessions
  const dir = mkdtempSync(join(tmpdir(), 'zl-comm-'));
  const dbPath = join(dir, 'legacy.db');
  const legacySql = new DatabaseSync(dbPath);
  legacySql.exec(`
    CREATE TABLE finance_accounts (
      username TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
      password_hash TEXT NOT NULL
    );
    CREATE TABLE finance_sessions (
      token_hash TEXT PRIMARY KEY,
      username TEXT NOT NULL REFERENCES finance_accounts(username) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    INSERT INTO finance_accounts(username,name,role,password_hash) VALUES('admin','林默','editor','salt:hash');
    INSERT INTO finance_sessions(token_hash,username,expires_at) VALUES('tokhash','admin', ${Date.now() + 999999});
  `);
  legacySql.close();

  const DB = openDatabase(dbPath);
  let server;
  try {
    const migratedAcc = DB.sql.prepare('SELECT * FROM finance_accounts WHERE username=?').get('admin');
    assert.equal(migratedAcc.person_id, '');
    const preservedSess = DB.sql.prepare('SELECT * FROM finance_sessions WHERE token_hash=?').get('tokhash');
    assert.equal(preservedSess.username, 'admin');

    const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
    initial.people.push({id: 'sales-2', name: '李销售', role: '销售'});
    // Pre-populate 6 active clients for test-ops -> tier 1 bonus 500元 (50000 cents)
    const today = shanghaiToday();
    const curMonth = today.slice(0, 7);
    const prevMonth = shiftMonth(curMonth, -1);
    const launch35Ago = addDays(prevMonth + '-02', -30);
    const settle1Month = addDays(launch35Ago, 30).slice(0, 7);
    assert.equal(settle1Month, prevMonth);
    for (let i = 1; i <= 5; i++) {
      initial.clients.push({
        id: `ops-extra-${i}`,
        name: `运营计户客户${i}`,
        start: addDays(monthFirstDay(settle1Month), -5),
        stage: '已成交',
        owner: 'sales-2',
        opsOwner: 'test-ops',
        price: 3800,
        rebateRate: 0,
      });
    }
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initial), 5, new Date().toISOString());

    const editorPass = 'EditorPass#2026';
    setFinanceAccount(DB, 'editor', '财务主编', 'editor', editorPass);

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const {port} = probe.address();
    await new Promise(r => probe.close(r));
    const origin = 'http://127.0.0.1:' + port;
    server = createWorkspaceServer({DB, origin});
    await new Promise(r => server.listen(port, '127.0.0.1', r));

    const get = (path, cookie = '') => fetch(origin + path, {headers: {Cookie: cookie}});
    const postState = (operations, cookie = '') => fetch(origin + '/api/state', {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
      body: JSON.stringify({operations}),
    });
    const postFin = (path, payload, cookie = '') => fetch(origin + path, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify(payload),
    });

    // 2b. Unified account gate protects all workspace APIs when accounts exist, while keeping static login shell reachable
    assert.equal((await get('/healthz')).status, 200);
    assert.equal((await get('/workspace')).status, 200);
    assert.equal((await get('/cloud-boot.js')).status, 200);
    assert.equal((await get('/api/auth/me')).status, 401);
    assert.equal((await get('/api/state')).status, 401);
    assert.equal((await postState([])).status, 401);
    assert.equal((await get('/api/praise')).status, 401);
    assert.equal((await get('/api/sales-board')).status, 401);
    assert.equal((await get('/api/images?id=missing')).status, 401);
    assert.equal((await get('/api/documents?id=missing')).status, 401);

    const loginRes = await postFin('/api/finance/login', {username: 'editor', password: editorPass});
    assert.equal(loginRes.status, 200);
    const editorCookie = loginRes.headers.get('set-cookie').split(';')[0];

    // 3. Create staff account via admin API bound to test-sales
    const staffPass = 'StaffPass#88';
    const accRes = await postFin('/api/finance/accounts', {
      username: 'xsales',
      name: '测试销售',
      role: 'staff',
      personId: 'test-sales',
      password: staffPass,
    }, editorCookie);
    assert.equal(accRes.status, 200);

    // 4. Mark two clients won via /api/state (one service fee 15+15 launched 35 days ago, one rebate pass-through 8% of 12%)
    const currentRes = await (await get('/api/state', editorCookie)).json();
    const prevState = currentRes.state;
    const nextState = structuredClone(prevState);

    const dealDate1 = launch35Ago;
    const lead = nextState.clients.find(c => c.id === 'test-lead');
    lead.stage = '已成交';
    lead.firstWonAt = dealDate1;
    lead.firstWonBy = 'test-sales';
    lead.start = launch35Ago;
    lead.platform = '本地推';
    lead.packageType = '15口播+15混剪';
    lead.price = 3800;
    lead.firstAmount = 3800;
    lead.platformRebateRate = 12;
    lead.rebateRate = 0;

    nextState.clients.push({
      id: 'rebate-deal-1',
      name: '示例职校测试',
      stage: '已成交',
      owner: 'test-sales',
      opsOwner: 'test-ops',
      firstWonAt: dealDate1,
      firstWonBy: 'test-sales',
      start: launch35Ago,
      platform: '本地推',
      packageType: '纯返点投放',
      price: 0,
      firstAmount: 0,
      platformRebateRate: 12,
      rebateRate: 8,
    });
    // Add 2 more verified deals for test-sales in same dealMonth later? For now test-sales has 2 deals -> tier 3%

    const saveRes = await postState(diff(prevState, nextState), editorCookie);
    assert.equal(saveRes.status, 200);

    // Public sales board shows 1 valid new deal (rebate-deal-1 is excluded from valid sales deal count)
    const board = await (await get(`/api/sales-board?month=${dealDate1.slice(0, 7)}`, editorCookie)).json();
    assert.equal(board.totalDeals, 1);
    assert.equal(board.pendingDeals, 1);
    assert.equal(board.verifiedDeals, 0);
    assert.equal(JSON.stringify(board).includes('Commission'), false);

    // Add a 0-yuan pure-rebate client (e.g. 示例装饰) and a <2000 low-fee client to verify rules
    const beforeExtras = (await (await get('/api/state', editorCookie)).json()).state;
    const withExtras = structuredClone(beforeExtras);
    withExtras.clients.push({
      id: 'zero-fee-demo',
      name: '示例装饰',
      stage: '已成交',
      owner: 'test-sales',
      opsOwner: 'test-ops',
      firstWonAt: dealDate1,
      firstWonBy: 'test-sales',
      start: launch35Ago,
      platform: '本地推',
      packageType: '纯返点投放',
      price: 0,
      firstAmount: 0,
      rebateRate: 0,
    }, {
      id: 'low-fee-deal',
      name: '小额测试客户',
      stage: '已成交',
      owner: 'test-sales',
      opsOwner: 'test-ops',
      firstWonAt: dealDate1,
      firstWonBy: 'test-sales',
      start: launch35Ago,
      platform: '本地推',
      packageType: '自定义',
      price: 1500,
      firstAmount: 1500,
      rebateRate: 0,
    });
    assert.equal((await postState(diff(beforeExtras, withExtras), editorCookie)).status, 200);
    const boardAfterExtras = await (await get(`/api/sales-board?month=${dealDate1.slice(0, 7)}`, editorCookie)).json();
    assert.equal(boardAfterExtras.totalDeals, 1); // neither zero-fee nor <2000 counts as a valid sales deal

    // Verify both deals in finance -> confirm entries & write back received in workspace_state!
    const commData1 = await (await get(`/api/finance/commission?month=${settle1Month}`, editorCookie)).json();
    const leadDeal = commData1.deals.find(d => d.client_id === 'test-lead');
    const rebDeal = commData1.deals.find(d => d.client_id === 'rebate-deal-1');
    const lowDeal = commData1.deals.find(d => d.client_id === 'low-fee-deal');
    assert.ok(leadDeal && rebDeal && lowDeal);
    assert.equal(commData1.deals.some(d => d.client_id === 'zero-fee-yayi'), false);
    assert.equal(lowDeal.countsAsValidDeal, false);

    assert.equal((await postFin('/api/finance/deal/verify', {id: leadDeal.id, action: 'verify', financeAccount: '对公招行'}, editorCookie)).status, 200);
    assert.equal((await postFin('/api/finance/deal/verify', {id: rebDeal.id, action: 'verify', financeAccount: '对公招行'}, editorCookie)).status, 200);

    const dealMonthBilling = await (await get(`/api/client-billing?month=${dealDate1.slice(0, 7)}`, editorCookie)).json();
    const leadBilling = dealMonthBilling.items.find(i => i.clientId === 'test-lead');
    assert.equal(leadBilling.receivedCents, 380000);

    // Update ad spend on matured cycles (set status 已核算)
    const leadCy1 = commData1.cycles.find(c => c.client_id === 'test-lead' && c.cycle_index === 1);
    const rebCy1 = commData1.cycles.find(c => c.client_id === 'rebate-deal-1' && c.cycle_index === 1);
    assert.equal(leadCy1.maturity_date, addDays(launch35Ago, 30));
    assert.equal(leadCy1.status, '待核算');
    assert.equal(leadCy1.costPending, true);

    // Give lead 1000000 cents (10,000元) ad spend with explicit manual costOverrideCents 120000 (1200元) -> fee comm 130000
    assert.equal((await postFin('/api/finance/commission/cycle', {
      id: leadCy1.id,
      adSpendCents: 1000000,
      costOverrideCents: 120000,
      status: '已核算',
    }, editorCookie)).status, 200);

    // Give rebate-deal-1 3000000 cents (30,000元) ad spend with 8/12 pass-through -> margin 1/3 -> sales 3% * 1/3 = 1% = 30000, ops 1% * 1/3 = 10000
    assert.equal((await postFin('/api/finance/commission/cycle', {
      id: rebCy1.id,
      adSpendCents: 3000000,
      status: '已核算',
    }, editorCookie)).status, 200);

    // Add manual allowance for test-ops
    assert.equal((await postFin('/api/finance/commission/adjustment', {
      month: settle1Month,
      personId: 'test-ops',
      roleType: 'ops',
      kind: 'allowance',
      amountCents: 20000,
      title: '优秀运营补贴',
    }, editorCookie)).status, 201);

    const commFinal = await (await get(`/api/finance/commission?month=${settle1Month}`, editorCookie)).json();
    const leadCyAfter = commFinal.cycles.find(c => c.id === leadCy1.id);
    assert.equal(leadCyAfter.costPending, false);
    const salesRow = commFinal.members.find(m => m.personId === 'test-sales');
    const opsRow = commFinal.members.find(m => m.personId === 'test-ops');

    assert.equal(spendCommissionCents(1000000, 0.01), 9901); // 10000 - 10000/1.01 = 99.01
    assert.equal(spendCommissionCents(1000000, 0), 0);
    assert.equal(salesRow.salesFirstFeeConfirmedCents, 130000);
    assert.equal(salesRow.salesSpendConfirmedCents, 58829); // (10000-10000/1.03) + (10000-10000/1.03)? 29126 + 29703
    const commDealMonth = await (await get(`/api/finance/commission?month=${dealDate1.slice(0, 7)}`, editorCookie)).json();
    const salesRowDealMonth = commDealMonth.members.find(m => m.personId === 'test-sales');
    assert.equal(salesRowDealMonth.verifiedDealCount, 1); // only test-lead (>=2000 & non-rebate) in dealMonth
    assert.equal(opsRow.opsBaseCents, 300000);
    assert.equal(opsRow.opsSpendConfirmedCents, 19868); // 9901 + 9967
    assert.equal(opsRow.adjustmentCents, 20000);
    // ops has ops-extra-1..5 + test-lead + low-fee-deal; zero-fee-yayi & rebate-deal-1 do NOT count.
    assert.ok(opsRow.opsActiveClientCount >= 6);
    assert.ok(opsRow.opsClientBonusCents >= 50000);

    // 4.5 Test cleanupZeroFeeDeals dry-run and --apply on a seeded stale 0-yuan deal
    DB.sql.prepare(
      `INSERT INTO sales_deals(id,client_id,client_name,sales_id,ops_id,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,contract_fee_cents,first_payment_cents,deal_date,deal_month,launch_date,verify_status,verified_at,verified_by,verified_fee_cents,linked_entry_id,note,created_at,updated_at)
       VALUES('stale-zero-deal','zero-fee-demo','示例装饰','test-sales','test-ops','本地推','自定义',0,12,0,0,0,?,?,?,'待财务核实','','',0,'','','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z')`
    ).run(dealDate1, dealDate1.slice(0, 7), launch35Ago);
    const dryClean = cleanupZeroFeeDeals(DB, {apply: false});
    assert.equal(dryClean.matchedCount, 1);
    assert.equal(dryClean.targets[0].clientName, '示例装饰');
    const applyClean = cleanupZeroFeeDeals(DB, {apply: true});
    assert.equal(applyClean.cleanedCount, 1);
    const cleanedRow = DB.sql.prepare("SELECT verify_status FROM sales_deals WHERE id='stale-zero-deal'").get();
    assert.equal(cleanedRow.verify_status, '已驳回');

    // 5. Lock settle1Month, then reject leadDeal -> auto creates clawback in curMonth!
    assert.equal((await postFin('/api/finance/commission/lock', {month: settle1Month}, editorCookie)).status, 200);
    const rejectRes = await postFin('/api/finance/deal/verify', {id: leadDeal.id, action: 'reject', note: '客户全额退款'}, editorCookie);
    assert.equal(rejectRes.status, 200);
    const curMonthPayroll = await (await get(`/api/finance/commission?month=${curMonth}`, editorCookie)).json();
    const clawback = curMonthPayroll.adjustments.find(a => a.person_id === 'test-sales' && a.kind === 'clawback');
    assert.ok(clawback);
    assert.equal(clawback.amount_cents, 159126); // 130000 fee comm + 29126 spend comm clawed back

    // 6. Staff login via /api/auth/login, workspace access, and strict finance isolation
    const staffLogin = await postFin('/api/auth/login', {username: 'xsales', password: staffPass});
    assert.equal(staffLogin.status, 200);
    const staffLoginBody = await staffLogin.json();
    assert.equal(staffLoginBody.username, 'xsales');
    assert.equal(staffLoginBody.role, 'staff');
    assert.equal(staffLoginBody.personId, 'test-sales');
    const setCookieHdr = staffLogin.headers.get('set-cookie');
    assert.match(setCookieHdr || '', /Max-Age=15552000/);
    assert.match(setCookieHdr || '', /HttpOnly; SameSite=Strict/);
    const staffCookie = setCookieHdr.split(';')[0];

    // Staff accesses /api/auth/me and workspace data APIs seamlessly
    const authMeRes = await get('/api/auth/me', staffCookie);
    assert.equal(authMeRes.status, 200);
    const authMe = await authMeRes.json();
    assert.equal(authMe.authenticated, true);
    assert.equal(authMe.account.personId, 'test-sales');
    assert.equal((await get('/api/state', staffCookie)).status, 200);
    assert.equal((await get('/api/praise', staffCookie)).status, 200);
    const salesBoardRes = await get(`/api/sales-board?month=${dealDate1.slice(0, 7)}`, staffCookie);
    assert.equal(salesBoardRes.status, 200);
    const salesBoardData = await salesBoardRes.json();
    assert.ok(salesBoardData.rankings.every(r => r.salesId !== 'test-ops'));
    const sbSalesRow = salesBoardData.rankings.find(r => r.salesId === 'test-sales');
    assert.equal(sbSalesRow.dealCount, 0); // leadDeal was rejected in step 5 above
    assert.equal(sbSalesRow.otherDealCount, 2); // low-fee-deal + rebate-deal-1
    assert.equal(salesBoardData.otherDeals, 2);

    // Staff blocked from company finance endpoints
    assert.equal((await get('/api/finance', staffCookie)).status, 403);
    assert.equal((await get(`/api/finance/commission?month=${settle1Month}`, staffCookie)).status, 403);

    // Staff gets ONLY own performance even if spoofing ?personId=test-ops
    const myRes = await get(`/api/my/performance?month=${settle1Month}&personId=test-ops`, staffCookie);
    assert.equal(myRes.status, 200);
    const myData = await myRes.json();
    assert.equal(myData.viewingPersonId, 'test-sales');
    assert.equal(myData.member.personId, 'test-sales');
    assert.equal(myData.people.length, 1);

    // Self-service password change via /api/auth/password & /api/my/password, then logout clears session
    assert.equal((await postFin('/api/auth/password', {currentPassword: staffPass, newPassword: 'NewStaff#88'}, staffCookie)).status, 200);
    const staffRelogin = await postFin('/api/auth/login', {username: 'xsales', password: 'NewStaff#88'});
    assert.equal(staffRelogin.status, 200);
    const staffCookie2 = staffRelogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await postFin('/api/my/password', {currentPassword: 'NewStaff#88', newPassword: 'NewStaff#99'}, staffCookie2)).status, 200);
    assert.equal((await postFin('/api/finance/login', {username: 'xsales', password: 'NewStaff#99'})).status, 200);
    // Updating an existing account with blank password preserves password hash and active sessions
    const accEditBlank = await postFin('/api/finance/accounts', {
      username: 'xsales',
      name: '测试销售改名',
      role: 'staff',
      personId: 'test-sales',
      password: '',
    }, editorCookie);
    assert.equal(accEditBlank.status, 200);
    assert.equal((await get('/api/auth/me', staffCookie2)).status, 200);
    assert.equal((await postFin('/api/auth/login', {username: 'xsales', password: 'NewStaff#99'})).status, 200);
    // Creating a new account with blank password is still rejected
    const accNewBlank = await postFin('/api/finance/accounts', {
      username: 'brandnewuser',
      name: '空密码新账号',
      role: 'viewer',
      password: '',
    }, editorCookie);
    assert.equal(accNewBlank.status, 400);
    assert.equal((await postFin('/api/auth/logout', {}, staffCookie2)).status, 200);
    assert.equal((await get('/api/auth/me', staffCookie2)).status, 401);

    // 7. Static assets for /my/ and /sales-board served properly
    for (const p of ['/my/', '/my.js', '/my.css']) {
      const res = await get(p);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    }

    // 8. Finance renewal entry syncs workspace renewal + received + cycle_index=2 service_fee_cents, and reverts on unconfirm/delete
    const finBeforeRen = await (await get('/api/finance', editorCookie)).json();
    const lowCust = finBeforeRen.customers.find(c => c.id === 'low-fee-deal');
    assert.ok(lowCust && /^\d{4}-\d{2}$/.test(lowCust.earliestRenewalMonth));
    const expectedRenMonth = shiftMonth(launch35Ago.slice(0, 7), 1);
    assert.equal(lowCust.earliestRenewalMonth, expectedRenMonth);

    // Cycle 2 starts at 0 service_fee_cents until finance confirms renewal
    const commBeforeRen = await (await get(`/api/finance/commission?month=${curMonth}`, editorCookie)).json();
    const lowCy2Before = commBeforeRen.cycles.find(c => c.client_id === 'low-fee-deal' && c.cycle_index === 2);
    if (lowCy2Before) assert.equal(lowCy2Before.service_fee_cents, 0);

    const stateBeforeRen = (await (await get('/api/state', editorCookie)).json()).state;
    const lowClientBefore = stateBeforeRen.clients.find(c => c.id === 'low-fee-deal');
    const prevCycleNo = lowClientBefore.cycleNo || 1;

    // Finance confirms 续费服务费 ¥2,800 (280000 cents)
    const renCreateRes = await postFin('/api/finance/entry', {
      date: today,
      customer: '小额测试客户',
      customerId: 'low-fee-deal',
      direction: '+',
      amountCents: 280000,
      performanceCents: 280000,
      category: '续费服务费',
      type: '续费服务费',
      status: '已确认',
      account: '公司对公',
    }, editorCookie);
    assert.equal(renCreateRes.status, 200);
    const renCreated = await renCreateRes.json();
    assert.equal(renCreated.renewalMonth, expectedRenMonth);

    const stateAfterRen = (await (await get('/api/state', editorCookie)).json()).state;
    assert.equal(stateAfterRen.periods[`low-fee-deal:${expectedRenMonth}`], undefined);
    const billAfterRen = await (await get(`/api/client-billing?month=${expectedRenMonth}`, editorCookie)).json();
    const lowProjAfterRen = billAfterRen.items.find(i => i.clientId === 'low-fee-deal');
    assert.equal(lowProjAfterRen.renewalStatus, '已续费');
    assert.equal(lowProjAfterRen.receivedCents, 280000);
    assert.equal(stateAfterRen.clients.find(c => c.id === 'low-fee-deal').cycleNo || 1, prevCycleNo); // does NOT auto-reset cycle

    // Finance renewal confirmation emits '💰 服务费收齐' celebration + team praise notifications
    const praiseAfterRen = await (await get('/api/praise', editorCookie)).json();
    const lowCeleb = praiseAfterRen.celebrations.find(c => c.eventKey === `receipt:low-fee-deal:${expectedRenMonth}`);
    assert.ok(lowCeleb, 'expected receipt celebration for low-fee-deal');
    assert.equal(lowCeleb.title, '💰 服务费收齐');
    const notifAfterRen = await (await get('/api/notifications?tab=praise', editorCookie)).json();
    assert.equal(notifAfterRen.items.some(n => n.category === 'praise' && n.clientId === 'low-fee-deal' && n.title.includes('服务费收齐')), true);

    const commAfterRen = await (await get(`/api/finance/commission?month=${curMonth}`, editorCookie)).json();
    const lowCy2After = commAfterRen.cycles.find(c => c.client_id === 'low-fee-deal' && c.cycle_index === 2);
    assert.ok(lowCy2After);
    assert.equal(lowCy2After.service_fee_cents, 280000);

    // Toggle to 待复核 -> reverts /api/client-billing renewalStatus to 待续费, receivedCents=0, cycle 2 fee=0
    assert.equal((await postFin('/api/finance/entry/status', {
      id: renCreated.id,
      revision: renCreated.revision,
      status: '待复核',
    }, editorCookie)).status, 200);
    const billAfterUnconfirm = await (await get(`/api/client-billing?month=${expectedRenMonth}`, editorCookie)).json();
    const lowProjUnconfirm = billAfterUnconfirm.items.find(i => i.clientId === 'low-fee-deal');
    assert.equal(lowProjUnconfirm.renewalStatus, '待续费');
    assert.equal(lowProjUnconfirm.receivedCents, 0);
    const commAfterUnconfirm = await (await get(`/api/finance/commission?month=${curMonth}`, editorCookie)).json();
    assert.equal(commAfterUnconfirm.cycles.find(c => c.client_id === 'low-fee-deal' && c.cycle_index === 2).service_fee_cents, 0);

    // Re-confirm -> delete -> restore roundtrip
    assert.equal((await postFin('/api/finance/entry/status', {
      id: renCreated.id,
      revision: renCreated.revision + 1,
      status: '已确认',
    }, editorCookie)).status, 200);
    assert.equal((await postFin('/api/finance/entries/batch-delete', {ids: [renCreated.id]}, editorCookie)).status, 200);
    const billAfterDel = await (await get(`/api/client-billing?month=${expectedRenMonth}`, editorCookie)).json();
    const lowProjDel = billAfterDel.items.find(i => i.clientId === 'low-fee-deal');
    assert.equal(lowProjDel.renewalStatus, '待续费');
    assert.equal(lowProjDel.receivedCents, 0);

    assert.equal((await postFin('/api/finance/entries/restore', {ids: [renCreated.id]}, editorCookie)).status, 200);
    const billAfterRestore = await (await get(`/api/client-billing?month=${expectedRenMonth}`, editorCookie)).json();
    const lowProjRestore = billAfterRestore.items.find(i => i.clientId === 'low-fee-deal');
    assert.equal(lowProjRestore.renewalStatus, '已续费');
    assert.equal(lowProjRestore.receivedCents, 280000);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

function monthFirstDay(ym) {
  return ym + '-01';
}

test('next-month payroll closeout: prevMonth cycle backfill, manual deal create/fix, manual cycle create, and renewal status', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-comm-next-'));
  const dbPath = join(dir, 'comm.db');
  const DB = openDatabase(dbPath);
  let server = null;
  try {
    const finPass = 'FinAdmin#2026';
    setFinanceAccount(DB, 'fin_adm', '财务主管', 'editor', finPass);
    const state = JSON.parse(readFileSync(join(process.cwd(), 'tests', 'fixture.json'), 'utf8'));
    // Add 3 test deals/clients for 王测试
    const salesId = 'sales-next-1';
    const opsId = 'ops-next-1';
    state.people = [
      ...(state.people || []),
      {id: salesId, name: '王测试', role: '销售'},
      {id: opsId, name: '李运营', role: '运营'},
    ];
    state.clients = [
      ...(state.clients || []),
      {id: 'old-no-deal', name: '老客补周期', stage: '已成交', price: 3000, rebateRate: 0, start: '2026-07-05', owner: salesId, opsOwner: opsId, platform: '本地推', firstWonAt: ''},
      {id: 'miss-oct', name: '漏填十月新单', stage: '已成交', price: 3800, rebateRate: 0, start: '2026-10-31', owner: salesId, opsOwner: opsId, platform: '本地推', firstWonAt: ''},
      {id: 'misdated-dec', name: '错月十二月单', stage: '已成交', price: 2000, rebateRate: 0, start: '2026-10-22', owner: salesId, opsOwner: opsId, platform: '小红书', firstWonAt: '2026-12-01'},
      {id: 'extra-oct-1', name: '十月第三单', stage: '已成交', price: 3000, rebateRate: 0, start: '2026-10-10', owner: salesId, opsOwner: opsId, platform: '本地推', firstWonAt: ''},
    ];
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(state), 5, new Date().toISOString());

    // 1. Cross-month sync (asOf = 2026-12-01) generates 2026-11 cycle for old-no-deal, not 2026-10
    syncWorkspaceDeals(DB, state, {asOf: '2026-12-01'});
    const oldCycles = DB.sql.prepare('SELECT cycle_index, settle_month FROM finance_commission_cycles WHERE client_id=? ORDER BY cycle_index').all('old-no-deal');
    assert.ok(oldCycles.some(c => c.settle_month === '2026-11'), 'should backfill prevMonth 2026-11 cycle');
    assert.ok(!oldCycles.some(c => c.settle_month <= '2026-10'), 'should not backfill 2026-10 or earlier');

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const {port} = probe.address();
    await new Promise(r => probe.close(r));
    const base = `http://127.0.0.1:${port}`;
    server = createWorkspaceServer({DB, origin: base});
    await new Promise(r => server.listen(port, '127.0.0.1', r));
    const post = (p, body, cookie) => fetch(base + p, {
      method: 'POST',
      headers: {Origin: base, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1', ...(cookie ? {Cookie: cookie} : {})},
      body: JSON.stringify(body),
    });
    const get = (p, cookie) => fetch(base + p, {headers: cookie ? {Cookie: cookie} : {}});

    const loginRes = await post('/api/finance/login', {username: 'fin_adm', password: finPass});
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    // 2. Manual deal create for miss-oct & extra-oct-1 (both in 2026-10, verified immediately)
    const mk1 = await post('/api/finance/deal/create', {
      clientId: 'miss-oct',
      dealDate: '2026-10-31',
      launchDate: '2026-10-31',
      feeCents: 380000,
      salesId,
      opsId,
      verifyNow: true,
    }, cookie);
    assert.equal(mk1.status, 201);
    const mkDup = await post('/api/finance/deal/create', {
      clientId: 'miss-oct',
      dealDate: '2026-10-31',
      feeCents: 380000,
    }, cookie);
    assert.equal(mkDup.status, 409);
    const mk2 = await post('/api/finance/deal/create', {
      clientId: 'extra-oct-1',
      dealDate: '2026-10-10',
      launchDate: '2026-10-10',
      feeCents: 300000,
      salesId,
      opsId,
      verifyNow: true,
    }, cookie);
    assert.equal(mk2.status, 201);

    // 3. Verify & fix misdated-dec (2026-12-01 -> 2026-10-22)
    const comm0 = await (await get('/api/finance/commission?month=2026-11', cookie)).json();
    assert.equal(comm0.prevMonth, '2026-10');
    assert.ok(Array.isArray(comm0.clients) && comm0.clients.some(c => c.id === 'miss-oct'));
    assert.match(comm0.recommendedMonth, /^\d{4}-\d{2}$/);
    const misDeal = comm0.deals.find(d => d.client_id === 'misdated-dec');
    assert.ok(misDeal);

    const fixRes = await post('/api/finance/deal/verify', {
      id: misDeal.id,
      action: 'verify',
      verifiedFeeCents: 200000,
      verifiedDate: '2026-10-22',
      dealDate: '2026-10-22',
      launchDate: '2026-10-22',
    }, cookie);
    assert.equal(fixRes.status, 200);
    const fixedBody = await fixRes.json();
    assert.equal(fixedBody.dealMonth, '2026-10');

    // Now 王测试 has 3 verified deals in 2026-10 -> 2026-11 base tier becomes 350000 (3~4单)
    const comm1 = await (await get('/api/finance/commission?month=2026-11', cookie)).json();
    const rep = comm1.members.find(m => m.personId === salesId);
    assert.equal(rep.prevMonthDealCount, 3);
    assert.equal(rep.salesBaseCents, 350000);

    // 4. Manual cycle create in 2026-11 + duplicate/lock checks
    const cyCreate = await post('/api/finance/commission/cycle/create', {
      clientId: 'old-no-deal',
      settleMonth: '2026-11',
      cycleIndex: 10,
      serviceFeeCents: 300000,
      adSpendCents: 1000000,
      status: '已核算',
    }, cookie);
    assert.equal(cyCreate.status, 201);
    const cyDup = await post('/api/finance/commission/cycle/create', {
      clientId: 'old-no-deal',
      settleMonth: '2026-11',
      cycleIndex: 10,
    }, cookie);
    assert.equal(cyDup.status, 409);

    // 5. Renewal status on 2026-11 cycle: 待续费 -> 已续费 after confirming 续费服务费
    const oldCyNov = comm1.cycles.find(c => c.client_id === 'old-no-deal' && c.settle_month === '2026-11' && c.cycle_index < 10);
    assert.ok(oldCyNov);
    assert.equal(oldCyNov.renewalStatus, '待续费');
    const renEntry = await post('/api/finance/entry', {
      date: '2026-11-15',
      customer: '老客补周期',
      customerId: 'old-no-deal',
      direction: '+',
      amountCents: 300000,
      performanceCents: 300000,
      category: '续费服务费',
      type: '续费服务费',
      renewalMonth: oldCyNov.renewalMonth,
      status: '已确认',
      account: '公司对公',
    }, cookie);
    assert.equal(renEntry.status, 200);
    const comm2 = await (await get('/api/finance/commission?month=2026-11', cookie)).json();
    const oldCyAfter = comm2.cycles.find(c => c.id === oldCyNov.id);
    assert.equal(oldCyAfter.renewalStatus, '已续费');
    assert.equal(oldCyAfter.service_fee_cents, 300000);
    const praiseOld = await (await get('/api/praise', cookie)).json();
    const oldCelebs = praiseOld.celebrations.filter(c => c.eventKey === `receipt:old-no-deal:${oldCyNov.renewalMonth}`);
    assert.equal(oldCelebs.length, 1);

    // Pre-filled received=3000 while renewal='待续费' -> confirming renewal still triggers celebration once without duplicating
    const stBeforePrefill = (await (await get('/api/state', cookie)).json()).state;
    const preKey = 'old-no-deal:2026-12';
    stBeforePrefill.periods ??= {};
    stBeforePrefill.periods[preKey] = {fee: 3000, received: 3000, renewal: '待续费', tasks: []};
    DB.sql.prepare('UPDATE workspace_state SET payload=?, revision=revision+1 WHERE id=?').run(JSON.stringify(stBeforePrefill), 'main');
    const prefillRen = await post('/api/finance/entry', {
      date: '2026-12-03',
      customer: '老客补周期',
      customerId: 'old-no-deal',
      direction: '+',
      amountCents: 300000,
      performanceCents: 300000,
      category: '续费服务费',
      type: '续费服务费',
      renewalMonth: '2026-12',
      status: '已确认',
      account: '公司对公',
    }, cookie);
    assert.equal(prefillRen.status, 200);
    const prefillCreated = await prefillRen.json();
    const praisePrefill1 = await (await get('/api/praise', cookie)).json();
    assert.equal(praisePrefill1.celebrations.filter(c => c.eventKey === 'receipt:old-no-deal:2026-12').length, 1);
    // Re-saving entry does not duplicate celebration
    assert.equal((await post('/api/finance/entry', {
      id: prefillCreated.id,
      revision: prefillCreated.revision,
      date: '2026-12-03',
      customer: '老客补周期',
      customerId: 'old-no-deal',
      direction: '+',
      amountCents: 300000,
      performanceCents: 300000,
      category: '续费服务费',
      type: '续费服务费',
      renewalMonth: '2026-12',
      status: '已确认',
      account: '公司对公',
      note: '二次保存不重复发喜报',
    }, cookie)).status, 200);
    const praisePrefill2 = await (await get('/api/praise', cookie)).json();
    assert.equal(praisePrefill2.celebrations.filter(c => c.eventKey === 'receipt:old-no-deal:2026-12').length, 1);

    // Lock 2026-11 -> manual cycle create in locked month returns 409
    assert.equal((await post('/api/finance/commission/lock', {month: '2026-11'}, cookie)).status, 200);
    const cyLocked = await post('/api/finance/commission/cycle/create', {
      clientId: 'old-no-deal',
      settleMonth: '2026-11',
      cycleIndex: 11,
    }, cookie);
    assert.equal(cyLocked.status, 409);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('auto ad spend: split 1.15~2.15 + 2.16~2.28 tail, missing-start monthly cycle, and audit freeze', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-comm-autospend-'));
  const dbPath = join(dir, 'comm.db');
  const DB = openDatabase(dbPath);
  let server = null;
  try {
    const finPass = 'FinAdmin#2026';
    setFinanceAccount(DB, 'fin_adm', '财务主管', 'editor', finPass);
    const state = JSON.parse(readFileSync(join(process.cwd(), 'tests', 'fixture.json'), 'utf8'));
    const salesId = 'sales-auto-1';
    const opsId = 'ops-auto-1';
    state.people = [
      ...(state.people || []),
      {id: salesId, name: '李销售', role: '销售'},
      {id: opsId, name: '张运营', role: '运营'},
    ];
    state.clients = [
      ...(state.clients || []),
      {
        id: 'c-split',
        name: '分段客户',
        stage: '已成交',
        owner: salesId,
        opsOwner: opsId,
        platform: '本地推',
        packageType: '自定义',
        price: 3000,
        firstAmount: 3000,
        firstWonAt: '2026-01-15',
        firstWonBy: salesId,
        start: '2026-01-15',
        rebateRate: 0,
        platformRebateRate: 12,
      },
      {
        id: 'c-nostart',
        name: '老客无上线日',
        stage: '已成交',
        owner: salesId,
        opsOwner: opsId,
        platform: '本地推',
        packageType: '纯返点投放',
        cooperationMode: 'rebate',
        price: 0,
        start: '',
        rebateRate: 6,
        platformRebateRate: 12,
      },
    ];
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(state), 5, new Date().toISOString());

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const {port} = probe.address();
    await new Promise(r => probe.close(r));
    const base = `http://127.0.0.1:${port}`;
    server = createWorkspaceServer({DB, origin: base});
    await new Promise(r => server.listen(port, '127.0.0.1', r));
    const loginRes = await fetch(`${base}/api/finance/login`, {
      method: 'POST',
      headers: {Origin: base, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'fin_adm', password: finPass}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];
    const post = (p, body) => fetch(`${base}${p}`, {
      method: 'POST',
      headers: {Origin: base, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1', Cookie: cookie},
      body: JSON.stringify(body),
    });
    const get = (p) => fetch(`${base}${p}`, {headers: {Cookie: cookie}});

    // c-split: 2026-01-20 收款 10000元 (in cycle 1: 2026-01-15..2026-02-13)
    // and 2026-02-20 收款 5000元 (in tail: 2026-02-14..2026-02-28)
    assert.equal((await post('/api/finance/entry', {
      date: '2026-01-20', customer: '分段客户', customerId: 'c-split',
      direction: '+', amountCents: 1000000, rechargeCents: 1000000,
      category: '收款', type: '收款', status: '已确认', account: '公司对公',
    })).status, 200);
    assert.equal((await post('/api/finance/entry', {
      date: '2026-02-20', customer: '分段客户', customerId: 'c-split',
      direction: '+', amountCents: 500000, rechargeCents: 500000,
      category: '收款', type: '收款', status: '已确认', account: '公司对公',
    })).status, 200);

    // c-nostart: 2026-11-10 收款 20000元, 2026-11-18 退款 3000元 -> net 17000元
    assert.equal((await post('/api/finance/entry', {
      date: '2026-11-10', customer: '老客无上线日', customerId: 'c-nostart',
      direction: '+', amountCents: 2000000, rechargeCents: 2000000,
      category: '收款', type: '收款', status: '已确认', account: '公司对私',
    })).status, 200);
    assert.equal((await post('/api/finance/entry', {
      date: '2026-11-18', customer: '老客无上线日', customerId: 'c-nostart',
      direction: '+', amountCents: 270000, rechargeCents: 300000,
      category: '退款', type: '退款', status: '已确认', account: '渠道B对私备款',
    })).status, 200);

    const febComm = await (await get('/api/finance/commission?month=2026-02')).json();
    const splitCy1 = febComm.cycles.find(c => c.client_id === 'c-split' && c.cycle_index === 1);
    const splitTail = febComm.cycles.find(c => c.client_id === 'c-split' && c.cycle_index === 202602);
    assert.ok(splitCy1 && splitTail);
    assert.equal(splitCy1.ad_spend_cents, 1000000);
    assert.equal(splitCy1.windowFromDate, '2026-01-15');
    assert.equal(splitCy1.windowToDate, '2026-02-13');
    assert.equal(splitTail.ad_spend_cents, 500000);
    assert.equal(splitTail.windowFromDate, '2026-02-14');
    assert.equal(splitTail.windowToDate, '2026-02-28');

    const novComm = await (await get('/api/finance/commission?month=2026-11')).json();
    const noStartCy = novComm.cycles.find(c => c.client_id === 'c-nostart' && c.cycle_index === 202611);
    assert.ok(noStartCy);
    assert.equal(noStartCy.ad_spend_cents, 1700000);
    assert.equal(noStartCy.status, '待核算');

    // Audit & freeze noStartCy -> subsequent ledger entry does NOT overwrite frozen ad_spend_cents
    const auditRes = await post('/api/finance/commission/cycle', {
      id: noStartCy.id,
      status: '已核算',
    });
    assert.equal(auditRes.status, 200);
    assert.equal((await post('/api/finance/entry', {
      date: '2026-11-25', customer: '老客无上线日', customerId: 'c-nostart',
      direction: '+', amountCents: 800000, rechargeCents: 800000,
      category: '收款', type: '收款', status: '已确认', account: '公司对私',
    })).status, 200);
    const novCommAfter = await (await get('/api/finance/commission?month=2026-11')).json();
    const noStartFrozen = novCommAfter.cycles.find(c => c.id === noStartCy.id);
    assert.equal(noStartFrozen.status, '已核算');
    assert.equal(noStartFrozen.ad_spend_cents, 1700000);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
