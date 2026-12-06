(() => {
  const CURSOR_KEY = 'zl-notif-cursor-' + location.host;
  const state = {
    mounted: false,
    mountEl: null,
    account: null,
    personId: '',
    tab: 'unread',
    unreadCount: 0,
    companyAnomalyCount: 0,
    isEditor: false,
    renewalSummary: {total: 0, overdue: 0, dueToday: 0},
    items: [],
    onNavigate: null,
    pollTimer: null,
    cursor: sessionStorage.getItem(CURSOR_KEY) || '',
    shownToastIds: new Set(),
    prevUnreadCount: -1,
    lastDrawerSig: '',
  };

  function prefersReducedMotion() {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }

  function dismissToastNode(btn) {
    if (!btn || !btn.isConnected || btn.classList.contains('is-leaving')) return;
    if (prefersReducedMotion()) {
      btn.remove();
      return;
    }
    btn.classList.add('is-leaving');
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      btn.remove();
    };
    btn.addEventListener('transitionend', finish, {once: true});
    setTimeout(finish, 200);
  }

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, m => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[m]));
  }

  function fmtTime(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      const now = new Date();
      const diffMin = Math.floor((now - d) / 60000);
      if (diffMin < 1) return '刚刚';
      if (diffMin < 60) return `${diffMin} 分钟前`;
      if (diffMin < 1440) return `${Math.floor(diffMin / 60)} 小时前`;
      return new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'}).format(d);
    } catch {
      return iso.slice(5, 16).replace('T', ' ');
    }
  }

  function ensureShell() {
    if (!document.getElementById('zl-notif-dialog')) {
      const dlg = document.createElement('dialog');
      dlg.id = 'zl-notif-dialog';
      dlg.className = 'zl-notif-drawer';
      dlg.setAttribute('aria-label', '消息提醒中心');
      dlg.innerHTML = `
        <header class="zl-notif-head">
          <h2>消息提醒</h2>
          <div class="zl-notif-head-actions">
            <button type="button" id="zl-notif-readall" class="zl-notif-readall">全部标为已读</button>
            <button type="button" id="zl-notif-close" class="zl-notif-close" aria-label="关闭">×</button>
          </div>
        </header>
        <div id="zl-notif-renewal-slot"></div>
        <nav class="zl-notif-tabs" id="zl-notif-tabs" aria-label="消息分类"></nav>
        <div class="zl-notif-body" id="zl-notif-body"></div>
      `;
      document.body.appendChild(dlg);
      dlg.addEventListener('click', e => {
        if (e.target === dlg) dlg.close();
      });
      dlg.querySelector('#zl-notif-close')?.addEventListener('click', () => dlg.close());
      dlg.querySelector('#zl-notif-readall')?.addEventListener('click', () => void markAllRead());
      dlg.querySelector('#zl-notif-tabs')?.addEventListener('click', e => {
        const btn = e.target.closest('[data-notif-tab]');
        if (!btn) return;
        state.tab = btn.dataset.notifTab;
        void refresh(true);
      });
      dlg.querySelector('#zl-notif-renewal-slot')?.addEventListener('click', e => {
        const btn = e.target.closest('[data-notif-reminders]');
        if (!btn) return;
        dlg.close();
        navigateTarget({targetType: 'reminders', targetId: ''});
      });
      dlg.querySelector('#zl-notif-body')?.addEventListener('click', e => {
        const card = e.target.closest('[data-notif-id]');
        if (!card) return;
        const item = state.items.find(x => x.id === card.dataset.notifId);
        if (!item) return;
        if (!item.readAt && state.tab !== 'company') {
          void markRead(item.id);
        }
        dlg.close();
        navigateTarget(item);
      });
    }
    if (!document.getElementById('zl-notif-toast-stack')) {
      const stack = document.createElement('div');
      stack.id = 'zl-notif-toast-stack';
      stack.className = 'zl-notif-toast-stack';
      stack.setAttribute('aria-live', 'polite');
      document.body.appendChild(stack);
      stack.addEventListener('click', e => {
        const btn = e.target.closest('[data-toast-notif-id]');
        if (!btn) return;
        const id = btn.dataset.toastNotifId;
        const item = state.items.find(x => x.id === id) || JSON.parse(btn.dataset.toastPayload || '{}');
        dismissToastNode(btn);
        if (id) void markRead(id);
        navigateTarget(item);
      });
    }
  }

  function renderBell() {
    if (!state.mountEl) return;
    const count = state.unreadCount;
    const overdue = state.renewalSummary?.overdue || 0;
    let btn = state.mountEl.querySelector('#zl-notif-open-btn');
    if (!btn) {
      state.mountEl.innerHTML = `
        <button type="button" class="zl-notif-btn" id="zl-notif-open-btn" aria-label="打开消息提醒中心">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
            <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
          </svg>
        </button>
      `;
      btn = state.mountEl.querySelector('#zl-notif-open-btn');
      btn?.addEventListener('click', () => {
        ensureShell();
        const dlg = document.getElementById('zl-notif-dialog');
        if (dlg && !dlg.open) dlg.showModal();
        void refresh(true);
      });
    }
    if (!btn) return;
    btn.title = `消息提醒${count ? ' · ' + count + ' 条未读' : (overdue > 0 ? ' · 有到期客户' : '')}`;

    let badgeEl = btn.querySelector('.zl-notif-badge');
    let dotEl = btn.querySelector('.zl-notif-dot');
    const prevCount = state.prevUnreadCount;
    state.prevUnreadCount = count;

    if (count > 0) {
      if (dotEl) dotEl.remove();
      const label = count > 99 ? '99+' : String(count);
      if (!badgeEl) {
        badgeEl = document.createElement('span');
        badgeEl.className = 'zl-notif-badge';
        btn.appendChild(badgeEl);
      }
      if (badgeEl.textContent !== label) {
        badgeEl.textContent = label;
        if (prevCount >= 0 && count > prevCount && !prefersReducedMotion()) {
          badgeEl.classList.remove('is-pop');
          requestAnimationFrame(() => badgeEl?.classList.add('is-pop'));
        }
      }
    } else {
      if (badgeEl) badgeEl.remove();
      if (overdue > 0) {
        if (!dotEl) {
          dotEl = document.createElement('span');
          dotEl.className = 'zl-notif-dot';
          dotEl.setAttribute('aria-hidden', 'true');
          btn.appendChild(dotEl);
        }
      } else if (dotEl) {
        dotEl.remove();
      }
    }
  }

  function renderDrawer() {
    const dlg = document.getElementById('zl-notif-dialog');
    if (!dlg) return;
    const renewalSlot = dlg.querySelector('#zl-notif-renewal-slot');
    const rs = state.renewalSummary || {total: 0, overdue: 0, dueToday: 0};
    if (renewalSlot) {
      if (rs.total > 0) {
        const urgent = rs.overdue > 0 || rs.dueToday > 0;
        const renewalHtml = `
          <div class="zl-notif-renewal-card ${urgent ? 'is-urgent' : ''}">
            <div>
              <strong>⏰ 到期续费提醒（${rs.total} 项）</strong>
              <span>逾期 ${rs.overdue} 项 · 今日到期 ${rs.dueToday} 项</span>
            </div>
            <button type="button" class="zl-notif-renewal-btn" data-notif-reminders="1">查看续费明细 →</button>
          </div>
        `;
        if (renewalSlot.dataset.sig !== `${rs.total}:${rs.overdue}:${rs.dueToday}`) {
          renewalSlot.dataset.sig = `${rs.total}:${rs.overdue}:${rs.dueToday}`;
          renewalSlot.innerHTML = renewalHtml;
        }
      } else if (renewalSlot.dataset.sig !== '') {
        renewalSlot.dataset.sig = '';
        renewalSlot.innerHTML = '';
      }
    }

    const tabs = [
      {k: 'unread', label: `未读${state.unreadCount ? ' (' + state.unreadCount + ')' : ''}`},
      {k: 'all', label: '全部'},
      {k: 'client', label: '客户动态'},
      {k: 'review', label: '审核与到期'},
      {k: 'praise', label: '互动公告'},
    ];
    if (state.isEditor) {
      tabs.push({k: 'company', label: `全司异常${state.companyAnomalyCount ? ' (' + state.companyAnomalyCount + ')' : ''}`});
    }
    const tabsEl = dlg.querySelector('#zl-notif-tabs');
    if (tabsEl) {
      const tabSig = `${state.tab}:${state.unreadCount}:${state.companyAnomalyCount}:${state.isEditor ? 1 : 0}`;
      if (tabsEl.dataset.sig !== tabSig) {
        tabsEl.dataset.sig = tabSig;
        tabsEl.innerHTML = tabs.map(t =>
          `<button type="button" class="zl-notif-tab ${state.tab === t.k ? 'is-active' : ''}" data-notif-tab="${t.k}">${esc(t.label)}</button>`
        ).join('');
      }
    }

    const readAllBtn = dlg.querySelector('#zl-notif-readall');
    if (readAllBtn) {
      readAllBtn.hidden = state.tab === 'company';
      readAllBtn.disabled = state.unreadCount === 0 || state.tab === 'company';
      readAllBtn.title = state.unreadCount === 0 ? '暂无未读消息' : '将当前分类下的未读消息全部标为已读';
    }

    const bodyEl = dlg.querySelector('#zl-notif-body');
    if (!bodyEl) return;
    const listSig = `${state.tab}|${state.items.map(x => `${x.id}:${x.readAt ? 1 : 0}`).join(',')}`;
    if (state.lastDrawerSig === listSig) return;
    state.lastDrawerSig = listSig;
    const prevScroll = bodyEl.scrollTop;
    if (!state.items.length) {
      bodyEl.innerHTML = `<div class="zl-notif-empty">${state.tab === 'unread' ? '当前没有未读消息，真清爽 👍' : '暂无相关消息记录'}</div>`;
      return;
    }
    bodyEl.innerHTML = state.items.map(item => {
      const unread = !item.readAt && state.tab !== 'company';
      const urgent = item.level === 'urgent';
      return `
        <button type="button" class="zl-notif-item ${unread ? 'is-unread' : ''} ${urgent ? 'is-urgent' : ''}" data-notif-id="${esc(item.id)}">
          <div class="zl-notif-item-head">
            <span class="zl-notif-item-title">${esc(item.title)}</span>
            ${unread ? '<span class="zl-notif-unread-dot" aria-label="未读"></span>' : ''}
          </div>
          ${item.body ? `<div class="zl-notif-item-body">${esc(item.body)}</div>` : ''}
          <div class="zl-notif-item-meta">
            <span>${esc(item.clientName || item.actorName || '系统提醒')}</span>
            <time>${esc(fmtTime(item.createdAt))}</time>
          </div>
        </button>
      `;
    }).join('');
    bodyEl.scrollTop = prevScroll;
  }

  function showOnlineToasts(list) {
    if (!Array.isArray(list) || !list.length) return;
    ensureShell();
    const stack = document.getElementById('zl-notif-toast-stack');
    if (!stack) return;
    for (const item of list.slice(0, 3)) {
      if (!item.id || state.shownToastIds.has(item.id)) continue;
      state.shownToastIds.add(item.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `zl-notif-toast ${item.level === 'urgent' ? 'is-urgent' : ''}`;
      btn.dataset.toastNotifId = item.id;
      btn.dataset.toastPayload = JSON.stringify(item);
      btn.innerHTML = `<strong>${esc(item.title)}</strong>${item.body ? `<span>${esc(item.body)}</span>` : ''}`;
      stack.appendChild(btn);
      setTimeout(() => dismissToastNode(btn), 5200);
    }
  }

  function navigateTarget(item) {
    if (typeof state.onNavigate === 'function') {
      const handled = state.onNavigate(item);
      if (handled) return;
    }
    const type = item?.targetType || '';
    const id = item?.targetId || '';
    if (type === 'finance_deals' || type === 'finance_reimburse') {
      const tab = type === 'finance_reimburse' ? 'reimburse' : 'commission';
      location.href = `/finance/?tab=${encodeURIComponent(tab)}`;
      return;
    }
    if (type === 'my_perf') {
      location.href = '/my/';
      return;
    }
    const q = new URLSearchParams();
    if (type) q.set('zl_notif_target', type);
    if (id) q.set('zl_notif_id', id);
    location.href = '/workspace' + (q.toString() ? '?' + q.toString() : '');
  }

  async function refresh(includeItems = false) {
    if (!state.mounted) return;
    const drawerOpen = Boolean(document.getElementById('zl-notif-dialog')?.open);
    const q = new URLSearchParams({tab: (includeItems || drawerOpen) ? state.tab : 'unread'});
    if (state.personId) q.set('personId', state.personId);
    if (state.cursor) q.set('since', state.cursor);
    try {
      const res = await fetch('/api/notifications?' + q.toString(), {cache: 'no-store'});
      if (!res.ok) return;
      const data = await res.json();
      state.unreadCount = Number(data.unreadCount || 0);
      state.companyAnomalyCount = Number(data.companyAnomalyCount || 0);
      state.isEditor = Boolean(data.isEditor);
      state.renewalSummary = data.renewalSummary || state.renewalSummary;
      if (includeItems || drawerOpen) {
        state.items = Array.isArray(data.items) ? data.items : [];
      }
      if (!state.cursor && data.serverTime) {
        state.cursor = data.serverTime;
        try { sessionStorage.setItem(CURSOR_KEY, state.cursor); } catch {}
      } else if (data.recentToastItems?.length) {
        showOnlineToasts(data.recentToastItems);
        if (data.serverTime) {
          state.cursor = data.serverTime;
          try { sessionStorage.setItem(CURSOR_KEY, state.cursor); } catch {}
        }
      }
      renderBell();
      if (document.getElementById('zl-notif-dialog')?.open) renderDrawer();
    } catch {}
  }

  async function markRead(id) {
    try {
      await fetch('/api/notifications', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-YHWork-Notify': '1'},
        body: JSON.stringify({action: 'mark_read', id}),
      });
      await refresh(true);
    } catch {}
  }

  async function markAllRead() {
    try {
      await fetch('/api/notifications', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-YHWork-Notify': '1'},
        body: JSON.stringify({action: 'mark_all_read', category: state.tab === 'all' || state.tab === 'unread' ? '' : state.tab}),
      });
      await refresh(true);
    } catch {}
  }

  window.ZLNotifications = {
    mount(el, opts = {}) {
      if (!el) return;
      const nextPersonId = opts.personId || opts.account?.personId || '';
      if (state.personId !== nextPersonId) {
        state.lastDrawerSig = '';
        state.prevUnreadCount = -1;
      }
      state.mountEl = el;
      state.account = opts.account || null;
      state.personId = nextPersonId;
      if (typeof opts.onNavigate === 'function') state.onNavigate = opts.onNavigate;
      const firstMount = !state.mounted;
      state.mounted = true;
      ensureShell();
      renderBell();
      if (firstMount) {
        void refresh(false);
        if (!state.pollTimer) {
          state.pollTimer = setInterval(() => {
            if (document.visibilityState === 'visible') void refresh(false);
          }, 8000);
        }
      }
    },
    refresh,
    unmount() {
      state.mounted = false;
      state.prevUnreadCount = -1;
      state.lastDrawerSig = '';
      if (state.pollTimer) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
      }
      if (state.mountEl) state.mountEl.innerHTML = '';
    },
  };
})();
