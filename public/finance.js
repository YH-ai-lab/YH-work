'use strict';

const byId = id => document.getElementById(id);
const filterForm = byId('filters');
const entryForm = byId('entry-form');
const entryDialog = byId('entry-dialog');
const importDialog = byId('import-dialog');
const trashDialog = byId('trash-dialog');
const tplDialog = byId('fixed-templates-dialog');
const fixedExpDialog = byId('fixed-expense-dialog');
const reimburseDialog = byId('reimburse-dialog');
const confirmDialog = byId('confirm-dialog');

const FINANCE_TABS = ['ledger', 'fixed', 'reimburse', 'commission', 'accounts', 'audit'];
const PAGE_SIZE = 50;
const currency = new Intl.NumberFormat('zh-CN', {style: 'currency', currency: 'CNY'});
const formatMoney = cents => cents === null || cents === undefined ? '—' : currency.format(cents / 100);
const toYuanInput = cents => cents === null || cents === undefined ? '' : (cents / 100).toFixed(2);
const parseYuanInput = str => {
  const clean = String(str ?? '').trim();
  if (!clean) return null;
  const num = Number(clean);
  return Number.isFinite(num) ? Math.round(num * 100) : null;
};

const localToday = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

const shiftMonthStr = (ym, delta) => {
  const [y, m] = String(ym || localToday().slice(0, 7)).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
};

const cycleLabel = (idx, settleMonth = '') => {
  const n = Number(idx);
  if (Number.isFinite(n) && n > 60) {
    return settleMonth ? `${settleMonth} 月度周期` : '月度周期';
  }
  return `第 ${Number.isFinite(n) && n > 0 ? n : 1} 月`;
};

const formatDateTime = iso => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).format(d);
};

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const choice = (value, label = value) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;

function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < arr.length; i += chunkSize) {
    binary += String.fromCharCode(...arr.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const MODULE_LABELS = {ledger: '财务流水', fixed: '固定支出', reimbursement: '报销管理', commission: '提成核算', production: '素材统计表', attendance: '考勤管理', account: '账号管理'};
const ACTION_LABELS = {
  create: '新增',
  update: '修改',
  toggle_status: '核对状态切换',
  toggle_settlement: '款项状态核销',
  batch_status: '批量确认/撤回',
  batch_delete: '批量删除',
  restore: '回收站恢复',
  purge: '彻底清除',
  reorder: '调整行排序',
  import: '表格导入',
  mark_paid: '标记已付款/打款',
  generate_month: '生成月度固定支出',
  create_template: '新增固定模板',
  update_template: '修改固定模板',
  delete_template: '删除固定模板',
  add_category: '新增自定义类目',
  delete: '删除单据',
};

let ledger = null;
let visible = [];
let page = 0;
let currentEntry = null;
let selectedIds = new Set();
let trashEntries = [];
let trashSelected = new Set();
let pendingImportPayload = null;
let editingTemplate = null;
let currentFixedExp = null;
let currentReimburse = null;
let currentReimburseVouchers = [];
let confirmCallback = null;
let confirmInputMode = false;
let activeTab = 'ledger';
let commSubtab = 'todo';
let initialQueryApplied = false;

const COL_ORDER_KEY = 'zl-finance-col-order-v1';
const COL_WIDTH_KEY = 'zl-finance-col-widths-v1';
const CORE_BALANCE_ACCOUNTS = [
  '公司对公',
  '公司对私',
  '渠道A对公备款',
  '渠道A对私备款',
  '渠道B对公备款',
  '渠道B对私备款',
  '渠道C对公备款',
  '渠道C对私备款',
];

const LEDGER_COLUMNS = [
  {key: 'date', label: '日期', width: 104, numeric: false, tdClass: 'date', sortVal: r => r.date || '', csvVal: r => r.date || '', render: r => escapeHtml(r.date)},
  {
    key: 'customer', label: '客户名称', width: 175, numeric: false, tdClass: '',
    sortVal: r => r.customer || '', csvVal: r => r.customer || '',
    render: (r, ctx) => {
      const nameHtml = r.customerId
        ? `<a class="entity-link" href="/workspace?client=${encodeURIComponent(r.customerId)}">${escapeHtml(r.customer || '—')}</a>`
        : `<span>${escapeHtml(r.customer || '—')}</span>`;
      const crmHtml = ctx.crmName
        ? (r.customerId
          ? `<a class="hint entity-link" href="/workspace?client=${encodeURIComponent(r.customerId)}">CRM · ${escapeHtml(ctx.crmName)}</a>`
          : `<span class="hint">CRM · ${escapeHtml(ctx.crmName)}</span>`)
        : '';
      return `${nameHtml}${ctx.syncTag}${crmHtml}`;
    },
  },
  {key: 'accountName', label: '账户名称', width: 150, numeric: false, tdClass: '', sortVal: r => r.accountName || '', csvVal: r => r.accountName || '', render: r => escapeHtml(r.accountName || '—')},
  {key: 'accountId', label: '账户ID', width: 155, numeric: false, tdClass: 'mono', sortVal: r => r.accountId || '', csvVal: r => r.accountId || '', render: r => escapeHtml(r.accountId || '—')},
  {key: 'agency', label: '代理商', width: 96, numeric: false, tdClass: '', sortVal: r => r.agency || '', csvVal: r => r.agency || '', render: r => escapeHtml(r.agency || '—')},
  {key: 'account', label: '变动账户', width: 120, numeric: false, tdClass: '', sortVal: r => r.account || '', csvVal: r => r.account || '', render: r => escapeHtml(r.account || '—')},
  {key: 'direction', label: '方向', width: 64, numeric: false, tdClass: '', sortVal: r => r.direction || '', csvVal: r => r.direction || '', render: r => escapeHtml(r.direction || '—')},
  {
    key: 'amountCents', label: '变动金额（元）', width: 130, numeric: true,
    tdClass: r => ['money', r.amountCents > 0 ? 'positive' : r.amountCents < 0 ? 'negative' : ''].filter(Boolean).join(' '),
    sortVal: r => r.amountCents, csvVal: r => toYuanInput(r.amountCents),
    render: (r, ctx) => `${formatMoney(r.amountCents)}${ctx.signMismatch ? '<span class="sign-warn" title="方向与金额正负号不一致（仅提醒，不阻断确认）"></span>' : ''}`,
  },
  {key: 'performanceCents', label: '绩效金额', width: 112, numeric: true, tdClass: 'money', sortVal: r => r.performanceCents, csvVal: r => toYuanInput(r.performanceCents), render: r => formatMoney(r.performanceCents)},
  {key: 'rechargeCents', label: '充值金额', width: 112, numeric: true, tdClass: 'money', sortVal: r => r.rechargeCents, csvVal: r => toYuanInput(r.rechargeCents), render: r => formatMoney(r.rechargeCents)},
  {key: 'rebateRate', label: '返点系数', width: 88, numeric: false, tdClass: '', sortVal: r => r.rebateRate || '', csvVal: r => r.rebateRate || '', render: r => escapeHtml(r.rebateRate || '—')},
  {key: 'category', label: '类型', width: 105, numeric: false, tdClass: '', sortVal: r => r.category || '', csvVal: r => r.category || '', render: r => `${escapeHtml(r.category || '—')}${r.renewalMonth ? `<br><small class="muted">续费 ${escapeHtml(r.renewalMonth)}</small>` : ''}`},
  {key: 'note', label: '备注', width: 220, numeric: false, tdClass: 'note-cell', sortVal: r => r.note || '', csvVal: r => r.note || '', render: r => escapeHtml(r.note || '—')},
  {key: 'customerRebate', label: '客户返点', width: 88, numeric: false, tdClass: '', sortVal: r => r.customerRebate || '', csvVal: r => r.customerRebate || '', render: r => escapeHtml(r.customerRebate || '—')},
  {key: 'settlementStatus', label: '款项状态', width: 118, numeric: false, tdClass: '', sortVal: r => r.settlementStatus || '正常', csvVal: r => r.settlementStatus || '正常', render: (r, ctx) => ctx.settleControl},
];
const LEDGER_COL_MAP = new Map(LEDGER_COLUMNS.map(c => [c.key, c]));

function loadColumnOrder() {
  const defaults = LEDGER_COLUMNS.map(c => c.key);
  try {
    const saved = JSON.parse(localStorage.getItem(COL_ORDER_KEY) || 'null');
    if (Array.isArray(saved)) {
      const valid = saved.filter(k => LEDGER_COL_MAP.has(k));
      const missing = defaults.filter(k => !valid.includes(k));
      const merged = [...new Set([...valid, ...missing])];
      if (merged.length === defaults.length) return merged;
    }
  } catch {}
  return defaults;
}

function loadColumnWidths() {
  const widths = {};
  for (const col of LEDGER_COLUMNS) widths[col.key] = col.width;
  try {
    const saved = JSON.parse(localStorage.getItem(COL_WIDTH_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      for (const col of LEDGER_COLUMNS) {
        const w = Number(saved[col.key]);
        if (Number.isFinite(w) && w >= 56 && w <= 600) widths[col.key] = Math.round(w);
      }
    }
  } catch {}
  return widths;
}

function saveColumnOrder() {
  try { localStorage.setItem(COL_ORDER_KEY, JSON.stringify(columnOrder)); } catch {}
}

function saveColumnWidths() {
  try { localStorage.setItem(COL_WIDTH_KEY, JSON.stringify(columnWidths)); } catch {}
}

const LEDGER_VIEW_KEY = 'zl_fin_ledger_view_v1';
const PRESET_PAGE_SIZES = new Set([10, 20, 30, 50, 100, 200, 500, 0]);
function loadLedgerViewPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LEDGER_VIEW_KEY) || '{}');
    const ps = Number(raw.pageSize);
    return {
      pageSize: Number.isInteger(ps) && ps >= 0 && ps <= 5000 ? ps : PAGE_SIZE,
      compact: Boolean(raw.compact),
      expanded: Boolean(raw.expanded),
    };
  } catch {
    return {pageSize: PAGE_SIZE, compact: false, expanded: false};
  }
}
function saveLedgerViewPrefs() {
  try {
    localStorage.setItem(LEDGER_VIEW_KEY, JSON.stringify({
      pageSize,
      compact: ledgerCompact,
      expanded: ledgerExpanded,
    }));
  } catch {}
}

let columnOrder = loadColumnOrder();
let columnWidths = loadColumnWidths();
let colSort = {key: '', dir: ''};
const initialViewPrefs = loadLedgerViewPrefs();
let pageSize = initialViewPrefs.pageSize;
let ledgerCompact = initialViewPrefs.compact;
let ledgerExpanded = initialViewPrefs.expanded;
let ledgerQuickKind = '';
let activeCell = null;
let draggedColKey = '';
let draggedRowId = '';
let isResizingCol = false;

function syncLedgerViewControls() {
  const setAttr = (el, k, v) => { if (el && typeof el.setAttribute === 'function') el.setAttribute(k, v); };
  const toggleCls = (el, k, v) => { if (el?.classList && typeof el.classList.toggle === 'function') el.classList.toggle(k, v); };
  const scrollEl = byId('ledger-scroll');
  if (scrollEl) {
    toggleCls(scrollEl, 'is-compact', ledgerCompact);
    toggleCls(scrollEl, 'is-expanded', ledgerExpanded);
  }
  const compactBtn = byId('toggle-ledger-compact');
  if (compactBtn) {
    toggleCls(compactBtn, 'is-active', ledgerCompact);
    setAttr(compactBtn, 'aria-pressed', ledgerCompact ? 'true' : 'false');
  }
  const expandBtn = byId('toggle-ledger-expand');
  if (expandBtn) {
    toggleCls(expandBtn, 'is-active', ledgerExpanded);
    setAttr(expandBtn, 'aria-pressed', ledgerExpanded ? 'true' : 'false');
    expandBtn.textContent = ledgerExpanded ? '恢复固定高度' : '整页展开';
  }
  const sel = byId('page-size');
  const customInput = byId('page-size-custom');
  if (sel && customInput) {
    if (PRESET_PAGE_SIZES.has(pageSize)) {
      sel.value = String(pageSize);
      customInput.hidden = true;
    } else {
      sel.value = 'custom';
      customInput.hidden = false;
      customInput.value = String(pageSize);
    }
  }
  const kindBtns = typeof document.querySelectorAll === 'function' ? document.querySelectorAll('[data-ledger-kind]') : [];
  for (const btn of kindBtns || []) {
    const active = (btn.dataset?.ledgerKind || '') === ledgerQuickKind;
    toggleCls(btn, 'is-active', active);
    setAttr(btn, 'aria-pressed', active ? 'true' : 'false');
  }
}

function currentPageRows() {
  return pageSize > 0 ? visible.slice(page * pageSize, (page + 1) * pageSize) : visible;
}

