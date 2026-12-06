import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {computeAttendanceRecordDeductionCents} from '../lib/attendance-service.mjs';
import {computeMonthlyPayroll} from '../lib/commission-service.mjs';

test('calendar attendance, self-service leave, permissions, payroll deduction, rules, and month lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-att-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server;
  try {
    const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initial), 5, new Date().toISOString());

    const editorPass = 'EditorPass#2026';
    const opsPass = 'OpsPass#2026';
    const salesPass = 'SalesPass#2026';
    const viewerPass = 'ViewerPass#2026';
    setFinanceAccount(DB, 'editor', '财务管理员', 'editor', editorPass);
    setFinanceAccount(DB, 'ops-user', '测试运营', 'staff', opsPass, {personId: 'test-ops', minPasswordLength: 8});
    setFinanceAccount(DB, 'sales-user', '测试销售', 'staff', salesPass, {personId: 'test-sales', minPasswordLength: 8});
    setFinanceAccount(DB, 'viewer-user', '财务只读', 'viewer', viewerPass, {minPasswordLength: 8});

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
      const res = await postFin('/api/finance/login', {username, password});
      assert.equal(res.status, 200);
      return res.headers.get('set-cookie').split(';')[0];
    };

    const editorCookie = await login('editor', editorPass);
    const opsCookie = await login('ops-user', opsPass);
    const salesCookie = await login('sales-user', salesPass);
    const viewerCookie = await login('viewer-user', viewerPass);

    // 1. Unit check of deduction math
    assert.equal(computeAttendanceRecordDeductionCents({kind: '事假', days: 1, deductOverrideCents: null}, 300000, 21.75), Math.round(300000 / 21.75));
    assert.equal(computeAttendanceRecordDeductionCents({kind: '病假', days: 0.5, deductOverrideCents: null}, 300000, 21.75), Math.round((300000 / 21.75) * 0.5));
    assert.equal(computeAttendanceRecordDeductionCents({kind: '调休', days: 1, deductOverrideCents: null}, 300000, 21.75), 0);
    assert.equal(computeAttendanceRecordDeductionCents({kind: '外出', days: 0.5, deductOverrideCents: null}, 300000, 21.75), 0);
    assert.equal(computeAttendanceRecordDeductionCents({kind: '事假', days: 1, deductOverrideCents: 0}, 300000, 21.75), 0);
    assert.equal(computeAttendanceRecordDeductionCents({kind: '其他扣款', days: 0, deductOverrideCents: 5000}, 300000, 21.75), 5000);

    // 2. Staff self-service leave (no approval needed) & permission isolation
    const month = '2026-11';
    const leave1Res = await postWs('/api/attendance', {
      workDate: '2026-11-05',
      personId: 'test-ops',
      kind: '事假',
      slot: '全天',
      deductOverrideCents: 0, // staff attempt to self-exempt should be ignored
      note: '家里有事',
    }, opsCookie);
    assert.equal(leave1Res.status, 201);
    const {record: leave1} = await leave1Res.json();
    assert.equal(leave1.days, 1);
    assert.equal(leave1.deductOverrideCents, null);

    // Staff cannot register or edit/delete someone else's record
    assert.equal((await postWs('/api/attendance', {
      workDate: '2026-11-06',
      personId: 'test-sales',
      kind: '事假',
      slot: '全天',
    }, opsCookie)).status, 403);
    assert.equal((await postWs('/api/attendance', {
      id: leave1.id,
      workDate: '2026-11-05',
      personId: 'test-ops',
      kind: '病假',
      slot: '上午',
    }, salesCookie)).status, 403);
    assert.equal((await postWs('/api/attendance/delete', {id: leave1.id}, salesCookie)).status, 403);
    assert.equal((await postWs('/api/attendance', {
      workDate: '2026-11-06',
      personId: 'test-ops',
      kind: '调休',
      slot: '全天',
    }, viewerCookie)).status, 403);

    // Ops edits own half-day sick leave + adds comp/out leave
    const sickRes = await postWs('/api/attendance', {
      workDate: '2026-11-10',
      personId: 'test-ops',
      kind: '病假',
      slot: '上午',
      note: '看病半天',
    }, opsCookie);
    assert.equal(sickRes.status, 201);
    const compRes = await postWs('/api/attendance', {
      workDate: '2026-11-12',
      personId: 'test-ops',
      kind: '调休',
      slot: '全天',
    }, opsCookie);
    assert.equal(compRes.status, 201);

    // Other deduction requires > 0 amount
    assert.equal((await postWs('/api/attendance', {
      workDate: '2026-11-15',
      personId: 'test-ops',
      kind: '其他扣款',
      deductOverrideCents: 0,
    }, editorCookie)).status, 400);

    const otherRes = await postFin('/api/attendance', {
      workDate: '2026-11-15',
      personId: 'test-ops',
      kind: '其他扣款',
      deductOverrideCents: 5000,
      note: '迟到扣款',
    }, editorCookie);
    assert.equal(otherRes.status, 201);

    // Cross-month range GET works for week view
    const rangeRes = await (await get('/api/attendance?from=2026-10-30&to=2026-11-06', opsCookie)).json();
    assert.equal(rangeRes.records.length, 1);
    assert.equal(rangeRes.records[0].id, leave1.id);

    // 3. Payroll deduction verification (ops base = 300000 cents)
    let payroll = computeMonthlyPayroll(DB, month);
    let opsMember = payroll.members.find(m => m.personId === 'test-ops');
    const expectedFull = Math.round(300000 / 21.75);
    const expectedHalf = Math.round((300000 / 21.75) * 0.5);
    const expectedDeduct = expectedFull + expectedHalf + 5000;
    assert.equal(opsMember.attendanceLeaveDays, 1.5);
    assert.equal(opsMember.attendanceRecordsCount, 4);
    assert.equal(opsMember.attendanceDeductionCents, expectedDeduct);
    assert.equal(opsMember.confirmedTotalCents, opsMember.opsBaseCents + opsMember.opsClientBonusCents + opsMember.opsSpendConfirmedCents - expectedDeduct);

    // Personal portal exposes attendanceRecords & deduction
    const myRes = await (await get(`/api/my/performance?month=${month}`, opsCookie)).json();
    assert.equal(myRes.rules.attendanceWorkDays, 21.75);
    assert.equal(myRes.member.attendanceDeductionCents, expectedDeduct);
    assert.equal(myRes.member.attendanceRecords.length, 4);

    // 4. Admin updates workDays rule to 20 days & exempts sick leave
    assert.equal((await postFin('/api/finance/commission/rules', {
      effectiveMonth: month,
      rules: {...payroll.rules, attendanceWorkDays: 20},
    }, editorCookie)).status, 200);
    const {record: sickRec} = await sickRes.json();
    assert.equal((await postFin('/api/attendance', {
      id: sickRec.id,
      workDate: sickRec.workDate,
      personId: sickRec.personId,
      kind: sickRec.kind,
      slot: sickRec.slot,
      deductOverrideCents: 0,
      note: '病假免扣',
    }, editorCookie)).status, 200);

    payroll = computeMonthlyPayroll(DB, month);
    opsMember = payroll.members.find(m => m.personId === 'test-ops');
    assert.equal(opsMember.attendanceDeductionCents, Math.round(300000 / 20) + 5000);

    // 5. Staff deletes own comp leave record; deleted record no longer listed
    const {record: compRec} = await compRes.json();
    assert.equal((await postWs('/api/attendance/delete', {id: compRec.id}, opsCookie)).status, 200);
    const listAfterDel = await (await get(`/api/attendance?month=${month}`, opsCookie)).json();
    assert.equal(listAfterDel.records.length, 3);

    // 6. Lock month freezes attendance and blocks modifications with 409
    assert.equal((await postFin('/api/finance/commission/lock', {month}, editorCookie)).status, 200);
    assert.equal((await postWs('/api/attendance', {
      workDate: '2026-11-20',
      personId: 'test-ops',
      kind: '事假',
      slot: '全天',
    }, opsCookie)).status, 409);
    assert.equal((await postWs('/api/attendance/delete', {id: leave1.id}, editorCookie)).status, 409);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
