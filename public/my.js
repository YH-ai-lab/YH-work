'use strict';

const byId = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const money = cents => new Intl.NumberFormat('zh-CN', {style: 'currency', currency: 'CNY'}).format((Number(cents) || 0) / 100);
const shanghaiMonth = () => new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit'}).format(new Date());

const KIND_LABELS = {allowance: '岗位补贴', bonus: '绩效奖金', deduction: '绩效扣款', clawback: '退单冲销'};
const cycleLabel = (idx, settleMonth = '') => {
  const n = Number(idx);
  if (Number.isFinite(n) && n > 60) {
    return settleMonth ? `${settleMonth} 月度周期` : '月度周期';
  }
  return `第${Number.isFinite(n) && n > 0 ? n : 1}月`;
};
const initParams = new URLSearchParams(location.search);
const initMonth = initParams.get('month') || '';
const initPersonId = initParams.get('personId') || '';
let state = {month: /^\d{4}-\d{2}$/.test(initMonth) ? initMonth : shanghaiMonth(), personId: initPersonId};
const clientLink = (id, name) => id
  ? `<a class="entity-link" href="/workspace?client=${encodeURIComponent(id)}"><strong>${esc(name)}</strong></a>`
  : `<strong>${esc(name)}</strong>`;
let noticeTimer = null;

function notice(text = '', err = false) {
  const el = byId('my-notice');
  if (!el) return;
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  const msg = String(text || '').trim();
  if (!msg) {
    el.classList.remove('is-visible', 'error', 'is-success');
    try { if (el.hasAttribute('popover') && el.matches(':popover-open')) el.hidePopover(); } catch {}
    return;
  }
  el.textContent = msg;
  el.classList.toggle('error', Boolean(err));
  el.classList.toggle('is-success', !err);
  try { if (el.hasAttribute('popover') && !el.matches(':popover-open')) el.showPopover(); } catch {}
  el.classList.add('is-visible');
  noticeTimer = setTimeout(() => {
    el.classList.remove('is-visible');
    try { if (el.hasAttribute('popover') && el.matches(':popover-open')) el.hidePopover(); } catch {}
  }, err ? 6500 : 3800);
}

byId('my-notice')?.addEventListener('click', () => notice());

async function api(path, payload) {
  const opts = payload === undefined
    ? {cache: 'no-store'}
    : {method: 'POST', headers: {'Content-Type': 'application/json', 'X-YHWork-Finance': '1'}, body: JSON.stringify(payload)};
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || '请求失败'), {status: res.status});
  return data;
}

function showLogin() {
  byId('my-app').hidden = true;
  byId('my-account').hidden = true;
  window.ZLNotifications?.unmount();
  byId('my-login').hidden = false;
  notice();
}