function sortEntries(list) {
  if (colSort.key) {
    const col = LEDGER_COL_MAP.get(colSort.key);
    if (col) {
      const mul = colSort.dir === 'desc' ? -1 : 1;
      return [...list].sort((a, b) => {
        const va = col.sortVal(a);
        const vb = col.sortVal(b);
        if (col.numeric) {
          const na = va === null || va === undefined ? null : Number(va);
          const nb = vb === null || vb === undefined ? null : Number(vb);
          if (na === null && nb === null) return 0;
          if (na === null) return 1;
          if (nb === null) return -1;
          return (na - nb) * mul;
        }
        return String(va ?? '').localeCompare(String(vb ?? ''), 'zh-CN') * mul;
      });
    }
  }
  return [...list].sort((a, b) => {
    const ao = Number.isFinite(a.sortOrder);
    const bo = Number.isFinite(b.sortOrder);
    if (ao && bo && a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    if (ao !== bo) return ao ? 1 : -1;
    return String(b.date || '').localeCompare(String(a.date || '')) ||
      ((b.source?.row || 0) - (a.source?.row || 0)) ||
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
}

let noticeTimer = null;
function message(node, text = '', error = false) {
  if (!node) return;
  if (node.id === 'notice') {
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    const msg = String(text || '').trim();
    if (!msg) {
      node.classList.remove('is-visible', 'error', 'is-success');
      try { if (node.hasAttribute('popover') && node.matches(':popover-open')) node.hidePopover(); } catch {}
      return;
    }
    node.textContent = msg;
    node.classList.toggle('error', Boolean(error));
    node.classList.toggle('is-success', !error);
    try { if (node.hasAttribute('popover') && !node.matches(':popover-open')) node.showPopover(); } catch {}
    node.classList.add('is-visible');
    noticeTimer = setTimeout(() => {
      node.classList.remove('is-visible');
      try { if (node.hasAttribute('popover') && node.matches(':popover-open')) node.hidePopover(); } catch {}
    }, error ? 6500 : 3800);
    return;
  }
  node.textContent = text;
  node.classList.toggle('error', Boolean(error));
}

byId('notice')?.addEventListener('click', () => message(byId('notice')));

async function withButtonBusy(btn, fn) {
  if (btn?.disabled) return;
  if (btn) {
    btn.disabled = true;
    btn.classList.add('is-loading');
  }
  try {
    return await fn();
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('is-loading');
    }
  }
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

async function request(path = '', payload, method) {
  const opts = payload === undefined && method !== 'POST'
    ? {cache: 'no-store'}
    : {
      method: method || 'POST',
      headers: {'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify(payload ?? {}),
    };
  const reply = await fetch('/api/finance' + path, opts);
  const response = await reply.json().catch(() => ({}));
  if (!reply.ok) {
    throw Object.assign(new Error(response.error || '暂时无法连接财务中心，请刷新重试'), {status: reply.status});
  }
  return response;
}

function isEditor() {
  return ledger?.account?.role === 'editor';
}

function showLogin() {
  ledger = null;
  visible = [];
  selectedIds.clear();
  for (const dlg of document.querySelectorAll('dialog[open]')) {
    dlg.close();
  }
  byId('workspace').hidden = true;
  byId('account').hidden = true;
  window.ZLNotifications?.unmount();
  byId('login').hidden = false;
}

function replaceOptions(id, values, placeholder) {
  const select = byId(id);
  if (!select) return;
  const previous = select.value;
  select.innerHTML = (placeholder ? choice('', placeholder) : '') + values.map(v => choice(v)).join('');
  if (previous && values.includes(previous)) select.value = previous;
}

const uniqueLedgerValues = key => [...new Set((ledger?.entries || []).map(r => r[key]).filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, 'zh-CN'));

function switchTab(tab) {
  if (!FINANCE_TABS.includes(tab)) tab = 'ledger';
  const changed = activeTab !== tab;
  activeTab = tab;
  for (const btn of document.querySelectorAll('.tab-btn')) {
    const isTarget = btn.dataset.tab === tab;
    btn.classList.toggle('active', isTarget);
    btn.setAttribute('aria-selected', isTarget ? 'true' : 'false');
  }
  for (const panel of FINANCE_TABS) {
    const el = byId('panel-' + panel);
    if (!el) continue;
    el.hidden = panel !== tab;
    if (panel === tab && changed && !prefersReducedMotion()) {
      el.classList.remove('panel-enter');
      requestAnimationFrame(() => el.classList.add('panel-enter'));
    }
  }
  if (location.hash !== '#' + tab) history.replaceState(null, '', '#' + tab);
  if (ledger) {
    if (tab === 'ledger') renderLedger();
    else if (tab === 'fixed') renderFixed();
    else if (tab === 'reimburse') renderReimburse();
    else if (tab === 'commission') void loadCommission();
    else if (tab === 'accounts') void loadCommission('accounts');
    else if (tab === 'audit') loadAudit();
  }
}

async function load() {
  try {
    ledger = await request();
    ledger.entries = sortEntries(ledger.entries);
    byId('login').hidden = true;
    byId('workspace').hidden = false;
    byId('account').hidden = false;
    byId('account-name').textContent = ledger.account.name;
    byId('account-role').textContent = isEditor() ? '编辑权限' : '只读查看';
    window.ZL_SHELL?.setRole(ledger.account.role);

    const editor = isEditor();
    for (const id of ['open-import', 'open-trash', 'new-renewal-entry', 'new-entry', 'manage-fixed-templates', 'generate-fixed-month', 'new-fixed-expense', 'new-reimburse', 'tab-btn-accounts', 'open-comm-rules', 'open-comm-adj', 'toggle-comm-lock', 'open-manual-deal', 'open-comm-renewal', 'open-manual-cycle']) {
      const node = byId(id);
      if (node) node.hidden = !editor;
    }

    byId('trash-count').textContent = String(ledger.trashCount || 0);
    byId('tab-count-ledger').textContent = String(ledger.entries.length);
    byId('tab-count-fixed').textContent = String(ledger.fixedExpenses.length);
    byId('tab-count-reimburse').textContent = String(ledger.reimbursements.length);

    replaceOptions('categories', uniqueLedgerValues('category'), '全部类型');
    replaceOptions('category-list', [...new Set(['续费服务费', ...uniqueLedgerValues('category')])].sort((a, b) => a.localeCompare(b, 'zh-CN')));
    const bankAccountOptions = [...new Set([...CORE_BALANCE_ACCOUNTS, ...uniqueLedgerValues('account')])]
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
    replaceOptions('bank-accounts', bankAccountOptions, '全部账户');
    replaceOptions('agencies', uniqueLedgerValues('agency'), '全部代理商');
    replaceOptions('fixed-filter-category', ledger.categories.fixed, '全部类目');
    replaceOptions('tpl-category', ledger.categories.fixed);
    replaceOptions('fixed-exp-category', ledger.categories.fixed);
    replaceOptions('reimburse-filter-category', ledger.categories.reimbursement, '全部类目');
    replaceOptions('reimburse-category', ledger.categories.reimbursement);

    const fixedMonthInput = byId('fixed-month');
    if (!fixedMonthInput.value) fixedMonthInput.value = localToday().slice(0, 7);
    const commMonthInput = byId('comm-month');
    if (commMonthInput && !commMonthInput.value) commMonthInput.value = shiftMonthStr(localToday().slice(0, 7), -1);

    // Prune stale selections
    const liveIds = new Set(ledger.entries.map(e => e.id));
    for (const id of [...selectedIds]) {
      if (!liveIds.has(id)) selectedIds.delete(id);
    }

    const qp = new URLSearchParams(location.search);
    const queryTab = qp.get('tab') || '';
    const querySearch = qp.get('search') || '';
    if (!initialQueryApplied && querySearch) {
      initialQueryApplied = true;
      if (filterForm?.elements?.search) filterForm.elements.search.value = querySearch;
    }
    const hashTab = location.hash.replace(/^#/, '');
    const initialTab = [queryTab, querySearch ? 'ledger' : '', hashTab, activeTab].find(t => FINANCE_TABS.includes(t)) || 'ledger';
    switchTab(initialTab);
    window.ZLNotifications?.mount(byId('finance-notif-slot'), {
      account: ledger.account,
      onNavigate(item) {
        if (item?.targetType === 'finance_deals') { switchTab('commission'); return true; }
        if (item?.targetType === 'finance_reimburse') { switchTab('reimburse'); return true; }
        return false;
      },
    });
    if (activeTab !== 'commission' && activeTab !== 'accounts') {
      request('/commission?month=' + encodeURIComponent(byId('comm-month')?.value || localToday().slice(0, 7))).then(d => {
        const pendingDeals = (d.deals || []).filter(x => x.verify_status === '待财务核实').length;
        const badge = byId('tab-count-commission');
        if (badge) badge.textContent = String(pendingDeals);
      }).catch(() => {});
    }
    message(byId('notice'));
  } catch (error) {
    if (error.status === 403) {
      location.replace('/my/');
      return;
    }
    if (error.status === 401) {
      showLogin();
      message(byId('notice'));
    } else {
      message(byId('notice'), error.message, true);
    }
  }
}

/* ==================== 1. 财务流水 ==================== */
function renderLedgerHeader() {
  const colgroup = byId('ledger-colgroup');
  const thead = byId('ledger-head');
  if (!colgroup || !thead) return;
  colgroup.innerHTML = [
    '<col class="col-check">',
    '<col class="col-rownum">',
    ...columnOrder.map(k => `<col data-col-key="${escapeHtml(k)}">`),
    '<col class="col-status">',
    '<col class="col-op">',
  ].join('');
  const systemWidths = {'.col-check': 38, '.col-rownum': 58, '.col-status': 88, '.col-op': 74};
  for (const [sel, w] of Object.entries(systemWidths)) {
    const el = colgroup.querySelector(sel);
    if (el) el.style.width = `${w}px`;
  }
  for (const colEl of colgroup.querySelectorAll('col[data-col-key]')) {
    const w = columnWidths[colEl.dataset.colKey] || LEDGER_COL_MAP.get(colEl.dataset.colKey)?.width || 110;
    colEl.style.width = `${w}px`;
  }

  thead.innerHTML = `<tr>
    <th scope="col" class="col-check"><input type="checkbox" id="select-page" aria-label="全选本页"></th>
    <th scope="col" class="col-rownum">#</th>
    ${columnOrder.map(key => {
      const col = LEDGER_COL_MAP.get(key);
      if (!col) return '';
      const activeSort = colSort.key === col.key ? colSort.dir : '';
      const icon = activeSort === 'asc' ? '↑' : activeSort === 'desc' ? '↓' : '↕';
      const dirAttr = activeSort ? ` aria-sort-dir="${activeSort}"` : '';
      return `<th scope="col" draggable="true" data-col-key="${escapeHtml(col.key)}" class="${col.numeric ? 'money' : ''}" aria-sort="${activeSort === 'asc' ? 'ascending' : activeSort === 'desc' ? 'descending' : 'none'}"><div class="col-th-inner"><button type="button" class="col-sort-btn${col.numeric ? ' is-num' : ''}" data-sort-col="${escapeHtml(col.key)}"${dirAttr} title="点击排序，拖动表头可调整列顺序"><span>${escapeHtml(col.label)}</span><span class="col-sort-icon" aria-hidden="true">${icon}</span></button></div><span class="col-resizer" data-resize-col="${escapeHtml(col.key)}" title="拖动调整列宽"></span></th>`;
    }).join('')}
    <th scope="col" class="col-status">核对状态</th>
    <th scope="col" class="col-op">操作</th>
  </tr>`;
}

function renderAccountBalances() {
  const container = byId('account-balances');
  if (!container || !ledger) return;
  const buckets = new Map(CORE_BALANCE_ACCOUNTS.map(name => [name, {name, cents: 0, count: 0}]));
  for (const row of ledger.entries) {
    if (!row || row.deletedAt || row.status !== '已确认') continue;
    const bucket = buckets.get(row.account);
    if (!bucket) continue;
    bucket.cents += row.amountCents || 0;
    bucket.count += 1;
  }
  const activeAccount = filterForm?.account?.value || '';
  let totalCoreCents = 0;
  for (const item of buckets.values()) totalCoreCents += item.cents;
  const totalNode = byId('balance-fold-total');
  if (totalNode) {
    totalNode.textContent = formatMoney(totalCoreCents);
    totalNode.classList.toggle('positive', totalCoreCents > 0);
    totalNode.classList.toggle('negative', totalCoreCents < 0);
  }
  const activeBadge = byId('balance-fold-active');
  if (activeBadge) {
    activeBadge.hidden = !activeAccount;
    activeBadge.textContent = activeAccount ? `已筛选：${activeAccount}` : '';
  }
  const cards = CORE_BALANCE_ACCOUNTS.map(name => {
    const item = buckets.get(name);
    const isSelected = activeAccount === name;
    const toneClass = item.cents > 0 ? 'positive' : item.cents < 0 ? 'negative' : '';
    return `<div class="balance-card${isSelected ? ' is-active' : ''}" role="button" tabindex="0" data-balance-account="${escapeHtml(name)}" aria-pressed="${isSelected ? 'true' : 'false'}" title="点击筛选「${escapeHtml(name)}」流水，再次点击取消筛选">
      <dt>${escapeHtml(name)}</dt>
      <dd class="${toneClass}">${formatMoney(item.cents)}<span class="hint">${item.count} 笔已确认</span></dd>
    </div>`;
  });
  container.innerHTML = cards.join('');
}

function renderLedger() {
  if (!ledger) return;
  renderAccountBalances();
  const f = Object.fromEntries(new FormData(filterForm));
  const query = (f.search || '').normalize('NFKC').trim().toLowerCase();
  const customerNames = new Map(ledger.customers.map(({id, name}) => [id, name]));

  const filtered = ledger.entries.filter(row => {
    if (f.from && row.date < f.from) return false;
    if (f.to && row.date > f.to) return false;
    if (ledgerQuickKind === 'recharge') {
      const hasRech = String(row.category || '').includes('充值') || (row.rechargeCents !== null && row.rechargeCents !== undefined && Number(row.rechargeCents) !== 0);
      if (!hasRech) return false;
    } else if (ledgerQuickKind === 'income') {
      if (row.category !== '收款' && row.category !== '收入') return false;
    } else if (ledgerQuickKind === 'service') {
      if (!String(row.category || '').includes('服务费') && !String(row.category || '').includes('续费')) return false;
    } else if (ledgerQuickKind === 'refund') {
      if (!String(row.category || '').includes('退款')) return false;
    }
    if (f.category && row.category !== f.category) return false;
    if (f.account && row.account !== f.account) return false;
    if (f.agency && row.agency !== f.agency) return false;
    if (f.direction && row.direction !== f.direction) return false;
    if (f.status && row.status !== f.status) return false;
    if (f.settlementStatus === '__abnormal__') {
      if (row.settlementStatus !== '未回款' && row.settlementStatus !== '未充值') return false;
    } else if (f.settlementStatus === '__normal__') {
      if (row.settlementStatus === '未回款' || row.settlementStatus === '未充值') return false;
    } else if (f.settlementStatus && row.settlementStatus !== f.settlementStatus) {
      return false;
    }
    if (!query) return true;
    const hay = [
      row.customer, customerNames.get(row.customerId), row.accountName, row.accountId,
      row.agency, row.account, row.category, row.note, row.customerRebate,
    ].join(' ').normalize('NFKC').toLowerCase();
    return hay.includes(query);
  });
  visible = sortEntries(filtered);

  const excludeReserve = byId('exclude-reserve').checked;
  const summary = visible.reduce((acc, row) => {
    if (row.status === '待复核') acc.pending++;
    if (row.settlementStatus === '未回款') {
      acc.unpaidCount++;
      acc.unpaidCents += Math.abs(row.amountCents || 0);
    }
    if (row.settlementStatus === '未充值') {
      acc.unchargedCount++;
      acc.unchargedCents += Math.abs(row.amountCents || row.performanceCents || 0);
    }
    if (row.status === '已确认') {
      if (excludeReserve && (row.category === '备款' || row.category === '冲平')) return acc;
      const cents = row.amountCents || 0;
      if (cents > 0) acc.income += cents;
      else if (cents < 0) acc.expense += Math.abs(cents);
    }
    return acc;
  }, {pending: 0, unpaidCount: 0, unpaidCents: 0, unchargedCount: 0, unchargedCents: 0, income: 0, expense: 0});

  byId('pending-count').textContent = `${summary.pending} 笔`;
  byId('unpaid-summary').textContent = `${summary.unpaidCount} 笔${summary.unpaidCents ? ' · ' + formatMoney(summary.unpaidCents) : ''}`;
  byId('uncharged-summary').textContent = `${summary.unchargedCount} 笔${summary.unchargedCents ? ' · ' + formatMoney(summary.unchargedCents) : ''}`;
  byId('income').textContent = formatMoney(summary.income);
  const net = summary.income - summary.expense;
  byId('expense').innerHTML = `<span class="negative">${formatMoney(summary.expense)}</span><span class="hint">净额 ${formatMoney(net)}</span>`;

  for (const card of document.querySelectorAll('[data-kpi-filter]')) {
    const k = card.dataset.kpiFilter;
    const isActive = (k === 'pending' && f.status === '待复核')
      || (k === 'unpaid' && f.settlementStatus === '未回款')
      || (k === 'uncharged' && f.settlementStatus === '未充值');
    card.classList.toggle('is-active', isActive);
    card.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  }
  const moreBtn = byId('toggle-more-filters');
  if (moreBtn) {
    const moreCount = [f.from, f.to, f.account, f.agency, f.direction].filter(Boolean).length;
    moreBtn.textContent = moreCount ? `更多筛选 (${moreCount})` : '更多筛选';
    moreBtn.classList.toggle('is-active', moreCount > 0);
  }

  const sortStatusEl = byId('sheet-sort-status');
  const clearSortBtn = byId('clear-col-sort');
  if (sortStatusEl && clearSortBtn) {
    if (colSort.key) {
      const col = LEDGER_COL_MAP.get(colSort.key);
      sortStatusEl.textContent = `按「${col?.label || colSort.key}」${colSort.dir === 'asc' ? '升序 ↑' : '降序 ↓'}`;
      sortStatusEl.hidden = false;
      clearSortBtn.hidden = false;
    } else {
      sortStatusEl.hidden = true;
      clearSortBtn.hidden = true;
    }
  }

  renderLedgerHeader();

  const effectiveSize = pageSize > 0 ? pageSize : Math.max(1, visible.length);
  const pageCount = Math.max(1, Math.ceil(visible.length / effectiveSize));
  page = Math.min(page, pageCount - 1);
  const startIdx = pageSize > 0 ? page * pageSize : 0;
  const pageRows = currentPageRows();
  const editor = isEditor();

  byId('rows').innerHTML = pageRows.map((row, idx) => {
    const rowNumber = startIdx + idx + 1;
    const crmName = customerNames.get(row.customerId);
    const signMismatch = row.amountCents !== null && row.amountCents !== 0 && row.direction &&
      ((row.direction === '+' && row.amountCents < 0) || (row.direction === '-' && row.amountCents > 0));
    const isChecked = selectedIds.has(row.id);
    const syncTag = row.linkedType === 'fixed_expense'
      ? '<span class="badge-synced">固定支出</span>'
      : row.linkedType === 'reimbursement' ? '<span class="badge-synced">报销打款</span>' : '';
    const sVal = row.settlementStatus || '';
    const settleControl = editor
      ? `<select class="settle-select" data-settle-id="${escapeHtml(row.id)}" data-val="${escapeHtml(sVal)}" aria-label="款项状态">
          <option value="" ${sVal === '' ? 'selected' : ''}>正常</option>
          <option value="未回款" ${sVal === '未回款' ? 'selected' : ''}>未回款</option>
          <option value="未充值" ${sVal === '未充值' ? 'selected' : ''}>未充值</option>
          <option value="跨日已核销" ${sVal === '跨日已核销' ? 'selected' : ''}>跨日已核销</option>
          <option value="已结清" ${sVal === '已结清' ? 'selected' : ''}>已结清</option>
        </select>`
      : `<span class="pill ${sVal === '未回款' || sVal === '未充值' ? 'pending' : ''}">${escapeHtml(sVal || '正常')}</span>`;
    const statusPill = editor
      ? `<button type="button" class="pill-btn ${row.status === '待复核' ? 'pending' : 'confirmed'}" data-toggle-status="${escapeHtml(row.id)}" title="点击直接切换核对状态">${escapeHtml(row.status)}</button>`
      : `<span class="pill ${row.status === '待复核' ? 'pending' : ''}">${escapeHtml(row.status)}</span>`;

    const ctx = {crmName, syncTag, signMismatch, settleControl};
    const cellsHtml = columnOrder.map(key => {
      const col = LEDGER_COL_MAP.get(key);
      if (!col) return '';
      const cls = typeof col.tdClass === 'function' ? col.tdClass(row) : (col.tdClass || '');
      const isActive = activeCell && activeCell.rowId === row.id && activeCell.colKey === col.key;
      const fullCls = [cls, isActive ? 'cell-active' : ''].filter(Boolean).join(' ');
      const rawHint = col.key !== 'settlementStatus' ? col.csvVal(row, customerNames) : '';
      const titleAttr = rawHint ? ` title="${escapeHtml(rawHint)}"` : '';
      return `<td data-col-key="${escapeHtml(col.key)}"${fullCls ? ` class="${fullCls}"` : ''}${titleAttr}>${col.render(row, ctx)}</td>`;
    }).join('');

    return `<tr data-row-id="${escapeHtml(row.id)}" class="${isChecked ? 'is-selected' : ''}" ${editor ? 'draggable="true"' : ''}>
      <td class="col-check"><input type="checkbox" class="row-check" data-id="${escapeHtml(row.id)}" ${isChecked ? 'checked' : ''} ${editor ? '' : 'disabled'} aria-label="选择此行"></td>
      <td class="col-rownum${editor ? ' can-drag' : ''}"${editor ? ' title="拖动行号可上下调整行顺序"' : ''}><span class="row-num-wrap">${editor ? '<span class="row-grip" aria-hidden="true">⋮⋮</span>' : ''}<span>${rowNumber}</span></span></td>
      ${cellsHtml}
      <td class="col-status">${statusPill}</td>
      <td class="col-op"><button class="edit" type="button" data-entry="${escapeHtml(row.id)}">${editor ? '编辑' : '查看'}</button></td>
    </tr>`;
  }).join('') || `<tr><td class="empty" colspan="${columnOrder.length + 4}">没有找到符合当前筛选条件的流水。</td></tr>`;

  const fromIdx = visible.length ? startIdx + 1 : 0;
  const toIdx = startIdx + pageRows.length;
  byId('record-count').textContent = visible.length
    ? `显示第 ${fromIdx}–${toIdx} 条 · 共 ${visible.length} 笔`
    : '共 0 笔';
  const jumpEl = byId('page-jump');
  const totalEl = byId('page-total');
  if (jumpEl) {
    jumpEl.max = String(pageCount);
    jumpEl.value = String(page + 1);
    jumpEl.disabled = pageCount <= 1;
  }
  if (totalEl) totalEl.textContent = String(pageCount);
  if (byId('first-page')) byId('first-page').disabled = page === 0;
  byId('previous').disabled = page === 0;
  byId('next').disabled = page + 1 >= pageCount;
  if (byId('last-page')) byId('last-page').disabled = page + 1 >= pageCount;
  byId('export').disabled = !visible.length;
  syncLedgerViewControls();
  updateBatchBar(pageRows);
}

function updateBatchBar(pageRows = []) {
  const editor = isEditor();
  const pageCheck = byId('select-page');
  pageCheck.disabled = !editor || !pageRows.length;
  pageCheck.checked = pageRows.length > 0 && pageRows.every(r => selectedIds.has(r.id));

  const count = selectedIds.size;
  byId('batch-bar').hidden = !editor || count === 0;
  if (count > 0) {
    byId('selected-count').textContent = String(count);
    byId('filtered-total-count').textContent = String(visible.length);
    let sum = 0;
    for (const row of ledger.entries) {
      if (selectedIds.has(row.id) && row.amountCents !== null) sum += row.amountCents;
    }
    byId('selected-sum').textContent = `所选金额合计 ${formatMoney(sum)}`;
  }
}

async function handleToggleStatus(id, btn) {
  const row = ledger.entries.find(e => e.id === id);
  if (!row) return;
  const nextStatus = row.status === '待复核' ? '已确认' : '待复核';
  await withButtonBusy(btn, async () => {
    try {
      const res = await request('/entry/status', {id: row.id, revision: row.revision, status: nextStatus});
      row.status = res.status;
      row.revision = res.revision;
      renderLedger();
      const updatedTr = byId('rows')?.querySelector(`tr[data-row-id="${CSS.escape(row.id)}"]`);
      updatedTr?.classList.add('row-just-moved');
      message(byId('notice'), `已将 ${row.date} ${row.customer || ''} 设为「${res.status}」。`);
    } catch (error) {
      if (error.status === 401) { showLogin(); return; }
      message(byId('notice'), error.message, true);
      if (error.status === 400 && row.amountCents === null) showEntry(row);
      else if (error.status === 409) await load();
    }
  });
}

async function handleToggleSettlement(selectNode) {
  const id = selectNode.dataset.settleId;
  const row = ledger.entries.find(e => e.id === id);
  if (!row) return;
  const nextVal = selectNode.value;
  selectNode.disabled = true;
  try {
    const res = await request('/entry/settlement', {id: row.id, revision: row.revision, settlementStatus: nextVal});
    row.settlementStatus = res.settlementStatus;
    row.revision = res.revision;
    selectNode.dataset.val = res.settlementStatus;
    renderLedger();
    const updatedTr = byId('rows')?.querySelector(`tr[data-row-id="${CSS.escape(row.id)}"]`);
    updatedTr?.classList.add('row-just-moved');
    message(byId('notice'), `款项状态已更新为「${res.settlementStatus || '正常'}」。`);
  } catch (error) {
    selectNode.value = row.settlementStatus || '';
    if (error.status === 401) { showLogin(); return; }
    message(byId('notice'), error.message, true);
    if (error.status === 409) await load();
  } finally {
    selectNode.disabled = false;
  }
}

const isRenewalCategoryName = v => ['续费服务费', '服务费续费', '续费'].includes(String(v || '').trim());

function syncEntryRenewalFields({autoFill = false} = {}) {
  const isRenewal = isRenewalCategoryName(entryForm.category?.value);
  const wrap = byId('entry-renewal-month-wrap');
  if (wrap) wrap.hidden = !isRenewal;
  if (!isRenewal) return;
  const cust = (ledger?.customers || []).find(c => c.id === entryForm.customerId?.value);
  if (autoFill && cust) {
    if (!entryForm.customer.value.trim() || entryForm.customer.dataset.autoCust === '1') {
      entryForm.customer.value = cust.name;
      entryForm.customer.dataset.autoCust = '1';
    }
    entryForm.renewalMonth.value = cust.earliestRenewalMonth || (entryForm.date.value || localToday()).slice(0, 7);
    if (!entryForm.amount.value && cust.price > 0) {
      entryForm.amount.value = toYuanInput(Math.round(cust.price * 100));
      entryForm.performance.value = entryForm.amount.value;
    }
  } else if (!entryForm.renewalMonth.value) {
    entryForm.renewalMonth.value = cust?.earliestRenewalMonth || (entryForm.date.value || localToday()).slice(0, 7);
  }
}

async function showEntry(row = {}) {
  currentEntry = row;
  entryForm.reset();
  byId('entry-title').textContent = row.id ? '流水详情' : '新增流水';
  const sortedCustomers = [...ledger.customers].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  byId('customer-options').innerHTML = choice('', '暂不关联') + sortedCustomers.map(({id, name}) => choice(id, name)).join('');

  const fields = {
    ...row,
    date: row.date || localToday(),
    status: row.status || '待复核',
    settlementStatus: row.settlementStatus || '',
    amount: toYuanInput(row.amountCents),
    performance: toYuanInput(row.performanceCents),
    recharge: toYuanInput(row.rechargeCents),
    renewalMonth: row.renewalMonth || '',
  };
  delete entryForm.customer.dataset.autoCust;
  const editor = isEditor();
  for (const control of byId('entry-fields').querySelectorAll('[name]')) {
    control.value = fields[control.name] ?? '';
    control.disabled = !editor;
  }
  syncEntryRenewalFields({autoFill: false});
  byId('entry-save').hidden = !editor;
  byId('entry-updated').textContent = row.updatedBy ? `上次更新 · ${row.updatedBy}（${formatDateTime(row.updatedAt)}）` : '';

  byId('source').hidden = !row.source;
  byId('source-row-num').textContent = row.source?.row ?? '';
  byId('source-fields').innerHTML = Object.entries({
    '原表行号': row.source?.row,
    '原表日期': row.source?.date,
    '原客户名称': row.source?.customer,
    '账户名称': row.source?.accountName,
    '账户 ID': row.source?.accountId,
    '代理商': row.source?.agency,
    '变动账户': row.source?.account,
    '方向': row.source?.direction,
    '原表变动金额': row.source?.amount,
    '原表绩效金额': row.source?.performance,
    '原表充值金额': row.source?.recharge,
    '返点系数': row.source?.rebate,
    '原表类型': row.source?.category,
    '原表备注': row.source?.note,
    '客户返点': row.source?.customerRebate,
  }).filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('');

  const auditSec = byId('entry-audit-section');
  const auditList = byId('entry-audit-list');
  auditSec.hidden = true;
  auditList.replaceChildren();
  if (row.id) {
    request(`/audit?targetId=${encodeURIComponent(row.id)}&limit=30`).then(({logs}) => {
      if (!logs?.length) return;
      auditSec.hidden = false;
      auditList.innerHTML = logs.map(log => {
        const diffText = log.changes.map(c => `${c.label}: ${c.before} → ${c.after}`).join('；');
        return `<li><strong>${escapeHtml(formatDateTime(log.createdAt))}</strong> · ${escapeHtml(log.actorName)} · ${escapeHtml(ACTION_LABELS[log.action] || log.action)}${diffText ? `<div class="muted">${escapeHtml(diffText)}</div>` : ''}</li>`;
      }).join('');
    }).catch(() => {});
  }

  message(byId('entry-message'));
  entryDialog.showModal();
}

function exportCsv() {
  const csvField = value => {
    let text = String(value ?? '');
    if (typeof value !== 'number' && /^[\s\uFEFF]*[=+@-]/.test(text) && !/^[+-]?\d+(\.\d+)?$/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  const customerNames = new Map(ledger.customers.map(({id, name}) => [id, name]));
  const cols = columnOrder.map(k => LEDGER_COL_MAP.get(k)).filter(Boolean);
  const rows = [
    [...cols.map(c => c.label), '关联CRM档案', '核对状态', '原表行号'],
    ...visible.map(r => [
      ...cols.map(c => c.csvVal(r, customerNames)),
      customerNames.get(r.customerId) || '', r.status, r.source?.row ?? '',
    ]),
  ];
  const blob = new Blob(['\uFEFF', rows.map(row => row.map(csvField).join(',')).join('\r\n')], {type: 'text/csv;charset=utf-8'});
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `yh-work-ledger-${localToday()}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/* ==================== 2. 固定支出 ==================== */
function renderFixed() {
  if (!ledger) return;
  const f = Object.fromEntries(new FormData(byId('fixed-filters')));
  const allMonths = byId('fixed-all-months').checked;
  const q = (f.search || '').normalize('NFKC').trim().toLowerCase();

  const items = ledger.fixedExpenses.filter(item => {
    if (!allMonths && f.month && item.month !== f.month) return false;
    if (f.category && item.category !== f.category) return false;
    if (f.status && item.status !== f.status) return false;
    if (q && ![item.title, item.category, item.account, item.note].join(' ').toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => b.dueDate.localeCompare(a.dueDate) || b.updatedAt.localeCompare(a.updatedAt));

  let total = 0; let paid = 0; let unpaid = 0;
  for (const item of items) {
    total += item.amountCents || 0;
    if (item.status === '已付款') paid += item.amountCents || 0;
    else unpaid += item.amountCents || 0;
  }
  byId('fixed-total').textContent = formatMoney(total);
  byId('fixed-paid').textContent = formatMoney(paid);
  byId('fixed-unpaid').textContent = formatMoney(unpaid);
  byId('fixed-tpl-count').textContent = `${ledger.fixedTemplates.filter(t => t.active !== false).length} 项`;

  const editor = isEditor();
  byId('fixed-rows').innerHTML = items.map(item => `<tr>
    <td class="date">${escapeHtml(item.month)}</td>
    <td>${escapeHtml(item.category)}</td>
    <td>${escapeHtml(item.title)}${item.linkedEntryId ? '<span class="badge-synced">已同步流水</span>' : ''}</td>
    <td class="money negative">${formatMoney(item.amountCents)}</td>
    <td class="date">${escapeHtml(item.dueDate)}</td>
    <td class="date">${escapeHtml(item.paidDate || '—')}</td>
    <td>${escapeHtml(item.account || '—')}</td>
    <td><span class="pill ${item.status === '待付款' ? 'pending' : ''}">${escapeHtml(item.status)}</span></td>
    <td class="note-cell">${escapeHtml(item.note || '—')}</td>
    <td><div class="inline-ops">
      ${editor && item.status === '待付款' ? `<button type="button" class="edit" data-fixed-pay="${escapeHtml(item.id)}">标记已付</button>` : ''}
      <button type="button" class="edit" data-fixed-edit="${escapeHtml(item.id)}">${editor ? '编辑' : '查看'}</button>
    </div></td>
  </tr>`).join('') || '<tr><td class="empty" colspan="10">当前条件下暂无固定支出记录，可点击上方「固定模板管理」或「一键生成本月待付」。</td></tr>';

  // Historical ledger read-only reference
  const histRe = /(工资|社保|房租|物业|水电|宽带|税收|对公收费|手续费)/;
  const history = ledger.entries.filter(r =>
    !r.linkedType &&
    (allMonths || !f.month || r.date.startsWith(f.month)) &&
    (histRe.test(r.customer) || histRe.test(r.category) || histRe.test(r.note))
  );
  byId('fixed-history-count').textContent = String(history.length);
  byId('fixed-history-rows').innerHTML = history.map(r => `<tr>
    <td class="date">${escapeHtml(r.date)}</td>
    <td>${escapeHtml(r.customer || '—')}</td>
    <td>${escapeHtml(r.category || '—')}</td>
    <td>${escapeHtml(r.account || '—')}</td>
    <td class="money">${formatMoney(r.amountCents)}</td>
    <td class="note-cell">${escapeHtml(r.note || '—')}</td>
    <td><span class="pill ${r.status === '待复核' ? 'pending' : ''}">${escapeHtml(r.status)}</span></td>
  </tr>`).join('') || '<tr><td class="empty" colspan="7">该月份历史流水中无对应固定支出记录。</td></tr>';
}

function renderTemplatesTable() {
  const editor = isEditor();
  byId('tpl-rows').innerHTML = ledger.fixedTemplates.map(t => `<tr>
    <td>${escapeHtml(t.category)}</td>
    <td>${escapeHtml(t.title)}</td>
    <td class="money">${formatMoney(t.amountCents)}</td>
    <td>每月 ${t.dayOfMonth} 日</td>
    <td>${escapeHtml(t.account || '—')}</td>
    <td><span class="pill ${t.active === false ? 'rejected' : ''}">${t.active === false ? '停用' : '启用'}</span></td>
    <td>${editor ? `<div class="inline-ops">
      <button type="button" class="edit" data-tpl-edit="${escapeHtml(t.id)}">编辑</button>
      <button type="button" class="edit negative" data-tpl-del="${escapeHtml(t.id)}">删除</button>
    </div>` : '只读'}</td>
  </tr>`).join('') || '<tr><td class="empty" colspan="7">暂无固定模板，请在上方表单添加。</td></tr>';
}

function fillTemplateForm(tpl = null) {
  editingTemplate = tpl;
  const form = byId('tpl-form');
  form.reset();
  if (tpl) {
    form.category.value = tpl.category;
    form.title.value = tpl.title;
    form.amount.value = toYuanInput(tpl.amountCents);
    form.dayOfMonth.value = String(tpl.dayOfMonth || 15);
    form.account.value = tpl.account || '';
    form.active.value = tpl.active === false ? 'false' : 'true';
    form.note.value = tpl.note || '';
    byId('tpl-reset').hidden = false;
  } else {
    form.dayOfMonth.value = '15';
    form.active.value = 'true';
    byId('tpl-reset').hidden = true;
  }
}

function syncFixedPaidFields({autoFill = false} = {}) {
  const form = byId('fixed-expense-form');
  if (!form) return;
  const paid = form.status.value === '已付款';
  if (byId('fixed-paid-date-wrap')) byId('fixed-paid-date-wrap').hidden = !paid;
  if (byId('fixed-paid-account-wrap')) byId('fixed-paid-account-wrap').hidden = !paid;
  if (paid && autoFill && !form.paidDate.value) form.paidDate.value = localToday();
}

function openFixedExpenseModal(item = {}, forcePaid = false) {
  currentFixedExp = item;
  const form = byId('fixed-expense-form');
  form.reset();
  const today = localToday();
  const status = forcePaid ? '已付款' : (item.status || '待付款');
  form.month.value = item.month || byId('fixed-month').value || today.slice(0, 7);
  if (item.category) form.category.value = item.category;
  form.title.value = item.title || '';
  form.amount.value = toYuanInput(item.amountCents);
  form.dueDate.value = item.dueDate || today;
  form.status.value = status;
  form.paidDate.value = item.paidDate || (status === '已付款' ? today : '');
  form.account.value = item.account || '';
  form.note.value = item.note || '';
  syncFixedPaidFields({autoFill: status === '已付款'});

  const editor = isEditor();
  for (const el of form.querySelectorAll('input,select,textarea')) el.disabled = !editor;
  byId('fixed-exp-save').hidden = !editor;
  byId('fixed-exp-delete').hidden = !editor || !item.id;
  byId('fixed-exp-title').textContent = item.id ? (forcePaid ? '确认固定支出已付款' : '编辑固定支出') : '新增固定支出';
  message(byId('fixed-exp-message'));
  fixedExpDialog.showModal();
}

/* ==================== 3. 报销管理 ==================== */
function renderReimburse() {
  if (!ledger) return;
  const f = Object.fromEntries(new FormData(byId('reimburse-filters')));
  const q = (f.search || '').normalize('NFKC').trim().toLowerCase();

  const items = ledger.reimbursements.filter(item => {
    if (f.from && item.date < f.from) return false;
    if (f.to && item.date > f.to) return false;
    if (f.category && item.category !== f.category) return false;
    if (f.status && item.status !== f.status) return false;
    if (q && ![item.applicant, item.title, item.category, item.customerName, item.account, item.note].join(' ').toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt));

  let pendingCount = 0; let approvedSum = 0; let paidSum = 0; let rejectedCount = 0;
  for (const item of items) {
    if (item.status === '待审核') pendingCount++;
    else if (item.status === '待打款') approvedSum += item.amountCents || 0;
    else if (item.status === '已打款') paidSum += item.amountCents || 0;
    else if (item.status === '已驳回') rejectedCount++;
  }
  byId('reimburse-pending').textContent = `${pendingCount} 笔`;
  byId('reimburse-approved').textContent = formatMoney(approvedSum);
  byId('reimburse-paid').textContent = formatMoney(paidSum);
  byId('reimburse-rejected').textContent = `${rejectedCount} 笔`;

  const editor = isEditor();
  byId('reimburse-rows').innerHTML = items.map(item => {
    const statusCls = item.status === '待审核' ? 'pending' : item.status === '待打款' ? 'approved' : item.status === '已驳回' ? 'rejected' : '';
    const voucherHtml = (item.vouchers || []).length
      ? item.vouchers.map(v => `<a href="/api/finance/attachments?id=${encodeURIComponent(v.id)}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.name)}</a>`).join(' / ')
      : '—';
    const quickOps = editor ? (
      item.status === '待审核'
        ? `<button type="button" class="edit" data-reimb-step="${escapeHtml(item.id)}" data-next="待打款">通过</button>
           <button type="button" class="edit negative" data-reimb-step="${escapeHtml(item.id)}" data-next="已驳回">驳回</button>`
        : item.status === '待打款'
          ? `<button type="button" class="edit" data-reimb-pay="${escapeHtml(item.id)}">标记已打款</button>`
          : ''
    ) : '';

    return `<tr>
      <td class="date">${escapeHtml(item.date)}</td>
      <td>${escapeHtml(item.applicant)}</td>
      <td>${escapeHtml(item.category)}</td>
      <td>${escapeHtml(item.title)}${item.linkedBatchId ? '<span class="badge-synced">外拍联动</span>' : ''}${item.linkedEntryId ? '<span class="badge-synced">已同步流水</span>' : ''}</td>
      <td>${escapeHtml(item.customerName || '—')}</td>
      <td class="money negative">${formatMoney(item.amountCents)}</td>
      <td>${escapeHtml([item.account, item.paidDate].filter(Boolean).join(' · ') || '—')}</td>
      <td>${voucherHtml}</td>
      <td><span class="pill ${statusCls}">${escapeHtml(item.status)}</span></td>
      <td><div class="inline-ops">${quickOps}<button type="button" class="edit" data-reimb-edit="${escapeHtml(item.id)}">${editor ? '编辑' : '查看'}</button></div></td>
    </tr>`;
  }).join('') || '<tr><td class="empty" colspan="10">当前条件下暂无报销单记录。</td></tr>';

  const histRe = /(报销|演员费|合成天下)/;
  const history = ledger.entries.filter(r =>
    !r.linkedType &&
    (!f.from || r.date >= f.from) &&
    (!f.to || r.date <= f.to) &&
    (histRe.test(r.customer) || histRe.test(r.category) || histRe.test(r.note))
  );
  byId('reimburse-history-count').textContent = String(history.length);
  byId('reimburse-history-rows').innerHTML = history.map(r => `<tr>
    <td class="date">${escapeHtml(r.date)}</td>
    <td>${escapeHtml(r.customer || '—')}</td>
    <td>${escapeHtml(r.category || '—')}</td>
    <td>${escapeHtml(r.account || '—')}</td>
    <td class="money">${formatMoney(r.amountCents)}</td>
    <td class="note-cell">${escapeHtml(r.note || '—')}</td>
    <td><span class="pill ${r.status === '待复核' ? 'pending' : ''}">${escapeHtml(r.status)}</span></td>
  </tr>`).join('') || '<tr><td class="empty" colspan="7">该日期范围历史流水中无报销/演员费记录。</td></tr>';
}

function renderVoucherChips() {
  const editor = isEditor();
  byId('voucher-list').innerHTML = currentReimburseVouchers.map((v, idx) => `
    <span class="voucher-chip">
      <a href="/api/finance/attachments?id=${encodeURIComponent(v.id)}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.name)}</a>
      ${editor ? `<button type="button" class="voucher-remove" data-vidx="${idx}" aria-label="移除凭证">×</button>` : ''}
    </span>
  `).join('');
}

function syncReimbursePaidFields({autoFill = false} = {}) {
  const form = byId('reimburse-form');
  if (!form) return;
  const paid = form.status.value === '已打款';
  if (byId('reimburse-paid-date-wrap')) byId('reimburse-paid-date-wrap').hidden = !paid;
  if (byId('reimburse-paid-account-wrap')) byId('reimburse-paid-account-wrap').hidden = !paid;
  if (paid && autoFill && !form.paidDate.value) form.paidDate.value = localToday();
}

function openReimburseModal(item = {}, forceStatus = '') {
  currentReimburse = item;
  const form = byId('reimburse-form');
  form.reset();
  const sortedCustomers = [...ledger.customers].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  byId('reimburse-customer').innerHTML = choice('', '不关联客户') + sortedCustomers.map(({id, name}) => choice(id, name)).join('');

  const today = localToday();
  const status = forceStatus || item.status || '待审核';
  form.date.value = item.date || today;
  form.applicant.value = item.applicant || '';
  if (item.category) form.category.value = item.category;
  form.amount.value = toYuanInput(item.amountCents);
  form.title.value = item.title || '';
  form.customerId.value = item.customerId || '';
  form.status.value = status;
  form.paidDate.value = item.paidDate || (status === '已打款' ? today : '');
  form.account.value = item.account || '';
  form.note.value = item.note || '';
  syncReimbursePaidFields({autoFill: status === '已打款'});
  currentReimburseVouchers = Array.isArray(item.vouchers) ? item.vouchers.map(v => ({...v})) : [];
  renderVoucherChips();

  const editor = isEditor();
  for (const el of form.querySelectorAll('input,select,textarea')) el.disabled = !editor;
  byId('reimburse-save').hidden = !editor;
  byId('reimburse-delete').hidden = !editor || !item.id;
  byId('reimburse-title').textContent = item.id ? (forceStatus === '已打款' ? '确认报销打款' : '编辑报销单') : '新增报销单';
  message(byId('reimburse-message'));
  reimburseDialog.showModal();
}

/* ==================== 4. 操作记录 ==================== */
async function loadAudit() {
  if (!ledger) return;
  const f = Object.fromEntries(new FormData(byId('audit-filters')));
  const params = new URLSearchParams();
  for (const k of ['from', 'to', 'actor', 'module', 'action', 'q']) {
    if (f[k]) params.set(k, f[k]);
  }
  try {
    const {logs, actors} = await request('/audit?' + params.toString());
    replaceOptions('audit-actor', actors, '全部成员');
    byId('audit-rows').innerHTML = logs.map(log => {
      const diffHtml = log.changes.length
        ? `<div class="audit-changes">${log.changes.map(c =>
            `<div class="audit-change-item"><span class="audit-field">${escapeHtml(c.label)}:</span><span class="audit-old">${escapeHtml(c.before)}</span>→<span class="audit-new">${escapeHtml(c.after)}</span></div>`
          ).join('')}</div>`
        : '<span class="muted">—</span>';
      return `<tr>
        <td class="date">${escapeHtml(formatDateTime(log.createdAt))}</td>
        <td>${escapeHtml(log.actorName)}</td>
        <td>${escapeHtml(MODULE_LABELS[log.module] || log.module)}</td>
        <td><span class="pill">${escapeHtml(ACTION_LABELS[log.action] || log.action)}</span></td>
        <td>${escapeHtml(log.targetSummary || '—')}</td>
        <td>${diffHtml}</td>
      </tr>`;
    }).join('') || '<tr><td class="empty" colspan="6">暂无符合条件的操作记录。</td></tr>';
  } catch (error) {
    if (error.status === 401) showLogin();
    else message(byId('notice'), error.message, true);
  }
}

/* ==================== Confirm & Category Dialog ==================== */
function openConfirm({title, text, inputLabel = '', defaultInput = '', danger = false, okLabel = '确认'}, callback) {
  confirmCallback = callback;
  confirmInputMode = Boolean(inputLabel);
  byId('confirm-title').textContent = title;
  byId('confirm-text').textContent = text;
  byId('confirm-input-wrap').hidden = !confirmInputMode;
  byId('confirm-input').value = defaultInput || '';
  if (inputLabel) byId('confirm-input-label').textContent = inputLabel;
  const okBtn = byId('confirm-ok');
  okBtn.textContent = okLabel;
  okBtn.className = danger ? 'danger' : 'primary';
  message(byId('confirm-message'));
  confirmDialog.showModal();
  if (confirmInputMode) byId('confirm-input').focus();
}

/* ==================== Event Listeners ==================== */
byId('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const btn = form.querySelector('button');
  btn.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(form));
    const loginRes = await request('/login', {
      username: data.username,
      password: data.password,
      remember: Boolean(form.remember?.checked),
    });
    form.password.value = '';
    if (loginRes.role === 'staff') {
      location.replace('/my/');
      return;
    }
    await load();
  } catch (error) {
    message(byId('notice'), error.message, true);
  } finally {
    btn.disabled = false;
  }
});

byId('logout').addEventListener('click', async () => {
  try { await request('/logout', {}); showLogin(); message(byId('notice')); }
  catch (error) {
    if (error.status === 401) showLogin();
    message(byId('notice'), error.message, error.status !== 401);
  }
});

document.querySelector('.finance-tabs').addEventListener('click', event => {
  const btn = event.target.closest('.tab-btn');
  if (btn) switchTab(btn.dataset.tab);
});

window.addEventListener('hashchange', () => {
  const tab = location.hash.replace(/^#/, '');
  if (FINANCE_TABS.includes(tab)) switchTab(tab);
});

// Quick date range chips
document.querySelector('.quick-dates').addEventListener('click', event => {
  const chip = event.target.closest('[data-range]');
  if (!chip) return;
  const today = localToday();
  let from = '';
  let to = '';
  if (chip.dataset.range === 'today') {
    from = today; to = today;
  } else if (chip.dataset.range === '7d') {
    const d = new Date(today + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 6);
    from = d.toISOString().slice(0, 10);
    to = today;
  } else if (chip.dataset.range === 'month') {
    from = today.slice(0, 7) + '-01';
    to = today;
  } else if (chip.dataset.range === 'prev-month') {
    const [y, m] = today.split('-').map(Number);
    const prev = new Date(Date.UTC(y, m - 2, 1));
    const end = new Date(Date.UTC(y, m - 1, 0));
    from = prev.toISOString().slice(0, 10);
    to = end.toISOString().slice(0, 10);
  }
  filterForm.from.value = from;
  filterForm.to.value = to;
  for (const b of document.querySelectorAll('.chip-btn')) b.classList.toggle('active', b === chip);
  page = 0;
  renderLedger();
});

filterForm.addEventListener('input', () => {
  for (const b of document.querySelectorAll('.chip-btn')) b.classList.remove('active');
  page = 0;
  renderLedger();
});
filterForm.addEventListener('submit', e => e.preventDefault());
filterForm.addEventListener('reset', event => {
  event.preventDefault();
  for (const el of filterForm.querySelectorAll('[name]')) el.value = '';
  for (const b of document.querySelectorAll('.chip-btn')) b.classList.remove('active');
  ledgerQuickKind = '';
  page = 0;
  renderLedger();
});
byId('toggle-more-filters')?.addEventListener('click', () => {
  const box = byId('filters-more');
  const btn = byId('toggle-more-filters');
  if (!box || !btn) return;
  box.hidden = !box.hidden;
  btn.setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
});
function triggerKpiFilter(card) {
  if (!card || !filterForm) return;
  const k = card.dataset.kpiFilter;
  if (k === 'pending') {
    filterForm.status.value = filterForm.status.value === '待复核' ? '' : '待复核';
  } else if (k === 'unpaid') {
    filterForm.settlementStatus.value = filterForm.settlementStatus.value === '未回款' ? '' : '未回款';
  } else if (k === 'uncharged') {
    filterForm.settlementStatus.value = filterForm.settlementStatus.value === '未充值' ? '' : '未充值';
  }
  page = 0;
  renderLedger();
}
document.querySelector('#panel-ledger .totals.kpi-5')?.addEventListener('click', event => {
  const card = event.target.closest('[data-kpi-filter]');
  if (card) triggerKpiFilter(card);
});
document.querySelector('#panel-ledger .totals.kpi-5')?.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const card = event.target.closest('[data-kpi-filter]');
  if (!card) return;
  event.preventDefault();
  triggerKpiFilter(card);
});
byId('exclude-reserve').addEventListener('change', renderLedger);
function selectBalanceAccountCard(card) {
  if (!card || !filterForm?.account) return;
  const target = card.dataset.balanceAccount || '';
  filterForm.account.value = target && filterForm.account.value === target ? '' : target;
  page = 0;
  renderLedger();
}
byId('account-balances')?.addEventListener('click', event => {
  const card = event.target.closest('.balance-card');
  if (card) selectBalanceAccountCard(card);
});
byId('account-balances')?.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const card = event.target.closest('.balance-card');
  if (!card) return;
  event.preventDefault();
  selectBalanceAccountCard(card);
});
byId('first-page')?.addEventListener('click', () => { page = 0; renderLedger(); });
byId('previous').addEventListener('click', () => { page = Math.max(0, page - 1); renderLedger(); });
byId('next').addEventListener('click', () => { page++; renderLedger(); });
byId('last-page')?.addEventListener('click', () => {
  const effectiveSize = pageSize > 0 ? pageSize : Math.max(1, visible.length);
  page = Math.max(0, Math.ceil(visible.length / effectiveSize) - 1);
  renderLedger();
});
byId('page-jump')?.addEventListener('change', event => {
  const effectiveSize = pageSize > 0 ? pageSize : Math.max(1, visible.length);
  const maxPage = Math.max(1, Math.ceil(visible.length / effectiveSize));
  const target = Math.min(maxPage, Math.max(1, Math.trunc(Number(event.target.value) || 1)));
  page = target - 1;
  renderLedger();
});
byId('export').addEventListener('click', exportCsv);
byId('new-entry').addEventListener('click', () => showEntry());
byId('new-renewal-entry').addEventListener('click', () => {
  showEntry({direction: '+', category: '续费服务费', status: '已确认'});
  byId('entry-title').textContent = '登记客户续费';
  syncEntryRenewalFields({autoFill: true});
});
entryForm.category.addEventListener('input', () => syncEntryRenewalFields({autoFill: false}));
entryForm.category.addEventListener('change', () => syncEntryRenewalFields({autoFill: false}));
entryForm.customerId.addEventListener('change', () => syncEntryRenewalFields({autoFill: true}));
entryForm.customer.addEventListener('input', () => { delete entryForm.customer.dataset.autoCust; });
byId('entry-close').addEventListener('click', () => entryDialog.close());

