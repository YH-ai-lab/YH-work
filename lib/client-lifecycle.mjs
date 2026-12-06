export const COOPERATION_MODES = ['service', 'rebate'];

export const LEGACY_PLAN_FEES_YUAN = {
  '基础版': 2000,
  '标准版': 3800,
  '尊享版': 5800,
};

const VALID_DAY = /^\d{4}-\d{2}-\d{2}$/;
const VALID_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function validDay(value) {
  if (typeof value !== 'string' || !VALID_DAY.test(value)) return false;
  const dt = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === value;
}

export function validMonth(value) {
  return typeof value === 'string' && VALID_MONTH.test(value);
}

export function shanghaiToday(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function addDays(ymd, days) {
  if (!validDay(ymd)) return '';
  const dt = new Date(ymd + 'T00:00:00.000Z');
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function shiftMonth(ym, delta) {
  if (!validMonth(ym)) return '';
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

export function dueDateForMonth(anchorDate, month) {
  if (!validDay(anchorDate) || !validMonth(month) || month < anchorDate.slice(0, 7)) return null;
  const [y, mo] = month.split('-').map(Number);
  const maxDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const day = Math.min(Number(anchorDate.slice(8, 10)), maxDay);
  return `${month}-${String(day).padStart(2, '0')}`;
}

export function inferCooperationMode(client) {
  if (!client || typeof client !== 'object') return 'service';
  if (client.cooperationMode === 'service' || client.cooperationMode === 'rebate') {
    return client.cooperationMode;
  }
  if (client.packageType === '纯返点投放') {
    return 'rebate';
  }
  if (
    !client.plan &&
    client.price !== undefined &&
    client.price !== '' &&
    client.price !== null &&
    Number(client.price) === 0 &&
    (Number(client.rebateRate || 0) > 0 || client.stage === '已成交' || client.stage === '已停投')
  ) {
    return 'rebate';
  }
  if (Number(client.price || 0) > 0 || Boolean(client.plan)) {
    return 'service';
  }
  if (Number(client.rebateRate || 0) > 0) {
    return 'rebate';
  }
  return 'service';
}

export function cooperationModeLabel(modeOrClient) {
  const mode = typeof modeOrClient === 'string' ? modeOrClient : inferCooperationMode(modeOrClient);
  return mode === 'rebate' ? '纯返点代投' : '代运营服务';
}

export function isManagedServiceClient(client) {
  return Boolean(client && !client.deletedAt && client.stage === '已成交' && inferCooperationMode(client) === 'service');
}

export function isPureRebateClient(client) {
  return Boolean(client && !client.deletedAt && client.stage === '已成交' && inferCooperationMode(client) === 'rebate');
}

export function clientPriceKnown(client) {
  return Boolean(
    client &&
    (client.price !== undefined || Object.hasOwn(LEGACY_PLAN_FEES_YUAN, client.plan)),
  );
}

export function clientStandardPriceCents(client) {
  if (!client || inferCooperationMode(client) === 'rebate') return 0;
  const yuan = client.price !== undefined && client.price !== '' && client.price !== null
    ? Number(client.price)
    : (LEGACY_PLAN_FEES_YUAN[client.plan] || 0);
  if (!Number.isFinite(yuan) || yuan <= 0) return 0;
  return Math.round(yuan * 100);
}

export function serviceIntervals(client) {
  if (!client || client.deletedAt || inferCooperationMode(client) !== 'service') return [];
  const intervals = [];
  let start = client.serviceStartedOn || client.start || '';
  for (const gap of client.serviceBreaks ?? []) {
    if (start && gap?.pausedOn) intervals.push({start, end: gap.pausedOn});
    start = gap?.resumedOn || '';
  }
  if (start && isManagedServiceClient(client)) {
    intervals.push({start, end: ''});
  }
  return intervals;
}

export function currentServiceStart(client) {
  const run = serviceIntervals(client).at(-1);
  return run && !run.end ? run.start : '';
}

export function overlapsServiceMonth(client, month, asOf = '9999-12-31') {
  if (!validMonth(month)) return false;
  const begin = month + '-01';
  const end = shiftMonth(month, 1) + '-01';
  const cutoff = validDay(asOf) ? asOf : '9999-12-31';
  return serviceIntervals(client).some(
    run => run.start <= cutoff && run.start < end && (!run.end || (run.end > begin && run.end > run.start))
  );
}

export function cooperationIntervals(client) {
  if (!client || client.deletedAt) return [];
  const intervals = [];
  let start = client.serviceStartedOn || client.start || '';
  for (const gap of client.serviceBreaks ?? []) {
    if (start && gap?.pausedOn) intervals.push({start, end: gap.pausedOn});
    start = gap?.resumedOn || '';
  }
  if (start && client.stage === '已成交') {
    intervals.push({start, end: ''});
  }
  return intervals;
}

export function isPausedForMonth(client, month) {
  if (!client || client.deletedAt || !validMonth(month)) return true;
  const begin = month + '-01';
  const end = shiftMonth(month, 1) + '-01';
  const firstStart = client.serviceStartedOn || client.start || '';
  if (!firstStart || firstStart >= end) return true;
  return !cooperationIntervals(client).some(
    run => run.start < end && (!run.end || (run.end > begin && run.end > run.start))
  );
}

export function isPausedOnDate(client, ymd) {
  if (!client || client.deletedAt || !validDay(ymd)) return true;
  const firstStart = client.serviceStartedOn || client.start || '';
  if (!firstStart || ymd < firstStart) return true;
  return !cooperationIntervals(client).some(
    run => run.start <= ymd && (!run.end || ymd < run.end)
  );
}

export function billingIntervals(client) {
  if (!client?.start || !validDay(client.start) || inferCooperationMode(client) !== 'service') return [];
  return serviceIntervals(client)
    .filter(run => !run.end || run.end > client.start)
    .map(run => ({...run, start: run.start < client.start ? client.start : run.start}));
}

export function currentBillingStart(client) {
  const run = billingIntervals(client).at(-1);
  return run && !run.end ? run.start : '';
}

export function monthlyChargeDates(client, month) {
  if (!validMonth(month)) return [];
  return billingIntervals(client)
    .flatMap(run => {
      const due = dueDateForMonth(run.start, month);
      return due && (!run.end || due < run.end) ? [due] : [];
    })
    .sort();
}

export function standardMonthlyFeeCents(client, month) {
  if (!client || inferCooperationMode(client) !== 'service' || !validMonth(month)) return 0;
  if (!client.start || !validDay(client.start) || month < client.start.slice(0, 7)) return 0;
  return clientStandardPriceCents(client) * monthlyChargeDates(client, month).length;
}

export function firstRenewalMonth(client) {
  if (!isManagedServiceClient(client)) return '';
  const billingStart = currentBillingStart(client);
  if (!validDay(billingStart)) return '';
  return billingStart === client.start
    ? shiftMonth(billingStart.slice(0, 7), 1)
    : billingStart.slice(0, 7);
}

export function earliestUnrenewedMonth(state, client, refDate = '', confirmedRenewals = null) {
  const firstMonth = firstRenewalMonth(client);
  if (!firstMonth) return '';
  const start = currentBillingStart(client);
  const baseMonth = validDay(refDate)
    ? refDate.slice(0, 7)
    : (validMonth(refDate) ? refDate : shanghaiToday().slice(0, 7));
  const limitMonth = shiftMonth(baseMonth, 12);
  const isConfirmed = m => {
    if (!confirmedRenewals) return false;
    if (confirmedRenewals instanceof Set) return confirmedRenewals.has(`${client.id}:${m}`);
    if (Array.isArray(confirmedRenewals)) return confirmedRenewals.includes(m);
    if (typeof confirmedRenewals === 'object') return Boolean(confirmedRenewals[client.id]?.includes?.(m));
    return false;
  };
  for (let m = firstMonth, i = 0; m <= limitMonth && i < 120; m = shiftMonth(m, 1), i++) {
    if (monthlyChargeDates(client, m).length === 0) continue;
    if (isConfirmed(m)) continue;
    const p = state?.periods?.[`${client.id}:${m}`];
    const ren = start !== client.start ? p?.serviceRenewals?.[start]?.renewal : p?.renewal;
    if (!['已续费', '不续费'].includes(ren)) return m;
  }
  return shiftMonth(baseMonth, 1);
}

export function collectClientRenewalDueMonths(client, {asOf = '', leadDays = 5, candidateMonths = null} = {}) {
  const effectiveAsOf = validDay(asOf) ? asOf : shanghaiToday();
  if (!isManagedServiceClient(client) || !validDay(effectiveAsOf)) return [];
  const billingStart = currentBillingStart(client);
  const firstMonth = firstRenewalMonth(client);
  if (!billingStart || !firstMonth) return [];
  const cutoff = addDays(effectiveAsOf, leadDays);
  const lastMonth = cutoff.slice(0, 7);
  const months = Array.isArray(candidateMonths)
    ? candidateMonths.filter(m => validMonth(m) && m >= firstMonth && m <= lastMonth)
    : (() => {
        const list = [];
        for (let m = firstMonth, i = 0; m <= lastMonth && i < 1200; m = shiftMonth(m, 1), i++) list.push(m);
        return list;
      })();
  const out = [];
  for (const month of months) {
    const chargeDates = monthlyChargeDates(client, month);
    if (!chargeDates.length) continue;
    const due = dueDateForMonth(billingStart, month);
    if (!due || due < billingStart || due > cutoff) continue;
    out.push({
      month,
      due,
      billingStart,
      chargeDates,
      expectedFeeCents: standardMonthlyFeeCents(client, month),
      overdue: due < effectiveAsOf,
      dueToday: due === effectiveAsOf,
    });
  }
  return out;
}

export function isRenewalCustomer(client, asOf = '') {
  if (!client?.start || !validDay(client.start) || !validDay(asOf)) return false;
  const firstRenewal = dueDateForMonth(client.start, shiftMonth(client.start.slice(0, 7), 1));
  return Boolean(firstRenewal && asOf >= firstRenewal);
}

export function classifyClient(client, {asOf = '', hasReceivedPayment = false} = {}) {
  const cooperationMode = inferCooperationMode(client);
  const modeLabel = cooperationModeLabel(cooperationMode);
  const stage = client?.stage || '初步接触';

  if (stage === '已停投') {
    return {
      cooperationMode,
      cooperationModeLabel: modeLabel,
      stage,
      isArchive: true,
      view: 'stopped',
      phaseLabel: '已停投',
      routeLabel: '无服务客户 · 已停投',
    };
  }

  if (stage === '已成交') {
    if (cooperationMode === 'rebate') {
      return {
        cooperationMode,
        cooperationModeLabel: modeLabel,
        stage,
        isArchive: true,
        view: 'rebate',
        phaseLabel: '纯返点代投',
        routeLabel: '无服务客户 · 纯返点代投',
      };
    }

    const serviceStart = client?.serviceStartedOn || client?.start || '';
    const openService = (() => {
      let cur = serviceStart;
      for (const gap of client?.serviceBreaks ?? []) {
        cur = gap?.resumedOn || '';
      }
      return cur;
    })();
    let phaseLabel = '首月服务';
    if (asOf && openService && openService <= asOf && (!client?.start || client.start > asOf)) {
      phaseLabel = '服务中 · 待上线';
    } else if (asOf && (!serviceStart || serviceStart > asOf) && (client?.paymentDate || hasReceivedPayment)) {
      phaseLabel = '已收款 · 待开始服务';
    } else if (!client?.start) {
      phaseLabel = '待补上线日期';
    } else if (asOf && client.start > asOf) {
      phaseLabel = '待上线';
    } else if (asOf && isRenewalCustomer(client, asOf)) {
      phaseLabel = '已合作';
    }

    const routeSuffix = asOf && isRenewalCustomer(client, asOf) ? '已合作' : '首月服务';
    return {
      cooperationMode,
      cooperationModeLabel: modeLabel,
      stage,
      isArchive: true,
      view: 'service',
      phaseLabel,
      routeLabel: `在服务客户 · ${routeSuffix}`,
    };
  }

  return {
    cooperationMode,
    cooperationModeLabel: modeLabel,
    stage,
    isArchive: false,
    view: 'presales',
    phaseLabel: stage,
    routeLabel: `销售跟进 · ${stage}`,
  };
}

if (typeof window !== 'undefined') {
  window.ZL_CLIENT_LIFECYCLE = {
    COOPERATION_MODES,
    LEGACY_PLAN_FEES_YUAN,
    validDay,
    validMonth,
    shanghaiToday,
    addDays,
    shiftMonth,
    dueDateForMonth,
    inferCooperationMode,
    cooperationModeLabel,
    isManagedServiceClient,
    isPureRebateClient,
    clientPriceKnown,
    clientStandardPriceCents,
    standardMonthlyFeeCents,
    serviceIntervals,
    currentServiceStart,
    overlapsServiceMonth,
    cooperationIntervals,
    isPausedForMonth,
    isPausedOnDate,
    billingIntervals,
    currentBillingStart,
    monthlyChargeDates,
    firstRenewalMonth,
    earliestUnrenewedMonth,
    collectClientRenewalDueMonths,
    isRenewalCustomer,
    classifyClient,
  };
}
