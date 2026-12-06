import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, snapshot } from '../database.mjs';
import { createWorkspaceServer, saveFullDatabaseBackup } from '../server.mjs';
import { setFinanceAccount } from '../lib/finance-ledger.mjs';
import { diff } from '../lib/shared-core.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));

function seedState(DB, state = fixture) {
  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
    .run('main', JSON.stringify(state), 1, new Date().toISOString());
}

async function startTestServer(DB, { protocol = 'http:' } = {}) {
  const probe = (await import('node:net')).createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise(r => probe.close(r));
  const origin = `${protocol}//127.0.0.1:${port}`;
  const server = createWorkspaceServer({ DB, origin });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return { server, port, httpOrigin: `http://127.0.0.1:${port}`, origin };
}

async function loginCookie(baseUrl, username, password) {
  const res = await fetch(baseUrl + '/api/auth/login', {
    method: 'POST',
    headers: { Origin: baseUrl, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${username}`);
  const setCookie = res.headers.get('set-cookie') || '';
  return setCookie.split(';')[0];
}

test('Stage 4 (Backup): saveFullDatabaseBackup creates valid atomic SQLite backup and rotates expired auto-backups only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-s4-bak-'));
  const dbPath = join(dir, 'workspace.db');
  const backupDir = join(dir, 'backups');
  const DB = openDatabase(dbPath);
  try {
    seedState(DB);
    const nowIso = new Date().toISOString();
    DB.sql.prepare(
      'INSERT INTO workspace_scripts(id,client_id,project_name,title,script_body,created_at,updated_at) VALUES(?,?,?,?,?,?,?)'
    ).run('sc-bak-1', '', '测试项目', '全库备份标题', '全库备份正文', nowIso, nowIso);

    mkdirSync(join(backupDir, 'finance'), { recursive: true });
    writeFileSync(join(backupDir, 'full-2026-10-01.db'), 'old-auto-db');
    writeFileSync(join(backupDir, 'workspace-2026-10-01.json'), '{}');
    writeFileSync(join(backupDir, 'finance', 'finance-2026-10-01.json'), '{}');
    writeFileSync(join(backupDir, 'pre-manual-20261001.db'), 'keep-manual');

    const now = new Date('2026-12-06T02:00:00.000Z');
    const outFile = saveFullDatabaseBackup(DB, backupDir, { keepDays: 30, now });
    assert.equal(existsSync(outFile), true);
    assert.equal(outFile.endsWith('full-2026-12-06.db'), true);

    // Expired auto backups removed, manual backup preserved
    assert.equal(existsSync(join(backupDir, 'full-2026-10-01.db')), false);
    assert.equal(existsSync(join(backupDir, 'workspace-2026-10-01.json')), false);
    assert.equal(existsSync(join(backupDir, 'finance', 'finance-2026-10-01.json')), false);
    assert.equal(existsSync(join(backupDir, 'pre-manual-20261001.db')), true);

    // Verify backup is a real SQLite DB containing workspace_scripts
    const checkDb = new DatabaseSync(outFile, { readOnly: true });
    try {
      const qc = Object.values(checkDb.prepare('PRAGMA quick_check').get() || {})[0];
      assert.equal(qc, 'ok');
      const sc = checkDb.prepare('SELECT title FROM workspace_scripts WHERE id=?').get('sc-bak-1');
      assert.equal(sc?.title, '全库备份标题');
    } finally {
      checkDb.close();
    }
  } finally {
    DB.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 4 (Perf & Security Headers): ETag 304, workspace CSP, manifest.webmanifest, and HTTPS HSTS', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-s4-hdr-'));
  const DB = openDatabase(join(dir, 'workspace.db'));
  seedState(DB);
  let srvHttp, srvHttps;
  try {
    srvHttp = await startTestServer(DB, { protocol: 'http:' });
    const r1 = await fetch(srvHttp.httpOrigin + '/workspace.js');
    assert.equal(r1.status, 200);
    const etag = r1.headers.get('etag');
    assert.ok(etag && etag.startsWith('"'), 'Static assets must send ETag');
    assert.match(r1.headers.get('content-security-policy') || '', /script-src 'self' 'wasm-unsafe-eval' blob:/);
    assert.equal(r1.headers.get('strict-transport-security'), null, 'HTTP origin must omit HSTS');

    const r304 = await fetch(srvHttp.httpOrigin + '/workspace.js', { headers: { 'If-None-Match': etag } });
    assert.equal(r304.status, 304);
    assert.equal(await r304.text(), '');

    const manifestRes = await fetch(srvHttp.httpOrigin + '/manifest.webmanifest');
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type') || '', /application\/manifest\+json/);
    const manifestJson = await manifestRes.json();
    assert.equal(manifestJson.start_url, '/workspace');
    assert.equal(manifestJson.display, 'standalone');

    // Finance HTML must remain strictly CSP-clean (no inline script/style/handlers)
    const finHtml = readFileSync(new URL('../public/finance.html', import.meta.url), 'utf8');
    assert.equal(/\bon[a-z]+\s*=/i.test(finHtml), false, 'finance.html must have zero inline handlers');
    assert.equal(/\sstyle\s*=/i.test(finHtml), false, 'finance.html must have zero inline style attributes');

    // HTTPS origin adds HSTS
    srvHttps = await startTestServer(DB, { protocol: 'https:' });
    const hstsRes = await fetch(srvHttps.httpOrigin + '/healthz');
    assert.equal(hstsRes.status, 200);
    assert.match(hstsRes.headers.get('strict-transport-security') || '', /max-age=31536000/);
  } finally {
    if (srvHttp) await new Promise(r => srvHttp.server.close(r));
    if (srvHttps) await new Promise(r => srvHttps.server.close(r));
    DB.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 4 (Role Write Guard): POST /api/state enforces viewer, delivery staff, sales staff, and admin boundaries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-s4-rbac-'));
  const DB = openDatabase(join(dir, 'workspace.db'));
  const state = structuredClone(fixture);
  const editorPerson = state.people.find(p => String(p.role).includes('剪辑')) || { id: 'p-editor', name: '剪辑小陈', role: '剪辑' };
  if (!state.people.some(p => p.id === editorPerson.id)) state.people.push(editorPerson);
  const salesPerson = state.people.find(p => String(p.role).includes('销售')) || { id: 'p-sales', name: '销售小尚', role: '销售' };
  if (!state.people.some(p => p.id === salesPerson.id)) state.people.push(salesPerson);
  // Ensure at least one won client and one presales client
  const wonClient = state.clients.find(c => c.stage === '已成交') || state.clients[0];
  wonClient.stage = '已成交';
  const leadClient = state.clients.find(c => c.id !== wonClient.id) || state.clients[1];
  leadClient.stage = '初步接触';
  seedState(DB, state);

  setFinanceAccount(DB, 'admin1', '管理员', 'editor', 'Pass#2026', { minPasswordLength: 8, personId: salesPerson.id });
  setFinanceAccount(DB, 'view1', '只读员', 'viewer', 'Pass#2026', { minPasswordLength: 8, personId: '' });
  setFinanceAccount(DB, 'clip1', '剪辑员', 'staff', 'Pass#2026', { minPasswordLength: 8, personId: editorPerson.id });
  setFinanceAccount(DB, 'sale1', '销售员', 'staff', 'Pass#2026', { minPasswordLength: 8, personId: salesPerson.id });

  const srv = await startTestServer(DB);
  const postState = (cookie, ops) => fetch(srv.httpOrigin + '/api/state', {
    method: 'POST',
    headers: {
      Origin: srv.httpOrigin,
      'Content-Type': 'application/json',
      'X-YHWork-Edit': 'public-workspace',
      Cookie: cookie,
    },
    body: JSON.stringify({ operations: ops }),
  });

  try {
    const cAdmin = await loginCookie(srv.httpOrigin, 'admin1', 'Pass#2026');
    const cView = await loginCookie(srv.httpOrigin, 'view1', 'Pass#2026');
    const cClip = await loginCookie(srv.httpOrigin, 'clip1', 'Pass#2026');
    const cSale = await loginCookie(srv.httpOrigin, 'sale1', 'Pass#2026');

    // 1. Viewer blocked on any write
    let cur = snapshot(DB).state;
    let next = structuredClone(cur);
    next.feedback.push({ id: 'fb-v1', author: '测试', status: '待处理', content: 'viewer test', replies: [] });
    assert.equal((await postState(cView, diff(cur, next))).status, 403);

    // 2. Delivery staff (剪辑) CANNOT edit client price or people, CAN edit feedback/batches
    next = structuredClone(cur);
    next.clients.find(c => c.id === wonClient.id).price = 99999;
    assert.equal((await postState(cClip, diff(cur, next))).status, 403);

    next = structuredClone(cur);
    next.people.push({ id: 'p-new', name: '非法成员', role: '销售' });
    assert.equal((await postState(cClip, diff(cur, next))).status, 403);

    next = structuredClone(cur);
    next.feedback.push({ id: 'fb-clip', author: editorPerson.name, status: '待处理', content: '剪辑反馈', replies: [] });
    assert.equal((await postState(cClip, diff(cur, next))).status, 200);

    // 3. Sales staff (销售) CAN edit client price & soft-delete presales lead, CANNOT edit people or soft-delete 已成交 client
    cur = snapshot(DB).state;
    next = structuredClone(cur);
    next.clients.find(c => c.id === leadClient.id).price = 3800;
    assert.equal((await postState(cSale, diff(cur, next))).status, 200);

    cur = snapshot(DB).state;
    next = structuredClone(cur);
    next.clients.find(c => c.id === leadClient.id).deletedAt = new Date().toISOString();
    assert.equal((await postState(cSale, diff(cur, next))).status, 200);

    cur = snapshot(DB).state;
    next = structuredClone(cur);
    next.clients.find(c => c.id === wonClient.id).deletedAt = new Date().toISOString();
    assert.equal((await postState(cSale, diff(cur, next))).status, 403);

    cur = snapshot(DB).state;
    next = structuredClone(cur);
    next.people.push({ id: 'p-sale-add', name: '越权成员', role: '销售' });
    assert.equal((await postState(cSale, diff(cur, next))).status, 403);

    // 4. Editor (admin) CAN edit people and soft-delete 已成交 client
    cur = snapshot(DB).state;
    next = structuredClone(cur);
    next.people.push({ id: 'p-admin-add', name: '新成员', role: '运营' });
    assert.equal((await postState(cAdmin, diff(cur, next))).status, 200);
  } finally {
    await new Promise(r => srv.server.close(r));
    DB.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 4 (FTS5 Scripts Search): workspace_scripts_fts indexes pre-existing rows, syncs triggers, and paginates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-s4-fts-'));
  const DB = openDatabase(join(dir, 'workspace.db'));
  seedState(DB);
  const nowIso = new Date().toISOString();
  const ins = DB.sql.prepare(
    'INSERT INTO workspace_scripts(id,client_id,project_name,title,tags,script_body,action_notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)'
  );
  ins.run('fts-1', '', '木野全屋定制', '工厂直供', '竖版 · 方言', '江城源头全屋定制工厂直供省三万', '', nowIso, nowIso);
  ins.run('fts-2', '', '木泽全屋定制', '板材环保', '竖版 · 普通话', 'ENF级环保板材全屋定制闭眼冲', '', nowIso, nowIso);
  ins.run('fts-3', '', '山岚老火锅', '开业引流', '横版 · 探店', '江城老火锅底料手工现炒', '', nowIso, nowIso);

  const srv = await startTestServer(DB);
  try {
    // >= 3 char FTS trigram query with pagination
    const r1 = await (await fetch(srv.httpOrigin + '/api/production/scripts?q=' + encodeURIComponent('全屋定制') + '&limit=1&offset=0')).json();
    assert.equal(r1.totalMatched, 2);
    assert.equal(r1.scripts.length, 1);

    // 2 char short token fallback
    const r2 = await (await fetch(srv.httpOrigin + '/api/production/scripts?q=' + encodeURIComponent('江城') + '&limit=10&offset=0')).json();
    assert.equal(r2.totalMatched, 2);

    // Mixed >=3 char + <3 char multi-keyword query
    const r3 = await (await fetch(srv.httpOrigin + '/api/production/scripts?q=' + encodeURIComponent('全屋定制 江城') + '&limit=10&offset=0')).json();
    assert.equal(r3.totalMatched, 1);
    assert.equal(r3.scripts[0].id, 'fts-1');

    // Trigger sync on UPDATE and DELETE
    DB.sql.prepare('UPDATE workspace_scripts SET script_body=? WHERE id=?').run('全新极简轻奢装修方案', 'fts-1');
    const r4 = await (await fetch(srv.httpOrigin + '/api/production/scripts?q=' + encodeURIComponent('轻奢装修') + '&limit=10&offset=0')).json();
    assert.equal(r4.totalMatched, 1);
    assert.equal(r4.scripts[0].id, 'fts-1');

    DB.sql.prepare('DELETE FROM workspace_scripts WHERE id=?').run('fts-1');
    const r5 = await (await fetch(srv.httpOrigin + '/api/production/scripts?q=' + encodeURIComponent('轻奢装修') + '&limit=10&offset=0')).json();
    assert.equal(r5.totalMatched, 0);
  } finally {
    await new Promise(r => srv.server.close(r));
    DB.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