byId('clear-col-sort').addEventListener('click', () => {
  colSort = {key: '', dir: ''};
  page = 0;
  renderLedger();
});

byId('reset-sheet-layout').addEventListener('click', () => {
  try {
    localStorage.removeItem(COL_ORDER_KEY);
    localStorage.removeItem(COL_WIDTH_KEY);
  } catch {}
  columnOrder = LEDGER_COLUMNS.map(c => c.key);
  columnWidths = loadColumnWidths();
  renderLedger();
  message(byId('notice'), '已恢复默认列顺序与列宽。');
});

byId('page-size').addEventListener('change', event => {
  const val = event.target.value;
  const customInput = byId('page-size-custom');
  if (val === 'custom') {
    if (customInput) {
      customInput.hidden = false;
      customInput.value = String(pageSize > 0 ? pageSize : 50);
      customInput.focus();
      customInput.select();
    }
    return;
  }
  if (customInput) customInput.hidden = true;
  pageSize = Math.max(0, Math.trunc(Number(val) || 0));
  page = 0;
  saveLedgerViewPrefs();
  renderLedger();
});
byId('page-size-custom')?.addEventListener('change', event => {
  const n = Math.min(5000, Math.max(1, Math.trunc(Number(event.target.value) || 50)));
  event.target.value = String(n);
  pageSize = n;
  page = 0;
  saveLedgerViewPrefs();
  renderLedger();
});
byId('toggle-ledger-compact')?.addEventListener('click', () => {
  ledgerCompact = !ledgerCompact;
  saveLedgerViewPrefs();
  syncLedgerViewControls();
});
byId('toggle-ledger-expand')?.addEventListener('click', () => {
  ledgerExpanded = !ledgerExpanded;
  saveLedgerViewPrefs();
  syncLedgerViewControls();
});
document.querySelector('.ledger-kind-tabs')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-ledger-kind]');
  if (!btn) return;
  const nextKind = btn.dataset.ledgerKind || '';
  ledgerQuickKind = ledgerQuickKind === nextKind && nextKind !== '' ? '' : nextKind;
  page = 0;
  renderLedger();
});
syncLedgerViewControls();

