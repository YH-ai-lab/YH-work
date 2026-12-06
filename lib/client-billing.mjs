import {snapshot} from '../database.mjs';
import {
  clientPriceKnown,
  clientStandardPriceCents,
  currentBillingStart,
  inferCooperationMode,
  monthlyChargeDates,
  shanghaiToday,
  standardMonthlyFeeCents,
  validDay,
  validMonth,
} from './client-lifecycle.mjs';

export {clientStandardPriceCents, shanghaiToday};

const RENEWAL_CATEGORIES = new Set(['续费服务费', '服务费续费', '续费']);

function monthsBetween(ymStart, ymEnd) {
  if (!validMonth(ymStart) || !validMonth(ymEnd)) return 0;
  const [y1, m1] = ymStart.split('-').map(Number);
  const [y2, m2] = ymEnd.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

export function effectiveDealBillingMonth(client, deal) {
  const launch = client?.start || deal?.launch_date || '';
  if (validDay(launch)) return launch.slice(0, 7);
  return validMonth(deal?.deal_month) ? deal.deal_month : '';
}

function computeClientMonthProjection(client, month, {
  storedPeriod = null,
  serviceBucket = null,
  verifiedDealCents = null,
  rechargeBucket = null,
} = {}) {
  const mode = inferCooperationMode(client);
  const dueDates = monthlyChargeDates(client, month);
  const isSubsequentMonth = Boolean(
    client?.start &&
    validDay(client.start) &&
    monthsBetween(client.start.slice(0, 7), month) >= 1,
  );

  const explicitRenewalCents = serviceBucket?.explicitRenewalCents || 0;
  const plainServiceCents = serviceBucket?.plainServiceCents || 0;
  const serviceEntryCount = serviceBucket?.entryCount || 0;
  const hasVerifiedDeal = verifiedDealCents !== null && verifiedDealCents !== undefined;
  const dealCents = hasVerifiedDeal ? Number(verifiedDealCents || 0) : 0;

  const confirmedRenewalCents = explicitRenewalCents + (isSubsequentMonth ? plainServiceCents : 0);
  const hasLedgerServiceOrDeal = serviceEntryCount > 0 || hasVerifiedDeal;

  let receivedCents = 0;
  if (hasLedgerServiceOrDeal) {
    receivedCents = isSubsequentMonth
      ? (dealCents + confirmedRenewalCents)
      : (dealCents > 0 ? (dealCents + explicitRenewalCents) : (explicitRenewalCents + plainServiceCents));
  } else if (storedPeriod && Number(storedPeriod.received || 0) > 0) {
    receivedCents = Math.round(Number(storedPeriod.received) * 100);
  }

  let rechargeCents = 0;
  let rechargeRecorded = false;
  if (rechargeBucket && rechargeBucket.entryCount > 0) {
    rechargeCents = Math.max(0, rechargeBucket.totalCents);
    rechargeRecorded = true;
  } else if (storedPeriod) {
    const legacyRechargeCents = Math.round(Math.max(0, Number(storedPeriod.recharge || 0)) * 100);
    rechargeCents = legacyRechargeCents;
    rechargeRecorded = Boolean(storedPeriod.rechargeRecorded) || legacyRechargeCents > 0;
  }

  let expectedCents = 0;
  let feePendingLaunch = false;

  if (mode === 'service') {
    const beforeLaunch = !client.start || !validDay(client.start) || month < client.start.slice(0, 7);
    if (beforeLaunch) {
      if (!hasLedgerServiceOrDeal && storedPeriod?.feeRecorded && Number.isFinite(Number(storedPeriod.fee))) {
        expectedCents = Math.round(Math.max(0, Number(storedPeriod.fee)) * 100);
      } else if (client.stage === '已成交' && (client.serviceStartedOn || client.paymentDate || receivedCents > 0 || !client.start)) {
        expectedCents = 0;
        feePendingLaunch = true;
      }
    } else if (!hasLedgerServiceOrDeal && storedPeriod?.feeRecorded && Number.isFinite(Number(storedPeriod.fee))) {
      expectedCents = Math.round(Math.max(0, Number(storedPeriod.fee)) * 100);
    } else {
      expectedCents = standardMonthlyFeeCents(client, month);
    }
  }

  const feeUnrecorded = mode === 'service' && !feePendingLaunch && dueDates.length === 0 && client.stage !== '已成交' && expectedCents === 0 && receivedCents === 0;
  const known = mode === 'rebate' || (!feePendingLaunch && !feeUnrecorded && (clientPriceKnown(client) || hasLedgerServiceOrDeal || Boolean(storedPeriod?.feeRecorded) || expectedCents > 0));
  const balanceCents = known ? Math.max(0, expectedCents - receivedCents) : 0;

  const billingStart = currentBillingStart(client) || client.start || '';
  const storedRenewal = (!billingStart || billingStart === client.start)
    ? (storedPeriod?.renewal || '')
    : (storedPeriod?.serviceRenewals?.[billingStart]?.renewal || '');

  let renewalStatus = '待续费';
  if (mode === 'rebate') {
    renewalStatus = '纯返点代投';
  } else if (confirmedRenewalCents > 0) {
    renewalStatus = '已续费';
  } else if (storedRenewal === '不续费') {
    renewalStatus = '不续费';
  } else if (!hasLedgerServiceOrDeal && storedRenewal === '已续费') {
    renewalStatus = '已续费';
  }

  return {
    clientId: client.id,
    expectedCents,
    expectedFeeCents: expectedCents,
    receivedCents,
    receivedFeeCents: receivedCents,
    balanceCents,
    feePendingLaunch,
    rechargeCents,
    rechargeRecorded,
    renewalStatus,
    dueDates,
  };
}

function loadConfirmedRenewedMonthsMap(sql, clientsById) {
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
    if (!validMonth(r.rm)) continue;
    const c = clientsById.get(r.customer_id);
    if (!c) continue;
    const isRenCat = RENEWAL_CATEGORIES.has(r.category);
    const isSubseqPlain = r.category === '服务费' && c.start && validDay(c.start) && monthsBetween(c.start.slice(0, 7), r.rm) >= 1;
    if (!isRenCat && !isSubseqPlain) continue;
    if (!(Number(r.total_cents) > 0)) continue;
    if (!map.has(r.customer_id)) map.set(r.customer_id, new Set());
    map.get(r.customer_id).add(r.rm);
  }

  const out = {};
  for (const [cid, set] of map.entries()) {
    out[cid] = [...set].sort();
  }
  return out;
}

