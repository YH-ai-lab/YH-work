(() => {
  'use strict';

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));

  const NAV_ITEMS = [
    {key: 'home', label: '工作总览', href: '/workspace#home', keywords: '首页 总览 待办 home'},
    {key: 'clients', label: 'CRM管理', href: '/workspace#clients', keywords: '客户 总表 crm 档案'},
    {key: 'sales', label: '销售跟进', href: '/workspace#sales', keywords: '售前 跟进 商机 sales'},
    {key: 'projects', label: '在服务客户', href: '/workspace#projects', keywords: '交付 运营 服务 projects'},
    {key: 'finance-ws', label: '费用台账', href: '/workspace#finance', keywords: '服务费 续费 台账 账单'},
    {key: 'finance', label: '财务中心', href: '/finance/', roleHide: 'staff', keywords: '流水 报销 提成 财务 finance'},
    {key: 'my', label: '我的业绩', href: '/my/', keywords: '绩效 工资 提成 个人 my'},
  ];

  const EXTRA_PAGES = [
    {key: 'nonservice', label: '返点与暂停', href: '/workspace#nonservice', keywords: '纯返点 暂停 客户 nonservice'},
    {key: 'calendar', label: '排期/考勤 日历', href: '/workspace#calendar', keywords: '拍摄 外拍 请假 日历 calendar'},
    {key: 'scripts', label: '视频文案库', href: '/workspace#scripts', keywords: '文案 脚本 脚本文案 scripts'},
    {key: 'production', label: '素材统计表', href: '/workspace#production', keywords: '剪辑 工分 素材 production'},
    {key: 'team', label: '团队成员', href: '/workspace#team', keywords: '成员 员工 小红花 team'},
    {key: 'announcements', label: '公告栏', href: '/workspace#announcements', keywords: '公告 通知 announcements'},
    {key: 'knowledge', label: '知识库', href: '/workspace#knowledge', keywords: '文档 经验 知识库 knowledge'},
    {key: 'feedback', label: '意见反馈', href: '/workspace#feedback', keywords: '反馈 建议 bug feedback'},
  ];

  const FINANCE_TABS = [
    {tab: 'ledger', label: '财务流水', href: '/finance/?tab=ledger', keywords: '流水 收支 入账 续费 ledger'},
    {tab: 'fixed', label: '固定支出', href: '/finance/?tab=fixed', keywords: '房租 工资 固定支出 fixed'},
    {tab: 'reimburse', label: '报销管理', href: '/finance/?tab=reimburse', keywords: '报销 打款 演员费 reimburse'},
    {tab: 'commission', label: '新单与提成', href: '/finance/?tab=commission', keywords: '提成 核实 锁账 工资 commission'},
    {tab: 'accounts', label: '员工账号', href: '/finance/?tab=accounts', keywords: '账号 权限 密码 accounts'},
    {tab: 'audit', label: '操作记录', href: '/finance/?tab=audit', keywords: '日志 审计 操作记录 audit'},
  ];

  let currentRole = '';
  let stateCache = null;
  let stateLoading = false;
  let cmdDialog = null;
  let cmdInput = null;
  let cmdList = null;
  let activeIndex = 0;

  const isFinancePage = () => location.pathname === '/finance' || location.pathname.startsWith('/finance/');
  const isMyPage = () => location.pathname === '/my' || location.pathname.startsWith('/my/');
  const hideFinanceEntries = () => currentRole === 'staff' || (!currentRole && isMyPage());

  function renderNav() {
    const navs = document.querySelectorAll('[data-shell-nav]');
    for (const nav of navs) {
      const current = nav.dataset.current || (isFinancePage() ? 'finance' : (isMyPage() ? 'my' : ''));
      nav.innerHTML = NAV_ITEMS.map(item => {
        const currentAttr = item.key === current ? ' aria-current="page"' : '';
        const roleAttr = item.roleHide ? ` data-role-hide="${esc(item.roleHide)}"` : '';
        const hiddenAttr = item.roleHide === 'staff' && hideFinanceEntries() ? ' hidden' : '';
        return `<a href="${esc(item.href)}"${currentAttr}${roleAttr}${hiddenAttr}>${esc(item.label)}</a>`;
      }).join('');

      if (window.matchMedia && window.matchMedia('(max-width: 760px)').matches) {
        const activeLink = nav.querySelector('[aria-current="page"]');
        if (activeLink && typeof activeLink.scrollIntoView === 'function') {
          requestAnimationFrame(() => {
            try {
              activeLink.scrollIntoView({inline: 'center', block: 'nearest'});
            } catch {}
          });
        }
      }
    }
  }

  function applyRole() {
    const hideFin = hideFinanceEntries();
    for (const el of document.querySelectorAll('[data-role-hide="staff"]')) {
      el.hidden = hideFin;
    }
    if (cmdDialog && cmdDialog.open) renderCommandResults();
  }

  async function ensureWorkspaceState() {
    if (stateCache || stateLoading) return;
    stateLoading = true;
    try {
      const res = await fetch('/api/state', {cache: 'no-store'});
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      const st = data && typeof data === 'object' ? (data.state || data) : null;
      if (st && typeof st === 'object') {
        stateCache = {
          clients: Array.isArray(st.clients) ? st.clients.filter(c => c && !c.deletedAt) : [],
          people: Array.isArray(st.people) ? st.people.filter(p => p && !p.deletedAt) : [],
        };
        if (cmdDialog && cmdDialog.open) renderCommandResults();
      }
    } catch {
      // Silent fallback when unauthenticated or offline
    } finally {
      stateLoading = false;
    }
  }

  function ensureCommandDialog() {
    if (cmdDialog) return cmdDialog;
    const dialog = document.createElement('dialog');
    dialog.className = 'shell-cmd';
    dialog.setAttribute('aria-label', '快速查找');
    dialog.innerHTML = `
      <div class="shell-cmd-head">
        <input type="search" class="shell-cmd-input" placeholder="搜索页面、财务模块、客户档案或团队成员…" autocomplete="off" aria-label="快速查找">
        <kbd class="shell-cmd-esc">ESC</kbd>
        <button type="button" class="shell-cmd-close" aria-label="关闭快速查找">×</button>
      </div>
      <div class="shell-cmd-list" role="listbox" aria-label="搜索结果"></div>
      <div class="shell-cmd-foot">
        <span>↑↓ 选择</span>
        <span>Enter 跳转</span>
        <span>ESC 关闭</span>
      </div>
    `;
    document.body.appendChild(dialog);
    cmdDialog = dialog;
    cmdInput = dialog.querySelector('.shell-cmd-input');
    cmdList = dialog.querySelector('.shell-cmd-list');

    dialog.querySelector('.shell-cmd-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', e => {
      if (e.target === dialog) dialog.close();
    });
    cmdInput.addEventListener('input', () => {
      activeIndex = 0;
      renderCommandResults();
    });
    cmdInput.addEventListener('keydown', e => {
      const items = [...cmdList.querySelectorAll('.shell-cmd-item')];
      if (!items.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % items.length;
        updateActiveItem(items);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeIndex = (activeIndex - 1 + items.length) % items.length;
        updateActiveItem(items);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const target = items[activeIndex] || items[0];
        if (target) activateCommandItem(target);
      }
    });
    cmdList.addEventListener('click', e => {
      const item = e.target.closest('.shell-cmd-item');
      if (!item) return;
      if (item.dataset.financeTab && isFinancePage()) {
        e.preventDefault();
        activateCommandItem(item);
      }
    });
    cmdList.addEventListener('mousemove', e => {
      const item = e.target.closest('.shell-cmd-item');
      if (!item) return;
      const items = [...cmdList.querySelectorAll('.shell-cmd-item')];
      const idx = items.indexOf(item);
      if (idx >= 0 && idx !== activeIndex) {
        activeIndex = idx;
        updateActiveItem(items, false);
      }
    });
    return dialog;
  }

  function updateActiveItem(items, scroll = true) {
    items.forEach((el, idx) => {
      const isActive = idx === activeIndex;
      el.classList.toggle('is-active', isActive);
      el.setAttribute('aria-selected', isActive ? 'true' : 'false');
      if (isActive && scroll && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({block: 'nearest'});
      }
    });
  }

  function activateCommandItem(el) {
    const finTab = el.dataset.financeTab;
    if (finTab && isFinancePage()) {
      const btn = document.querySelector(`.tab-btn[data-tab="${finTab}"]`);
      if (btn) btn.click();
      cmdDialog?.close();
      return;
    }
    const href = el.getAttribute('href');
    cmdDialog?.close();
    if (href) location.href = href;
  }

  function renderCommandResults() {
    if (!cmdList || !cmdInput) return;
    const rawQ = cmdInput.value.trim();
    const q = rawQ.normalize('NFKC').toLowerCase();
    const matchText = (...parts) => !q || parts.filter(Boolean).join(' ').normalize('NFKC').toLowerCase().includes(q);
    const hideFin = hideFinanceEntries();

    const groups = [];

    // 1. 页面导航
    const navPool = q ? [...NAV_ITEMS, ...EXTRA_PAGES] : NAV_ITEMS;
    const navMatches = navPool.filter(item => {
      if (item.roleHide === 'staff' && hideFin) return false;
      return matchText(item.label, item.keywords, item.href);
    });
    if (navMatches.length) {
      groups.push({
        title: '页面导航',
        items: navMatches.map(item => ({
          label: item.label,
          meta: item.href.startsWith('/workspace') ? '工作台' : '独立模块',
          href: item.href,
        })),
      });
    }

    // 2. 财务中心（非 staff）
    if (!hideFin) {
      const finMatches = FINANCE_TABS.filter(t => matchText(t.label, t.keywords, t.tab));
      if (finMatches.length) {
        groups.push({
          title: '财务中心',
          items: finMatches.map(t => ({
            label: t.label,
            meta: '财务模块',
            href: t.href,
            financeTab: t.tab,
          })),
        });
      }
    }

    // 3. 客户档案
    const clients = stateCache?.clients || [];
    if (clients.length) {
      const clientMatches = clients
        .filter(c => matchText(c.name, c.industry, c.contact, c.stage))
        .slice(0, 8);
      if (clientMatches.length) {
        groups.push({
          title: '客户档案',
          items: clientMatches.map(c => ({
            label: c.name || '未命名客户',
            meta: [c.stage, c.industry].filter(Boolean).join(' · ') || '客户档案',
            href: `/workspace?client=${encodeURIComponent(c.id)}`,
          })),
        });
      }
    }

    // 4. 团队成员
    const people = stateCache?.people || [];
    if (people.length) {
      const peopleMatches = people
        .filter(p => matchText(p.name, p.role))
        .slice(0, 6);
      if (peopleMatches.length) {
        groups.push({
          title: '团队成员',
          items: peopleMatches.map(p => ({
            label: p.name || '未命名成员',
            meta: p.role || '成员',
            href: hideFin ? '/workspace#team' : `/my/?personId=${encodeURIComponent(p.id)}`,
          })),
        });
      }
    }

    if (!groups.length) {
      cmdList.innerHTML = `<div class="shell-cmd-empty">${stateLoading ? '正在加载客户与成员索引…' : '未找到匹配结果'}</div>`;
      return;
    }

    let flatIdx = 0;
    cmdList.innerHTML = groups.map(g => {
      const rows = g.items.map(item => {
        const idx = flatIdx++;
        const tabAttr = item.financeTab ? ` data-finance-tab="${esc(item.financeTab)}"` : '';
        return `<a class="shell-cmd-item${idx === activeIndex ? ' is-active' : ''}" role="option" aria-selected="${idx === activeIndex ? 'true' : 'false'}" href="${esc(item.href)}"${tabAttr}><span class="shell-cmd-label">${esc(item.label)}</span><span class="shell-cmd-meta">${esc(item.meta)}</span></a>`;
      }).join('');
      return `<div class="shell-cmd-group"><h4>${esc(g.title)}</h4>${rows}</div>`;
    }).join('');

    const renderedItems = [...cmdList.querySelectorAll('.shell-cmd-item')];
    if (activeIndex >= renderedItems.length) {
      activeIndex = 0;
      updateActiveItem(renderedItems, false);
    }
  }

  function openCommand() {
    const dialog = ensureCommandDialog();
    activeIndex = 0;
    cmdInput.value = '';
    renderCommandResults();
    if (!dialog.open) dialog.showModal();
    cmdInput.focus();
    void ensureWorkspaceState();
  }

  function bindGlobalTriggers() {
    document.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (cmdDialog && cmdDialog.open) {
          cmdDialog.close();
        } else {
          openCommand();
        }
      }
    });

    document.addEventListener('click', e => {
      if (e.target.closest('#shell-cmd-btn')) {
        e.preventDefault();
        openCommand();
      }
    });
  }

  window.ZL_SHELL = {
    setRole(role) {
      currentRole = String(role || '').trim();
      applyRole();
    },
    openCommand,
  };

  function init() {
    renderNav();
    applyRole();
    bindGlobalTriggers();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, {once: true});
  } else {
    init();
  }
})();
