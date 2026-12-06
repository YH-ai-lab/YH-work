import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';

const initialFixture = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8');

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

test('Stage 3 (Shared tokens.css & CSP): /tokens.css served with CSP and loaded first by workspace, finance, and my HTML', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-stage3-tokens-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initialFixture), 1, new Date().toISOString());
    const started = await startTempServer(DB);
    server = started.server;

    const res = await fetch(started.origin + '/tokens.css');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/css/);
    assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);

    const tokens = await res.text();
    for (const v of ['--ink:', '--ink-secondary:', '--ink-muted:', '--subtle:', '--radius-ctrl:', '--shadow-xs:']) {
      assert.equal(tokens.includes(v), true, `tokens.css must define ${v}`);
    }

    for (const file of ['../public/workspace.html', '../public/finance.html', '../public/my.html']) {
      const html = read(file);
      assert.equal(html.includes('tokens.css'), true, `${file} must load tokens.css`);
      assert.equal(html.includes('popover="manual"'), true, `${file} must promote toast to Top Layer via popover="manual"`);
    }
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Stage 3 (DESIGN.md compliance): zero blue outer glows, zero single-side 3px/4px bars, zero clamp() on metric values, zero my.css token collision', () => {
  const styleCss = read('../public/style.css');
  const finCss = read('../public/finance.css');
  const myCss = read('../public/my.css');

  // Zero colored blue box-shadow glows
  for (const [name, css] of [['style.css', styleCss], ['finance.css', finCss], ['my.css', myCss]]) {
    assert.equal(/box-shadow:[^;]*(37,\s*99,\s*235|59,\s*130,\s*246)/.test(css), false, `${name} must not have blue colored box-shadow glow`);
    assert.equal(/border-left:\s*[34]px/.test(css), false, `${name} must not use single-side 3px/4px colored bars`);
  }
  assert.equal(/border-inline-start:\s*3px/.test(styleCss), false, 'style.css must not use border-inline-start 3px bar');
  assert.equal(styleCss.includes('linear-gradient(135deg, #1e3a8a'), false, '.metric.featured must not use dark-blue gradient');
  assert.equal(/\.metric \.value\s*\{[^}]*clamp\(/.test(styleCss), false, '.metric .value must use fixed px stop instead of clamp()');
  assert.equal(myCss.includes('--ink: #334155'), false, 'my.css must not override canonical --ink token');
  assert.equal(myCss.includes('--subtle: #f1f5f9'), false, 'my.css must not override canonical --subtle token');

  // Zero off-scale 7px/9px radii in finance.css / my.css
  assert.equal(/border-radius:\s*(7|9)px/.test(finCss), false, 'finance.css must not use off-scale 7px/9px border-radius');
  assert.equal(/border-radius:\s*(7|9)px/.test(myCss), false, 'my.css must not use off-scale 7px/9px border-radius');

  // Mobile cards & >=40px touch targets present
  assert.equal(/\.service-kanban\s*\{\s*grid-template-columns:\s*1fr;/.test(styleCss), true, 'Mobile kanban must stack to 1 column');
  assert.equal(finCss.includes(':is(#panel-fixed, #panel-reimburse, #panel-accounts, #panel-audit) tbody tr'), true, 'Finance non-sheet tables must collapse to mobile cards');
  assert.equal(myCss.includes('.card.block tbody tr'), true, 'My performance tables must collapse to mobile cards');
});