export function queryConfirmedRenewalSet(DB, state = null) {
  const st = state || snapshot(DB).state;
  const clientsById = new Map((st.clients || []).filter(c => c && !c.deletedAt).map(c => [c.id, c]));
  const renewedByClient = loadConfirmedRenewedMonthsMap(DB.sql, clientsById);
  const set = new Set();
  for (const [cid, months] of Object.entries(renewedByClient)) {
    for (const m of months) set.add(`${cid}:${m}`);
  }
  return set;
}

export function queryClientBillingMonth(DB, {month, asOf, state} = {}) {
  const effectiveAsOf = validDay(asOf) ? asOf : shanghaiToday();
  const targetMonth = validMonth(month) ? month : effectiveAsOf.slice(0, 7);
  const st = state || snapshot(DB).state;
  const sql = DB.sql;

  const activeClients = (st.clients || []).filter(c => c && !c.deletedAt);
  const clientsById = new Map(activeClients.map(c => [c.id, c]));

  const serviceRows = sql.prepare(`
    SELECT customer_id,
           category,
           COUNT(*) AS cnt,
           SUM(amount_cents) AS total_cents
    FROM finance_entries
    WHERE deleted_at = ''
      AND status = '已确认'
      AND customer_id <> ''
      AND linked_type <> 'sales_deal'
      AND (direction = '+' OR (direction = '' AND amount_cents > 0))
      AND amount_cents > 0
      AND category IN ('续费服务费', '服务费续费', '续费', '服务费')
      AND (CASE WHEN renewal_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' THEN renewal_month ELSE entry_month END) = ?
    GROUP BY customer_id, category
  `).all(targetMonth);

  const serviceByClient = new Map();
  for (const r of serviceRows) {
    const bucket = serviceByClient.get(r.customer_id) || {explicitRenewalCents: 0, plainServiceCents: 0, entryCount: 0};
    bucket.entryCount += Number(r.cnt || 0);
    if (RENEWAL_CATEGORIES.has(r.category)) {
      bucket.explicitRenewalCents += Number(r.total_cents || 0);
    } else if (r.category === '服务费') {
      bucket.plainServiceCents += Number(r.total_cents || 0);
    }
    serviceByClient.set(r.customer_id, bucket);
  }

  const dealRows = sql.prepare(`
    SELECT client_id, deal_month, launch_date, verified_fee_cents
    FROM sales_deals
    WHERE verify_status = '已核实' AND is_rebate = 0
  `).all();
  const dealByClient = new Map();
  for (const d of dealRows) {
    const c = clientsById.get(d.client_id) || null;
    if (effectiveDealBillingMonth(c, d) === targetMonth) {
      dealByClient.set(d.client_id, (dealByClient.get(d.client_id) || 0) + Number(d.verified_fee_cents || 0));
    }
  }

  const rechargeRows = sql.prepare(`
    SELECT customer_id, recharge_cents, category, amount_cents
    FROM finance_entries
    WHERE entry_month = ?
      AND status = '已确认'
      AND deleted_at = ''
      AND customer_id <> ''
      AND settlement_status <> '未充值'
      AND ((recharge_cents IS NOT NULL AND recharge_cents <> 0) OR category = '广告充值')
  `).all(targetMonth);

  const rechargeByClient = new Map();
  for (const r of rechargeRows) {
    const cents = (r.recharge_cents !== null && r.recharge_cents !== undefined && Number(r.recharge_cents) !== 0)
      ? Number(r.recharge_cents)
      : (r.category === '广告充值' ? Math.abs(Number(r.amount_cents || 0)) : 0);
    const bucket = rechargeByClient.get(r.customer_id) || {totalCents: 0, entryCount: 0};
    bucket.totalCents += cents;
    bucket.entryCount += 1;
    rechargeByClient.set(r.customer_id, bucket);
  }

  const items = activeClients.map(c => computeClientMonthProjection(c, targetMonth, {
    storedPeriod: st.periods?.[`${c.id}:${targetMonth}`] || null,
    serviceBucket: serviceByClient.get(c.id) || null,
    verifiedDealCents: dealByClient.has(c.id) ? dealByClient.get(c.id) : null,
    rechargeBucket: rechargeByClient.get(c.id) || null,
  }));

  const renewedMonthsByClient = loadConfirmedRenewedMonthsMap(sql, clientsById);

  return {
    month: targetMonth,
    asOf: effectiveAsOf,
    items,
    renewedMonthsByClient,
  };
}

