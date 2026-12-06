(() => {
  const app = document.getElementById('app');

  function renderRetry(message = '共享数据尚未连接，请稍后刷新。不会用示例数据替代你的记录。') {
    app.innerHTML = `<div class="boot-fallback"><section class="panel boot-fallback-card"><h2>暂时无法打开工作台</h2><p class="sub">${message}</p><button type="button" class="btn primary" id="boot-retry">重新连接</button></section></div>`;
    document.getElementById('boot-retry')?.addEventListener('click', () => location.reload());
  }

  function renderLogin(errorMessage = '') {
    app.innerHTML = `
      <div class="boot-auth-screen">
        <div class="boot-auth-shell">
          <aside class="boot-auth-stage" aria-hidden="true">
            <div class="boot-auth-stage-top">
              <img src="/favicon.svg" alt="" width="34" height="34">
              <span class="boot-auth-wordmark">YH Work</span>
            </div>
            <div class="boot-auth-stage-copy">
              <p class="boot-auth-headline">客户跟进、交付排期与财务对账，<br>一张工作台全掌握。</p>
              <p class="boot-auth-desc">为销售、运营、剪辑与财务团队打造的日常业务操作台，实时同步客户周期、工分与回款台账。</p>
            </div>
            <div class="boot-auth-stage-foot">
              <span>实时协同账本</span>
              <span>按岗位精准分权</span>
              <span>每日整库自动备份</span>
            </div>
          </aside>
          <section class="boot-auth-card" aria-labelledby="boot-login-title">
            <div class="boot-auth-brand">
              <img src="/favicon.svg" alt="" width="30" height="30" class="boot-auth-mobile-logo">
              <div>
                <h1 id="boot-login-title">登录工作台</h1>
                <p class="sub">使用个人账号进入，自动匹配操作人与对应权限</p>
              </div>
            </div>
            <form id="boot-login-form" class="boot-auth-form">
              <label class="boot-auth-field">
                <span>账号</span>
                <input id="boot-username" name="username" autocomplete="username" required maxlength="33" autofocus placeholder="请输入个人账号（如 admin / sales1）">
              </label>
              <label class="boot-auth-field">
                <span>密码</span>
                <input id="boot-password" name="password" type="password" autocomplete="current-password" required maxlength="128" placeholder="请输入登录密码">
              </label>
              <label class="boot-auth-check">
                <input type="checkbox" name="remember" value="1" checked>
                <span>记住本设备（180 天内自动保持登录）</span>
              </label>
              <button type="submit" class="btn primary boot-auth-submit" id="boot-login-submit">登录工作台</button>
              <p id="boot-login-msg" class="boot-auth-msg${errorMessage ? ' is-error' : ''}" role="status" aria-live="polite"></p>
            </form>
          </section>
        </div>
      </div>`;
    const msgEl = document.getElementById('boot-login-msg');
    if (msgEl && errorMessage) msgEl.textContent = errorMessage;

    const form = document.getElementById('boot-login-form');
    const submitBtn = document.getElementById('boot-login-submit');
    form?.addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(form);
      if (msgEl) {
        msgEl.textContent = '正在验证账号…';
        msgEl.classList.remove('is-error');
      }
      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
          body: JSON.stringify({
            username: fd.get('username'),
            password: fd.get('password'),
            remember: fd.get('remember') === '1',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Error(data.error || '账号或密码不正确');
        window.ZL_AUTH = data;
        await loadWorkspace();
      } catch (err) {
        if (msgEl) {
          msgEl.textContent = err.message || '登录失败，请重试';
          msgEl.classList.add('is-error');
        }
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  const coreModulesPromise = Promise.all([
    window.ZL_CLIENT_LIFECYCLE ? null : import('/client-lifecycle.mjs'),
    window.ZL_PATCH ? null : import('/shared-core.mjs'),
  ]);
  let workspaceScriptMounted = false;

  async function mountWithResponses(response, billingRes) {
    if (response.status === 401) {
      window.ZL_AUTH = null;
      renderLogin();
      return;
    }
    if (!response.ok) throw Error('暂时无法连接共享数据，请稍后重试');
    const [data, billingData] = await Promise.all([
      response.json(),
      billingRes?.ok ? billingRes.json().catch(() => null) : Promise.resolve(null),
      coreModulesPromise,
    ]);
    window.ZL_CLOUD = data;
    window.ZL_BILLING = billingData;
    if (!workspaceScriptMounted) {
      workspaceScriptMounted = true;
      const script = document.createElement('script');
      script.src = '/workspace.js';
      document.body.append(script);
    }
  }

  async function loadWorkspace() {
    const [response, billingRes] = await Promise.all([
      fetch('/api/state', {cache: 'no-store'}),
      fetch('/api/client-billing', {cache: 'no-store'}).catch(() => null),
    ]);
    await mountWithResponses(response, billingRes);
  }

  (async () => {
    try {
      const [authRes, stateRes, billingRes] = await Promise.all([
        fetch('/api/auth/me', {cache: 'no-store'}),
        fetch('/api/state', {cache: 'no-store'}),
        fetch('/api/client-billing', {cache: 'no-store'}).catch(() => null),
      ]);
      if (authRes.status === 401) {
        window.ZL_AUTH = null;
        renderLogin();
        return;
      }
      if (!authRes.ok) throw Error('暂时无法验证登录状态，请稍后重试');
      const authData = await authRes.json();
      if (authData.authRequired && !authData.authenticated) {
        window.ZL_AUTH = null;
        renderLogin();
        return;
      }
      window.ZL_AUTH = authData.account || null;
      await mountWithResponses(stateRes, billingRes);
    } catch {
      renderRetry();
    }
  })();
})();
