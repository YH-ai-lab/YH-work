import {randomUUID} from 'node:crypto';
import {snapshot} from '../database.mjs';
import {
  emitNotifications,
  revokeNotificationsBySource,
  resolveActorIdentity,
  resolveAllMemberRecipientKeys,
  resolveEditorRecipientKeys,
} from './notification-service.mjs';

export const ATTENDANCE_KINDS = ['事假', '病假', '调休', '外出', '其他扣款'];
export const ATTENDANCE_SLOTS = ['全天', '上午', '下午'];
export const DEFAULT_ATTENDANCE_WORK_DAYS = 21.75;

const MAX_JSON_BODY = 32 * 1024;
const VALID_DATE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store'},
});

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), {status});
};

const clean = (value, limit) => typeof value === 'string'
  ? value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim().slice(0, limit)
  : '';

const validDate = d => VALID_DATE.test(d) && Number.isFinite(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const validMonth = m => VALID_MONTH.test(m);

function shanghaiToday(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getAttendanceWorkDays(sql, month) {
  const row = sql.prepare('SELECT payload FROM finance_commission_rules WHERE effective_month <= ? ORDER BY effective_month DESC LIMIT 1').get(month);
  if (!row) return DEFAULT_ATTENDANCE_WORK_DAYS;
  try {
    const parsed = JSON.parse(row.payload);
    const wd = Number(parsed?.attendanceWorkDays);
    return Number.isFinite(wd) && wd > 0 && wd <= 31 ? wd : DEFAULT_ATTENDANCE_WORK_DAYS;
  } catch {
    return DEFAULT_ATTENDANCE_WORK_DAYS;
  }
}

async function readJsonBody(req, url) {
  const editHdr = req.headers['x-yhwork-edit'];
  const finHdr = req.headers['x-yhwork-finance'];
  if (req.headers.origin !== url.origin ||
      (editHdr !== 'public-workspace' && finHdr !== '1') ||
      req.headers['content-type']?.split(';')[0] !== 'application/json') {
    fail('请从工作台或财务页面提交', 403);
  }
  if (Number(req.headers['content-length']) > MAX_JSON_BODY) fail('提交内容过长', 413);
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length <= MAX_JSON_BODY) chunks.push(chunk);
  }
  if (length > MAX_JSON_BODY) fail('提交内容过长', 413);
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks));
  } catch {
    fail('提交格式无效');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('提交格式无效');
  return input;
}

/**
 * Computes payroll deduction in cents for a single attendance record.
 * @param {object} record - Attendance DB row or mapped record.
 * @param {number} baseCents - Employee's monthly base salary in cents.
 * @param {number} [workDays] - Monthly payroll working days divisor (default 21.75).
 * @returns {number} Non-negative deduction amount in cents.
 */
export function computeAttendanceRecordDeductionCents(record, baseCents, workDays = DEFAULT_ATTENDANCE_WORK_DAYS) {
  if (!record) return 0;
  const overrideRaw = record.deduct_override_cents !== undefined ? record.deduct_override_cents : record.deductOverrideCents;
  if (overrideRaw !== null && overrideRaw !== undefined && overrideRaw !== '') {
    const num = Number(overrideRaw);
    return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
  }
  if (record.kind === '事假' || record.kind === '病假') {
    const base = Math.max(0, Number(baseCents) || 0);
    const divisor = Number(workDays) > 0 ? Number(workDays) : DEFAULT_ATTENDANCE_WORK_DAYS;
    const days = Math.max(0, Number(record.days) || 0);
    return Math.round((base / divisor) * days);
  }
  return 0;
}

function mapAttendanceRow(row, {isAdmin = true, viewerPersonId = ''} = {}) {
  const isOwn = Boolean(viewerPersonId && row.person_id === viewerPersonId);
  const canSeeNote = isAdmin || isOwn;
  return {
    id: row.id,
    workDate: row.work_date,
    month: row.month,
    personId: row.person_id,
    kind: row.kind,
    slot: row.slot,
    days: Number(row.days || 0),
    deductOverrideCents: row.deduct_override_cents === null || row.deduct_override_cents === undefined ? null : Number(row.deduct_override_cents),
    note: canSeeNote ? (row.note || '') : '',
    createdBy: row.created_by || '',
    createdAt: row.created_at || '',
    updatedBy: row.updated_by || '',
    updatedAt: row.updated_at || '',
  };
}