export function queryClientBillingHistory(DB, {clientId, state} = {}) {
  if (!clientId || typeof clientId !== 'string') return [];
  const st = state || snapshot(DB).state;
  const client = (st.clients || []).find(c => c && !c.deletedAt && c.id === clientId);
  if (!client) return [];

  const sql = DB.sql;
  const months = new Set();

  const serviceByMonth = new Map();
  const serviceRows = sql.prepare(`
    SELECT CASE WHEN renewal_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' THEN renewal_month ELSE entry_month END AS rm,
           category,
           COUNT(*) AS cnt,
           SUM(amount_cents) AS total_cents
    FROM finance_entries
    WHERE customer_id = ?
      AND deleted_at = ''
      AND status = '已确认'
      AND linked_type <> 'sales_deal'
      AND (direction = '+' OR (direction = '' AND amount_cents > 0))
      AND amount_cents > 0
      AND category IN ('续费服务费', '服务费续费', '续费', '服务费')
    GROUP BY rm, category
  `).all(clientId);
  for (const r of serviceRows) {
    if (!validMonth(r.rm)) continue;
    months.add(r.rm);
    const bucket = serviceByMonth.get(r.rm) || {explicitRenewalCents: 0, plainServiceCents: 0, entryCount: 0};
    bucket.entryCount += Number(r.cnt || 0);
    if (RENEWAL_CATEGORIES.has(r.category)) bucket.explicitRenewalCents += Number(r.total_cents || 0);
    else if (r.category === '服务费') bucket.plainServiceCents += Number(r.total_cents || 0);
    serviceByMonth.set(r.rm, bucket);
  }

  const dealByMonth = new Map();
  const dealRows = sql.prepare(`
    SELECT deal_month, launch_date, verified_fee_cents
    FROM sales_deals
    WHERE client_id = ? AND verify_status = '已核实' AND is_rebate = 0
  `).all(clientId);
  for (const d of dealRows) {
    const effMonth = effectiveDealBillingMonth(client, d);
    if (!validMonth(effMonth)) continue;
    months.add(effMonth);
    dealByMonth.set(effMonth, (dealByMonth.get(effMonth) || 0) + Number(d.verified_fee_cents || 0));
  }

  const rechargeByMonth = new Map();
  const rechargeRows = sql.prepare(`
    SELECT entry_month, recharge_cents, category, amount_cents
    FROM finance_entries
    WHERE customer_id = ?
      AND status = '已确认'
      AND deleted_at = ''
      AND settlement_status <> '未充值'
      AND ((recharge_cents IS NOT NULL AND recharge_cents <> 0) OR category = '广告充值')
  `).all(clientId);
  for (const r of rechargeRows) {
    if (!validMonth(r.entry_month)) continue;
    months.add(r.entry_month);
    const cents = (r.recharge_cents !== null && r.recharge_cents !== undefined && Number(r.recharge_cents) !== 0)
      ? Number(r.recharge_cents)
      : (r.category === '广告充值' ? Math.abs(Number(r.amount_cents || 0)) : 0);
    const bucket = rechargeByMonth.get(r.entry_month) || {totalCents: 0, entryCount: 0};
    bucket.totalCents += cents;
    bucket.entryCount += 1;
    rechargeByMonth.set(r.entry_month, bucket);
  }

  const prefix = clientId + ':';
  for (const [key, p] of Object.entries(st.periods || {})) {
    if (!key.startsWith(prefix)) continue;
    const m = key.slice(prefix.length);
    if (!validMonth(m)) continue;
    if (p && (p.received !== undefined || p.rechargeRecorded || Number(p.recharge || 0) > 0)) {
      months.add(m);
    }
  }

  return [...months]
    .sort((a, b) => b.localeCompare(a))
    .map(m => {
      const proj = computeClientMonthProjection(client, m, {
        storedPeriod: st.periods?.[`${clientId}:${m}`] || null,
        serviceBucket: serviceByMonth.get(m) || null,
        verifiedDealCents: dealByMonth.has(m) ? dealByMonth.get(m) : null,
        rechargeBucket: rechargeByMonth.get(m) || null,
      });
      return {
        month: m,
        expectedCents: proj.expectedCents,
        expectedFeeCents: proj.expectedFeeCents,
        receivedCents: proj.receivedCents,
        receivedFeeCents: proj.receivedFeeCents,
        balanceCents: proj.balanceCents,
        rechargeCents: proj.rechargeCents,
        rechargeRecorded: proj.rechargeRecorded,
        renewalStatus: proj.renewalStatus,
        dueDates: proj.dueDates,
      };
    });
}