const ledgerHead = byId('ledger-head');

ledgerHead.addEventListener('change', event => {
  if (event.target.id !== 'select-page') return;
  const pageRows = currentPageRows();
  for (const row of pageRows) {
    if (event.target.checked) selectedIds.add(row.id);
    else selectedIds.delete(row.id);
  }
  renderLedger();
});

ledgerHead.addEventListener('click', event => {
  if (isResizingCol) return;
  const sortBtn = event.target.closest('[data-sort-col]');
  if (!sortBtn) return;
  const key = sortBtn.dataset.sortCol;
  if (colSort.key !== key) colSort = {key, dir: 'asc'};
  else if (colSort.dir === 'asc') colSort = {key, dir: 'desc'};
  else colSort = {key: '', dir: ''};
  page = 0;
  renderLedger();
});

ledgerHead.addEventListener('pointerdown', event => {
  const resizer = event.target.closest('.col-resizer');
  if (!resizer) return;
  event.preventDefault();
  event.stopPropagation();
  const key = resizer.dataset.resizeCol;
  const th = resizer.closest('th');
  const colEl = byId('ledger-colgroup')?.querySelector(`col[data-col-key="${CSS.escape(key)}"]`);
  if (!th || !colEl) return;
  isResizingCol = true;
  th.draggable = false;
  resizer.classList.add('resizing');
  const startX = event.clientX;
  const startWidth = colEl.getBoundingClientRect().width || columnWidths[key] || 110;
  const onMove = moveEvent => {
    const nextWidth = Math.round(Math.max(56, Math.min(600, startWidth + (moveEvent.clientX - startX))));
    columnWidths[key] = nextWidth;
    colEl.style.width = `${nextWidth}px`;
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    resizer.classList.remove('resizing');
    th.draggable = true;
    saveColumnWidths();
    setTimeout(() => { isResizingCol = false; }, 50);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
});

ledgerHead.addEventListener('dragstart', event => {
  if (isResizingCol || event.target.closest('.col-resizer')) {
    event.preventDefault();
    return;
  }
  const th = event.target.closest('th[data-col-key]');
  if (!th) return;
  draggedColKey = th.dataset.colKey;
  th.classList.add('col-dragging');
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', 'col:' + draggedColKey);
  }
});

ledgerHead.addEventListener('dragover', event => {
  if (!draggedColKey) return;
  const th = event.target.closest('th[data-col-key]');
  if (!th || th.dataset.colKey === draggedColKey) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  for (const node of ledgerHead.querySelectorAll('th.col-drop-before, th.col-drop-after')) {
    node.classList.remove('col-drop-before', 'col-drop-after');
  }
  const rect = th.getBoundingClientRect();
  th.classList.add(event.clientX < rect.left + rect.width / 2 ? 'col-drop-before' : 'col-drop-after');
});

ledgerHead.addEventListener('dragleave', event => {
  const th = event.target.closest('th[data-col-key]');
  if (th && !th.contains(event.relatedTarget)) {
    th.classList.remove('col-drop-before', 'col-drop-after');
  }
});

ledgerHead.addEventListener('drop', event => {
  if (!draggedColKey) return;
  const th = event.target.closest('th[data-col-key]');
  if (!th || th.dataset.colKey === draggedColKey) return;
  event.preventDefault();
  const rect = th.getBoundingClientRect();
  const after = event.clientX >= rect.left + rect.width / 2;
  const fromIdx = columnOrder.indexOf(draggedColKey);
  if (fromIdx === -1) return;
  columnOrder.splice(fromIdx, 1);
  const targetIdx = columnOrder.indexOf(th.dataset.colKey);
  columnOrder.splice(after ? targetIdx + 1 : targetIdx, 0, draggedColKey);
  draggedColKey = '';
  saveColumnOrder();
  renderLedger();
});

ledgerHead.addEventListener('dragend', () => {
  draggedColKey = '';
  for (const node of ledgerHead.querySelectorAll('th')) {
    node.classList.remove('col-dragging', 'col-drop-before', 'col-drop-after');
  }
});

byId('rows').addEventListener('click', event => {
  const statusBtn = event.target.closest('[data-toggle-status]');
  if (statusBtn) { void handleToggleStatus(statusBtn.dataset.toggleStatus, statusBtn); return; }
  const editBtn = event.target.closest('[data-entry]');
  if (editBtn) {
    const row = ledger?.entries.find(e => e.id === editBtn.dataset.entry);
    if (row) showEntry(row);
    return;
  }
  const check = event.target.closest('.row-check');
  if (check) {
    if (check.checked) selectedIds.add(check.dataset.id);
    else selectedIds.delete(check.dataset.id);
    check.closest('tr')?.classList.toggle('is-selected', check.checked);
    updateBatchBar(currentPageRows());
    return;
  }
  const td = event.target.closest('td[data-col-key]');
  if (td && !event.target.closest('select, button, input, a')) {
    for (const old of byId('rows').querySelectorAll('td.cell-active')) old.classList.remove('cell-active');
    td.classList.add('cell-active');
    activeCell = {rowId: td.closest('tr')?.dataset.rowId || '', colKey: td.dataset.colKey};
  }
});

byId('rows').addEventListener('dblclick', event => {
  const td = event.target.closest('td[data-col-key]');
  if (!td || event.target.closest('select, button, input, a')) return;
  const rowId = td.closest('tr')?.dataset.rowId;
  const row = ledger?.entries.find(e => e.id === rowId);
  if (row) showEntry(row);
});

byId('rows').addEventListener('change', event => {
  const settle = event.target.closest('[data-settle-id]');
  if (settle) handleToggleSettlement(settle);
});

byId('rows').addEventListener('dragstart', event => {
  if (!isEditor() || draggedColKey) {
    event.preventDefault();
    return;
  }
  if (event.target.closest('input, select, button, a')) {
    event.preventDefault();
    return;
  }
  const tr = event.target.closest('tr[data-row-id]');
  if (!tr) return;
  draggedRowId = tr.dataset.rowId;
  tr.classList.add('row-dragging');
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', 'row:' + draggedRowId);
  }
});

byId('rows').addEventListener('dragover', event => {
  if (!draggedRowId) return;
  const tr = event.target.closest('tr[data-row-id]');
  if (!tr || tr.dataset.rowId === draggedRowId) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  for (const node of byId('rows').querySelectorAll('tr.row-drop-before, tr.row-drop-after')) {
    node.classList.remove('row-drop-before', 'row-drop-after');
  }
  const rect = tr.getBoundingClientRect();
  tr.classList.add(event.clientY < rect.top + rect.height / 2 ? 'row-drop-before' : 'row-drop-after');
});

byId('rows').addEventListener('dragleave', event => {
  const tr = event.target.closest('tr[data-row-id]');
  if (tr && !tr.contains(event.relatedTarget)) {
    tr.classList.remove('row-drop-before', 'row-drop-after');
  }
});

byId('rows').addEventListener('drop', async event => {
  if (!draggedRowId || !isEditor()) return;
  const tr = event.target.closest('tr[data-row-id]');
  if (!tr || tr.dataset.rowId === draggedRowId) return;
  event.preventDefault();
  const rect = tr.getBoundingClientRect();
  const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  const movedId = draggedRowId;
  const targetRowId = tr.dataset.rowId;
  draggedRowId = '';

  const baseOrdered = sortEntries(ledger.entries);
  const ids = baseOrdered.map(e => e.id);
  const fromIdx = ids.indexOf(movedId);
  if (fromIdx === -1 || !ids.includes(targetRowId)) return;
  ids.splice(fromIdx, 1);
  const insertBase = ids.indexOf(targetRowId);
  ids.splice(position === 'after' ? insertBase + 1 : insertBase, 0, movedId);

  colSort = {key: '', dir: ''};
  const byEntryId = new Map(ledger.entries.map(e => [e.id, e]));
  ids.forEach((id, i) => {
    const entry = byEntryId.get(id);
    if (entry) entry.sortOrder = i + 1;
  });
  ledger.entries = sortEntries(ledger.entries);
  renderLedger();
  const movedRowEl = byId('rows')?.querySelector(`tr[data-row-id="${CSS.escape(movedId)}"]`);
  movedRowEl?.classList.add('row-just-moved');
  try {
    const res = await request('/entries/reorder', {ids, movedId, targetId: targetRowId, position});
    if (res.revisions) {
      for (const [id, rev] of Object.entries(res.revisions)) {
        const entry = byEntryId.get(id);
        if (entry) entry.revision = rev;
      }
    }
    message(byId('notice'), '行顺序已保存。');
  } catch (error) {
    if (error.status === 401) { showLogin(); return; }
    message(byId('notice'), error.message, true);
    await load();
  }
});

byId('rows').addEventListener('dragend', () => {
  draggedRowId = '';
  for (const node of byId('rows').querySelectorAll('tr')) {
    node.classList.remove('row-dragging', 'row-drop-before', 'row-drop-after');
  }
});

document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c') return;
  if (activeTab !== 'ledger') return;
  if (window.getSelection?.()?.toString()) return;
  if (event.target.closest?.('input, textarea, select, dialog')) return;
  const cell = byId('rows')?.querySelector('td.cell-active');
  if (!cell) return;
  const text = cell.innerText.trim();
  if (!text) return;
  navigator.clipboard?.writeText(text).then(() => {
    message(byId('notice'), `已复制单元格内容：${text.slice(0, 40)}`);
  }).catch(() => {});
});

byId('select-all-filtered').addEventListener('click', () => {
  for (const row of visible) selectedIds.add(row.id);
  renderLedger();
});

byId('batch-clear').addEventListener('click', () => {
  selectedIds.clear();
  renderLedger();
});

byId('batch-confirm').addEventListener('click', async event => {
  const ids = [...selectedIds];
  if (!ids.length) return;
  await withButtonBusy(event.currentTarget, async () => {
    try {
      const res = await request('/entries/batch-status', {ids, status: '已确认'});
      selectedIds.clear();
      await load();
      message(byId('notice'), `已批量确认 ${res.updated} 笔流水${res.skipped ? `（跳过空金额 ${res.skipped} 笔）` : ''}。`);
    } catch (error) {
      message(byId('notice'), error.message, true);
    }
  });
});

byId('batch-delete').addEventListener('click', () => {
  const ids = [...selectedIds];
  if (!ids.length) return;
  let sum = 0;
  for (const row of ledger.entries) if (selectedIds.has(row.id)) sum += row.amountCents || 0;
  openConfirm({
    title: '批量删除流水',
    text: `确定将所选 ${ids.length} 笔流水（金额合计 ${formatMoney(sum)}）移入回收站吗？操作将记入审计日志，后续可在回收站恢复。`,
    danger: true,
    okLabel: `移入回收站 (${ids.length})`,
  }, async () => {
    const res = await request('/entries/batch-delete', {ids});
    selectedIds.clear();
    confirmDialog.close();
    await load();
    message(byId('notice'), `已将 ${res.deleted} 笔流水移入回收站。`);
  });
});

entryForm.addEventListener('submit', async event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(entryForm));
  const save = byId('entry-save');
  await withButtonBusy(save, async () => {
    try {
      await request('/entry', {
        ...values,
        id: currentEntry.id,
        revision: currentEntry.revision,
        type: values.category || currentEntry.type || '',
        renewalMonth: isRenewalCategoryName(values.category) ? (values.renewalMonth || '') : '',
        amountCents: parseYuanInput(values.amount),
        performanceCents: parseYuanInput(values.performance),
        rechargeCents: parseYuanInput(values.recharge),
      });
      entryDialog.close();
      await load();
      if (ledger) message(byId('notice'), '流水已保存并记录操作日志。');
    } catch (error) {
      if (error.status === 401) {
        showLogin();
        message(byId('notice'), '登录已过期，请重新登录。', true);
      } else if (error.status === 409 && currentEntry?.id) {
        try {
          const fresh = await request();
          const latest = (fresh.entries || []).find(e => e.id === currentEntry.id);
          if (latest) {
            currentEntry.revision = latest.revision;
            const diffs = [];
            if (formatMoney(latest.amountCents) !== formatMoney(parseYuanInput(values.amount))) diffs.push(`金额 ${formatMoney(latest.amountCents)}`);
            if ((latest.status || '') !== (values.status || '')) diffs.push(`核对状态 ${latest.status}`);
            if ((latest.settlementStatus || '') !== (values.settlementStatus || '')) diffs.push(`款项状态 ${latest.settlementStatus}`);
            if ((latest.note || '') !== (values.note || '')) diffs.push(`备注「${latest.note || '空'}」`);
            const detail = diffs.length ? `（对方最新：${diffs.join(' · ')}）` : '';
            message(byId('entry-message'), `检测到多人同时修改冲突${detail}。你输入的草稿已保留，核对无误后再次点击「保存」即可提交。`, true);
          } else {
            message(byId('entry-message'), '该流水已被他人删除或移动，请关闭弹窗刷新列表。', true);
          }
        } catch {
          message(byId('entry-message'), error.message, true);
        }
      } else {
        message(byId('entry-message'), error.message, true);
      }
    }
  });
});

/* ==================== Import & Trash ==================== */
byId('open-import').addEventListener('click', () => {
  importPreviewSeq += 1;
  byId('import-form').reset();
  if (byId('import-file-name')) byId('import-file-name').textContent = '未选择文件 · 支持直接从桌面或微信拖入文件';
  pendingImportPayload = null;
  byId('import-preview-box').hidden = true;
  byId('import-confirm-btn').disabled = true;
  if (byId('import-preview-btn')) byId('import-preview-btn').hidden = true;
  message(byId('import-message'));
  importDialog.showModal();
});
byId('import-close').addEventListener('click', () => {
  importPreviewSeq += 1;
  importDialog.close();
});
importDialog.addEventListener('close', () => {
  importPreviewSeq += 1;
});

function bindFileDropzone(zoneEl, inputEl, onFiles) {
  if (!zoneEl || !inputEl) return;
  zoneEl.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    zoneEl.classList.add('is-dragover');
  });
  zoneEl.addEventListener('dragleave', event => {
    if (event.relatedTarget && zoneEl.contains(event.relatedTarget)) return;
    zoneEl.classList.remove('is-dragover');
  });
  zoneEl.addEventListener('drop', event => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    zoneEl.classList.remove('is-dragover');
    const files = event.dataTransfer.files;
    if (files?.length) onFiles(files);
  });
}

let importPreviewSeq = 0;

function updateImportFileDisplay(file) {
  const labelEl = byId('import-file-name');
  if (labelEl) {
    labelEl.textContent = file
      ? `已选择：${file.name} (${(file.size / 1024).toFixed(1)} KB) · 正在自动识别…`
      : '未选择文件 · 支持直接从桌面或微信拖入文件';
  }
}

async function prepareImportPayload() {
  const file = byId('import-file').files[0];
  if (!file) throw new Error('请先选择要导入的 .csv 或 .xlsx 文件');
  const ext = file.name.split('.').pop().toLowerCase();
  if (!['csv', 'xlsx'].includes(ext)) throw new Error('仅支持 .csv 或 .xlsx 格式');
  const buffer = new Uint8Array(await file.arrayBuffer());
  const mode = byId('import-form').querySelector('input[name="importMode"]:checked').value;
  return {filename: file.name, format: ext, contentBase64: bytesToBase64(buffer), mode};
}

