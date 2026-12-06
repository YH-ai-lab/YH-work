import {createHash, randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {snapshot} from '../database.mjs';
import {imageContentType} from './image-service.mjs';
import {parseFinanceSpreadsheet} from './finance-import.mjs';
import {
  emitNotifications,
  matchClientInState,
  matchPersonIdByName,
  resolveActorIdentity,
  resolveEditorRecipientKeys,
  revokeNotificationsBySource,
} from './notification-service.mjs';
import {earliestUnrenewedMonth} from './client-lifecycle.mjs';
import {
  isRenewalLedgerPayload,
  reconcileClientRenewal,
  serveCommissionAdmin,
  serveMyPerformance,
} from './commission-service.mjs';
import {queryConfirmedRenewalSet} from './client-billing.mjs';
import {mutateWorkspaceSync} from './state-service.mjs';

const derive = promisify(scrypt);
const SHORT_SESSION_SECONDS = 8 * 60 * 60;
const PERSISTENT_SESSION_SECONDS = 180 * 24 * 60 * 60;
const SLIDING_REFRESH_GAP_MS = 24 * 60 * 60 * 1000;
const MAX_JSON_BODY = 64 * 1024;
const MAX_IMPORT_JSON_BODY = 12 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const VALID_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const attempts = new Map();

export const DEFAULT_FIXED_CATEGORIES = [
  '员工工资 / 提成',
  '社保与公积金',
  '办公室房租（含押金）',
  '物业费',
  '水电燃气费',
  '宽带 / 网络通讯费',
  '软件与系统订阅',
  '财税代账 / 税费 / 手续费',
  '保洁 / 绿植 / 设备租赁',
  '其他固定支出',
];

export const DEFAULT_REIMBURSEMENT_CATEGORIES = [
  '业务招待费（烟酒 / 餐饮）',
  '差旅与市内交通',
  '拍摄与执行费用（演员 / 场地 / 道具）',
  '办公用品与器材采购',
  '员工福利与团建',
  '快递与物流费',
  '客户维护 / 礼品样品',
  '其他零星报销',
];

const VALID_SETTLEMENTS = ['', '未回款', '未充值', '跨日已核销', '已结清'];
const VALID_REIMBURSE_STATUSES = ['待审核', '待打款', '已打款', '已驳回'];

export const CORE_BALANCE_ACCOUNTS = [
  '公司对公',
  '公司对私',
  '渠道A对公备款',
  '渠道A对私备款',
  '渠道B对公备款',
  '渠道B对私备款',
  '渠道C对公备款',
  '渠道C对私备款',
];

export function computeAccountBalances(entries) {
  const buckets = new Map(CORE_BALANCE_ACCOUNTS.map(name => [name, {name, cents: 0, count: 0}]));
  for (const entry of entries || []) {
    if (!entry || entry.deletedAt || entry.status !== '已确认') continue;
    const bucket = buckets.get(entry.account);
    if (!bucket) continue;
    bucket.cents += entry.amountCents || 0;
    bucket.count += 1;
  }
  const accounts = CORE_BALANCE_ACCOUNTS.map(name => buckets.get(name));
  const totalCents = accounts.reduce((sum, item) => sum + item.cents, 0);
  const totalCount = accounts.reduce((sum, item) => sum + item.count, 0);
  return {totalCents, totalCount, accounts};
}

function stripLegacySettlementNote(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  const next = {...entry};
  delete next.settlementNote;
  if (next.source && typeof next.source === 'object' && 'settlementNote' in next.source) {
    const cleanSource = {...next.source};
    delete cleanSource.settlementNote;
    next.source = cleanSource;
  }
  return next;
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', ...headers},
});

const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (message, status = 400) => { throw Object.assign(new Error(message), {status}); };
const clean = (value, limit) => typeof value === 'string' ? value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim().slice(0, limit) : '';
const validDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date + 'T00:00:00Z')) && new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date;
const validMonth = month => /^\d{4}-\d{2}$/.test(month) && Number(month.slice(5, 7)) >= 1 && Number(month.slice(5, 7)) <= 12;

function cleanMoneyCents(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!Number.isSafeInteger(value) || Math.abs(value) > 1000000000000) fail('金额无效或超出范围');
  return value;
}

const fmtCents = cents => cents === null || cents === undefined ? '空' : `¥${(cents / 100).toFixed(2)}`;

const ENTRY_DIFF_FIELDS = [
  ['date', '日期'],
  ['customer', '客户名称'],
  ['accountName', '账户名称'],
  ['accountId', '账户ID'],
  ['agency', '代理商'],
  ['account', '变动账户'],
  ['direction', '方向'],
  ['amountCents', '变动金额', fmtCents],
  ['performanceCents', '绩效金额', fmtCents],
  ['rechargeCents', '充值金额', fmtCents],
  ['rebateRate', '返点系数'],
  ['category', '类型'],
  ['note', '备注'],
  ['customerRebate', '客户返点'],
  ['settlementStatus', '款项状态'],
  ['customerId', '关联CRM档案'],
  ['renewalMonth', '对应续费月份'],
  ['status', '核对状态'],
];

const FIXED_DIFF_FIELDS = [
  ['month', '所属月份'],
  ['category', '支出类目'],
  ['title', '项目名称'],
  ['amountCents', '金额', fmtCents],
  ['dueDate', '应付日期'],
  ['paidDate', '实付日期'],
  ['account', '付款账户'],
  ['status', '付款状态'],
  ['note', '备注'],
];

const REIMBURSE_DIFF_FIELDS = [
  ['date', '发生日期'],
  ['applicant', '报销人'],
  ['category', '报销类目'],
  ['title', '事由说明'],
  ['amountCents', '报销金额', fmtCents],
  ['customerName', '关联客户'],
  ['account', '打款账户'],
  ['paidDate', '打款日期'],
  ['status', '审批/打款状态'],
  ['note', '备注'],
];

function diffFields(beforeObj, afterObj, fieldDefs) {
  const changes = [];
  for (const [key, label, formatter] of fieldDefs) {
    const prevRaw = beforeObj?.[key] ?? '';
    const nextRaw = afterObj?.[key] ?? '';
    if (prevRaw === nextRaw) continue;
    const format = formatter || (v => v === '' || v === null || v === undefined ? '空' : String(v));
    changes.push({field: key, label, before: format(prevRaw), after: format(nextRaw)});
  }
  return changes;
}

export function writeAudit(sql, actor, {module, action, targetId = '', targetSummary = '', changes = []}) {
  sql.prepare(
    `INSERT INTO finance_audit_logs(id,created_at,actor_username,actor_name,module,action,target_id,target_summary,changes_json)
     VALUES(?,?,?,?,?,?,?,?,?)`
  ).run(
    randomUUID(),
    new Date().toISOString(),
    actor?.username || 'system',
    actor?.name || '系统',
    module,
    action,
    String(targetId || ''),
    clean(String(targetSummary || ''), 240),
    JSON.stringify(changes),
  );
}

export function setFinanceAccount(DB, username, name, role, password, {personId = '', minPasswordLength = 12, allowEmptyPasswordOnUpdate = false} = {}) {
  if (!/^[a-z][a-z0-9_-]{2,32}$/.test(username) || !clean(name, 20) || !['viewer', 'editor', 'staff'].includes(role)) fail('账号、姓名或权限无效');
  const cleanName = clean(name, 20);
  const cleanPersonId = clean(String(personId || ''), 80);
  const existing = DB.sql.prepare('SELECT username FROM finance_accounts WHERE username=?').get(username);
  if (allowEmptyPasswordOnUpdate && existing && (password === '' || password === undefined || password === null)) {
    DB.sql.prepare('UPDATE finance_accounts SET name=?,role=?,person_id=? WHERE username=?')
      .run(cleanName, role, cleanPersonId, username);
    return;
  }
  if (typeof password !== 'string' || password.length < minPasswordLength || password.length > 128) fail(`请设置 ${minPasswordLength} 至 128 个字符的独立密码`);
  const salt = randomBytes(16).toString('hex');
  const digest = scryptSync(password, salt, 32).toString('hex');
  DB.sql.exec('BEGIN IMMEDIATE');
  try {
    DB.sql.prepare(`INSERT INTO finance_accounts(username,name,role,password_hash,person_id) VALUES(?,?,?,?,?)
      ON CONFLICT(username) DO UPDATE SET name=excluded.name,role=excluded.role,password_hash=excluded.password_hash,person_id=excluded.person_id`)
      .run(username, cleanName, role, salt + ':' + digest, cleanPersonId);
    DB.sql.prepare('DELETE FROM finance_sessions WHERE username=?').run(username);
    DB.sql.exec('COMMIT');
  } catch (error) { DB.sql.exec('ROLLBACK'); throw error; }
}

