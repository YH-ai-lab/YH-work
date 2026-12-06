import {randomUUID} from 'node:crypto';
import {snapshot} from '../database.mjs';
import {
  addDays,
  collectClientRenewalDueMonths,
  firstRenewalMonth,
  isManagedServiceClient,
  overlapsServiceMonth,
} from './client-lifecycle.mjs';
import {queryClientBillingMonth} from './client-billing.mjs';
import {shanghaiDate} from './praise-service.mjs';

const VALID_TABS = new Set(['all', 'unread', 'client', 'review', 'praise', 'company']);
const MAX_JSON_BODY = 16 * 1024;
const PERIODIC_SYNC_MS = 45 * 1000;
const periodicSyncMap = new WeakMap();

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'},
});

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), {status});
};

const clean = (value, limit = 300) => typeof value === 'string'
  ? value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim().slice(0, limit)
  : '';

function readStateSafe(DB) {
  try {
    return snapshot(DB).state;
  } catch {
    return null;
  }
}

function personNameById(state, personId) {
  if (!personId || !Array.isArray(state?.people)) return '';
  return state.people.find(p => p.id === personId)?.name || '';
}

function clientOpsOwner(c) {
  return c?.opsOwner || c?.operationsOwner || '';
}

function isArchiveStage(stage) {
  return stage === '已成交' || stage === '已停投';
}

export function resolveActorIdentity(DB, account, state = null, explicitPersonId = '') {
  const st = state || readStateSafe(DB);
  const pid = clean(explicitPersonId || account?.personId || '', 80);
  let actorPersonId = pid;
  if (!actorPersonId && account?.name && Array.isArray(st?.people)) {
    actorPersonId = st.people.find(p => p.name === account.name)?.id || '';
  }
  const actorUsername = clean(account?.username || '', 80);
  const actorName = clean(account?.name || personNameById(st, actorPersonId) || '', 80);
  return {actorPersonId, actorUsername, actorName};
}

export function resolveEditorRecipientKeys(sql) {
  const rows = sql.prepare("SELECT username, person_id FROM finance_accounts WHERE role='editor'").all();
  const keys = new Set();
  for (const r of rows) {
    if (r.person_id) keys.add('person:' + r.person_id);
    else if (r.username) keys.add('user:' + r.username);
  }
  return keys;
}

export function resolveAllMemberRecipientKeys(sql, state = null) {
  const keys = new Set();
  if (Array.isArray(state?.people)) {
    for (const p of state.people) {
      if (p?.id && p.status !== '离职') keys.add('person:' + p.id);
    }
  }
  const rows = sql.prepare('SELECT username, person_id FROM finance_accounts').all();
  for (const r of rows) {
    if (r.person_id) keys.add('person:' + r.person_id);
    else if (r.username) keys.add('user:' + r.username);
  }
  return keys;
}

export function matchPersonIdByName(state, name) {
  const target = clean(name, 80);
  if (!target || !Array.isArray(state?.people)) return '';
  return state.people.find(p => p?.name === target)?.id || '';
}

export function matchClientInState(state, {customerId = '', customerName = ''} = {}) {
  const list = Array.isArray(state?.clients) ? state.clients : [];
  if (customerId) {
    const byId = list.find(c => c.id === customerId && !c.deletedAt);
    if (byId) return byId;
  }
  const cname = clean(customerName, 160);
  if (cname) {
    return list.find(c => !c.deletedAt && c.name === cname) || null;
  }
  return null;
}