async function runImportPreview() {
  const btn = byId('import-preview-btn');
  const file = byId('import-file').files[0];
  if (!file) return;
  const seq = ++importPreviewSeq;
  pendingImportPayload = null;
  if (btn) btn.disabled = true;
  byId('import-confirm-btn').disabled = true;
  message(byId('import-message'), '正在自动解析表格…');
  try {
    const payload = await prepareImportPayload();
    if (seq !== importPreviewSeq) return;
    const res = await request('/import', {...payload, dryRun: true});
    if (seq !== importPreviewSeq) return;
    pendingImportPayload = payload;
    const s = res.summary;
    const labelEl = byId('import-file-name');
    if (labelEl) labelEl.textContent = `已解析：${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
    byId('import-summary').innerHTML = `共读取 <strong>${s.totalRawRows}</strong> 行，自动过滤空白占位行 <strong>${s.placeholderSkipped}</strong> 行，可导入 <strong>${s.importableCount}</strong> 笔（其中自动识别：<span class="negative">未回款 ${s.unpaidCount} 笔</span>、<span class="warn-text">未充值 ${s.unchargedCount} 笔</span>、跨日已核销 ${s.crossDayCount} 笔）。`;
    byId('import-preview-rows').innerHTML = res.preview.map(r => `<tr>
      <td>${r.source.row}</td>
      <td class="date">${escapeHtml(r.date)}</td>
      <td>${escapeHtml(r.customer || '—')}</td>
      <td>${escapeHtml(r.account || '—')}</td>
      <td>${escapeHtml(r.direction || '—')}</td>
      <td class="money">${formatMoney(r.amountCents)}</td>
      <td>${escapeHtml(r.category || '—')}</td>
      <td>${escapeHtml(r.settlementStatus || '正常')}</td>
    </tr>`).join('');
    byId('import-preview-box').hidden = false;
    byId('import-confirm-btn').disabled = false;
    if (btn) btn.hidden = true;
    message(byId('import-message'), '解析完成，确认无误后点击下方「确认导入」。');
  } catch (error) {
    if (seq !== importPreviewSeq) return;
    pendingImportPayload = null;
    byId('import-preview-box').hidden = true;
    byId('import-confirm-btn').disabled = true;
    if (btn) btn.hidden = false;
    message(byId('import-message'), error.message, true);
  } finally {
    if (seq === importPreviewSeq && btn) btn.disabled = false;
  }
}

byId('import-file').addEventListener('change', event => {
  const file = event.target.files?.[0] || null;
  updateImportFileDisplay(file);
  if (file) {
    void runImportPreview();
  } else {
    importPreviewSeq += 1;
    pendingImportPayload = null;
    byId('import-preview-box').hidden = true;
    byId('import-confirm-btn').disabled = true;
    message(byId('import-message'));
  }
});

byId('import-form').querySelectorAll('input[name="importMode"]').forEach(el => {
  el.addEventListener('change', () => {
    if (byId('import-file').files?.[0]) void runImportPreview();
  });
});

bindFileDropzone(byId('import-dropzone'), byId('import-file'), files => {
  const file = files[0];
  if (!file) return;
  if (typeof DataTransfer !== 'undefined') {
    const dt = new DataTransfer();
    dt.items.add(file);
    byId('import-file').files = dt.files;
  }
  updateImportFileDisplay(file);
  void runImportPreview();
});

byId('import-preview-btn').addEventListener('click', () => void runImportPreview());

byId('import-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!pendingImportPayload) return;
  importPreviewSeq += 1;
  const mode = byId('import-form').querySelector('input[name="importMode"]:checked').value;
  const payload = {...pendingImportPayload, mode, dryRun: false};
  const btn = byId('import-confirm-btn');
  btn.disabled = true;
  try {
    const res = await request('/import', payload);
    importDialog.close();
    await load();
    message(byId('notice'), `成功导入 ${res.imported} 笔流水（过滤空占位 ${res.summary.placeholderSkipped} 行）${res.clearedCount ? `，旧导入数据已归档 ${res.clearedCount} 笔至回收站` : ''}。`);
  } catch (error) {
    message(byId('import-message'), error.message, true);
    btn.disabled = false;
  }
});

async function openTrash() {
  trashSelected.clear();
  byId('trash-select-all').checked = false;
  message(byId('trash-message'));
  try {
    const res = await request('/trash');
    trashEntries = res.entries || [];
    renderTrashRows();
    trashDialog.showModal();
  } catch (error) {
    message(byId('notice'), error.message, true);
  }
}

function renderTrashRows() {
  byId('trash-rows').innerHTML = trashEntries.map(r => `<tr>
    <td><input type="checkbox" class="trash-check" data-id="${escapeHtml(r.id)}" ${trashSelected.has(r.id) ? 'checked' : ''}></td>
    <td class="date">${escapeHtml(r.date)}</td>
    <td>${escapeHtml(r.customer || '—')}</td>
    <td>${escapeHtml(r.category || '—')}</td>
    <td class="money">${formatMoney(r.amountCents)}</td>
    <td>${escapeHtml(formatDateTime(r.deletedAt))} · ${escapeHtml(r.deletedBy || '')}</td>
  </tr>`).join('') || '<tr><td class="empty" colspan="6">回收站为空。</td></tr>';
  byId('trash-restore').disabled = trashSelected.size === 0;
  byId('trash-purge').disabled = trashSelected.size === 0;
}

byId('open-trash').addEventListener('click', openTrash);
byId('trash-close').addEventListener('click', () => trashDialog.close());
byId('trash-select-all').addEventListener('change', event => {
  trashSelected.clear();
  if (event.target.checked) for (const r of trashEntries) trashSelected.add(r.id);
  renderTrashRows();
});
byId('trash-rows').addEventListener('change', event => {
  const check = event.target.closest('.trash-check');
  if (!check) return;
  if (check.checked) trashSelected.add(check.dataset.id);
  else trashSelected.delete(check.dataset.id);
  renderTrashRows();
});
byId('trash-restore').addEventListener('click', async () => {
  if (!trashSelected.size) return;
  try {
    const res = await request('/entries/restore', {ids: [...trashSelected]});
    trashDialog.close();
    await load();
    message(byId('notice'), `已恢复 ${res.restored} 笔流水。`);
  } catch (error) {
    message(byId('trash-message'), error.message, true);
  }
});
byId('trash-purge').addEventListener('click', () => {
  if (!trashSelected.size) return;
  const ids = [...trashSelected];
  openConfirm({
    title: '彻底清除流水',
    text: `确定从回收站彻底删除所选 ${ids.length} 笔流水吗？此操作不可恢复，但审计日志仍会保留摘要记录。`,
    danger: true,
    okLabel: '彻底删除',
  }, async () => {
    const res = await request('/entries/purge', {ids});
    confirmDialog.close();
    await openTrash();
    await load();
    message(byId('notice'), `已彻底删除 ${res.purged} 笔流水。`);
  });
});

/* ==================== Fixed Expenses & Templates ==================== */
byId('fixed-filters').addEventListener('input', renderFixed);
byId('fixed-all-months').addEventListener('change', renderFixed);
byId('fixed-filters').addEventListener('reset', event => {
  event.preventDefault();
  for (const el of event.currentTarget.querySelectorAll('[name]')) el.value = '';
  byId('fixed-month').value = localToday().slice(0, 7);
  byId('fixed-all-months').checked = false;
  renderFixed();
});

byId('manage-fixed-templates').addEventListener('click', () => {
  fillTemplateForm(null);
  renderTemplatesTable();
  message(byId('tpl-message'));
  tplDialog.showModal();
});
byId('tpl-close').addEventListener('click', () => tplDialog.close());
byId('tpl-reset').addEventListener('click', () => fillTemplateForm(null));
tplDialog.addEventListener('click', event => {
  const presetBtn = event.target.closest('[data-tpl-preset]');
  if (!presetBtn) return;
  const [category, title, dayOfMonth] = String(presetBtn.dataset.tplPreset || '').split('|');
  fillTemplateForm(null);
  const form = byId('tpl-form');
  if (category && form.elements.category) form.elements.category.value = category;
  if (title && form.elements.title) form.elements.title.value = title;
  if (dayOfMonth && form.elements.dayOfMonth) form.elements.dayOfMonth.value = dayOfMonth;
  form.elements.amount?.focus();
});
byId('tpl-form').addEventListener('submit', async event => {
  event.preventDefault();
  const v = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await request('/fixed-template', {
      id: editingTemplate?.id,
      revision: editingTemplate?.revision,
      category: v.category,
      title: v.title,
      amountCents: parseYuanInput(v.amount),
      dayOfMonth: Number(v.dayOfMonth),
      account: v.account,
      active: v.active === 'true',
      note: v.note,
    });
    fillTemplateForm(null);
    await load();
    renderTemplatesTable();
    message(byId('tpl-message'), '固定模板已保存。');
  } catch (error) {
    message(byId('tpl-message'), error.message, true);
  }
});
byId('tpl-rows').addEventListener('click', event => {
  const editBtn = event.target.closest('[data-tpl-edit]');
  if (editBtn) {
    const tpl = ledger.fixedTemplates.find(t => t.id === editBtn.dataset.tplEdit);
    if (tpl) fillTemplateForm(tpl);
    return;
  }
  const delBtn = event.target.closest('[data-tpl-del]');
  if (delBtn) {
    const tpl = ledger.fixedTemplates.find(t => t.id === delBtn.dataset.tplDel);
    openConfirm({
      title: '删除固定支出模板',
      text: `确定删除固定模板「${tpl?.title || ''}」吗？已生成的历史固定支出单据不会被删除。`,
      danger: true,
      okLabel: '确认删除模板',
    }, async () => {
      await request('/fixed-template', {action: 'delete', id: delBtn.dataset.tplDel});
      confirmDialog.close();
      await load();
      renderTemplatesTable();
      message(byId('tpl-message'), '模板已删除。');
    });
  }
});

byId('generate-fixed-month').addEventListener('click', async event => {
  const month = byId('fixed-month').value || localToday().slice(0, 7);
  await withButtonBusy(event.currentTarget, async () => {
    try {
      const res = await request('/fixed-expense/generate', {month});
      await load();
      message(byId('notice'), res.created ? `已按模板为 ${res.month} 生成 ${res.created} 笔待付款固定支出。` : `${res.month} 启用模板均已生成，无需重复生成。`);
    } catch (error) {
      message(byId('notice'), error.message, true);
    }
  });
});

byId('new-fixed-expense').addEventListener('click', () => openFixedExpenseModal());
byId('fixed-exp-close').addEventListener('click', () => fixedExpDialog.close());
byId('fixed-expense-form').status.addEventListener('change', () => syncFixedPaidFields({autoFill: true}));
byId('fixed-rows').addEventListener('click', event => {
  const payBtn = event.target.closest('[data-fixed-pay]');
  if (payBtn) {
    const item = ledger.fixedExpenses.find(x => x.id === payBtn.dataset.fixedPay);
    if (item) openFixedExpenseModal(item, true);
    return;
  }
  const editBtn = event.target.closest('[data-fixed-edit]');
  if (editBtn) {
    const item = ledger.fixedExpenses.find(x => x.id === editBtn.dataset.fixedEdit);
    if (item) openFixedExpenseModal(item, false);
  }
});

byId('fixed-expense-form').addEventListener('submit', async event => {
  event.preventDefault();
  const v = Object.fromEntries(new FormData(event.currentTarget));
  await withButtonBusy(byId('fixed-exp-save'), async () => {
    try {
      await request('/fixed-expense', {
        id: currentFixedExp?.id,
        revision: currentFixedExp?.revision,
        templateId: currentFixedExp?.templateId || '',
        month: v.month,
        category: v.category,
        title: v.title,
        amountCents: parseYuanInput(v.amount),
        dueDate: v.dueDate,
        status: v.status,
        paidDate: v.status === '已付款' ? v.paidDate : '',
        account: v.status === '已付款' ? v.account : '',
        note: v.note,
      });
      fixedExpDialog.close();
      await load();
      message(byId('notice'), v.status === '已付款' ? '固定支出已保存为已付款，并已同步至财务流水。' : '固定支出已保存。');
    } catch (error) {
      message(byId('fixed-exp-message'), error.message, true);
    }
  });
});

byId('fixed-exp-delete').addEventListener('click', () => {
  if (!currentFixedExp?.id) return;
  openConfirm({
    title: '删除固定支出单据',
    text: `确定删除固定支出「${currentFixedExp.title || ''}」（${formatMoney(currentFixedExp.amountCents)}）吗？若已同步至财务流水也将一并移除。`,
    danger: true,
    okLabel: '确认删除',
  }, async () => {
    await request('/fixed-expense', {action: 'delete', id: currentFixedExp.id});
    confirmDialog.close();
    fixedExpDialog.close();
    await load();
    message(byId('notice'), '固定支出已删除，如有关联流水已同步移除。');
  });
});

/* ==================== Reimbursements ==================== */
byId('reimburse-filters').addEventListener('input', renderReimburse);
byId('reimburse-filters').addEventListener('reset', event => {
  event.preventDefault();
  for (const el of event.currentTarget.querySelectorAll('[name]')) el.value = '';
  renderReimburse();
});
byId('new-reimburse').addEventListener('click', () => openReimburseModal());
byId('reimburse-close').addEventListener('click', () => reimburseDialog.close());
byId('reimburse-form').status.addEventListener('change', () => syncReimbursePaidFields({autoFill: true}));

byId('reimburse-rows').addEventListener('click', async event => {
  const stepBtn = event.target.closest('[data-reimb-step]');
  if (stepBtn) {
    const item = ledger.reimbursements.find(x => x.id === stepBtn.dataset.reimbStep);
    if (!item) return;
    const nextStatus = stepBtn.dataset.next;
    if (nextStatus === '已驳回') {
      openConfirm({
        title: `驳回报销单 · ${item.applicant || ''}`,
        text: `事由：${item.title || ''}（${formatMoney(item.amountCents)}）。请确认是否驳回该报销申请：`,
        inputLabel: '驳回原因（选填，将写入备注）',
        defaultInput: '',
        danger: true,
        okLabel: '确认驳回',
      }, async reason => {
        const noteTrimmed = String(reason || '').trim();
        const nextNote = noteTrimmed ? (item.note ? `${item.note}；驳回原因：${noteTrimmed}` : `驳回原因：${noteTrimmed}`) : item.note;
        await request('/reimbursement', {...item, status: '已驳回', note: nextNote});
        confirmDialog.close();
        await load();
        message(byId('notice'), '报销单已更新为「已驳回」。');
      });
      return;
    }
    await withButtonBusy(stepBtn, async () => {
      try {
        await request('/reimbursement', {...item, status: nextStatus});
        await load();
        message(byId('notice'), `报销单已更新为「${nextStatus}」。`);
      } catch (error) {
        message(byId('notice'), error.message, true);
      }
    });
    return;
  }
  const payBtn = event.target.closest('[data-reimb-pay]');
  if (payBtn) {
    const item = ledger.reimbursements.find(x => x.id === payBtn.dataset.reimbPay);
    if (item) openReimburseModal(item, '已打款');
    return;
  }
  const editBtn = event.target.closest('[data-reimb-edit]');
  if (editBtn) {
    const item = ledger.reimbursements.find(x => x.id === editBtn.dataset.reimbEdit);
    if (item) openReimburseModal(item);
  }
});

async function uploadVoucherFiles(rawFiles) {
  const files = [...(rawFiles || [])].filter(Boolean);
  if (!files.length) return;
  if (!isEditor()) return;
  let uploadedCount = 0;
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const mime = file.type === 'image/jpg' ? 'image/jpeg' : file.type;
    message(byId('reimburse-message'), `正在上传凭证（${i + 1}/${files.length}）：${file.name || '截图'}…`);
    const buf = await file.arrayBuffer();
    const reply = await fetch('/api/finance/attachments', {
      method: 'POST',
      headers: {'Content-Type': mime || 'application/octet-stream', 'X-YHWork-Finance': '1'},
      body: buf,
    });
    const res = await reply.json().catch(() => ({}));
    if (!reply.ok) throw new Error(res.error || '上传失败');
    const fallbackName = mime === 'image/png' ? `截图-${Date.now().toString().slice(-6)}.png` : '凭证文件';
    currentReimburseVouchers.push({id: res.id, name: (file.name || fallbackName).slice(0, 60), mime: res.mime});
    uploadedCount += 1;
    renderVoucherChips();
  }
  message(byId('reimburse-message'), uploadedCount > 1 ? `已成功上传 ${uploadedCount} 份凭证。` : '凭证已上传。');
}

byId('reimburse-file').addEventListener('change', async event => {
  try {
    await uploadVoucherFiles(event.target.files);
  } catch (error) {
    message(byId('reimburse-message'), error.message, true);
  } finally {
    event.target.value = '';
  }
});

bindFileDropzone(byId('reimburse-dropzone'), byId('reimburse-file'), async files => {
  try {
    await uploadVoucherFiles(files);
  } catch (error) {
    message(byId('reimburse-message'), error.message, true);
  }
});

reimburseDialog.addEventListener('paste', async event => {
  if (!reimburseDialog.open || !isEditor()) return;
  const items = [...(event.clipboardData?.items || [])];
  const imgFiles = [];
  for (const item of items) {
    if (item.kind === 'file') {
      const f = item.getAsFile();
      if (f && ['image/png', 'image/jpeg', 'image/webp'].includes(f.type)) imgFiles.push(f);
    }
  }
  if (!imgFiles.length) return;
  event.preventDefault();
  try {
    await uploadVoucherFiles(imgFiles);
  } catch (error) {
    message(byId('reimburse-message'), error.message, true);
  }
});

byId('voucher-list').addEventListener('click', event => {
  const rm = event.target.closest('[data-vidx]');
  if (!rm) return;
  currentReimburseVouchers.splice(Number(rm.dataset.vidx), 1);
  renderVoucherChips();
});

byId('reimburse-form').addEventListener('submit', async event => {
  event.preventDefault();
  const v = Object.fromEntries(new FormData(event.currentTarget));
  await withButtonBusy(byId('reimburse-save'), async () => {
    try {
      await request('/reimbursement', {
        id: currentReimburse?.id,
        revision: currentReimburse?.revision,
        date: v.date,
        applicant: v.applicant,
        category: v.category,
        amountCents: parseYuanInput(v.amount),
        title: v.title,
        customerId: v.customerId,
        status: v.status,
        paidDate: v.status === '已打款' ? v.paidDate : '',
        account: v.status === '已打款' ? v.account : '',
        note: v.note,
        vouchers: currentReimburseVouchers,
      });
      reimburseDialog.close();
      await load();
      message(byId('notice'), v.status === '已打款' ? '报销单已标记打款，并已同步至财务流水。' : '报销单已保存。');
    } catch (error) {
      message(byId('reimburse-message'), error.message, true);
    }
  });
});

byId('reimburse-delete').addEventListener('click', () => {
  if (!currentReimburse?.id) return;
  openConfirm({
    title: '删除报销单',
    text: `确定删除「${currentReimburse.applicant || ''} · ${currentReimburse.title || ''}」（${formatMoney(currentReimburse.amountCents)}）吗？关联的上传凭证与已同步财务流水将一并移除。`,
    danger: true,
    okLabel: '确认删除',
  }, async () => {
    await request('/reimbursement', {action: 'delete', id: currentReimburse.id});
    confirmDialog.close();
    reimburseDialog.close();
    await load();
    message(byId('notice'), '报销单已删除，如有关联流水已同步移除。');
  });
});

/* ==================== Custom Categories, Confirm, Audit ==================== */
document.addEventListener('click', event => {
  const catBtn = event.target.closest('.add-cat-btn');
  if (!catBtn || !isEditor()) return;
  const kind = catBtn.dataset.kind;
  openConfirm({
    title: kind === 'fixed' ? '新增固定支出类目' : '新增报销类目',
    text: '新增后将永久保存在类目下拉菜单中，可在当前单据直接选用。',
    inputLabel: '类目名称（最多 40 字）',
    okLabel: '添加类目',
  }, async name => {
    if (!name.trim()) throw new Error('请输入类目名称');
    const res = await request('/category', {kind, name: name.trim()});
    ledger.categories = res.categories;
    replaceOptions('fixed-filter-category', ledger.categories.fixed, '全部类目');
    replaceOptions('tpl-category', ledger.categories.fixed);
    replaceOptions('fixed-exp-category', ledger.categories.fixed);
    replaceOptions('reimburse-filter-category', ledger.categories.reimbursement, '全部类目');
    replaceOptions('reimburse-category', ledger.categories.reimbursement);
    if (kind === 'fixed') {
      byId('tpl-category').value = name.trim();
      byId('fixed-exp-category').value = name.trim();
    } else {
      byId('reimburse-category').value = name.trim();
    }
    confirmDialog.close();
  });
});

byId('confirm-close').addEventListener('click', () => confirmDialog.close());
byId('confirm-cancel').addEventListener('click', () => confirmDialog.close());
byId('confirm-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!confirmCallback) return;
  const okBtn = byId('confirm-ok');
  okBtn.disabled = true;
  try {
    await confirmCallback(confirmInputMode ? byId('confirm-input').value : undefined);
  } catch (error) {
    message(byId('confirm-message'), error.message, true);
  } finally {
    okBtn.disabled = false;
  }
});

byId('audit-filters').addEventListener('input', loadAudit);
byId('audit-filters').addEventListener('reset', event => {
  event.preventDefault();
  for (const el of event.currentTarget.querySelectorAll('[name]')) el.value = '';
  loadAudit();
});
byId('refresh-audit').addEventListener('click', loadAudit);

/* ==================== Commission & Accounts ==================== */
let commData = null;
let commMonthManual = false;
let currentVerifyDeal = null;
let currentCycleEdit = null;
const KIND_ADJ_LABELS = {allowance: '岗位补贴 (+)', bonus: '绩效奖励 (+)', deduction: '绩效扣款 (-)', clawback: '退单冲销 (-)'};
const ROLE_LABELS = {staff: '员工个人端（仅我的业绩）', viewer: '只读查看', editor: '财务管理员'};
const personName = id => (commData?.people || []).find(p => p.id === id)?.name || id || '未分配';

async function loadCommission(tabMode = 'commission') {
  const monthInput = byId('comm-month');
  let m = monthInput?.value || shiftMonthStr(localToday().slice(0, 7), -1);
  try {
    commData = await request('/commission?month=' + encodeURIComponent(m));
    if (!commMonthManual && commData.recommendedMonth && commData.recommendedMonth !== m) {
      m = commData.recommendedMonth;
      if (monthInput) monthInput.value = m;
      commData = await request('/commission?month=' + encodeURIComponent(m));
    }
    const pendingDeals = (commData.deals || []).filter(d => d.verify_status === '待财务核实').length;
    if (byId('tab-count-commission')) byId('tab-count-commission').textContent = String(pendingDeals);
    if (tabMode === 'accounts') renderAccounts();
    else renderCommission();
  } catch (error) {
    message(byId('notice'), error.message, true);
  }
}

function switchCommSubtab(tab) {
  commSubtab = tab === 'payroll' ? 'payroll' : 'todo';
  for (const btn of document.querySelectorAll('[data-comm-subtab]')) {
    const active = btn.dataset.commSubtab === commSubtab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  for (const sec of document.querySelectorAll('[data-comm-pane]')) {
    sec.hidden = sec.dataset.commPane !== commSubtab;
  }
}
document.querySelector('.comm-subtabs')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-comm-subtab]');
  if (btn) switchCommSubtab(btn.dataset.commSubtab);
});

function renderCommission() {
  if (!commData) return;
  switchCommSubtab(commSubtab);
  const editor = isEditor();
  const settleMonth = commData.month || byId('comm-month')?.value || localToday().slice(0, 7);
  const prevMonth = commData.prevMonth || shiftMonthStr(settleMonth, -1);
  const hintNode = byId('comm-month-hint');
  if (hintNode) {
    hintNode.textContent = `当前核算 ${settleMonth} 工资：销售底薪按 ${prevMonth} 已核实有效新单定档，提成按归属 ${settleMonth} 满 30 天周期实发。`;
  }
  const lockBadge = byId('comm-lock-badge');
  lockBadge.textContent = commData.locked ? `🔒 已锁账（${commData.lockedBy || ''}）` : '未锁账（实时核算）';
  lockBadge.className = 'role-badge';
  const deals = commData.deals || [];
  const dealScope = byId('comm-deal-scope')?.value || 'payroll';
  const dealFilter = byId('comm-deal-filter').value;
  const matchDealScope = d => {
    if (dealScope === 'all') return true;
    if (dealScope === 'month') return d.deal_month === settleMonth;
    if (dealScope === 'prev') return d.deal_month === prevMonth;
    return d.deal_month === settleMonth || d.deal_month === prevMonth;
  };
  const filteredDeals = deals.filter(d => matchDealScope(d) && (!dealFilter || d.verify_status === dealFilter));

  const cycles = commData.cycles || [];
  const cycleScope = byId('comm-cycle-scope')?.value || 'month';
  const cycleFilter = byId('comm-cycle-filter').value;
  const matchCycleScope = c => {
    if (cycleScope === 'all') return true;
    if (cycleScope === 'pending_all') return c.status === '待核算';
    return c.settle_month === settleMonth;
  };
  const filteredCycles = cycles.filter(c => matchCycleScope(c) && (!cycleFilter || c.status === cycleFilter));
  const members = commData.members || [];

  const pendingDealsCount = deals.filter(d => d.verify_status === '待财务核实' && (d.deal_month === settleMonth || d.deal_month === prevMonth)).length;
  const pendingCyclesCount = cycles.filter(c => c.status === '待核算' && c.settle_month === settleMonth).length;
  const pendingProdCount = (commData.productionLogs || []).filter(l => l.status === '待核对').length;
  const unclosedTotal = pendingDealsCount + pendingCyclesCount + pendingProdCount;
  const todoBadge = byId('comm-subtab-todo-count');
  if (todoBadge) todoBadge.textContent = String(unclosedTotal);
  const lockBtn = byId('toggle-comm-lock');
  if (lockBtn) {
    lockBtn.textContent = commData.locked ? '解除本月锁账' : (unclosedTotal > 0 ? `确认本月锁账（尚有 ${unclosedTotal} 项未闭环）` : '确认本月锁账');
    lockBtn.classList.toggle('primary', !commData.locked && unclosedTotal === 0);
    lockBtn.classList.toggle('danger', !commData.locked && unclosedTotal > 0);
  }
  const confirmedSum = members.reduce((s, m) => s + (m.confirmedTotalCents || 0), 0);
  const estimatedSum = members.reduce((s, m) => s + (m.estimatedExtraCents || 0), 0);

  byId('comm-pending-deals').textContent = `${pendingDealsCount} 单`;
  byId('comm-pending-cycles').textContent = `${pendingCyclesCount} 笔`;
  byId('comm-confirmed-sum').textContent = formatMoney(confirmedSum);
  byId('comm-estimated-sum').textContent = formatMoney(estimatedSum);

  byId('comm-deals-rows').innerHTML = filteredDeals.length ? filteredDeals.map(d => {
    const cls = d.verify_status === '已核实' ? 'status-done' : d.verify_status === '已驳回' ? 'negative' : 'warn-text';
    const feeCents = d.verify_status === '已核实' ? d.verified_fee_cents : d.first_payment_cents;
    const belowMin = !d.is_rebate && feeCents < 200000;
    const monthTag = d.deal_month === prevMonth
      ? `<br><small class="status-done">定 ${escapeHtml(settleMonth)} 底薪</small>`
      : (d.deal_month === settleMonth ? '<br><small class="muted">定下月底薪</small>' : '');
    return `<tr>
      <td class="date">${escapeHtml(d.deal_date)}${monthTag}</td>
      <td>${d.client_id ? `<a class="entity-link" href="/workspace?client=${encodeURIComponent(d.client_id)}"><strong>${escapeHtml(d.client_name)}</strong></a>` : `<strong>${escapeHtml(d.client_name)}</strong>`}${belowMin ? '<br><small class="warn-text">不足¥2000·不计单量</small>' : ''}</td>
      <td>${escapeHtml(personName(d.sales_id))} / ${escapeHtml(personName(d.ops_id))}</td>
      <td>${escapeHtml(d.platform)} · ${escapeHtml(d.is_rebate ? '纯返点代投' : (d.package_type === '纯返点投放' ? '纯返点代投' : d.package_type))}</td>
      <td>${Number(d.pass_through_rate || 0) > 0 ? `返给客户 ${Number(d.pass_through_rate)}%` : '—'}</td>
      <td class="money">${formatMoney(feeCents)}</td>
      <td>${escapeHtml(d.launch_date || '待上线')}</td>
      <td><span class="${cls}">${escapeHtml(d.verify_status)}</span></td>
      <td>${editor ? `<button type="button" class="btn-sm" data-verify-deal="${escapeHtml(d.id)}">${d.verify_status === '待财务核实' ? '核实入账' : '重核 / 驳回'}</button>` : '—'}</td>
    </tr>`;
  }).join('') : '<tr><td class="empty" colspan="9">当前筛选下没有 CRM 新单记录。</td></tr>';

  byId('comm-cycles-rows').innerHTML = filteredCycles.length ? filteredCycles.map(c => {
    let renewalHtml = '<span class="muted">首月新单</span>';
    if (c.cycle_index >= 2) {
      const rmTag = c.renewalMonth ? ` · ${escapeHtml(c.renewalMonth)}` : '';
      if (c.renewalStatus === '纯返点代投' || c.renewalStatus === '纯返点' + '户') {
        renewalHtml = '<span class="muted">纯返点代投</span>';
      } else if (c.renewalStatus === '已续费') {
        const amtTag = c.renewalConfirmedCents > 0 ? ` ${formatMoney(c.renewalConfirmedCents)}` : '';
        renewalHtml = `<span class="status-done">已续费${amtTag}</span><br><small class="muted">归属${rmTag}</small>`;
      } else if (c.renewalStatus === '不续费') {
        renewalHtml = `<span class="negative">不续费</span><br><small class="muted">归属${rmTag}</small>`;
      } else {
        const renewBtn = editor && !commData.locked
          ? ` <button type="button" class="edit" data-cycle-renew="${escapeHtml(c.id)}">补登续费</button>`
          : '';
        renewalHtml = `<span class="warn-text">待续费</span>${renewBtn}<br><small class="muted">归属${rmTag}</small>`;
      }
    }
    return `<tr>
      <td>${c.client_id ? `<a class="entity-link" href="/workspace?client=${encodeURIComponent(c.client_id)}"><strong>${escapeHtml(c.client_name)}</strong></a>` : `<strong>${escapeHtml(c.client_name)}</strong>`} · ${escapeHtml(cycleLabel(c.cycle_index, c.settle_month))}<br><small class="muted">归属 ${escapeHtml(c.settle_month || '未上线')}</small></td>
      <td>${escapeHtml(personName(c.sales_id))} / ${escapeHtml(personName(c.ops_id))}</td>
      <td>${escapeHtml(c.launch_date || '未上线')} → ${escapeHtml(c.maturity_date || '—')}</td>
      <td>${escapeHtml(c.platform)} · ${escapeHtml(c.is_rebate ? '纯返点代投' : (c.package_type === '纯返点投放' ? '纯返点代投' : c.package_type))}</td>
      <td>${renewalHtml}</td>
      <td class="money">${formatMoney(c.service_fee_cents)}${c.costPending ? '<br><small class="warn-text">待填成本</small>' : ''}</td>
      <td class="money">${formatMoney(c.ad_spend_cents)}${!c.ad_spend_cents && c.windowSpendCents > 0 && c.status !== '已核算' ? `<br><small class="muted">流水参考 ${formatMoney(c.windowSpendCents)}</small>` : ''}</td>
      <td>${escapeHtml(c.status)}</td>
      <td>${editor ? `<button type="button" class="btn-sm" data-edit-cycle="${escapeHtml(c.id)}">核算消耗</button>` : '—'}</td>
    </tr>`;
  }).join('') : '<tr><td class="empty" colspan="9">当前筛选下没有结算周期记录。</td></tr>';

  byId('comm-payroll-rows').innerHTML = members.length ? members.map(m => {
    const baseTotal = (m.salesBaseCents || 0) + (m.opsBaseCents || 0) + (m.editorBaseCents || 0) + (m.shootBaseCents || 0);
    const spendTotal = (m.salesSpendConfirmedCents || 0) + (m.opsSpendConfirmedCents || 0) + (m.editorSpendConfirmedCents || 0) + (m.shootSpendConfirmedCents || 0);
    const roleStr = String(m.role || '');
    const perfParts = [];
    if (roleStr.includes('运营') || m.opsActiveClientCount > 0) {
      perfParts.push(`运营 ${m.opsActiveClientCount} 户 / ${formatMoney(m.opsClientBonusCents)}`);
    }
    if (roleStr.includes('剪辑') || m.editorLogCount > 0) {
      perfParts.push(`剪辑 ${m.editorConfirmedPoints || 0} 分${m.editorPendingPoints ? `(+${m.editorPendingPoints})` : ''} / ${formatMoney(m.editorPointsConfirmedCents)}`);
    }
    if (roleStr.includes('摄影') || m.shootBatchCount > 0 || m.unpaidActorFeeCount > 0) {
      perfParts.push(`摄影 ${m.shootClientCount || 0} 户(${m.shootBatchCount || 0}场) / ${formatMoney(m.shootClientBonusCents)}${m.unpaidActorFeeCount ? ` · <span class="negative">⚠${m.unpaidActorFeeCount}未付演员费</span>` : ''}`);
    }
    const perfHtml = perfParts.length ? perfParts.join('<br>') : '—';
    return `<tr>
      <td>${m.personId ? `<a class="entity-link" href="/my/?personId=${encodeURIComponent(m.personId)}&month=${encodeURIComponent(settleMonth)}"><strong>${escapeHtml(m.name)}</strong></a>` : `<strong>${escapeHtml(m.name)}</strong>`}<br><small class="muted">${escapeHtml(m.role || '')}</small></td>
      <td>${m.verifiedDealCount} 单${m.pendingDealCount ? ` (+${m.pendingDealCount})` : ''}</td>
      <td class="money">${formatMoney(baseTotal)}</td>
      <td class="money">${formatMoney(m.nextMonthSalesBaseCents || 0)}</td>
      <td class="money">${formatMoney(m.salesFirstFeeConfirmedCents)}</td>
      <td class="money">${formatMoney(spendTotal)}</td>
      <td class="money">${formatMoney(m.salesRenewalConfirmedCents)}</td>
      <td>${perfHtml}</td>
      <td class="money">${formatMoney(m.adjustmentCents)}</td>
      <td class="money ${m.attendanceDeductionCents ? 'negative' : ''}">${m.attendanceDeductionCents ? '-' + formatMoney(m.attendanceDeductionCents) : formatMoney(0)}${m.attendanceLeaveDays || m.attendanceRecordsCount ? `<br><small class="muted">${m.attendanceLeaveDays ? `请假 ${m.attendanceLeaveDays} 天` : ''}${m.attendanceLeaveDays && m.attendanceRecordsCount ? ' / ' : ''}${m.attendanceRecordsCount ? `${m.attendanceRecordsCount} 条` : ''}</small>` : ''}</td>
      <td class="money positive"><strong>${formatMoney(m.confirmedTotalCents)}</strong></td>
      <td class="money warn-text">${formatMoney(m.estimatedExtraCents)}</td>
    </tr>`;
  }).join('') : '<tr><td class="empty" colspan="12">本月暂无提成数据。</td></tr>';

  // 3.5 剪辑素材工分审核
  const prodEdSel = byId('comm-prod-editor');
  const prevProdEd = prodEdSel.value;
  const editors = (commData.people || []).filter(p => String(p.role || '').includes('剪辑'));
  prodEdSel.innerHTML = choice('', '全部剪辑成员') + editors.map(p => choice(p.id, `${p.name}（${p.role}）`)).join('');
  if ([...prodEdSel.options].some(o => o.value === prevProdEd)) prodEdSel.value = prevProdEd;
  const prodStatusFilter = byId('comm-prod-status').value;
  const prodLogs = (commData.productionLogs || []).filter(l =>
    (!prodEdSel.value || l.editor_id === prodEdSel.value) &&
    (!prodStatusFilter || l.status === prodStatusFilter)
  );
  const batchConfirmBtn = byId('comm-prod-batch-confirm');
  if (batchConfirmBtn) {
    const pendingCount = (commData.productionLogs || []).filter(l => l.status === '待核对').length;
    batchConfirmBtn.hidden = !editor || Boolean(commData.locked);
    batchConfirmBtn.textContent = pendingCount ? `一键确认本月待核对（${pendingCount}）` : '一键确认本月待核对';
    batchConfirmBtn.disabled = pendingCount === 0;
  }
  byId('comm-prod-rows').innerHTML = prodLogs.length ? prodLogs.map(l => {
    const stCls = l.status === '已确认' ? 'status-done' : l.status === '已驳回' ? 'negative' : 'warn-text';
    const opsHtml = editor && !commData.locked ? `<div class="inline-ops">
      ${l.status !== '已确认' ? `<button type="button" class="edit" data-prod-confirm="${escapeHtml(l.id)}">确认</button>` : ''}
      ${l.status !== '已驳回' ? `<button type="button" class="edit negative" data-prod-reject="${escapeHtml(l.id)}">驳回</button>` : ''}
      <button type="button" class="edit" data-prod-edit="${escapeHtml(l.id)}">修改</button>
    </div>` : '—';
    const subTags = [l.script_title, l.footage_code ? `素材:${l.footage_code}` : '', l.counts_delivery ? '' : '不计客户交付数'].filter(Boolean).join(' · ');
    return `<tr>
      <td class="date">${escapeHtml(l.work_date)}</td>
      <td><strong>${escapeHtml(personName(l.editor_id) || '待认领')}</strong></td>
      <td><strong>${escapeHtml(l.project_name)}</strong>${subTags ? `<br><small class="muted">${escapeHtml(subTags)}</small>` : ''}</td>
      <td>${escapeHtml(l.task_type)}</td>
      <td>${Number(l.quantity)} × ${Number(l.weight)}</td>
      <td><strong>${Number(l.points)} 分</strong></td>
      <td><span class="${stCls}">${escapeHtml(l.status)}</span>${l.review_note || l.note ? `<br><small class="muted">${escapeHtml(l.review_note || l.note)}</small>` : ''}</td>
      <td>${opsHtml}</td>
    </tr>`;
  }).join('') : '<tr><td class="empty" colspan="8">本月暂无符合条件的素材统计记录。</td></tr>';

  const adjs = commData.adjustments || [];
  byId('comm-adj-rows').innerHTML = adjs.length ? adjs.map(a => {
    const signed = ['deduction', 'clawback'].includes(a.kind) ? -Math.abs(a.amount_cents) : Math.abs(a.amount_cents);
    return `<tr>
      <td><strong>${escapeHtml(personName(a.person_id))}</strong></td>
      <td>${escapeHtml(KIND_ADJ_LABELS[a.kind] || a.kind)}</td>
      <td>${escapeHtml(a.title)}</td>
      <td class="money ${signed >= 0 ? 'positive' : 'negative'}">${formatMoney(signed)}</td>
      <td>${escapeHtml(a.note || '—')}</td>
      <td>${escapeHtml(a.created_by)} · ${escapeHtml(formatDateTime(a.created_at))}</td>
      <td>${editor && !commData.locked ? `<button type="button" class="btn-sm danger" data-del-adj="${escapeHtml(a.id)}">删除</button>` : '—'}</td>
    </tr>`;
  }).join('') : '<tr><td class="empty" colspan="7">本月暂无补贴、奖惩或退单冲销记录。</td></tr>';

  const attRows = commData.attendanceRecords || [];
  byId('comm-att-rows').innerHTML = attRows.length ? attRows.map(a => {
    const hasOverride = a.deductOverrideCents !== null && a.deductOverrideCents !== undefined;
    const tag = a.kind === '其他扣款' ? '指定' : (hasOverride ? (a.deductOverrideCents === 0 ? '免扣' : '指定') : '自动');
    const opsHtml = editor && !commData.locked ? `<div class="inline-ops">
      <button type="button" class="edit" data-att-override="${escapeHtml(a.id)}">调扣款</button>
      <button type="button" class="edit negative" data-att-del="${escapeHtml(a.id)}">删除</button>
    </div>` : '—';
    return `<tr>
      <td class="date">${escapeHtml(a.workDate)}</td>
      <td><strong>${escapeHtml(a.personName || personName(a.personId))}</strong></td>
      <td>${escapeHtml(a.kind)}</td>
      <td>${a.kind === '其他扣款' ? '—' : `${escapeHtml(a.slot)} · ${Number(a.days || 0)} 天`}</td>
      <td class="money ${a.deductionCents > 0 ? 'negative' : ''}">${a.deductionCents > 0 ? '-' + formatMoney(a.deductionCents) : formatMoney(0)} <small class="muted">(${tag})</small></td>
      <td>${escapeHtml(a.note || '—')}</td>
      <td>${escapeHtml(a.createdBy || '—')}</td>
      <td>${opsHtml}</td>
    </tr>`;
  }).join('') : '<tr><td class="empty" colspan="8">本月日历暂无请假或考勤扣款记录（默认全员正常出勤）。</td></tr>';
}

function renderAccounts() {
  if (!commData) return;
  const rows = commData.accounts || [];
  byId('accounts-rows').innerHTML = rows.length ? rows.map(a => `<tr>
    <td class="mono">${escapeHtml(a.username)}</td>
    <td><strong>${escapeHtml(a.name)}</strong></td>
    <td>${escapeHtml(ROLE_LABELS[a.role] || a.role)}</td>
    <td>${a.personId ? escapeHtml(personName(a.personId)) : '—'}</td>
    <td><button type="button" class="btn-sm" data-edit-account="${escapeHtml(a.username)}">修改 / 重设密码</button></td>
  </tr>`).join('') : '<tr><td class="empty" colspan="5">暂无账号记录</td></tr>';
}

function openDealVerifyModal(id) {
  const d = (commData?.deals || []).find(x => x.id === id);
  if (!d) return;
  currentVerifyDeal = d;
  const form = byId('deal-verify-form');
  form.verifiedFee.value = toYuanInput(d.verify_status === '已核实' ? d.verified_fee_cents : d.first_payment_cents);
  form.verifiedDate.value = localToday();
  form.dealDate.value = d.deal_date || localToday();
  form.launchDate.value = d.launch_date || '';
  form.financeAccount.value = '';
  form.action.value = 'verify';
  form.note.value = d.note || '';
  byId('deal-verify-summary').textContent = `客户：${d.client_name} · 销售：${personName(d.sales_id)} · 成单日：${d.deal_date} · 平台：${d.platform}`;
  message(byId('deal-verify-message'));
  byId('deal-verify-dialog').showModal();
}

function populatePeopleSelect(selId, placeholder, selected = '') {
  const el = byId(selId);
  if (!el) return;
  el.innerHTML = (placeholder ? choice('', placeholder) : '') + (commData?.people || []).map(p => choice(p.id, `${p.name}（${p.role}）`)).join('');
  el.value = selected || '';
}

function syncCycleCoSplitsFields({autoFill = false} = {}) {
  const form = byId('comm-cycle-form');
  if (!form) return;
  const hasCoSales = Boolean(form.coSalesId?.value);
  const hasCoOps = Boolean(form.coOpsId?.value);
  if (byId('cycle-co-sales-pct-wrap')) byId('cycle-co-sales-pct-wrap').hidden = !hasCoSales;
  if (byId('cycle-co-ops-pct-wrap')) byId('cycle-co-ops-pct-wrap').hidden = !hasCoOps;
  if (autoFill && hasCoSales && !form.coSalesPct.value) form.coSalesPct.value = '50';
  if (autoFill && hasCoOps && !form.coOpsPct.value) form.coOpsPct.value = '50';
}

function openCycleModal(id) {
  const cy = (commData?.cycles || []).find(x => x.id === id);
  if (!cy) return;
  currentCycleEdit = cy;
  populatePeopleSelect('cycle-co-sales', '不拆分（主销售 100%）');
  populatePeopleSelect('cycle-co-ops', '不拆分（主运营 100%）');
  const form = byId('comm-cycle-form');
  form.adSpend.value = toYuanInput(cy.ad_spend_cents || 0);

  const isRebate = Boolean(cy.is_rebate);
  const passThrough = Number(cy.pass_through_rate || 0);

  const showCostOverride = !isRebate && Number(cy.cycle_index) === 1;
  const costWrap = byId('comm-cycle-cost-wrap');
  if (costWrap) costWrap.hidden = !showCostOverride;
  form.costOverride.value = showCostOverride && cy.cost_override_cents !== null && cy.cost_override_cents !== undefined
    ? toYuanInput(cy.cost_override_cents)
    : '';

  const isFrozen = cy.status === '已核算' || cy.status === '已退单' || Boolean((commData?.lockedMonths || []).includes(cy.settle_month));
  const badge = byId('comm-cycle-inherit-badge');
  if (badge) {
    badge.textContent = isFrozen ? '已固化快照' : '实时继承中';
    badge.className = isFrozen ? 'pill rejected' : 'pill';
  }

  const windowLabel = (cy.windowFromDate && cy.windowToDate)
    ? `${cy.windowFromDate} ~ ${cy.windowToDate}（满月日 ${cy.maturity_date || '—'}）`
    : `${cy.launch_date || '待上线'} → ${cy.maturity_date || '—'}`;
  const pkgLabel = isRebate
    ? '纯返点代投'
    : `${cy.package_type || '自定义'}（${cy.has_actor ? '含演员' : '不含演员'}）`;
  const rebateLabel = passThrough > 0 ? `${passThrough}%` : '无返点（0%）';
  const feeLabel = isRebate ? '纯返点代投（免月费）' : formatMoney(cy.service_fee_cents || 0);

  const summaryEl = byId('comm-cycle-summary');
  if (summaryEl) {
    summaryEl.innerHTML = [
      ['客户与期数', `${escapeHtml(cy.client_name)} · ${escapeHtml(cycleLabel(cy.cycle_index, cy.settle_month))}（归属 ${escapeHtml(cy.settle_month || '未上线')}）`],
      ['周期区间', escapeHtml(windowLabel)],
      ['归属销售 / 运营', `${escapeHtml(personName(cy.sales_id))} / ${escapeHtml(personName(cy.ops_id))}`],
      ['投放平台 / 服务套餐', `${escapeHtml(cy.platform || '本地推')} · ${escapeHtml(pkgLabel)}`],
      ['给客返点', escapeHtml(rebateLabel)],
      ['当期已确认实收服务费', escapeHtml(feeLabel)],
    ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  }

  const winSpendCents = Number(cy.windowSpendCents || 0);
  const winCount = Number(cy.windowSpendEntryCount || 0);
  const spendTextEl = byId('comm-window-spend-text');
  if (spendTextEl) {
    spendTextEl.textContent = `流水已确认消耗汇总：${formatMoney(winSpendCents)}${winCount ? `（共 ${winCount} 笔）` : ''}`;
  }
  const fillBtn = byId('comm-fill-window-spend');
  if (fillBtn) {
    fillBtn.disabled = winSpendCents === 0;
    fillBtn.textContent = winSpendCents === 0 ? '流水暂无已确认消耗' : '一键填入';
  }

  form.status.value = (cy.status === '已退单' || cy.status === '执行中') ? cy.status : '已核算';
  form.note.value = cy.note || '';
  let sSplits = [];
  let oSplits = [];
  try { sSplits = JSON.parse(cy.sales_splits_json || '[]'); } catch {}
  try { oSplits = JSON.parse(cy.ops_splits_json || '[]'); } catch {}
  form.coSalesId.value = sSplits[1]?.personId || '';
  form.coSalesPct.value = sSplits[1] ? Math.round(sSplits[1].ratio * 100) : '';
  form.coOpsId.value = oSplits[1]?.personId || '';
  form.coOpsPct.value = oSplits[1] ? Math.round(oSplits[1].ratio * 100) : '';
  syncCycleCoSplitsFields();

  const advDetails = byId('comm-cycle-advanced');
  if (advDetails) {
    advDetails.open = Boolean(sSplits[1] || oSplits[1] || cy.status === '已退单' || cy.status === '执行中');
  }

  message(byId('comm-cycle-message'));
  byId('comm-cycle-dialog').showModal();
}

function exportPayrollCsv() {
  if (!commData?.members?.length) return message(byId('notice'), '当前没有可导出的提成数据', true);
  const cols = ['月份', '姓名', '岗位', '已核新单', '当月底薪', '下月底薪预估', '首月服务费提成', '消耗返点提成', '续费提成', '岗位绩效指标', '岗位绩效奖金', '补贴奖惩', '请假天数', '考勤扣款', '本月确认应发', '待核算预估'];
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const y = c => ((Number(c) || 0) / 100).toFixed(2);
  const lines = [cols.map(q).join(',')];
  for (const m of commData.members) {
    const baseSum = (m.salesBaseCents || 0) + (m.opsBaseCents || 0) + (m.editorBaseCents || 0) + (m.shootBaseCents || 0);
    const spendSum = (m.salesSpendConfirmedCents || 0) + (m.opsSpendConfirmedCents || 0) + (m.editorSpendConfirmedCents || 0) + (m.shootSpendConfirmedCents || 0);
    const bonusSum = (m.opsClientBonusCents || 0) + (m.editorPointsConfirmedCents || 0) + (m.shootClientBonusCents || 0);
    const countLabel = String(m.role || '').includes('剪辑')
      ? `${m.editorConfirmedPoints || 0}分`
      : String(m.role || '').includes('摄影')
        ? `拍${m.shootClientCount || 0}户(${m.shootBatchCount || 0}场)`
        : `${m.opsActiveClientCount || 0}户`;
    lines.push([
      commData.month,
      m.name,
      m.role,
      m.verifiedDealCount,
      y(baseSum),
      y(m.nextMonthSalesBaseCents),
      y(m.salesFirstFeeConfirmedCents),
      y(spendSum),
      y(m.salesRenewalConfirmedCents),
      countLabel,
      y(bonusSum),
      y(m.adjustmentCents),
      m.attendanceLeaveDays || 0,
      y(m.attendanceDeductionCents || 0),
      y(m.confirmedTotalCents),
      y(m.estimatedExtraCents),
    ].map(q).join(','));
  }
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {type: 'text/csv;charset=utf-8'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `yh-work-commissions-${commData.month}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

let currentProdEdit = null;
async function productionAdminPost(payload) {
  const res = await fetch('/api/production/logs', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || '请求失败'), {status: res.status});
  return data;
}

byId('comm-month').addEventListener('change', () => {
  commMonthManual = true;
  void loadCommission();
});
byId('comm-month-prev').addEventListener('click', () => {
  commMonthManual = true;
  byId('comm-month').value = shiftMonthStr(localToday().slice(0, 7), -1);
  void loadCommission();
});
byId('comm-month-curr').addEventListener('click', () => {
  commMonthManual = true;
  byId('comm-month').value = localToday().slice(0, 7);
  void loadCommission();
});
byId('comm-deal-scope').addEventListener('change', renderCommission);
byId('comm-deal-filter').addEventListener('change', renderCommission);
byId('comm-cycle-scope').addEventListener('change', renderCommission);
byId('comm-cycle-filter').addEventListener('change', renderCommission);
byId('comm-prod-editor').addEventListener('change', renderCommission);
byId('comm-prod-status').addEventListener('change', renderCommission);
byId('comm-prod-batch-confirm').addEventListener('click', async event => {
  if (!commData) return;
  await withButtonBusy(event.currentTarget, async () => {
    try {
      const res = await productionAdminPost({
        action: 'batch_confirm',
        month: commData.month,
        editorId: byId('comm-prod-editor').value || '',
      });
      await loadCommission();
      message(byId('notice'), res.confirmed ? `已批量确认 ${res.confirmed} 条待核对素材统计。` : '当前没有待核对记录。');
    } catch (err) {
      message(byId('notice'), err.message, true);
    }
  });
});
byId('comm-prod-rows').addEventListener('click', async event => {
  const confirmBtn = event.target.closest('[data-prod-confirm]');
  if (confirmBtn) {
    await withButtonBusy(confirmBtn, async () => {
      try {
        await productionAdminPost({action: 'review', id: confirmBtn.dataset.prodConfirm, status: '已确认'});
        await loadCommission();
        message(byId('notice'), '已确认该条素材统计。');
      } catch (err) {
        message(byId('notice'), err.message, true);
      }
    });
    return;
  }
  const rejectBtn = event.target.closest('[data-prod-reject]');
  if (rejectBtn) {
    const row = (commData?.productionLogs || []).find(l => l.id === rejectBtn.dataset.prodReject);
    openConfirm({
      title: `驳回素材统计 · ${personName(row?.editor_id)}`,
      text: `${row?.work_date || ''} · ${row?.project_name || ''}（${row?.task_type || ''} ${row?.quantity || ''}×${row?.weight || ''}）。驳回后将通知对应成员修改：`,
      inputLabel: '驳回原因（选填）',
      defaultInput: '请核对数量、类型或基数后重新确认',
      danger: true,
      okLabel: '确认驳回',
    }, async reason => {
      const reviewNote = String(reason || '').trim() || '财务复核驳回，请核对数量或类型';
      await productionAdminPost({action: 'review', id: rejectBtn.dataset.prodReject, status: '已驳回', reviewNote});
      confirmDialog.close();
      await loadCommission();
      message(byId('notice'), '已驳回该条素材统计记录。');
    });
    return;
  }
  const editBtn = event.target.closest('[data-prod-edit]');
  if (editBtn) {
    const row = (commData?.productionLogs || []).find(l => l.id === editBtn.dataset.prodEdit);
    if (!row) return;
    currentProdEdit = row;
    populatePeopleSelect('prod-edit-editor', '');
    const types = commData?.rules?.editorTaskTypes || [];
    const tSel = byId('prod-edit-task');
    tSel.innerHTML = types.map(t => choice(t.name, `${t.name}（×${t.weight}）`)).join('');
    if (!types.some(t => t.name === row.task_type)) {
      tSel.innerHTML += choice(row.task_type, row.task_type);
    }
    const f = byId('prod-edit-form');
    f.workDate.value = row.work_date;
    f.editorId.value = row.editor_id;
    f.projectName.value = row.project_name;
    f.taskType.value = row.task_type;
    f.quantity.value = String(row.quantity);
    f.weight.value = String(row.weight);
    f.status.value = row.status;
    f.countsDelivery.checked = Boolean(row.counts_delivery);
    f.note.value = row.note || '';
    byId('prod-edit-summary').textContent = `${row.work_date} · ${personName(row.editor_id)} · 当前 ${row.points} 分`;
    message(byId('prod-edit-message'));
    byId('prod-edit-dialog').showModal();
  }
});
byId('prod-edit-task').addEventListener('change', event => {
  const matched = (commData?.rules?.editorTaskTypes || []).find(t => t.name === event.target.value);
  if (matched && Number(matched.weight) > 0) {
    byId('prod-edit-form').weight.value = String(matched.weight);
  }
});
byId('prod-edit-close').addEventListener('click', () => byId('prod-edit-dialog').close());
byId('prod-edit-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!currentProdEdit) return;
  const fd = new FormData(event.currentTarget);
  const v = Object.fromEntries(fd);
  try {
    await productionAdminPost({
      action: 'save',
      id: currentProdEdit.id,
      workDate: v.workDate,
      editorId: v.editorId,
      clientId: currentProdEdit.client_id || '',
      projectName: v.projectName,
      taskType: v.taskType,
      quantity: Number(v.quantity),
      weight: Number(v.weight),
      status: v.status,
      countsDelivery: fd.get('countsDelivery') === '1',
      note: v.note,
    });
    byId('prod-edit-dialog').close();
    await loadCommission();
    message(byId('notice'), '已更新素材统计记录。');
  } catch (err) {
    message(byId('prod-edit-message'), err.message, true);
  }
});
byId('export-payroll-csv').addEventListener('click', exportPayrollCsv);