function cookie(url, token, age) {
  const secure = url.protocol === 'https:';
  return `${secure ? '__Host-zl-finance' : 'zl-finance'}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
}

function session(req, url, sql) {
  const key = url.protocol === 'https:' ? '__Host-zl-finance' : 'zl-finance';
  const token = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(key + '='))?.slice(key.length + 1);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const tokenHash = hash(token);
  const account = sql.prepare(`SELECT a.username,a.name,a.role,a.person_id,s.expires_at FROM finance_sessions s
    JOIN finance_accounts a ON a.username=s.username WHERE s.token_hash=? AND s.expires_at>?`).get(tokenHash, Date.now());
  return account ? {username: account.username, name: account.name, role: account.role, personId: account.person_id || '', tokenHash, rawToken: token, expiresAt: account.expires_at} : null;
}

function maybeRefreshSession(url, sql, account) {
  if (!account) return {};
  const now = Date.now();
  if (account.expiresAt - now > SHORT_SESSION_SECONDS * 1000 &&
      (PERSISTENT_SESSION_SECONDS * 1000 - (account.expiresAt - now)) >= SLIDING_REFRESH_GAP_MS) {
    const nextExpires = now + PERSISTENT_SESSION_SECONDS * 1000;
    try {
      sql.prepare('UPDATE finance_sessions SET expires_at=? WHERE token_hash=?').run(nextExpires, account.tokenHash);
      return {'Set-Cookie': cookie(url, account.rawToken, PERSISTENT_SESSION_SECONDS)};
    } catch {
      return {};
    }
  }
  return {};
}

export function hasFinanceAccounts(DB) {
  return Boolean(DB.sql.prepare('SELECT 1 FROM finance_accounts LIMIT 1').get());
}

export function authenticateSession(req, url, DB) {
  return session(req, url, DB.sql);
}

async function readRawBody(req, maxBytes) {
  if (Number(req.headers['content-length']) > maxBytes) fail('提交内容过长', 413);
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length <= maxBytes) chunks.push(chunk);
  }
  if (length > maxBytes) fail('提交内容过长', 413);
  return Buffer.concat(chunks);
}

async function body(req, url, maxBytes = MAX_JSON_BODY) {
  const tokenHdr = req.headers['x-yhwork-finance'] === '1' || req.headers['x-yhwork-auth'] === '1';
  if (req.headers.origin !== url.origin || !tokenHdr ||
      req.headers['content-type']?.split(';')[0] !== 'application/json') fail('请从财务流水或登录页面提交', 403);
  const raw = await readRawBody(req, maxBytes);
  let input;
  try { input = JSON.parse(raw); } catch { fail('提交格式无效'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('提交格式无效');
  return input;
}

async function login(req, url, sql) {
  const {username: raw, password, remember} = await body(req, url);
  const username = clean(raw, 33).toLowerCase();
  if (!/^[a-z][a-z0-9_-]{2,32}$/.test(username) || typeof password !== 'string' || !password || password.length > 128) fail('账号或密码不正确', 401);
  const account = sql.prepare('SELECT * FROM finance_accounts WHERE username=?').get(username);
  const now = Date.now();
  const attemptKey = account ? username : '';
  const recent = (attempts.get(attemptKey) || []).filter(time => now - time < 10 * 60 * 1000);
  if (recent.length >= 12) fail('尝试次数过多，请稍后重试', 429);
  attempts.set(attemptKey, [...recent, now]);
  const [salt, expected] = (account?.password_hash || '00000000000000000000000000000000:' + '0'.repeat(64)).split(':');
  const digest = await derive(password, salt, 32);
  if (!timingSafeEqual(digest, Buffer.from(expected, 'hex')) || !account) fail('账号或密码不正确', 401);
  attempts.delete(attemptKey);
  const persistent = remember !== false && remember !== '0' && remember !== 'false';
  const ttlSeconds = persistent ? PERSISTENT_SESSION_SECONDS : SHORT_SESSION_SECONDS;
  const token = randomBytes(32).toString('hex');
  sql.prepare('DELETE FROM finance_sessions WHERE expires_at<=?').run(now);
  const previous = session(req, url, sql);
  if (previous) sql.prepare('DELETE FROM finance_sessions WHERE token_hash=?').run(previous.tokenHash);
  sql.prepare('INSERT INTO finance_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(token), username, now + ttlSeconds * 1000);
  return json({username: account.username, name: account.name, role: account.role, personId: account.person_id || ''}, 200, {'Set-Cookie': cookie(url, token, ttlSeconds)});
}

function customers(DB) {
  const state = snapshot(DB).state;
  const confirmedRenewalSet = queryConfirmedRenewalSet(DB, state);
  return state.clients
    .filter(c => !c.deletedAt)
    .map(c => ({
      id: c.id,
      name: c.name,
      price: Number(c.price || 0),
      start: c.start || '',
      earliestRenewalMonth: earliestUnrenewedMonth(state, c, undefined, confirmedRenewalSet),
    }));
}

function normalizeEntry(entry) {
  const category = clean(entry.category, 60);
  const settlementStatus = clean(entry.settlementStatus, 20);
  if (!VALID_SETTLEMENTS.includes(settlementStatus)) fail('款项状态无效');
  const renewalMonth = clean(entry.renewalMonth || '', 7);
  if (renewalMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(renewalMonth)) fail('对应续费月份格式须为 YYYY-MM');
  const data = {
    date: clean(entry.date, 10),
    customer: clean(entry.customer, 160),
    accountName: clean(entry.accountName, 160),
    accountId: clean(entry.accountId, 80),
    agency: clean(entry.agency, 60),
    account: clean(entry.account, 100),
    direction: clean(entry.direction, 2),
    amountCents: cleanMoneyCents(entry.amountCents),
    performanceCents: cleanMoneyCents(entry.performanceCents ?? null),
    rechargeCents: cleanMoneyCents(entry.rechargeCents ?? null),
    rebateRate: clean(entry.rebateRate, 40),
    category,
    type: clean(entry.type, 60) || category,
    note: clean(entry.note, 1800),
    customerRebate: clean(entry.customerRebate, 60),
    settlementStatus,
    customerId: clean(entry.customerId, 100),
    renewalMonth,
    status: clean(entry.status || '待复核', 10),
  };
  if (!validDate(data.date) || !['+', '-', ''].includes(data.direction) || !['待复核', '已确认'].includes(data.status)) {
    fail('日期、方向或状态无效');
  }
  if (data.status === '已确认' && data.amountCents === null) {
    fail('确认前请填写有效变动金额');
  }
  return data;
}

function parseTableRows(sql, table) {
  return sql.prepare(`SELECT * FROM ${table}`).all().map(row => ({
    ...JSON.parse(row.payload),
    id: row.id,
    revision: row.revision,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  }));
}

function listCategories(sql) {
  const customRows = sql.prepare('SELECT kind, name FROM finance_custom_categories ORDER BY created_at ASC').all();
  const fixedCustom = customRows.filter(r => r.kind === 'fixed').map(r => r.name);
  const reimburseCustom = customRows.filter(r => r.kind === 'reimbursement').map(r => r.name);
  return {
    fixed: [...new Set([...DEFAULT_FIXED_CATEGORIES, ...fixedCustom])],
    reimbursement: [...new Set([...DEFAULT_REIMBURSEMENT_CATEGORIES, ...reimburseCustom])],
  };
}

export function importFinanceEntries(DB, batch) {
  if (!batch || !/^[a-f0-9]{64}$/.test(batch.id) || !Array.isArray(batch.entries) || !batch.entries.length || batch.entries.length > 20000) fail('试导入数据格式无效');
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    if (sql.prepare('SELECT id FROM finance_imports WHERE id=?').get(batch.id)) {
      sql.exec('COMMIT');
      return {imported: 0, alreadyImported: true};
    }
    sql.prepare('INSERT INTO finance_imports(id,imported_at,row_count) VALUES(?,?,?)').run(batch.id, now, batch.entries.length);
    const insert = sql.prepare('INSERT INTO finance_entries(id,payload,updated_at,updated_by) VALUES(?,?,?,?)');
    for (const entry of batch.entries) {
      if (!entry.source || !Number.isSafeInteger(entry.source.row) || entry.source.row < 2 || !validDate(entry.source.date)) fail('原表行号或日期缺失');
      const data = normalizeEntry({...entry, status: '待复核', customerId: ''});
      data.source = entry.source;
      insert.run(batch.id + ':' + entry.source.row, JSON.stringify(data), now, '样表导入');
    }
    writeAudit(sql, {username: 'cli', name: '样表导入'}, {
      module: 'ledger',
      action: 'import',
      targetId: batch.id,
      targetSummary: `CLI 批量导入 ${batch.entries.length} 笔流水`,
      changes: [{field: 'count', label: '导入笔数', before: '0', after: String(batch.entries.length)}],
    });
    sql.exec('COMMIT');
    for (const entry of batch.entries) {
      if (['未回款', '未充值'].includes(entry.settlementStatus)) {
        notifySettlementAnomaly(DB, batch.id + ':' + entry.source.row, entry, {username: 'cli', name: '样表导入'});
      }
    }
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
  return {imported: batch.entries.length, alreadyImported: false};
}

function summarizeEntry(data) {
  return `${data.date} · ${data.customer || data.category || '未命名'} · ${fmtCents(data.amountCents)}`;
}

function collectRenewalTargets(...payloads) {
  const seen = new Map();
  for (const p of payloads) {
    if (!p || !p.customerId || p.linkedType === 'sales_deal') continue;
    const cat = String(p.category || p.type || '').trim();
    const looksServiceOrRenewal = ['续费服务费', '服务费续费', '续费', '服务费'].includes(cat);
    if (!looksServiceOrRenewal && !p.renewalMonth) continue;
    const m = (p.renewalMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(p.renewalMonth))
      ? p.renewalMonth
      : (p.date && /^\d{4}-(0[1-9]|1[0-2])/.test(p.date) ? p.date.slice(0, 7) : '');
    if (m) seen.set(`${p.customerId}:${m}`, [p.customerId, m]);
  }
  return [...seen.values()];
}

function revokeSettlementAnomalyNotifications(DB, entryId) {
  if (!DB?.sql || !entryId) return;
  try { revokeNotificationsBySource(DB, 'fin_entry:' + entryId); } catch {}
  try {
    DB.sql.prepare("UPDATE workspace_notifications SET revoked_at=? WHERE dedupe_key LIKE ? AND revoked_at=''")
      .run(new Date().toISOString(), `fin_settle:${entryId}:%`);
  } catch {}
}

function notifySettlementAnomaly(DB, entryId, data, account) {
  revokeSettlementAnomalyNotifications(DB, entryId);
  if (!data || data.deletedAt || !['未回款', '未充值'].includes(data.settlementStatus)) return;
  try {
    const st = snapshot(DB).state;
    const cli = matchClientInState(st, {customerId: data.customerId, customerName: data.customer});
    if (!cli) return;
    const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account, st);
    const recipients = new Set(['company:anomaly']);
    if (cli.owner) recipients.add('person:' + cli.owner);
    const ops = cli.opsOwner || cli.operationsOwner || '';
    if (ops) recipients.add('person:' + ops);
    emitNotifications(DB, [...recipients].map(rk => ({
      recipientKey: rk,
      dedupeKey: `fin_settle:${entryId}:${data.settlementStatus}`,
      category: 'client',
      level: data.settlementStatus === '未回款' ? 'urgent' : 'warn',
      actorId: actorPersonId,
      actorName,
      clientId: cli.id,
      clientName: cli.name,
      title: `💸 客户${data.settlementStatus}异常 · ${cli.name}`,
      body: `${data.date || ''} · ${fmtCents(data.amountCents)}`,
      targetType: 'client_billing',
      targetId: cli.id,
      sourceRef: 'fin_entry:' + entryId,
    })), {excludePersonId: actorPersonId, excludeUsername: actorUsername});
  } catch {}
}

function saveEntry(DB, input, account) {
  const data = normalizeEntry(input);
  if (data.customerId && !customers(DB).some(c => c.id === data.customerId)) fail('对应 CRM 档案已不可用，请重新选择');
  if (isRenewalLedgerPayload(data) && !data.renewalMonth) {
    const st = snapshot(DB).state;
    const cli = st.clients.find(x => x.id === data.customerId);
    data.renewalMonth = (cli && earliestUnrenewedMonth(st, cli, data.date, queryConfirmedRenewalSet(DB, st))) || data.date.slice(0, 7);
  }
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    if (!input.id) {
      const id = randomUUID();
      sql.prepare('INSERT INTO finance_entries(id,payload,updated_at,updated_by) VALUES(?,?,?,?)')
        .run(id, JSON.stringify(data), now, account.name);
      writeAudit(sql, account, {
        module: 'ledger',
        action: 'create',
        targetId: id,
        targetSummary: summarizeEntry(data),
        changes: diffFields({}, data, ENTRY_DIFF_FIELDS),
      });
      for (const [cid, m] of collectRenewalTargets(data)) reconcileClientRenewal(DB, cid, m);
      sql.exec('COMMIT');
      notifySettlementAnomaly(DB, id, data, account);
      return {id, revision: 1, renewalMonth: data.renewalMonth};
    }
    const priorRow = sql.prepare('SELECT payload, revision FROM finance_entries WHERE id=?').get(String(input.id));
    if (!priorRow) fail('找不到这笔流水', 404);
    const prior = JSON.parse(priorRow.payload);
    if (prior.deletedAt) fail('该流水已在回收站中，请先恢复后再编辑', 409);
    if (prior.source) {
      const cleanSource = {...prior.source};
      delete cleanSource.settlementNote;
      data.source = cleanSource;
    }
    if (prior.linkedType) data.linkedType = prior.linkedType;
    if (prior.linkedId) data.linkedId = prior.linkedId;
    if (Number.isFinite(prior.sortOrder)) data.sortOrder = prior.sortOrder;
    const result = sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=? AND revision=?')
      .run(JSON.stringify(data), now, account.name, String(input.id), Number.isSafeInteger(input.revision) ? input.revision : -1);
    if (!result.changes) fail('其他成员已修改，请刷新后再核对', 409);
    const changes = diffFields(prior, data, ENTRY_DIFF_FIELDS);
    if (changes.length) {
      writeAudit(sql, account, {
        module: 'ledger',
        action: 'update',
        targetId: String(input.id),
        targetSummary: summarizeEntry(data),
        changes,
      });
    }
    for (const [cid, m] of collectRenewalTargets(prior, data)) reconcileClientRenewal(DB, cid, m);
    sql.exec('COMMIT');
    if (prior.settlementStatus !== data.settlementStatus || prior.customerId !== data.customerId || prior.customer !== data.customer) {
      notifySettlementAnomaly(DB, String(input.id), data, account);
    }
    return {id: input.id, revision: input.revision + 1, renewalMonth: data.renewalMonth};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function toggleEntryStatus(DB, input, account) {
  const id = clean(String(input.id || ''), 120);
  const nextStatus = clean(input.status, 10);
  if (!id || !['待复核', '已确认'].includes(nextStatus)) fail('参数无效');
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    const row = sql.prepare('SELECT payload, revision FROM finance_entries WHERE id=?').get(id);
    if (!row) fail('找不到这笔流水', 404);
    const payload = JSON.parse(row.payload);
    if (payload.deletedAt) fail('该流水已删除', 409);
    if (nextStatus === '已确认' && payload.amountCents === null) {
      fail('该行变动金额为空，请打开详情补填金额后再确认');
    }
    const prevStatus = payload.status;
    payload.status = nextStatus;
    const result = sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=? AND revision=?')
      .run(JSON.stringify(payload), now, account.name, id, Number.isSafeInteger(input.revision) ? input.revision : -1);
    if (!result.changes) fail('其他成员已修改，请刷新后再试', 409);
    if (prevStatus !== nextStatus) {
      writeAudit(sql, account, {
        module: 'ledger',
        action: 'toggle_status',
        targetId: id,
        targetSummary: summarizeEntry(payload),
        changes: [{field: 'status', label: '核对状态', before: prevStatus, after: nextStatus}],
      });
    }
    for (const [cid, m] of collectRenewalTargets(payload)) reconcileClientRenewal(DB, cid, m);
    sql.exec('COMMIT');
    return {id, revision: input.revision + 1, status: nextStatus};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function toggleEntrySettlement(DB, input, account) {
  const id = clean(String(input.id || ''), 120);
  const nextSettlement = clean(input.settlementStatus ?? '', 20);
  if (!id || !VALID_SETTLEMENTS.includes(nextSettlement)) fail('款项状态无效');
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    const row = sql.prepare('SELECT payload, revision FROM finance_entries WHERE id=?').get(id);
    if (!row) fail('找不到这笔流水', 404);
    const payload = JSON.parse(row.payload);
    if (payload.deletedAt) fail('该流水已删除', 409);
    const prev = payload.settlementStatus || '';
    payload.settlementStatus = nextSettlement;
    const result = sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=? AND revision=?')
      .run(JSON.stringify(payload), now, account.name, id, Number.isSafeInteger(input.revision) ? input.revision : -1);
    if (!result.changes) fail('其他成员已修改，请刷新后再试', 409);
    if (prev !== nextSettlement) {
      writeAudit(sql, account, {
        module: 'ledger',
        action: 'toggle_settlement',
        targetId: id,
        targetSummary: summarizeEntry(payload),
        changes: [{field: 'settlementStatus', label: '款项状态', before: prev || '正常', after: nextSettlement || '正常'}],
      });
    }
    sql.exec('COMMIT');
    if (prev !== nextSettlement) {
      notifySettlementAnomaly(DB, id, payload, account);
    }
    return {id, revision: input.revision + 1, settlementStatus: nextSettlement};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function batchUpdateStatus(DB, input, account) {
  const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(v => clean(String(v), 120)).filter(Boolean))] : [];
  const nextStatus = clean(input.status, 10);
  if (!ids.length || ids.length > 2000 || !['待复核', '已确认'].includes(nextStatus)) fail('批量操作参数无效');
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    let updated = 0;
    let skipped = 0;
    const renewalPayloads = [];
    for (const id of ids) {
      const row = sql.prepare('SELECT payload FROM finance_entries WHERE id=?').get(id);
      if (!row) continue;
      const payload = JSON.parse(row.payload);
      if (payload.deletedAt) continue;
      if (nextStatus === '已确认' && payload.amountCents === null) {
        skipped++;
        continue;
      }
      if (payload.status === nextStatus) continue;
      payload.status = nextStatus;
      sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?')
        .run(JSON.stringify(payload), now, account.name, id);
      renewalPayloads.push(payload);
      updated++;
    }
    if (updated) {
      writeAudit(sql, account, {
        module: 'ledger',
        action: 'batch_status',
        targetId: ids[0],
        targetSummary: `批量设置 ${updated} 笔流水为「${nextStatus}」`,
        changes: [{field: 'status', label: '批量状态', before: `${ids.length} 笔所选`, after: `${updated} 笔已设为 ${nextStatus}${skipped ? `（跳过空金额 ${skipped} 笔）` : ''}`}],
      });
      for (const [cid, m] of collectRenewalTargets(...renewalPayloads)) reconcileClientRenewal(DB, cid, m);
    }
    sql.exec('COMMIT');
    return {updated, skipped};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function batchDeleteEntries(DB, input, account) {
  const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(v => clean(String(v), 120)).filter(Boolean))] : [];
  if (!ids.length || ids.length > 5000) fail('请选择要删除的流水');
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    let deleted = 0;
    let totalCents = 0;
    const samples = [];
    const deletedIds = [];
    const renewalPayloads = [];
    for (const id of ids) {
      const row = sql.prepare('SELECT payload FROM finance_entries WHERE id=?').get(id);
      if (!row) continue;
      const payload = JSON.parse(row.payload);
      if (payload.deletedAt) continue;
      payload.deletedAt = now;
      payload.deletedBy = account.name;
      sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?')
        .run(JSON.stringify(payload), now, account.name, id);
      deleted++;
      deletedIds.push(id);
      totalCents += payload.amountCents || 0;
      renewalPayloads.push(payload);
      if (samples.length < 5) samples.push(`${payload.date} ${payload.customer || payload.category || ''}`.trim());
    }
    if (deleted) {
      writeAudit(sql, account, {
        module: 'ledger',
        action: 'batch_delete',
        targetId: ids[0],
        targetSummary: `批量移入回收站 ${deleted} 笔（金额合计 ${fmtCents(totalCents)}）`,
        changes: [
          {field: 'deletedCount', label: '删除笔数', before: `${deleted} 笔正常`, after: '移入回收站'},
          {field: 'samples', label: '涉及摘要', before: samples.join('；') + (deleted > 5 ? ' 等' : ''), after: fmtCents(totalCents)},
        ],
      });
      for (const [cid, m] of collectRenewalTargets(...renewalPayloads)) reconcileClientRenewal(DB, cid, m);
    }
    sql.exec('COMMIT');
    for (const id of deletedIds) revokeSettlementAnomalyNotifications(DB, id);
    return {deleted, totalCents};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function restoreEntries(DB, input, account) {
  const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(v => clean(String(v), 120)).filter(Boolean))] : [];
  if (!ids.length || ids.length > 5000) fail('请选择要恢复的流水');
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    let restored = 0;
    const restoredItems = [];
    const renewalPayloads = [];
    for (const id of ids) {
      const row = sql.prepare('SELECT payload FROM finance_entries WHERE id=?').get(id);
      if (!row) continue;
      const payload = JSON.parse(row.payload);
      if (!payload.deletedAt) continue;
      delete payload.deletedAt;
      delete payload.deletedBy;
      sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?')
        .run(JSON.stringify(payload), now, account.name, id);
      renewalPayloads.push(payload);
      restoredItems.push({id, payload});
      restored++;
    }
    if (restored) {
      writeAudit(sql, account, {
        module: 'ledger',
        action: 'restore',
        targetId: ids[0],
        targetSummary: `从回收站恢复 ${restored} 笔流水`,
        changes: [{field: 'restored', label: '恢复笔数', before: '回收站', after: `已恢复 ${restored} 笔`}],
      });
      for (const [cid, m] of collectRenewalTargets(...renewalPayloads)) reconcileClientRenewal(DB, cid, m);
    }
    sql.exec('COMMIT');
    for (const item of restoredItems) {
      if (['未回款', '未充值'].includes(item.payload.settlementStatus)) {
        notifySettlementAnomaly(DB, item.id, item.payload, account);
      }
    }
    return {restored};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function purgeEntries(DB, input, account) {
  const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(v => clean(String(v), 120)).filter(Boolean))] : [];
  if (!ids.length || ids.length > 5000) fail('请选择要彻底清除的流水');
  const sql = DB.sql;
  sql.exec('BEGIN IMMEDIATE');
  try {
    let purged = 0;
    for (const id of ids) {
      const row = sql.prepare('SELECT payload FROM finance_entries WHERE id=?').get(id);
      if (!row) continue;
      const payload = JSON.parse(row.payload);
      if (!payload.deletedAt) continue;
      sql.prepare('DELETE FROM finance_entries WHERE id=?').run(id);
      purged++;
    }
    if (purged) {
      writeAudit(sql, account, {
        module: 'ledger',
        action: 'purge',
        targetId: ids[0],
        targetSummary: `从回收站彻底删除 ${purged} 笔流水`,
        changes: [{field: 'purged', label: '永久删除', before: `${purged} 笔（回收站）`, after: '已彻底清除'}],
      });
    }
    sql.exec('COMMIT');
    return {purged};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function reorderEntries(DB, input, account) {
  if (!Array.isArray(input.ids) || !input.ids.length || input.ids.length > 20000) fail('行排序参数无效');
  const ids = [...new Set(input.ids.map(v => clean(String(v), 120)).filter(Boolean))];
  if (!ids.length) fail('行排序参数无效');
  const movedId = clean(String(input.movedId || ''), 120);
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    const allRows = sql.prepare('SELECT id, revision, payload, updated_at FROM finance_entries').all();
    const byId = new Map();
    for (const row of allRows) {
      const payload = JSON.parse(row.payload);
      if (payload.deletedAt) continue;
      byId.set(row.id, {id: row.id, revision: row.revision, payload, updatedAt: row.updated_at});
    }
    const ordered = [];
    const seen = new Set();
    for (const id of ids) {
      const item = byId.get(id);
      if (!item || seen.has(id)) continue;
      seen.add(id);
      ordered.push(item);
    }
    const remaining = [...byId.values()]
      .filter(item => !seen.has(item.id))
      .sort((a, b) => {
        const ao = Number.isFinite(a.payload.sortOrder) ? a.payload.sortOrder : Number.MAX_SAFE_INTEGER;
        const bo = Number.isFinite(b.payload.sortOrder) ? b.payload.sortOrder : Number.MAX_SAFE_INTEGER;
        return ao - bo ||
          String(b.payload.date || '').localeCompare(String(a.payload.date || '')) ||
          ((b.payload.source?.row || 0) - (a.payload.source?.row || 0)) ||
          String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });
    ordered.push(...remaining);
    if (!ordered.length) {
      sql.exec('COMMIT');
      return {updated: 0, revisions: {}};
    }
    let changed = 0;
    const revisions = {};
    const updateStmt = sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?');
    for (let i = 0; i < ordered.length; i++) {
      const item = ordered[i];
      const targetOrder = i + 1;
      if (item.payload.sortOrder === targetOrder) continue;
      item.payload.sortOrder = targetOrder;
      updateStmt.run(JSON.stringify(item.payload), now, account.name, item.id);
      revisions[item.id] = item.revision + 1;
      changed++;
    }
    if (changed) {
      const moved = movedId ? byId.get(movedId) : null;
      const newPos = moved ? ordered.indexOf(moved) + 1 : 0;
      writeAudit(sql, account, {
        module: 'ledger',
        action: 'reorder',
        targetId: moved ? moved.id : ordered[0].id,
        targetSummary: moved ? `移动流水「${summarizeEntry(moved.payload)}」至第 ${newPos} 行` : `调整财务流水行顺序（更新 ${changed} 行顺位）`,
        changes: [{field: 'sortOrder', label: '行排序', before: `${changed} 行顺位调整`, after: moved ? `第 ${newPos} 行` : '已保存自定义顺序'}],
      });
    }
    sql.exec('COMMIT');
    return {updated: changed, revisions};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function importFromWeb(DB, input, account) {
  const filename = clean(input.filename || 'import.csv', 160);
  const format = clean(input.format || '', 10).toLowerCase();
  const mode = input.mode === 'replace_all' ? 'replace_all' : 'append';
  const dryRun = Boolean(input.dryRun);
  if (typeof input.contentBase64 !== 'string' || !input.contentBase64.length) fail('请先选择要导入的 CSV 或 Excel 文件');
  const buffer = Buffer.from(input.contentBase64, 'base64');
  if (!buffer.length) fail('文件内容为空');

  const parsed = parseFinanceSpreadsheet({buffer, format, filename});
  if (dryRun) {
    return {summary: parsed.summary, preview: parsed.entries.slice(0, 15)};
  }

  const sql = DB.sql;
  const now = new Date().toISOString();
  const batchId = hash(filename + ':' + now + ':' + randomUUID());
  sql.exec('BEGIN IMMEDIATE');
  try {
    let clearedCount = 0;
    if (mode === 'replace_all') {
      const existing = sql.prepare('SELECT id, payload FROM finance_entries').all();
      for (const row of existing) {
        const payload = JSON.parse(row.payload);
        if (payload.deletedAt || payload.linkedType) continue;
        payload.deletedAt = now;
        payload.deletedBy = `${account.name}（重新导入替换）`;
        sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?')
          .run(JSON.stringify(payload), now, account.name, row.id);
        clearedCount++;
      }
    }
    sql.prepare('INSERT INTO finance_imports(id,imported_at,row_count) VALUES(?,?,?)').run(batchId, now, parsed.entries.length);
    const insert = sql.prepare('INSERT INTO finance_entries(id,payload,updated_at,updated_by) VALUES(?,?,?,?)');
    for (const item of parsed.entries) {
      const data = normalizeEntry({...item, status: '待复核', customerId: ''});
      data.source = item.source;
      insert.run(`${batchId}:${item.source.row}`, JSON.stringify(data), now, account.name);
    }
    writeAudit(sql, account, {
      module: 'ledger',
      action: 'import',
      targetId: batchId,
      targetSummary: `导入「${filename}」${parsed.entries.length} 笔（过滤空行 ${parsed.summary.placeholderSkipped} 行）`,
      changes: [
        {field: 'mode', label: '导入方式', before: mode === 'replace_all' ? `替换旧数据（归档回收站 ${clearedCount} 笔）` : '追加导入', after: `新增 ${parsed.entries.length} 笔待复核`},
        {field: 'unpaid', label: '异常识别', before: `未回款 ${parsed.summary.unpaidCount} 笔`, after: `未充值 ${parsed.summary.unchargedCount} 笔 · 跨日 ${parsed.summary.crossDayCount} 笔`},
      ],
    });
    sql.exec('COMMIT');
    return {imported: parsed.entries.length, clearedCount, summary: parsed.summary, batchId};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function syncLinkedLedgerEntry(sql, account, {linkedType, linkedId, existingEntryId, shouldExist, date, customer, category, accountName, amountCents, note, customerId}) {
  const now = new Date().toISOString();
  let targetRow = existingEntryId ? sql.prepare('SELECT id, payload FROM finance_entries WHERE id=?').get(existingEntryId) : null;
  if (!targetRow && linkedType && linkedId) {
    targetRow = sql.prepare('SELECT id, payload FROM finance_entries WHERE linked_type=? AND linked_id=? LIMIT 1').get(linkedType, linkedId) || null;
  }
  if (shouldExist) {
    const absCents = Math.abs(amountCents);
    const payload = normalizeEntry({
      date,
      customer,
      category,
      type: category,
      account: accountName,
      direction: '-',
      amountCents: -absCents,
      note,
      customerId: customerId || '',
      settlementStatus: '',
      status: '已确认',
    });
    payload.linkedType = linkedType;
    payload.linkedId = linkedId;
    if (targetRow) {
      sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?')
        .run(JSON.stringify(payload), now, account.name, targetRow.id);
      return targetRow.id;
    }
    const newId = randomUUID();
    sql.prepare('INSERT INTO finance_entries(id,payload,updated_at,updated_by) VALUES(?,?,?,?)')
      .run(newId, JSON.stringify(payload), now, account.name);
    return newId;
  }
  if (targetRow) {
    const p = JSON.parse(targetRow.payload);
    if (!p.deletedAt) {
      p.deletedAt = now;
      p.deletedBy = `${account.name}（关联单据撤回/删除）`;
      sql.prepare('UPDATE finance_entries SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?')
        .run(JSON.stringify(p), now, account.name, targetRow.id);
    }
  }
  return '';
}

function saveFixedTemplate(DB, input, account) {
  const action = input.action === 'delete' ? 'delete' : 'save';
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    if (action === 'delete') {
      const id = clean(String(input.id || ''), 120);
      const priorRow = sql.prepare('SELECT payload FROM finance_fixed_templates WHERE id=?').get(id);
      if (!priorRow) fail('找不到该固定模板', 404);
      const prior = JSON.parse(priorRow.payload);
      prior.deletedAt = now;
      prior.deletedBy = account.name;
      sql.prepare('UPDATE finance_fixed_templates SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?')
        .run(JSON.stringify(prior), now, account.name, id);
      writeAudit(sql, account, {
        module: 'fixed',
        action: 'delete_template',
        targetId: id,
        targetSummary: `删除固定模板「${prior.title}」`,
        changes: [{field: 'title', label: '模板名称', before: prior.title, after: '已删除'}],
      });
      sql.exec('COMMIT');
      return {id, deleted: true};
    }

    const dayOfMonth = Number(input.dayOfMonth);
    const data = {
      category: clean(input.category, 60),
      title: clean(input.title, 120),
      amountCents: cleanMoneyCents(input.amountCents),
      dayOfMonth: Number.isInteger(dayOfMonth) && dayOfMonth >= 1 && dayOfMonth <= 31 ? dayOfMonth : 15,
      account: clean(input.account, 100),
      active: input.active !== false,
      note: clean(input.note, 600),
    };
    if (!data.category || !data.title || !data.amountCents || data.amountCents <= 0) {
      fail('请填写支出类目、项目名称及大于 0 的金额');
    }
    if (!input.id) {
      const id = randomUUID();
      sql.prepare('INSERT INTO finance_fixed_templates(id,payload,updated_at,updated_by) VALUES(?,?,?,?)')
        .run(id, JSON.stringify(data), now, account.name);
      writeAudit(sql, account, {
        module: 'fixed',
        action: 'create_template',
        targetId: id,
        targetSummary: `新增固定模板「${data.title}」(${fmtCents(data.amountCents)})`,
        changes: [
          {field: 'category', label: '类目', before: '空', after: data.category},
          {field: 'amountCents', label: '标准金额', before: '空', after: fmtCents(data.amountCents)},
        ],
      });
      sql.exec('COMMIT');
      return {id, revision: 1};
    }
    const id = clean(String(input.id), 120);
    const priorRow = sql.prepare('SELECT payload FROM finance_fixed_templates WHERE id=?').get(id);
    if (!priorRow) fail('找不到该固定模板', 404);
    const prior = JSON.parse(priorRow.payload);
    const result = sql.prepare('UPDATE finance_fixed_templates SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=? AND revision=?')
      .run(JSON.stringify(data), now, account.name, id, Number.isSafeInteger(input.revision) ? input.revision : -1);
    if (!result.changes) fail('模板已被他人修改，请刷新后重试', 409);
    writeAudit(sql, account, {
      module: 'fixed',
      action: 'update_template',
      targetId: id,
      targetSummary: `修改固定模板「${data.title}」`,
      changes: diffFields(prior, data, [
        ['category', '类目'], ['title', '项目名称'], ['amountCents', '标准金额', fmtCents],
        ['dayOfMonth', '每月应付日'], ['account', '默认账户'], ['active', '启用状态'], ['note', '备注'],
      ]),
    });
    sql.exec('COMMIT');
    return {id, revision: input.revision + 1};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function generateMonthlyFixedExpenses(DB, input, account) {
  const month = clean(input.month, 7);
  if (!validMonth(month)) fail('请选择有效的月份（YYYY-MM）');
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    const templates = parseTableRows(sql, 'finance_fixed_templates').filter(t => !t.deletedAt && t.active !== false);
    const existing = parseTableRows(sql, 'finance_fixed_expenses').filter(e => !e.deletedAt && e.month === month);
    const createdIds = [];
    for (const tpl of templates) {
      if (existing.some(e => e.templateId === tpl.id)) continue;
      const day = String(Math.min(tpl.dayOfMonth || 15, lastDay)).padStart(2, '0');
      const id = randomUUID();
      const item = {
        templateId: tpl.id,
        month,
        category: tpl.category,
        title: tpl.title,
        amountCents: tpl.amountCents,
        dueDate: `${month}-${day}`,
        paidDate: '',
        account: tpl.account || '',
        status: '待付款',
        note: tpl.note || '',
        linkedEntryId: '',
      };
      sql.prepare('INSERT INTO finance_fixed_expenses(id,payload,updated_at,updated_by) VALUES(?,?,?,?)')
        .run(id, JSON.stringify(item), now, account.name);
      createdIds.push(id);
    }
    if (createdIds.length) {
      writeAudit(sql, account, {
        module: 'fixed',
        action: 'generate_month',
        targetId: month,
        targetSummary: `按模板生成 ${month} 固定支出 ${createdIds.length} 笔`,
        changes: [{field: 'count', label: '生成笔数', before: `${existing.length} 笔已有`, after: `新增 ${createdIds.length} 笔待付款`}],
      });
    }
    sql.exec('COMMIT');
    return {created: createdIds.length, month};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function saveFixedExpense(DB, input, account) {
  const action = input.action === 'delete' ? 'delete' : 'save';
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    if (action === 'delete') {
      const id = clean(String(input.id || ''), 120);
      const priorRow = sql.prepare('SELECT payload FROM finance_fixed_expenses WHERE id=?').get(id);
      if (!priorRow) fail('找不到该笔固定支出', 404);
      const prior = JSON.parse(priorRow.payload);
      if (prior.deletedAt) fail('该笔记录已删除', 409);
      syncLinkedLedgerEntry(sql, account, {
        linkedType: 'fixed_expense',
        linkedId: id,
        existingEntryId: prior.linkedEntryId,
        shouldExist: false,
      });
      prior.deletedAt = now;
      prior.deletedBy = account.name;
      prior.linkedEntryId = '';
      sql.prepare('UPDATE finance_fixed_expenses SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?')
        .run(JSON.stringify(prior), now, account.name, id);
      writeAudit(sql, account, {
        module: 'fixed',
        action: 'delete',
        targetId: id,
        targetSummary: `删除固定支出「${prior.title}」(${fmtCents(prior.amountCents)})`,
        changes: [{field: 'status', label: '删除', before: prior.status, after: '已删除（关联流水已同步移除）'}],
      });
      sql.exec('COMMIT');
      return {id, deleted: true};
    }

    const status = input.status === '已付款' ? '已付款' : '待付款';
    const dueDate = clean(input.dueDate, 10);
    const paidDate = clean(input.paidDate, 10) || (status === '已付款' ? dueDate : '');
    const month = clean(input.month, 7) || (dueDate ? dueDate.slice(0, 7) : '');
    const amountCents = cleanMoneyCents(input.amountCents);
    const data = {
      templateId: clean(input.templateId, 120),
      month,
      category: clean(input.category, 60),
      title: clean(input.title, 120),
      amountCents,
      dueDate,
      paidDate,
      account: clean(input.account, 100),
      status,
      note: clean(input.note, 800),
      linkedEntryId: '',
    };
    if (!validMonth(data.month) || !validDate(data.dueDate) || !data.category || !data.title || !data.amountCents || data.amountCents <= 0) {
      fail('请完整填写月份、应付日期、类目、项目名称及大于 0 的金额');
    }
    if (status === '已付款' && (!validDate(data.paidDate) || !data.account)) {
      fail('标记已付款时请填写实付日期与付款账户');
    }

    if (!input.id) {
      const id = randomUUID();
      if (status === '已付款') {
        data.linkedEntryId = syncLinkedLedgerEntry(sql, account, {
          linkedType: 'fixed_expense',
          linkedId: id,
          shouldExist: true,
          date: data.paidDate,
          customer: `固定支出-${data.title}`,
          category: '固定支出',
          accountName: data.account,
          amountCents: data.amountCents,
          note: `[${data.category}] ${data.note}`.trim(),
        });
      }
      sql.prepare('INSERT INTO finance_fixed_expenses(id,payload,updated_at,updated_by) VALUES(?,?,?,?)')
        .run(id, JSON.stringify(data), now, account.name);
      writeAudit(sql, account, {
        module: 'fixed',
        action: 'create',
        targetId: id,
        targetSummary: `${data.month} · ${data.title} · ${fmtCents(data.amountCents)}`,
        changes: diffFields({}, data, FIXED_DIFF_FIELDS),
      });
      sql.exec('COMMIT');
      if (status === '待审核') {
        try {
          const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account);
          const editors = resolveEditorRecipientKeys(sql);
          emitNotifications(DB, [...editors].map(rk => ({
            recipientKey: rk,
            dedupeKey: `reimb_pending:${id}`,
            category: 'review',
            level: 'info',
            actorId: actorPersonId,
            actorName: actorName || data.applicant,
            clientId: data.customerId || '',
            clientName: data.customerName || '',
            title: `🧾 新报销单待审核 · ${data.applicant}`,
            body: `${data.title} · ${fmtCents(data.amountCents)}`,
            targetType: 'finance_reimburse',
            targetId: id,
          })), {excludePersonId: actorPersonId, excludeUsername: actorUsername});
        } catch {}
      }
      return {id, revision: 1, linkedEntryId: data.linkedEntryId};
    }

    const id = clean(String(input.id), 120);
    const priorRow = sql.prepare('SELECT payload FROM finance_fixed_expenses WHERE id=?').get(id);
    if (!priorRow) fail('找不到该笔固定支出', 404);
    const prior = JSON.parse(priorRow.payload);
    if (prior.deletedAt) fail('该笔记录已删除', 409);

    data.linkedEntryId = syncLinkedLedgerEntry(sql, account, {
      linkedType: 'fixed_expense',
      linkedId: id,
      existingEntryId: prior.linkedEntryId,
      shouldExist: status === '已付款',
      date: data.paidDate,
      customer: `固定支出-${data.title}`,
      category: '固定支出',
      accountName: data.account,
      amountCents: data.amountCents,
      note: `[${data.category}] ${data.note}`.trim(),
    });

    const result = sql.prepare('UPDATE finance_fixed_expenses SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=? AND revision=?')
      .run(JSON.stringify(data), now, account.name, id, Number.isSafeInteger(input.revision) ? input.revision : -1);
    if (!result.changes) fail('其他成员已修改，请刷新后核对', 409);

    const changes = diffFields(prior, data, FIXED_DIFF_FIELDS);
    if (changes.length) {
      writeAudit(sql, account, {
        module: 'fixed',
        action: prior.status !== data.status && data.status === '已付款' ? 'mark_paid' : 'update',
        targetId: id,
        targetSummary: `${data.month} · ${data.title} · ${fmtCents(data.amountCents)}`,
        changes,
      });
    }
    sql.exec('COMMIT');
    if (prior.status !== status && (status === '已打款' || status === '已驳回')) {
      try {
        const st = snapshot(DB).state;
        const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account, st);
        const recips = new Set();
        const applicantPid = matchPersonIdByName(st, data.applicant);
        if (applicantPid) recips.add('person:' + applicantPid);
        if (data.linkedBatchId) {
          const b = (st.batches || []).find(x => x.id === data.linkedBatchId);
          if (b?.shootOwner) recips.add('person:' + b.shootOwner);
        }
        emitNotifications(DB, [...recips].map(rk => ({
          recipientKey: rk,
          dedupeKey: `reimb_status:${id}:${status}:${rk}`,
          category: 'review',
          level: status === '已驳回' ? 'urgent' : 'ok',
          actorId: actorPersonId,
          actorName,
          clientId: data.customerId || '',
          clientName: data.customerName || '',
          title: status === '已打款' ? `💰 报销已打款 · ${data.title}` : `⚠️ 报销被驳回 · ${data.title}`,
          body: status === '已打款'
            ? `已打款 ${fmtCents(data.amountCents)}（${data.paidDate || ''}）`
            : clean(data.note || '请核对凭证或事由后重新提交', 200),
          targetType: 'my_perf',
          targetId: id,
        })), {excludePersonId: actorPersonId, excludeUsername: actorUsername});
      } catch {}
    }
    return {id, revision: input.revision + 1, linkedEntryId: data.linkedEntryId};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function normalizeVouchers(vouchers) {
  if (!Array.isArray(vouchers)) return [];
  return vouchers.slice(0, 12).map(v => ({
    id: clean(String(v?.id || ''), 60),
    name: clean(String(v?.name || '凭证'), 120),
    mime: clean(String(v?.mime || ''), 60),
  })).filter(v => VALID_UUID.test(v.id));
}

function syncLinkedBatchActorFee(sql, batchId, {deleted = false, paid = false, amountCents = null, reimbId = ''} = {}) {
  if (!batchId) return;
  mutateWorkspaceSync(sql, st => {
    const batch = (st.batches || []).find(b => b.id === batchId);
    if (!batch) return false;
    if (deleted) {
      batch.linkedReimbursementId = '';
      batch.actorFeeStatus = batch.actor === '需要' ? '未付' : '无演员费';
    } else {
      batch.actor = '需要';
      batch.actorFeeStatus = paid ? '已付' : '未付';
      if (Number.isSafeInteger(amountCents) && amountCents > 0) batch.actorFeeCents = amountCents;
      if (reimbId) batch.linkedReimbursementId = reimbId;
    }
    return {changedPaths: [['batches', batch.id]]};
  });
}

function saveReimbursement(DB, input, account) {
  const action = input.action === 'delete' ? 'delete' : 'save';
  const sql = DB.sql;
  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    if (action === 'delete') {
      const id = clean(String(input.id || ''), 120);
      const priorRow = sql.prepare('SELECT payload FROM finance_reimbursements WHERE id=?').get(id);
      if (!priorRow) fail('找不到该笔报销单', 404);
      const prior = JSON.parse(priorRow.payload);
      if (prior.deletedAt) fail('该报销单已删除', 409);
      syncLinkedLedgerEntry(sql, account, {
        linkedType: 'reimbursement',
        linkedId: id,
        existingEntryId: prior.linkedEntryId,
        shouldExist: false,
      });
      if (prior.linkedBatchId) syncLinkedBatchActorFee(sql, prior.linkedBatchId, {deleted: true});
      prior.deletedAt = now;
      prior.deletedBy = account.name;
      prior.linkedEntryId = '';
      sql.prepare('UPDATE finance_reimbursements SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=?')
        .run(JSON.stringify(prior), now, account.name, id);
      writeAudit(sql, account, {
        module: 'reimbursement',
        action: 'delete',
        targetId: id,
        targetSummary: `删除报销单「${prior.applicant} · ${prior.title}」(${fmtCents(prior.amountCents)})`,
        changes: [{field: 'status', label: '删除', before: prior.status, after: '已删除（关联流水已同步移除）'}],
      });
      sql.exec('COMMIT');
      return {id, deleted: true};
    }

    const status = clean(input.status || '待审核', 20);
    if (!VALID_REIMBURSE_STATUSES.includes(status)) fail('报销单状态无效');
    const date = clean(input.date, 10);
    const paidDate = clean(input.paidDate, 10) || (status === '已打款' ? date : '');
    const customerId = clean(input.customerId, 100);
    let customerName = clean(input.customerName, 160);
    if (customerId) {
      const matched = customers(DB).find(c => c.id === customerId);
      if (!matched) fail('关联的 CRM 客户已不可用，请重新选择');
      customerName = matched.name;
    }
    const existingPrior = input.id ? (() => {
      const row = sql.prepare('SELECT payload FROM finance_reimbursements WHERE id=?').get(clean(String(input.id), 120));
      return row ? JSON.parse(row.payload) : null;
    })() : null;
    const data = {
      date,
      applicant: clean(input.applicant, 60),
      category: clean(input.category, 60),
      title: clean(input.title, 200),
      amountCents: cleanMoneyCents(input.amountCents),
      customerId,
      customerName,
      account: clean(input.account, 100),
      paidDate,
      status,
      note: clean(input.note, 800),
      vouchers: normalizeVouchers(input.vouchers),
      linkedEntryId: '',
      linkedBatchId: existingPrior?.linkedBatchId || clean(String(input.linkedBatchId || ''), 120),
    };
    if (!validDate(data.date) || !data.applicant || !data.category || !data.title || !data.amountCents || data.amountCents <= 0) {
      fail('请填写发生日期、报销人、报销类目、事由说明及大于 0 的金额');
    }
    if (status === '已打款' && (!validDate(data.paidDate) || !data.account)) {
      fail('标记已打款时请填写打款日期与付款账户');
    }

    const ledgerDesc = [data.title, data.customerName ? `客户:${data.customerName}` : '', data.note].filter(Boolean).join('；');
    if (!input.id) {
      const id = randomUUID();
      if (status === '已打款') {
        data.linkedEntryId = syncLinkedLedgerEntry(sql, account, {
          linkedType: 'reimbursement',
          linkedId: id,
          shouldExist: true,
          date: data.paidDate,
          customer: `报销-${data.applicant}（${data.category}）`,
          category: '报销',
          accountName: data.account,
          amountCents: data.amountCents,
          note: ledgerDesc,
          customerId: data.customerId,
        });
      }
      sql.prepare('INSERT INTO finance_reimbursements(id,payload,updated_at,updated_by) VALUES(?,?,?,?)')
        .run(id, JSON.stringify(data), now, account.name);
      if (data.linkedBatchId) {
        syncLinkedBatchActorFee(sql, data.linkedBatchId, {paid: status === '已打款', amountCents: data.amountCents, reimbId: id});
      }
      writeAudit(sql, account, {
        module: 'reimbursement',
        action: 'create',
        targetId: id,
        targetSummary: `${data.date} · ${data.applicant} · ${fmtCents(data.amountCents)}`,
        changes: diffFields({}, data, REIMBURSE_DIFF_FIELDS),
      });
      sql.exec('COMMIT');
      if (status === '待审核') {
        try {
          const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account);
          const editors = resolveEditorRecipientKeys(sql);
          emitNotifications(DB, [...editors].map(rk => ({
            recipientKey: rk,
            dedupeKey: `reimb_pending:${id}`,
            category: 'review',
            level: 'info',
            actorId: actorPersonId,
            actorName: actorName || data.applicant,
            clientId: data.customerId || '',
            clientName: data.customerName || '',
            title: `🧾 新报销单待审核 · ${data.applicant}`,
            body: `${data.title} · ${fmtCents(data.amountCents)}`,
            targetType: 'finance_reimburse',
            targetId: id,
          })), {excludePersonId: actorPersonId, excludeUsername: actorUsername});
        } catch {}
      }
      return {id, revision: 1, linkedEntryId: data.linkedEntryId};
    }

    const id = clean(String(input.id), 120);
    const prior = existingPrior;
    if (!prior) fail('找不到该笔报销单', 404);
    if (prior.deletedAt) fail('该报销单已删除', 409);

    data.linkedEntryId = syncLinkedLedgerEntry(sql, account, {
      linkedType: 'reimbursement',
      linkedId: id,
      existingEntryId: prior.linkedEntryId,
      shouldExist: status === '已打款',
      date: data.paidDate,
      customer: `报销-${data.applicant}（${data.category}）`,
      category: '报销',
      accountName: data.account,
      amountCents: data.amountCents,
      note: ledgerDesc,
      customerId: data.customerId,
    });

    const result = sql.prepare('UPDATE finance_reimbursements SET payload=?,updated_at=?,updated_by=?,revision=revision+1 WHERE id=? AND revision=?')
      .run(JSON.stringify(data), now, account.name, id, Number.isSafeInteger(input.revision) ? input.revision : -1);
    if (!result.changes) fail('其他成员已修改，请刷新后核对', 409);

    if (data.linkedBatchId) {
      syncLinkedBatchActorFee(sql, data.linkedBatchId, {paid: status === '已打款', amountCents: data.amountCents, reimbId: id});
    }

    const changes = diffFields(prior, data, REIMBURSE_DIFF_FIELDS);
    if (changes.length) {
      writeAudit(sql, account, {
        module: 'reimbursement',
        action: prior.status !== data.status && data.status === '已打款' ? 'mark_paid' : 'update',
        targetId: id,
        targetSummary: `${data.date} · ${data.applicant} · ${fmtCents(data.amountCents)}`,
        changes,
      });
    }
    sql.exec('COMMIT');
    if (prior.status !== status && (status === '已打款' || status === '已驳回')) {
      try {
        const st = snapshot(DB).state;
        const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account, st);
        const recips = new Set();
        const applicantPid = matchPersonIdByName(st, data.applicant);
        if (applicantPid) recips.add('person:' + applicantPid);
        if (data.linkedBatchId) {
          const b = (st.batches || []).find(x => x.id === data.linkedBatchId);
          if (b?.shootOwner) recips.add('person:' + b.shootOwner);
        }
        emitNotifications(DB, [...recips].map(rk => ({
          recipientKey: rk,
          dedupeKey: `reimb_status:${id}:${status}:${rk}`,
          category: 'review',
          level: status === '已驳回' ? 'urgent' : 'ok',
          actorId: actorPersonId,
          actorName,
          clientId: data.customerId || '',
          clientName: data.customerName || '',
          title: status === '已打款' ? `💰 报销已打款 · ${data.title}` : `⚠️ 报销被驳回 · ${data.title}`,
          body: status === '已打款'
            ? `已打款 ${fmtCents(data.amountCents)}（${data.paidDate || ''}）`
            : clean(data.note || '请核对凭证或事由后重新提交', 200),
          targetType: 'my_perf',
          targetId: id,
        })), {excludePersonId: actorPersonId, excludeUsername: actorUsername});
      } catch {}
    }
    return {id, revision: input.revision + 1, linkedEntryId: data.linkedEntryId};
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}

function addCustomCategory(DB, input, account) {
  const kind = input.kind === 'fixed' ? 'fixed' : input.kind === 'reimbursement' ? 'reimbursement' : '';
  const name = clean(input.name, 40);
  if (!kind || !name) fail('类目类型或名称无效');
  const existing = listCategories(DB.sql);
  if (existing[kind].includes(name)) fail('该类目已存在');
  const id = randomUUID();
  const now = new Date().toISOString();
  DB.sql.exec('BEGIN IMMEDIATE');
  try {
    DB.sql.prepare('INSERT INTO finance_custom_categories(id,kind,name,created_at,created_by) VALUES(?,?,?,?,?)')
      .run(id, kind, name, now, account.name);
    writeAudit(DB.sql, account, {
      module: kind === 'fixed' ? 'fixed' : 'reimbursement',
      action: 'add_category',
      targetId: id,
      targetSummary: `新增${kind === 'fixed' ? '固定支出' : '报销'}类目「${name}」`,
      changes: [{field: 'category', label: '新类目', before: '—', after: name}],
    });
    DB.sql.exec('COMMIT');
  } catch (error) { DB.sql.exec('ROLLBACK'); throw error; }
  return {categories: listCategories(DB.sql)};
}

function queryAuditLogs(sql, url) {
  const from = clean(url.searchParams.get('from') || '', 10);
  const to = clean(url.searchParams.get('to') || '', 10);
  const actor = clean(url.searchParams.get('actor') || '', 60);
  const module = clean(url.searchParams.get('module') || '', 40);
  const action = clean(url.searchParams.get('action') || '', 40);
  const targetId = clean(url.searchParams.get('targetId') || '', 120);
  const q = clean(url.searchParams.get('q') || '', 100).toLowerCase();
  const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 250) || 250));

  const all = sql.prepare('SELECT * FROM finance_audit_logs ORDER BY created_at DESC LIMIT 2000').all();
  const actors = [...new Set(all.map(r => r.actor_name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const filtered = [];
  for (const r of all) {
    const day = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(r.created_at));
    if (from && day < from) continue;
    if (to && day > to) continue;
    if (actor && r.actor_name !== actor) continue;
    if (module && r.module !== module) continue;
    if (action && r.action !== action) continue;
    if (targetId && r.target_id !== targetId) continue;
    if (q) {
      const hay = `${r.actor_name} ${r.target_summary} ${r.changes_json}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    filtered.push({
      id: r.id,
      createdAt: r.created_at,
      actorUsername: r.actor_username,
      actorName: r.actor_name,
      module: r.module,
      action: r.action,
      targetId: r.target_id,
      targetSummary: r.target_summary,
      changes: JSON.parse(r.changes_json || '[]'),
    });
    if (filtered.length >= limit) break;
  }
  return {logs: filtered, actors};
}