export function emitNotifications(DB, items, {excludePersonId = '', excludeUsername = ''} = {}) {
  if (!DB?.sql || !Array.isArray(items) || !items.length) return 0;
  const now = new Date().toISOString();
  const insert = DB.sql.prepare(
    `INSERT OR IGNORE INTO workspace_notifications
     (id, dedupe_key, recipient_key, category, level, actor_id, actor_name, client_id, client_name, title, body, target_type, target_id, source_ref, read_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?)`
  );
  let inserted = 0;
  for (const raw of items) {
    const recipientKey = clean(raw?.recipientKey || '', 120);
    if (!recipientKey) continue;
    if (excludePersonId && recipientKey === 'person:' + excludePersonId) continue;
    if (excludeUsername && recipientKey === 'user:' + excludeUsername) continue;
    const title = clean(raw.title || '', 160);
    if (!title) continue;
    const dedupeKey = clean(raw.dedupeKey || '', 160);
    const category = ['praise', 'client', 'review', 'due', 'announce'].includes(raw.category) ? raw.category : 'client';
    const level = ['info', 'ok', 'warn', 'urgent'].includes(raw.level) ? raw.level : 'info';
    const res = insert.run(
      randomUUID(),
      dedupeKey,
      recipientKey,
      category,
      level,
      clean(raw.actorId || '', 80),
      clean(raw.actorName || '', 80),
      clean(raw.clientId || '', 80),
      clean(raw.clientName || '', 160),
      title,
      clean(raw.body || '', 400),
      clean(raw.targetType || '', 60),
      clean(raw.targetId || '', 120),
      clean(raw.sourceRef || '', 120),
      clean(raw.createdAt || now, 40)
    );
    inserted += Number(res?.changes || 0);
  }
  return inserted;
}

export function revokeNotificationsBySource(DB, sourceRef) {
  const ref = clean(sourceRef, 120);
  if (!DB?.sql || !ref) return 0;
  const res = DB.sql.prepare("UPDATE workspace_notifications SET revoked_at=? WHERE source_ref=? AND revoked_at=''")
    .run(new Date().toISOString(), ref);
  return Number(res?.changes || 0);
}

function clientRecipientKeys(c, extraIds = []) {
  const keys = new Set();
  for (const id of [c?.owner, clientOpsOwner(c), ...extraIds]) {
    if (id) keys.add('person:' + id);
  }
  return keys;
}