function renderDashboard(data) {
  byId('my-login').hidden = true;
  byId('my-app').hidden = false;
  byId('my-account').hidden = false;
  notice();

  const acc = data.account || {};
  window.ZLNotifications?.mount(byId('my-notif-slot'), {
    account: acc,
    onNavigate(item) {
      if (item?.targetType === 'my_perf') {
        void load();
        return true;
      }
      return false;
    },
  });
  byId('my-account-name').textContent = acc.name || '';
  byId('my-role-badge').textContent = acc.role === 'staff' ? '员工个人视图' : (acc.role === 'editor' ? '管理员预览' : '只读查看');
  window.ZL_SHELL?.setRole(acc.role);
  const legacyFinLink = byId('nav-finance-link');
  if (legacyFinLink) legacyFinLink.hidden = acc.role === 'staff';

  const months = data.availableMonths?.length ? data.availableMonths : [data.month];
  const mSel = byId('my-month');
  mSel.innerHTML = months.map(m => `<option value="${esc(m)}" ${m === data.month ? 'selected' : ''}>${esc(m)}</option>`).join('');

  const pWrap = byId('my-person-wrap');
  const pSel = byId('my-person');
  if (acc.role !== 'staff' && (data.people || []).length) {
    pWrap.hidden = false;
    pSel.innerHTML = data.people.map(p => `<option value="${esc(p.id)}" ${p.id === data.viewingPersonId ? 'selected' : ''}>${esc(p.name)}（${esc(p.role)}）</option>`).join('');
  } else {
    pWrap.hidden = true;
  }

  const lockEl = byId('my-lock-pill');
  lockEl.textContent = data.locked ? `✅ 财务已确认锁账` : '核实中（含预估提成）';
  lockEl.classList.toggle('is-locked', Boolean(data.locked));

  const m = data.member;
  const roleStr = String(m?.role || '');
  const isSales = roleStr.includes('销售') || (m?.verifiedDealCount || 0) > 0 || (data.deals || []).length > 0;
  const isOps = roleStr.includes('运营') || (m?.opsActiveClientCount || 0) > 0;
  const prodLogs = data.productionLogs || [];
  const shootBatches = data.shootBatches || [];
  const isEditor = roleStr.includes('剪辑') || prodLogs.length > 0;
  const isShoot = roleStr.includes('摄影') || shootBatches.length > 0;
  const showSalesOpsTables = isSales || isOps || (m?.items || []).length > 0 || (data.unlaunched || []).length > 0 || (data.upcoming || []).length > 0;

  const memberName = m?.name || acc.name || '我的';
  byId('my-title').textContent = `${memberName} · ${data.month} 业绩与提成`;
  const subEl = byId('my-subtitle');
  if (subEl) {
    if (isEditor && !showSalesOpsTables && !isShoot) {
      subEl.textContent = '按素材统计表当月交付工分线性核算奖金，实时同步财务复核进度。';
    } else if (isShoot && !showSalesOpsTables && !isEditor) {
      subEl.textContent = '按当月「已拍摄」去重客户数匹配阶梯绩效，实时跟踪外拍场次与演员费打款状态。';
    } else {
      subEl.textContent = '所有客户在上线满 30 天并核算账户消耗后计入当月实发；未满月单据实时显示在待结算清单。';
    }
  }

  const baseSum = (m?.salesBaseCents || 0) + (m?.opsBaseCents || 0) + (m?.editorBaseCents || 0) + (m?.shootBaseCents || 0);
  const attDeduct = m?.attendanceDeductionCents || 0;
  const variableConfirmed = (m?.confirmedTotalCents || 0) - baseSum - (m?.adjustmentCents || 0) + attDeduct;
  byId('kpi-confirmed').textContent = money(m?.confirmedTotalCents || 0);
  byId('kpi-confirmed-sub').textContent = m
    ? `底薪 ${money(baseSum)} + 已确认绩效/提成 ${money(variableConfirmed)} + 奖惩 ${money(m.adjustmentCents || 0)}${attDeduct ? ` − 考勤扣款 ${money(attDeduct)}` : ''}`
    : '暂无绑定的团队档案，请联系财务确认';

  byId('kpi-estimated').textContent = money(m?.estimatedExtraCents || 0);
  byId('kpi-deals-card').hidden = !isSales;
  byId('kpi-deals').textContent = `${m?.verifiedDealCount || 0} 单${m?.pendingDealCount ? ` (+${m.pendingDealCount}待核)` : ''}`;
  byId('kpi-deals-sub').textContent = `当月底薪 ${money(m?.salesBaseCents || 0)} · 下月底薪预估 ${money(m?.nextMonthSalesBaseCents || 0)}`;
  byId('kpi-ops-card').hidden = !isOps;
  byId('kpi-ops').textContent = `${m?.opsActiveClientCount || 0} 户`;
  byId('kpi-ops-sub').textContent = `在服务客户阶梯奖金 ${money(m?.opsClientBonusCents || 0)}`;

  // Editor KPI & section
  byId('kpi-editor-card').hidden = !isEditor;
  byId('my-editor-section').hidden = !isEditor;
  if (isEditor) {
    const confPts = Number(m?.editorConfirmedPoints || 0);
    const pendPts = Number(m?.editorPendingPoints || 0);
    const targetPts = Number(m?.editorPointsTarget || data.rules?.editorPointsTarget || 200);
    const poolCents = Number(m?.editorTargetBonusCents || data.rules?.editorTargetBonusCents || 100000);
    byId('kpi-editor').textContent = `${confPts} 分${pendPts ? ` (+${pendPts}待核)` : ''}`;
    byId('kpi-editor-sub').textContent = `已确认奖金 ${money(m?.editorPointsConfirmedCents || 0)}${pendPts ? ` · 待核预估 ${money(m?.editorPointsEstimatedCents || 0)}` : ''}`;
    byId('my-editor-summary').textContent = `基准 ${targetPts} 分 = ${money(poolCents)}（超额线性计发，不封顶） · 已登记 ${m?.editorLogCount || 0} 条`;
    const pct = targetPts > 0 ? Math.min(100, Math.round(((confPts + pendPts) / targetPts) * 100)) : 0;
    byId('my-editor-bar').style.setProperty('--progress', String(Math.max(0, Math.min(1, pct / 100))));
    byId('my-editor-bar-label').textContent = `总计 ${Math.round((confPts + pendPts) * 100) / 100} / ${targetPts} 分（${pct}%）`;
    byId('my-editor-rows').innerHTML = prodLogs.length ? prodLogs.map(l => {
      const cls = l.status === '已确认' ? 'ok' : l.status === '已驳回' ? 'err' : 'warn';
      const sub = [l.scriptTitle, l.footageCode ? `素材:${l.footageCode}` : ''].filter(Boolean).join(' · ');
      return `<tr>
        <td>${esc(l.workDate)}</td>
        <td>${clientLink(l.clientId, l.projectName)}${sub ? `<br><small class="sub">${esc(sub)}</small>` : ''}</td>
        <td>${esc(l.taskType)}</td>
        <td>${l.quantity} × ${l.weight}</td>
        <td><strong>${l.points} 分</strong></td>
        <td>${l.countsDelivery ? '计入交付' : '仅算工分'}</td>
        <td><span class="pill ${cls}">${esc(l.status)}</span></td>
        <td>${esc(l.reviewNote || l.note || '—')}</td>
      </tr>`;
    }).join('') : '<tr><td class="empty-row" colspan="8">本月暂无素材统计记录</td></tr>';
  }

  // Photographer KPI & section
  byId('kpi-shoot-card').hidden = !isShoot;
  byId('my-shoot-section').hidden = !isShoot;
  if (isShoot) {
    const cliCount = Number(m?.shootClientCount || 0);
    const batchCount = Number(m?.shootBatchCount || 0);
    const nextMin = m?.shootNextTierMin;
    const nextBonus = m?.shootNextTierBonusCents;
    const gapHint = nextMin ? ` · 再拍 ${Math.max(0, nextMin - cliCount)} 户达 ${nextMin} 户档(${money(nextBonus)})` : ' · 已达最高阶梯档';
    byId('kpi-shoot').textContent = `${cliCount} 户 / ${batchCount} 场`;
    byId('kpi-shoot-sub').textContent = `客户数档位奖金 ${money(m?.shootClientBonusCents || 0)}${gapHint}`;
    const unpaidCount = Number(m?.unpaidActorFeeCount || 0);
    byId('my-shoot-summary').textContent = unpaidCount
      ? `⚠ 当前共有 ${unpaidCount} 场已完成外拍的演员费尚未打款，请及时核对或推送报销`
      : `本月已拍摄去重客户 ${cliCount} 户 · 共完成 ${batchCount} 场外拍`;
    byId('my-shoot-rows').innerHTML = shootBatches.length ? shootBatches.map(b => {
      const feeCls = b.actorFeeStatus === '已付' ? 'ok' : b.actorFeeStatus === '未付' ? 'err' : '';
      const feeLabel = b.actorFeeStatus === '未付' && b.linkedReimbursementId ? '已推报销·待打款' : b.actorFeeStatus;
      return `<tr>
        <td>${esc(b.date || b.batchMonth || '待定')}</td>
        <td>${clientLink(b.clientId, b.clientName)}</td>
        <td><span class="pill ${['已拍摄', '素材加工', '待发布', '已发布'].includes(b.status) ? 'ok' : 'warn'}">${esc(b.status)}</span></td>
        <td>${esc(b.actor)}</td>
        <td class="money">${b.actorFeeCents ? money(b.actorFeeCents) : '—'}</td>
        <td><span class="pill ${feeCls}">${esc(feeLabel)}</span></td>
      </tr>`;
    }).join('') : '<tr><td class="empty-row" colspan="6">本月暂无外拍记录</td></tr>';
  }

  byId('my-commission-section').hidden = !showSalesOpsTables;
  byId('my-sales-grid').hidden = !showSalesOpsTables;

  // 1. Commission items
  const items = m?.items || [];
  byId('my-items-rows').innerHTML = items.length ? items.map(item => `<tr>
    <td>${clientLink(item.clientId, item.clientName)}</td>
    <td>${item.roleType === 'sales' ? '销售' : item.roleType === 'ops' ? '运营' : item.roleType === 'editor' ? '剪辑' : '摄影'} · ${esc(cycleLabel(item.cycleIndex, state.month))}</td>
    <td>${esc(item.platform)} · ${esc(item.isRebate ? '纯返点代投' : (item.packageType === '纯返点投放' ? '纯返点代投' : item.packageType))}</td>
    <td class="money">${money(item.serviceFeeCents)}${item.costCents ? `<br><small class="sub">成本 ${money(item.costCents)}</small>` : ''}</td>
    <td class="money">${money(item.adSpendCents)}</td>
    <td>${(Number(item.effectiveRate || 0) * 100).toFixed(2)}%</td>
    <td class="money"><strong>${money(item.totalCommissionCents)}</strong></td>
    <td><span class="pill ${item.confirmed ? 'ok' : 'warn'}">${esc(item.status)}</span></td>
  </tr>`).join('') : '<tr><td class="empty-row" colspan="8">该月份暂无到达结算周期的提成明细</td></tr>';

  // 2. Sales deals
  const deals = (data.deals || []).filter(d => d.dealMonth === data.month || d.verifyStatus === '待财务核实');
  byId('my-deals-rows').innerHTML = deals.length ? deals.map(d => {
    const cls = d.verifyStatus === '已核实' ? 'ok' : d.verifyStatus === '已驳回' ? 'err' : 'warn';
    return `<tr>
      <td>${esc(d.dealDate)}</td>
      <td>${clientLink(d.clientId, d.clientName)}</td>
      <td>${esc(d.platform)} · ${esc(d.isRebate ? '纯返点代投' : (d.packageType === '纯返点投放' ? '纯返点代投' : d.packageType))}</td>
      <td class="money">${money(d.verifyStatus === '已核实' ? d.verifiedFeeCents : d.contractFeeCents)}</td>
      <td>${esc(d.launchDate || '待上线')}</td>
      <td><span class="pill ${cls}">${esc(d.verifyStatus)}</span></td>
    </tr>`;
  }).join('') : '<tr><td class="empty-row" colspan="6">暂无归属我的新单记录</td></tr>';

  // 3. Unlaunched / < 30 days countdown
  const waitRows = [...(data.unlaunched || []), ...(data.upcoming || [])];
  byId('my-upcoming-rows').innerHTML = waitRows.length ? waitRows.map(c => `<tr>
    <td>${clientLink(c.clientId, c.clientName)}</td>
    <td>${esc(cycleLabel(c.cycleIndex, c.settleMonth))} · ${esc(c.platform)}</td>
    <td>${esc(c.launchDate || '待上线')}</td>
    <td>${esc(c.maturityDate || '上线后+30天')}</td>
    <td>${esc(c.settleMonth || '待定')}</td>
    <td><span class="pill warn">${esc(c.status)}</span></td>
  </tr>`).join('') : '<tr><td class="empty-row" colspan="6">当前没有未满 30 天的待结算单据</td></tr>';

  // 4. Adjustments
  const adjs = m?.adjustmentsList || [];
  byId('my-adj-rows').innerHTML = adjs.length ? adjs.map(a => `<tr>
    <td><span class="pill ${a.amountCents >= 0 ? 'ok' : 'err'}">${esc(KIND_LABELS[a.kind] || a.kind)}</span></td>
    <td><strong>${esc(a.title)}</strong></td>
    <td class="money ${a.amountCents >= 0 ? 'positive' : 'negative'}">${a.amountCents >= 0 ? '+' : ''}${money(a.amountCents)}</td>
    <td>${esc(a.note || '—')}</td>
    <td>${esc(a.createdBy)} · ${esc((a.createdAt || '').slice(0, 10))}</td>
  </tr>`).join('') : '<tr><td class="empty-row" colspan="5">本月暂无岗位补贴或奖惩冲销记录</td></tr>';

  // 5. Attendance & Leave deductions
  const attRecs = m?.attendanceRecords || [];
  const workDays = Number(data.rules?.attendanceWorkDays || 21.75);
  byId('my-att-summary').textContent = `按当月底薪 ÷ ${workDays} 天折算请假扣款 · 本月请假 ${m?.attendanceLeaveDays || 0} 天 · 考勤扣款 ${money(attDeduct)}`;
  byId('my-att-rows').innerHTML = attRecs.length ? attRecs.map(a => `<tr>
    <td>${esc(a.workDate)}</td>
    <td><span class="pill ${a.deductionCents > 0 ? 'err' : 'ok'}">${esc(a.kind)}</span></td>
    <td>${a.kind === '其他扣款' ? '—' : `${esc(a.slot)}（${Number(a.days || 0)} 天）`}</td>
    <td class="money ${a.deductionCents > 0 ? 'negative' : ''}">${a.deductionCents > 0 ? '-' + money(a.deductionCents) : money(0)}</td>
    <td>${esc(a.note || '—')}</td>
    <td>${esc(a.createdBy || '—')}</td>
  </tr>`).join('') : '<tr><td class="empty-row" colspan="6">本月暂未登记请假或考勤异常（正常出勤）</td></tr>';
}

