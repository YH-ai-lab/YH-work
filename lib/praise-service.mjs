import {randomUUID} from 'node:crypto';
import {snapshot} from '../database.mjs';
import {emitNotifications, resolveAllMemberRecipientKeys, revokeNotificationsBySource} from './notification-service.mjs';

export const PRAISE_TAGS = [
  '🔥 救火大师',
  '🎯 交付稳',
  '🤝 神助攻',
  '💡 好创意',
  '⚡ 响应快',
  '❤️ 超耐心',
];

export const CELEBRATION_TYPES = ['won', 'receipt', 'delivery', 'blocker'];
export const RETRACT_WINDOW_MS = 5 * 60 * 1000;
export const COMMENT_IMAGE_LIMIT = 3;

const MAX_JSON_BODY = 32 * 1024;
const VALID_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const VALID_IMAGE_ID = /^[A-Za-z0-9_-]{8,80}$/;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'},
});

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), {status});
};

const clean = (value, limit) => typeof value === 'string' ? value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim().slice(0, limit) : '';

export function shanghaiDate(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function previousMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

async function readJsonBody(req, url) {
  if (req.headers.origin !== url.origin ||
      req.headers['x-yhwork-edit'] !== 'public-workspace' ||
      req.headers['content-type']?.split(';')[0] !== 'application/json') {
    fail('请从工作台页面提交', 403);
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

function parseImageIds(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.filter(id => typeof id === 'string' && VALID_IMAGE_ID.test(id)) : [];
  } catch {
    return [];
  }
}

function loadCommentsByFlowerIds(sql, flowerIds) {
  const map = new Map();
  if (!flowerIds.length) return map;
  const placeholders = flowerIds.map(() => '?').join(',');
  const rows = sql.prepare(
    `SELECT id, flower_id, author_id, content, image_ids, created_at
     FROM workspace_flower_comments
     WHERE deleted_at='' AND flower_id IN (${placeholders})
     ORDER BY created_at ASC`
  ).all(...flowerIds);
  for (const r of rows) {
    const item = {
      id: r.id,
      flowerId: r.flower_id,
      authorId: r.author_id,
      content: r.content,
      imageIds: parseImageIds(r.image_ids),
      createdAt: r.created_at,
    };
    const list = map.get(r.flower_id) || [];
    list.push(item);
    map.set(r.flower_id, list);
  }
  return map;
}

export function computeMonthlyAwards(sql, month, currentMonth = shanghaiDate().slice(0, 7)) {
  const rows = sql.prepare(
    `SELECT to_id AS personId, COUNT(*) AS count, MAX(created_at) AS latestAt
     FROM workspace_flowers
     WHERE month=? AND retracted_at=''
     GROUP BY to_id
     HAVING count > 0`
  ).all(month);

  rows.sort((a, b) => (b.count - a.count) || String(b.latestAt || '').localeCompare(String(a.latestAt || '')));

  const rewardRows = sql.prepare(
    'SELECT person_id, redeemed_meals, updated_at, updated_by FROM workspace_praise_rewards WHERE month=?'
  ).all(month);
  const rewardMap = new Map(rewardRows.map(r => [r.person_id, r]));

  const settled = month < currentMonth;
  const ranked = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const prev = ranked[i - 1];
    const rank = prev && prev.count === r.count ? prev.rank : (i + 1);
    const rewardMeals = rank === 1 ? 2 : rank === 2 ? 1 : 0;
    const saved = rewardMap.get(r.personId);
    const redeemedMeals = Math.max(0, Math.min(rewardMeals, Number(saved?.redeemed_meals || 0)));
    ranked.push({
      personId: r.personId,
      count: r.count,
      rank,
      rewardMeals,
      entitledMeals: rewardMeals,
      redeemedMeals,
      settled,
      updatedAt: saved?.updated_at || '',
      updatedBy: saved?.updated_by || '',
    });
  }

  const podium = ranked.filter((item, index) => index < 3 || item.rank <= 2);
  const top3 = ranked.slice(0, 3);
  const winners = ranked.filter(item => item.rewardMeals > 0);
  return {month, settled, top3, podium, winners};
}

export function buildPraiseSummary(DB, targetMonth = '') {
  const sql = DB.sql;
  const today = shanghaiDate();
  const currentMonth = today.slice(0, 7);
  const month = VALID_MONTH.test(targetMonth) ? targetMonth : currentMonth;
  const prevMonth = previousMonth(month);

  const monthRows = sql.prepare(
    "SELECT id, day, month, from_id, to_id, tag, note, created_at FROM workspace_flowers WHERE month=? AND retracted_at='' ORDER BY created_at DESC"
  ).all(month);

  const commentsByFlower = loadCommentsByFlowerIds(sql, monthRows.map(r => r.id));

  const flowers = monthRows.map(r => {
    const comments = commentsByFlower.get(r.id) || [];
    return {
      id: r.id,
      day: r.day,
      month: r.month,
      fromId: r.from_id,
      toId: r.to_id,
      tag: r.tag,
      note: r.note,
      createdAt: r.created_at,
      comments,
      commentCount: comments.length,
    };
  });

  const monthCounts = {};
  const sentDaysSetByPerson = {};

  for (const f of flowers) {
    monthCounts[f.toId] = (monthCounts[f.toId] || 0) + 1;
    if (!sentDaysSetByPerson[f.fromId]) sentDaysSetByPerson[f.fromId] = new Set();
    sentDaysSetByPerson[f.fromId].add(f.day);
  }

  const sentDaysByPerson = {};
  for (const [id, set] of Object.entries(sentDaysSetByPerson)) {
    sentDaysByPerson[id] = set.size;
  }

  const monthAwards = computeMonthlyAwards(sql, month, currentMonth);
  const prevMonthAwards = computeMonthlyAwards(sql, prevMonth, currentMonth);
  const prevChampions = prevMonthAwards.winners.filter(w => w.rank === 1).map(w => w.personId);

  const todayRows = sql.prepare(
    "SELECT id, to_id, from_id, tag, note, created_at FROM workspace_flowers WHERE day=? AND retracted_at=''"
  ).all(today);
  const todaySentByPerson = {};
  for (const r of todayRows) {
    todaySentByPerson[r.from_id] = {
      id: r.id,
      toId: r.to_id,
      tag: r.tag,
      note: r.note,
      createdAt: r.created_at,
    };
  }

  const celRows = sql.prepare(
    'SELECT id, event_key, type, month, client_id, client_name, actor_id, actor_name, title, message, created_at FROM workspace_celebrations ORDER BY created_at DESC LIMIT 20'
  ).all();
  const clapStmt = sql.prepare('SELECT actor_id FROM workspace_claps WHERE celebration_id=? ORDER BY created_at ASC');
  const celebrations = celRows.map(c => ({
    id: c.id,
    eventKey: c.event_key,
    type: c.type,
    month: c.month,
    clientId: c.client_id,
    clientName: c.client_name,
    actorId: c.actor_id,
    actorName: c.actor_name,
    title: c.title,
    message: c.message,
    createdAt: c.created_at,
    claps: clapStmt.all(c.id).map(r => r.actor_id),
  }));

  const totalRows = sql.prepare(
    "SELECT to_id, COUNT(*) AS count FROM workspace_flowers WHERE retracted_at='' GROUP BY to_id"
  ).all();
  const totalCounts = {};
  for (const r of totalRows) totalCounts[r.to_id] = r.count;

  const availableMonths = [...new Set([
    currentMonth,
    ...sql.prepare("SELECT DISTINCT month FROM workspace_flowers WHERE retracted_at='' ORDER BY month DESC").all().map(r => r.month),
  ])].sort((a, b) => b.localeCompare(a));

  return {
    today,
    month,
    prevMonth,
    tags: PRAISE_TAGS,
    retractWindowSeconds: Math.round(RETRACT_WINDOW_MS / 1000),
    flowers,
    top3: monthAwards.top3,
    podium: monthAwards.podium,
    monthAwards: {month: monthAwards.month, settled: monthAwards.settled, winners: monthAwards.winners},
    prevMonthAwards: {month: prevMonthAwards.month, settled: prevMonthAwards.settled, winners: prevMonthAwards.winners},
    prevChampions,
    monthCounts,
    totalCounts,
    availableMonths,
    sentDaysByPerson,
    todaySentByPerson,
    celebrations,
  };
}

export function buildPersonFlowerHistory(DB, personId, targetMonth = '') {
  const cleanId = clean(personId, 80);
  const {state} = snapshot(DB);
  if (!cleanId || !(state.people || []).some(p => p.id === cleanId)) {
    fail('找不到该团队成员', 404);
  }
  const sql = DB.sql;
  const today = shanghaiDate();
  const currentMonth = today.slice(0, 7);
  const rows = sql.prepare(
    "SELECT id, day, month, from_id, to_id, tag, note, created_at FROM workspace_flowers WHERE to_id=? AND retracted_at='' ORDER BY created_at DESC"
  ).all(cleanId);
  const commentsByFlower = loadCommentsByFlowerIds(sql, rows.map(r => r.id));

  const allFlowers = rows.map(r => {
    const comments = commentsByFlower.get(r.id) || [];
    return {
      id: r.id,
      day: r.day,
      month: r.month,
      fromId: r.from_id,
      toId: r.to_id,
      tag: r.tag,
      note: r.note,
      createdAt: r.created_at,
      comments,
      commentCount: comments.length,
    };
  });
  const monthlyMap = new Map();
  let thisMonthCount = 0;
  for (const f of allFlowers) {
    if (f.month === currentMonth) thisMonthCount += 1;
    monthlyMap.set(f.month, (monthlyMap.get(f.month) || 0) + 1);
  }
  const monthlyStats = [...monthlyMap.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([m, count]) => ({month: m, count}));
  const selectedMonth = VALID_MONTH.test(targetMonth) ? targetMonth : 'all';
  const flowers = selectedMonth === 'all' ? allFlowers : allFlowers.filter(f => f.month === selectedMonth);
  const tagMap = new Map();
  for (const f of flowers) tagMap.set(f.tag, (tagMap.get(f.tag) || 0) + 1);
  const tagStats = [...tagMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([tag, count]) => ({tag, count}));

  return {
    personId: cleanId,
    today,
    currentMonth,
    selectedMonth,
    totalCount: allFlowers.length,
    thisMonthCount,
    monthlyStats,
    tagStats,
    flowers,
  };
}

function sendFlower(DB, input, account) {
  const rawFromId = clean(input.fromId, 80);
  const fromId = (account?.role === 'staff' && account.personId) ? account.personId : rawFromId;
  const toId = clean(input.toId, 80);
  const tag = clean(input.tag, 40);
  const note = clean(input.note ?? '', 60);
  const {state} = snapshot(DB);
  const peopleIds = new Set((state.people || []).map(p => p.id));

  if (!peopleIds.has(fromId) || !peopleIds.has(toId)) fail('请选择有效的团队成员');
  if (fromId === toId) fail('不能给自己送小红花');
  if (!PRAISE_TAGS.includes(tag)) fail('请选择一个夸夸标签');

  const day = shanghaiDate();
  const month = day.slice(0, 7);
  const nowIso = new Date().toISOString();
  const id = randomUUID();
  const sql = DB.sql;

  sql.exec('BEGIN IMMEDIATE');
  try {
    const existing = sql.prepare("SELECT id FROM workspace_flowers WHERE from_id=? AND day=? AND retracted_at=''").get(fromId, day);
    if (existing) fail('今天已经送出小红花啦，明天再来夸夸同事吧', 409);
    sql.prepare(
      "INSERT INTO workspace_flowers(id,day,month,from_id,to_id,tag,note,created_at,retracted_at) VALUES(?,?,?,?,?,?,?,?,'')"
    ).run(id, day, month, fromId, toId, tag, note, nowIso);
    sql.exec('COMMIT');
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }

  const fromName = (state.people || []).find(p => p.id === fromId)?.name || '同事';
  try {
    emitNotifications(DB, [{
      recipientKey: 'person:' + toId,
      dedupeKey: 'flower:' + id,
      category: 'praise',
      level: 'ok',
      actorId: fromId,
      actorName: fromName,
      title: `🌸 ${fromName} 送了你一朵小红花 · ${tag}`,
      body: note || '去团队小红花墙看看吧',
      targetType: 'flower',
      targetId: id,
      sourceRef: 'flower:' + id,
    }], {excludePersonId: fromId});
  } catch {}

  return {
    flower: {id, day, month, fromId, toId, tag, note, createdAt: nowIso, comments: [], commentCount: 0},
    summary: buildPraiseSummary(DB, month),
  };
}

function retractFlower(DB, input, account) {
  const id = clean(input.id, 80);
  const rawActorId = clean(input.actorId, 80);
  const actorId = (account?.role === 'staff' && account.personId) ? account.personId : rawActorId;
  if (!id || !actorId) fail('缺少小红花记录参数');
  const sql = DB.sql;

  sql.exec('BEGIN IMMEDIATE');
  try {
    const row = sql.prepare("SELECT id, from_id, month, created_at, retracted_at FROM workspace_flowers WHERE id=?").get(id);
    if (!row || row.retracted_at) fail('找不到这朵小红花记录，或已被撤回', 404);
    if (row.from_id !== actorId) fail('只能撤回自己送出的小红花', 403);
    if (Date.now() - Date.parse(row.created_at) > RETRACT_WINDOW_MS) {
      fail('已超过 5 分钟撤回时间，这朵小红花已锁定', 409);
    }
    sql.prepare('UPDATE workspace_flowers SET retracted_at=? WHERE id=?').run(new Date().toISOString(), id);
    try { revokeNotificationsBySource(DB, 'flower:' + id); } catch {}
    sql.exec('COMMIT');
    return {retracted: true, summary: buildPraiseSummary(DB, row.month)};
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }
}

function redeemReward(DB, input, account) {
  if (account && account.role !== 'editor') fail('仅管理员可核销红花奖励', 403);
  const month = clean(input.month, 7);
  const personId = clean(input.personId, 80);
  const viewMonth = clean(input.viewMonth ?? '', 7);
  const redeemedMeals = Number(input.redeemedMeals);
  if (!VALID_MONTH.test(month) || !personId) fail('缺少奖励月份或成员参数');
  const currentMonth = shanghaiDate().slice(0, 7);
  if (month >= currentMonth) fail('该月份尚未结束，次月 1 日后可核销');

  const sql = DB.sql;
  const awards = computeMonthlyAwards(sql, month, currentMonth);
  const winner = awards.winners.find(w => w.personId === personId);
  if (!winner) fail('该成员该月暂无待兑现奖励', 404);
  if (!Number.isSafeInteger(redeemedMeals) || redeemedMeals < 0 || redeemedMeals > winner.entitledMeals) {
    fail(`核销顿数须在 0 到 ${winner.entitledMeals} 之间`);
  }

  const nowIso = new Date().toISOString();
  const actorName = clean(account?.name || input.actorName || '管理员', 40);
  sql.prepare(
    `INSERT INTO workspace_praise_rewards(month, person_id, redeemed_meals, updated_at, updated_by)
     VALUES(?,?,?,?,?)
     ON CONFLICT(month, person_id) DO UPDATE SET
       redeemed_meals=excluded.redeemed_meals,
       updated_at=excluded.updated_at,
       updated_by=excluded.updated_by`
  ).run(month, personId, redeemedMeals, nowIso, actorName);

  return {
    month,
    personId,
    entitledMeals: winner.entitledMeals,
    redeemedMeals,
    summary: buildPraiseSummary(DB, VALID_MONTH.test(viewMonth) ? viewMonth : month),
  };
}

function addFlowerComment(DB, input, account) {
  const flowerId = clean(input.flowerId, 80);
  const rawAuthorId = clean(input.authorId, 80);
  const authorId = (account?.role === 'staff' && account.personId) ? account.personId : rawAuthorId;
  const content = clean(input.content ?? '', 300);
  const viewMonth = clean(input.viewMonth ?? '', 7);

  const rawImages = Array.isArray(input.imageIds) ? input.imageIds : [];
  if (rawImages.length > COMMENT_IMAGE_LIMIT) fail(`每条评论最多上传 ${COMMENT_IMAGE_LIMIT} 张图片`);
  const imageIds = [];
  for (const img of rawImages) {
    if (typeof img !== 'string' || !VALID_IMAGE_ID.test(img)) fail('评论图片标识无效');
    imageIds.push(img);
  }

  const {state} = snapshot(DB);
  if (!authorId || !(state.people || []).some(p => p.id === authorId)) fail('请先选择有效操作人');
  if (!content && !imageIds.length) fail('请填写评论内容或上传至少 1 张图片');

  const sql = DB.sql;
  const flower = sql.prepare("SELECT id, month, from_id, to_id, retracted_at FROM workspace_flowers WHERE id=?").get(flowerId);
  if (!flower || flower.retracted_at) fail('找不到这条小红花记录，或已被撤回', 404);

  const id = randomUUID();
  const createdAt = new Date().toISOString();
  sql.prepare(
    `INSERT INTO workspace_flower_comments(id, flower_id, author_id, content, image_ids, created_at, deleted_at)
     VALUES(?,?,?,?,?,?,?)`
  ).run(id, flowerId, authorId, content, JSON.stringify(imageIds), createdAt, '');

  try {
    const authorName = (state.people || []).find(p => p.id === authorId)?.name || '同事';
    const priorAuthors = sql.prepare("SELECT DISTINCT author_id FROM workspace_flower_comments WHERE flower_id=? AND deleted_at=''").all(flowerId).map(r => r.author_id);
    const recipients = new Set([flower.to_id, flower.from_id, ...priorAuthors].filter(Boolean));
    emitNotifications(DB, [...recipients].map(pid => ({
      recipientKey: 'person:' + pid,
      dedupeKey: `flower_comment:${id}:${pid}`,
      category: 'praise',
      level: 'info',
      actorId: authorId,
      actorName: authorName,
      title: `💬 ${authorName} 评论了小红花`,
      body: content || '发送了图片评论',
      targetType: 'flower',
      targetId: flowerId,
      sourceRef: 'flower_comment:' + id,
    })), {excludePersonId: authorId});
  } catch {}

  return {
    comment: {id, flowerId, authorId, content, imageIds, createdAt},
    summary: buildPraiseSummary(DB, VALID_MONTH.test(viewMonth) ? viewMonth : flower.month),
  };
}

function deleteFlowerComment(DB, input, account) {
  const id = clean(input.id, 80);
  const rawActorId = clean(input.actorId, 80);
  const effectiveActor = (account?.role === 'staff' && account.personId) ? account.personId : rawActorId;
  const viewMonth = clean(input.viewMonth ?? '', 7);
  if (!id) fail('缺少评论标识');

  const sql = DB.sql;
  const row = sql.prepare(
    `SELECT c.id, c.author_id, c.deleted_at, f.month AS flower_month
     FROM workspace_flower_comments c
     JOIN workspace_flowers f ON f.id=c.flower_id
     WHERE c.id=?`
  ).get(id);
  if (!row || row.deleted_at) fail('找不到这条评论，或已被删除', 404);

  const allowed = account?.role === 'editor' || (effectiveActor && row.author_id === effectiveActor);
  if (!allowed) fail('只能删除自己发布的评论', 403);

  sql.prepare('UPDATE workspace_flower_comments SET deleted_at=? WHERE id=?').run(new Date().toISOString(), id);
  try { revokeNotificationsBySource(DB, 'flower_comment:' + id); } catch {}
  return {
    deleted: true,
    summary: buildPraiseSummary(DB, VALID_MONTH.test(viewMonth) ? viewMonth : row.flower_month),
  };
}

export function recordCelebration(DB, input, {excludePersonId = '', excludeUsername = ''} = {}) {
  const type = clean(input.type, 20);
  const eventKey = clean(input.eventKey, 160);
  const title = clean(input.title, 80);
  const message = clean(input.message, 240);
  const clientId = clean(input.clientId ?? '', 100);
  const clientName = clean(input.clientName ?? '', 160);
  const actorId = clean(input.actorId ?? '', 80);
  const actorName = clean(input.actorName ?? '', 40);
  const monthInput = clean(input.month ?? '', 7);
  const month = VALID_MONTH.test(monthInput) ? monthInput : shanghaiDate().slice(0, 7);

  if (!CELEBRATION_TYPES.includes(type) || !eventKey || !title || !message) {
    fail('喜报内容无效');
  }

  const id = randomUUID();
  const nowIso = new Date().toISOString();
  const result = DB.sql.prepare(
    `INSERT OR IGNORE INTO workspace_celebrations(id,event_key,type,month,client_id,client_name,actor_id,actor_name,title,message,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, eventKey, type, month, clientId, clientName, actorId, actorName, title, message, nowIso);

  if (result.changes > 0) {
    try {
      const st = snapshot(DB).state;
      const recipients = resolveAllMemberRecipientKeys(DB.sql, st);
      const notifTitle = clientName ? `${title} · ${clientName}` : title;
      emitNotifications(DB, [...recipients].map(rk => ({
        recipientKey: rk,
        dedupeKey: `cel:${eventKey}:${rk}`,
        category: 'praise',
        level: 'ok',
        actorId,
        actorName,
        clientId,
        clientName,
        title: notifTitle,
        body: message,
        targetType: clientId ? 'client_billing' : 'celebration',
        targetId: clientId || id,
        sourceRef: 'cel:' + id,
      })), {excludePersonId, excludeUsername});
    } catch {}
  }

  return {id, created: result.changes > 0};
}

function createCelebration(DB, input) {
  const res = recordCelebration(DB, input, {excludePersonId: clean(input.actorId ?? '', 80)});
  return {created: res.created, summary: buildPraiseSummary(DB)};
}

function toggleClap(DB, input, account) {
  const celebrationId = clean(input.celebrationId, 80);
  const rawActorId = clean(input.actorId, 80);
  const actorId = (account?.role === 'staff' && account.personId) ? account.personId : rawActorId;
  const {state} = snapshot(DB);
  if (!actorId || !(state.people || []).some(p => p.id === actorId)) fail('请先选择有效操作人');
  const sql = DB.sql;

  sql.exec('BEGIN IMMEDIATE');
  try {
    const cel = sql.prepare('SELECT id FROM workspace_celebrations WHERE id=?').get(celebrationId);
    if (!cel) fail('找不到这条喜报', 404);
    const existing = sql.prepare('SELECT actor_id FROM workspace_claps WHERE celebration_id=? AND actor_id=?').get(celebrationId, actorId);
    let clapped = false;
    if (existing) {
      sql.prepare('DELETE FROM workspace_claps WHERE celebration_id=? AND actor_id=?').run(celebrationId, actorId);
    } else {
      sql.prepare('INSERT INTO workspace_claps(celebration_id,actor_id,created_at) VALUES(?,?,?)').run(celebrationId, actorId, new Date().toISOString());
      clapped = true;
    }
    const claps = sql.prepare('SELECT actor_id FROM workspace_claps WHERE celebration_id=? ORDER BY created_at ASC').all(celebrationId).map(r => r.actor_id);
    sql.exec('COMMIT');
    return {celebrationId, clapped, claps, summary: buildPraiseSummary(DB)};
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }
}

export async function servePraise(req, url, DB, account = null) {
  try {
    if (url.pathname === '/api/praise' && req.method === 'GET') {
      return json(buildPraiseSummary(DB, url.searchParams.get('month') || ''));
    }
    if (url.pathname === '/api/praise/history' && req.method === 'GET') {
      return json(buildPersonFlowerHistory(DB, url.searchParams.get('personId') || '', url.searchParams.get('month') || ''));
    }
    if (req.method !== 'POST') return json({error: '此操作不可用'}, 405);
    const input = await readJsonBody(req, url);
    if (url.pathname === '/api/praise/flower') return json(sendFlower(DB, input, account), 201);
    if (url.pathname === '/api/praise/flower/retract') return json(retractFlower(DB, input, account));
    if (url.pathname === '/api/praise/reward/redeem') return json(redeemReward(DB, input, account));
    if (url.pathname === '/api/praise/comment') return json(addFlowerComment(DB, input, account), 201);
    if (url.pathname === '/api/praise/comment/delete') return json(deleteFlowerComment(DB, input, account));
    if (url.pathname === '/api/praise/celebration') return json(createCelebration(DB, input));
    if (url.pathname === '/api/praise/clap') return json(toggleClap(DB, input, account));
    return json({error: '此操作不可用'}, 404);
  } catch (err) {
    return json({error: err.status ? err.message : '暂时无法处理激励请求，请稍后重试'}, err.status || 500);
  }
}