export function diffWorkspaceStateNotifications(DB, prevState, nextState, account = null) {
  if (!DB?.sql || !prevState || !nextState) return 0;
  const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account, nextState);
  const items = [];
  const prevClients = new Map((prevState.clients || []).map(c => [c.id, c]));
  const nextClients = new Map((nextState.clients || []).map(c => [c.id, c]));
  const prevLogs = new Map((prevState.logs || []).map(l => [l.id, l]));

  // 1. New 问题 logs & unresolved service-summary blockers
  for (const l of (nextState.logs || [])) {
    const prevL = prevLogs.get(l.id);
    const c = nextClients.get(l.client);
    if (!c || c.deletedAt) continue;
    const who = clean(personNameById(nextState, l.person) || actorName || '团队成员', 60);
    if (!prevL && l.category === '问题') {
      const recipients = new Set([...clientRecipientKeys(c), 'company:anomaly']);
      for (const rk of recipients) {
        items.push({
          recipientKey: rk,
          dedupeKey: `log:${l.id}`,
          category: 'client',
          level: 'urgent',
          actorId: l.person || actorPersonId,
          actorName: who,
          clientId: c.id,
          clientName: c.name,
          title: `🚨 客户问题反馈 · ${c.name}`,
          body: `${who} 登记了问题：${clean(l.text || '请尽快跟进处理', 200)}`,
          targetType: 'client_timeline',
          targetId: c.id,
        });
      }
    } else if (l.kind === 'service-summary' && !l.resolved && (!prevL || prevL.text !== l.text) && clean(l.text, 200)) {
      const recipients = new Set([...clientRecipientKeys(c), 'company:anomaly']);
      for (const rk of recipients) {
        items.push({
          recipientKey: rk,
          dedupeKey: `blocker:${l.id}:${clean(l.text, 40)}`,
          category: 'client',
          level: 'warn',
          actorId: l.person || actorPersonId,
          actorName: who,
          clientId: c.id,
          clientName: c.name,
          title: `⚠️ 客户本月卡点更新 · ${c.name}`,
          body: `${who} 更新卡点：${clean(l.text, 200)}`,
          targetType: 'client_timeline',
          targetId: c.id,
        });
      }
    }
  }

  // 2. Client assignment & churn/pause transitions
  for (const c of (nextState.clients || [])) {
    if (c.deletedAt) continue;
    const prevC = prevClients.get(c.id);
    if (c.owner && (!prevC || prevC.owner !== c.owner)) {
      items.push({
        recipientKey: 'person:' + c.owner,
        dedupeKey: `assign_sales:${c.id}:${c.owner}`,
        category: 'client',
        level: 'info',
        actorId: actorPersonId,
        actorName,
        clientId: c.id,
        clientName: c.name,
        title: `📌 客户指派（销售）· ${c.name}`,
        body: `阶段：${c.stage || '初步接触'}，请及时跟进。`,
        targetType: 'client_overview',
        targetId: c.id,
      });
    }
    const nextOps = clientOpsOwner(c);
    const prevOps = clientOpsOwner(prevC);
    if (nextOps && (!prevC || prevOps !== nextOps)) {
      items.push({
        recipientKey: 'person:' + nextOps,
        dedupeKey: `assign_ops:${c.id}:${nextOps}`,
        category: 'client',
        level: 'info',
        actorId: actorPersonId,
        actorName,
        clientId: c.id,
        clientName: c.name,
        title: `📌 新接手运营客户 · ${c.name}`,
        body: `阶段：${c.stage || '已成交'}，请核对排期与交付目标。`,
        targetType: 'client_overview',
        targetId: c.id,
      });
    }
    if (prevC && prevC.stage !== c.stage && (c.stage === '已停投' || c.stage === '暂不合作')) {
      const recipients = new Set([...clientRecipientKeys(c), 'company:anomaly']);
      for (const rk of recipients) {
        items.push({
          recipientKey: rk,
          dedupeKey: `churn:${c.id}:${c.stage}:${shanghaiDate()}`,
          category: 'client',
          level: 'urgent',
          actorId: actorPersonId,
          actorName,
          clientId: c.id,
          clientName: c.name,
          title: `🛑 客户变为「${c.stage}」· ${c.name}`,
          body: clean(c.stopReason || c.salesLossReason || '请核查停投/未合作原因与后续回访', 200),
          targetType: 'client_overview',
          targetId: c.id,
        });
      }
    }
  }

  // 3. Period renewal marked 不续费
  const prevPeriods = prevState.periods || {};
  for (const [key, p] of Object.entries(nextState.periods || {})) {
    const prevP = prevPeriods[key];
    if (p?.renewal === '不续费' && prevP?.renewal !== '不续费') {
      const [cid, ym] = key.split(':');
      const c = nextClients.get(cid);
      if (!c || c.deletedAt) continue;
      const recipients = new Set([...clientRecipientKeys(c), 'company:anomaly']);
      for (const rk of recipients) {
        items.push({
          recipientKey: rk,
          dedupeKey: `norenew:${cid}:${ym}`,
          category: 'client',
          level: 'urgent',
          actorId: actorPersonId,
          actorName,
          clientId: c.id,
          clientName: c.name,
          title: `🛑 客户标记「不续费」· ${c.name}`,
          body: `${ym} 周期已标记不续费，请确认停服与交接情况。`,
          targetType: 'client_overview',
          targetId: c.id,
        });
      }
    }
  }

  // 4. Batches scheduled / rescheduled / filmed
  const prevBatches = new Map((prevState.batches || []).map(b => [b.id, b]));
  for (const b of (nextState.batches || [])) {
    if (b.deletedAt || !b.date) continue;
    const prevB = prevBatches.get(b.id);
    const c = nextClients.get(b.client);
    const cname = c?.name || b.name || '外拍项目';
    if (b.status === '已拍摄' && prevB?.status !== '已拍摄') {
      for (const rk of clientRecipientKeys(c)) {
        items.push({
          recipientKey: rk,
          dedupeKey: `filmed:${b.id}`,
          category: 'client',
          level: 'ok',
          actorId: actorPersonId,
          actorName,
          clientId: c?.id || '',
          clientName: cname,
          title: `🎬 拍摄已完成 · ${cname}`,
          body: `${b.date} ${b.slot || ''} 已标记为「已拍摄」，可衔接后续剪辑交付。`,
          targetType: 'calendar',
          targetId: b.id,
        });
      }
    } else if (!prevB || prevB.date !== b.date || prevB.slot !== b.slot) {
      for (const rk of clientRecipientKeys(c, b.shootOwner ? [b.shootOwner] : [])) {
        items.push({
          recipientKey: rk,
          dedupeKey: `batch:${b.id}:${b.date}:${b.slot || ''}`,
          category: 'client',
          level: 'info',
          actorId: actorPersonId,
          actorName,
          clientId: c?.id || '',
          clientName: cname,
          title: `📅 拍摄排期${prevB ? '变更' : '新增'} · ${cname}`,
          body: `时间：${b.date} ${b.slot || '时段待定'}`,
          targetType: 'calendar',
          targetId: b.id,
        });
      }
    }
  }

  // 5. Announcements & Feedback replies
  const prevAnns = new Set((prevState.announcements || []).map(a => a.id));
  const allMembers = resolveAllMemberRecipientKeys(DB.sql, nextState);
  for (const a of (nextState.announcements || [])) {
    if (!a.deletedAt && !prevAnns.has(a.id)) {
      for (const rk of allMembers) {
        items.push({
          recipientKey: rk,
          dedupeKey: `announce:${a.id}`,
          category: 'announce',
          level: 'info',
          actorId: actorPersonId,
          actorName,
          title: `📢 新公告 · ${clean(a.title || '团队通知', 100)}`,
          body: clean(a.content || '', 160),
          targetType: 'announcement',
          targetId: a.id,
        });
      }
    }
  }

  const prevFeedback = new Map((prevState.feedback || []).map(f => [f.id, f]));
  for (const fb of (nextState.feedback || [])) {
    if (fb.deletedAt) continue;
    const prevFb = prevFeedback.get(fb.id);
    if (!prevFb) continue;
    const prevReplies = Array.isArray(prevFb.replies) ? prevFb.replies.length : 0;
    const nextReplies = Array.isArray(fb.replies) ? fb.replies.length : 0;
    if (nextReplies > prevReplies || fb.status !== prevFb.status) {
      const authorId = fb.authorId || matchPersonIdByName(nextState, fb.author || fb.name);
      if (authorId) {
        items.push({
          recipientKey: 'person:' + authorId,
          dedupeKey: `fb:${fb.id}:${nextReplies}:${fb.status || ''}`,
          category: 'announce',
          level: 'ok',
          actorId: actorPersonId,
          actorName,
          title: `💬 你的反馈有新进展 · ${clean(fb.title || '反馈箱', 80)}`,
          body: nextReplies > prevReplies
            ? clean(fb.replies[nextReplies - 1]?.text || '收到新回复', 180)
            : `状态更新为：${fb.status}`,
          targetType: 'feedback',
          targetId: fb.id,
        });
      }
    }
  }

  return emitNotifications(DB, items, {
    excludePersonId: actorPersonId,
    excludeUsername: actorUsername,
  });
}

