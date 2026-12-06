import {createHash, randomUUID} from 'node:crypto';
import {snapshot} from '../database.mjs';
import {DEFAULT_ATTENDANCE_WORK_DAYS, computeAttendanceRecordDeductionCents} from './attendance-service.mjs';
import {
  addDays,
  currentBillingStart,
  earliestUnrenewedMonth as lifecycleEarliestUnrenewedMonth,
  inferCooperationMode,
  isPausedForMonth,
  isPausedOnDate,
  isPureRebateClient,
  monthlyChargeDates,
  shanghaiToday,
  shiftMonth,
} from './client-lifecycle.mjs';
import {
  clientStandardPriceCents,
  effectiveDealBillingMonth,
  queryBoundAdSpendLedger,
  queryClientWindowSpend,
  queryConfirmedRenewalSet,
} from './client-billing.mjs';
import {emitNotifications, resolveActorIdentity, resolveEditorRecipientKeys} from './notification-service.mjs';
import {recordCelebration} from './praise-service.mjs';
import {mutateWorkspaceSync, readWorkspaceSync} from './state-service.mjs';

export const VALID_PLATFORMS = ['本地推', '小红书', '高德'];
export const COMPLETED_SHOOT_STATUSES = ['已拍摄', '素材加工', '待发布', '已发布'];
export const DEFAULT_EDITOR_TASK_TYPES = [
  {name: '口播（人设）情景剧', weight: 1.5, countsDelivery: true},
  {name: '真人口播', weight: 1.4, countsDelivery: true},
  {name: '上下页/贴片/价目表设计', weight: 1.4, countsDelivery: false},
  {name: '小红书图文', weight: 1.4, countsDelivery: true},
  {name: 'AI数字人裂变', weight: 1.3, countsDelivery: true},
  {name: '口播混剪', weight: 1.2, countsDelivery: true},
  {name: 'AI口播/数字人口播', weight: 1.2, countsDelivery: true},
  {name: '文案混剪', weight: 1.2, countsDelivery: true},
  {name: '普通混剪', weight: 1.0, countsDelivery: true},
  {name: '大字报/空镜混剪', weight: 1.0, countsDelivery: true},
  {name: '小贴片设计', weight: 0.7, countsDelivery: false},
  {name: '切片/加字幕/加水印', weight: 0.15, countsDelivery: false},
];

export const DEFAULT_COMMISSION_RULES = {
  salesTiers: [
    {min: 0, max: 2, label: '0~2单', baseCents: 300000, rates: {'本地推': 0.03, '小红书': 0.07, '高德': 0.07}},
    {min: 3, max: 4, label: '3~4单', baseCents: 350000, rates: {'本地推': 0.04, '小红书': 0.08, '高德': 0.08}},
    {min: 5, max: 6, label: '5~6单', baseCents: 400000, rates: {'本地推': 0.05, '小红书': 0.09, '高德': 0.09}},
    {min: 7, max: 8, label: '7~8单', baseCents: 500000, rates: {'本地推': 0.06, '小红书': 0.10, '高德': 0.10}},
    {min: 9, max: null, label: '9单+', baseCents: 600000, rates: {'本地推': 0.07, '小红书': 0.11, '高德': 0.11}},
  ],
  packages: {
    '25口播+25混剪': {editCents: 60000, shootCents: 50000, opsCents: 60000, actorCents: 60000, quoteCents: 580000},
    '15口播+15混剪': {editCents: 40000, shootCents: 40000, opsCents: 40000, actorCents: 0, quoteCents: 380000},
    '15混剪': {editCents: 20000, shootCents: 0, opsCents: 40000, actorCents: 0, quoteCents: 200000},
  },
  salesFirstFeeShare: 0.5,
  salesMinDealFeeCents: 200000,
  salesRenewalFeeRate: 0.1,
  salesOngoingSpendRates: {'本地推': 0.01, '小红书': 0.01, '高德': 0.05},
  salesApplyPassThroughOnRenewal: true,
  opsBaseCents: 300000,
  opsClientTiers: [
    {min: 6, bonusCents: 50000},
    {min: 9, bonusCents: 90000},
    {min: 12, bonusCents: 130000},
    {min: 15, bonusCents: 170000},
    {min: 17, bonusCents: 210000},
    {min: 20, bonusCents: 250000},
  ],
  opsSpendRate: 0.01,
  opsApplyPassThrough: true,
  editorBaseCents: 300000,
  editorPointsTarget: 200,
  editorTargetBonusCents: 100000,
  editorSpendRate: 0,
  editorApplyPassThrough: true,
  editorTaskTypes: DEFAULT_EDITOR_TASK_TYPES,
  shootBaseCents: 300000,
  shootClientTiers: [
    {min: 6, bonusCents: 30000},
    {min: 9, bonusCents: 60000},
    {min: 12, bonusCents: 100000},
    {min: 15, bonusCents: 150000},
    {min: 17, bonusCents: 210000},
    {min: 20, bonusCents: 280000},
  ],
  shootSpendRate: 0,
  shootApplyPassThrough: true,
  attendanceWorkDays: DEFAULT_ATTENDANCE_WORK_DAYS,
};

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', ...headers},
});

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), {status});
};

const clean = (value, limit) => typeof value === 'string' ? value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim().slice(0, limit) : '';
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const validMonth = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

export {addDays, shanghaiToday, shiftMonth};