async function load() {
  try {
    const q = new URLSearchParams({month: state.month});
    if (state.personId) q.set('personId', state.personId);
    const data = await api('/api/my/performance?' + q.toString());
    state.month = data.month;
    state.personId = data.viewingPersonId;
    renderDashboard(data);
  } catch (err) {
    if (err.status === 401) showLogin();
    else notice(err.message, true);
  }
}

byId('my-login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const formEl = e.currentTarget;
  const submitBtn = formEl.querySelector('button[type="submit"]');
  const fd = new FormData(formEl);
  const msgEl = byId('my-login-msg');
  msgEl.classList.remove('error');
  msgEl.textContent = '正在登录…';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.classList.add('is-loading');
  }
  try {
    await api('/api/finance/login', {
      username: fd.get('username'),
      password: fd.get('password'),
      remember: fd.get('remember') === '1',
    });
    formEl?.reset();
    msgEl.textContent = '';
    await load();
  } catch (err) {
    msgEl.textContent = err.message;
    msgEl.classList.add('error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.classList.remove('is-loading');
    }
  }
});

byId('my-month').addEventListener('change', e => {
  state.month = e.target.value;
  void load();
});

byId('my-person').addEventListener('change', e => {
  state.personId = e.target.value;
  void load();
});

byId('my-logout').addEventListener('click', async () => {
  await api('/api/finance/logout', {}).catch(() => {});
  showLogin();
});