export function syncPeriodicNotifications(DB, state = null, {force = false} = {}) {
  if (!DB?.sql) return 0;
  const nowMs = Date.now();
  const last = periodicSyncMap.get(DB) || 0;
  if (!force && nowMs - last < PERIODIC_SYNC_MS) return 0;
  periodicSyncMap.set(DB, nowMs);

  const st = state || readStateSafe(DB);
  if (!st || !Array.isArray(st.clients)) return 0;

  const today = shanghaiDate();
  const currentMonth = today.slice(0, 7);
  const billingByMonth = new Map();
  const getBillingMonthMap = m => {
    if (!billingByMonth.has(m)) {
      billingByMonth.set(
        m,
        new Map(queryClientBillingMonth(DB, {month: m, asOf: today, state: st}).items.map(it => [it.clientId, it])),
      );
    }
    return billingByMonth.get(m);
  };
  const items = [];

  for (const c of st.clients) {
    if (c.deletedAt) continue;
    // 1. Presales follow-up overdue
    if (!isArchiveStage(c.stage) && c.stage !== '暂不合作' && c.owner) {
      const followDate = c.followUp?.date || '';
      if (followDate && followDate < today) {
        items.push({
          recipientKey: 'person:' + c.owner,
          dedupeKey: `sales_overdue:${c.id}:${followDate}`,
          category: 'due',
          level: 'warn',
          clientId: c.id,
          clientName: c.name,
          title: `⏰ 售前跟进已逾期 · ${c.name}`,
          body: `原定跟进日 ${followDate}，请及时更新沟通进展。`,
          targetType: 'client_timeline',
          targetId: c.id,
        });
      }
    }

    // 2. Active service renewal due <= 3 days or overdue
    if (isManagedServiceClient(c)) {
      const dueWindows = collectClientRenewalDueMonths(c, {
        asOf: today,
        leadDays: 3,
      });
      const firstRenMonth = firstRenewalMonth(c);
      for (const win of dueWindows) {
        const {month: m, due, overdue} = win;
        if (!firstRenMonth || m < firstRenMonth) continue;
        const proj = getBillingMonthMap(m)?.get(c.id);
        const unpaid = proj
          ? (proj.expectedCents > proj.receivedCents && proj.renewalStatus !== '已续费' && proj.renewalStatus !== '不续费')
          : false;
        if (unpaid) {
          const fee = proj ? Math.round(proj.expectedCents / 100) : Math.round(win.expectedFeeCents / 100);
          const recipients = new Set([...clientRecipientKeys(c), ...(overdue ? ['company:anomaly'] : [])]);
          for (const rk of recipients) {
            items.push({
              recipientKey: rk,
              dedupeKey: `renewal:${c.id}:${m}:${overdue ? 'overdue' : 'soon'}`,
              category: 'due',
              level: overdue ? 'urgent' : 'warn',
              clientId: c.id,
              clientName: c.name,
              title: overdue ? `⏰ 续费已逾期 · ${c.name}` : `⏰ 续费即将到期 · ${c.name}`,
              body: `到期日 ${due}，应收服务费 ¥${fee.toLocaleString('zh-CN')}`,
              targetType: 'reminders',
              targetId: c.id,
            });
          }
        } else if (!unpaid) {
          try {
            DB.sql.prepare("UPDATE workspace_notifications SET revoked_at=? WHERE dedupe_key LIKE ? AND revoked_at=''")
              .run(new Date().toISOString(), `renewal:${c.id}:${m}:%`);
          } catch {}
        }
      }
    }

    // 3. Monthly delivery behind (target > done and task deadline overdue)
    if (isManagedServiceClient(c) && overlapsServiceMonth(c, currentMonth, today)) {
      const p = st.periods?.[`${c.id}:${currentMonth}`] || {};
      const target = Number(p.deliveryTarget ?? c.deliveryTarget ?? 0);
      const done = Number(p.deliveredCount || 0);
      const tasks = Array.isArray(p.tasks) ? p.tasks : [];
      const hasOverdueTask = tasks.some(t => t && t.status !== '已完成' && t.deadline && t.deadline < today);
      if (target > done && hasOverdueTask) {
        const recipients = new Set([...clientRecipientKeys(c), 'company:anomaly']);
        for (const rk of recipients) {
          items.push({
            recipientKey: rk,
            dedupeKey: `behind:${c.id}:${currentMonth}`,
            category: 'client',
            level: 'warn',
            clientId: c.id,
            clientName: c.name,
            title: `📉 本月交付进度落后 · ${c.name}`,
            body: `当前已交付 ${done}/${target} 条，且存在逾期未完成环节。`,
            targetType: 'client_service',
            targetId: c.id,
          });
        }
      }
    }
  }

  try {
    const activeFin = DB.sql.prepare("SELECT id, dedupe_key FROM workspace_notifications WHERE dedupe_key LIKE 'fin_settle:%' AND revoked_at=''").all();
    if (activeFin.length) {
      const nowIso = new Date().toISOString();
      const getEntry = DB.sql.prepare('SELECT payload FROM finance_entries WHERE id=?');
      const revokeById = DB.sql.prepare("UPDATE workspace_notifications SET revoked_at=? WHERE id=? AND revoked_at=''");
      for (const n of activeFin) {
        const parts = n.dedupe_key.split(':');
        const anomStatus = parts.pop();
        const entryId = parts.slice(1).join(':');
        const row = entryId ? getEntry.get(entryId) : null;
        let resolved = !row;
        if (row) {
          try {
            const p = JSON.parse(row.payload);
            if (p.deletedAt || p.settlementStatus !== anomStatus) resolved = true;
          } catch { resolved = true; }
        }
        if (resolved) revokeById.run(nowIso, n.id);
      }
    }
  } catch {}

  return emitNotifications(DB, items);
}

