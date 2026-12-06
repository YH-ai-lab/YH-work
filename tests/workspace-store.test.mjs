import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import * as sharedCore from '../lib/shared-core.mjs';
import {readWorkspaceSync, mutateWorkspaceSync} from '../lib/state-service.mjs';
import {createManualDeal} from '../lib/commission-service.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {replaceAllMaterialLogs} from '../lib/material-sheet-import.mjs';

const fixtureUrl = new URL('./fixture.json', import.meta.url);
const initialFixture = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
const repoRoot = new URL('..', import.meta.url);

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

test('browser workspace shares identical shared-core module and removes inline duplicate and orphan cloud-sync.js', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-ws-iso-'));
  const DB = openDatabase(join(dir, 'test.db'));
  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
    .run('main', JSON.stringify(initialFixture), 1, new Date().toISOString());

  const {server, origin} = await startTempServer(DB);
  try {
    // 1. Orphan public/cloud-sync.js is deleted from disk and returns 404 over HTTP
    assert.equal(existsSync(new URL('../public/cloud-sync.js', import.meta.url)), false);
    assert.equal((await fetch(`${origin}/cloud-sync.js`)).status, 404);

    // 2. /shared-core.mjs serves the exact isomorphic module with JavaScript MIME type
    const coreRes = await fetch(`${origin}/shared-core.mjs`);
    assert.equal(coreRes.status, 200);
    assert.match(coreRes.headers.get('content-type') || '', /javascript/);
    const coreText = await coreRes.text();
    assert.equal(coreText, readFileSync(new URL('../lib/shared-core.mjs', import.meta.url), 'utf8'));

    // 3. Evaluating /shared-core.mjs in a browser-like window context attaches window.ZL_PATCH
    //    with the full non-drifted rules (including cycleHistory diffing & platform validation)
    const lcText = await (await fetch(`${origin}/client-lifecycle.mjs`)).text();
    const lcDataUrl = `data:text/javascript;base64,${Buffer.from(lcText, 'utf8').toString('base64')}`;
    const coreBrowserSource = coreText.replaceAll("'./client-lifecycle.mjs'", JSON.stringify(lcDataUrl));
    const prevWindow = globalThis.window;
    globalThis.window = {};
    let browserPatch;
    try {
      const dataUrl = `data:text/javascript;base64,${Buffer.from(coreBrowserSource, 'utf8').toString('base64')}`;
      await import(dataUrl);
      browserPatch = globalThis.window.ZL_PATCH;
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
    assert.equal(typeof browserPatch?.diff, 'function');
    assert.equal(typeof browserPatch?.applyOps, 'function');
    assert.equal(typeof browserPatch?.validateOps, 'function');
    assert.equal(typeof browserPatch?.validateState, 'function');
    assert.equal(typeof browserPatch?.validateAssignments, 'function');

    // Verify previously drifted rules behave identically between browser ZL_PATCH and server sharedCore:
    // (a) cycleHistory array changes produce a single atomic path op rather than per-index diff
    const beforeCycle = structuredClone(initialFixture);
    beforeCycle.clients[0].cycleHistory = [{cycleNo: 1}];
    const afterCycle = structuredClone(beforeCycle);
    afterCycle.clients[0].cycleHistory = [{cycleNo: 1}, {cycleNo: 2}];
    assert.deepEqual(browserPatch.diff(beforeCycle, afterCycle), sharedCore.diff(beforeCycle, afterCycle));
    assert.deepEqual(browserPatch.diff(beforeCycle, afterCycle).map(op => op.path), [
      ['clients', beforeCycle.clients[0].id, 'cycleHistory'],
    ]);

    // (b) client.platform validation rejects unknown platform identically in browser and server
    const badPlatform = structuredClone(initialFixture);
    badPlatform.clients[0].platform = '未知平台';
    assert.throws(() => browserPatch.validateState(badPlatform), /投放平台/);
    assert.throws(() => sharedCore.validateState(badPlatform), /投放平台/);

    // 4. workspace.html and cloud-boot.js load shared-core.mjs, and workspace.js has no inline ZL_PATCH definition
    const htmlText = await (await fetch(`${origin}/workspace`)).text();
    assert.match(htmlText, /shared-core\.mjs/);
    const workspaceJs = await (await fetch(`${origin}/workspace.js`)).text();
    assert.equal(workspaceJs.includes('window.ZL_PATCH=(()=>{'), false);
  } finally {
    await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('WorkspaceStore enforces validateState, bumps revision, logs workspace_changes, and works standalone or inside BEGIN IMMEDIATE', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-ws-store-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    // 1. Uninitialized store returns null safely
    assert.equal(readWorkspaceSync(DB), null);
    assert.equal(mutateWorkspaceSync(DB, () => {}), null);

    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initialFixture), 3, '2026-12-01T00:00:00.000Z');

    const first = readWorkspaceSync(DB);
    assert.equal(first.revision, 3);
    assert.deepEqual(first.state, initialFixture);

    // 2. Valid standalone mutation increments revision and records changed_paths
    const clientId = first.state.clients[0].id;
    const saved = mutateWorkspaceSync(DB, state => {
      state.clients[0].industry = '餐饮连锁';
      return {changedPaths: [['clients', clientId, 'industry']]};
    });
    assert.equal(saved.changed, true);
    assert.equal(saved.revision, 4);
    assert.equal(readWorkspaceSync(DB).state.clients[0].industry, '餐饮连锁');
    const changeRow = DB.sql.prepare('SELECT revision, changed_paths FROM workspace_changes WHERE revision=?').get(4);
    assert.deepEqual(JSON.parse(changeRow.changed_paths), [['clients', clientId, 'industry']]);

    // 3. Explicit false return skips write and leaves revision untouched
    const skipped = mutateWorkspaceSync(DB, state => {
      state.clients[0].industry = '不应写入';
      return false;
    });
    assert.equal(skipped.changed, false);
    assert.equal(skipped.revision, 4);
    assert.equal(readWorkspaceSync(DB).state.clients[0].industry, '餐饮连锁');

    // 4. Invalid standalone mutation is blocked by validateState before persisting
    assert.throws(() => {
      mutateWorkspaceSync(DB, state => {
        state.periods[`${clientId}:2026-12`] = {fee: 3800, received: -100, tasks: []};
      });
    }, /金额不能为负数|执行环节数据无效/);
    assert.equal(readWorkspaceSync(DB).revision, 4);
    assert.equal(readWorkspaceSync(DB).state.periods[`${clientId}:2026-12`], undefined);
    assert.equal(DB.sql.prepare('SELECT count(*) AS c FROM workspace_changes WHERE revision > 4').get().c, 0);

    // 5. Participation inside an outer BEGIN IMMEDIATE transaction (savepoint isolation + outer rollback/commit)
    DB.sql.exec('BEGIN IMMEDIATE');
    try {
      assert.equal(DB.sql.isTransaction, true);
      assert.throws(() => {
        mutateWorkspaceSync(DB, state => {
          state.clients[0].platform = '非法渠道';
        });
      }, /投放平台/);
      // Outer transaction remains alive after savepoint rollback
      assert.equal(DB.sql.isTransaction, true);
      assert.equal(readWorkspaceSync(DB).revision, 4);

      const inTx = mutateWorkspaceSync(DB, state => {
        state.clients[0].platform = '小红书';
      });
      assert.equal(inTx.revision, 5);
      assert.equal(DB.sql.isTransaction, true);
      DB.sql.exec('COMMIT');
    } catch (err) {
      if (DB.sql.isTransaction) DB.sql.exec('ROLLBACK');
      throw err;
    }
    assert.equal(readWorkspaceSync(DB).revision, 5);
    assert.equal(readWorkspaceSync(DB).state.clients[0].platform, '小红书');

    // 6. Identical invalid state mutation over HTTP /api/state is also rejected with 400 and no revision change
    const started = await startTempServer(DB);
    server = started.server;
    const badState = structuredClone(readWorkspaceSync(DB).state);
    badState.clients[0].platform = '非法渠道';
    const res = await fetch(`${started.origin}/api/state`, {
      method: 'POST',
      headers: {Origin: started.origin, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
      body: JSON.stringify({operations: sharedCore.diff(readWorkspaceSync(DB).state, badState)}),
    });
    assert.equal(res.status, 400);
    assert.equal(readWorkspaceSync(DB).revision, 5);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('internal backend workspace mutations enforce validateState and record workspace_changes instead of bypassing store', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-ws-backdoors-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server = null;
  try {
    const seed = structuredClone(initialFixture);
    const client = seed.clients[0];
    client.stage = '已成交';
    client.start = '2026-10-01';
    client.price = 3800;
    client.rebateRate = 0;
    seed.batches.push({
      id: 'batch-actor-1',
      client: client.id,
      month: '2026-12',
      name: '测试外拍批次',
      date: '2026-12-03',
      slot: '上午',
      owner: seed.people[1].id,
      status: '已排期',
      actor: '需要',
    });

    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(seed), 10, '2026-12-01T00:00:00.000Z');
    setFinanceAccount(DB, 'boss', '财务主管', 'editor', 'BossPass#2026');

    const started = await startTempServer(DB);
    server = started.server;
    const origin = started.origin;

    const loginRes = await fetch(`${origin}/api/finance/login`, {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
      body: JSON.stringify({username: 'boss', password: 'BossPass#2026'}),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    // Corrupt workspace_state in DB (invalid announcement title='') to test whether backend services
    // run validateState through WorkspaceStore instead of blindly executing raw UPDATE workspace_state
    const corrupted = structuredClone(seed);
    corrupted.announcements = [{id: 'bad-ann', title: '', content: '内容'}];
    DB.sql.prepare('UPDATE workspace_state SET payload=? WHERE id=?').run(JSON.stringify(corrupted), 'main');

    // 1. createManualDeal clientPatch must reject persisting onto invalid workspace_state and roll back atomically
    assert.throws(() => createManualDeal(DB, {
      clientId: client.id,
      dealDate: '2026-10-01',
      feeCents: 380000,
    }, {name: '财务主管'}), /公告格式无效/);
    assert.equal(readWorkspaceSync(DB).revision, 10);
    assert.equal(DB.sql.prepare('SELECT count(*) AS c FROM sales_deals WHERE client_id=?').get(client.id).c, 0);

    // 2. Pushing actor reimbursement via /api/production/batch-actor-reimburse must fail atomically (no dangling reimbursement row, no revision bump)
    const pushBad = await fetch(`${origin}/api/production/batch-actor-reimburse`, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
      body: JSON.stringify({batchId: 'batch-actor-1', actorFeeCents: 30000}),
    });
    assert.equal(pushBad.status, 400);
    const pushBadBody = await pushBad.json();
    assert.match(pushBadBody.error || '', /公告格式无效/);
    assert.equal(readWorkspaceSync(DB).revision, 10);
    assert.equal(DB.sql.prepare('SELECT count(*) AS c FROM finance_reimbursements').get().c, 0);

    // 3. replaceAllMaterialLogs must also reject writing invalid workspace_state and roll back
    const csv = `日期,项目,数量,类型,基数,,,,,,,,\n2026-12-02,${client.name},2,混剪,1,2,,,,,,,\n`;
    assert.throws(() => replaceAllMaterialLogs(DB, csv), /公告格式无效/);
    assert.equal(readWorkspaceSync(DB).revision, 10);

    // Restore valid workspace_state and verify valid mutations bump revision and write workspace_changes
    DB.sql.prepare('UPDATE workspace_state SET payload=? WHERE id=?').run(JSON.stringify(seed), 'main');

    createManualDeal(DB, {
      clientId: client.id,
      dealDate: '2026-10-01',
      feeCents: 380000,
    }, {name: '财务主管'});
    assert.equal(readWorkspaceSync(DB).revision, 11);
    assert.equal(readWorkspaceSync(DB).state.clients.find(c => c.id === client.id).firstWonAt, '2026-10-01');
    assert.equal(readWorkspaceSync(DB).state.clients.find(c => c.id === client.id).paymentDate, '2026-10-01');
    assert.equal(readWorkspaceSync(DB).state.periods[`${client.id}:2026-10`], undefined);

    const pushOk = await fetch(`${origin}/api/production/batch-actor-reimburse`, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
      body: JSON.stringify({batchId: 'batch-actor-1', actorFeeCents: 30000}),
    });
    assert.equal(pushOk.status, 201);
    assert.equal(readWorkspaceSync(DB).revision, 12);

    const imported = replaceAllMaterialLogs(DB, csv);
    assert.equal(imported.inserted, 1);
    assert.equal(readWorkspaceSync(DB).revision, 13);
    const matChange = DB.sql.prepare('SELECT changed_paths FROM workspace_changes WHERE revision=?').get(13);
    assert.ok(matChange, 'replaceAllMaterialLogs should record workspace_changes via WorkspaceStore');
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