function emitAttendanceNotifications(DB, state, record, targetPerson, account, {isUpdate = false} = {}) {
  if (!DB?.sql || !record) return;
  const sourceRef = `attendance:${record.id}`;
  revokeNotificationsBySource(DB, sourceRef);
  const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account, state, account ? '' : record.person_id);
  const editorKeys = resolveEditorRecipientKeys(DB.sql);
  const items = [];
  const personName = targetPerson?.name || '成员';
  const suffix = isUpdate ? '（已更新）' : '';

  if (record.kind === '其他扣款') {
    const yuan = (Number(record.deduct_override_cents || 0) / 100).toFixed(2);
    const recipients = new Set([...editorKeys, `person:${record.person_id}`]);
    for (const rk of recipients) {
      items.push({
        recipientKey: rk,
        dedupeKey: `att:${record.id}:${record.updated_at || record.created_at}`,
        category: 'review',
        level: 'warn',
        actorId: actorPersonId,
        actorName: actorName || '管理员',
        title: `⚠️ 考勤扣款登记 · ${personName}${suffix}`,
        body: `${record.work_date} · 其他扣款 ¥${yuan}${record.note ? `（${record.note}）` : ''}`,
        targetType: 'my_perf',
        targetId: record.month,
        sourceRef,
      });
    }
  } else {
    const allKeys = resolveAllMemberRecipientKeys(DB.sql, state);
    const level = (record.kind === '事假' || record.kind === '病假') ? 'warn' : 'info';
    const baseBody = `${personName} · ${record.work_date}（${record.slot}）${record.kind}`;
    const adminBody = record.note ? `${baseBody} · 事由：${record.note}` : baseBody;
    const teamBody = `${baseBody}，请注意排期与协同`;
    for (const rk of allKeys) {
      const isMgr = editorKeys.has(rk);
      items.push({
        recipientKey: rk,
        dedupeKey: `att:${record.id}:${record.updated_at || record.created_at}`,
        category: 'announce',
        level,
        actorId: actorPersonId || record.person_id,
        actorName: personName,
        title: `🗓️ ${personName} ${record.kind}（${record.work_date} ${record.slot}）${suffix}`,
        body: isMgr ? adminBody : teamBody,
        targetType: 'calendar',
        targetId: record.work_date,
        sourceRef,
      });
    }
  }
  emitNotifications(DB, items, {excludePersonId: actorPersonId, excludeUsername: actorUsername});
}

function isMonthLocked(sql, month) {
  return Boolean(sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(month));
}

function monthsBetween(fromDate, toDate) {
  const result = [];
  let cur = fromDate.slice(0, 7);
  const end = toDate.slice(0, 7);
  let guard = 0;
  while (cur <= end && guard < 24) {
    result.push(cur);
    const [y, m] = cur.split('-').map(Number);
    cur = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
    guard += 1;
  }
  return result;
}