byId('comm-deals-rows').addEventListener('click', event => {
  const btn = event.target.closest('[data-verify-deal]');
  if (btn) openDealVerifyModal(btn.dataset.verifyDeal);
});
byId('comm-cycles-rows').addEventListener('click', event => {
  const renewBtn = event.target.closest('[data-cycle-renew]');
  if (renewBtn) {
    const cy = (commData?.cycles || []).find(x => x.id === renewBtn.dataset.cycleRenew);
    if (!cy) return;
    const cl = (commData?.clients || []).find(c => c.id === cy.client_id);
    const rm = cy.renewalMonth || commData?.month || localToday().slice(0, 7);
    const refFeeCents = cy.service_fee_cents > 0 ? cy.service_fee_cents : Math.round(Number(cl?.price || 0) * 100);
    showEntry({
      direction: '+',
      category: '续费服务费',
      status: '已确认',
      customerId: cy.client_id,
      customer: cy.client_name,
      renewalMonth: rm,
      amountCents: refFeeCents > 0 ? refFeeCents : null,
      performanceCents: refFeeCents > 0 ? refFeeCents : null,
    });
    byId('entry-title').textContent = `登记客户续费 · ${cy.client_name}`;
    entryForm.renewalMonth.value = rm;
    return;
  }
  const btn = event.target.closest('[data-edit-cycle]');
  if (btn) openCycleModal(btn.dataset.editCycle);
});