function detectAttachmentType(bytes) {
  const img = imageContentType(bytes);
  if (img) return img;
  if (bytes.length >= 5 && [37, 80, 68, 70, 45].every((b, i) => bytes[i] === b)) return 'application/pdf';
  return '';
}

async function handleAttachmentUpload(req, url, attachmentDir, account) {
  if (!attachmentDir) fail('附件存储未配置', 503);
  if (req.headers.origin !== url.origin || req.headers['x-yhwork-finance'] !== '1') {
    fail('请从财务流水页面上传凭证', 403);
  }
  const bytes = await readRawBody(req, MAX_ATTACHMENT_BYTES);
  if (!bytes.length) fail('上传文件为空', 400);
  const mime = detectAttachmentType(bytes);
  if (!mime || mime !== req.headers['content-type']) {
    fail('凭证仅支持 PNG、JPG、WebP 图片或 PDF 文件', 415);
  }
  const id = randomUUID();
  mkdirSync(attachmentDir, {recursive: true, mode: 0o700});
  writeFileSync(join(attachmentDir, id), bytes, {flag: 'wx', mode: 0o600});
  writeFileSync(join(attachmentDir, id + '.mime'), mime, {flag: 'wx', mode: 0o600});
  return json({id, mime}, 201);
}

function handleAttachmentDownload(url, attachmentDir) {
  if (!attachmentDir) fail('附件存储未配置', 503);
  const id = url.searchParams.get('id') || '';
  if (!VALID_UUID.test(id)) fail('凭证不存在', 404);
  const filePath = join(attachmentDir, id);
  const mimePath = join(attachmentDir, id + '.mime');
  if (!existsSync(filePath)) fail('凭证不存在', 404);
  const bytes = readFileSync(filePath);
  const mime = existsSync(mimePath) ? readFileSync(mimePath, 'utf8').trim() : detectAttachmentType(bytes);
  if (!mime) fail('凭证格式不可识别', 404);
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    },
  });
}