function buildRenewalSummary(state, DB = null) {
  const st = state;
  if (!st || !Array.isArray(st.clients)) return {total: 0, overdue: 0, dueToday: 0};
  const today = shanghaiDate();
  const currentMonth = today.slice(0, 7);
  const billingByMonth = new Map();
  const getBillingMonthMap = m => {
    if (!DB?.sql) return null;
    if (!billingByMonth.has(m)) {
      billingByMonth.set(
        m,
        new Map(queryClientBillingMonth(DB, {month: m, asOf: today, state: st}).items.map(it => [it.clientId, it])),
      );
    }
    return billingByMonth.get(m);
  };
  let total = 0;
  let overdue = 0;
  let dueToday = 0;
  for (const c of st.clients) {
    const dueWindows = collectClientRenewalDueMonths(c, {
      asOf: today,
      leadDays: 5,
    });
    for (const win of dueWindows) {
      const {month: m, billingStart, expectedFeeCents, overdue: isOverdue, dueToday: isDueToday} = win;
      const proj = getBillingMonthMap(m)?.get(c.id);
      let unpaid = false;
      if (proj) {
        unpaid = proj.expectedCents > proj.receivedCents && proj.renewalStatus !== '已续费' && proj.renewalStatus !== '不续费';
      } else {
        const p = st.periods?.[`${c.id}:${m}`] || {};
        const renewal = billingStart !== c.start ? p.serviceRenewals?.[billingStart]?.renewal : p.renewal;
        const fee = p.fee !== undefined ? Number(p.fee) : Math.round(expectedFeeCents / 100);
        const received = Number(p.received || 0);
        unpaid = fee > received && renewal !== '已续费' && renewal !== '不续费';
      }
      if (unpaid) {
        total += 1;
        if (isOverdue) overdue += 1;
        else if (isDueToday) dueToday += 1;
      }
    }
  }
  return {total, overdue, dueToday};
}