byId('open-comm-renewal').addEventListener('click', () => {
  const m = commData?.month || byId('comm-month')?.value || localToday().slice(0, 7);
  showEntry({direction: '+', category: '续费服务费', status: '已确认', renewalMonth: m});
  byId('entry-title').textContent = '登记客户续费';
  syncEntryRenewalFields({autoFill: true});
  if (m) entryForm.renewalMonth.value = m;
});
byId('comm-adj-rows').addEventListener('click', event => {
  const btn = event.target.closest('[data-del-adj]');
  if (!btn) return;
  const adj = (commData?.adjustments || []).find(x => x.id === btn.dataset.delAdj);
  openConfirm({
    title: '删除补贴 / 奖惩项',
    text: `确定删除「${personName(adj?.person_id)} · ${adj?.title || ''}」（${formatMoney(adj?.amount_cents)}）吗？删除后当月工资表将同步重算。`,
    danger: true,
    okLabel: '确认删除',
  }, async () => {
    await request('/commission/adjustment', {action: 'delete', id: btn.dataset.delAdj});
    confirmDialog.close();
    await loadCommission();
    message(byId('notice'), '已删除该条调整记录。');
  });
});

async function attendanceAdminPost(path, payload) {
  const res = await fetch('/api/attendance' + path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || '请求失败'), {status: res.status});
  return data;
}

byId('comm-att-rows').addEventListener('click', event => {
  const delBtn = event.target.closest('[data-att-del]');
  if (delBtn) {
    const row = (commData?.attendanceRecords || []).find(r => r.id === delBtn.dataset.attDel);
    openConfirm({
      title: '删除考勤记录',
      text: `确定删除「${row?.personName || ''} · ${row?.workDate || ''} · ${row?.kind || ''}」吗？删除后当月考勤扣款与工资表将立即重算。`,
      danger: true,
      okLabel: '确认删除',
    }, async () => {
      await attendanceAdminPost('/delete', {id: delBtn.dataset.attDel});
      confirmDialog.close();
      await loadCommission();
      message(byId('notice'), '已删除该条考勤记录，工资条已同步更新。');
    });
    return;
  }
  const ovBtn = event.target.closest('[data-att-override]');
  if (ovBtn) {
    const row = (commData?.attendanceRecords || []).find(r => r.id === ovBtn.dataset.attOverride);
    if (!row) return;
    openConfirm({
      title: `调整考勤扣款 · ${row.personName || ''}`,
      text: `${row.workDate} · ${row.kind}${row.kind === '其他扣款' ? '' : `（${row.slot}）`}。填 0 表示免扣；${row.kind === '其他扣款' ? '须大于 0。' : '留空恢复按底薪自动折算。'}`,
      inputLabel: '指定扣款金额（元）',
      okLabel: '保存扣款设置',
    }, async rawVal => {
      const trimmed = String(rawVal ?? '').trim();
      let deductOverrideCents = null;
      if (row.kind === '其他扣款') {
        const n = Number(trimmed);
        if (!trimmed || !Number.isFinite(n) || n <= 0) throw new Error('「其他扣款」须填写大于 0 的金额');
        deductOverrideCents = Math.round(n * 100);
      } else if (trimmed !== '') {
        const n = Number(trimmed);
        if (!Number.isFinite(n) || n < 0) throw new Error('金额不能为负数');
        deductOverrideCents = Math.round(n * 100);
      }
      await attendanceAdminPost('', {
        id: row.id,
        workDate: row.workDate,
        personId: row.personId,
        kind: row.kind,
        slot: row.slot,
        deductOverrideCents,
        note: row.note || '',
      });
      confirmDialog.close();
      await loadCommission();
      message(byId('notice'), '已更新该条考勤扣款金额。');
    });
    if (row.deductOverrideCents !== null && row.deductOverrideCents !== undefined) {
      byId('confirm-input').value = (row.deductOverrideCents / 100).toFixed(2);
    }
  }
});

byId('deal-verify-close').addEventListener('click', () => byId('deal-verify-dialog').close());
byId('deal-verify-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!currentVerifyDeal) return;
  const v = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await request('/deal/verify', {
      id: currentVerifyDeal.id,
      action: v.action,
      verifiedFeeCents: parseYuanInput(v.verifiedFee),
      verifiedDate: v.verifiedDate,
      dealDate: v.dealDate,
      launchDate: v.launchDate,
      financeAccount: v.financeAccount,
      note: v.note,
    });
    byId('deal-verify-dialog').close();
    await load();
    switchTab('commission');
    message(byId('notice'), v.action === 'reject' ? '已驳回该新单并清理关联流水。' : '新单已核实入账，并已同步更新工作台实收与新单榜。');
  } catch (err) {
    message(byId('deal-verify-message'), err.message, true);
  }
});

function populateManualDealClientDefaults(clientId) {
  const cl = (commData?.clients || []).find(c => c.id === clientId);
  if (!cl) return;
  const form = byId('manual-deal-form');
  const prevMonth = commData?.prevMonth || shiftMonthStr(commData?.month || localToday().slice(0, 7), -1);
  form.dealDate.value = cl.firstWonAt || cl.start || `${prevMonth}-01`;
  form.launchDate.value = cl.start || '';
  form.fee.value = toYuanInput(Math.round(Math.max(0, Number(cl.price || 0)) * 100));
  form.salesId.value = cl.owner || '';
  form.opsId.value = cl.opsOwner || '';
  form.platform.value = ['本地推', '小红书', '高德'].includes(cl.platform) ? cl.platform : '本地推';
  form.packageType.value = cl.packageType || (cl.rebateRate > 0 ? '纯返点投放' : '自定义');
  form.passThroughRate.value = String(cl.rebateRate ?? 0);
}