function monthEnd(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function inferPackageType(_priceYuan) {
  return '自定义';
}

export function passThroughMargin(platformRebateRate, passThroughRate) {
  const plat = Number(platformRebateRate) || 0;
  const pass = Number(passThroughRate) || 0;
  if (pass <= 0) return 1;
  if (plat <= 0 || pass >= plat) return 0;
  return (plat - pass) / plat;
}

export function spendCommissionCents(adSpendCents, effectiveRate) {
  const spend = Number(adSpendCents) || 0;
  const rate = Number(effectiveRate) || 0;
  if (!(spend > 0) || !(rate > 0)) return 0;
  return Math.round(spend - spend / (1 + rate));
}

export function packageCostCents(rules, packageType, hasActor, costOverrideCents = null) {
  if (Number.isSafeInteger(costOverrideCents) && costOverrideCents >= 0) return costOverrideCents;
  const pkg = rules?.packages?.[packageType];
  if (!pkg) return 0;
  return (pkg.editCents || 0) + (pkg.shootCents || 0) + (pkg.opsCents || 0) + (hasActor ? (pkg.actorCents || 0) : 0);
}

export function firstMonthFeeCommissionCents(feeCents, costCents, share = 0.5) {
  if (!Number.isFinite(feeCents) || feeCents <= 0) return 0;
  return Math.max(0, Math.round((feeCents - (costCents || 0)) * share));
}

export function resolveSalesTier(rules, dealCount) {
  const tiers = rules?.salesTiers || DEFAULT_COMMISSION_RULES.salesTiers;
  const n = Math.max(0, Number(dealCount) || 0);
  for (const tier of tiers) {
    if (n >= tier.min && (tier.max === null || tier.max === undefined || n <= tier.max)) return tier;
  }
  return tiers[tiers.length - 1];
}

export function resolveOpsTierBonus(rules, clientCount) {
  const tiers = [...(rules?.opsClientTiers || DEFAULT_COMMISSION_RULES.opsClientTiers)].sort((a, b) => a.min - b.min);
  const n = Math.max(0, Number(clientCount) || 0);
  let bonus = 0;
  for (const t of tiers) {
    if (n >= t.min) bonus = t.bonusCents;
  }
  return bonus;
}

export function resolveShootTier(rules, clientCount) {
  const tiers = [...(rules?.shootClientTiers || DEFAULT_COMMISSION_RULES.shootClientTiers)]
    .map(t => ({min: Number(t.min) || 0, bonusCents: Number(t.bonusCents) || 0}))
    .sort((a, b) => a.min - b.min);
  const n = Math.max(0, Number(clientCount) || 0);
  let bonusCents = 0;
  let currentMin = 0;
  let nextMin = null;
  let nextBonusCents = null;
  for (const t of tiers) {
    if (n >= t.min) {
      bonusCents = t.bonusCents;
      currentMin = t.min;
    } else if (nextMin === null) {
      nextMin = t.min;
      nextBonusCents = t.bonusCents;
    }
  }
  return {bonusCents, currentMin, nextMin, nextBonusCents};
}

export function roundPoints(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function getEffectiveRules(sql, month) {
  const base = structuredClone(DEFAULT_COMMISSION_RULES);
  if (month && month <= '2026-09') {
    base.editorPointsTarget = 250;
  }
  const row = sql.prepare('SELECT payload FROM finance_commission_rules WHERE effective_month <= ? ORDER BY effective_month DESC LIMIT 1').get(month);
  if (!row) return base;
  try {
    const parsed = JSON.parse(row.payload);
    const merged = {...base, ...parsed};
    if (!Array.isArray(merged.editorTaskTypes) || !merged.editorTaskTypes.length) {
      merged.editorTaskTypes = base.editorTaskTypes;
    }
    if (!Array.isArray(merged.shootClientTiers) || !merged.shootClientTiers.length) {
      merged.shootClientTiers = base.shootClientTiers;
    }
    return merged;
  } catch {
    return base;
  }
}

function cycleStatusForDates(launchDate, maturityDate, asOf) {
  if (!launchDate) return '待上线';
  return maturityDate <= asOf ? '待核算' : '执行中';
}

export function monthsBetween(ymStart, ymEnd) {
  if (!validMonth(ymStart) || !validMonth(ymEnd)) return 0;
  const [y1, m1] = ymStart.split('-').map(Number);
  const [y2, m2] = ymEnd.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

export function isRenewalLedgerPayload(p) {
  if (!p || p.deletedAt || !p.customerId) return false;
  const isIncome = p.direction === '+' || (p.direction === '' && Number(p.amountCents || 0) > 0);
  if (!isIncome) return false;
  const cat = String(p.category || p.type || '').trim();
  return cat === '续费服务费' || cat === '服务费续费' || cat === '续费';
}

export function earliestUnrenewedMonth(state, c, refDate = shanghaiToday(), confirmedOrDb = null) {
  const confirmed = confirmedOrDb?.sql ? queryConfirmedRenewalSet(confirmedOrDb, state) : confirmedOrDb;
  return lifecycleEarliestUnrenewedMonth(state, c, refDate, confirmed);
}

function queryConfirmedRenewalCentsMap(sql, clientsById = null) {
  const rows = sql.prepare(`
    SELECT customer_id,
           CASE WHEN renewal_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' THEN renewal_month ELSE entry_month END AS rm,
           category,
           SUM(amount_cents) AS total_cents
    FROM finance_entries
    WHERE deleted_at = ''
      AND status = '已确认'
      AND customer_id <> ''
      AND linked_type <> 'sales_deal'
      AND (direction = '+' OR (direction = '' AND amount_cents > 0))
      AND amount_cents > 0
      AND category IN ('续费服务费', '服务费续费', '续费', '服务费')
    GROUP BY customer_id, rm, category
  `).all();
  const map = new Map();
  for (const r of rows) {
    if (!validMonth(r.rm) || !(Number(r.total_cents) > 0)) continue;
    const isExplicitRenewal = r.category === '续费服务费' || r.category === '服务费续费' || r.category === '续费';
    if (!isExplicitRenewal) {
      const cl = clientsById?.get(r.customer_id);
      const isSubseq = Boolean(cl?.start && validDate(cl.start) && monthsBetween(cl.start.slice(0, 7), r.rm) >= 1);
      if (!isSubseq) continue;
    }
    const k = `${r.customer_id}:${r.rm}`;
    map.set(k, (map.get(k) || 0) + Number(r.total_cents));
  }
  return map;
}

const AUTO_CYCLE_AUTHORS = new Set(['CRM联动', '周期自动生成', '财务续费联动', '流水自动生成', '']);

function deterministicUuid(kind, key) {
  const h = createHash('sha256').update(`zl:${kind}:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function computeCycleWindowDates(launchDate, maturityDate, cycleIndex) {
  const idx = Math.max(1, Number(cycleIndex) || 1);
  if (idx > 60) {
    const launchValid = validDate(launchDate);
    const matValid = validDate(maturityDate);
    if (launchValid && matValid) {
      return {windowFromDate: launchDate, windowToDate: maturityDate};
    }
    if (launchValid) {
      return {windowFromDate: launchDate, windowToDate: monthEnd(launchDate.slice(0, 7))};
    }
    if (matValid) {
      return {windowFromDate: addDays(maturityDate, -30), windowToDate: addDays(maturityDate, -1)};
    }
    return {windowFromDate: '', windowToDate: ''};
  }
  if (validDate(launchDate)) {
    return {
      windowFromDate: addDays(launchDate, 30 * (idx - 1)),
      windowToDate: addDays(launchDate, 30 * idx - 1),
    };
  }
  if (validDate(maturityDate)) {
    return {
      windowFromDate: addDays(maturityDate, -30),
      windowToDate: addDays(maturityDate, -1),
    };
  }
  return {windowFromDate: '', windowToDate: ''};
}

function computeEffectiveCycleWindow(cy, firstCycleByClient) {
  const idx = Math.max(1, Number(cy.cycle_index) || 1);
  if (idx === 1) {
    return computeCycleWindowDates(cy.launch_date, cy.maturity_date, 1);
  }
  const sm = validMonth(cy.settle_month) ? cy.settle_month : '';
  if (!sm) return computeCycleWindowDates(cy.launch_date, cy.maturity_date, idx);
  let windowFromDate = `${sm}-01`;
  let windowToDate = monthEnd(sm);
  const c1 = firstCycleByClient?.get(cy.client_id);
  if (c1 && validDate(c1.launch_date) && validDate(c1.maturity_date)) {
    const c1End = addDays(c1.maturity_date, -1);
    if (c1End.slice(0, 7) === sm || c1.maturity_date.slice(0, 7) === sm) {
      if (c1.maturity_date > windowFromDate) windowFromDate = c1.maturity_date;
    }
    if (c1.launch_date.slice(0, 7) === sm && c1.maturity_date.slice(0, 7) > sm) {
      const beforeLaunch = addDays(c1.launch_date, -1);
      if (beforeLaunch < windowToDate) windowToDate = beforeLaunch;
    }
  }
  if (windowFromDate > windowToDate) return {windowFromDate: '', windowToDate: ''};
  return {windowFromDate, windowToDate};
}

function sumAdSpendInWindow(entries, fromDate, toDate) {
  if (!Array.isArray(entries) || !fromDate || !toDate || fromDate > toDate) {
    return {windowSpendCents: 0, entryCount: 0};
  }
  let net = 0;
  let entryCount = 0;
  for (const e of entries) {
    if (e.entryDate >= fromDate && e.entryDate <= toDate) {
      net += e.deltaCents;
      entryCount += 1;
    }
  }
  return {windowSpendCents: Math.max(0, net), entryCount};
}

function resolveLiveCycleState(cy, {client, deal, confirmedRenewalMap, lockedMonths, asOf = shanghaiToday(), autoSpendCents} = {}) {
  const isSettled = cy.status === '已核算' || cy.status === '已退单';
  const isLocked = Boolean(cy.settle_month && lockedMonths?.has(cy.settle_month));
  if (isSettled || isLocked) return {...cy};
  let adSpendCents = Number(cy.ad_spend_cents || 0);
  if (autoSpendCents !== undefined && (AUTO_CYCLE_AUTHORS.has(cy.updated_by || '') || adSpendCents === 0)) {
    adSpendCents = autoSpendCents;
  }
  if (!client || client.deletedAt) {
    let nextStatus = cy.status;
    if (nextStatus === '执行中' && cy.maturity_date && cy.maturity_date <= asOf) nextStatus = '待核算';
    return {...cy, ad_spend_cents: adSpendCents, status: nextStatus};
  }

  const isRebate = inferCooperationMode(client) === 'rebate' ? 1 : 0;
  const clientName = client.name || cy.client_name;
  const opsId = client.opsOwner !== undefined ? String(client.opsOwner || '') : (cy.ops_id || '');
  const salesId = cy.sales_id || deal?.sales_id || client.firstWonBy || client.owner || '';
  const platform = VALID_PLATFORMS.includes(client.platform)
    ? client.platform
    : (VALID_PLATFORMS.includes(cy.platform) ? cy.platform : (deal?.platform || '本地推'));
  const packageType = isRebate
    ? (client.packageType || '纯返点投放')
    : ((client.packageType && client.packageType !== '纯返点投放')
      ? client.packageType
      : ((cy.package_type && cy.package_type !== '纯返点投放')
        ? cy.package_type
        : ((deal?.package_type && deal.package_type !== '纯返点投放') ? deal.package_type : '自定义')));
  const passThroughRate = (client.rebateRate !== undefined && client.rebateRate !== '' && client.rebateRate !== null)
    ? Number(client.rebateRate || 0)
    : Number(cy.pass_through_rate || 0);
  const clientHasExplicitPlatRebate = client.platformRebateRate !== undefined && client.platformRebateRate !== '' && client.platformRebateRate !== null;
  const isAutoCycle = AUTO_CYCLE_AUTHORS.has(cy.updated_by || '');
  const isLedgerMonthlyCycle = cy.updated_by === '流水自动生成';
  const platformRebateRate = (!isAutoCycle && cy.platform_rebate_rate !== undefined && cy.platform_rebate_rate !== null &&
    (!clientHasExplicitPlatRebate || Number(client.platformRebateRate) === Number(deal?.platform_rebate_rate ?? 12)))
    ? Number(cy.platform_rebate_rate)
    : (clientHasExplicitPlatRebate ? Number(client.platformRebateRate) : Number(cy.platform_rebate_rate ?? deal?.platform_rebate_rate ?? 12));
  const hasActor = client.actor === '需要' ? 1 : 0;

  let launchDate = cy.launch_date || '';
  let maturityDate = cy.maturity_date || '';
  let settleMonth = cy.settle_month || '';
  let status = cy.status;

  if (isLedgerMonthlyCycle) {
    if (maturityDate && maturityDate <= asOf && status === '执行中') status = '待核算';
  } else {
    const clientStart = validDate(client.start || '') ? client.start : '';
    const hasCustomDates = Boolean(launchDate && maturityDate && maturityDate !== addDays(launchDate, 30 * cy.cycle_index));
    if (!hasCustomDates || cy.cycle_index === 1) {
      const candidateLaunch = clientStart || (client.start === '' && cy.cycle_index === 1 ? '' : launchDate);
      if (candidateLaunch !== launchDate) {
        const candMat = candidateLaunch ? addDays(candidateLaunch, 30 * cy.cycle_index) : '';
        const candSm = candMat ? candMat.slice(0, 7) : '';
        if (!candSm || !lockedMonths?.has(candSm)) {
          launchDate = candidateLaunch;
          maturityDate = candMat;
          settleMonth = candSm;
          status = cycleStatusForDates(launchDate, maturityDate, asOf);
        }
      }
    }
    if (status === '执行中' && maturityDate && maturityDate <= asOf) {
      status = '待核算';
    } else if (status === '待上线' && launchDate) {
      status = cycleStatusForDates(launchDate, maturityDate, asOf);
    }
  }

  let serviceFeeCents = Number(cy.service_fee_cents || 0);
  if (isRebate || isLedgerMonthlyCycle) {
    if (isRebate) serviceFeeCents = 0;
  } else if (cy.cycle_index === 1) {
    if (deal?.verify_status === '已核实') {
      serviceFeeCents = Number(deal.verified_fee_cents || 0);
    } else if (deal) {
      const firstPayRaw = (client.firstAmount !== undefined && client.firstAmount !== '' && client.firstAmount !== null)
        ? Math.round(Math.max(0, Number(client.firstAmount)) * 100)
        : null;
      serviceFeeCents = firstPayRaw !== null
        ? firstPayRaw
        : Number(deal.first_payment_cents ?? Math.round(Math.max(0, Number(client.price || 0)) * 100));
    }
  } else {
    const renMonth = (cy.cycle_index <= 60 && validDate(launchDate)) ? shiftMonth(launchDate.slice(0, 7), cy.cycle_index - 1) : settleMonth;
    const confirmedRen = renMonth ? (confirmedRenewalMap?.get(`${cy.client_id}:${renMonth}`) || 0) : 0;
    if (confirmedRen > 0) {
      serviceFeeCents = confirmedRen;
    } else if (isAutoCycle) {
      serviceFeeCents = 0;
    }
  }

  return {
    ...cy,
    client_name: clientName,
    sales_id: salesId,
    ops_id: opsId,
    launch_date: launchDate,
    maturity_date: maturityDate,
    settle_month: settleMonth,
    platform,
    package_type: packageType,
    is_rebate: isRebate,
    platform_rebate_rate: platformRebateRate,
    pass_through_rate: passThroughRate,
    service_fee_cents: serviceFeeCents,
    ad_spend_cents: adSpendCents,
    has_actor: hasActor,
    status,
  };
}

function shouldCleanupPhantomCycle(DB, cy, {client, confirmedRenewalMap, lockedMonths, firstCycleByClient, adSpendByClient} = {}) {
  if (cy.cycle_index < 2) return false;
  if (cy.status === '已核算' || cy.status === '已退单') return false;
  if (cy.settle_month && lockedMonths?.has(cy.settle_month)) return false;
  if (!AUTO_CYCLE_AUTHORS.has(cy.updated_by || '')) return false;
  const {windowFromDate, windowToDate} = computeEffectiveCycleWindow(cy, firstCycleByClient);
  const windowSpendCents = (windowFromDate && windowToDate)
    ? (adSpendByClient
      ? sumAdSpendInWindow(adSpendByClient.get(cy.client_id), windowFromDate, windowToDate).windowSpendCents
      : queryClientWindowSpend(DB, {clientId: cy.client_id, fromDate: windowFromDate, toDate: windowToDate}).windowSpendCents)
    : 0;
  if (windowSpendCents > 0) return false;
  if (cy.updated_by === '流水自动生成') return true;
  if ((cy.ad_spend_cents || 0) > 0 || (cy.service_fee_cents || 0) > 0) return false;
  let inPausedOrStoppedPeriod = false;
  if (!client || client.deletedAt) {
    inPausedOrStoppedPeriod = true;
  } else if (cy.maturity_date && validDate(cy.maturity_date)) {
    if (Array.isArray(client.serviceBreaks) && client.serviceBreaks.length > 0) {
      inPausedOrStoppedPeriod = isPausedOnDate(client, cy.maturity_date);
    } else if (client.stage !== '已成交') {
      inPausedOrStoppedPeriod = cy.status === '执行中' || cy.status === '待上线';
    } else {
      inPausedOrStoppedPeriod = isPausedOnDate(client, cy.maturity_date);
    }
  } else if (client.stage !== '已成交' || (cy.settle_month && isPausedForMonth(client, cy.settle_month))) {
    inPausedOrStoppedPeriod = true;
  }
  if (!inPausedOrStoppedPeriod) return false;
  const renMonth = (cy.cycle_index <= 60 && validDate(cy.launch_date || '')) ? shiftMonth(cy.launch_date.slice(0, 7), cy.cycle_index - 1) : (cy.settle_month || '');
  if (renMonth && (confirmedRenewalMap?.get(`${cy.client_id}:${renMonth}`) || 0) > 0) return false;
  return true;
}

/**
 * Syncs newly won CRM deals and generates 30-day maturity cycles.
 * @param {object} DB - SQLite database handle.
 * @param {object} state - Current workspace state snapshot.
 * @param {{asOf?: string}} [options] - Optional reference Shanghai date.
 */
export function syncWorkspaceDeals(DB, state, {asOf = shanghaiToday()} = {}) {
  if (!state || !Array.isArray(state.clients)) return;
  const sql = DB.sql;
  const now = new Date().toISOString();
  const currentMonth = asOf.slice(0, 7);
  const prevMonth = shiftMonth(currentMonth, -1);
  const horizonEnd = monthEnd(shiftMonth(currentMonth, 1));

  sql.exec('BEGIN IMMEDIATE');
  try {
    const existingDeals = new Map(sql.prepare('SELECT * FROM sales_deals').all().map(r => [r.client_id, r]));
    const existingCycles = new Map(sql.prepare('SELECT * FROM finance_commission_cycles').all().map(r => [`${r.client_id}:${r.cycle_index}`, r]));
    const lockedMonths = new Set(sql.prepare('SELECT month FROM finance_commission_locks').all().map(r => r.month));
    const clientsById = new Map(state.clients.filter(c => c && !c.deletedAt).map(c => [c.id, c]));
    const confirmedRenewalMap = queryConfirmedRenewalCentsMap(sql, clientsById);
    const adSpendByClient = queryBoundAdSpendLedger(DB);
    const firstCycleByClient = new Map();
    for (const cy of existingCycles.values()) {
      if (cy.cycle_index === 1) firstCycleByClient.set(cy.client_id, cy);
    }

    // Clean up phantom un-settled future cycles for stopped/paused/deleted clients (with 0 fee & 0 spend)
    for (const [key, cy] of [...existingCycles.entries()]) {
      const cl = clientsById.get(cy.client_id) || null;
      if (shouldCleanupPhantomCycle(DB, cy, {client: cl, confirmedRenewalMap, lockedMonths, firstCycleByClient, adSpendByClient})) {
        sql.prepare('DELETE FROM finance_commission_cycles WHERE id=?').run(cy.id);
        existingCycles.delete(key);
      }
    }

    for (const c of state.clients) {
      if (c.deletedAt || c.stage !== '已成交') continue;
      let deal = existingDeals.get(c.id);
      const isRebateMode = inferCooperationMode(c) === 'rebate';

      if (!deal && c.firstWonAt && validDate(c.firstWonAt)) {
        const contractFeeCents = Math.round(Math.max(0, Number(c.price || 0)) * 100);
        const firstPayCentsRaw = c.firstAmount !== undefined && c.firstAmount !== ''
          ? Math.round(Math.max(0, Number(c.firstAmount)) * 100)
          : null;
        const isZeroFeePureRebate = isRebateMode && contractFeeCents === 0 && (firstPayCentsRaw === null || firstPayCentsRaw === 0) && Number(c.rebateRate || 0) === 0;
        if (!isZeroFeePureRebate) {
          const dealId = deterministicUuid('sales_deal', c.id);
          const entryId = randomUUID();
          const isRebate = isRebateMode ? 1 : 0;
          const platform = VALID_PLATFORMS.includes(c.platform) ? c.platform : '本地推';
          const packageType = c.packageType || (isRebate ? '纯返点投放' : '自定义');
          const firstPayCents = firstPayCentsRaw !== null
            ? firstPayCentsRaw
            : (isRebate ? 0 : contractFeeCents);
          const dealDate = c.firstWonAt;
          const dealMonth = dealDate.slice(0, 7);
          const salesId = c.firstWonBy || c.owner || '';
          const opsId = c.opsOwner || '';
          const launchDate = c.start || '';
          const passThrough = Number(c.rebateRate || 0);
          const platRebate = Number(c.platformRebateRate ?? 12);

          const entryPayload = {
            date: dealDate,
            customer: c.name,
            accountName: '',
            accountId: '',
            agency: '',
            account: '',
            direction: '+',
            amountCents: firstPayCents,
            performanceCents: isRebate ? 0 : firstPayCents,
            rechargeCents: null,
            rebateRate: '',
            category: isRebate ? '返点客户首签' : '服务费',
            type: isRebate ? '返点客户首签' : '服务费',
            note: `CRM新单自动推送（${platform} / ${isRebate ? '纯返点代投' : packageType}），待财务核实`,
            customerRebate: passThrough ? `${passThrough}%` : '',
            settlementStatus: '',
            customerId: c.id,
            status: '待复核',
            linkedType: 'sales_deal',
            linkedId: dealId,
          };
          sql.prepare('INSERT INTO finance_entries(id,payload,updated_at,updated_by) VALUES(?,?,?,?)')
            .run(entryId, JSON.stringify(entryPayload), now, 'CRM联动');

          sql.prepare(
            `INSERT INTO sales_deals(id,client_id,client_name,sales_id,ops_id,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,contract_fee_cents,first_payment_cents,deal_date,deal_month,launch_date,verify_status,verified_at,verified_by,verified_fee_cents,linked_entry_id,note,created_at,updated_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'待财务核实','','',0,?,'',?,?)`
          ).run(dealId, c.id, c.name, salesId, opsId, platform, packageType, isRebate, platRebate, passThrough, contractFeeCents, firstPayCents, dealDate, dealMonth, launchDate, entryId, now, now);

          try {
            const editors = resolveEditorRecipientKeys(sql);
            emitNotifications(DB, [...editors].map(rk => ({
              recipientKey: rk,
              dedupeKey: `deal_pending:${dealId}`,
              category: 'review',
              level: 'info',
              actorId: salesId,
              clientId: c.id,
              clientName: c.name,
              title: `📝 新成交待财务核实 · ${c.name}`,
              body: `${platform} / ${isRebate ? '纯返点代投' : packageType} · 首笔 ¥${(firstPayCents / 100).toLocaleString('zh-CN')}`,
              targetType: 'finance_deals',
              targetId: c.id,
            })), {excludePersonId: salesId});
          } catch {}

          deal = sql.prepare('SELECT * FROM sales_deals WHERE id=?').get(dealId);
          existingDeals.set(c.id, deal);

          const mat1 = launchDate ? addDays(launchDate, 30) : '';
          const sm1 = mat1 ? mat1.slice(0, 7) : '';
          const st1 = cycleStatusForDates(launchDate, mat1, asOf);
          const existingC1 = existingCycles.get(`${c.id}:1`);
          if (!existingC1) {
            const cy1Id = deterministicUuid('commission_cycle', `${c.id}:1`);
            sql.prepare(
              `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
               VALUES(?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)`
            ).run(cy1Id, c.id, c.name, launchDate, mat1, sm1, platform, packageType, isRebate, platRebate, passThrough, salesId, opsId, firstPayCents, c.actor === '需要' ? 1 : 0, st1, entryId, '', now, 'CRM联动');
            existingCycles.set(`${c.id}:1`, sql.prepare('SELECT * FROM finance_commission_cycles WHERE id=?').get(cy1Id));
          }
        } else if (c.start && validDate(c.start) && !existingCycles.has(`${c.id}:1`)) {
          const mat1 = addDays(c.start, 30);
          const sm1 = mat1 ? mat1.slice(0, 7) : '';
          if (sm1 && sm1 >= prevMonth && sm1 <= horizonEnd.slice(0, 7) && !lockedMonths.has(sm1) && !isPausedOnDate(c, mat1)) {
            const platform = VALID_PLATFORMS.includes(c.platform) ? c.platform : '本地推';
            const packageType = c.packageType || '纯返点投放';
            const passThrough = Number(c.rebateRate || 0);
            const platRebate = Number(c.platformRebateRate ?? 12);
            const st1 = cycleStatusForDates(c.start, mat1, asOf);
            const cy1Id = deterministicUuid('commission_cycle', `${c.id}:1`);
            sql.prepare(
              `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
               VALUES(?,?,?,1,?,?,?,?,?,1,?,?,?,?,0,?,0,?,'','',?,?)`
            ).run(cy1Id, c.id, c.name, c.start, mat1, sm1, platform, packageType, platRebate, passThrough, c.firstWonBy || c.owner || '', c.opsOwner || '', c.actor === '需要' ? 1 : 0, st1, now, 'CRM联动');
            existingCycles.set(`${c.id}:1`, sql.prepare('SELECT * FROM finance_commission_cycles WHERE id=?').get(cy1Id));
          }
        }
      } else if (deal && deal.verify_status !== '已驳回') {
        const nextLaunch = c.start || deal.launch_date;
        const nextOps = c.opsOwner !== undefined ? String(c.opsOwner || '') : deal.ops_id;
        if (deal.verify_status === '待财务核实' && !lockedMonths.has(deal.deal_month)) {
          const isRebate = isRebateMode ? 1 : 0;
          const platform = VALID_PLATFORMS.includes(c.platform) ? c.platform : (deal.platform || '本地推');
          const packageType = isRebate
            ? (c.packageType || '纯返点投放')
            : ((c.packageType && c.packageType !== '纯返点投放') ? c.packageType : (deal.package_type || '自定义'));
          const passThrough = c.rebateRate !== undefined && c.rebateRate !== '' && c.rebateRate !== null ? Number(c.rebateRate || 0) : Number(deal.pass_through_rate || 0);
          const platRebate = c.platformRebateRate !== undefined && c.platformRebateRate !== '' && c.platformRebateRate !== null ? Number(c.platformRebateRate) : Number(deal.platform_rebate_rate ?? 12);
          const contractFeeCents = isRebate ? 0 : Math.round(Math.max(0, Number(c.price || 0)) * 100);
          const firstPayRaw = c.firstAmount !== undefined && c.firstAmount !== '' && c.firstAmount !== null
            ? Math.round(Math.max(0, Number(c.firstAmount)) * 100)
            : null;
          const firstPayCents = isRebate ? 0 : (firstPayRaw !== null ? firstPayRaw : contractFeeCents);
          if (
            deal.client_name !== c.name ||
            deal.launch_date !== nextLaunch ||
            deal.ops_id !== nextOps ||
            deal.platform !== platform ||
            deal.package_type !== packageType ||
            deal.is_rebate !== isRebate ||
            deal.pass_through_rate !== passThrough ||
            deal.platform_rebate_rate !== platRebate ||
            deal.contract_fee_cents !== contractFeeCents ||
            deal.first_payment_cents !== firstPayCents
          ) {
            sql.prepare(
              `UPDATE sales_deals
               SET client_name=?, launch_date=?, ops_id=?, platform=?, package_type=?, is_rebate=?,
                   pass_through_rate=?, platform_rebate_rate=?, contract_fee_cents=?, first_payment_cents=?, updated_at=?
               WHERE id=?`
            ).run(c.name, nextLaunch, nextOps, platform, packageType, isRebate, passThrough, platRebate, contractFeeCents, firstPayCents, now, deal.id);
            deal = sql.prepare('SELECT * FROM sales_deals WHERE id=?').get(deal.id);
            existingDeals.set(c.id, deal);
          }
        } else if (!lockedMonths.has(deal.deal_month) && (deal.client_name !== c.name || deal.launch_date !== nextLaunch || deal.ops_id !== nextOps)) {
          sql.prepare('UPDATE sales_deals SET client_name=?, launch_date=?, ops_id=?, updated_at=? WHERE id=?')
            .run(c.name, nextLaunch, nextOps, now, deal.id);
          deal = sql.prepare('SELECT * FROM sales_deals WHERE id=?').get(deal.id);
          existingDeals.set(c.id, deal);
        }
      }

      if (deal?.verify_status === '已驳回') continue;

      const clientEntries = adSpendByClient.get(c.id) || [];
      const c1Now = existingCycles.get(`${c.id}:1`) || firstCycleByClient.get(c.id);
      if (c1Now) firstCycleByClient.set(c.id, c1Now);

      // Synchronize ALL existing un-settled, unlocked cycles (cycle_index >= 1) for this client
      for (const [key, cy] of existingCycles.entries()) {
        if (cy.client_id !== c.id) continue;
        if (cy.status === '已核算' || cy.status === '已退单' || lockedMonths.has(cy.settle_month)) continue;
        const {windowFromDate, windowToDate} = computeEffectiveCycleWindow(cy, firstCycleByClient);
        const autoSpendCents = (windowFromDate && windowToDate)
          ? sumAdSpendInWindow(clientEntries, windowFromDate, windowToDate).windowSpendCents
          : 0;
        const live = resolveLiveCycleState(cy, {client: c, deal, confirmedRenewalMap, lockedMonths, asOf, autoSpendCents});
        const changed =
          live.client_name !== cy.client_name ||
          live.sales_id !== cy.sales_id ||
          live.ops_id !== cy.ops_id ||
          live.launch_date !== cy.launch_date ||
          live.maturity_date !== cy.maturity_date ||
          live.settle_month !== cy.settle_month ||
          live.platform !== cy.platform ||
          live.package_type !== cy.package_type ||
          live.is_rebate !== cy.is_rebate ||
          live.platform_rebate_rate !== cy.platform_rebate_rate ||
          live.pass_through_rate !== cy.pass_through_rate ||
          live.service_fee_cents !== cy.service_fee_cents ||
          live.ad_spend_cents !== cy.ad_spend_cents ||
          live.has_actor !== cy.has_actor ||
          live.status !== cy.status;
        if (changed) {
          sql.prepare(
            `UPDATE finance_commission_cycles
             SET client_name=?, sales_id=?, ops_id=?, launch_date=?, maturity_date=?, settle_month=?,
                 platform=?, package_type=?, is_rebate=?, platform_rebate_rate=?, pass_through_rate=?,
                 service_fee_cents=?, ad_spend_cents=?, has_actor=?, status=?, updated_at=?
             WHERE id=?`
          ).run(
            live.client_name, live.sales_id, live.ops_id, live.launch_date, live.maturity_date, live.settle_month,
            live.platform, live.package_type, live.is_rebate, live.platform_rebate_rate, live.pass_through_rate,
            live.service_fee_cents, live.ad_spend_cents, live.has_actor, live.status, now, cy.id
          );
          existingCycles.set(key, {...live, updated_at: now});
        }
      }

      // Create subsequent 30-day renewal cycles up to horizonEnd when live and active
      const baseStart = c.start || '';
      if (baseStart && validDate(baseStart)) {
        const isRebate = isRebateMode ? 1 : 0;
        const platform = VALID_PLATFORMS.includes(c.platform) ? c.platform : (deal?.platform || '本地推');
        const packageType = isRebate
          ? (c.packageType || '纯返点投放')
          : ((c.packageType && c.packageType !== '纯返点投放') ? c.packageType : (deal?.package_type || '自定义'));
        const passThrough = Number(c.rebateRate || 0);
        const platRebate = Number(c.platformRebateRate ?? deal?.platform_rebate_rate ?? 12);

        for (let k = 2; k <= 60; k += 1) {
          const mat = addDays(baseStart, 30 * k);
          if (!mat || mat > horizonEnd) break;
          const sm = mat.slice(0, 7);
          const key = `${c.id}:${k}`;
          if (existingCycles.has(key)) continue;
          if (sm < prevMonth && !deal) continue;
          if (lockedMonths.has(sm)) continue;
          if (isPausedOnDate(c, mat)) continue;
          const st = cycleStatusForDates(baseStart, mat, asOf);
          const renMonth = shiftMonth(baseStart.slice(0, 7), k - 1);
          const renFeeCents = isRebate ? 0 : (confirmedRenewalMap.get(`${c.id}:${renMonth}`) || 0);
          const {windowFromDate, windowToDate} = computeEffectiveCycleWindow({client_id: c.id, cycle_index: k, settle_month: sm}, firstCycleByClient);
          const autoSpendCents = (windowFromDate && windowToDate)
            ? sumAdSpendInWindow(clientEntries, windowFromDate, windowToDate).windowSpendCents
            : 0;
          const newId = deterministicUuid('commission_cycle', `${c.id}:${k}`);
          sql.prepare(
            `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'','',?,?)`
          ).run(newId, c.id, c.name, k, baseStart, mat, sm, platform, packageType, isRebate, platRebate, passThrough, deal?.sales_id || c.owner || '', c.opsOwner || '', renFeeCents, c.actor === '需要' ? 1 : 0, autoSpendCents, st, now, '周期自动生成');
          existingCycles.set(key, sql.prepare('SELECT * FROM finance_commission_cycles WHERE id=?').get(newId));
        }
      }
    }

    // Create ongoing monthly cycles ('流水自动生成') for any active bound client with net spend in an unlocked month lacking a cycle_index>=2 cycle
    for (const c of state.clients) {
      if (!c || c.deletedAt) continue;
      const clientEntries = adSpendByClient.get(c.id);
      if (!clientEntries || !clientEntries.length) continue;
      const deal = existingDeals.get(c.id) || null;
      if (deal?.verify_status === '已驳回') continue;
      const isRebate = inferCooperationMode(c) === 'rebate' ? 1 : 0;
      const platform = VALID_PLATFORMS.includes(c.platform) ? c.platform : (deal?.platform || '本地推');
      const packageType = isRebate
        ? (c.packageType || '纯返点投放')
        : ((c.packageType && c.packageType !== '纯返点投放') ? c.packageType : (deal?.package_type || '自定义'));
      const passThrough = Number(c.rebateRate || 0);
      const platRebate = Number(c.platformRebateRate ?? deal?.platform_rebate_rate ?? 12);
      const entryMonths = [...new Set(clientEntries.map(e => e.entryMonth).filter(validMonth))];
      for (const m of entryMonths) {
        if (lockedMonths.has(m)) continue;
        const hasOngoing = [...existingCycles.values()].some(cy => cy.client_id === c.id && cy.cycle_index >= 2 && cy.settle_month === m);
        if (hasOngoing) continue;
        const {windowFromDate, windowToDate} = computeEffectiveCycleWindow({client_id: c.id, cycle_index: 2, settle_month: m}, firstCycleByClient);
        if (!windowFromDate || !windowToDate) continue;
        const {windowSpendCents} = sumAdSpendInWindow(clientEntries, windowFromDate, windowToDate);
        if (!(windowSpendCents > 0)) continue;
        const cyIdx = Number(m.replace('-', ''));
        const key = `${c.id}:${cyIdx}`;
        if (existingCycles.has(key)) continue;
        const st = windowToDate <= asOf ? '待核算' : '执行中';
        const newId = deterministicUuid('commission_cycle', key);
        sql.prepare(
          `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,'','',?,?)`
        ).run(newId, c.id, c.name, cyIdx, windowFromDate, windowToDate, m, platform, packageType, isRebate, platRebate, passThrough, deal?.sales_id || c.owner || '', c.opsOwner || '', c.actor === '需要' ? 1 : 0, windowSpendCents, st, now, '流水自动生成');
        existingCycles.set(key, sql.prepare('SELECT * FROM finance_commission_cycles WHERE id=?').get(newId));
      }
    }

    // Refresh any 执行中 cycles whose maturity_date has arrived (excluding locked months)
    for (const cy of existingCycles.values()) {
      if (cy.status === '执行中' && cy.maturity_date && cy.maturity_date <= asOf && !lockedMonths.has(cy.settle_month)) {
        sql.prepare("UPDATE finance_commission_cycles SET status='待核算', updated_at=? WHERE id=?").run(now, cy.id);
      }
    }
    sql.exec('COMMIT');
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }
}

function parseSplits(jsonStr, fallbackId) {
  try {
    const arr = JSON.parse(jsonStr || '[]');
    if (Array.isArray(arr) && arr.length) {
      return arr.filter(x => x && typeof x.personId === 'string' && x.personId && Number(x.ratio) > 0);
    }
  } catch {}
  return fallbackId ? [{personId: fallbackId, ratio: 1}] : [];
}

function emptyPersonPayroll(person) {
  return {
    personId: person.id,
    name: person.name,
    role: person.role,
    // Sales metrics
    verifiedDealCount: 0,
    pendingDealCount: 0,
    verifiedContractCents: 0,
    prevMonthDealCount: 0,
    salesBaseCents: DEFAULT_COMMISSION_RULES.salesTiers[0].baseCents,
    nextMonthSalesBaseCents: DEFAULT_COMMISSION_RULES.salesTiers[0].baseCents,
    salesFirstFeeConfirmedCents: 0,
    salesFirstFeeEstimatedCents: 0,
    salesSpendConfirmedCents: 0,
    salesSpendEstimatedCents: 0,
    salesRenewalConfirmedCents: 0,
    salesRenewalEstimatedCents: 0,
    // Ops metrics
    opsActiveClientCount: 0,
    opsBaseCents: 0,
    opsClientBonusCents: 0,
    opsSpendConfirmedCents: 0,
    opsSpendEstimatedCents: 0,
    // Editor metrics
    editorBaseCents: 0,
    editorConfirmedPoints: 0,
    editorPendingPoints: 0,
    editorPointsTarget: DEFAULT_COMMISSION_RULES.editorPointsTarget,
    editorTargetBonusCents: DEFAULT_COMMISSION_RULES.editorTargetBonusCents,
    editorPointsConfirmedCents: 0,
    editorPointsEstimatedCents: 0,
    editorSpendConfirmedCents: 0,
    editorSpendEstimatedCents: 0,
    editorLogCount: 0,
    // Photographer metrics
    shootBaseCents: 0,
    shootClientCount: 0,
    shootBatchCount: 0,
    shootClientBonusCents: 0,
    shootNextTierMin: null,
    shootNextTierBonusCents: null,
    shootSpendConfirmedCents: 0,
    shootSpendEstimatedCents: 0,
    unpaidActorFeeCount: 0,
    unpaidActorFeeCents: 0,
    // Shared adjustments, attendance & totals
    attendanceLeaveDays: 0,
    attendanceRecordsCount: 0,
    attendanceDeductionCents: 0,
    attendanceRecords: [],
    adjustmentCents: 0,
    confirmedTotalCents: 0,
    estimatedExtraCents: 0,
    items: [],
    adjustmentsList: [],
  };
}

function projectDealsAndCyclesReadOnly(DB, state, {asOf = shanghaiToday(), targetMonth = ''} = {}) {
  const sql = DB.sql;
  const currentMonth = asOf.slice(0, 7);
  const prevMonth = shiftMonth(currentMonth, -1);
  const horizonEnd = monthEnd(shiftMonth(currentMonth, 1));
  const lockedMonths = new Set(sql.prepare('SELECT month FROM finance_commission_locks').all().map(r => r.month));
  const activeClients = (state?.clients || []).filter(c => c && !c.deletedAt);
  const clientsById = new Map(activeClients.map(c => [c.id, c]));
  const confirmedRenewalMap = queryConfirmedRenewalCentsMap(sql, clientsById);
  const adSpendByClient = queryBoundAdSpendLedger(DB);

  const dbDeals = sql.prepare('SELECT * FROM sales_deals ORDER BY deal_date DESC, created_at DESC').all();
  const projectedDeals = dbDeals.map(d => {
    const c = clientsById.get(d.client_id);
    if (!c || d.verify_status === '已驳回' || lockedMonths.has(d.deal_month)) return {...d};
    const nextLaunch = c.start || d.launch_date;
    const nextOps = c.opsOwner !== undefined ? String(c.opsOwner || '') : d.ops_id;
    if (d.verify_status === '待财务核实') {
      const isRebate = inferCooperationMode(c) === 'rebate' ? 1 : 0;
      const platform = VALID_PLATFORMS.includes(c.platform) ? c.platform : (d.platform || '本地推');
      const packageType = isRebate
        ? (c.packageType || '纯返点投放')
        : ((c.packageType && c.packageType !== '纯返点投放') ? c.packageType : (d.package_type || '自定义'));
      const passThrough = c.rebateRate !== undefined && c.rebateRate !== '' && c.rebateRate !== null
        ? Number(c.rebateRate || 0)
        : Number(d.pass_through_rate || 0);
      const platRebate = c.platformRebateRate !== undefined && c.platformRebateRate !== '' && c.platformRebateRate !== null
        ? Number(c.platformRebateRate)
        : Number(d.platform_rebate_rate ?? 12);
      const contractFeeCents = isRebate ? 0 : Math.round(Math.max(0, Number(c.price || 0)) * 100);
      const firstPayRaw = c.firstAmount !== undefined && c.firstAmount !== '' && c.firstAmount !== null
        ? Math.round(Math.max(0, Number(c.firstAmount)) * 100)
        : null;
      const firstPayCents = isRebate ? 0 : (firstPayRaw !== null ? firstPayRaw : contractFeeCents);
      return {
        ...d,
        client_name: c.name || d.client_name,
        launch_date: nextLaunch,
        ops_id: nextOps,
        platform,
        package_type: packageType,
        is_rebate: isRebate,
        pass_through_rate: passThrough,
        platform_rebate_rate: platRebate,
        contract_fee_cents: contractFeeCents,
        first_payment_cents: firstPayCents,
      };
    }
    return {
      ...d,
      client_name: c.name || d.client_name,
      launch_date: nextLaunch,
      ops_id: nextOps,
    };
  });

  const dealByClient = new Map(projectedDeals.map(d => [d.client_id, d]));
  const dbCycles = sql.prepare('SELECT * FROM finance_commission_cycles ORDER BY maturity_date DESC, updated_at DESC').all();
  const cyclesByKey = new Map(dbCycles.map(cy => [`${cy.client_id}:${cy.cycle_index}`, cy]));
  const combinedCycles = [...dbCycles];

  for (const c of activeClients) {
    if (c.stage !== '已成交') continue;
    let deal = dealByClient.get(c.id);
    const isRebateMode = inferCooperationMode(c) === 'rebate';

    if (!deal && c.firstWonAt && validDate(c.firstWonAt)) {
      const contractFeeCents = Math.round(Math.max(0, Number(c.price || 0)) * 100);
      const firstPayCentsRaw = c.firstAmount !== undefined && c.firstAmount !== '' && c.firstAmount !== null
        ? Math.round(Math.max(0, Number(c.firstAmount)) * 100)
        : null;
      const isZeroFeePureRebate = isRebateMode && contractFeeCents === 0 && (firstPayCentsRaw === null || firstPayCentsRaw === 0) && Number(c.rebateRate || 0) === 0;
      if (!isZeroFeePureRebate) {
        const isRebate = isRebateMode ? 1 : 0;
        const platform = VALID_PLATFORMS.includes(c.platform) ? c.platform : '本地推';
        const packageType = c.packageType || (isRebate ? '纯返点投放' : '自定义');
        const firstPayCents = firstPayCentsRaw !== null ? firstPayCentsRaw : (isRebate ? 0 : contractFeeCents);
        const dealDate = c.firstWonAt;
        const dealMonth = dealDate.slice(0, 7);
        const salesId = c.firstWonBy || c.owner || '';
        const opsId = c.opsOwner || '';
        const launchDate = c.start || '';
        const passThrough = Number(c.rebateRate || 0);
        const platRebate = Number(c.platformRebateRate ?? 12);
        deal = {
          id: deterministicUuid('sales_deal', c.id),
          client_id: c.id,
          client_name: c.name,
          sales_id: salesId,
          ops_id: opsId,
          platform,
          package_type: packageType,
          is_rebate: isRebate,
          platform_rebate_rate: platRebate,
          pass_through_rate: passThrough,
          contract_fee_cents: contractFeeCents,
          first_payment_cents: firstPayCents,
          deal_date: dealDate,
          deal_month: dealMonth,
          launch_date: launchDate,
          verify_status: '待财务核实',
          verified_at: '',
          verified_by: '',
          verified_fee_cents: 0,
          linked_entry_id: '',
          note: '',
          created_at: '',
          updated_at: '',
        };
        projectedDeals.push(deal);
        dealByClient.set(c.id, deal);

        if (!cyclesByKey.has(`${c.id}:1`)) {
          const mat1 = launchDate ? addDays(launchDate, 30) : '';
          const sm1 = mat1 ? mat1.slice(0, 7) : '';
          const st1 = cycleStatusForDates(launchDate, mat1, asOf);
          const vCy1 = {
            id: deterministicUuid('commission_cycle', `${c.id}:1`),
            client_id: c.id,
            client_name: c.name,
            cycle_index: 1,
            launch_date: launchDate,
            maturity_date: mat1,
            settle_month: sm1,
            platform,
            package_type: packageType,
            is_rebate: isRebate,
            platform_rebate_rate: platRebate,
            pass_through_rate: passThrough,
            sales_id: salesId,
            ops_id: opsId,
            sales_splits_json: '[]',
            ops_splits_json: '[]',
            service_fee_cents: firstPayCents,
            cost_override_cents: null,
            has_actor: c.actor === '需要' ? 1 : 0,
            ad_spend_cents: 0,
            status: st1,
            linked_entry_id: '',
            note: '',
            updated_at: '',
            updated_by: 'CRM联动',
          };
          cyclesByKey.set(`${c.id}:1`, vCy1);
          combinedCycles.push(vCy1);
        }
      } else if (c.start && validDate(c.start) && !cyclesByKey.has(`${c.id}:1`)) {
        const mat1 = addDays(c.start, 30);
        const sm1 = mat1 ? mat1.slice(0, 7) : '';
        if (sm1 && sm1 >= prevMonth && sm1 <= horizonEnd.slice(0, 7) && !lockedMonths.has(sm1) && !isPausedOnDate(c, mat1)) {
          const vCy1 = {
            id: deterministicUuid('commission_cycle', `${c.id}:1`),
            client_id: c.id,
            client_name: c.name,
            cycle_index: 1,
            launch_date: c.start,
            maturity_date: mat1,
            settle_month: sm1,
            platform: VALID_PLATFORMS.includes(c.platform) ? c.platform : '本地推',
            package_type: c.packageType || '纯返点投放',
            is_rebate: 1,
            platform_rebate_rate: Number(c.platformRebateRate ?? 12),
            pass_through_rate: Number(c.rebateRate || 0),
            sales_id: c.firstWonBy || c.owner || '',
            ops_id: c.opsOwner || '',
            sales_splits_json: '[]',
            ops_splits_json: '[]',
            service_fee_cents: 0,
            cost_override_cents: null,
            has_actor: c.actor === '需要' ? 1 : 0,
            ad_spend_cents: 0,
            status: cycleStatusForDates(c.start, mat1, asOf),
            linked_entry_id: '',
            note: '',
            updated_at: '',
            updated_by: 'CRM联动',
          };
          cyclesByKey.set(`${c.id}:1`, vCy1);
          combinedCycles.push(vCy1);
        }
      }
    }

    if (deal?.verify_status === '已驳回') continue;

    const baseStart = c.start || '';
    if (baseStart && validDate(baseStart)) {
      const isRebate = isRebateMode ? 1 : 0;
      const platform = VALID_PLATFORMS.includes(c.platform) ? c.platform : (deal?.platform || '本地推');
      const packageType = isRebate
        ? (c.packageType || '纯返点投放')
        : ((c.packageType && c.packageType !== '纯返点投放') ? c.packageType : (deal?.package_type || '自定义'));
      const passThrough = Number(c.rebateRate || 0);
      const platRebate = Number(c.platformRebateRate ?? deal?.platform_rebate_rate ?? 12);

      for (let k = 2; k <= 60; k += 1) {
        const mat = addDays(baseStart, 30 * k);
        if (!mat || mat > horizonEnd) break;
        const sm = mat.slice(0, 7);
        const key = `${c.id}:${k}`;
        if (cyclesByKey.has(key)) continue;
        if (sm < prevMonth && !deal) continue;
        if (lockedMonths.has(sm)) continue;
        if (isPausedOnDate(c, mat)) continue;
        const st = cycleStatusForDates(baseStart, mat, asOf);
        const renMonth = shiftMonth(baseStart.slice(0, 7), k - 1);
        const renFeeCents = isRebate ? 0 : (confirmedRenewalMap.get(`${c.id}:${renMonth}`) || 0);
        const vCy = {
          id: deterministicUuid('commission_cycle', key),
          client_id: c.id,
          client_name: c.name,
          cycle_index: k,
          launch_date: baseStart,
          maturity_date: mat,
          settle_month: sm,
          platform,
          package_type: packageType,
          is_rebate: isRebate,
          platform_rebate_rate: platRebate,
          pass_through_rate: passThrough,
          sales_id: deal?.sales_id || c.owner || '',
          ops_id: c.opsOwner || '',
          sales_splits_json: '[]',
          ops_splits_json: '[]',
          service_fee_cents: renFeeCents,
          cost_override_cents: null,
          has_actor: c.actor === '需要' ? 1 : 0,
          ad_spend_cents: 0,
          status: st,
          linked_entry_id: '',
          note: '',
          updated_at: '',
          updated_by: '周期自动生成',
        };
        cyclesByKey.set(key, vCy);
        combinedCycles.push(vCy);
      }
    }
  }

  const firstCycleByClient = new Map();
  for (const cy of combinedCycles) {
    if (cy.cycle_index === 1) firstCycleByClient.set(cy.client_id, cy);
  }

  for (const c of activeClients) {
    const clientEntries = adSpendByClient.get(c.id);
    if (!clientEntries || !clientEntries.length) continue;
    const deal = dealByClient.get(c.id) || null;
    if (deal?.verify_status === '已驳回') continue;
    const isRebate = inferCooperationMode(c) === 'rebate' ? 1 : 0;
    const platform = VALID_PLATFORMS.includes(c.platform) ? c.platform : (deal?.platform || '本地推');
    const packageType = isRebate
      ? (c.packageType || '纯返点投放')
      : ((c.packageType && c.packageType !== '纯返点投放') ? c.packageType : (deal?.package_type || '自定义'));
    const passThrough = Number(c.rebateRate || 0);
    const platRebate = Number(c.platformRebateRate ?? deal?.platform_rebate_rate ?? 12);
    const candidateMonths = new Set(clientEntries.map(e => e.entryMonth).filter(validMonth));
    if (validMonth(targetMonth)) candidateMonths.add(targetMonth);
    for (const m of candidateMonths) {
      if (lockedMonths.has(m)) continue;
      const hasOngoing = combinedCycles.some(cy => cy.client_id === c.id && cy.cycle_index >= 2 && cy.settle_month === m);
      if (hasOngoing) continue;
      const {windowFromDate, windowToDate} = computeEffectiveCycleWindow({client_id: c.id, cycle_index: 2, settle_month: m}, firstCycleByClient);
      if (!windowFromDate || !windowToDate) continue;
      const {windowSpendCents} = sumAdSpendInWindow(clientEntries, windowFromDate, windowToDate);
      if (!(windowSpendCents > 0)) continue;
      const cyIdx = Number(m.replace('-', ''));
      const key = `${c.id}:${cyIdx}`;
      if (cyclesByKey.has(key)) continue;
      const st = windowToDate <= asOf ? '待核算' : '执行中';
      const vCy = {
        id: deterministicUuid('commission_cycle', key),
        client_id: c.id,
        client_name: c.name,
        cycle_index: cyIdx,
        launch_date: windowFromDate,
        maturity_date: windowToDate,
        settle_month: m,
        platform,
        package_type: packageType,
        is_rebate: isRebate,
        platform_rebate_rate: platRebate,
        pass_through_rate: passThrough,
        sales_id: deal?.sales_id || c.owner || '',
        ops_id: c.opsOwner || '',
        sales_splits_json: '[]',
        ops_splits_json: '[]',
        service_fee_cents: 0,
        cost_override_cents: null,
        has_actor: c.actor === '需要' ? 1 : 0,
        ad_spend_cents: windowSpendCents,
        status: st,
        linked_entry_id: '',
        note: '',
        updated_at: '',
        updated_by: '流水自动生成',
      };
      cyclesByKey.set(key, vCy);
      combinedCycles.push(vCy);
    }
  }

  projectedDeals.sort((a, b) => (b.deal_date || '').localeCompare(a.deal_date || '') || (b.created_at || '').localeCompare(a.created_at || ''));
  const projectedCycles = combinedCycles
    .filter(cy => !shouldCleanupPhantomCycle(DB, cy, {client: clientsById.get(cy.client_id) || null, confirmedRenewalMap, lockedMonths, firstCycleByClient, adSpendByClient}))
    .map(cy => {
      const {windowFromDate, windowToDate} = computeEffectiveCycleWindow(cy, firstCycleByClient);
      const autoSpendCents = (windowFromDate && windowToDate)
        ? sumAdSpendInWindow(adSpendByClient.get(cy.client_id), windowFromDate, windowToDate).windowSpendCents
        : 0;
      return resolveLiveCycleState(cy, {
        client: clientsById.get(cy.client_id) || null,
        deal: dealByClient.get(cy.client_id) || null,
        confirmedRenewalMap,
        lockedMonths,
        asOf,
        autoSpendCents,
      });
    })
    .sort((a, b) => (b.maturity_date || '').localeCompare(a.maturity_date || '') || (b.updated_at || '').localeCompare(a.updated_at || ''));

  return {
    deals: projectedDeals,
    dealByClient,
    cycles: projectedCycles,
    firstCycleByClient,
    adSpendByClient,
    lockedMonths,
    confirmedRenewalMap,
  };
}

export function computeMonthlyPayroll(DB, targetMonth = '') {
  const sql = DB.sql;
  const today = shanghaiToday();
  const month = validMonth(targetMonth) ? targetMonth : today.slice(0, 7);
  const lockRow = sql.prepare('SELECT locked_at, locked_by, snapshot_json FROM finance_commission_locks WHERE month=?').get(month);
  if (lockRow) {
    const frozen = JSON.parse(lockRow.snapshot_json);
    return {...frozen, locked: true, lockedAt: lockRow.locked_at, lockedBy: lockRow.locked_by};
  }

  const {state} = snapshot(DB);
  const projected = projectDealsAndCyclesReadOnly(DB, state, {asOf: today, targetMonth: month});
  const rules = getEffectiveRules(sql, month);
  const prevMonth = shiftMonth(month, -1);
  const mEnd = monthEnd(month);

  const people = (state.people || []).filter(p => p && p.id);
  const memberMap = new Map(people.map(p => [p.id, emptyPersonPayroll(p)]));
  const ensureMember = id => {
    if (!id) return null;
    if (!memberMap.has(id)) memberMap.set(id, emptyPersonPayroll({id, name: id, role: ''}));
    return memberMap.get(id);
  };
  const clientMap = new Map((state.clients || []).map(c => [c.id, c]));
  const defaultPhotographerId = people.find(p => String(p.role || '').includes('摄影'))?.id || '';
  const latestEditorByClient = new Map();
  for (const [key, period] of Object.entries(state.periods || {})) {
    const cid = key.split(':')[0];
    const ed = period?.tasks?.[2]?.owner || '';
    if (cid && ed && (key === `${cid}:${month}` || !latestEditorByClient.has(cid))) {
      latestEditorByClient.set(cid, ed);
    }
  }

  // Verified new deals per sales rep per deal_month
  const minDealFeeCents = Number(rules.salesMinDealFeeCents ?? DEFAULT_COMMISSION_RULES.salesMinDealFeeCents);
  const isValidSalesDeal = d => !d.is_rebate && (d.verified_fee_cents || d.first_payment_cents || d.contract_fee_cents || 0) >= minDealFeeCents;
  const dealCountMap = new Map();
  const dealRows = projected.deals.map(d => ({...d, countsAsValidDeal: isValidSalesDeal(d)}));
  const dealByClient = projected.dealByClient;

  for (const d of dealRows) {
    if (d.verify_status === '已核实' && d.countsAsValidDeal) {
      const k = `${d.sales_id}:${d.deal_month}`;
      dealCountMap.set(k, (dealCountMap.get(k) || 0) + 1);
    }
    if (d.deal_month === month) {
      const m = ensureMember(d.sales_id);
      if (m) {
        if (d.verify_status === '已核实') {
          if (d.countsAsValidDeal) m.verifiedDealCount += 1;
          m.verifiedContractCents += d.verified_fee_cents || d.first_payment_cents || d.contract_fee_cents || 0;
        } else if (d.verify_status === '待财务核实' && d.countsAsValidDeal) {
          m.pendingDealCount += 1;
        }
      }
    }
    if (d.deal_month === prevMonth && d.verify_status === '已核实' && d.countsAsValidDeal) {
      const m = ensureMember(d.sales_id);
      if (m) m.prevMonthDealCount += 1;
    }
  }

  for (const m of memberMap.values()) {
    const isSales = String(m.role).includes('销售') || m.verifiedDealCount > 0 || m.prevMonthDealCount > 0;
    const isOps = String(m.role).includes('运营');
    const isEditor = String(m.role).includes('剪辑');
    const isShoot = String(m.role).includes('摄影');
    if (isSales) {
      m.salesBaseCents = resolveSalesTier(rules, m.prevMonthDealCount).baseCents;
      m.nextMonthSalesBaseCents = resolveSalesTier(rules, m.verifiedDealCount).baseCents;
    } else {
      m.salesBaseCents = 0;
      m.nextMonthSalesBaseCents = 0;
    }
    if (isOps) m.opsBaseCents = rules.opsBaseCents || 0;
    if (isEditor) m.editorBaseCents = rules.editorBaseCents || 0;
    if (isShoot) m.shootBaseCents = rules.shootBaseCents || 0;
    m.editorPointsTarget = Number(rules.editorPointsTarget || DEFAULT_COMMISSION_RULES.editorPointsTarget);
    m.editorTargetBonusCents = Number(rules.editorTargetBonusCents || DEFAULT_COMMISSION_RULES.editorTargetBonusCents);
  }

  // Operations active service-fee client count for target month
  for (const c of state.clients || []) {
    if (c.deletedAt || isPureRebateClient(c) || c.stage !== '已成交') continue;
    if (!c.start || c.start > mEnd || isPausedForMonth(c, month)) continue;
    const ops = ensureMember(c.opsOwner);
    if (ops) ops.opsActiveClientCount += 1;
  }
  for (const m of memberMap.values()) {
    if (m.opsActiveClientCount > 0 || String(m.role).includes('运营')) {
      m.opsClientBonusCents = resolveOpsTierBonus(rules, m.opsActiveClientCount);
    }
  }

  // Editor daily production points for target month
  const prodLogs = sql.prepare(
    'SELECT * FROM workspace_production_logs WHERE month=? ORDER BY work_date DESC, created_at DESC'
  ).all(month);
  for (const row of prodLogs) {
    if (row.status !== '已确认' && row.status !== '待核对') continue;
    const ed = ensureMember(row.editor_id);
    if (!ed) continue;
    ed.editorLogCount += 1;
    if (row.status === '已确认') {
      ed.editorConfirmedPoints = roundPoints(ed.editorConfirmedPoints + Number(row.points || 0));
    } else {
      ed.editorPendingPoints = roundPoints(ed.editorPendingPoints + Number(row.points || 0));
    }
  }
  const edTarget = Number(rules.editorPointsTarget || DEFAULT_COMMISSION_RULES.editorPointsTarget);
  const edPool = Number(rules.editorTargetBonusCents || DEFAULT_COMMISSION_RULES.editorTargetBonusCents);
  for (const m of memberMap.values()) {
    if (edTarget > 0) {
      m.editorPointsConfirmedCents = Math.round((m.editorConfirmedPoints / edTarget) * edPool);
      m.editorPointsEstimatedCents = Math.round((m.editorPendingPoints / edTarget) * edPool);
    }
  }

  // Photographer completed shoots & unpaid actor-fee tracking
  const shootClientSets = new Map();
  const shootOwnerByClientMonth = new Map();
  const shootBatches = [];
  for (const b of state.batches || []) {
    if (!b || b.deletedAt) continue;
    const batchMonth = validDate(b.date || '') ? b.date.slice(0, 7) : (validMonth(b.month || '') ? b.month : '');
    const shootOwner = b.shootOwner || defaultPhotographerId;
    const isCompleted = COMPLETED_SHOOT_STATUSES.includes(b.status);
    const isUnpaidActor = isCompleted && (b.actorFeeStatus === '未付' || (b.actor === '需要' && !b.actorFeeStatus));
    if (batchMonth === month && isCompleted && shootOwner) {
      const m = ensureMember(shootOwner);
      if (m) {
        m.shootBatchCount += 1;
        if (!shootClientSets.has(shootOwner)) shootClientSets.set(shootOwner, new Set());
        shootClientSets.get(shootOwner).add(b.client || b.name || b.id);
        if (b.client && !shootOwnerByClientMonth.has(b.client)) shootOwnerByClientMonth.set(b.client, shootOwner);
      }
    }
    if (isUnpaidActor && shootOwner) {
      const m = ensureMember(shootOwner);
      if (m) {
        m.unpaidActorFeeCount += 1;
        m.unpaidActorFeeCents += Number(b.actorFeeCents || 0);
      }
    }
    if (batchMonth === month || isUnpaidActor) {
      const cl = b.client ? clientMap.get(b.client) : null;
      shootBatches.push({
        id: b.id,
        client: b.client || '',
        clientName: cl?.name || b.name || '未关联客户',
        name: b.name || '',
        date: b.date || '',
        batchMonth,
        slot: b.slot || '',
        status: b.status || '待拍摄',
        shootOwner,
        actor: b.actor || '不需要',
        actorFeeCents: Number(b.actorFeeCents || 0),
        actorFeeStatus: b.actorFeeStatus || (b.actor === '需要' ? '未付' : '无演员费'),
        linkedReimbursementId: b.linkedReimbursementId || '',
        isUnpaidActor,
      });
    }
  }
  shootBatches.sort((a, b) => (b.date || b.batchMonth || '').localeCompare(a.date || a.batchMonth || ''));
  for (const m of memberMap.values()) {
    const clientSet = shootClientSets.get(m.personId);
    m.shootClientCount = clientSet ? clientSet.size : 0;
    if (m.shootClientCount > 0 || String(m.role).includes('摄影')) {
      const tier = resolveShootTier(rules, m.shootClientCount);
      m.shootClientBonusCents = tier.bonusCents;
      m.shootNextTierMin = tier.nextMin;
      m.shootNextTierBonusCents = tier.nextBonusCents;
    }
  }

  const confirmedRenewalMap = projected.confirmedRenewalMap;
  const rawAllCycles = projected.cycles;

  // Cycle commissions maturing in target month
  const cycleRows = rawAllCycles
    .filter(cy => cy.settle_month === month && cy.status !== '已退单')
    .sort((a, b) => (a.maturity_date || '').localeCompare(b.maturity_date || '') || (a.client_name || '').localeCompare(b.client_name || '', 'zh-CN'));
  for (const cy of cycleRows) {
    const confirmed = cy.status === '已核算';
    const margin = passThroughMargin(cy.platform_rebate_rate, cy.pass_through_rate);
    const deal = dealByClient.get(cy.client_id);
    const dealMonth = deal?.deal_month || (cy.launch_date ? cy.launch_date.slice(0, 7) : month);

    const salesSplits = parseSplits(cy.sales_splits_json, cy.sales_id);
    const opsSplits = parseSplits(cy.ops_splits_json, cy.ops_id);

    if (cy.cycle_index === 1) {
      const costCents = cy.is_rebate
        ? 0
        : packageCostCents(rules, cy.package_type, Boolean(cy.has_actor), cy.cost_override_cents);
      const totalFirstFeeComm = (!cy.is_rebate && cy.service_fee_cents > 0)
        ? firstMonthFeeCommissionCents(cy.service_fee_cents, costCents, rules.salesFirstFeeShare)
        : 0;

      for (const sp of salesSplits) {
        const member = ensureMember(sp.personId);
        if (!member) continue;
        const feePart = Math.round(totalFirstFeeComm * sp.ratio);
        const dealCountInDealMonth = dealCountMap.get(`${sp.personId}:${dealMonth}`) ?? member.verifiedDealCount;
        const tier = resolveSalesTier(rules, dealCountInDealMonth);
        const rawRate = tier.rates?.[cy.platform] ?? 0.03;
        const effectiveRate = rawRate * margin;
        const spendPart = Math.round(spendCommissionCents(cy.ad_spend_cents, effectiveRate) * sp.ratio);

        if (confirmed) {
          member.salesFirstFeeConfirmedCents += feePart;
          member.salesSpendConfirmedCents += spendPart;
        } else {
          member.salesFirstFeeEstimatedCents += feePart;
          member.salesSpendEstimatedCents += spendPart;
        }
        member.items.push({
          cycleId: cy.id,
          clientId: cy.client_id,
          clientName: cy.client_name,
          cycleIndex: cy.cycle_index,
          roleType: 'sales',
          platform: cy.platform,
          packageType: cy.package_type,
          isRebate: Boolean(cy.is_rebate),
          maturityDate: cy.maturity_date,
          status: cy.status,
          ratio: sp.ratio,
          serviceFeeCents: cy.service_fee_cents,
          costCents,
          adSpendCents: cy.ad_spend_cents,
          effectiveRate,
          feeCommissionCents: feePart,
          spendCommissionCents: spendPart,
          totalCommissionCents: feePart + spendPart,
          confirmed,
        });
      }
    } else {
      const totalRenewalFeeComm = !cy.is_rebate && cy.service_fee_cents > 0
        ? Math.round(cy.service_fee_cents * (rules.salesRenewalFeeRate ?? 0.1))
        : 0;
      const baseRate = rules.salesOngoingSpendRates?.[cy.platform] ?? 0.01;
      const effRate = baseRate * (rules.salesApplyPassThroughOnRenewal ? margin : 1);
      const totalRenewalSpendComm = spendCommissionCents(cy.ad_spend_cents, effRate);

      for (const sp of salesSplits) {
        const member = ensureMember(sp.personId);
        if (!member) continue;
        const feePart = Math.round(totalRenewalFeeComm * sp.ratio);
        const spendPart = Math.round(totalRenewalSpendComm * sp.ratio);
        const partTotal = feePart + spendPart;
        if (confirmed) member.salesRenewalConfirmedCents += partTotal;
        else member.salesRenewalEstimatedCents += partTotal;

        member.items.push({
          cycleId: cy.id,
          clientId: cy.client_id,
          clientName: cy.client_name,
          cycleIndex: cy.cycle_index,
          roleType: 'sales',
          platform: cy.platform,
          packageType: cy.package_type,
          isRebate: Boolean(cy.is_rebate),
          maturityDate: cy.maturity_date,
          status: cy.status,
          ratio: sp.ratio,
          serviceFeeCents: cy.service_fee_cents,
          costCents: 0,
          adSpendCents: cy.ad_spend_cents,
          effectiveRate: effRate,
          feeCommissionCents: feePart,
          spendCommissionCents: spendPart,
          totalCommissionCents: partTotal,
          confirmed,
        });
      }
    }

    // Operations spend rebate bonus
    const opsRate = (rules.opsSpendRate ?? 0.01) * (rules.opsApplyPassThrough ? margin : 1);
    const totalOpsSpend = spendCommissionCents(cy.ad_spend_cents, opsRate);
    for (const sp of opsSplits) {
      const member = ensureMember(sp.personId);
      if (!member) continue;
      const part = Math.round(totalOpsSpend * sp.ratio);
      if (confirmed) member.opsSpendConfirmedCents += part;
      else member.opsSpendEstimatedCents += part;
      member.items.push({
        cycleId: cy.id,
        clientId: cy.client_id,
        clientName: cy.client_name,
        cycleIndex: cy.cycle_index,
        roleType: 'ops',
        platform: cy.platform,
        packageType: cy.package_type,
        isRebate: Boolean(cy.is_rebate),
        maturityDate: cy.maturity_date,
        status: cy.status,
        ratio: sp.ratio,
        serviceFeeCents: cy.service_fee_cents,
        costCents: 0,
        adSpendCents: cy.ad_spend_cents,
        effectiveRate: opsRate,
        feeCommissionCents: 0,
        spendCommissionCents: part,
        totalCommissionCents: part,
        confirmed,
      });
    }

    // Optional editor spend rebate bonus (default 0%)
    const edRate = (Number(rules.editorSpendRate) || 0) * (rules.editorApplyPassThrough !== false ? margin : 1);
    const edOwnerId = latestEditorByClient.get(cy.client_id) || '';
    if (edRate > 0 && edOwnerId) {
      const edMember = ensureMember(edOwnerId);
      if (edMember) {
        const part = spendCommissionCents(cy.ad_spend_cents, edRate);
        if (confirmed) edMember.editorSpendConfirmedCents += part;
        else edMember.editorSpendEstimatedCents += part;
        edMember.items.push({
          cycleId: cy.id,
          clientId: cy.client_id,
          clientName: cy.client_name,
          cycleIndex: cy.cycle_index,
          roleType: 'editor',
          platform: cy.platform,
          packageType: cy.package_type,
          isRebate: Boolean(cy.is_rebate),
          maturityDate: cy.maturity_date,
          status: cy.status,
          ratio: 1,
          serviceFeeCents: cy.service_fee_cents,
          costCents: 0,
          adSpendCents: cy.ad_spend_cents,
          effectiveRate: edRate,
          feeCommissionCents: 0,
          spendCommissionCents: part,
          totalCommissionCents: part,
          confirmed,
        });
      }
    }

    // Optional photographer spend rebate bonus (reserved, default 0%)
    const cl = clientMap.get(cy.client_id);
    const shRate = (Number(rules.shootSpendRate) || 0) * (rules.shootApplyPassThrough !== false ? margin : 1);
    const shOwnerId = shootOwnerByClientMonth.get(cy.client_id) || defaultPhotographerId;
    if (shRate > 0 && shOwnerId && (!cl || cl.requiresFilming !== false)) {
      const shMember = ensureMember(shOwnerId);
      if (shMember) {
        const part = spendCommissionCents(cy.ad_spend_cents, shRate);
        if (confirmed) shMember.shootSpendConfirmedCents += part;
        else shMember.shootSpendEstimatedCents += part;
        shMember.items.push({
          cycleId: cy.id,
          clientId: cy.client_id,
          clientName: cy.client_name,
          cycleIndex: cy.cycle_index,
          roleType: 'shoot',
          platform: cy.platform,
          packageType: cy.package_type,
          isRebate: Boolean(cy.is_rebate),
          maturityDate: cy.maturity_date,
          status: cy.status,
          ratio: 1,
          serviceFeeCents: cy.service_fee_cents,
          costCents: 0,
          adSpendCents: cy.ad_spend_cents,
          effectiveRate: shRate,
          feeCommissionCents: 0,
          spendCommissionCents: part,
          totalCommissionCents: part,
          confirmed,
        });
      }
    }
  }

  const adjRows = sql.prepare('SELECT * FROM finance_commission_adjustments WHERE month=? ORDER BY created_at DESC').all(month);
  for (const adj of adjRows) {
    const member = ensureMember(adj.person_id);
    if (!member) continue;
    const signed = ['deduction', 'clawback'].includes(adj.kind) ? -Math.abs(adj.amount_cents) : Math.abs(adj.amount_cents);
    member.adjustmentCents += signed;
    member.adjustmentsList.push({
      id: adj.id,
      kind: adj.kind,
      roleType: adj.role_type,
      amountCents: signed,
      title: adj.title,
      note: adj.note,
      createdAt: adj.created_at,
      createdBy: adj.created_by,
    });
  }

  const workDays = Number(rules.attendanceWorkDays) > 0 ? Number(rules.attendanceWorkDays) : DEFAULT_ATTENDANCE_WORK_DAYS;
  const attRows = sql.prepare(
    "SELECT * FROM workspace_attendance WHERE month=? AND deleted_at='' ORDER BY work_date ASC, created_at ASC"
  ).all(month);
  const attendanceRecords = [];
  for (const att of attRows) {
    const member = ensureMember(att.person_id);
    const memberBaseCents = member
      ? (member.salesBaseCents || 0) + (member.opsBaseCents || 0) + (member.editorBaseCents || 0) + (member.shootBaseCents || 0)
      : 0;
    const deductionCents = computeAttendanceRecordDeductionCents(att, memberBaseCents, workDays);
    if (member) {
      member.attendanceRecordsCount += 1;
      member.attendanceDeductionCents += deductionCents;
      if (att.kind === '事假' || att.kind === '病假') {
        member.attendanceLeaveDays = roundPoints(member.attendanceLeaveDays + Number(att.days || 0));
      }
      member.attendanceRecords.push({
        id: att.id,
        workDate: att.work_date,
        kind: att.kind,
        slot: att.slot,
        days: Number(att.days || 0),
        deductOverrideCents: att.deduct_override_cents === null || att.deduct_override_cents === undefined ? null : Number(att.deduct_override_cents),
        deductionCents,
        note: att.note || '',
        createdBy: att.created_by || '',
      });
    }
    attendanceRecords.push({
      id: att.id,
      workDate: att.work_date,
      month: att.month,
      personId: att.person_id,
      personName: member?.name || att.person_id,
      kind: att.kind,
      slot: att.slot,
      days: Number(att.days || 0),
      deductOverrideCents: att.deduct_override_cents === null || att.deduct_override_cents === undefined ? null : Number(att.deduct_override_cents),
      deductionCents,
      note: att.note || '',
      createdBy: att.created_by || '',
      createdAt: att.created_at || '',
    });
  }

  for (const m of memberMap.values()) {
    m.confirmedTotalCents =
      m.salesBaseCents +
      m.salesFirstFeeConfirmedCents +
      m.salesSpendConfirmedCents +
      m.salesRenewalConfirmedCents +
      m.opsBaseCents +
      m.opsClientBonusCents +
      m.opsSpendConfirmedCents +
      m.editorBaseCents +
      m.editorPointsConfirmedCents +
      m.editorSpendConfirmedCents +
      m.shootBaseCents +
      m.shootClientBonusCents +
      m.shootSpendConfirmedCents +
      m.adjustmentCents -
      m.attendanceDeductionCents;
    m.estimatedExtraCents =
      m.salesFirstFeeEstimatedCents +
      m.salesSpendEstimatedCents +
      m.salesRenewalEstimatedCents +
      m.opsSpendEstimatedCents +
      m.editorPointsEstimatedCents +
      m.editorSpendEstimatedCents +
      m.shootSpendEstimatedCents;
  }

  const allCycles = rawAllCycles
    .map(cy => {
      const hasOverride = Number.isSafeInteger(cy.cost_override_cents) && cy.cost_override_cents >= 0;
      const effectiveCostCents = cy.is_rebate || cy.cycle_index !== 1
        ? 0
        : packageCostCents(rules, cy.package_type, Boolean(cy.has_actor), cy.cost_override_cents);
      const costPending = Boolean(!cy.is_rebate && cy.cycle_index === 1 && !hasOverride && cy.status !== '已核算' && cy.status !== '已退单' && cy.service_fee_cents > 0);
      let renewalMonth = '';
      let renewalConfirmedCents = 0;
      let renewalStatus = '首月新单';
      if (cy.cycle_index >= 2) {
        renewalMonth = (cy.cycle_index <= 60 && validDate(cy.launch_date || ''))
          ? shiftMonth(cy.launch_date.slice(0, 7), cy.cycle_index - 1)
          : (cy.settle_month || '');
        renewalConfirmedCents = renewalMonth ? (confirmedRenewalMap.get(`${cy.client_id}:${renewalMonth}`) || 0) : 0;
        const cl = clientMap.get(cy.client_id);
        const billingStart = cl ? (currentBillingStart(cl) || cl.start || '') : '';
        const periodObj = renewalMonth ? state.periods?.[`${cy.client_id}:${renewalMonth}`] : null;
        const periodRenewal = (billingStart && cl && billingStart !== cl.start)
          ? (periodObj?.serviceRenewals?.[billingStart]?.renewal || '')
          : (periodObj?.renewal || '');
        renewalStatus = cy.is_rebate
          ? '纯返点代投'
          : (renewalConfirmedCents > 0 || periodRenewal === '已续费'
            ? '已续费'
            : (periodRenewal === '不续费' ? '不续费' : '待续费'));
      }
      const {windowFromDate, windowToDate} = computeEffectiveCycleWindow(cy, projected.firstCycleByClient);
      const spendRef = (windowFromDate && windowToDate)
        ? sumAdSpendInWindow(projected.adSpendByClient?.get(cy.client_id), windowFromDate, windowToDate)
        : {windowSpendCents: 0, entryCount: 0};
      return {
        ...cy,
        effectiveCostCents,
        costPending,
        renewalMonth,
        renewalStatus,
        renewalConfirmedCents,
        windowFromDate,
        windowToDate,
        windowSpendCents: spendRef.windowSpendCents,
        windowSpendEntryCount: spendRef.entryCount,
      };
    });
  const unlaunchedCycles = allCycles.filter(c => c.status === '待上线');

  return {
    month,
    prevMonth,
    locked: false,
    rules,
    members: [...memberMap.values()],
    deals: dealRows,
    cycles: allCycles,
    unlaunchedCycles,
    adjustments: adjRows,
    productionLogs: prodLogs,
    shootBatches,
    attendanceRecords,
  };
}

function maybeEmitReceiptCelebration(DB, st, client, targetMonth) {
  if (!DB?.sql || !client || client.deletedAt || !targetMonth) return;
  if (inferCooperationMode(client) === 'rebate') return;
  const actorId = client.opsOwner || client.operationsOwner || client.owner || '';
  const actorName = (st?.people || []).find(p => p.id === actorId)?.name || '';
  try {
    recordCelebration(DB, {
      type: 'receipt',
      eventKey: `receipt:${client.id}:${targetMonth}`,
      month: shanghaiToday().slice(0, 7),
      clientId: client.id,
      clientName: client.name,
      actorId,
      actorName,
      title: '💰 服务费收齐',
      message: `${client.name} · ${targetMonth} · 款项圆满收齐，辛苦跟进与交付的每一位`,
    });
  } catch {}
}

function applyDealClientPatchAndCelebrate(DB, clientId, dealMonth, feeCents, clientPatch = null) {
  let latestState = null;
  let targetClient = null;
  if (clientPatch && typeof clientPatch === 'object' && Object.keys(clientPatch).length > 0) {
    const saved = mutateWorkspaceSync(DB, st => {
      const c = (st.clients || []).find(x => x.id === clientId);
      if (!c) return false;
      const changedPaths = [];
      for (const [field, val] of Object.entries(clientPatch)) {
        if (val !== undefined && c[field] !== val) {
          c[field] = val;
          changedPaths.push(['clients', clientId, field]);
        }
      }
      targetClient = c;
      if (!changedPaths.length) return false;
      return {changedPaths};
    });
    latestState = saved?.state || readWorkspaceSync(DB)?.state || null;
  } else {
    latestState = readWorkspaceSync(DB)?.state || null;
  }
  if (!targetClient && latestState) {
    targetClient = (latestState.clients || []).find(x => x.id === clientId) || null;
  }
  if (dealMonth && feeCents > 0 && targetClient && inferCooperationMode(targetClient) === 'service') {
    const contractCents = clientStandardPriceCents(targetClient);
    if (contractCents <= 0 || feeCents >= contractCents) {
      maybeEmitReceiptCelebration(DB, latestState, targetClient, dealMonth);
    }
  }
}

/**
 * Reconciles a client's commission cycle service fee and receipt celebration / due notifications
 * from confirmed renewal ledger entries for a target YYYY-MM month without mutating workspace_state.periods.
 */
export function reconcileClientRenewal(DB, clientId, targetMonth) {
  if (!clientId || !validMonth(targetMonth)) return;
  const sql = DB.sql;
  const now = new Date().toISOString();

  const ws = readWorkspaceSync(DB);
  const st = ws?.state ?? null;
  const matchedClient = st ? ((st.clients || []).find(x => x.id === clientId && !x.deletedAt) || null) : null;
  const isSubsequentMonth = Boolean(matchedClient?.start && validDate(matchedClient.start) && monthsBetween(matchedClient.start.slice(0, 7), targetMonth) >= 1);

  let explicitRenewalCents = 0;
  let plainServiceFeeCents = 0;
  const entryRows = sql.prepare(`
    SELECT category, SUM(amount_cents) AS total_cents
    FROM finance_entries
    WHERE customer_id = ?
      AND deleted_at = ''
      AND status = '已确认'
      AND linked_type <> 'sales_deal'
      AND (direction = '+' OR (direction = '' AND amount_cents > 0))
      AND amount_cents > 0
      AND category IN ('续费服务费', '服务费续费', '续费', '服务费')
      AND (CASE WHEN renewal_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' THEN renewal_month ELSE entry_month END) = ?
    GROUP BY category
  `).all(clientId, targetMonth);
  for (const r of entryRows) {
    if (r.category === '续费服务费' || r.category === '服务费续费' || r.category === '续费') {
      explicitRenewalCents += Number(r.total_cents || 0);
    } else if (r.category === '服务费') {
      plainServiceFeeCents += Number(r.total_cents || 0);
    }
  }
  const confirmedRenewalCents = explicitRenewalCents + (isSubsequentMonth ? plainServiceFeeCents : 0);

  const verifiedDeals = sql.prepare(
    "SELECT deal_month, launch_date, verified_fee_cents FROM sales_deals WHERE client_id=? AND verify_status='已核实' AND is_rebate=0"
  ).all(clientId);
  const dealVerifiedCents = verifiedDeals
    .filter(d => effectiveDealBillingMonth(matchedClient, d) === targetMonth)
    .reduce((sum, d) => sum + Number(d.verified_fee_cents || 0), 0);
  if (!isSubsequentMonth && explicitRenewalCents === 0 && plainServiceFeeCents === 0 && dealVerifiedCents === 0) {
    return;
  }
  const totalReceivedCents = isSubsequentMonth
    ? (dealVerifiedCents + confirmedRenewalCents)
    : (dealVerifiedCents > 0 ? (dealVerifiedCents + explicitRenewalCents) : (explicitRenewalCents + plainServiceFeeCents));

  if (matchedClient && inferCooperationMode(matchedClient) === 'service') {
    const dueCount = monthlyChargeDates(matchedClient, targetMonth).length;
    const unitPriceCents = clientStandardPriceCents(matchedClient);
    const expectedCents = unitPriceCents * (dueCount || 1);
    if (confirmedRenewalCents > 0 && (expectedCents <= 0 || totalReceivedCents >= expectedCents)) {
      maybeEmitReceiptCelebration(DB, st, matchedClient, targetMonth);
    }
    if (confirmedRenewalCents > 0 || (expectedCents > 0 && totalReceivedCents >= expectedCents)) {
      try {
        sql.prepare("UPDATE workspace_notifications SET revoked_at=? WHERE dedupe_key LIKE ? AND revoked_at=''")
          .run(now, `renewal:${clientId}:${targetMonth}:%`);
      } catch {}
    }
  }

  if (matchedClient?.start && validDate(matchedClient.start)) {
    const cycleIdx = monthsBetween(matchedClient.start.slice(0, 7), targetMonth) + 1;
    if (cycleIdx >= 2) {
      const cy = sql.prepare('SELECT * FROM finance_commission_cycles WHERE client_id=? AND cycle_index=?').get(clientId, cycleIdx);
      const lockedSet = new Set(sql.prepare('SELECT month FROM finance_commission_locks').all().map(r => r.month));
      if (cy) {
        if (!lockedSet.has(cy.settle_month) && !['已核算', '已退单'].includes(cy.status)) {
          sql.prepare('UPDATE finance_commission_cycles SET service_fee_cents=?, updated_at=?, updated_by=? WHERE id=?')
            .run(confirmedRenewalCents, now, '财务续费联动', cy.id);
        }
      } else if (confirmedRenewalCents > 0) {
        const mat = addDays(matchedClient.start, 30 * cycleIdx);
        const sm = mat ? mat.slice(0, 7) : '';
        if (sm && !lockedSet.has(sm)) {
          const deal = sql.prepare('SELECT * FROM sales_deals WHERE client_id=?').get(clientId);
          const isRebate = inferCooperationMode(matchedClient) === 'rebate' ? 1 : 0;
          const platform = VALID_PLATFORMS.includes(matchedClient.platform) ? matchedClient.platform : (deal?.platform || '本地推');
          const packageType = matchedClient.packageType || deal?.package_type || '自定义';
          const st = cycleStatusForDates(matchedClient.start, mat, shanghaiToday());
          sql.prepare(
            `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,'','',?,?)`
          ).run(
            randomUUID(), clientId, matchedClient.name, cycleIdx, matchedClient.start, mat, sm,
            platform, packageType, isRebate, Number(matchedClient.platformRebateRate ?? deal?.platform_rebate_rate ?? 12),
            Number(matchedClient.rebateRate || 0), deal?.sales_id || matchedClient.owner || '', matchedClient.opsOwner || '',
            isRebate ? 0 : confirmedRenewalCents, matchedClient.actor === '需要' ? 1 : 0, st, now, '财务续费联动'
          );
        }
      }
    }
  }
}

function clawbackLockedCycles(sql, clientId, reasonTitle, account) {
  let targetMonth = shanghaiToday().slice(0, 7);
  while (sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(targetMonth)) {
    targetMonth = shiftMonth(targetMonth, 1);
  }
  const now = new Date().toISOString();
  const locks = sql.prepare('SELECT month, snapshot_json FROM finance_commission_locks').all();
  for (const lk of locks) {
    const snap = JSON.parse(lk.snapshot_json);
    for (const member of snap.members || []) {
      for (const item of member.items || []) {
        if (item.clientId === clientId && item.confirmed && item.totalCommissionCents > 0) {
          const already = sql.prepare('SELECT id FROM finance_commission_adjustments WHERE linked_cycle_id=? AND person_id=? AND kind=?')
            .get(item.cycleId, member.personId, 'clawback');
          if (already) continue;
          sql.prepare(
            `INSERT INTO finance_commission_adjustments(id,month,person_id,role_type,kind,amount_cents,title,note,linked_cycle_id,created_at,created_by)
             VALUES(?,?,?,?, 'clawback', ?,?,?,?,?,?)`
          ).run(
            randomUUID(),
            targetMonth,
            member.personId,
            item.roleType,
            item.totalCommissionCents,
            `退单冲销：${item.clientName}（${lk.month}第${item.cycleIndex}月）`,
            reasonTitle,
            item.cycleId,
            now,
            account.name
          );
        }
      }
    }
  }
}

export function verifyDeal(DB, input, account) {
  const id = clean(String(input.id || ''), 120);
  const act = input.action === 'reject' ? 'reject' : 'verify';
  if (!id) fail('缺少新单标识');
  const sql = DB.sql;
  const now = new Date().toISOString();
  const today = shanghaiToday();

  let oldDealMonth = '';
  let nextDealMonth = '';
  let clientIdForReconcile = '';

  if (!sql.prepare('SELECT id FROM sales_deals WHERE id=?').get(id)) {
    const ws = readWorkspaceSync(DB);
    if (ws?.state) syncWorkspaceDeals(DB, ws.state, {asOf: today});
  }

  sql.exec('BEGIN IMMEDIATE');
  try {
    const deal = sql.prepare('SELECT * FROM sales_deals WHERE id=?').get(id);
    if (!deal) fail('找不到该新单记录', 404);
    oldDealMonth = deal.deal_month;
    clientIdForReconcile = deal.client_id;

    if (act === 'verify') {
      const feeCents = Number.isSafeInteger(input.verifiedFeeCents) && input.verifiedFeeCents >= 0
        ? input.verifiedFeeCents
        : deal.first_payment_cents;
      const vDate = validDate(clean(input.verifiedDate || '', 10)) ? clean(input.verifiedDate, 10) : today;
      const finAccount = clean(input.financeAccount || '', 100);
      const note = clean(input.note || '', 500);

      let nextDealDate = deal.deal_date;
      if (input.dealDate !== undefined) {
        const dd = clean(String(input.dealDate || ''), 10);
        if (!validDate(dd)) fail('成单日期格式无效');
        nextDealDate = dd;
      }
      nextDealMonth = nextDealDate.slice(0, 7);
      if (nextDealMonth !== deal.deal_month) {
        if (sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(deal.deal_month)) {
          fail(`${deal.deal_month} 已锁账，不可修改原成单月份`, 409);
        }
        if (sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(nextDealMonth)) {
          fail(`${nextDealMonth} 已锁账，不可将成单改入该月`, 409);
        }
      }

      let nextLaunchDate = deal.launch_date;
      if (input.launchDate !== undefined) {
        const ld = clean(String(input.launchDate || ''), 10);
        if (ld && !validDate(ld)) fail('上线日期格式无效');
        nextLaunchDate = ld;
      }

      sql.prepare(
        "UPDATE sales_deals SET verify_status='已核实', verified_at=?, verified_by=?, verified_fee_cents=?, deal_date=?, deal_month=?, launch_date=?, note=?, updated_at=? WHERE id=?"
      ).run(now, account.name, feeCents, nextDealDate, nextDealMonth, nextLaunchDate, note || deal.note, now, id);

      if (deal.linked_entry_id) {
        const entryRow = sql.prepare('SELECT payload FROM finance_entries WHERE id=?').get(deal.linked_entry_id);
        if (entryRow) {
          const ep = JSON.parse(entryRow.payload);
          ep.status = '已确认';
          ep.amountCents = feeCents;
          ep.performanceCents = deal.is_rebate ? 0 : feeCents;
          ep.date = vDate;
          if (finAccount) ep.account = finAccount;
          sql.prepare('UPDATE finance_entries SET payload=?, updated_at=?, updated_by=?, revision=revision+1 WHERE id=?')
            .run(JSON.stringify(ep), now, account.name, deal.linked_entry_id);
        }
      }

      const c1 = sql.prepare('SELECT * FROM finance_commission_cycles WHERE client_id=? AND cycle_index=1').get(deal.client_id);
      const mat1 = nextLaunchDate ? addDays(nextLaunchDate, 30) : '';
      const sm1 = mat1 ? mat1.slice(0, 7) : '';
      const st1 = cycleStatusForDates(nextLaunchDate, mat1, today);
      if (c1) {
        if (!['已核算', '已退单'].includes(c1.status)) {
          const c1OldLocked = c1.settle_month && sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(c1.settle_month);
          const c1NewLocked = sm1 && sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(sm1);
          if (!c1OldLocked && !c1NewLocked) {
            sql.prepare('UPDATE finance_commission_cycles SET service_fee_cents=?, launch_date=?, maturity_date=?, settle_month=?, status=?, updated_at=?, updated_by=? WHERE id=?')
              .run(feeCents, nextLaunchDate, mat1, sm1, st1, now, account.name, c1.id);
          } else if (!c1OldLocked) {
            sql.prepare('UPDATE finance_commission_cycles SET service_fee_cents=?, updated_at=?, updated_by=? WHERE id=?')
              .run(feeCents, now, account.name, c1.id);
          }
        }
      } else {
        sql.prepare(
          `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
           VALUES(?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)`
        ).run(
          randomUUID(), deal.client_id, deal.client_name, nextLaunchDate, mat1, sm1,
          deal.platform, deal.package_type, deal.is_rebate, deal.platform_rebate_rate, deal.pass_through_rate,
          deal.sales_id, deal.ops_id, feeCents, 0, st1, deal.linked_entry_id || '', '', now, account.name
        );
      }

      const clientPatch = {firstWonAt: nextDealDate, paymentDate: nextDealDate};
      if (input.launchDate !== undefined) clientPatch.start = nextLaunchDate;
      applyDealClientPatchAndCelebrate(DB, deal.client_id, nextDealMonth, deal.is_rebate ? 0 : feeCents, clientPatch);
      sql.exec('COMMIT');
      if (input.launchDate !== undefined) {
        const wsAfter = readWorkspaceSync(DB);
        if (wsAfter?.state) syncWorkspaceDeals(DB, wsAfter.state, {asOf: today});
      }
      if (nextDealMonth !== oldDealMonth) {
        reconcileClientRenewal(DB, clientIdForReconcile, oldDealMonth);
      }
      try {
        const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account);
        const recips = [deal.sales_id, deal.ops_id].filter(Boolean);
        emitNotifications(DB, recips.map(pid => ({
          recipientKey: 'person:' + pid,
          dedupeKey: `deal_verified:${id}:${pid}`,
          category: 'review',
          level: 'ok',
          actorId: actorPersonId,
          actorName,
          clientId: deal.client_id,
          clientName: deal.client_name,
          title: `✅ 新单已核实入账 · ${deal.client_name}`,
          body: `实收 ¥${(feeCents / 100).toLocaleString('zh-CN')}，已计入 ${nextDealMonth} 业绩`,
          targetType: 'my_perf',
          targetId: deal.client_id,
        })), {excludePersonId: actorPersonId, excludeUsername: actorUsername});
      } catch {}
      return {id, verifyStatus: '已核实', verifiedFeeCents: feeCents, dealDate: nextDealDate, dealMonth: nextDealMonth, launchDate: nextLaunchDate};
    }

    // reject
    const note = clean(input.note || '', 500) || '财务退单 / 未打款驳回';
    sql.prepare("UPDATE sales_deals SET verify_status='已驳回', verified_at=?, verified_by=?, note=?, updated_at=? WHERE id=?")
      .run(now, account.name, note, now, id);
    if (deal.linked_entry_id) {
      const entryRow = sql.prepare('SELECT payload FROM finance_entries WHERE id=?').get(deal.linked_entry_id);
      if (entryRow) {
        const ep = JSON.parse(entryRow.payload);
        ep.deletedAt = now;
        ep.deletedBy = `${account.name}（新单驳回）`;
        sql.prepare('UPDATE finance_entries SET payload=?, updated_at=?, updated_by=?, revision=revision+1 WHERE id=?')
          .run(JSON.stringify(ep), now, account.name, deal.linked_entry_id);
      }
    }
    clawbackLockedCycles(sql, deal.client_id, note, account);
    sql.prepare("UPDATE finance_commission_cycles SET status='已退单', updated_at=?, updated_by=? WHERE client_id=? AND status<>'已退单'")
      .run(now, account.name, deal.client_id);
    sql.exec('COMMIT');
    if (deal.sales_id) {
      try {
        const {actorPersonId, actorUsername, actorName} = resolveActorIdentity(DB, account);
        emitNotifications(DB, [{
          recipientKey: 'person:' + deal.sales_id,
          dedupeKey: `deal_rejected:${id}:${now.slice(0, 10)}`,
          category: 'review',
          level: 'urgent',
          actorId: actorPersonId,
          actorName,
          clientId: deal.client_id,
          clientName: deal.client_name,
          title: `⚠️ 新单退单 / 驳回 · ${deal.client_name}`,
          body: note,
          targetType: 'my_perf',
          targetId: deal.client_id,
        }], {excludePersonId: actorPersonId, excludeUsername: actorUsername});
      } catch {}
    }
    return {id, verifyStatus: '已驳回'};
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }
}

export function createManualDeal(DB, input, account) {
  const clientId = clean(String(input.clientId || ''), 120);
  const dealDate = clean(String(input.dealDate || ''), 10);
  const feeCents = Number.isSafeInteger(input.feeCents) && input.feeCents >= 0 ? input.feeCents : null;
  if (!clientId || !validDate(dealDate) || feeCents === null) {
    fail('请选择客户，填写有效的成单日期和大于等于 0 的金额');
  }
  const dealMonth = dealDate.slice(0, 7);
  const sql = DB.sql;
  const now = new Date().toISOString();
  const today = shanghaiToday();
  const verifyNow = input.verifyNow !== false;

  sql.exec('BEGIN IMMEDIATE');
  try {
    if (sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(dealMonth)) {
      fail(`${dealMonth} 已锁账，不可补录该月新单`, 409);
    }
    const st = readWorkspaceSync(DB)?.state ?? {clients: []};
    const client = (st.clients || []).find(x => x.id === clientId && !x.deletedAt);
    if (!client) fail('找不到对应的 CRM 客户', 404);

    const existing = sql.prepare('SELECT * FROM sales_deals WHERE client_id=?').get(clientId);
    if (existing && existing.verify_status !== '已驳回') {
      fail('该客户已有新单记录，请直接在列表点「重核 / 驳回」修改', 409);
    }

    const launchRaw = input.launchDate !== undefined ? clean(String(input.launchDate || ''), 10) : (client.start || '');
    if (launchRaw && !validDate(launchRaw)) fail('上线日期格式无效');
    const launchDate = launchRaw;

    const salesId = clean(String(input.salesId || client.firstWonBy || client.owner || ''), 80);
    const opsId = clean(String(input.opsId || client.opsOwner || ''), 80);
    const platform = VALID_PLATFORMS.includes(input.platform) ? input.platform : (VALID_PLATFORMS.includes(client.platform) ? client.platform : '本地推');
    const passThrough = input.passThroughRate !== undefined ? Math.max(0, Math.min(50, Number(input.passThroughRate) || 0)) : Number(client.rebateRate || 0);
    const platRebate = input.platformRebateRate !== undefined ? Math.max(0, Math.min(50, Number(input.platformRebateRate) || 0)) : Number(client.platformRebateRate ?? 12);
    const inferredRebate = inferCooperationMode({
      ...client,
      ...(input.packageType ? {packageType: input.packageType} : {}),
      ...(feeCents > 0 && !client.cooperationMode && input.packageType !== '纯返点投放' ? {price: feeCents / 100} : {}),
    }) === 'rebate';
    const isRebate = (input.isRebate !== undefined ? Boolean(input.isRebate) : inferredRebate) ? 1 : 0;
    const packageType = clean(String(input.packageType || client.packageType || (isRebate ? '纯返点投放' : '自定义')), 40) || '自定义';
    const finAccount = clean(String(input.financeAccount || ''), 100);
    const note = clean(String(input.note || ''), 500) || '财务中心补录新单';

    const dealId = existing?.id || randomUUID();
    const entryId = existing?.linked_entry_id || randomUUID();
    const entryPayload = {
      date: dealDate,
      customer: client.name,
      accountName: '',
      accountId: '',
      agency: '',
      account: finAccount,
      direction: '+',
      amountCents: feeCents,
      performanceCents: isRebate ? 0 : feeCents,
      rechargeCents: null,
      rebateRate: '',
      category: isRebate ? '返点客户首签' : '服务费',
      type: isRebate ? '返点客户首签' : '服务费',
      note: `财务补录新单（${platform} / ${isRebate ? '纯返点代投' : packageType}）`,
      customerRebate: passThrough ? `${passThrough}%` : '',
      settlementStatus: '',
      customerId: client.id,
      status: verifyNow ? '已确认' : '待复核',
      linkedType: 'sales_deal',
      linkedId: dealId,
    };

    const existingEntry = sql.prepare('SELECT id FROM finance_entries WHERE id=?').get(entryId);
    if (existingEntry) {
      sql.prepare('UPDATE finance_entries SET payload=?, updated_at=?, updated_by=?, revision=revision+1 WHERE id=?')
        .run(JSON.stringify(entryPayload), now, account.name, entryId);
    } else {
      sql.prepare('INSERT INTO finance_entries(id,payload,updated_at,updated_by) VALUES(?,?,?,?)')
        .run(entryId, JSON.stringify(entryPayload), now, account.name);
    }

    const vStatus = verifyNow ? '已核实' : '待财务核实';
    const vAt = verifyNow ? now : '';
    const vBy = verifyNow ? account.name : '';
    const vFee = verifyNow ? feeCents : 0;
    const contractCents = Math.max(feeCents, Math.round(Math.max(0, Number(client.price || 0)) * 100));

    if (existing) {
      sql.prepare(
        `UPDATE sales_deals
         SET client_name=?, sales_id=?, ops_id=?, platform=?, package_type=?, is_rebate=?, platform_rebate_rate=?, pass_through_rate=?,
             contract_fee_cents=?, first_payment_cents=?, deal_date=?, deal_month=?, launch_date=?, verify_status=?, verified_at=?,
             verified_by=?, verified_fee_cents=?, linked_entry_id=?, note=?, updated_at=?
         WHERE id=?`
      ).run(client.name, salesId, opsId, platform, packageType, isRebate, platRebate, passThrough, contractCents, feeCents, dealDate, dealMonth, launchDate, vStatus, vAt, vBy, vFee, entryId, note, now, dealId);
    } else {
      sql.prepare(
        `INSERT INTO sales_deals(id,client_id,client_name,sales_id,ops_id,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,contract_fee_cents,first_payment_cents,deal_date,deal_month,launch_date,verify_status,verified_at,verified_by,verified_fee_cents,linked_entry_id,note,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(dealId, client.id, client.name, salesId, opsId, platform, packageType, isRebate, platRebate, passThrough, contractCents, feeCents, dealDate, dealMonth, launchDate, vStatus, vAt, vBy, vFee, entryId, note, now, now);
    }

    const mat1 = launchDate ? addDays(launchDate, 30) : '';
    const sm1 = mat1 ? mat1.slice(0, 7) : '';
    const st1 = cycleStatusForDates(launchDate, mat1, today);
    const c1 = sql.prepare('SELECT * FROM finance_commission_cycles WHERE client_id=? AND cycle_index=1').get(client.id);
    if (c1) {
      const c1Locked = c1.settle_month && sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(c1.settle_month);
      if (!c1Locked && c1.status !== '已核算') {
        sql.prepare(
          'UPDATE finance_commission_cycles SET client_name=?, launch_date=?, maturity_date=?, settle_month=?, platform=?, package_type=?, is_rebate=?, platform_rebate_rate=?, pass_through_rate=?, sales_id=?, ops_id=?, service_fee_cents=?, status=?, linked_entry_id=?, updated_at=?, updated_by=? WHERE id=?'
        ).run(client.name, launchDate, mat1, sm1, platform, packageType, isRebate, platRebate, passThrough, salesId, opsId, feeCents, st1, entryId, now, account.name, c1.id);
      }
    } else {
      sql.prepare(
        `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
         VALUES(?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)`
      ).run(randomUUID(), client.id, client.name, launchDate, mat1, sm1, platform, packageType, isRebate, platRebate, passThrough, salesId, opsId, feeCents, client.actor === '需要' ? 1 : 0, st1, entryId, '', now, account.name);
    }

    const clientPatch = {stage: '已成交', firstWonAt: dealDate, paymentDate: dealDate};
    if (salesId) clientPatch.firstWonBy = salesId;
    if (input.launchDate !== undefined) clientPatch.start = launchDate;
    applyDealClientPatchAndCelebrate(
      DB,
      client.id,
      verifyNow && !isRebate ? dealMonth : '',
      verifyNow && !isRebate ? feeCents : 0,
      clientPatch
    );

    sql.exec('COMMIT');
    if (launchDate) {
      const wsAfter = readWorkspaceSync(DB);
      if (wsAfter?.state) syncWorkspaceDeals(DB, wsAfter.state, {asOf: today});
    }
    return {id: dealId, clientId: client.id, clientName: client.name, dealDate, dealMonth, verifyStatus: vStatus, feeCents};
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }
}

export async function serveSalesBoard(req, url, DB) {
  if (req.method !== 'GET') return json({error: '此操作不可用'}, 405);
  const {state} = snapshot(DB);
  const sql = DB.sql;
  const today = shanghaiToday();
  const requested = url.searchParams.get('month') || '';
  const month = validMonth(requested) ? requested : today.slice(0, 7);
  const projected = projectDealsAndCyclesReadOnly(DB, state, {asOf: today});

  const peopleMap = new Map((state.people || []).map(p => [p.id, p]));
  const isSalesMember = id => Boolean(id && String(peopleMap.get(id)?.role || '').includes('销售'));
  const deals = projected.deals
    .filter(d => d.deal_month === month && d.verify_status !== '已驳回' && isSalesMember(d.sales_id));

  const bySales = new Map();
  for (const p of state.people || []) {
    if (String(p.role || '').includes('销售')) {
      bySales.set(p.id, {
        salesId: p.id,
        salesName: p.name,
        dealCount: 0,
        otherDealCount: 0,
        verifiedCount: 0,
        pendingCount: 0,
        totalContractCents: 0,
        latestDealDate: '',
        deals: [],
      });
    }
  }

  const rules = getEffectiveRules(sql, month);
  const minDealFeeCents = Number(rules.salesMinDealFeeCents ?? DEFAULT_COMMISSION_RULES.salesMinDealFeeCents);
  for (const d of deals) {
    if (!bySales.has(d.sales_id)) {
      const m = peopleMap.get(d.sales_id);
      bySales.set(d.sales_id, {
        salesId: d.sales_id,
        salesName: m?.name || '未分配',
        dealCount: 0,
        otherDealCount: 0,
        verifiedCount: 0,
        pendingCount: 0,
        totalContractCents: 0,
        latestDealDate: '',
        deals: [],
      });
    }
    const row = bySales.get(d.sales_id);
    const feeCents = d.verify_status === '已核实' ? (d.verified_fee_cents || d.first_payment_cents) : d.contract_fee_cents;
    const countsAsValidDeal = !d.is_rebate && (feeCents || 0) >= minDealFeeCents;
    if (countsAsValidDeal) {
      row.dealCount += 1;
      if (d.verify_status === '已核实') row.verifiedCount += 1;
      else row.pendingCount += 1;
    } else {
      row.otherDealCount += 1;
    }
    row.totalContractCents += feeCents || 0;
    if (!row.latestDealDate || d.deal_date > row.latestDealDate) row.latestDealDate = d.deal_date;
    row.deals.push({
      id: d.id,
      clientId: d.client_id,
      clientName: d.client_name,
      platform: d.platform,
      packageType: d.package_type,
      isRebate: Boolean(d.is_rebate),
      countsAsValidDeal,
      contractFeeCents: feeCents || 0,
      dealDate: d.deal_date,
      launchDate: d.launch_date,
      verifyStatus: d.verify_status,
    });
  }

  const rankings = [...bySales.values()]
    .sort((a, b) => (b.dealCount - a.dealCount) || (b.totalContractCents - a.totalContractCents) || b.latestDealDate.localeCompare(a.latestDealDate));

  const availableMonths = [...new Set([
    today.slice(0, 7),
    ...projected.deals.map(d => d.deal_month).filter(Boolean),
  ])].sort((a, b) => b.localeCompare(a));

  const validDeals = deals.filter(d => {
    const fee = d.verify_status === '已核实' ? (d.verified_fee_cents || d.first_payment_cents) : d.contract_fee_cents;
    return !d.is_rebate && (fee || 0) >= minDealFeeCents;
  });

  return json({
    month,
    today,
    availableMonths,
    totalDeals: validDeals.length,
    otherDeals: deals.length - validDeals.length,
    verifiedDeals: validDeals.filter(d => d.verify_status === '已核实').length,
    pendingDeals: validDeals.filter(d => d.verify_status === '待财务核实').length,
    rankings,
  });
}

function normalizeSplits(list, peopleSet) {
  if (!Array.isArray(list) || !list.length) return [];
  let sum = 0;
  const out = [];
  for (const item of list) {
    const pid = clean(String(item?.personId || ''), 80);
    const ratio = Number(item?.ratio);
    if (!pid || !peopleSet.has(pid) || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
      fail('拆单人员或比例无效');
    }
    sum += ratio;
    out.push({personId: pid, ratio});
  }
  if (Math.abs(sum - 1) > 0.005) fail('拆单比例之和须等于 100%');
  return out;
}

function collectAvailableMonths(sql, month, payroll = null) {
  return [...new Set([
    shanghaiToday().slice(0, 7),
    month,
    ...sql.prepare("SELECT DISTINCT settle_month FROM finance_commission_cycles WHERE settle_month<>'' ORDER BY settle_month DESC").all().map(r => r.settle_month),
    ...sql.prepare('SELECT DISTINCT deal_month FROM sales_deals ORDER BY deal_month DESC').all().map(r => r.deal_month),
    ...(payroll?.cycles || []).map(c => c.settle_month),
    ...(payroll?.deals || []).map(d => d.deal_month),
    ...sql.prepare('SELECT DISTINCT month FROM workspace_production_logs ORDER BY month DESC').all().map(r => r.month),
    ...sql.prepare("SELECT DISTINCT month FROM workspace_attendance WHERE deleted_at='' ORDER BY month DESC").all().map(r => r.month),
  ])].filter(Boolean).sort((a, b) => b.localeCompare(a));
}

export async function serveCommissionAdmin(req, url, DB, account, {body, writeAudit, setFinanceAccount}) {
  const path = url.pathname;
  const sql = DB.sql;

  if (path === '/api/finance/commission' && req.method === 'GET') {
    const today = shanghaiToday();
    const currMonth = today.slice(0, 7);
    const month = url.searchParams.get('month') || currMonth;
    const payroll = computeMonthlyPayroll(DB, month);
    const {state} = snapshot(DB);
    const accounts = sql.prepare('SELECT username, name, role, person_id AS personId FROM finance_accounts ORDER BY username').all();
    const availableMonths = collectAvailableMonths(sql, month, payroll);
    const lockedMonths = sql.prepare('SELECT month FROM finance_commission_locks').all().map(r => r.month);
    const defaultPrev = shiftMonth(currMonth, -1);
    const recommendedMonth = lockedMonths.includes(defaultPrev) ? currMonth : defaultPrev;
    const confirmedRenewalSet = queryConfirmedRenewalSet(DB, state);
    const clients = (state.clients || [])
      .filter(c => c && !c.deletedAt)
      .map(c => ({
        id: c.id,
        name: c.name || '',
        stage: c.stage || '',
        cooperationMode: inferCooperationMode(c),
        price: Number(c.price || 0),
        start: c.start || '',
        firstWonAt: c.firstWonAt || '',
        owner: c.owner || '',
        opsOwner: c.opsOwner || '',
        platform: c.platform || '本地推',
        packageType: c.packageType || '自定义',
        rebateRate: Number(c.rebateRate || 0),
        platformRebateRate: Number(c.platformRebateRate ?? 12),
        actor: c.actor || '不需要',
        earliestRenewalMonth: earliestUnrenewedMonth(state, c, today, confirmedRenewalSet),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    return json({
      ...payroll,
      prevMonth: shiftMonth(month, -1),
      lockedMonths,
      recommendedMonth,
      availableMonths,
      people: state.people || [],
      clients,
      accounts,
    });
  }

  if (req.method !== 'POST') return json({error: '此操作不可用'}, 405);
  if (account.role !== 'editor') fail('此账号只有查看权限', 403);
  const input = await body(req, url);

  if (path === '/api/finance/deal/create') {
    const res = createManualDeal(DB, input, account);
    writeAudit(sql, account, {
      module: 'commission',
      action: 'create_deal',
      targetId: res.id,
      targetSummary: `补录新单 ${res.clientName} · ${res.dealDate} · ¥${((res.feeCents || 0) / 100).toFixed(2)}`,
      changes: [{field: 'deal_date', label: '成单日期', before: '', after: res.dealDate}],
    });
    return json(res, 201);
  }

  if (path === '/api/finance/deal/verify') {
    const res = verifyDeal(DB, input, account);
    writeAudit(sql, account, {
      module: 'commission',
      action: input.action === 'reject' ? 'reject_deal' : 'verify_deal',
      targetId: res.id,
      targetSummary: `${res.verifyStatus} · 核实金额 ¥${((res.verifiedFeeCents || 0) / 100).toFixed(2)}`,
      changes: [{field: 'verify_status', label: '核实状态', before: '待财务核实', after: res.verifyStatus}],
    });
    return json(res);
  }

  if (path === '/api/finance/commission/cycle/create') {
    const clientId = clean(String(input.clientId || ''), 120);
    const settleMonth = clean(String(input.settleMonth || ''), 7);
    if (!clientId || !validMonth(settleMonth)) fail('请选择客户和有效的归属结算月');
    const now = new Date().toISOString();
    const {state} = snapshot(DB);
    const client = (state.clients || []).find(c => c && !c.deletedAt && c.id === clientId);
    if (!client) fail('找不到对应的 CRM 客户', 404);

    sql.exec('BEGIN IMMEDIATE');
    try {
      if (sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(settleMonth)) {
        fail(`${settleMonth} 已锁账，不可补录周期`, 409);
      }
      const existingRows = sql.prepare('SELECT cycle_index FROM finance_commission_cycles WHERE client_id=?').all(clientId);
      const maxIdx = existingRows.reduce((mx, r) => Math.max(mx, Number(r.cycle_index || 0)), 0);
      const cycleIndex = input.cycleIndex !== undefined && input.cycleIndex !== ''
        ? Math.trunc(Number(input.cycleIndex))
        : Math.max(1, maxIdx + 1);
      if (!Number.isSafeInteger(cycleIndex) || cycleIndex < 1 || cycleIndex > 60) {
        fail('期数须为 1~60 的整数');
      }
      if (existingRows.some(r => Number(r.cycle_index) === cycleIndex)) {
        fail(`该客户第 ${cycleIndex} 月周期已存在，请直接点「核算消耗」修改`, 409);
      }

      const deal = sql.prepare('SELECT * FROM sales_deals WHERE client_id=?').get(clientId);
      const launchRaw = input.launchDate !== undefined ? clean(String(input.launchDate || ''), 10) : (client.start || '');
      if (launchRaw && !validDate(launchRaw)) fail('上线日期格式无效');
      const launchDate = launchRaw;

      let maturityDate = clean(String(input.maturityDate || ''), 10);
      if (maturityDate && !validDate(maturityDate)) fail('满月日期格式无效');
      if (!maturityDate) {
        const calcMat = launchDate ? addDays(launchDate, 30 * cycleIndex) : '';
        maturityDate = (calcMat && calcMat.slice(0, 7) === settleMonth) ? calcMat : monthEnd(settleMonth);
      }

      const platform = VALID_PLATFORMS.includes(input.platform) ? input.platform : (VALID_PLATFORMS.includes(client.platform) ? client.platform : (deal?.platform || '本地推'));
      const passThrough = input.passThroughRate !== undefined ? Math.max(0, Math.min(50, Number(input.passThroughRate) || 0)) : Number(client.rebateRate || 0);
      const platRebate = input.platformRebateRate !== undefined ? Math.max(0, Math.min(50, Number(input.platformRebateRate) || 0)) : Number(client.platformRebateRate ?? deal?.platform_rebate_rate ?? 12);
      const isRebate = (input.isRebate !== undefined ? Boolean(input.isRebate) : inferCooperationMode(client) === 'rebate') ? 1 : 0;
      const packageType = clean(String(input.packageType || client.packageType || deal?.package_type || (isRebate ? '纯返点投放' : '自定义')), 40) || '自定义';
      const serviceFeeCents = Number.isSafeInteger(input.serviceFeeCents) && input.serviceFeeCents >= 0
        ? input.serviceFeeCents
        : (isRebate ? 0 : Math.round(Math.max(0, Number(client.price || 0)) * 100));
      const adSpendCents = Number.isSafeInteger(input.adSpendCents) && input.adSpendCents >= 0 ? input.adSpendCents : 0;
      const costOverrideCents = input.costOverrideCents === null || input.costOverrideCents === undefined || input.costOverrideCents === ''
        ? null
        : (Number.isSafeInteger(input.costOverrideCents) && input.costOverrideCents >= 0 ? input.costOverrideCents : null);
      const status = clean(String(input.status || '待核算'), 20);
      if (!['待上线', '执行中', '待核算', '已核算', '已退单'].includes(status)) fail('周期状态无效');
      const hasActor = input.hasActor !== undefined ? (input.hasActor ? 1 : 0) : (client.actor === '需要' ? 1 : 0);
      const salesId = clean(String(input.salesId || deal?.sales_id || client.firstWonBy || client.owner || ''), 80);
      const opsId = clean(String(input.opsId || deal?.ops_id || client.opsOwner || ''), 80);
      const note = clean(String(input.note || ''), 500) || '财务中心补录周期';
      const id = randomUUID();

      sql.prepare(
        `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,cost_override_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'',?,?,?)`
      ).run(
        id, client.id, client.name, cycleIndex, launchDate, maturityDate, settleMonth,
        platform, packageType, isRebate, platRebate, passThrough, salesId, opsId,
        serviceFeeCents, costOverrideCents, hasActor, adSpendCents, status, note, now, account.name
      );

      writeAudit(sql, account, {
        module: 'commission',
        action: 'create_cycle',
        targetId: id,
        targetSummary: `补录周期 ${client.name} 第${cycleIndex}月 · 归属 ${settleMonth} · 消耗 ¥${(adSpendCents / 100).toFixed(2)}`,
        changes: [{field: 'settle_month', label: '归属结算月', before: '', after: settleMonth}],
      });
      sql.exec('COMMIT');
      return json({id, clientId: client.id, cycleIndex, settleMonth, status}, 201);
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
  }

  if (path === '/api/finance/commission/cycle') {
    const id = clean(String(input.id || ''), 120);
    if (!id) fail('缺少周期标识');
    const now = new Date().toISOString();
    const today = shanghaiToday();
    const {state} = snapshot(DB);
    const peopleSet = new Set((state.people || []).map(p => p.id));
    const clientsById = new Map((state.clients || []).filter(c => c && !c.deletedAt).map(c => [c.id, c]));

    if (!sql.prepare('SELECT id FROM finance_commission_cycles WHERE id=?').get(id)) {
      syncWorkspaceDeals(DB, state, {asOf: today});
    }

    sql.exec('BEGIN IMMEDIATE');
    try {
      const cy = sql.prepare('SELECT * FROM finance_commission_cycles WHERE id=?').get(id);
      if (!cy) fail('找不到该结算周期', 404);
      const lockedMonths = new Set(sql.prepare('SELECT month FROM finance_commission_locks').all().map(r => r.month));
      const isLocked = Boolean(cy.settle_month && lockedMonths.has(cy.settle_month));
      const nextStatus = clean(input.status || cy.status, 20);
      if (!['待上线', '执行中', '待核算', '已核算', '已退单'].includes(nextStatus)) fail('周期状态无效');
      if (isLocked && nextStatus !== '已退单') fail(`${cy.settle_month} 已锁账，不可修改周期数据（退单请标「已退单」自动产生冲销）`, 409);

      if (isLocked && nextStatus === '已退单') {
        clawbackLockedCycles(sql, cy.client_id, clean(input.note || '锁账后退单', 300), account);
        sql.prepare("UPDATE finance_commission_cycles SET status='已退单', note=?, updated_at=?, updated_by=? WHERE id=?")
          .run(clean(input.note || cy.note, 500), now, account.name, id);
        sql.exec('COMMIT');
        return json({id, status: '已退单', clawback: true});
      }

      const deal = sql.prepare('SELECT * FROM sales_deals WHERE client_id=?').get(cy.client_id) || null;
      const confirmedRenewalMap = queryConfirmedRenewalCentsMap(sql, clientsById);
      const c1 = sql.prepare('SELECT * FROM finance_commission_cycles WHERE client_id=? AND cycle_index=1 LIMIT 1').get(cy.client_id) || null;
      const firstMap = c1 ? new Map([[cy.client_id, c1]]) : new Map();
      const {windowFromDate, windowToDate} = computeEffectiveCycleWindow(cy, firstMap);
      const autoSpendCents = (windowFromDate && windowToDate)
        ? queryClientWindowSpend(DB, {clientId: cy.client_id, fromDate: windowFromDate, toDate: windowToDate}).windowSpendCents
        : 0;
      const liveCy = resolveLiveCycleState(cy, {
        client: clientsById.get(cy.client_id) || null,
        deal,
        confirmedRenewalMap,
        lockedMonths,
        asOf: today,
        autoSpendCents,
      });

      const clientName = liveCy.client_name;
      const salesId = input.salesId !== undefined ? clean(String(input.salesId || ''), 80) : liveCy.sales_id;
      const opsId = input.opsId !== undefined ? clean(String(input.opsId || ''), 80) : liveCy.ops_id;
      const isRebate = input.isRebate !== undefined ? (input.isRebate ? 1 : 0) : liveCy.is_rebate;
      const adSpendCents = Number.isSafeInteger(input.adSpendCents) && input.adSpendCents >= 0 ? input.adSpendCents : liveCy.ad_spend_cents;
      const serviceFeeCents = Number.isSafeInteger(input.serviceFeeCents) && input.serviceFeeCents >= 0 ? input.serviceFeeCents : liveCy.service_fee_cents;
      const costOverrideCents = input.costOverrideCents === null ? null : (Number.isSafeInteger(input.costOverrideCents) && input.costOverrideCents >= 0 ? input.costOverrideCents : cy.cost_override_cents);
      const hasActor = input.hasActor === undefined ? liveCy.has_actor : (input.hasActor ? 1 : 0);
      const platform = VALID_PLATFORMS.includes(input.platform) ? input.platform : liveCy.platform;
      const packageType = (input.packageType !== undefined && clean(input.packageType, 40)) ? clean(input.packageType, 40) : liveCy.package_type;
      const platformRebateRate = (input.platformRebateRate === undefined || input.platformRebateRate === '' || input.platformRebateRate === null)
        ? liveCy.platform_rebate_rate
        : Math.max(0, Math.min(50, Number(input.platformRebateRate) || 0));
      const passThroughRate = input.passThroughRate === undefined
        ? liveCy.pass_through_rate
        : Math.max(0, Math.min(50, Number(input.passThroughRate) || 0));
      const salesSplits = input.salesSplits !== undefined ? normalizeSplits(input.salesSplits, peopleSet) : JSON.parse(cy.sales_splits_json || '[]');
      const opsSplits = input.opsSplits !== undefined ? normalizeSplits(input.opsSplits, peopleSet) : JSON.parse(cy.ops_splits_json || '[]');
      const note = input.note === undefined ? cy.note : clean(String(input.note), 500);

      sql.prepare(
        `UPDATE finance_commission_cycles
         SET client_name=?, sales_id=?, ops_id=?, launch_date=?, maturity_date=?, settle_month=?,
             is_rebate=?, ad_spend_cents=?, service_fee_cents=?, cost_override_cents=?, has_actor=?,
             platform=?, package_type=?, platform_rebate_rate=?, pass_through_rate=?,
             sales_splits_json=?, ops_splits_json=?, status=?, note=?, updated_at=?, updated_by=?
         WHERE id=?`
      ).run(
        clientName, salesId, opsId, liveCy.launch_date, liveCy.maturity_date, liveCy.settle_month,
        isRebate, adSpendCents, serviceFeeCents, costOverrideCents, hasActor,
        platform, packageType, platformRebateRate, passThroughRate,
        JSON.stringify(salesSplits), JSON.stringify(opsSplits), nextStatus, note, now, account.name, id
      );
      writeAudit(sql, account, {
        module: 'commission',
        action: 'update_cycle',
        targetId: id,
        targetSummary: `${clientName} 第${cy.cycle_index}月 · ${nextStatus} · 消耗 ¥${(adSpendCents / 100).toFixed(2)}`,
        changes: [{field: 'status', label: '核算状态', before: cy.status, after: nextStatus}],
      });
      sql.exec('COMMIT');
      return json({id, status: nextStatus, adSpendCents, serviceFeeCents});
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
  }

  if (path === '/api/finance/commission/adjustment') {
    const now = new Date().toISOString();
    if (input.action === 'delete') {
      const id = clean(String(input.id || ''), 120);
      const row = sql.prepare('SELECT month, title FROM finance_commission_adjustments WHERE id=?').get(id);
      if (!row) fail('找不到该调整项', 404);
      if (sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(row.month)) {
        fail(`${row.month} 已锁账，不可删除`, 409);
      }
      sql.prepare('DELETE FROM finance_commission_adjustments WHERE id=?').run(id);
      return json({id, deleted: true});
    }
    const month = clean(String(input.month || ''), 7);
    const personId = clean(String(input.personId || ''), 80);
    const roleType = ['sales', 'ops', 'editor', 'shoot', 'other'].includes(input.roleType) ? input.roleType : 'other';
    const kind = ['allowance', 'bonus', 'deduction', 'clawback'].includes(input.kind) ? input.kind : 'allowance';
    const amountCents = Number.isSafeInteger(input.amountCents) && input.amountCents > 0 ? input.amountCents : null;
    const title = clean(String(input.title || ''), 120);
    const note = clean(String(input.note || ''), 500);
    if (!validMonth(month) || !personId || !amountCents || !title) fail('请填写有效的月份、成员、标题及大于 0 的金额');
    if (sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(month)) fail(`${month} 已锁账，不可新增`, 409);
    const id = randomUUID();
    sql.prepare(
      `INSERT INTO finance_commission_adjustments(id,month,person_id,role_type,kind,amount_cents,title,note,linked_cycle_id,created_at,created_by)
       VALUES(?,?,?,?,?,?,?,?,'',?,?)`
    ).run(id, month, personId, roleType, kind, amountCents, title, note, now, account.name);
    return json({id}, 201);
  }

  if (path === '/api/finance/commission/rules') {
    const effectiveMonth = clean(String(input.effectiveMonth || ''), 7);
    if (!validMonth(effectiveMonth) || !input.rules || typeof input.rules !== 'object') fail('请填写有效的生效月份和规则配置');
    const merged = {...structuredClone(DEFAULT_COMMISSION_RULES), ...input.rules};
    const now = new Date().toISOString();
    sql.prepare(
      `INSERT INTO finance_commission_rules(effective_month,payload,updated_at,updated_by) VALUES(?,?,?,?)
       ON CONFLICT(effective_month) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at,updated_by=excluded.updated_by`
    ).run(effectiveMonth, JSON.stringify(merged), now, account.name);
    return json({effectiveMonth, saved: true});
  }

  if (path === '/api/finance/commission/lock') {
    const month = clean(String(input.month || ''), 7);
    if (!validMonth(month)) fail('请选择有效月份');
    if (input.unlock) {
      sql.prepare('DELETE FROM finance_commission_locks WHERE month=?').run(month);
      return json({month, locked: false});
    }
    const existing = sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(month);
    if (existing) fail(`${month} 已经锁账`, 409);
    const today = shanghaiToday();
    const {state} = snapshot(DB);
    syncWorkspaceDeals(DB, state, {asOf: today});
    const snap = computeMonthlyPayroll(DB, month);
    const now = new Date().toISOString();
    sql.exec('BEGIN IMMEDIATE');
    try {
      if (sql.prepare('SELECT month FROM finance_commission_locks WHERE month=?').get(month)) {
        fail(`${month} 已经锁账`, 409);
      }
      const lockedMonths = new Set(sql.prepare('SELECT month FROM finance_commission_locks').all().map(r => r.month));
      const clientsById = new Map((state.clients || []).filter(c => c && !c.deletedAt).map(c => [c.id, c]));
      const dealsByClient = new Map(sql.prepare('SELECT * FROM sales_deals').all().map(d => [d.client_id, d]));
      const confirmedRenewalMap = queryConfirmedRenewalCentsMap(sql, clientsById);
      const monthCycles = sql.prepare('SELECT * FROM finance_commission_cycles WHERE settle_month=?').all(month);
      for (const cy of monthCycles) {
        if (cy.status === '已核算' || cy.status === '已退单') continue;
        const live = resolveLiveCycleState(cy, {
          client: clientsById.get(cy.client_id) || null,
          deal: dealsByClient.get(cy.client_id) || null,
          confirmedRenewalMap,
          lockedMonths,
          asOf: today,
        });
        sql.prepare(
          `UPDATE finance_commission_cycles
           SET client_name=?, sales_id=?, ops_id=?, launch_date=?, maturity_date=?, settle_month=?,
               platform=?, package_type=?, is_rebate=?, platform_rebate_rate=?, pass_through_rate=?,
               service_fee_cents=?, has_actor=?, status=?, updated_at=?
           WHERE id=?`
        ).run(
          live.client_name, live.sales_id, live.ops_id, live.launch_date, live.maturity_date, live.settle_month,
          live.platform, live.package_type, live.is_rebate, live.platform_rebate_rate, live.pass_through_rate,
          live.service_fee_cents, live.has_actor, live.status, now, cy.id
        );
      }
      sql.prepare('INSERT INTO finance_commission_locks(month,locked_at,locked_by,snapshot_json) VALUES(?,?,?,?)')
        .run(month, now, account.name, JSON.stringify(snap));
      sql.exec('COMMIT');
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
    return json({month, locked: true, lockedAt: now});
  }

  if (path === '/api/finance/accounts') {
    const username = clean(String(input.username || ''), 33).toLowerCase();
    const name = clean(String(input.name || ''), 20);
    const role = ['viewer', 'editor', 'staff'].includes(input.role) ? input.role : '';
    const personId = clean(String(input.personId || ''), 80);
    const password = String(input.password || '');
    if (!username || !name || !role) fail('请填写有效的账号、姓名和角色');
    if (role === 'staff' && !personId) fail('员工业绩账号必须绑定对应团队成员');
    setFinanceAccount(DB, username, name, role, password, {personId, minPasswordLength: 8, allowEmptyPasswordOnUpdate: true});
    writeAudit(sql, account, {
      module: 'account',
      action: 'upsert_account',
      targetId: username,
      targetSummary: `设置账号 ${username}（${name} / ${role}）`,
      changes: [{field: 'role', label: '权限角色', before: '', after: `${role}${personId ? ' · ' + personId : ''}`}],
    });
    return json({username, name, role, personId});
  }

  return json({error: '此操作不可用'}, 404);
}

export async function serveMyPerformance(req, url, DB, account, {body, verifyPassword, updateAccountPassword}) {
  const path = url.pathname;
  if (path === '/api/my/performance' && req.method === 'GET') {
    const requestedMonth = url.searchParams.get('month') || shanghaiToday().slice(0, 7);
    const month = validMonth(requestedMonth) ? requestedMonth : shanghaiToday().slice(0, 7);
    const {state} = snapshot(DB);

    const targetPersonId = account.role === 'staff'
      ? account.personId
      : (clean(url.searchParams.get('personId') || '', 80) || account.personId || (state.people || []).find(p => p.name === account.name)?.id || state.people?.[0]?.id || '');

    const payroll = computeMonthlyPayroll(DB, month);
    const member = payroll.members.find(m => m.personId === targetPersonId) || null;
    const myDeals = (payroll.deals || []).filter(d => d.salesId === targetPersonId || d.sales_id === targetPersonId);
    const myUnlaunched = (payroll.unlaunchedCycles || []).filter(c => c.sales_id === targetPersonId || c.ops_id === targetPersonId);
    const myUpcoming = (payroll.cycles || []).filter(c =>
      c.status === '执行中' && (c.sales_id === targetPersonId || c.ops_id === targetPersonId)
    );
    const myProductionLogs = (payroll.productionLogs || []).filter(l => l.editor_id === targetPersonId);
    const myShootBatches = (payroll.shootBatches || []).filter(b => b.shootOwner === targetPersonId);

    const availableMonths = collectAvailableMonths(DB.sql, month);

    return json({
      account: {username: account.username, name: account.name, role: account.role, personId: account.personId || ''},
      viewingPersonId: targetPersonId,
      people: account.role === 'staff' ? (state.people || []).filter(p => p.id === account.personId) : (state.people || []),
      month,
      availableMonths,
      locked: Boolean(payroll.locked),
      lockedAt: payroll.lockedAt || '',
      rules: {
        editorPointsTarget: payroll.rules?.editorPointsTarget ?? DEFAULT_COMMISSION_RULES.editorPointsTarget,
        editorTargetBonusCents: payroll.rules?.editorTargetBonusCents ?? DEFAULT_COMMISSION_RULES.editorTargetBonusCents,
        shootClientTiers: payroll.rules?.shootClientTiers ?? DEFAULT_COMMISSION_RULES.shootClientTiers,
        attendanceWorkDays: payroll.rules?.attendanceWorkDays ?? DEFAULT_ATTENDANCE_WORK_DAYS,
      },
      member,
      productionLogs: myProductionLogs.map(l => ({
        id: l.id,
        workDate: l.work_date,
        month: l.month,
        clientId: l.client_id,
        projectName: l.project_name,
        taskType: l.task_type,
        quantity: l.quantity,
        weight: l.weight,
        points: l.points,
        countsDelivery: Boolean(l.counts_delivery),
        status: l.status,
        note: l.note,
        reviewNote: l.review_note,
        reviewedBy: l.reviewed_by,
      })),
      shootBatches: myShootBatches,
      deals: myDeals.map(d => ({
        id: d.id,
        clientId: d.client_id,
        clientName: d.client_name,
        platform: d.platform,
        packageType: d.package_type,
        isRebate: Boolean(d.is_rebate),
        contractFeeCents: d.contract_fee_cents,
        verifiedFeeCents: d.verified_fee_cents,
        dealDate: d.deal_date,
        dealMonth: d.deal_month,
        launchDate: d.launch_date,
        verifyStatus: d.verify_status,
      })),
      unlaunched: myUnlaunched.map(c => ({
        id: c.id,
        clientId: c.client_id,
        clientName: c.client_name,
        platform: c.platform,
        serviceFeeCents: c.service_fee_cents,
        status: c.status,
      })),
      upcoming: myUpcoming.map(c => ({
        id: c.id,
        clientId: c.client_id,
        clientName: c.client_name,
        cycleIndex: c.cycle_index,
        launchDate: c.launch_date,
        maturityDate: c.maturity_date,
        settleMonth: c.settle_month,
        platform: c.platform,
        serviceFeeCents: c.service_fee_cents,
      })),
    });
  }

  if (path === '/api/my/password' && req.method === 'POST') {
    const input = await body(req, url);
    const oldPwd = String(input.currentPassword || '');
    const newPwd = String(input.newPassword || '');
    if (!oldPwd || newPwd.length < 8 || newPwd.length > 128) fail('新密码须为 8 至 128 个字符');
    const ok = await verifyPassword(account.username, oldPwd);
    if (!ok) fail('当前密码不正确', 401);
    updateAccountPassword(account.username, newPwd);
    return json({updated: true});
  }

  return json({error: '此操作不可用'}, 404);
}