export function saveFinanceBackup(DB, directory) {
  const file = join(directory, 'finance-' + new Date().toISOString().slice(0, 10) + '.json');
  if (existsSync(file)) return;
  const records = parseTableRows(DB.sql, 'finance_entries');
  if (!records.length) return;
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const payload = {
    entries: records,
    fixedTemplates: parseTableRows(DB.sql, 'finance_fixed_templates'),
    fixedExpenses: parseTableRows(DB.sql, 'finance_fixed_expenses'),
    reimbursements: parseTableRows(DB.sql, 'finance_reimbursements'),
    salesDeals: DB.sql.prepare('SELECT * FROM sales_deals').all(),
    commissionCycles: DB.sql.prepare('SELECT * FROM finance_commission_cycles').all(),
    commissionAdjustments: DB.sql.prepare('SELECT * FROM finance_commission_adjustments').all(),
    commissionLocks: DB.sql.prepare('SELECT month,locked_at,locked_by FROM finance_commission_locks').all(),
    auditLogs: DB.sql.prepare('SELECT * FROM finance_audit_logs ORDER BY created_at DESC LIMIT 5000').all(),
  };
  writeFileSync(file, JSON.stringify(payload), {flag: 'wx', mode: 0o600});
}

async function verifyAccountPassword(sql, username, pwd) {
  const row = sql.prepare('SELECT password_hash FROM finance_accounts WHERE username=?').get(username);
  if (!row) return false;
  const [salt, expected] = String(row.password_hash || '').split(':');
  if (!salt || !expected) return false;
  const digest = await derive(pwd, salt, 32);
  return timingSafeEqual(digest, Buffer.from(expected, 'hex'));
}