const pwdDialog = byId('my-pwd-dialog');
byId('my-pwd-btn').addEventListener('click', () => {
  byId('my-pwd-form').reset();
  const pwdMsg = byId('pwd-msg');
  pwdMsg.textContent = '';
  pwdMsg.classList.remove('error');
  pwdDialog.showModal();
});
byId('pwd-close').addEventListener('click', () => pwdDialog.close());
byId('my-pwd-form').addEventListener('submit', async e => {
  e.preventDefault();
  const formEl = e.currentTarget;
  const submitBtn = formEl.querySelector('button[type="submit"]');
  const fd = new FormData(formEl);
  const pwdMsg = byId('pwd-msg');
  pwdMsg.classList.remove('error');
  if (fd.get('newPassword') !== fd.get('confirmPassword')) {
    pwdMsg.textContent = '两次输入的新密码不一致';
    pwdMsg.classList.add('error');
    return;
  }
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.classList.add('is-loading');
  }
  try {
    await api('/api/my/password', {
      currentPassword: fd.get('currentPassword'),
      newPassword: fd.get('newPassword'),
    });
    pwdDialog.close();
    notice('登录密码已更新。');
  } catch (err) {
    pwdMsg.textContent = err.message;
    pwdMsg.classList.add('error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.classList.remove('is-loading');
    }
  }
});

load();