function adSpendEntryDelta(row) {
  const cat = String(row.category || '').trim();
  const dir = String(row.direction || '').trim();
  const rawAmt = Number(row.amount_cents || 0);
  const rawRech = (row.recharge_cents !== null && row.recharge_cents !== undefined && Number(row.recharge_cents) !== 0)
    ? Math.abs(Number(row.recharge_cents))
    : Math.abs(rawAmt);
  if (!(rawRech > 0)) return 0;
  if (cat === '退款') return -rawRech;
  if (cat === '投放消耗') return rawRech;
  if (cat === '收款' || cat === '充值') {
    const isIncome = dir === '+' || (dir === '' && rawAmt > 0);
    return isIncome ? rawRech : 0;
  }
  return 0;
}

export function queryBoundAdSpendLedger(DB) {
  const rows = DB.sql.prepare(`
    SELECT customer_id, entry_date, entry_month, category, direction, amount_cents, recharge_cents
    FROM finance_entries
    WHERE customer_id <> ''
      AND deleted_at = ''
      AND status = '已确认'
      AND settlement_status <> '未充值'
      AND category IN ('收款', '充值', '投放消耗', '退款')
      AND entry_date <> ''
  `).all();
  const byClient = new Map();
  for (const r of rows) {
    const deltaCents = adSpendEntryDelta(r);
    if (deltaCents === 0) continue;
    const list = byClient.get(r.customer_id) || [];
    list.push({
      entryDate: r.entry_date,
      entryMonth: r.entry_month || r.entry_date.slice(0, 7),
      deltaCents,
    });
    byClient.set(r.customer_id, list);
  }
  return byClient;
}