function updateAccountPasswordHash(sql, username, newPwd) {
  const salt = randomBytes(16).toString('hex');
  const digest = scryptSync(newPwd, salt, 32).toString('hex');
  sql.prepare('UPDATE finance_accounts SET password_hash=? WHERE username=?').run(salt + ':' + digest, username);
}

export async function serveAuth(req, url, DB) {
  const path = url.pathname;
  const sql = DB.sql;
  try {
    if (path === '/api/auth/me' && req.method === 'GET') {
      const account = session(req, url, sql);
      if (account) {
        return json({
          authenticated: true,
          authRequired: true,
          account: {username: account.username, name: account.name, role: account.role, personId: account.personId || ''},
        }, 200, maybeRefreshSession(url, sql, account));
      }
      if (hasFinanceAccounts(DB)) {
        return json({authenticated: false, authRequired: true, error: '请先登录个人账号'}, 401);
      }
      return json({authenticated: false, authRequired: false, account: null}, 200);
    }

    if (path === '/api/auth/login' && req.method === 'POST') {
      return await login(req, url, sql);
    }

    if (path === '/api/auth/logout' && req.method === 'POST') {
      await body(req, url);
      const account = session(req, url, sql);
      if (account) sql.prepare('DELETE FROM finance_sessions WHERE token_hash=?').run(account.tokenHash);
      return json({ok: true}, 200, {'Set-Cookie': cookie(url, '', 0)});
    }

    if (path === '/api/auth/password' && req.method === 'POST') {
      const account = session(req, url, sql);
      if (!account) return json({error: '请先登录个人账号'}, 401);
      const input = await body(req, url);
      const oldPwd = String(input.currentPassword || '');
      const newPwd = String(input.newPassword || '');
      if (!oldPwd || newPwd.length < 8 || newPwd.length > 128) fail('新密码须为 8 至 128 个字符');
      const ok = await verifyAccountPassword(sql, account.username, oldPwd);
      if (!ok) fail('当前密码不正确', 401);
      updateAccountPasswordHash(sql, account.username, newPwd);
      return json({updated: true});
    }

    return json({error: '此操作不可用'}, 404);
  } catch (error) {
    return json({error: error.status ? error.message : '暂时无法完成认证操作，请稍后重试'}, error.status || 500);
  }
}

