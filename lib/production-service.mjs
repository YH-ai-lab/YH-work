import {randomUUID} from 'node:crypto';
import {snapshot} from '../database.mjs';
import {
  DEFAULT_COMMISSION_RULES,
  getEffectiveRules,
  roundPoints,
  shanghaiToday,
} from './commission-service.mjs';
import {emitNotifications, resolveActorIdentity, resolveEditorRecipientKeys} from './notification-service.mjs';
import {parseCsvBuffer, parseXlsxBuffer} from './finance-import.mjs';
import {isManagedServiceClient} from './client-lifecycle.mjs';
import {mutateWorkspaceSync, readWorkspaceSync} from './state-service.mjs';

const MAX_JSON_BODY = 512 * 1024;
const VALID_DATE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const VALID_STATUSES = ['文案定稿', '制作中', '待核对', '已确认', '已驳回'];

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

function canReviewProduction(account, peopleMap) {
  if (!account || account.role === 'editor') return true;
  if (account.role === 'viewer' || !account.personId) return false;
  const person = peopleMap.get(account.personId);
  return Boolean(person && String(person.role || '').includes('运营'));
}

async function readJsonBody(req, url, maxBytes = MAX_JSON_BODY) {
  const editHdr = req.headers['x-yhwork-edit'];
  const finHdr = req.headers['x-yhwork-finance'];
  if (req.headers.origin !== url.origin ||
      (editHdr !== 'public-workspace' && finHdr !== '1') ||
      req.headers['content-type']?.split(';')[0] !== 'application/json') {
    fail('请从工作台或财务页面提交', 403);
  }
  if (Number(req.headers['content-length']) > maxBytes) fail('提交内容过长', 413);
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length <= maxBytes) chunks.push(chunk);
  }
  if (length > maxBytes) fail('提交内容过长', 413);
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks));
  } catch {
    fail('提交格式无效');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('提交格式无效');
  return input;
}

function defaultPeriod(client) {
  return {
    fee: Number(client?.price || 0),
    received: 0,
    recharge: 0,
    spend: 0,
    inquiries: 0,
    leads: 0,
    renewal: '待沟通',
    note: '',
    hasReport: false,
    deliveredCount: 0,
    tasks: ['剧本', '拍摄', '剪辑', '发布', '投放'].map(() => ({owner: '', status: '进行中'})),
  };
}

function applyDeliveryDelta(sql, deltas) {
  const nonZero = [...deltas.entries()].filter(([, d]) => d !== 0);
  if (!nonZero.length) return;
  mutateWorkspaceSync(sql, st => {
    st.periods ??= {};
    const changedPaths = [];
    for (const [key, delta] of nonZero) {
      const [clientId] = key.split(':');
      const c = (st.clients || []).find(x => x.id === clientId && !x.deletedAt);
      if (!c) continue;
      const p = st.periods[key] || defaultPeriod(c);
      if (!Array.isArray(p.tasks) || p.tasks.length !== 5) p.tasks = defaultPeriod(c).tasks;
      const nextCount = Math.max(0, Math.round(Number(p.deliveredCount || 0) + delta));
      if (p.deliveredCount !== nextCount) {
        p.deliveredCount = nextCount;
        st.periods[key] = p;
        changedPaths.push(['periods', key, 'deliveredCount']);
      }
    }
    if (!changedPaths.length) return false;
    return {changedPaths};
  });
}

function deliveryContribution(row) {
  if (!row || row.status !== '已确认' || Number(row.counts_delivery) !== 1 || !row.client_id) return null;
  const qty = Number(row.quantity || 0);
  if (!Number.isFinite(qty) || qty <= 0) return null;
  return {key: `${row.client_id}:${row.month}`, qty};
}

function computeDeliveryDeltas(oldRow, newRow) {
  const deltas = new Map();
  const prev = deliveryContribution(oldRow);
  const next = deliveryContribution(newRow);
  if (prev) deltas.set(prev.key, (deltas.get(prev.key) || 0) - prev.qty);
  if (next) deltas.set(next.key, (deltas.get(next.key) || 0) + next.qty);
  return deltas;
}

function mergeDeltas(target, additions) {
  for (const [k, v] of additions.entries()) {
    target.set(k, (target.get(k) || 0) + v);
  }
}

function mapLogRow(row, peopleMap, clientsMap) {
  const editor = row.editor_id ? peopleMap.get(row.editor_id) : null;
  const client = row.client_id ? clientsMap.get(row.client_id) : null;
  return {
    id: row.id,
    workDate: row.work_date,
    month: row.month,
    editorId: row.editor_id || '',
    editorName: editor?.name || (row.editor_id ? row.editor_id : '待认领'),
    clientId: row.client_id || '',
    clientName: client?.name || '',
    scriptId: row.script_id || '',
    projectName: row.project_name,
    taskType: row.task_type,
    quantity: Number(row.quantity || 0),
    weight: Number(row.weight || 0),
    points: roundPoints(row.points),
    countsDelivery: Boolean(row.counts_delivery),
    status: row.status,
    note: row.note || '',
    reviewNote: row.review_note || '',
    reviewedBy: row.reviewed_by || '',
    reviewedAt: row.reviewed_at || '',
    batchLabel: row.batch_label || '',
    seqNo: Number(row.seq_no || 0),
    format: row.format || '',
    scene: row.scene || '',
    scriptTitle: row.script_title || '',
    subtitleText: row.subtitle_text || '',
    scriptBody: row.script_body || '',
    actionNotes: row.action_notes || '',
    footageCode: row.footage_code || '',
    refUrl: row.ref_url || '',
    scriptAuthor: row.script_author || '',
    sourceMode: row.source_mode || 'direct',
    deliverableUrl: row.deliverable_url || '',
    isCompleted: Boolean(row.is_completed),
    createdBy: row.created_by || '',
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || '',
  };
}

export function inferMaterialTypeConfig(rawType, projectName = '') {
  const s = String(rawType || '').replace(/\s+/g, '').trim();
  const p = String(projectName || '').replace(/\s+/g, '').trim();
  if (!s) return {weight: 0, countsDelivery: 0};
  const combined = `${s}|${p}`;
  if (/切片|加字幕|水印/.test(s)) return {weight: 0.15, countsDelivery: 0};
  if (/小贴片/.test(s)) return {weight: 0.7, countsDelivery: 0};
  if (/直播贴片/.test(s)) return {weight: 1.0, countsDelivery: 0};
  if (/上下页|上页设计|价目表|设计/.test(s) || (/贴片/.test(s) && !/直播贴片/.test(s))) {
    return {weight: 1.4, countsDelivery: 0};
  }
  if (/情景剧/.test(s)) return {weight: 1.5, countsDelivery: 1};
  if (/图文/.test(combined)) return {weight: 1.4, countsDelivery: 1};
  if (/裂变|套模板|一套五/.test(s)) return {weight: 1.3, countsDelivery: 1};
  if ((/ai|数字人/i.test(s) && /口播|混剪/.test(s)) || /口播混剪|混剪口播|穿插空镜|文案混剪/.test(s)) {
    return {weight: 1.2, countsDelivery: 1};
  }
  if (/口播|长（|长视频/.test(s)) return {weight: 1.4, countsDelivery: 1};
  if (/混剪|大字报|空镜|视频号|短（|短视频/.test(s)) return {weight: 1.0, countsDelivery: 1};
  return {weight: 1.0, countsDelivery: 1};
}