export function queryClientWindowSpend(DB, {clientId, fromDate, toDate} = {}) {
  const cid = typeof clientId === 'string' ? clientId.trim() : '';
  const from = validDay(fromDate) ? fromDate : '';
  const to = validDay(toDate) ? toDate : '';
  if (!cid || !from || !to || from > to) {
    return {clientId: cid, fromDate: from, toDate: to, windowSpendCents: 0, grossCents: 0, refundCents: 0, entryCount: 0};
  }
  const rows = DB.sql.prepare(`
    SELECT category, direction, amount_cents, recharge_cents
    FROM finance_entries
    WHERE customer_id = ?
      AND deleted_at = ''
      AND status = '已确认'
      AND settlement_status <> '未充值'
      AND category IN ('收款', '充值', '投放消耗', '退款')
      AND entry_date >= ?
      AND entry_date <= ?
  `).all(cid, from, to);

  let grossCents = 0;
  let refundCents = 0;
  let entryCount = 0;
  for (const r of rows) {
    const delta = adSpendEntryDelta(r);
    if (delta > 0) {
      grossCents += delta;
      entryCount += 1;
    } else if (delta < 0) {
      refundCents += Math.abs(delta);
      entryCount += 1;
    }
  }

  return {
    clientId: cid,
    fromDate: from,
    toDate: to,
    windowSpendCents: Math.max(0, grossCents - refundCents),
    grossCents,
    refundCents,
    entryCount,
  };
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', ...headers},
});

export async function serveClientBilling(req, url, DB) {
  if (req.method !== 'GET') {
    return json({error: '此操作不可用'}, 405, {'Allow': 'GET'});
  }
  const rawMonth = (url.searchParams.get('month') || '').trim();
  if (rawMonth && !validMonth(rawMonth)) {
    return json({error: '请选择有效的月份（YYYY-MM）'}, 400);
  }
  const rawClientId = (url.searchParams.get('clientId') || '').trim().slice(0, 120);
  const asOf = shanghaiToday();
  const targetMonth = rawMonth || asOf.slice(0, 7);
  const state = snapshot(DB).state;

  const monthly = queryClientBillingMonth(DB, {month: targetMonth, asOf, state});
  if (rawClientId) {
    const item = monthly.items.find(i => i.clientId === rawClientId);
    if (!item) {
      return json({error: '找不到该客户'}, 404);
    }
    const history = queryClientBillingHistory(DB, {clientId: rawClientId, state});
    return json({
      month: monthly.month,
      asOf: monthly.asOf,
      client: item,
      items: [item],
      renewedMonthsByClient: {
        [rawClientId]: monthly.renewedMonthsByClient[rawClientId] || [],
      },
      history,
    });
  }

  return json(monthly);
}