export async function serveAttendance(req, url, DB, account, {writeAudit} = {}) {
  const path = url.pathname;
  const sql = DB.sql;
  const isAdmin = !account || account.role === 'editor';

  try {
    if (path === '/api/attendance' && req.method === 'GET') {
      const today = shanghaiToday();
      const fromParam = clean(url.searchParams.get('from') || '', 10);
      const toParam = clean(url.searchParams.get('to') || '', 10);
      const monthParam = clean(url.searchParams.get('month') || '', 7);

      if (validDate(fromParam) && validDate(toParam) && fromParam <= toParam) {
        const rows = sql.prepare(
          "SELECT * FROM workspace_attendance WHERE deleted_at='' AND work_date>=? AND work_date<=? ORDER BY work_date ASC, created_at ASC"
        ).all(fromParam, toParam);
        const viewerPersonId = account?.personId || '';
        const visibleRows = isAdmin ? rows : rows.filter(r => r.kind !== '其他扣款' || r.person_id === viewerPersonId);
        const spanMonths = monthsBetween(fromParam, toParam);
        const lockedMonths = spanMonths.filter(m => isMonthLocked(sql, m));
        const refMonth = toParam.slice(0, 7);
        return json({
          month: refMonth,
          from: fromParam,
          to: toParam,
          locked: lockedMonths.length > 0 && lockedMonths.length === spanMonths.length,
          lockedMonths,
          workDays: getAttendanceWorkDays(sql, refMonth),
          records: visibleRows.map(r => mapAttendanceRow(r, {isAdmin, viewerPersonId})),
        });
      }

      const month = validMonth(monthParam) ? monthParam : today.slice(0, 7);
      const rows = sql.prepare(
        "SELECT * FROM workspace_attendance WHERE deleted_at='' AND month=? ORDER BY work_date ASC, created_at ASC"
      ).all(month);
      const viewerPersonId = account?.personId || '';
      const visibleRows = isAdmin ? rows : rows.filter(r => r.kind !== '其他扣款' || r.person_id === viewerPersonId);
      const locked = isMonthLocked(sql, month);
      return json({
        month,
        locked,
        lockedMonths: locked ? [month] : [],
        workDays: getAttendanceWorkDays(sql, month),
        records: visibleRows.map(r => mapAttendanceRow(r, {isAdmin, viewerPersonId})),
      });
    }

    if (path === '/api/attendance' && req.method === 'POST') {
      const input = await readJsonBody(req, url);
      if (account?.role === 'viewer') fail('只读账号不可登记或修改考勤', 403);

      const id = clean(String(input.id || ''), 120);
      const workDate = clean(String(input.workDate || ''), 10);
      const personId = clean(String(input.personId || ''), 80);
      const kind = clean(String(input.kind || ''), 20);
      const rawSlot = clean(String(input.slot || '全天'), 10) || '全天';
      const note = clean(String(input.note || ''), 300);

      if (!validDate(workDate)) fail('请选择有效日期');
      if (!ATTENDANCE_KINDS.includes(kind)) fail('考勤类型无效');
      if (!ATTENDANCE_SLOTS.includes(rawSlot)) fail('请假时段无效');

      const {state} = snapshot(DB);
      const people = (state.people || []).filter(p => p && !p.deletedAt);
      const targetPerson = people.find(p => p.id === personId);
      if (!targetPerson) fail('请选择有效的团队成员');

      if (!isAdmin) {
        if (!account?.personId) fail('当前账号未绑定团队成员，无法登记考勤', 403);
        if (personId !== account.personId) fail('仅可登记或修改本人的考勤记录', 403);
      }

      const month = workDate.slice(0, 7);
      const slot = kind === '其他扣款' ? '全天' : rawSlot;
      const days = kind === '其他扣款' ? 0 : (slot === '全天' ? 1 : 0.5);

      let deductOverrideCents = null;
      const rawOverride = input.deductOverrideCents;
      if (kind === '其他扣款') {
        if (!Number.isSafeInteger(rawOverride) || rawOverride <= 0 || rawOverride > 100000000) {
          fail('选择「其他扣款」时请填写大于 0 的扣款金额');
        }
        deductOverrideCents = rawOverride;
      } else if (isAdmin && rawOverride !== null && rawOverride !== undefined && rawOverride !== '') {
        if (!Number.isSafeInteger(rawOverride) || rawOverride < 0 || rawOverride > 100000000) {
          fail('指定扣款金额无效');
        }
        deductOverrideCents = rawOverride;
      }

      const now = new Date().toISOString();
      const actorName = account?.name || targetPerson.name || '工作台';

      sql.exec('BEGIN IMMEDIATE');
      try {
        if (id) {
          const prior = sql.prepare("SELECT * FROM workspace_attendance WHERE id=? AND deleted_at=''").get(id);
          if (!prior) fail('找不到该考勤记录', 404);
          if (!isAdmin && prior.person_id !== account.personId) fail('仅可修改本人的考勤记录', 403);
          if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可修改考勤记录`, 409);
          if (month !== prior.month && isMonthLocked(sql, month)) fail(`${month} 已锁账，不可修改考勤记录`, 409);

          sql.prepare(
            `UPDATE workspace_attendance
             SET work_date=?, month=?, person_id=?, kind=?, slot=?, days=?, deduct_override_cents=?, note=?, updated_by=?, updated_at=?
             WHERE id=?`
          ).run(workDate, month, personId, kind, slot, days, deductOverrideCents, note, actorName, now, id);

          const updated = sql.prepare('SELECT * FROM workspace_attendance WHERE id=?').get(id);
          if (writeAudit) {
            writeAudit(sql, account || {username: 'workspace', name: actorName}, {
              module: 'attendance',
              action: 'update',
              targetId: id,
              targetSummary: `${workDate} · ${targetPerson.name} · ${kind}${kind === '其他扣款' ? '' : `(${slot})`}`,
              changes: [{field: 'kind', label: '考勤变更', before: `${prior.work_date} ${prior.kind}(${prior.slot})`, after: `${workDate} ${kind}(${slot})`}],
            });
          }
          sql.exec('COMMIT');
          try { emitAttendanceNotifications(DB, state, updated, targetPerson, account, {isUpdate: true}); } catch {}
          return json({record: mapAttendanceRow(updated, {isAdmin, viewerPersonId: account?.personId || ''})});
        }

        if (isMonthLocked(sql, month)) fail(`${month} 已锁账，不可新增考勤记录`, 409);
        const newId = randomUUID();
        sql.prepare(
          `INSERT INTO workspace_attendance(id,work_date,month,person_id,kind,slot,days,deduct_override_cents,note,created_by,created_at,updated_by,updated_at,deleted_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'')`
        ).run(newId, workDate, month, personId, kind, slot, days, deductOverrideCents, note, actorName, now, actorName, now);

        const created = sql.prepare('SELECT * FROM workspace_attendance WHERE id=?').get(newId);
        if (writeAudit) {
          writeAudit(sql, account || {username: 'workspace', name: actorName}, {
            module: 'attendance',
            action: 'create',
            targetId: newId,
            targetSummary: `${workDate} · ${targetPerson.name} · ${kind}${kind === '其他扣款' ? '' : `(${slot})`}`,
            changes: [{field: 'kind', label: '新增考勤', before: '正常上班', after: `${workDate} ${kind}`}]});
        }
        sql.exec('COMMIT');
        try { emitAttendanceNotifications(DB, state, created, targetPerson, account, {isUpdate: false}); } catch {}
        return json({record: mapAttendanceRow(created, {isAdmin, viewerPersonId: account?.personId || ''})}, 201);
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (path === '/api/attendance/delete' && req.method === 'POST') {
      const input = await readJsonBody(req, url);
      if (account?.role === 'viewer') fail('只读账号不可删除考勤', 403);
      const id = clean(String(input.id || ''), 120);
      if (!id) fail('缺少记录标识');

      const now = new Date().toISOString();
      const actorName = account?.name || '工作台';

      sql.exec('BEGIN IMMEDIATE');
      try {
        const prior = sql.prepare("SELECT * FROM workspace_attendance WHERE id=? AND deleted_at=''").get(id);
        if (!prior) fail('找不到该考勤记录', 404);
        if (!isAdmin && (!account?.personId || prior.person_id !== account.personId)) {
          fail('仅可删除本人的考勤记录', 403);
        }
        if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可删除考勤记录`, 409);

        sql.prepare('UPDATE workspace_attendance SET deleted_at=?, updated_by=?, updated_at=? WHERE id=?')
          .run(now, actorName, now, id);
        if (writeAudit) {
          writeAudit(sql, account || {username: 'workspace', name: actorName}, {
            module: 'attendance',
            action: 'delete',
            targetId: id,
            targetSummary: `${prior.work_date} · ${prior.kind}(${prior.slot})`,
            changes: [{field: 'status', label: '考勤状态', before: `${prior.work_date} ${prior.kind}`, after: '已取消'}],
          });
        }
        sql.exec('COMMIT');
        try { revokeNotificationsBySource(DB, `attendance:${id}`); } catch {}
        return json({id, deleted: true});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    return json({error: '此操作不可用'}, 404);
  } catch (error) {
    return json({error: error.status ? error.message : '暂时无法处理考勤操作，请稍后重试'}, error.status || 500);
  }
}