byId('open-manual-deal').addEventListener('click', () => {
  if (!commData) return;
  const existingClientIds = new Set((commData.deals || []).filter(d => d.verify_status !== '已驳回').map(d => d.client_id));
  const clients = [...(commData.clients || [])].sort((a, b) => {
    const am = !existingClientIds.has(a.id) && a.stage === '已成交' ? 0 : 1;
    const bm = !existingClientIds.has(b.id) && b.stage === '已成交' ? 0 : 1;
    return (am - bm) || a.name.localeCompare(b.name, 'zh-CN');
  });
  const sel = byId('manual-deal-client');
  sel.innerHTML = choice('', '请选择客户…') + clients.map(c => {
    const tag = existingClientIds.has(c.id) ? '已有新单' : (c.stage === '已成交' ? '未建新单' : c.stage || 'CRM');
    return choice(c.id, `${c.name}（${tag}${c.price ? ` · ¥${c.price}` : ''}）`);
  }).join('');
  populatePeopleSelect('manual-deal-sales', '未分配销售');
  populatePeopleSelect('manual-deal-ops', '未分配运营');
  const form = byId('manual-deal-form');
  form.reset();
  form.verifyNow.checked = true;
  const prevMonth = commData.prevMonth || shiftMonthStr(commData.month || localToday().slice(0, 7), -1);
  form.dealDate.value = `${prevMonth}-01`;
  message(byId('manual-deal-message'));
  byId('manual-deal-dialog').showModal();
});
byId('manual-deal-close').addEventListener('click', () => byId('manual-deal-dialog').close());
byId('manual-deal-client').addEventListener('change', event => populateManualDealClientDefaults(event.target.value));
byId('manual-deal-form').addEventListener('submit', async event => {
  event.preventDefault();
  const fd = new FormData(event.currentTarget);
  const v = Object.fromEntries(fd);
  try {
    await request('/deal/create', {
      clientId: v.clientId,
      dealDate: v.dealDate,
      launchDate: v.launchDate,
      feeCents: parseYuanInput(v.fee),
      financeAccount: v.financeAccount,
      salesId: v.salesId,
      opsId: v.opsId,
      platform: v.platform,
      packageType: v.packageType,
      passThroughRate: Number(v.passThroughRate),
      verifyNow: fd.get('verifyNow') === '1',
      note: v.note,
    });
    byId('manual-deal-dialog').close();
    await load();
    switchTab('commission');
    message(byId('notice'), '新单已补录并同步至 CRM 与提成账表。');
  } catch (err) {
    message(byId('manual-deal-message'), err.message, true);
  }
});

function syncManualCycleRebateFields() {
  const form = byId('manual-cycle-form');
  const wrap = byId('manual-cycle-agency-rebate-wrap');
  if (!form || !wrap) return;
  const show = Number(form.passThroughRate?.value || 0) > 0 || form.packageType?.value === '纯返点投放';
  wrap.hidden = !show;
}

function populateManualCycleClientDefaults(clientId) {
  const cl = (commData?.clients || []).find(c => c.id === clientId);
  if (!cl) return;
  const form = byId('manual-cycle-form');
  const used = (commData?.cycles || []).filter(cy => cy.client_id === clientId).map(cy => Number(cy.cycle_index || 0));
  const nextIdx = (used.length ? Math.max(...used) : 0) + 1;
  form.cycleIndex.value = String(nextIdx);
  form.launchDate.value = cl.start || '';
  form.serviceFee.value = toYuanInput(Math.round(Math.max(0, Number(cl.price || 0)) * 100));
  form.platform.value = ['本地推', '小红书', '高德'].includes(cl.platform) ? cl.platform : '本地推';
  form.packageType.value = cl.packageType || (cl.rebateRate > 0 ? '纯返点投放' : '自定义');
  form.passThroughRate.value = String(cl.rebateRate ?? 0);
  form.platformRebateRate.value = Number(cl.rebateRate || 0) > 0 && cl.platformRebateRate ? String(cl.platformRebateRate) : '';
  syncManualCycleRebateFields();
}

byId('open-manual-cycle').addEventListener('click', () => {
  if (!commData) return;
  const clients = [...(commData.clients || [])].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  byId('manual-cycle-client').innerHTML = choice('', '请选择客户…') + clients.map(c =>
    choice(c.id, `${c.name}（${c.stage || 'CRM'}${c.price ? ` · ¥${c.price}` : ''}）`)
  ).join('');
  const form = byId('manual-cycle-form');
  form.reset();
  form.settleMonth.value = commData.month || byId('comm-month')?.value || localToday().slice(0, 7);
  form.cycleIndex.value = '1';
  form.adSpend.value = '0';
  form.status.value = '待核算';
  form.platformRebateRate.value = '';
  syncManualCycleRebateFields();
  message(byId('manual-cycle-message'));
  byId('manual-cycle-dialog').showModal();
});
byId('manual-cycle-close').addEventListener('click', () => byId('manual-cycle-dialog').close());
byId('manual-cycle-client').addEventListener('change', event => populateManualCycleClientDefaults(event.target.value));
byId('manual-cycle-form').packageType.addEventListener('change', syncManualCycleRebateFields);
byId('manual-cycle-form').passThroughRate.addEventListener('input', syncManualCycleRebateFields);
byId('manual-cycle-form').addEventListener('submit', async event => {
  event.preventDefault();
  const v = Object.fromEntries(new FormData(event.currentTarget));
  const passThroughRate = Number(v.passThroughRate || 0);
  const rawPlat = String(v.platformRebateRate ?? '').trim();
  if (passThroughRate > 0 && (!rawPlat || !(Number(rawPlat) > 0))) {
    return message(byId('manual-cycle-message'), '返点客户请填写当月代理商返点（%）', true);
  }
  try {
    await request('/commission/cycle/create', {
      clientId: v.clientId,
      settleMonth: v.settleMonth,
      cycleIndex: Number(v.cycleIndex),
      launchDate: v.launchDate,
      serviceFeeCents: parseYuanInput(v.serviceFee),
      adSpendCents: parseYuanInput(v.adSpend),
      costOverrideCents: v.costOverride === '' ? null : parseYuanInput(v.costOverride),
      status: v.status,
      platform: v.platform,
      packageType: v.packageType,
      ...(rawPlat !== '' ? { platformRebateRate: Number(rawPlat) } : {}),
      passThroughRate,
      note: v.note,
    });
    byId('manual-cycle-dialog').close();
    await loadCommission();
    message(byId('notice'), '结算周期已补录创建。');
  } catch (err) {
    message(byId('manual-cycle-message'), err.message, true);
  }
});

byId('comm-cycle-close').addEventListener('click', () => byId('comm-cycle-dialog').close());
byId('comm-fill-window-spend')?.addEventListener('click', () => {
  if (!currentCycleEdit) return;
  byId('comm-cycle-form').adSpend.value = toYuanInput(currentCycleEdit.windowSpendCents || 0);
});
byId('cycle-co-sales').addEventListener('change', () => syncCycleCoSplitsFields({autoFill: true}));
byId('cycle-co-ops').addEventListener('change', () => syncCycleCoSplitsFields({autoFill: true}));
byId('comm-cycle-dialog').addEventListener('click', event => {
  const btn = event.target.closest('[data-cost-preset]');
  if (btn) byId('comm-cycle-form').costOverride.value = btn.dataset.costPreset;
});
byId('comm-cycle-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!currentCycleEdit) return;
  const fd = new FormData(event.currentTarget);
  const v = Object.fromEntries(fd);
  const showCostOverride = !currentCycleEdit.is_rebate && Number(currentCycleEdit.cycle_index) === 1;
  const costVal = showCostOverride ? String(v.costOverride ?? '').trim() : '';
  const buildSplit = (primaryId, coId, coPct) => {
    const pct = Number(coPct);
    if (!coId || !Number.isFinite(pct) || pct <= 0 || pct >= 100) return [];
    if (!primaryId) return [{personId: coId, ratio: 1}];
    return [{personId: primaryId, ratio: (100 - pct) / 100}, {personId: coId, ratio: pct / 100}];
  };
  try {
    await request('/commission/cycle', {
      id: currentCycleEdit.id,
      adSpendCents: parseYuanInput(v.adSpend),
      costOverrideCents: costVal === '' ? null : parseYuanInput(costVal),
      salesSplits: buildSplit(currentCycleEdit.sales_id, v.coSalesId, v.coSalesPct),
      opsSplits: buildSplit(currentCycleEdit.ops_id, v.coOpsId, v.coOpsPct),
      status: v.status || '已核算',
      note: v.note,
    });
    byId('comm-cycle-dialog').close();
    await loadCommission();
    message(byId('notice'), '周期消耗与提成核算已保存。');
  } catch (err) {
    message(byId('comm-cycle-message'), err.message, true);
  }
});

function inferRoleTypeFromPersonId(personId) {
  const p = (commData?.people || []).find(x => x.id === personId);
  const roleStr = String(p?.role || '');
  if (roleStr.includes('销售')) return 'sales';
  if (roleStr.includes('运营')) return 'ops';
  return 'other';
}

byId('adj-person').addEventListener('change', event => {
  const form = byId('comm-adj-form');
  if (form?.roleType) form.roleType.value = inferRoleTypeFromPersonId(event.target.value);
});

byId('open-comm-adj').addEventListener('click', () => {
  populatePeopleSelect('adj-person', '');
  const form = byId('comm-adj-form');
  form.reset();
  if (form.personId?.value) form.roleType.value = inferRoleTypeFromPersonId(form.personId.value);
  message(byId('comm-adj-message'));
  byId('comm-adj-dialog').showModal();
});
byId('comm-adj-close').addEventListener('click', () => byId('comm-adj-dialog').close());
byId('comm-adj-form').addEventListener('submit', async event => {
  event.preventDefault();
  const v = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await request('/commission/adjustment', {
      month: byId('comm-month').value || localToday().slice(0, 7),
      personId: v.personId,
      roleType: v.roleType,
      kind: v.kind,
      amountCents: parseYuanInput(v.amount),
      title: v.title,
      note: v.note,
    });
    byId('comm-adj-dialog').close();
    await loadCommission();
    message(byId('notice'), '已添加月度补贴 / 奖惩记录。');
  } catch (err) {
    message(byId('comm-adj-message'), err.message, true);
  }
});

byId('open-comm-rules').addEventListener('click', () => {
  const r = commData?.rules;
  if (!r) return;
  const f = byId('comm-rules-form');
  f.effectiveMonth.value = byId('comm-month').value || localToday().slice(0, 7);
  f.salesFirstFeeSharePct.value = (r.salesFirstFeeShare * 100).toFixed(2);
  f.salesRenewalFeeRatePct.value = (r.salesRenewalFeeRate * 100).toFixed(2);
  f.opsBaseYuan.value = ((r.opsBaseCents || 300000) / 100).toFixed(0);
  f.opsSpendRatePct.value = (r.opsSpendRate * 100).toFixed(2);
  f.ongoingSpendCsv.value = [r.salesOngoingSpendRates['本地推'] * 100, r.salesOngoingSpendRates['小红书'] * 100, r.salesOngoingSpendRates['高德'] * 100].join(', ');
  f.editorBaseYuan.value = ((r.editorBaseCents ?? 300000) / 100).toFixed(0);
  f.editorPointsTarget.value = String(r.editorPointsTarget ?? 200);
  f.editorTargetBonusYuan.value = ((r.editorTargetBonusCents ?? 100000) / 100).toFixed(0);
  f.editorSpendRatePct.value = ((r.editorSpendRate ?? 0) * 100).toFixed(2);
  f.shootBaseYuan.value = ((r.shootBaseCents ?? 300000) / 100).toFixed(0);
  f.shootSpendRatePct.value = ((r.shootSpendRate ?? 0) * 100).toFixed(2);
  f.attendanceWorkDays.value = String(r.attendanceWorkDays ?? 21.75);
  f.shootApplyPassThrough.checked = r.shootApplyPassThrough !== false;
  const p25 = r.packages['25口播+25混剪'];
  const p15 = r.packages['15口播+15混剪'];
  const pMix = r.packages['15混剪'];
  f.pkgCostCsv.value = [
    (p25.editCents + p25.shootCents + p25.opsCents + p25.actorCents) / 100,
    (p15.editCents + p15.shootCents + p15.opsCents) / 100,
    (pMix.editCents + pMix.shootCents + pMix.opsCents) / 100,
  ].join(', ');
  f.rulesJson.value = JSON.stringify(r, null, 2);
  message(byId('comm-rules-message'));
  byId('comm-rules-dialog').showModal();
});
byId('comm-rules-close').addEventListener('click', () => byId('comm-rules-dialog').close());
byId('comm-rules-form').addEventListener('submit', async event => {
  event.preventDefault();
  const fd = new FormData(event.currentTarget);
  const v = Object.fromEntries(fd);
  try {
    const parsed = JSON.parse(v.rulesJson);
    parsed.salesFirstFeeShare = Number(v.salesFirstFeeSharePct) / 100;
    parsed.salesRenewalFeeRate = Number(v.salesRenewalFeeRatePct) / 100;
    parsed.opsBaseCents = Math.round(Number(v.opsBaseYuan) * 100);
    parsed.opsSpendRate = Number(v.opsSpendRatePct) / 100;
    parsed.editorBaseCents = Math.round(Number(v.editorBaseYuan) * 100);
    parsed.editorPointsTarget = Math.max(1, Number(v.editorPointsTarget) || 200);
    parsed.editorTargetBonusCents = Math.round(Number(v.editorTargetBonusYuan) * 100);
    parsed.editorSpendRate = Math.max(0, Number(v.editorSpendRatePct) || 0) / 100;
    parsed.shootBaseCents = Math.round(Number(v.shootBaseYuan) * 100);
    parsed.shootSpendRate = Math.max(0, Number(v.shootSpendRatePct) || 0) / 100;
    parsed.attendanceWorkDays = Math.max(1, Math.min(31, Number(v.attendanceWorkDays) || 21.75));
    parsed.shootApplyPassThrough = fd.get('shootApplyPassThrough') === '1';
    const og = v.ongoingSpendCsv.split(',').map(x => Number(x.trim()) / 100);
    if (og.length === 3 && og.every(Number.isFinite)) {
      parsed.salesOngoingSpendRates = {'本地推': og[0], '小红书': og[1], '高德': og[2]};
    }
    const pk = v.pkgCostCsv.split(',').map(x => Math.round(Number(x.trim()) * 100));
    const pkgKeys = ['25口播+25混剪', '15口播+15混剪', '15混剪'];
    if (pk.length === 3 && pk.every(n => Number.isSafeInteger(n) && n >= 0)) {
      pkgKeys.forEach((k, idx) => {
        const cur = parsed.packages?.[k];
        if (!cur) return;
        const curSum = (cur.editCents || 0) + (cur.shootCents || 0) + (cur.opsCents || 0) + (cur.actorCents || 0);
        const delta = pk[idx] - curSum;
        if (delta !== 0) cur.editCents = Math.max(0, (cur.editCents || 0) + delta);
      });
    }
    await request('/commission/rules', {effectiveMonth: v.effectiveMonth, rules: parsed});
    byId('comm-rules-dialog').close();
    await loadCommission();
    message(byId('notice'), `提成规则已保存，自 ${v.effectiveMonth} 起生效。`);
  } catch (err) {
    message(byId('comm-rules-message'), err.message, true);
  }
});

byId('toggle-comm-lock').addEventListener('click', () => {
  if (!commData) return;
  const unlock = Boolean(commData.locked);
  const settleMonth = commData.month || byId('comm-month')?.value || localToday().slice(0, 7);
  const prevMonth = commData.prevMonth || shiftMonthStr(settleMonth, -1);
  const pendingDeals = (commData.deals || []).filter(d => d.verify_status === '待财务核实' && (d.deal_month === settleMonth || d.deal_month === prevMonth)).length;
  const pendingCycles = (commData.cycles || []).filter(c => c.status === '待核算' && c.settle_month === settleMonth).length;
  const pendingProd = (commData.productionLogs || []).filter(l => l.status === '待核对').length;
  const warnings = [];
  if (pendingDeals > 0) warnings.push(`待财务核实新单 ${pendingDeals} 单`);
  if (pendingCycles > 0) warnings.push(`待核算消耗周期 ${pendingCycles} 笔`);
  if (pendingProd > 0) warnings.push(`待复核素材工分 ${pendingProd} 条`);
  const warnText = !unlock && warnings.length
    ? `⚠ 风险提醒：${settleMonth} 仍有未闭环待办（${warnings.join('、')}）。建议先核实完毕再锁账；若强制锁账，将固化当前已确认金额。\n\n`
    : '';
  openConfirm({
    title: unlock ? `解除 ${commData.month} 锁账` : (warnings.length ? `确认锁定 ${commData.month} 工资条（含未闭环提醒）` : `确认锁定 ${commData.month} 工资条`),
    text: unlock
      ? `解除后 ${commData.month} 提成将恢复实时计算，请谨慎操作。`
      : `${warnText}锁账后将固化 ${commData.month} 全部实发底薪与提成金额，后续退单将在当月产生负数冲销。`,
    danger: !unlock && warnings.length > 0,
    okLabel: unlock ? '解除锁账' : (warnings.length ? '已知晓风险，确认锁账' : '确认锁账'),
  }, async () => {
    await request('/commission/lock', {month: commData.month, unlock});
    confirmDialog.close();
    await loadCommission();
    message(byId('notice'), unlock ? `${commData.month} 已解除锁账。` : `${commData.month} 提成账期已锁定。`);
  });
});

function openAccountModal(existing = null) {
  populatePeopleSelect('account-person', '不绑定团队成员', existing?.personId || '');
  const f = byId('account-form');
  f.reset();
  const pwdLabel = byId('account-password-label');
  if (existing) {
    f.username.value = existing.username;
    f.username.readOnly = true;
    f.name.value = existing.name;
    f.role.value = existing.role;
    f.personId.value = existing.personId || '';
    f.password.required = false;
    f.password.placeholder = '留空则保持原密码不变（如需重置请填 8 位以上）';
    if (pwdLabel) pwdLabel.textContent = '重置密码（选填，留空保持原密码）';
  } else {
    f.username.readOnly = false;
    f.password.required = true;
    f.password.placeholder = '请输入 8 位以上登录密码';
    if (pwdLabel) pwdLabel.textContent = '设置密码（8 至 128 位）';
  }
  message(byId('account-message'));
  byId('account-dialog').showModal();
}

byId('new-account-btn').addEventListener('click', () => openAccountModal());
byId('account-close').addEventListener('click', () => byId('account-dialog').close());
byId('accounts-rows').addEventListener('click', event => {
  const btn = event.target.closest('[data-edit-account]');
  if (!btn) return;
  const acc = (commData?.accounts || []).find(a => a.username === btn.dataset.editAccount);
  if (acc) openAccountModal(acc);
});
byId('account-form').addEventListener('submit', async event => {
  event.preventDefault();
  const v = Object.fromEntries(new FormData(event.currentTarget));
  const submitBtn = event.currentTarget.querySelector('button[type="submit"]');
  await withButtonBusy(submitBtn, async () => {
    try {
      await request('/accounts', {
        username: v.username,
        name: v.name,
        role: v.role,
        personId: v.personId,
        password: v.password,
      });
      byId('account-dialog').close();
      await loadCommission('accounts');
      message(byId('notice'), `账号 ${v.username} 已保存并生效。`);
    } catch (err) {
      message(byId('account-message'), err.message, true);
    }
  });
});

const finPwdDialog = byId('finance-pwd-dialog');
byId('open-pwd-btn')?.addEventListener('click', () => {
  byId('finance-pwd-form')?.reset();
  message(byId('finance-pwd-msg'));
  finPwdDialog?.showModal();
});
byId('finance-pwd-close')?.addEventListener('click', () => finPwdDialog?.close());
byId('finance-pwd-form')?.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const fd = new FormData(form);
  const pwdMsg = byId('finance-pwd-msg');
  if (fd.get('newPassword') !== fd.get('confirmPassword')) {
    message(pwdMsg, '两次输入的新密码不一致', true);
    return;
  }
  const submitBtn = form.querySelector('button[type="submit"]');
  await withButtonBusy(submitBtn, async () => {
    try {
      const reply = await fetch('/api/my/password', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
        body: JSON.stringify({
          currentPassword: fd.get('currentPassword'),
          newPassword: fd.get('newPassword'),
        }),
      });
      const res = await reply.json().catch(() => ({}));
      if (!reply.ok) throw new Error(res.error || '修改密码失败');
      finPwdDialog?.close();
      message(byId('notice'), '登录密码已更新。');
    } catch (err) {
      message(pwdMsg, err.message, true);
    }
  });
});

// Universal Esc dirty-guard for finance edit dialogs (no native confirm)
for (const dlgId of ['entry-dialog', 'fixed-exp-dialog', 'reimburse-dialog', 'comm-deal-dialog', 'comm-cycle-dialog', 'comm-adj-dialog', 'comm-rules-dialog', 'manual-deal-dialog', 'manual-cycle-dialog', 'account-dialog']) {
  const dlg = byId(dlgId);
  if (!dlg) continue;
  let escTimer = null;
  dlg.addEventListener('input', () => { dlg.dataset.dirty = '1'; delete dlg.dataset.escArmed; });
  dlg.addEventListener('change', () => { dlg.dataset.dirty = '1'; delete dlg.dataset.escArmed; });
  dlg.addEventListener('close', () => {
    delete dlg.dataset.dirty;
    delete dlg.dataset.escArmed;
    if (escTimer) { clearTimeout(escTimer); escTimer = null; }
  });
  dlg.addEventListener('cancel', event => {
    if (dlg.dataset.dirty === '1' && dlg.dataset.escArmed !== '1') {
      event.preventDefault();
      dlg.dataset.escArmed = '1';
      const msgNode = dlg.querySelector('.dialog-msg');
      if (msgNode) message(msgNode, '表单有未保存修改，再按一次 Esc 放弃修改并关闭。', true);
      else message(byId('notice'), '表单有未保存修改，再按一次 Esc 放弃修改并关闭。', true);
      if (escTimer) clearTimeout(escTimer);
      escTimer = setTimeout(() => { delete dlg.dataset.escArmed; escTimer = null; }, 4000);
    }
  });
}

load();