export function matchClientIdByProject(projectName, clients) {
  const raw = String(projectName || '').trim();
  if (!raw || !Array.isArray(clients) || !clients.length) return '';
  const active = clients.filter(c => c && !c.deletedAt && c.name);
  const norm = s => String(s)
    .replace(/全屋定制|全屋|窗帘|优品|家具|家居|暖炉|学校|公司|直播贴片|贴片|价目表|小红书|混剪|B端口|B端|（.*?）|\(.*?\)/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
  const key = norm(raw);
  if (!key) return '';
  const exact = active.find(c => c.name.trim().toLowerCase() === raw.toLowerCase());
  if (exact) return exact.id;
  const hits = active.filter(c => {
    const cn = norm(c.name);
    if (!cn) return false;
    return c.name.toLowerCase().includes(key) || (cn.length >= 2 && key.includes(cn));
  });
  return hits.length === 1 ? hits[0].id : '';
}

function resolveTaskConfig(rules, taskType, inputWeight, inputCountsDelivery, isAdmin) {
  const types = rules?.editorTaskTypes || DEFAULT_COMMISSION_RULES.editorTaskTypes;
  const matched = types.find(t => t.name === taskType);
  let weight = matched ? Number(matched.weight) : Number(inputWeight);
  if (isAdmin && inputWeight !== undefined && inputWeight !== '' && Number.isFinite(Number(inputWeight)) && Number(inputWeight) >= 0) {
    weight = Number(inputWeight);
  }
  if (!Number.isFinite(weight) || weight <= 0 || weight > 10) {
    fail('请选择有效工种或填写 0~10 之间的有效系数');
  }
  let countsDelivery = matched ? Boolean(matched.countsDelivery) : true;
  if (inputCountsDelivery !== undefined) countsDelivery = Boolean(inputCountsDelivery);
  return {
    weight: Math.round(weight * 1000) / 1000,
    countsDelivery: countsDelivery ? 1 : 0,
  };
}

function isMonthLocked(sql, month) {
  return Boolean(sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(month));
}

function computeClientCycleStats(sql, state) {
  const scripts = sql.prepare('SELECT id, client_id, cycle_no, disabled FROM workspace_scripts').all();
  const confirmedLogs = sql.prepare(
    "SELECT client_id, script_id, quantity, work_date FROM workspace_production_logs WHERE status='已确认' AND counts_delivery=1 AND client_id<>''"
  ).all();
  const stats = {};
  const scriptsByClientCycle = new Map();
  for (const s of scripts) {
    const key = `${s.client_id}:${Number(s.cycle_no ?? 1)}`;
    if (!scriptsByClientCycle.has(key)) scriptsByClientCycle.set(key, []);
    scriptsByClientCycle.get(key).push(s);
  }
  const logsByClient = new Map();
  for (const l of confirmedLogs) {
    if (!logsByClient.has(l.client_id)) logsByClient.set(l.client_id, []);
    logsByClient.get(l.client_id).push(l);
  }
  for (const c of state.clients || []) {
    if (!c || c.deletedAt) continue;
    const cycleNo = Number(c.cycleNo || 1);
    const list = scriptsByClientCycle.get(`${c.id}:${cycleNo}`) || [];
    const activeScripts = list.filter(s => !s.disabled);
    const cycleScriptIds = new Set(list.map(s => s.id));
    const lastClosed = Array.isArray(c.cycleHistory) && c.cycleHistory.length
      ? String(c.cycleHistory[c.cycleHistory.length - 1]?.closedAt || '').slice(0, 10)
      : '';
    let delivered = 0;
    for (const l of logsByClient.get(c.id) || []) {
      if (l.script_id) {
        if (cycleScriptIds.has(l.script_id)) delivered += Number(l.quantity || 0);
      } else if (!lastClosed || l.work_date >= lastClosed) {
        delivered += Number(l.quantity || 0);
      }
    }
    stats[c.id] = {
      cycleNo,
      totalScripts: activeScripts.length,
      delivered: Math.round(delivered * 100) / 100,
    };
  }
  return stats;
}

export async function serveProduction(req, url, DB, account, {writeAudit} = {}) {
  const path = url.pathname;
  const sql = DB.sql;
  const isAdmin = !account || account.role === 'editor';

  if (path === '/api/production/scripts' && req.method === 'GET') {
    const {state} = snapshot(DB);
    const today = shanghaiToday();
    const rules = getEffectiveRules(sql, today.slice(0, 7));
    const people = (state.people || []).filter(p => p && !p.deletedAt);
    const clients = (state.clients || []).filter(c => c && !c.deletedAt);
    const peopleMap = new Map(people.map(p => [p.id, p]));
    const clientsMap = new Map(clients.map(c => [c.id, c]));

    const summaryOnly = url.searchParams.get('summaryOnly') === '1';
    const idFilter = clean(url.searchParams.get('id') || '', 120);
    const clientFilter = clean(url.searchParams.get('clientId') || '', 100);
    const projectFilter = clean(url.searchParams.get('projectName') || '', 120);
    const hotOnly = url.searchParams.get('hotOnly') === '1';
    const qSearch = clean(url.searchParams.get('q') || '', 120);
    const rawLimit = Number(url.searchParams.get('limit') || 0);
    const limit = rawLimit > 0 ? Math.min(200, Math.max(1, Math.trunc(rawLimit))) : 0;
    const offset = Math.max(0, Math.trunc(Number(url.searchParams.get('offset') || 0)));

    const allMeta = sql.prepare('SELECT client_id, project_name, cycle_no, is_hot, disabled FROM workspace_scripts').all();
    const folderRows = sql.prepare('SELECT * FROM workspace_script_folders ORDER BY sort_order ASC, created_at ASC').all();
    const folderByClient = new Map();
    const customFolders = [];
    for (const f of folderRows) {
      if (f.client_id) folderByClient.set(f.client_id, f);
      else if (!f.hidden) customFolders.push(f);
    }

    const groupMap = new Map();
    let hotCount = 0;
    for (const r of allMeta) {
      if (r.is_hot && !r.disabled) hotCount += 1;
      const cid = r.client_id || '';
      const cli = cid ? clientsMap.get(cid) : null;
      const fMeta = cid ? folderByClient.get(cid) : null;
      const pname = fMeta?.name || cli?.name || r.project_name || '未命名项目';
      const key = cid ? `c:${cid}` : `p:${pname}`;
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          clientId: cid,
          projectName: pname,
          totalCount: 0,
          cycleCount: 0,
          historyCount: 0,
          cycleNo: Number(cli?.cycleNo ?? 1),
        });
      }
      const g = groupMap.get(key);
      if (!r.disabled) {
        g.totalCount += 1;
        const cno = Number(r.cycle_no ?? 1);
        if (cno === 0) g.historyCount += 1;
        else if (cno === g.cycleNo) g.cycleCount += 1;
      }
    }
    const projectGroups = [...groupMap.values()].sort((a, b) => b.totalCount - a.totalCount || a.projectName.localeCompare(b.projectName, 'zh-CN'));

    const folders = [];
    const seenKeys = new Set();
    const hiddenClients = [];
    for (const c of clients) {
      const fMeta = folderByClient.get(c.id);
      if (fMeta?.hidden) {
        hiddenClients.push({clientId: c.id, name: fMeta.name || c.name, industry: c.industry || ''});
        continue;
      }
      const g = groupMap.get(`c:${c.id}`);
      const isActive = isManagedServiceClient(c);
      if (!isActive && !fMeta && (!g || g.totalCount === 0)) continue;
      const folderName = fMeta?.name || c.name;
      folders.push({
        key: c.id,
        clientId: c.id,
        name: folderName,
        kind: isActive ? 'active' : 'crm',
        industry: c.industry || '',
        totalCount: g?.totalCount || 0,
        canRename: true,
        canDelete: true,
      });
      seenKeys.add(`c:${c.id}`);
    }
    for (const f of customFolders) {
      const k = `p:${f.name}`;
      const g = groupMap.get(k);
      folders.push({
        key: 'project:' + f.name,
        clientId: '',
        name: f.name,
        kind: 'custom',
        industry: '',
        totalCount: g?.totalCount || 0,
        canRename: true,
        canDelete: true,
      });
      seenKeys.add(k);
    }
    for (const g of projectGroups) {
      const k = g.clientId ? `c:${g.clientId}` : `p:${g.projectName}`;
      if (seenKeys.has(k)) continue;
      if (g.clientId && folderByClient.get(g.clientId)?.hidden) continue;
      folders.push({
        key: g.clientId || ('project:' + g.projectName),
        clientId: g.clientId || '',
        name: g.projectName,
        kind: g.clientId ? 'crm' : 'history',
        industry: g.clientId ? (clientsMap.get(g.clientId)?.industry || '') : '',
        totalCount: g.totalCount,
        canRename: true,
        canDelete: true,
      });
    }

    const basePayload = {
      today,
      canConfirm: canReviewProduction(account, peopleMap),
      clientCycleStats: computeClientCycleStats(sql, state),
      projectGroups,
      folders,
      hiddenClients,
      hotCount,
      rules: {
        editorPointsTarget: Number(rules.editorPointsTarget || DEFAULT_COMMISSION_RULES.editorPointsTarget),
        editorTargetBonusCents: Number(rules.editorTargetBonusCents || DEFAULT_COMMISSION_RULES.editorTargetBonusCents),
        editorTaskTypes: rules.editorTaskTypes || DEFAULT_COMMISSION_RULES.editorTaskTypes,
      },
      account: account ? {username: account.username, name: account.name, role: account.role, personId: account.personId || ''} : null,
      people: people.map(p => ({id: p.id, name: p.name, role: p.role})),
      clients: clients.map(c => ({id: c.id, name: c.name, stage: c.stage, industry: c.industry || '', cycleNo: Number(c.cycleNo || 1), opsOwner: c.opsOwner || ''})),
    };
    if (summaryOnly) return json({...basePayload, scripts: []});

    const clauses = ['1=1'];
    const params = [];
    if (idFilter) {
      clauses.push('id=?');
      params.push(idFilter);
    }
    if (clientFilter) {
      clauses.push('client_id=?');
      params.push(clientFilter);
    } else if (projectFilter) {
      clauses.push("client_id='' AND project_name=?");
      params.push(projectFilter);
    }
    if (hotOnly) clauses.push('is_hot=1');
    if (qSearch) {
      if (!clientFilter && !projectFilter && !idFilter) clauses.push('disabled=0');
      const tokens = qSearch.split(/\s+/).filter(Boolean).slice(0, 6);
      const ftsTokens = tokens.filter(t => Array.from(t).length >= 3);
      const shortTokens = tokens.filter(t => Array.from(t).length < 3);
      if (ftsTokens.length) {
        clauses.push('rowid IN (SELECT rowid FROM workspace_scripts_fts WHERE workspace_scripts_fts MATCH ?)');
        params.push(ftsTokens.map(t => '"' + t.replace(/"/g, '""') + '"').join(' AND '));
      }
      for (const st of shortTokens) {
        const pat = '%' + st.replace(/[\\%_]/g, '\\$&') + '%';
        clauses.push("(project_name LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR subtitle_text LIKE ? ESCAPE '\\' OR script_body LIKE ? ESCAPE '\\' OR action_notes LIKE ? ESCAPE '\\' OR footage_code LIKE ? ESCAPE '\\')");
        params.push(pat, pat, pat, pat, pat, pat, pat);
      }
    }

    const whereSql = clauses.join(' AND ');
    let totalMatched = 0;
    let scriptRows;
    if (limit > 0) {
      totalMatched = Number(sql.prepare(`SELECT COUNT(*) AS c FROM workspace_scripts WHERE ${whereSql}`).get(...params)?.c || 0);
      scriptRows = sql.prepare(
        `SELECT * FROM workspace_scripts WHERE ${whereSql} ORDER BY updated_at DESC, cycle_no DESC, seq_no ASC LIMIT ? OFFSET ?`
      ).all(...params, limit, offset);
    } else {
      scriptRows = sql.prepare(
        `SELECT * FROM workspace_scripts WHERE ${whereSql} ORDER BY cycle_no DESC, seq_no ASC, created_at DESC`
      ).all(...params);
      totalMatched = scriptRows.length;
    }
    let deliveryRows = [];
    if (scriptRows.length > 0 && scriptRows.length <= 200) {
      const ph = scriptRows.map(() => '?').join(',');
      deliveryRows = sql.prepare(
        `SELECT * FROM workspace_production_logs WHERE script_id IN (${ph}) ORDER BY work_date DESC, created_at DESC`
      ).all(...scriptRows.map(r => r.id));
    } else if (scriptRows.length > 200) {
      deliveryRows = sql.prepare(
        "SELECT * FROM workspace_production_logs WHERE script_id<>'' ORDER BY work_date DESC, created_at DESC"
      ).all();
    }
    const delivByScript = new Map();
    for (const d of deliveryRows) {
      if (!delivByScript.has(d.script_id)) delivByScript.set(d.script_id, []);
      delivByScript.get(d.script_id).push(mapLogRow(d, peopleMap, clientsMap));
    }

    const scripts = scriptRows.map(s => {
      const deliveries = (delivByScript.get(s.id) || []).filter(d => d.status !== '已驳回');
      const confirmedCount = Math.round(deliveries.filter(d => d.status === '已确认').reduce((sum, d) => sum + d.quantity, 0) * 100) / 100;
      const pendingCount = Math.round(deliveries.filter(d => d.status === '待核对').reduce((sum, d) => sum + d.quantity, 0) * 100) / 100;
      const cli = clientsMap.get(s.client_id);
      return {
        id: s.id,
        clientId: s.client_id,
        clientName: cli?.name || s.project_name || '',
        industry: cli?.industry || '',
        projectName: s.project_name || cli?.name || '',
        cycleNo: Number(s.cycle_no ?? 1),
        batchLabel: s.batch_label || '',
        seqNo: Number(s.seq_no || 0),
        title: s.title,
        taskType: s.task_type || '真人口播',
        tags: s.tags || '',
        shootStatus: s.shoot_status || '待拍',
        footageCode: s.footage_code || '',
        subtitleText: s.subtitle_text || '',
        scriptBody: s.script_body || '',
        actionNotes: s.action_notes || '',
        isHot: Boolean(s.is_hot),
        isEdited: Boolean(s.is_edited),
        hotUrl: s.hot_url || '',
        disabled: Boolean(s.disabled),
        status: s.disabled ? '停用/不剪' : confirmedCount > 0 ? '已交付' : '待制作',
        confirmedCount,
        pendingCount,
        deliveries,
        createdBy: s.created_by || '',
        createdAt: s.created_at || '',
        updatedAt: s.updated_at || '',
      };
    });

    return json({...basePayload, scripts, totalMatched, limit, offset});
  }

  if (path === '/api/production/scripts' && req.method === 'POST') {
    if (account?.role === 'viewer') fail('只读账号不可操作文案库', 403);
    const input = await readJsonBody(req, url);
    const action = clean(String(input.action || 'save'), 40);
    const now = new Date().toISOString();
    const {state} = snapshot(DB);
    const people = (state.people || []).filter(p => p && !p.deletedAt);
    const clients = (state.clients || []).filter(c => c && !c.deletedAt);
    const peopleMap = new Map(people.map(p => [p.id, p]));
    const canReview = canReviewProduction(account, peopleMap);

    if (action === 'batch_create') {
      const items = Array.isArray(input.items) ? input.items : [];
      if (!items.length || items.length > 100) fail('每次批量导入须包含 1~100 条文案');
      const clientId = clean(String(input.clientId || ''), 100);
      const matchedClient = clientId ? clients.find(c => c.id === clientId) : null;
      if (clientId && !matchedClient) fail('所选 CRM 客户不存在或已删除');
      const projectName = clean(String(input.projectName || ''), 120) || matchedClient?.name || '';
      if (!projectName) fail('请选择关联客户或填写项目名称');
      const cycleNo = input.cycleNo !== undefined && input.cycleNo !== '' && Number.isSafeInteger(Number(input.cycleNo)) && Number(input.cycleNo) >= 0
        ? Number(input.cycleNo)
        : Number(matchedClient?.cycleNo || 1);
      const batchLabel = clean(String(input.batchLabel || ''), 80);
      const defaultType = clean(String(input.taskType || ''), 60) || '真人口播';
      const defaultTags = clean(String(input.tags || ''), 120);
      const defaultShoot = ['待拍', '已拍', '无需拍摄'].includes(input.shootStatus) ? input.shootStatus : '待拍';

      sql.exec('BEGIN IMMEDIATE');
      try {
        const baseSeqRow = clientId
          ? sql.prepare('SELECT COALESCE(MAX(seq_no),0) AS m FROM workspace_scripts WHERE client_id=? AND batch_label=? AND disabled=0').get(clientId, batchLabel)
          : sql.prepare("SELECT COALESCE(MAX(seq_no),0) AS m FROM workspace_scripts WHERE client_id='' AND project_name=? AND batch_label=? AND disabled=0").get(projectName, batchLabel);
        const baseSeq = Number(baseSeqRow?.m || 0);
        const stmt = sql.prepare(
          `INSERT INTO workspace_scripts(
            id,client_id,project_name,cycle_no,batch_label,seq_no,title,task_type,tags,shoot_status,footage_code,
            subtitle_text,script_body,action_notes,is_hot,hot_url,disabled,created_by,created_at,updated_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?)`
        );
        const ids = [];
        for (let i = 0; i < items.length; i += 1) {
          const it = items[i] || {};
          const body = clean(String(it.scriptBody || ''), 8000);
          const title = clean(String(it.title || it.scriptTitle || ''), 200) || (body ? body.split(/\r?\n/)[0].slice(0, 80) : '');
          if (!title && !body) fail(`第 ${i + 1} 条文案标题和正文不能同时为空`);
          const newId = randomUUID();
          const code = clean(String(it.footageCode || ''), 80);
          const shoot = ['待拍', '已拍', '无需拍摄'].includes(it.shootStatus) ? it.shootStatus : (code ? '已拍' : defaultShoot);
          const rawSeq = Number.isSafeInteger(Number(it.seqNo)) && Number(it.seqNo) > 0 ? Number(it.seqNo) : (i + 1);
          stmt.run(
            newId, clientId, projectName, cycleNo, batchLabel,
            baseSeq + rawSeq,
            title, clean(String(it.taskType || defaultType), 60) || defaultType,
            clean(String(it.tags || defaultTags), 120), shoot, code,
            clean(String(it.subtitleText || ''), 1000), body, clean(String(it.actionNotes || ''), 1000),
            it.isHot ? 1 : 0, clean(String(it.hotUrl || ''), 500),
            account?.name || '工作台', now, now
          );
          ids.push(newId);
        }
        sql.exec('COMMIT');
        return json({created: ids.length, ids}, 201);
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'update_meta') {
      const id = clean(String(input.id || ''), 120);
      if (!id) fail('缺少文案标识');
      const prior = sql.prepare('SELECT * FROM workspace_scripts WHERE id=?').get(id);
      if (!prior) fail('找不到该条文案', 404);
      const shootStatus = input.shootStatus !== undefined
        ? (['待拍', '已拍', '无需拍摄'].includes(input.shootStatus) ? input.shootStatus : prior.shoot_status)
        : prior.shoot_status;
      const footageCode = input.footageCode !== undefined ? clean(String(input.footageCode || ''), 80) : prior.footage_code;
      const isHot = input.isHot !== undefined ? (input.isHot ? 1 : 0) : prior.is_hot;
      const isEdited = input.isEdited !== undefined ? (input.isEdited ? 1 : 0) : Number(prior.is_edited || 0);
      const hotUrl = input.hotUrl !== undefined ? clean(String(input.hotUrl || ''), 500) : prior.hot_url;
      const disabled = input.disabled !== undefined ? (input.disabled ? 1 : 0) : prior.disabled;
      sql.prepare(
        'UPDATE workspace_scripts SET shoot_status=?, footage_code=?, is_hot=?, is_edited=?, hot_url=?, disabled=?, updated_at=? WHERE id=?'
      ).run(shootStatus, footageCode, isHot, isEdited, hotUrl, disabled, now, id);
      return json({id, isEdited: Boolean(isEdited), updated: true});
    }

    if (action === 'confirm_script_deliveries') {
      if (!canReview) fail('仅运营、财务或管理员可确认交付', 403);
      const id = clean(String(input.id || ''), 120);
      if (!id) fail('缺少文案标识');
      sql.exec('BEGIN IMMEDIATE');
      try {
        const pending = sql.prepare("SELECT * FROM workspace_production_logs WHERE script_id=? AND status='待核对'").all(id);
        for (const r of pending) {
          if (isMonthLocked(sql, r.month)) fail(`${r.month} 已锁账，不可确认`, 409);
        }
        const totalDeltas = new Map();
        for (const r of pending) {
          sql.prepare("UPDATE workspace_production_logs SET status='已确认', reviewed_by=?, reviewed_at=?, updated_at=? WHERE id=?")
            .run(account?.name || '运营', now, now, r.id);
          mergeDeltas(totalDeltas, computeDeliveryDeltas(r, {...r, status: '已确认'}));
        }
        applyDeliveryDelta(sql, totalDeltas);
        sql.exec('COMMIT');
        return json({id, confirmed: pending.length});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'delete') {
      const id = clean(String(input.id || ''), 120);
      if (!id) fail('缺少文案标识');
      sql.exec('BEGIN IMMEDIATE');
      try {
        sql.prepare("UPDATE workspace_production_logs SET script_id='' WHERE script_id=?").run(id);
        sql.prepare('DELETE FROM workspace_scripts WHERE id=?').run(id);
        sql.exec('COMMIT');
        return json({id, deleted: true});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'batch_delete') {
      const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(x => clean(String(x || ''), 120)).filter(Boolean))] : [];
      if (!ids.length || ids.length > 200) fail('请选择 1~200 条要删除的文案');
      sql.exec('BEGIN IMMEDIATE');
      try {
        const ph = ids.map(() => '?').join(',');
        sql.prepare(`UPDATE workspace_production_logs SET script_id='' WHERE script_id IN (${ph})`).run(...ids);
        const res = sql.prepare(`DELETE FROM workspace_scripts WHERE id IN (${ph})`).run(...ids);
        sql.exec('COMMIT');
        return json({deleted: Number(res.changes || 0)});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'batch_move') {
      const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(x => clean(String(x || ''), 120)).filter(Boolean))] : [];
      if (!ids.length || ids.length > 200) fail('请选择 1~200 条要移动的文案');
      const clientId = clean(String(input.clientId || ''), 100);
      const matchedClient = clientId ? clients.find(c => c.id === clientId) : null;
      if (clientId && !matchedClient) fail('目标客户不存在或已删除');
      const projectName = clean(String(input.projectName || ''), 120) || matchedClient?.name || '';
      if (!projectName) fail('请选择目标客户文件夹');
      sql.exec('BEGIN IMMEDIATE');
      try {
        const ph = ids.map(() => '?').join(',');
        const res = sql.prepare(`UPDATE workspace_scripts SET client_id=?, project_name=?, updated_at=? WHERE id IN (${ph})`)
          .run(clientId, projectName, now, ...ids);
        sql.exec('COMMIT');
        return json({moved: Number(res.changes || 0)});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'batch_set_month') {
      const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(x => clean(String(x || ''), 120)).filter(Boolean))] : [];
      if (!ids.length || ids.length > 200) fail('请选择 1~200 条要修改月份的文案');
      const batchLabel = clean(String(input.batchLabel || ''), 80);
      sql.exec('BEGIN IMMEDIATE');
      try {
        const ph = ids.map(() => '?').join(',');
        const res = sql.prepare(`UPDATE workspace_scripts SET batch_label=?, updated_at=? WHERE id IN (${ph})`)
          .run(batchLabel, now, ...ids);
        sql.exec('COMMIT');
        return json({updated: Number(res.changes || 0), batchLabel});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'folder_create') {
      const clientId = clean(String(input.clientId || ''), 100);
      const matchedClient = clientId ? clients.find(c => c.id === clientId) : null;
      if (clientId && !matchedClient) fail('所选 CRM 客户不存在或已删除');
      const name = clean(String(input.name || ''), 120) || matchedClient?.name || '';
      if (!name) fail('请填写客户 / 项目文件夹名称');
      sql.exec('BEGIN IMMEDIATE');
      try {
        if (clientId) {
          const ex = sql.prepare('SELECT id FROM workspace_script_folders WHERE client_id=?').get(clientId);
          if (ex) {
            sql.prepare('UPDATE workspace_script_folders SET name=?, hidden=0, updated_at=? WHERE id=?').run(name, now, ex.id);
          } else {
            sql.prepare(
              `INSERT INTO workspace_script_folders(id, client_id, name, hidden, sort_order, created_by, created_at, updated_at)
               VALUES(?,?,?,0,0,?,?,?)`
            ).run(randomUUID(), clientId, name, account?.name || '工作台', now, now);
          }
          sql.exec('COMMIT');
          return json({key: clientId, clientId, name}, 201);
        }
        const existing = sql.prepare("SELECT * FROM workspace_script_folders WHERE client_id='' AND name=? AND hidden=0").get(name);
        if (!existing) {
          sql.prepare(
            `INSERT INTO workspace_script_folders(id, client_id, name, hidden, sort_order, created_by, created_at, updated_at)
             VALUES(?,'',?,0,0,?,?,?)`
          ).run(randomUUID(), name, account?.name || '工作台', now, now);
        }
        sql.exec('COMMIT');
        return json({key: 'project:' + name, clientId: '', name}, 201);
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'folder_rename') {
      const clientId = clean(String(input.clientId || ''), 100);
      const oldName = clean(String(input.oldName || ''), 120);
      const newName = clean(String(input.newName || ''), 120);
      if (!newName) fail('请填写新名称');
      sql.exec('BEGIN IMMEDIATE');
      try {
        if (clientId) {
          const ex = sql.prepare('SELECT id FROM workspace_script_folders WHERE client_id=?').get(clientId);
          if (ex) {
            sql.prepare('UPDATE workspace_script_folders SET name=?, hidden=0, updated_at=? WHERE id=?').run(newName, now, ex.id);
          } else {
            sql.prepare(
              `INSERT INTO workspace_script_folders(id, client_id, name, hidden, sort_order, created_by, created_at, updated_at)
               VALUES(?,?,?,0,0,?,?,?)`
            ).run(randomUUID(), clientId, newName, account?.name || '工作台', now, now);
          }
          sql.exec('COMMIT');
          return json({key: clientId, clientId, name: newName});
        }
        if (!oldName) fail('缺少原文件夹名称');
        sql.prepare("UPDATE workspace_scripts SET project_name=?, updated_at=? WHERE client_id='' AND project_name=?")
          .run(newName, now, oldName);
        const existing = sql.prepare("SELECT * FROM workspace_script_folders WHERE client_id='' AND name=? AND hidden=0").get(oldName);
        if (existing) {
          sql.prepare('UPDATE workspace_script_folders SET name=?, updated_at=? WHERE id=?').run(newName, now, existing.id);
        } else {
          sql.prepare(
            `INSERT INTO workspace_script_folders(id, client_id, name, hidden, sort_order, created_by, created_at, updated_at)
             VALUES(?,'',?,0,0,?,?,?)`
          ).run(randomUUID(), newName, account?.name || '工作台', now, now);
        }
        sql.exec('COMMIT');
        return json({key: 'project:' + newName, clientId: '', name: newName});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'folder_delete') {
      const clientId = clean(String(input.clientId || ''), 100);
      const projectName = clean(String(input.projectName || ''), 120);
      if (!clientId && !projectName) fail('缺少要删除的客户栏标识');
      sql.exec('BEGIN IMMEDIATE');
      try {
        let deletedScripts = 0;
        if (clientId) {
          const sRows = sql.prepare('SELECT id FROM workspace_scripts WHERE client_id=?').all(clientId);
          if (sRows.length) {
            const ph = sRows.map(() => '?').join(',');
            const ids = sRows.map(r => r.id);
            sql.prepare(`UPDATE workspace_production_logs SET script_id='' WHERE script_id IN (${ph})`).run(...ids);
            deletedScripts = Number(sql.prepare('DELETE FROM workspace_scripts WHERE client_id=?').run(clientId).changes || 0);
          }
          const cli = clients.find(c => c.id === clientId);
          const ex = sql.prepare('SELECT id FROM workspace_script_folders WHERE client_id=?').get(clientId);
          if (ex) {
            sql.prepare('UPDATE workspace_script_folders SET hidden=1, updated_at=? WHERE id=?').run(now, ex.id);
          } else {
            sql.prepare(
              `INSERT INTO workspace_script_folders(id, client_id, name, hidden, sort_order, created_by, created_at, updated_at)
               VALUES(?,?,?,1,0,?,?,?)`
            ).run(randomUUID(), clientId, cli?.name || projectName || '已隐藏客户', account?.name || '工作台', now, now);
          }
        } else {
          const sRows = sql.prepare("SELECT id FROM workspace_scripts WHERE client_id='' AND project_name=?").all(projectName);
          if (sRows.length) {
            const ph = sRows.map(() => '?').join(',');
            const ids = sRows.map(r => r.id);
            sql.prepare(`UPDATE workspace_production_logs SET script_id='' WHERE script_id IN (${ph})`).run(...ids);
            deletedScripts = Number(sql.prepare("DELETE FROM workspace_scripts WHERE client_id='' AND project_name=?").run(projectName).changes || 0);
          }
          sql.prepare("DELETE FROM workspace_script_folders WHERE client_id='' AND name=?").run(projectName);
        }
        sql.exec('COMMIT');
        return json({deleted: true, deletedScripts});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    // action === 'save'
    const id = clean(String(input.id || ''), 120);
    const prior = id ? sql.prepare('SELECT * FROM workspace_scripts WHERE id=?').get(id) : null;
    if (id && !prior) fail('找不到该条文案', 404);

    const clientId = input.clientId !== undefined
      ? clean(String(input.clientId || ''), 100)
      : (prior ? prior.client_id : '');
    const matchedClient = clientId ? clients.find(c => c.id === clientId) : null;
    if (clientId && !matchedClient) fail('所选 CRM 客户不存在或已删除');
    const projectName = input.projectName !== undefined
      ? (clean(String(input.projectName || ''), 120) || matchedClient?.name || '')
      : (prior ? prior.project_name : (matchedClient?.name || ''));
    if (!projectName) fail('请选择关联客户或填写项目名称');
    const cycleNo = input.cycleNo !== undefined && input.cycleNo !== '' && Number.isSafeInteger(Number(input.cycleNo)) && Number(input.cycleNo) >= 0
      ? Number(input.cycleNo)
      : (prior ? Number(prior.cycle_no || 0) : Number(matchedClient?.cycleNo || 1));
    const scriptBody = input.scriptBody !== undefined
      ? clean(String(input.scriptBody || ''), 8000)
      : (prior ? prior.script_body : '');
    const title = clean(String(input.title || input.scriptTitle || (prior ? prior.title : '')), 200)
      || (scriptBody ? scriptBody.split(/\r?\n/)[0].slice(0, 80) : '');
    if (!title) fail('请填写文案标题');
    const footageCode = input.footageCode !== undefined
      ? clean(String(input.footageCode || ''), 80)
      : (prior ? prior.footage_code : '');
    const shootStatus = ['待拍', '已拍', '无需拍摄'].includes(input.shootStatus)
      ? input.shootStatus
      : (prior ? prior.shoot_status : (footageCode ? '已拍' : '待拍'));

    if (!id) {
      const newId = randomUUID();
      const batchLabel = clean(String(input.batchLabel || ''), 80);
      let nextSeq = Number.isSafeInteger(Number(input.seqNo)) && Number(input.seqNo) > 0 ? Number(input.seqNo) : 0;
      if (!nextSeq) {
        const maxRow = clientId
          ? sql.prepare('SELECT COALESCE(MAX(seq_no),0) AS m FROM workspace_scripts WHERE client_id=? AND batch_label=? AND disabled=0').get(clientId, batchLabel)
          : sql.prepare("SELECT COALESCE(MAX(seq_no),0) AS m FROM workspace_scripts WHERE client_id='' AND project_name=? AND batch_label=? AND disabled=0").get(projectName, batchLabel);
        nextSeq = Number(maxRow?.m || 0) + 1;
      }
      sql.prepare(
        `INSERT INTO workspace_scripts(
          id,client_id,project_name,cycle_no,batch_label,seq_no,title,task_type,tags,shoot_status,footage_code,
          subtitle_text,script_body,action_notes,is_hot,is_edited,hot_url,disabled,created_by,created_at,updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?)`
      ).run(
        newId, clientId, projectName, cycleNo, batchLabel,
        nextSeq,
        title, clean(String(input.taskType || ''), 60) || '真人口播', clean(String(input.tags || ''), 120),
        shootStatus, footageCode, clean(String(input.subtitleText || ''), 1000), scriptBody,
        clean(String(input.actionNotes || ''), 1000), input.isHot ? 1 : 0, input.isEdited ? 1 : 0, clean(String(input.hotUrl || ''), 500),
        account?.name || '工作台', now, now
      );
      return json({id: newId, seqNo: nextSeq}, 201);
    }

    sql.prepare(
      `UPDATE workspace_scripts SET client_id=?, project_name=?, cycle_no=?, batch_label=?, seq_no=?, title=?, task_type=?, tags=?,
       shoot_status=?, footage_code=?, subtitle_text=?, script_body=?, action_notes=?, is_hot=?, is_edited=?, hot_url=?, disabled=?, updated_at=? WHERE id=?`
    ).run(
      clientId,
      projectName,
      cycleNo,
      input.batchLabel !== undefined ? clean(String(input.batchLabel || ''), 80) : prior.batch_label,
      Number.isSafeInteger(Number(input.seqNo)) ? Number(input.seqNo) : Number(prior.seq_no || 0),
      title,
      input.taskType !== undefined ? (clean(String(input.taskType || ''), 60) || '真人口播') : prior.task_type,
      input.tags !== undefined ? clean(String(input.tags || ''), 120) : prior.tags,
      shootStatus,
      footageCode,
      input.subtitleText !== undefined ? clean(String(input.subtitleText || ''), 1000) : prior.subtitle_text,
      scriptBody,
      input.actionNotes !== undefined ? clean(String(input.actionNotes || ''), 1000) : prior.action_notes,
      input.isHot !== undefined ? (input.isHot ? 1 : 0) : prior.is_hot,
      input.isEdited !== undefined ? (input.isEdited ? 1 : 0) : Number(prior.is_edited || 0),
      input.hotUrl !== undefined ? clean(String(input.hotUrl || ''), 500) : prior.hot_url,
      input.disabled !== undefined ? (input.disabled ? 1 : 0) : prior.disabled,
      now,
      id
    );
    return json({id, updated: true});
  }

  if (path === '/api/production/logs' && req.method === 'GET') {
    const today = shanghaiToday();
    const reqMonth = url.searchParams.get('month') || today.slice(0, 7);
    const month = validMonth(reqMonth) ? reqMonth : today.slice(0, 7);
    const editorFilter = clean(url.searchParams.get('editorId') || '', 80);
    const statusFilter = clean(url.searchParams.get('status') || '', 20);
    const clientFilter = clean(url.searchParams.get('clientId') || '', 100);
    const includeOpenScripts = url.searchParams.get('includeOpenScripts') !== '0';

    const {state} = snapshot(DB);
    const rules = getEffectiveRules(sql, month);
    const people = (state.people || []).filter(p => p && !p.deletedAt);
    const clients = (state.clients || []).filter(c => c && !c.deletedAt);
    const peopleMap = new Map(people.map(p => [p.id, p]));
    const clientsMap = new Map(clients.map(c => [c.id, c]));

    const clauses = [];
    const params = [];
    if (includeOpenScripts && (!statusFilter || statusFilter === '文案定稿' || statusFilter === '制作中')) {
      clauses.push("(month=? OR status IN ('文案定稿', '制作中'))");
      params.push(month);
    } else {
      clauses.push('month=?');
      params.push(month);
    }
    if (editorFilter === '__unassigned__') {
      clauses.push("editor_id=''");
    } else if (editorFilter) {
      clauses.push('editor_id=?');
      params.push(editorFilter);
    }
    if (VALID_STATUSES.includes(statusFilter)) {
      clauses.push('status=?');
      params.push(statusFilter);
    }
    if (clientFilter) {
      clauses.push('client_id=?');
      params.push(clientFilter);
    }
    const rows = sql.prepare(
      `SELECT * FROM workspace_production_logs WHERE ${clauses.join(' AND ')} ORDER BY work_date DESC, seq_no ASC, created_at DESC`
    ).all(...params);

    const availableMonths = [...new Set([
      today.slice(0, 7),
      month,
      ...sql.prepare('SELECT DISTINCT month FROM workspace_production_logs ORDER BY month DESC').all().map(r => r.month),
    ])].filter(Boolean).sort((a, b) => b.localeCompare(a));

    return json({
      month,
      today,
      locked: isMonthLocked(sql, month),
      canConfirm: canReviewProduction(account, peopleMap),
      availableMonths,
      clientCycleStats: computeClientCycleStats(sql, state),
      rules: {
        editorPointsTarget: Number(rules.editorPointsTarget || DEFAULT_COMMISSION_RULES.editorPointsTarget),
        editorTargetBonusCents: Number(rules.editorTargetBonusCents || DEFAULT_COMMISSION_RULES.editorTargetBonusCents),
        editorTaskTypes: rules.editorTaskTypes || DEFAULT_COMMISSION_RULES.editorTaskTypes,
      },
      account: account ? {username: account.username, name: account.name, role: account.role, personId: account.personId || ''} : null,
      logs: rows.map(r => mapLogRow(r, peopleMap, clientsMap)),
      people: people.map(p => ({id: p.id, name: p.name, role: p.role})),
      clients: clients.map(c => ({id: c.id, name: c.name, stage: c.stage})),
    });
  }

  if (path === '/api/production/logs' && req.method === 'POST') {
    const input = await readJsonBody(req, url);
    const action = clean(String(input.action || 'save'), 30);
    const now = new Date().toISOString();

    const {state} = snapshot(DB);
    const people = (state.people || []).filter(p => p && !p.deletedAt);
    const clients = (state.clients || []).filter(c => c && !c.deletedAt);
    const peopleMap = new Map(people.map(p => [p.id, p]));
    const canReview = canReviewProduction(account, peopleMap);

    if (action === 'toggle_complete') {
      if (account?.role === 'viewer') fail('只读账号不可操作', 403);
      const id = clean(String(input.id || ''), 120);
      if (!id) fail('缺少素材统计记录标识');
      const prior = sql.prepare('SELECT * FROM workspace_production_logs WHERE id=?').get(id);
      if (!prior) fail('找不到该条素材统计记录', 404);
      if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可修改`, 409);
      const isAdmin = Boolean(account && account.role === 'editor');
      if (!isAdmin && !canReview) {
        if (!account?.personId || (prior.editor_id && prior.editor_id !== account.personId)) fail('只能标记本人的记录', 403);
      }
      const nextVal = input.isCompleted !== undefined ? (input.isCompleted ? 1 : 0) : (prior.is_completed ? 0 : 1);
      sql.prepare('UPDATE workspace_production_logs SET is_completed=?, updated_at=? WHERE id=?').run(nextVal, now, id);
      return json({id, isCompleted: Boolean(nextVal)});
    }

    if (action === 'batch_confirm') {
      if (!canReview) fail('仅运营、财务或管理员可批量确认交付', 403);
      const month = clean(String(input.month || ''), 7);
      const editorId = clean(String(input.editorId || ''), 80);
      if (!validMonth(month)) fail('请选择有效月份');
      if (isMonthLocked(sql, month)) fail(`${month} 已锁账，不可修改`, 409);

      sql.exec('BEGIN IMMEDIATE');
      try {
        const pendingRows = editorId
          ? sql.prepare("SELECT * FROM workspace_production_logs WHERE month=? AND editor_id=? AND status='待核对'").all(month, editorId)
          : sql.prepare("SELECT * FROM workspace_production_logs WHERE month=? AND status='待核对'").all(month);

        const res = editorId
          ? sql.prepare("UPDATE workspace_production_logs SET status='已确认', reviewed_by=?, reviewed_at=?, updated_at=? WHERE month=? AND editor_id=? AND status='待核对'")
              .run(account?.name || '管理员', now, now, month, editorId)
          : sql.prepare("UPDATE workspace_production_logs SET status='已确认', reviewed_by=?, reviewed_at=?, updated_at=? WHERE month=? AND status='待核对'")
              .run(account?.name || '管理员', now, now, month);

        const totalDeltas = new Map();
        for (const r of pendingRows) {
          mergeDeltas(totalDeltas, computeDeliveryDeltas(r, {...r, status: '已确认'}));
        }
        applyDeliveryDelta(sql, totalDeltas);

        if (writeAudit && res.changes > 0) {
          writeAudit(sql, account, {
            module: 'production',
            action: 'batch_confirm',
            targetId: month,
            targetSummary: `批量确认 ${month} 剪辑交付与工分 ${res.changes} 条`,
            changes: [{field: 'status', label: '复核状态', before: '待核对', after: `已确认（${res.changes}条）`}],
          });
        }
        sql.exec('COMMIT');
        return json({confirmed: Number(res.changes), month});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'batch_create_scripts') {
      if (account?.role === 'viewer') fail('只读账号不可创建文案任务', 403);
      const items = Array.isArray(input.items) ? input.items : [];
      if (!items.length || items.length > 100) fail('每次批量导入须包含 1~100 条文案');

      const workDate = validDate(clean(String(input.workDate || ''), 10))
        ? clean(String(input.workDate || ''), 10)
        : shanghaiToday();
      const month = workDate.slice(0, 7);
      const clientId = clean(String(input.clientId || ''), 100);
      const matchedClient = clientId ? clients.find(c => c.id === clientId) : null;
      if (clientId && !matchedClient) fail('所选 CRM 客户不存在或已删除');

      const defaultProject = clean(String(input.projectName || ''), 120) || matchedClient?.name || '';
      if (!defaultProject) fail('请选择关联客户或填写项目名称');

      const batchLabel = clean(String(input.batchLabel || ''), 80);
      const defaultTaskType = clean(String(input.taskType || ''), 60) || '真人口播';
      const defaultFormat = clean(String(input.format || ''), 20);
      const defaultScene = clean(String(input.scene || ''), 40);
      const defaultEditorId = clean(String(input.editorId || ''), 80);
      if (defaultEditorId && !peopleMap.has(defaultEditorId)) fail('所选剪辑成员无效');

      const rules = getEffectiveRules(sql, month);
      const author = account?.name || clean(String(input.scriptAuthor || ''), 60) || '运营';

      sql.exec('BEGIN IMMEDIATE');
      try {
        const stmt = sql.prepare(
          `INSERT INTO workspace_production_logs(
            id,work_date,month,editor_id,client_id,project_name,task_type,quantity,weight,points,counts_delivery,status,
            note,review_note,reviewed_by,reviewed_at,source_key,batch_label,seq_no,format,scene,script_title,subtitle_text,
            script_body,action_notes,footage_code,ref_url,script_author,source_mode,deliverable_url,created_by,created_at,updated_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,'文案定稿',?,'','','','',?,?,?,?,?,?,?,?,?,?,?,'script','',?,?,?)`
        );
        const createdIds = [];
        for (let idx = 0; idx < items.length; idx += 1) {
          const it = items[idx] || {};
          const taskType = clean(String(it.taskType || defaultTaskType), 60) || defaultTaskType;
          const qty = Number(it.quantity ?? 1);
          const cleanQty = Number.isFinite(qty) && qty > 0 && qty <= 500 ? Math.round(qty * 100) / 100 : 1;
          const {weight, countsDelivery} = resolveTaskConfig(rules, taskType, it.weight, it.countsDelivery, isAdmin);
          const points = roundPoints(cleanQty * weight);
          const scriptBody = clean(String(it.scriptBody || ''), 8000);
          const scriptTitle = clean(String(it.scriptTitle || ''), 200)
            || (scriptBody ? scriptBody.split(/\r?\n/)[0].slice(0, 60) : '');
          if (!scriptTitle && !scriptBody) fail(`第 ${idx + 1} 条文案标题和正文不能同时为空`);
          const newId = randomUUID();
          stmt.run(
            newId,
            workDate,
            month,
            clean(String(it.editorId ?? defaultEditorId), 80),
            clientId,
            clean(String(it.projectName || defaultProject), 120) || defaultProject,
            taskType,
            cleanQty,
            weight,
            points,
            countsDelivery,
            clean(String(it.note || ''), 300),
            batchLabel,
            Number.isSafeInteger(Number(it.seqNo)) ? Number(it.seqNo) : idx + 1,
            clean(String(it.format || defaultFormat), 20),
            clean(String(it.scene || defaultScene), 40),
            scriptTitle,
            clean(String(it.subtitleText || ''), 1000),
            scriptBody,
            clean(String(it.actionNotes || ''), 1000),
            clean(String(it.footageCode || ''), 80),
            clean(String(it.refUrl || ''), 500),
            author,
            author,
            now,
            now
          );
          createdIds.push(newId);
        }
        sql.exec('COMMIT');
        return json({created: createdIds.length, ids: createdIds}, 201);
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'transition') {
      if (account?.role === 'viewer') fail('只读账号不可操作', 403);
      const id = clean(String(input.id || ''), 120);
      const step = clean(String(input.step || ''), 20);
      if (!id || !['claim', 'submit', 'confirm', 'reject'].includes(step)) fail('缺少记录或操作类型无效');

      sql.exec('BEGIN IMMEDIATE');
      try {
        const prior = sql.prepare('SELECT * FROM workspace_production_logs WHERE id=?').get(id);
        if (!prior) fail('找不到该条文案/交付记录', 404);

        if (step === 'claim') {
          if (prior.status !== '文案定稿' && prior.status !== '制作中') fail('当前状态不可认领');
          let nextEditorId = clean(String(input.editorId || ''), 80);
          if (account?.role === 'staff') nextEditorId = account.personId || '';
          else if (!nextEditorId) nextEditorId = prior.editor_id || account?.personId || '';
          if (!nextEditorId || !peopleMap.has(nextEditorId)) fail('请选择有效的剪辑成员');

          sql.prepare("UPDATE workspace_production_logs SET status='制作中', editor_id=?, updated_at=? WHERE id=?")
            .run(nextEditorId, now, id);
          sql.exec('COMMIT');
          return json({id, status: '制作中', editorId: nextEditorId});
        }

        if (step === 'submit') {
          if (!['文案定稿', '制作中', '已驳回'].includes(prior.status)) fail('当前状态不可提交成片');
          const workDate = validDate(clean(String(input.workDate || ''), 10))
            ? clean(String(input.workDate || ''), 10)
            : shanghaiToday();
          const month = workDate.slice(0, 7);
          if (isMonthLocked(sql, month)) fail(`${month} 已锁账，不可提交到该月`, 409);

          let editorId = prior.editor_id;
          if (account?.role === 'staff') {
            if (prior.editor_id && account.personId && prior.editor_id !== account.personId && !canReview) {
              fail('该文案已由其他剪辑认领', 403);
            }
            editorId = account.personId || prior.editor_id;
          } else if (clean(String(input.editorId || ''), 80)) {
            editorId = clean(String(input.editorId || ''), 80);
          } else if (!editorId) {
            editorId = account?.personId || '';
          }
          if (!editorId || !peopleMap.has(editorId)) fail('请选择有效的剪辑成员');

          const taskType = clean(String(input.taskType || prior.task_type), 60) || prior.task_type;
          const qty = input.quantity !== undefined ? Number(input.quantity) : Number(prior.quantity || 1);
          if (!Number.isFinite(qty) || qty <= 0 || qty > 500) fail('请填写大于 0 且不超过 500 的数量');
          const cleanQty = Math.round(qty * 100) / 100;
          const rules = getEffectiveRules(sql, month);
          const {weight, countsDelivery} = resolveTaskConfig(rules, taskType, input.weight, input.countsDelivery, isAdmin);
          const points = roundPoints(cleanQty * weight);
          const footageCode = input.footageCode !== undefined ? clean(String(input.footageCode || ''), 80) : prior.footage_code;
          const deliverableUrl = input.deliverableUrl !== undefined ? clean(String(input.deliverableUrl || ''), 500) : prior.deliverable_url;
          const note = input.note !== undefined ? clean(String(input.note || ''), 300) : prior.note;

          sql.prepare(
            `UPDATE workspace_production_logs
             SET work_date=?, month=?, editor_id=?, task_type=?, quantity=?, weight=?, points=?, counts_delivery=?,
                 footage_code=?, deliverable_url=?, note=?, status='待核对', updated_at=?
             WHERE id=?`
          ).run(workDate, month, editorId, taskType, cleanQty, weight, points, countsDelivery, footageCode, deliverableUrl, note, now, id);
          sql.exec('COMMIT');
          return json({id, status: '待核对', workDate, month, points});
        }

        if (step === 'confirm') {
          if (!canReview) fail('仅运营、财务或管理员可确认交付', 403);
          if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可修改`, 409);
          if (!prior.editor_id) fail('请先指派剪辑成员再确认交付');
          const reviewNote = clean(String(input.reviewNote || ''), 300);
          const next = {...prior, status: '已确认', review_note: reviewNote};
          sql.prepare(
            "UPDATE workspace_production_logs SET status='已确认', review_note=?, reviewed_by=?, reviewed_at=?, updated_at=? WHERE id=?"
          ).run(reviewNote, account?.name || '运营', now, now, id);
          applyDeliveryDelta(sql, computeDeliveryDeltas(prior, next));
          if (writeAudit && prior.status !== '已确认') {
            writeAudit(sql, account, {
              module: 'production',
              action: 'review',
              targetId: id,
              targetSummary: `${prior.work_date} · ${prior.project_name}（${prior.points}分）`,
              changes: [{field: 'status', label: '复核状态', before: prior.status, after: '已确认'}],
            });
          }
          sql.exec('COMMIT');
          if (prior.editor_id && reviewNote) {
            try {
              const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account);
              emitNotifications(DB, [{
                recipientKey: 'person:' + prior.editor_id,
                category: 'review',
                level: 'ok',
                actorId: actorPersonId,
                actorName,
                clientId: prior.client_id || '',
                clientName: prior.project_name || '',
                title: `✅ 剪辑交付已确认 · ${prior.project_name}`,
                body: `审核意见：${reviewNote}`,
                targetType: 'production',
                targetId: id,
              }], {excludePersonId: actorPersonId, excludeUsername: actorUsername});
            } catch {}
          }
          return json({id, status: '已确认'});
        }

        // step === 'reject'
        if (!canReview) fail('仅运营、财务或管理员可驳回/标不剪', 403);
        if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可修改`, 409);
        const reviewNote = clean(String(input.reviewNote || ''), 300);
        const next = {...prior, status: '已驳回', review_note: reviewNote};
        sql.prepare(
          "UPDATE workspace_production_logs SET status='已驳回', review_note=?, reviewed_by=?, reviewed_at=?, updated_at=? WHERE id=?"
        ).run(reviewNote, account?.name || '运营', now, now, id);
        applyDeliveryDelta(sql, computeDeliveryDeltas(prior, next));
        if (writeAudit && prior.status !== '已驳回') {
          writeAudit(sql, account, {
            module: 'production',
            action: 'review',
            targetId: id,
            targetSummary: `${prior.work_date} · ${prior.project_name}（${prior.points}分）`,
            changes: [{field: 'status', label: '复核状态', before: prior.status, after: '已驳回'}],
          });
        }
        sql.exec('COMMIT');
        if (prior.editor_id) {
          try {
            const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account);
            emitNotifications(DB, [{
              recipientKey: 'person:' + prior.editor_id,
              category: 'review',
              level: 'urgent',
              actorId: actorPersonId,
              actorName,
              clientId: prior.client_id || '',
              clientName: prior.project_name || '',
              title: `⚠️ 素材统计被驳回 · ${prior.project_name}`,
              body: reviewNote ? `驳回原因：${reviewNote}` : '请核对修改后重新提交',
              targetType: 'production',
              targetId: id,
            }], {excludePersonId: actorPersonId, excludeUsername: actorUsername});
          } catch {}
        }
        return json({id, status: '已驳回'});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'delete') {
      const id = clean(String(input.id || ''), 120);
      if (!id) fail('缺少记录标识');
      sql.exec('BEGIN IMMEDIATE');
      try {
        const prior = sql.prepare('SELECT * FROM workspace_production_logs WHERE id=?').get(id);
        if (!prior) fail('找不到该条交付记录', 404);
        if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可删除`, 409);
        if (!isAdmin) {
          if (account?.role === 'viewer') fail('只读账号不可删除', 403);
          const isSheetMode = prior.source_mode === 'sheet' || input.sourceMode === 'sheet';
          if (prior.status === '已确认' && !isSheetMode) fail('已确认的记录不可自行删除，请联系财务处理', 409);
          const isOwnerEditor = Boolean(account?.personId && prior.editor_id === account.personId);
          if (!canReview && !isOwnerEditor) fail('只能删除本人的记录', 403);
        }
        sql.prepare('DELETE FROM workspace_production_logs WHERE id=?').run(id);
        applyDeliveryDelta(sql, computeDeliveryDeltas(prior, null));
        sql.exec('COMMIT');
        return json({id, deleted: true});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'review') {
      if (!canReview) fail('仅运营、财务或管理员可复核工分', 403);
      const id = clean(String(input.id || ''), 120);
      const nextStatus = clean(String(input.status || ''), 20);
      const reviewNote = clean(String(input.reviewNote || ''), 300);
      if (!id || !VALID_STATUSES.includes(nextStatus)) fail('缺少记录标识或状态无效');

      sql.exec('BEGIN IMMEDIATE');
      try {
        const prior = sql.prepare('SELECT * FROM workspace_production_logs WHERE id=?').get(id);
        if (!prior) fail('找不到该条交付记录', 404);
        if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可复核修改`, 409);
        const next = {...prior, status: nextStatus, review_note: reviewNote};
        sql.prepare(
          'UPDATE workspace_production_logs SET status=?, review_note=?, reviewed_by=?, reviewed_at=?, updated_at=? WHERE id=?'
        ).run(nextStatus, reviewNote, account?.name || '管理员', now, now, id);
        applyDeliveryDelta(sql, computeDeliveryDeltas(prior, next));
        if (writeAudit && prior.status !== nextStatus) {
          writeAudit(sql, account, {
            module: 'production',
            action: 'review',
            targetId: id,
            targetSummary: `${prior.work_date} · ${prior.project_name}（${prior.points}分）`,
            changes: [{field: 'status', label: '复核状态', before: prior.status, after: nextStatus}],
          });
        }
        sql.exec('COMMIT');
        if (prior.editor_id && (nextStatus === '已驳回' || (nextStatus === '已确认' && reviewNote))) {
          try {
            const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account);
            emitNotifications(DB, [{
              recipientKey: 'person:' + prior.editor_id,
              category: 'review',
              level: nextStatus === '已驳回' ? 'urgent' : 'ok',
              actorId: actorPersonId,
              actorName,
              clientId: prior.client_id || '',
              clientName: prior.project_name || '',
              title: nextStatus === '已驳回' ? `⚠️ 素材统计被驳回 · ${prior.project_name}` : `✅ 素材统计已确认 · ${prior.project_name}`,
              body: reviewNote || '状态已更新',
              targetType: 'production',
              targetId: id,
            }], {excludePersonId: actorPersonId, excludeUsername: actorUsername});
          } catch {}
        }
        return json({id, status: nextStatus});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    if (action === 'batch_save_sheet') {
      if (account?.role === 'viewer') fail('只读账号不可修改素材统计表', 403);
      const items = Array.isArray(input.items) ? input.items : [];
      const deletedIds = Array.isArray(input.deletedIds) ? input.deletedIds.map(x => clean(String(x || ''), 120)).filter(Boolean) : [];
      if (items.length > 300 || deletedIds.length > 300) fail('单次批量保存不能超过 300 条');

      const fixedStaffEditor = account?.role === 'staff' ? (account.personId || '') : '';
      const defaultEditorId = fixedStaffEditor || clean(String(input.editorId || ''), 80) || account?.personId || '';

      sql.exec('BEGIN IMMEDIATE');
      try {
        const totalDeltas = new Map();
        const saved = [];

        for (const delId of deletedIds) {
          const prior = sql.prepare('SELECT * FROM workspace_production_logs WHERE id=?').get(delId);
          if (!prior) continue;
          if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可删除`, 409);
          if (!isAdmin && !canReview) {
            if (!account?.personId || (prior.editor_id && prior.editor_id !== account.personId)) fail('只能删除本人的记录', 403);
            if (prior.status === '已确认' && prior.source_mode !== 'sheet') fail('已确认的记录不可自行删除', 409);
          }
          sql.prepare('DELETE FROM workspace_production_logs WHERE id=?').run(delId);
          mergeDeltas(totalDeltas, computeDeliveryDeltas(prior, null));
        }

        for (const rawItem of items) {
          const it = rawItem || {};
          const itemId = clean(String(it.id || ''), 120);
          const workDate = validDate(clean(String(it.workDate || ''), 10))
            ? clean(String(it.workDate || ''), 10)
            : shanghaiToday();
          const itemMonth = workDate.slice(0, 7);
          if (isMonthLocked(sql, itemMonth)) fail(`${itemMonth} 已锁账，不可修改`, 409);

          let editorId = fixedStaffEditor || clean(String(it.editorId || defaultEditorId), 80);
          if (!editorId || !peopleMap.has(editorId)) fail('请选择有效的剪辑成员');

          const projectName = clean(String(it.projectName || ''), 120);
          if (!projectName) continue;

          const clientId = clean(String(it.clientId || ''), 100) || matchClientIdByProject(projectName, clients);
          const taskType = clean(String(it.taskType || ''), 60);
          const rawQty = Number(it.quantity ?? 0);
          if (!Number.isFinite(rawQty) || rawQty < 0 || rawQty > 500) fail('数量须在 0 到 500 之间');
          const cleanQty = Math.round(rawQty * 100) / 100;

          const inferred = inferMaterialTypeConfig(taskType, projectName);
          let weight = 0;
          if (it.weight !== undefined && it.weight !== '' && it.weight !== null && Number.isFinite(Number(it.weight))) {
            weight = Math.round(Math.max(0, Math.min(10, Number(it.weight))) * 1000) / 1000;
          } else {
            weight = cleanQty > 0 ? inferred.weight : 0;
          }
          const points = roundPoints(cleanQty * weight);
          const countsDelivery = (cleanQty > 0 && weight > 0 && clientId)
            ? (it.countsDelivery !== undefined ? (it.countsDelivery ? 1 : 0) : inferred.countsDelivery)
            : 0;
          const note = clean(String(it.note || ''), 300);
          const seqNo = Number.isSafeInteger(Number(it.seqNo)) ? Number(it.seqNo) : 0;

          if (!itemId) {
            const newId = randomUUID();
            const isCompleted = it.isCompleted ? 1 : 0;
            const row = {
              id: newId, work_date: workDate, month: itemMonth, editor_id: editorId, client_id: clientId,
              project_name: projectName, task_type: taskType, quantity: cleanQty, weight, points,
              counts_delivery: countsDelivery, status: '已确认', note, is_completed: isCompleted,
            };
            sql.prepare(
              `INSERT INTO workspace_production_logs(
                id,work_date,month,editor_id,client_id,script_id,project_name,task_type,quantity,weight,points,counts_delivery,status,
                note,seq_no,source_mode,is_completed,created_by,created_at,updated_at
              ) VALUES(?,?,?,?,?,'',?,?,?,?,?,?,'已确认',?,?,'sheet',?,?,?,?)`
            ).run(newId, workDate, itemMonth, editorId, clientId, projectName, taskType, cleanQty, weight, points, countsDelivery, note, seqNo, isCompleted, account?.name || '工作台', now, now);
            mergeDeltas(totalDeltas, computeDeliveryDeltas(null, row));
            saved.push({id: newId, clientTempId: clean(String(it.clientTempId || ''), 120), points, weight, isCompleted: Boolean(isCompleted)});
          } else {
            const prior = sql.prepare('SELECT * FROM workspace_production_logs WHERE id=?').get(itemId);
            if (!prior) fail('找不到待更新的素材统计记录', 404);
            if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可修改`, 409);
            if (!isAdmin && !canReview) {
              if (!account?.personId || (prior.editor_id && prior.editor_id !== account.personId)) fail('只能修改本人的记录', 403);
            }
            const nextCompleted = it.isCompleted !== undefined ? (it.isCompleted ? 1 : 0) : Number(prior.is_completed || 0);
            const next = {
              ...prior,
              work_date: workDate,
              month: itemMonth,
              editor_id: (isAdmin || canReview) ? editorId : (prior.editor_id || editorId),
              client_id: clientId,
              project_name: projectName,
              task_type: taskType,
              quantity: cleanQty,
              weight,
              points,
              counts_delivery: countsDelivery,
              status: '已确认',
              note,
              is_completed: nextCompleted,
            };
            sql.prepare(
              `UPDATE workspace_production_logs
               SET work_date=?, month=?, editor_id=?, client_id=?, project_name=?, task_type=?, quantity=?, weight=?, points=?, counts_delivery=?, status='已确认', note=?, seq_no=?, source_mode='sheet', is_completed=?, updated_at=?
               WHERE id=?`
            ).run(next.work_date, next.month, next.editor_id, next.client_id, next.project_name, next.task_type, next.quantity, next.weight, next.points, next.counts_delivery, next.note, seqNo, nextCompleted, now, itemId);
            mergeDeltas(totalDeltas, computeDeliveryDeltas(prior, next));
            saved.push({id: itemId, points, weight, isCompleted: Boolean(nextCompleted)});
          }
        }

        applyDeliveryDelta(sql, totalDeltas);
        sql.exec('COMMIT');
        return json({saved, deletedCount: deletedIds.length});
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    }

    // action === 'save' (create or update single script or direct/sheet log)
    const id = clean(String(input.id || ''), 120);
    const workDate = validDate(clean(String(input.workDate || ''), 10))
      ? clean(String(input.workDate || ''), 10)
      : shanghaiToday();
    const month = workDate.slice(0, 7);
    if (isMonthLocked(sql, month)) fail(`${month} 已锁账，不可新增或修改`, 409);

    const sourceMode = input.sourceMode === 'script' ? 'script' : (input.sourceMode === 'sheet' ? 'sheet' : 'direct');
    const requestedStatus = VALID_STATUSES.includes(input.status)
      ? input.status
      : (sourceMode === 'script' ? '文案定稿' : (sourceMode === 'sheet' ? '已确认' : '待核对'));

    let editorId = clean(String(input.editorId || ''), 80);
    if (account?.role === 'staff' && (sourceMode === 'direct' || sourceMode === 'sheet')) {
      editorId = account.personId || '';
    } else if (!editorId && (sourceMode === 'direct' || sourceMode === 'sheet')) {
      editorId = account?.personId || '';
    }
    if ((sourceMode === 'direct' || sourceMode === 'sheet') && (!editorId || !peopleMap.has(editorId))) {
      fail('请选择有效的剪辑成员');
    }
    if (editorId && !peopleMap.has(editorId)) fail('所选剪辑成员无效');

    const scriptId = clean(String(input.scriptId || ''), 120);
    const linkedScript = scriptId ? sql.prepare('SELECT * FROM workspace_scripts WHERE id=?').get(scriptId) : null;
    if (scriptId && !linkedScript) fail('关联的文案不存在或已删除', 404);

    let clientId = clean(String(input.clientId || ''), 100) || linkedScript?.client_id || '';
    const matchedClient = clientId ? clients.find(c => c.id === clientId) : null;
    if (clientId && !matchedClient) fail('所选 CRM 客户不存在或已删除');

    const projectName = clean(String(input.projectName || ''), 120) || matchedClient?.name || linkedScript?.project_name || '';
    if (!projectName) fail('请填写项目/客户名称');
    if (sourceMode === 'sheet' && !clientId) {
      clientId = matchClientIdByProject(projectName, clients);
    }

    const taskType = clean(String(input.taskType || ''), 60);
    if (sourceMode !== 'sheet' && !taskType) fail('请选择素材类型');

    const qty = Number(input.quantity ?? (sourceMode === 'sheet' ? 0 : 1));
    if (sourceMode === 'sheet') {
      if (!Number.isFinite(qty) || qty < 0 || qty > 500) fail('请填写 0~500 之间的数量');
    } else if (!Number.isFinite(qty) || qty <= 0 || qty > 500) {
      fail('请填写大于 0 且不超过 500 的交付数量');
    }
    const cleanQty = Math.round(qty * 100) / 100;

    const rules = getEffectiveRules(sql, month);
    let weight, countsDelivery;
    if (sourceMode === 'sheet') {
      const inferred = inferMaterialTypeConfig(taskType, projectName);
      if (input.weight !== undefined && input.weight !== '' && input.weight !== null && Number.isFinite(Number(input.weight))) {
        weight = Math.round(Math.max(0, Math.min(10, Number(input.weight))) * 1000) / 1000;
      } else {
        weight = cleanQty > 0 ? inferred.weight : 0;
      }
      countsDelivery = (cleanQty > 0 && weight > 0 && clientId)
        ? (input.countsDelivery !== undefined ? (input.countsDelivery ? 1 : 0) : inferred.countsDelivery)
        : 0;
    } else {
      ({weight, countsDelivery} = resolveTaskConfig(rules, taskType, input.weight, input.countsDelivery, isAdmin));
    }
    const points = roundPoints(cleanQty * weight);
    const note = clean(String(input.note || ''), 300);

    const batchLabel = clean(String(input.batchLabel || ''), 80);
    const seqNo = Number.isSafeInteger(Number(input.seqNo)) ? Number(input.seqNo) : 0;
    const format = clean(String(input.format || ''), 20);
    const scene = clean(String(input.scene || ''), 40);
    const scriptBody = clean(String(input.scriptBody || ''), 8000);
    const scriptTitle = clean(String(input.scriptTitle || ''), 200)
      || linkedScript?.title
      || (sourceMode === 'script' && scriptBody ? scriptBody.split(/\r?\n/)[0].slice(0, 60) : '');
    const subtitleText = clean(String(input.subtitleText || ''), 1000);
    const actionNotes = clean(String(input.actionNotes || ''), 1000);
    const footageCode = clean(String(input.footageCode || ''), 80);
    const refUrl = clean(String(input.refUrl || ''), 500);
    const deliverableUrl = clean(String(input.deliverableUrl || ''), 500);
    const scriptAuthor = clean(String(input.scriptAuthor || ''), 60) || account?.name || '工作台';

    sql.exec('BEGIN IMMEDIATE');
    try {
      if (!id) {
        if (account?.role === 'viewer') fail('只读账号不可登记交付', 403);
        const initialStatus = sourceMode === 'sheet'
          ? '已确认'
          : (isAdmin ? requestedStatus : (sourceMode === 'script' ? '文案定稿' : '待核对'));
        const newId = randomUUID();
        const row = {
          id: newId,
          work_date: workDate,
          month,
          editor_id: editorId,
          client_id: clientId,
          project_name: projectName,
          task_type: taskType,
          quantity: cleanQty,
          weight,
          points,
          counts_delivery: countsDelivery,
          status: initialStatus,
          note,
        };
        sql.prepare(
          `INSERT INTO workspace_production_logs(
            id,work_date,month,editor_id,client_id,script_id,project_name,task_type,quantity,weight,points,counts_delivery,status,
            note,review_note,reviewed_by,reviewed_at,source_key,batch_label,seq_no,format,scene,script_title,subtitle_text,
            script_body,action_notes,footage_code,ref_url,script_author,source_mode,deliverable_url,created_by,created_at,updated_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?, ?,?,'','','','',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).run(
          newId, workDate, month, editorId, clientId, scriptId, projectName, taskType, cleanQty, weight, points, countsDelivery, initialStatus,
          note, batchLabel, seqNo, format, scene, scriptTitle, subtitleText, scriptBody, actionNotes, footageCode, refUrl,
          scriptAuthor, sourceMode, deliverableUrl, account?.name || '工作台', now, now
        );
        applyDeliveryDelta(sql, computeDeliveryDeltas(null, row));
        sql.exec('COMMIT');
        return json({id: newId, scriptId, points, status: initialStatus}, 201);
      }

      const prior = sql.prepare('SELECT * FROM workspace_production_logs WHERE id=?').get(id);
      if (!prior) fail('找不到该条交付记录', 404);
      if (isMonthLocked(sql, prior.month)) fail(`${prior.month} 已锁账，不可修改`, 409);
      const isSheetMode = sourceMode === 'sheet' || prior.source_mode === 'sheet';
      if (!isAdmin && !canReview) {
        if (account?.role === 'viewer') fail('只读账号不可修改', 403);
        if (!account?.personId || (prior.editor_id && prior.editor_id !== account.personId)) fail('只能修改本人的交付记录', 403);
        if (prior.status === '已确认' && !isSheetMode) fail('已确认的记录不可自行修改，请联系财务调整', 409);
      }

      const nextStatus = sourceMode === 'sheet'
        ? '已确认'
        : (isAdmin && VALID_STATUSES.includes(input.status)
          ? input.status
          : (prior.status === '已驳回' ? '待核对' : prior.status));
      const next = {
        ...prior,
        work_date: workDate,
        month,
        editor_id: (isAdmin || canReview) ? editorId : (prior.editor_id || editorId),
        client_id: clientId,
        project_name: projectName,
        task_type: taskType,
        quantity: cleanQty,
        weight,
        points,
        counts_delivery: countsDelivery,
        status: nextStatus,
        note,
      };
      sql.prepare(
        `UPDATE workspace_production_logs
         SET work_date=?, month=?, editor_id=?, client_id=?, project_name=?, task_type=?, quantity=?, weight=?, points=?, counts_delivery=?, status=?, note=?,
             batch_label=?, seq_no=?, format=?, scene=?, script_title=?, subtitle_text=?, script_body=?, action_notes=?, footage_code=?, ref_url=?, deliverable_url=?, updated_at=?
         WHERE id=?`
      ).run(
        next.work_date, next.month, next.editor_id, next.client_id, next.project_name, next.task_type,
        next.quantity, next.weight, next.points, next.counts_delivery, next.status, next.note,
        batchLabel, seqNo, format, scene, scriptTitle, subtitleText, scriptBody, actionNotes, footageCode, refUrl, deliverableUrl, now, id
      );
      applyDeliveryDelta(sql, computeDeliveryDeltas(prior, next));
      sql.exec('COMMIT');
      return json({id, points, status: next.status});
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
  }

  if (path === '/api/production/batch-actor-reimburse' && req.method === 'POST') {
    if (account?.role === 'viewer') fail('只读账号不可发起报销', 403);
    const input = await readJsonBody(req, url);
    const batchId = clean(String(input.batchId || ''), 120);
    const actorFeeCents = Number.isSafeInteger(input.actorFeeCents) ? input.actorFeeCents : null;
    const note = clean(String(input.note || ''), 600);
    if (!batchId) fail('缺少拍摄排期标识');
    if (!actorFeeCents || actorFeeCents <= 0 || actorFeeCents > 100000000) fail('请填写大于 0 的演员费金额');

    const now = new Date().toISOString();
    sql.exec('BEGIN IMMEDIATE');
    try {
      const ws = readWorkspaceSync(DB);
      if (!ws) fail('工作台数据未初始化', 500);
      let st = ws.state;
      const batch = (st.batches || []).find(b => b.id === batchId && !b.deletedAt);
      if (!batch) fail('找不到对应的拍摄排期记录', 404);
      if (batch.linkedReimbursementId) fail('该拍摄排期已推送过演员费报销单，请勿重复推送', 409);

      const client = batch.client ? (st.clients || []).find(c => c.id === batch.client && !c.deletedAt) : null;
      const clientName = client?.name || batch.name || '外拍项目';
      const date = validDate(batch.date || '') ? batch.date : shanghaiToday();
      const peopleMap = new Map((st.people || []).map(p => [p.id, p]));
      const shootPerson = batch.shootOwner
        ? peopleMap.get(batch.shootOwner)
        : (st.people || []).find(p => String(p.role || '').includes('摄影'));
      const applicant = clean(String(input.applicant || ''), 60) || account?.name || shootPerson?.name || '摄影';

      const reimbId = randomUUID();
      const reimbPayload = {
        date,
        applicant,
        category: '拍摄与执行费用（演员 / 场地 / 道具）',
        title: `外拍演员费 · ${clientName}（${date}）`,
        amountCents: actorFeeCents,
        customerId: client?.id || '',
        customerName: client?.name || '',
        account: '',
        paidDate: '',
        status: '待审核',
        note: note || `由拍摄排期推送（${batch.name || clientName}）`,
        vouchers: [],
        linkedEntryId: '',
        linkedBatchId: batch.id,
      };
      sql.prepare('INSERT INTO finance_reimbursements(id,payload,updated_at,updated_by) VALUES(?,?,?,?)')
        .run(reimbId, JSON.stringify(reimbPayload), now, account?.name || applicant);

      const savedWs = mutateWorkspaceSync(DB, draft => {
        const target = (draft.batches || []).find(b => b.id === batchId && !b.deletedAt);
        if (!target) fail('找不到对应的拍摄排期记录', 404);
        target.actor = '需要';
        target.actorFeeCents = actorFeeCents;
        target.actorFeeStatus = '未付';
        target.linkedReimbursementId = reimbId;
        return {changedPaths: [['batches', target.id]]};
      });
      st = savedWs.state;

      if (writeAudit) {
        writeAudit(sql, account, {
          module: 'production',
          action: 'push_actor_reimburse',
          targetId: reimbId,
          targetSummary: `外拍演员费 · ${clientName} ¥${(actorFeeCents / 100).toFixed(2)}`,
          changes: [{field: 'linkedReimbursementId', label: '报销单', before: '', after: reimbId}],
        });
      }
      sql.exec('COMMIT');
      try {
        const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account, st);
        const editors = resolveEditorRecipientKeys(sql);
        emitNotifications(DB, [...editors].map(rk => ({
          recipientKey: rk,
          dedupeKey: `reimb_pending:${reimbId}`,
          category: 'review',
          level: 'info',
          actorId: actorPersonId,
          actorName: actorName || applicant,
          clientId: client?.id || '',
          clientName: client?.name || '',
          title: `🧾 新外拍演员费报销待审 · ${applicant}`,
          body: `${clientName} · ¥${(actorFeeCents / 100).toFixed(2)}`,
          targetType: 'finance_reimburse',
          targetId: reimbId,
        })), {excludePersonId: actorPersonId, excludeUsername: actorUsername});
      } catch {}
      return json({reimbursementId: reimbId, batchId: batch.id, actorFeeCents, actorFeeStatus: '未付'}, 201);
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
  }

  if (path === '/api/production/hot-videos') {
    const {state} = snapshot(DB);
    const clients = (state.clients || []).filter(c => c && !c.deletedAt);
    const clientsById = new Map(clients.map(c => [c.id, c]));
    const clientsByName = new Map(clients.map(c => [clean(c.name, 120), c]));

    const parseJsonArr = (raw) => {
      try {
        const parsed = JSON.parse(raw || '[]');
        return Array.isArray(parsed) ? parsed.map(x => clean(String(x || ''), 40)).filter(Boolean) : [];
      } catch {
        return [];
      }
    };
    const parseTagList = (val) => {
      if (Array.isArray(val)) return [...new Set(val.map(x => clean(String(x || ''), 40)).filter(Boolean))].slice(0, 12);
      return [...new Set(String(val || '').split(/[,，/|、;；\n]+/).map(x => clean(x, 40)).filter(Boolean))].slice(0, 12);
    };
    const normalizeHotUrl = (raw) => {
      let s = clean(String(raw || ''), 1000);
      const m = s.match(/https?:\/\/[^\s<>"'）】\]，。；;]+/i);
      if (m) s = m[0];
      s = s.replace(/[。，,.;；)）】\]'"]+$/g, '');
      if (!s) return {url: '', norm: ''};
      try {
        const u = new URL(s);
        if (!['http:', 'https:'].includes(u.protocol)) return {url: '', norm: ''};
        const cleanHref = u.toString();
        const pathNoSlash = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
        const norm = `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${pathNoSlash}${u.search}`;
        return {url: cleanHref, norm};
      } catch {
        return {url: '', norm: ''};
      }
    };
    const extractVideoUrlAndTitle = (rawInput, explicitTitle = '') => {
      const raw = String(rawInput || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
      const {url: videoUrl, norm} = normalizeHotUrl(raw);
      let title = clean(String(explicitTitle || ''), 200);
      if (!title && raw && videoUrl) {
        let stripped = raw.replace(videoUrl, ' ');
        stripped = stripped.replace(/^\s*\d+(?:\.\d+)?\s+[A-Za-z0-9:/_-]{2,}\s*(?:\d{1,2}\/\d{1,2})?\s*/, '');
        stripped = stripped.replace(/(?:复制此链接|打开抖音|打开Dou音|长按复制|点击链接)[\s\S]*$/i, '');
        stripped = stripped.replace(/#[^\s#]+/g, ' ');
        stripped = stripped.replace(/\s+/g, ' ').trim();
        if (stripped && !/^https?:\/\//i.test(stripped)) title = clean(stripped, 200);
      }
      return {videoUrl, norm, title};
    };
    const matchClientForVideo = (clientId, clientName, fallbackIndustry = '') => {
      let cli = clientId ? clientsById.get(clientId) : null;
      if (!cli && clientName) cli = clientsByName.get(clean(clientName, 120)) || null;
      return {
        clientId: cli?.id || '',
        clientName: clean(clientName, 120) || cli?.name || '',
        industry: clean(fallbackIndustry, 40) || clean(cli?.industry || '', 40),
      };
    };
    const mapHotVideoRow = (r) => {
      const cli = r.client_id ? clientsById.get(r.client_id) : null;
      return {
        id: r.id,
        clientId: r.client_id || '',
        clientName: r.client_name || cli?.name || '',
        title: r.title || '',
        videoUrl: r.video_url || '',
        industry: r.industry || cli?.industry || '',
        tier: r.tier || '',
        videoType: r.video_type || '',
        perfTags: parseJsonArr(r.perf_tags),
        customTags: parseJsonArr(r.custom_tags),
        note: r.note || '',
        sortOrder: Number(r.sort_order || 0),
        createdBy: r.created_by || '',
        createdAt: r.created_at || '',
        updatedAt: r.updated_at || '',
      };
    };

    if (req.method === 'GET') {
      const rows = sql.prepare(
        "SELECT * FROM workspace_hot_videos WHERE deleted_at='' ORDER BY sort_order ASC, created_at DESC"
      ).all();
      const videos = rows.map(mapHotVideoRow);
      const industries = [...new Set([...videos.map(v => v.industry), ...clients.map(c => c.industry)].filter(Boolean))];
      const tiers = [...new Set(['高端', '中端', '低端', ...videos.map(v => v.tier)].filter(Boolean))];
      const videoTypes = [...new Set(['口播', '混剪', '口播混剪', '情景剧', '探店', '数字人', ...videos.map(v => v.videoType)].filter(Boolean))];
      const perfTags = [...new Set(['高消耗', '高互动', '高转化', '低成本', '强人设', '自然流爆款', ...videos.flatMap(v => [...v.perfTags, ...v.customTags])].filter(Boolean))];
      return json({
        canEdit: account?.role !== 'viewer',
        videos,
        facets: {industries, tiers, videoTypes, perfTags},
        clients: clients.map(c => ({id: c.id, name: c.name, industry: c.industry || ''})),
      });
    }

    if (req.method === 'POST') {
      if (account?.role === 'viewer') fail('只读账号不可维护视频跑量库', 403);
      const input = await readJsonBody(req, url, 6 * 1024 * 1024);
      const action = clean(String(input.action || 'save'), 40);
      const now = new Date().toISOString();
      const actorName = account?.name || '工作台';

      if (action === 'delete') {
        const id = clean(String(input.id || ''), 120);
        if (!id) fail('缺少视频记录标识');
        sql.prepare("UPDATE workspace_hot_videos SET deleted_at=?, updated_at=? WHERE id=? AND deleted_at=''")
          .run(now, now, id);
        return json({id, deleted: true});
      }

      if (action === 'batch_delete') {
        const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(x => clean(String(x || ''), 120)).filter(Boolean))] : [];
        if (!ids.length || ids.length > 200) fail('请选择 1~200 条要删除的案例');
        const ph = ids.map(() => '?').join(',');
        const res = sql.prepare(`UPDATE workspace_hot_videos SET deleted_at=?, updated_at=? WHERE id IN (${ph}) AND deleted_at=''`)
          .run(now, now, ...ids);
        return json({deleted: Number(res.changes || 0)});
      }

      if (action === 'batch_import') {
        const defaults = {
          industry: clean(String(input.defaultIndustry || ''), 40),
          tier: clean(String(input.defaultTier || ''), 40),
          videoType: clean(String(input.defaultVideoType || ''), 40),
          perfTags: parseTagList(input.defaultPerfTags),
        };
        let rawRows = [];
        if (input.fileBase64 && ['csv', 'xlsx'].includes(input.format)) {
          const buf = Buffer.from(String(input.fileBase64), 'base64');
          rawRows = input.format === 'xlsx' ? parseXlsxBuffer(buf) : parseCsvBuffer(buf);
        } else {
          const text = String(input.text || '').replace(/\r\n/g, '\n').trim();
          if (!text) fail('请粘贴链接/表格内容或上传 CSV/XLSX 文件');
          const lines = text.split('\n').map(l => l.trimEnd()).filter(l => l.trim());
          if (lines.some(l => l.includes('\t'))) {
            rawRows = lines.map(l => l.split('\t').map(c => c.trim()));
          } else {
            rawRows = lines.map(l => [l.trim()]);
          }
        }
        if (!rawRows.length) fail('未识别到可导入的数据行');

        const headerMap = new Map([
          ['客户', 'clientName'], ['客户姓名', 'clientName'], ['客户名称', 'clientName'], ['项目', 'clientName'],
          ['视频链接', 'videoUrl'], ['链接', 'videoUrl'], ['参考链接', 'videoUrl'], ['视频地址', 'videoUrl'], ['url', 'videoUrl'],
          ['标题', 'title'], ['视频标题', 'title'], ['主题', 'title'],
          ['行业', 'industry'], ['所属行业', 'industry'],
          ['档次', 'tier'], ['中高低端', 'tier'], ['客户档次', 'tier'], ['定位', 'tier'],
          ['视频类型', 'videoType'], ['类型', 'videoType'], ['形式', 'videoType'],
          ['标签', 'perfTags'], ['标签属性', 'perfTags'], ['效果标签', 'perfTags'], ['效果亮点', 'perfTags'], ['亮点', 'perfTags'],
          ['备注', 'note'], ['案例看点', 'note'], ['数据备注', 'note'], ['看点', 'note'], ['消耗', 'note'],
        ]);

        const firstRow = rawRows[0].map(c => clean(String(c || ''), 60).replace(/\s+/g, '').toLowerCase());
        const mappedHeaders = firstRow.map(h => headerMap.get(h) || '');
        const hasHeader = mappedHeaders.some(Boolean);
        const dataRows = hasHeader ? rawRows.slice(1) : rawRows;

        const existingRows = sql.prepare("SELECT url_norm FROM workspace_hot_videos WHERE deleted_at='' AND url_norm<>''").all();
        const seenNorms = new Set(existingRows.map(r => r.url_norm));
        const inserted = [];
        let skippedDuplicates = 0;
        let invalidRows = 0;

        sql.exec('BEGIN IMMEDIATE');
        try {
          const stmt = sql.prepare(
            `INSERT INTO workspace_hot_videos(
              id,client_id,client_name,title,video_url,url_norm,industry,tier,video_type,perf_tags,custom_tags,note,created_by,created_at,updated_at,deleted_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'')`
          );
          for (const cols of dataRows) {
            if (!cols || !cols.some(c => String(c || '').trim())) continue;
            let obj = {clientName: '', videoUrl: '', title: '', industry: '', tier: '', videoType: '', perfTags: [], note: ''};
            if (hasHeader) {
              cols.forEach((val, idx) => {
                const k = mappedHeaders[idx];
                if (!k) return;
                if (k === 'perfTags') obj.perfTags = parseTagList(val);
                else obj[k] = clean(String(val || ''), 1000);
              });
            } else {
              const urlColIdx = cols.findIndex(c => /https?:\/\//i.test(String(c || '')));
              if (urlColIdx === -1) {
                invalidRows += 1;
                continue;
              }
              obj.videoUrl = String(cols[urlColIdx] || '');
              if (cols.length >= 2) {
                const otherCols = cols.filter((_, i) => i !== urlColIdx);
                obj.clientName = clean(String(otherCols[0] || ''), 120);
                if (otherCols[1]) {
                  if (/高消耗|高互动|高转化|低成本|强人设|爆款|口播|混剪|高端|中端|低端/.test(String(otherCols[1]))) {
                    obj.perfTags = parseTagList(otherCols[1]);
                  } else {
                    obj.note = clean(String(otherCols[1]), 600);
                  }
                }
                if (otherCols[2]) obj.note = obj.note ? `${obj.note} · ${clean(String(otherCols[2]), 300)}` : clean(String(otherCols[2]), 600);
              }
            }

            const {videoUrl, norm, title} = extractVideoUrlAndTitle(obj.videoUrl, obj.title);
            if (!videoUrl || !norm) {
              invalidRows += 1;
              continue;
            }
            if (seenNorms.has(norm)) {
              skippedDuplicates += 1;
              continue;
            }
            seenNorms.add(norm);

            const cli = matchClientForVideo('', obj.clientName, obj.industry || defaults.industry);
            const tier = clean(obj.tier, 40) || defaults.tier;
            const videoType = clean(obj.videoType, 40) || defaults.videoType;
            const perfTags = obj.perfTags.length ? obj.perfTags : defaults.perfTags;
            const id = randomUUID();
            stmt.run(
              id, cli.clientId, cli.clientName, title, videoUrl, norm, cli.industry, tier, videoType,
              JSON.stringify(perfTags), '[]', clean(obj.note, 800), actorName, now, now
            );
            inserted.push({id, clientName: cli.clientName, title, videoUrl});
          }
          sql.exec('COMMIT');
        } catch (err) {
          sql.exec('ROLLBACK');
          throw err;
        }
        return json({
          created: inserted.length,
          skippedDuplicates,
          invalidRows,
          items: inserted,
        }, 201);
      }

      if (action === 'reorder') {
        const orderedIds = Array.isArray(input.orderedIds) ? input.orderedIds.map(x => clean(String(x || ''), 120)).filter(Boolean) : [];
        if (!orderedIds.length) fail('缺少排序列表');
        sql.exec('BEGIN IMMEDIATE');
        try {
          const stmt = sql.prepare("UPDATE workspace_hot_videos SET sort_order=?, updated_at=? WHERE id=? AND deleted_at=''");
          orderedIds.forEach((vid, idx) => stmt.run(idx + 1, now, vid));
          sql.exec('COMMIT');
        } catch (err) {
          sql.exec('ROLLBACK');
          throw err;
        }
        return json({reordered: orderedIds.length});
      }

      // action === 'save'
      const id = clean(String(input.id || ''), 120);
      const prior = id ? sql.prepare("SELECT * FROM workspace_hot_videos WHERE id=? AND deleted_at=''").get(id) : null;
      if (id && !prior) fail('找不到该跑量视频记录', 404);

      const {videoUrl, norm, title} = extractVideoUrlAndTitle(
        input.videoUrl !== undefined ? input.videoUrl : prior?.video_url,
        input.title !== undefined ? input.title : prior?.title
      );
      if (!videoUrl || !norm) fail('请填写有效的 http:// 或 https:// 视频链接（支持直接粘贴抖音分享口令）');

      const dup = sql.prepare("SELECT id FROM workspace_hot_videos WHERE url_norm=? AND deleted_at='' AND id<>?").get(norm, id || '');
      if (dup) fail('跑量库中已存在相同的视频链接', 409);

      const cli = matchClientForVideo(
        input.clientId !== undefined ? clean(String(input.clientId || ''), 100) : (prior?.client_id || ''),
        input.clientName !== undefined ? clean(String(input.clientName || ''), 120) : (prior?.client_name || ''),
        input.industry !== undefined ? clean(String(input.industry || ''), 40) : (prior?.industry || '')
      );
      const industry = input.industry !== undefined && input.industry === '' && prior ? '' : cli.industry;
      const tier = input.tier !== undefined ? clean(String(input.tier || ''), 40) : (prior?.tier || '');
      const videoType = input.videoType !== undefined ? clean(String(input.videoType || ''), 40) : (prior?.video_type || '');
      const perfTags = input.perfTags !== undefined ? parseTagList(input.perfTags) : parseJsonArr(prior?.perf_tags);
      const customTags = input.customTags !== undefined ? parseTagList(input.customTags) : parseJsonArr(prior?.custom_tags);
      const note = input.note !== undefined ? clean(String(input.note || ''), 800) : (prior?.note || '');

      if (!id) {
        const newId = randomUUID();
        const maxSort = Number(sql.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM workspace_hot_videos WHERE deleted_at=''").get()?.m || 0);
        sql.prepare(
          `INSERT INTO workspace_hot_videos(
            id,client_id,client_name,title,video_url,url_norm,industry,tier,video_type,perf_tags,custom_tags,note,sort_order,created_by,created_at,updated_at,deleted_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'')`
        ).run(
          newId, cli.clientId, cli.clientName, title, videoUrl, norm, industry, tier, videoType,
          JSON.stringify(perfTags), JSON.stringify(customTags), note, maxSort + 1, actorName, now, now
        );
        const created = sql.prepare('SELECT * FROM workspace_hot_videos WHERE id=?').get(newId);
        return json({video: mapHotVideoRow(created)}, 201);
      }

      sql.prepare(
        `UPDATE workspace_hot_videos
         SET client_id=?, client_name=?, title=?, video_url=?, url_norm=?, industry=?, tier=?, video_type=?,
             perf_tags=?, custom_tags=?, note=?, updated_at=?
         WHERE id=?`
      ).run(
        cli.clientId, cli.clientName, title, videoUrl, norm, industry, tier, videoType,
        JSON.stringify(perfTags), JSON.stringify(customTags), note, now, id
      );
      const updated = sql.prepare('SELECT * FROM workspace_hot_videos WHERE id=?').get(id);
      return json({video: mapHotVideoRow(updated)});
    }
  }

  return json({error: '此操作不可用'}, 405);
}