export async function serveMyAuth(req, url, DB) {
  const sql = DB.sql;
  try {
    const account = session(req, url, sql);
    if (!account) return json({error: '请使用员工或财务账号登录'}, 401);
    const response = await serveMyPerformance(req, url, DB, account, {
      body,
      verifyPassword: (username, pwd) => verifyAccountPassword(sql, username, pwd),
      updateAccountPassword: (username, newPwd) => updateAccountPasswordHash(sql, username, newPwd),
    });
    if (url.pathname === '/api/my/performance' && req.method === 'GET' && response.status === 200) {
      const refreshHeaders = maybeRefreshSession(url, sql, account);
      if (refreshHeaders['Set-Cookie']) {
        const headers = new Headers(response.headers);
        headers.set('Set-Cookie', refreshHeaders['Set-Cookie']);
        return new Response(response.body, {status: response.status, headers});
      }
    }
    return response;
  } catch (error) {
    return json({error: error.status ? error.message : '暂时无法读取个人业绩，请稍后重试'}, error.status || 500);
  }
}

export async function serveFinance(req, url, DB, {attachmentDir = null} = {}) {
  const path = url.pathname;
  const sql = DB.sql;
  try {
    if (path === '/api/finance/login' && req.method === 'POST') return await login(req, url, sql);
    const account = session(req, url, sql);
    if (!account) return json({error: '请使用独立财务账号登录'}, 401);
    if (account.role === 'staff' && path !== '/api/finance/logout') {
      return json({error: '该账号仅限查看个人业绩', redirect: '/my/'}, 403);
    }

    if (path === '/api/finance' && req.method === 'GET') {
      const allEntries = parseTableRows(sql, 'finance_entries').map(stripLegacySettlementNote);
      const entries = allEntries.filter(e => !e.deletedAt);
      const trashCount = allEntries.length - entries.length;
      const headers = maybeRefreshSession(url, sql, account);
      return json({
        account: {name: account.name, role: account.role, personId: account.personId || ''},
        entries,
        accountBalances: computeAccountBalances(entries),
        trashCount,
        fixedTemplates: parseTableRows(sql, 'finance_fixed_templates').filter(t => !t.deletedAt),
        fixedExpenses: parseTableRows(sql, 'finance_fixed_expenses').filter(e => !e.deletedAt),
        reimbursements: parseTableRows(sql, 'finance_reimbursements').filter(r => !r.deletedAt),
        categories: listCategories(sql),
        customers: customers(DB),
      }, 200, headers);
    }

    if (path === '/api/finance/trash' && req.method === 'GET') {
      const entries = parseTableRows(sql, 'finance_entries').filter(e => e.deletedAt).map(stripLegacySettlementNote);
      return json({entries});
    }

    if (path === '/api/finance/audit' && req.method === 'GET') {
      return json(queryAuditLogs(sql, url));
    }

    if (path === '/api/finance/attachments' && req.method === 'GET') {
      return handleAttachmentDownload(url, attachmentDir);
    }

    if (path === '/api/finance/logout' && req.method === 'POST') {
      await body(req, url);
      sql.prepare('DELETE FROM finance_sessions WHERE token_hash=?').run(account.tokenHash);
      return json({}, 200, {'Set-Cookie': cookie(url, '', 0)});
    }

    const requireEditor = () => {
      if (account.role !== 'editor') fail('此账号只有查看权限', 403);
    };

    if (path === '/api/finance/entry' && req.method === 'POST') {
      requireEditor();
      return json(saveEntry(DB, await body(req, url), account));
    }
    if (path === '/api/finance/entry/status' && req.method === 'POST') {
      requireEditor();
      return json(toggleEntryStatus(DB, await body(req, url), account));
    }
    if (path === '/api/finance/entry/settlement' && req.method === 'POST') {
      requireEditor();
      return json(toggleEntrySettlement(DB, await body(req, url), account));
    }
    if (path === '/api/finance/entries/batch-status' && req.method === 'POST') {
      requireEditor();
      return json(batchUpdateStatus(DB, await body(req, url), account));
    }
    if (path === '/api/finance/entries/batch-delete' && req.method === 'POST') {
      requireEditor();
      return json(batchDeleteEntries(DB, await body(req, url), account));
    }
    if (path === '/api/finance/entries/restore' && req.method === 'POST') {
      requireEditor();
      return json(restoreEntries(DB, await body(req, url), account));
    }
    if (path === '/api/finance/entries/purge' && req.method === 'POST') {
      requireEditor();
      return json(purgeEntries(DB, await body(req, url), account));
    }
    if (path === '/api/finance/entries/reorder' && req.method === 'POST') {
      requireEditor();
      return json(reorderEntries(DB, await body(req, url, 1024 * 1024), account));
    }
    if (path === '/api/finance/import' && req.method === 'POST') {
      requireEditor();
      return json(importFromWeb(DB, await body(req, url, MAX_IMPORT_JSON_BODY), account));
    }
    if (path === '/api/finance/fixed-template' && req.method === 'POST') {
      requireEditor();
      return json(saveFixedTemplate(DB, await body(req, url), account));
    }
    if (path === '/api/finance/fixed-expense' && req.method === 'POST') {
      requireEditor();
      return json(saveFixedExpense(DB, await body(req, url), account));
    }
    if (path === '/api/finance/fixed-expense/generate' && req.method === 'POST') {
      requireEditor();
      return json(generateMonthlyFixedExpenses(DB, await body(req, url), account));
    }
    if (path === '/api/finance/reimbursement' && req.method === 'POST') {
      requireEditor();
      return json(saveReimbursement(DB, await body(req, url), account));
    }
    if (path === '/api/finance/category' && req.method === 'POST') {
      requireEditor();
      return json(addCustomCategory(DB, await body(req, url), account));
    }
    if (path === '/api/finance/attachments' && req.method === 'POST') {
      requireEditor();
      return await handleAttachmentUpload(req, url, attachmentDir, account);
    }
    if (path === '/api/finance/commission' || path.startsWith('/api/finance/commission/') ||
        path === '/api/finance/deal/verify' || path === '/api/finance/deal/create' || path === '/api/finance/accounts') {
      return await serveCommissionAdmin(req, url, DB, account, {body, writeAudit, setFinanceAccount});
    }

    return json({error: '此操作不可用'}, 404);
  } catch (error) {
    return json({error: error.status ? error.message : '暂时无法完成操作，请稍后重试'}, error.status || 500);
  }
}