function personalRecipientKeys(DB, account, url) {
  const keys = new Set();
  if (account?.personId) keys.add('person:' + account.personId);
  if (account?.username) keys.add('user:' + account.username);
  if (!keys.size) {
    const fallbackPerson = clean(url.searchParams.get('personId') || '', 80);
    if (fallbackPerson) keys.add('person:' + fallbackPerson);
  }
  return [...keys];
}

function queryNotifications(DB, account, url) {
  const state = readStateSafe(DB);
  syncPeriodicNotifications(DB, state);
  const tab = clean(url.searchParams.get('tab') || 'all', 20);
  if (!VALID_TABS.has(tab)) fail('无效的消息筛选页签');
  const isEditor = !account || account.role === 'editor';
  if (tab === 'company' && !isEditor) fail('仅管理员可查看全司异常动态', 403);

  const keys = personalRecipientKeys(DB, account, url);
  const since = clean(url.searchParams.get('since') || '', 40);
  const sql = DB.sql;

  let unreadCount = 0;
  const countsByCategory = {praise: 0, client: 0, review: 0, due: 0, announce: 0};
  let recentToastItems = [];
  let items = [];

  if (keys.length) {
    const ph = keys.map(() => '?').join(',');
    const unreadRows = sql.prepare(
      `SELECT category, COUNT(*) AS cnt FROM workspace_notifications
       WHERE recipient_key IN (${ph}) AND revoked_at='' AND read_at=''
       GROUP BY category`
    ).all(...keys);
    for (const r of unreadRows) {
      countsByCategory[r.category] = Number(r.cnt || 0);
      unreadCount += Number(r.cnt || 0);
    }

    if (since) {
      recentToastItems = sql.prepare(
        `SELECT id, category, level, actor_id AS actorId, actor_name AS actorName, client_id AS clientId, client_name AS clientName,
                title, body, target_type AS targetType, target_id AS targetId, read_at AS readAt, created_at AS createdAt
         FROM workspace_notifications
         WHERE recipient_key IN (${ph}) AND revoked_at='' AND read_at='' AND created_at > ?
         ORDER BY created_at DESC LIMIT 5`
      ).all(...keys, since);
    }

    if (tab !== 'company') {
      let extraSql = '';
      const params = [...keys];
      if (tab === 'unread') extraSql = " AND read_at=''";
      else if (tab === 'client') extraSql = " AND category='client'";
      else if (tab === 'review') extraSql = " AND category IN ('review', 'due')";
      else if (tab === 'praise') extraSql = " AND category IN ('praise', 'announce')";

      items = sql.prepare(
        `SELECT id, category, level, actor_id AS actorId, actor_name AS actorName, client_id AS clientId, client_name AS clientName,
                title, body, target_type AS targetType, target_id AS targetId, read_at AS readAt, created_at AS createdAt
         FROM workspace_notifications
         WHERE recipient_key IN (${ph}) AND revoked_at=''${extraSql}
         ORDER BY (read_at = '') DESC, created_at DESC LIMIT 80`
      ).all(...params);
    }
  }

  let companyAnomalyCount = 0;
  if (isEditor) {
    const cRow = sql.prepare(
      "SELECT COUNT(*) AS cnt FROM workspace_notifications WHERE recipient_key='company:anomaly' AND revoked_at=''"
    ).get();
    companyAnomalyCount = Number(cRow?.cnt || 0);
    if (tab === 'company') {
      items = sql.prepare(
        `SELECT id, category, level, actor_id AS actorId, actor_name AS actorName, client_id AS clientId, client_name AS clientName,
                title, body, target_type AS targetType, target_id AS targetId, read_at AS readAt, created_at AS createdAt
         FROM workspace_notifications
         WHERE recipient_key='company:anomaly' AND revoked_at=''
         ORDER BY created_at DESC LIMIT 80`
      ).all();
    }
  }

  return {
    unreadCount,
    countsByCategory,
    companyAnomalyCount,
    isEditor,
    renewalSummary: buildRenewalSummary(state, DB),
    items,
    recentToastItems,
    serverTime: new Date().toISOString(),
  };
}

