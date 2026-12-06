import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {shanghaiToday} from '../lib/commission-service.mjs';

const initialFixture = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));

async function startTempServer(DB) {
  const probe = createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const {port} = probe.address();
  await new Promise(r => probe.close(r));
  const origin = `http://127.0.0.1:${port}`;
  const server = createWorkspaceServer({DB, origin});
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return {server, origin};
}

test('Stage 1 (Shell assets & CSP): /shell-nav.js and /shell-nav.css served with CSP, finance/my HTML contain zero inline script/style/handlers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-stage1-assets-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initialFixture), 1, new Date().toISOString());
    const started = await startTempServer(DB);
    server = started.server;

    const jsRes = await fetch(started.origin + '/shell-nav.js');
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') || '', /javascript/);
    assert.match(jsRes.headers.get('content-security-policy') || '', /default-src 'self'/);

    const cssRes = await fetch(started.origin + '/shell-nav.css');
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/);
    assert.match(cssRes.headers.get('content-security-policy') || '', /default-src 'self'/);

    for (const file of ['../public/finance.html', '../public/my.html']) {
      const html = readFileSync(new URL(file, import.meta.url), 'utf8');
      assert.equal(html.includes('data-shell-nav'), true, `${file} must mount data-shell-nav`);
      assert.equal(html.includes('/shell-nav.js'), true, `${file} must include /shell-nav.js`);
      assert.equal(html.includes('/shell-nav.css'), true, `${file} must include /shell-nav.css`);
      assert.equal(html.includes('id="shell-cmd-btn"'), true, `${file} must include #shell-cmd-btn`);
      // Strict CSP checks: no inline <script> body, no inline style="...", no inline on*= handlers
      const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
        .filter(m => m[2].trim().length > 0);
      assert.equal(inlineScripts.length, 0, `${file} must have zero inline <script> bodies`);
      assert.equal(/\sstyle\s*=\s*["']/i.test(html), false, `${file} must have zero inline style attributes`);
      assert.equal(/\son[a-z]+\s*=\s*["']/i.test(html), false, `${file} must have zero inline on* handlers`);
    }
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Stage 1 (Static checks): workspace default home, 4 sidebar groups, syncPageHash, presales work items, finance attendance label & entity links', () => {
  const ws = readFileSync(new URL('../public/workspace.js', import.meta.url), 'utf8');
  assert.equal(/let\s+page\s*=\s*Object\.hasOwn\(names,\s*initialHash\)\s*\?\s*initialHash\s*:\s*['"]home['"]/.test(ws), true, 'Default workspace page must be home');
  for (const label of ['客户与销售', '交付生产', '财务与绩效', '团队协作']) {
    assert.equal(ws.includes(label), true, `Sidebar must include group "${label}"`);
  }
  assert.equal(ws.includes('function syncPageHash('), true, 'workspace.js must define syncPageHash');
  assert.equal(ws.includes('售前跟进 · '), true, 'myWorkItems must include presales follow-ups');
  assert.equal(ws.includes('演员费待处理 · '), true, 'myWorkItems must include unpaid actor fee batches');
  assert.equal(ws.includes('function homeRoleLinks('), true, 'workspace.js must define homeRoleLinks');
  assert.equal(ws.includes('home-company-overview'), true, 'workspace.js must wrap staff overview in details.home-company-overview');

  const fin = readFileSync(new URL('../public/finance.js', import.meta.url), 'utf8');
  assert.equal(/attendance\s*:\s*['"]考勤管理['"]/.test(fin), true, 'MODULE_LABELS must translate attendance');
  assert.equal(fin.includes('/workspace?client='), true, 'finance.js must link clients to /workspace?client=');
  assert.equal(fin.includes('/my/?personId='), true, 'finance.js must link payroll members to /my/?personId=');

  const my = readFileSync(new URL('../public/my.js', import.meta.url), 'utf8');
  assert.equal(my.includes('/workspace?client='), true, 'my.js must link clients to /workspace?client=');
  assert.equal(my.includes('ZL_SHELL?.setRole'), true, 'my.js must sync role with ZL_SHELL');
});

test('Stage 1 (API payload): /api/my/performance returns clientId on deals, unlaunched, upcoming, and items', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-stage1-my-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const today = shanghaiToday();
    const ym = today.slice(0, 7);
    const seed = structuredClone(initialFixture);
    const salesId = seed.people[0].id;
    const opsId = seed.people[1]?.id || salesId;
    seed.clients = [
      {
        id: 'cli-unlaunched-1',
        name: '待上线测试客户',
        stage: '已成交',
        cooperationMode: 'service',
        price: 3800,
        start: '',
        owner: salesId,
        opsOwner: opsId,
        platform: '本地推',
        packageType: '自定义',
        rebateRate: 0,
        actor: '不需要',
      },
      {
        id: 'cli-upcoming-1',
        name: '执行中测试客户',
        stage: '已成交',
        cooperationMode: 'service',
        price: 3800,
        start: today,
        owner: salesId,
        opsOwner: opsId,
        platform: '本地推',
        packageType: '自定义',
        rebateRate: 0,
        actor: '不需要',
      },
    ];
    seed.periods = {};
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 1, new Date().toISOString());

    setFinanceAccount(DB, 'boss_stage1', '管理员', 'editor', 'Pass#12345678', {personId: salesId});

    const now = new Date().toISOString();
    DB.sql.prepare(
      `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      'cy-unlaunched-1', 'cli-unlaunched-1', '待上线测试客户', 1, '', '', '',
      '本地推', '自定义', 0, 12, 0, salesId, opsId, 380000, 0, 0, '待上线', '', '', now, '测试',
    );
    DB.sql.prepare(
      `INSERT INTO finance_commission_cycles(id,client_id,client_name,cycle_index,launch_date,maturity_date,settle_month,platform,package_type,is_rebate,platform_rebate_rate,pass_through_rate,sales_id,ops_id,service_fee_cents,has_actor,ad_spend_cents,status,linked_entry_id,note,updated_at,updated_by)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      'cy-upcoming-1', 'cli-upcoming-1', '执行中测试客户', 1, today, '2099-01-01', ym,
      '本地推', '自定义', 0, 12, 0, salesId, opsId, 380000, 0, 0, '执行中', '', '', now, '测试',
    );

    const started = await startTempServer(DB);
    server = started.server;

    const loginRes = await fetch(started.origin + '/api/finance/login', {
      method: 'POST',
      headers: {Origin: started.origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'boss_stage1', password: 'Pass#12345678'}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const res = await fetch(started.origin + `/api/my/performance?month=${ym}&personId=${encodeURIComponent(salesId)}`, {
      headers: {Cookie: cookie},
    });
    assert.equal(res.status, 200);
    const data = await res.json();

    assert.ok(data.unlaunched.length >= 1, 'Expected at least 1 unlaunched cycle');
    assert.equal(data.unlaunched[0].clientId, 'cli-unlaunched-1');

    assert.ok(data.upcoming.length >= 1, 'Expected at least 1 upcoming cycle');
    assert.equal(data.upcoming[0].clientId, 'cli-upcoming-1');

    assert.ok(data.member && Array.isArray(data.member.items));
    for (const item of data.member.items) {
      assert.ok(typeof item.clientId === 'string' && item.clientId.length > 0, 'Each member item must carry clientId');
    }
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