async function readJsonBody(req, url) {
  if (req.headers.origin !== url.origin ||
      req.headers['x-yhwork-notify'] !== '1' ||
      req.headers['content-type']?.split(';')[0] !== 'application/json') {
    fail('请从工作台页面提交', 403);
  }
  if (Number(req.headers['content-length']) > MAX_JSON_BODY) fail('请求体过大', 413);
  const chunks = [];
  let len = 0;
  for await (const chunk of req) {
    len += chunk.length;
    if (len <= MAX_JSON_BODY) chunks.push(chunk);
  }
  if (len > MAX_JSON_BODY) fail('请求体过大', 413);
  try {
    return JSON.parse(Buffer.concat(chunks));
  } catch {
    fail('请求格式无效');
  }
}

export async function serveNotifications(req, url, DB, account = null) {
  if (!DB?.sql) return json({error: '数据库尚未连接'}, 503);
  if (req.method === 'GET') {
    return json(queryNotifications(DB, account, url));
  }
  if (req.method === 'POST') {
    const body = await readJsonBody(req, url);
    const action = clean(body.action || '', 40);
    const keys = personalRecipientKeys(DB, account, url);
    if (!keys.length) fail('未识别当前接收账号', 400);
    const ph = keys.map(() => '?').join(',');
    const now = new Date().toISOString();

    if (action === 'mark_read') {
      const id = clean(body.id || '', 80);
      if (!id) fail('缺少消息ID');
      DB.sql.prepare(
        `UPDATE workspace_notifications SET read_at=? WHERE id=? AND recipient_key IN (${ph}) AND read_at=''`
      ).run(now, id, ...keys);
      return json({ok: true});
    }

    if (action === 'mark_all_read') {
      const cat = clean(body.category || '', 20);
      let extra = '';
      if (cat === 'client') extra = " AND category='client'";
      else if (cat === 'review') extra = " AND category IN ('review', 'due')";
      else if (cat === 'praise') extra = " AND category IN ('praise', 'announce')";
      DB.sql.prepare(
        `UPDATE workspace_notifications SET read_at=? WHERE recipient_key IN (${ph}) AND revoked_at='' AND read_at=''${extra}`
      ).run(now, ...keys);
      return json({ok: true});
    }

    fail('不支持的通知操作');
  }
  return json({error: '不支持此请求方法'}, 405);
}
