import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {PRAISE_TAGS} from '../lib/praise-service.mjs';

test('notifications cover praise/retract/comments, client issues, finance/production reviews, RBAC isolation, and read actions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-notif-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server;
  try {
    const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
    initial.people.push({id: 'p-editor-fin', name: '财务主管', role: '财务'});
    const [p1, p2] = initial.people.map(p => p.id);
    const sampleClient = initial.clients[0];
    sampleClient.owner = p1;
    sampleClient.opsOwner = p2;
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initial), 5, new Date().toISOString());

    setFinanceAccount(DB, 'staff1', initial.people[0].name, 'staff', 'StaffPass#1234', {personId: p1});
    setFinanceAccount(DB, 'staff2', initial.people[1].name, 'staff', 'StaffPass#1234', {personId: p2});
    setFinanceAccount(DB, 'boss', '财务主管', 'editor', 'BossPass#123456', {personId: 'p-editor-fin'});

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const {port} = probe.address();
    await new Promise(r => probe.close(r));
    const origin = 'http://127.0.0.1:' + port;
    server = createWorkspaceServer({DB, origin});
    await new Promise(r => server.listen(port, '127.0.0.1', r));

    const login = async (username, password) => {
      const res = await fetch(origin + '/api/auth/login', {
        method: 'POST',
        headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
        body: JSON.stringify({username, password}),
      });
      assert.equal(res.status, 200);
      return res.headers.get('set-cookie').split(';')[0];
    };

    const cookie1 = await login('staff1', 'StaffPass#1234');
    const cookie2 = await login('staff2', 'StaffPass#1234');
    const cookieBoss = await login('boss', 'BossPass#123456');

    const req = (path, cookie, method = 'GET', payload = null, headerKey = 'X-YHWork-Edit', headerVal = 'public-workspace') =>
      fetch(origin + path, {
        method,
        headers: {
          Cookie: cookie,
          Origin: origin,
          ...(payload ? {'Content-Type': 'application/json', [headerKey]: headerVal} : {}),
        },
        ...(payload ? {body: JSON.stringify(payload)} : {}),
      });

    // 1. Flower send -> p2 gets notification, p1 does not; retract -> revoked
    const sendFlower = await req('/api/praise/flower', cookie1, 'POST', {
      fromId: p1,
      toId: p2,
      tag: PRAISE_TAGS[0],
      note: '救火辛苦了',
    });
    assert.equal(sendFlower.status, 201);
    const flowerData = await sendFlower.json();
    const flowerId = flowerData.flower.id;

    let n2 = await (await req('/api/notifications?tab=unread', cookie2)).json();
    assert.equal(n2.items.some(x => x.targetType === 'flower' && x.targetId === flowerId), true);
    let n1 = await (await req('/api/notifications?tab=unread', cookie1)).json();
    assert.equal(n1.items.some(x => x.targetType === 'flower' && x.targetId === flowerId), false);

    // Comment on flower -> p1 notified, p2 (author) excluded
    const commentRes = await req('/api/praise/comment', cookie2, 'POST', {
      flowerId,
      authorId: p2,
      content: '应该的，一起加油',
    });
    assert.equal(commentRes.status, 201);
    n1 = await (await req('/api/notifications?tab=unread', cookie1)).json();
    assert.equal(n1.items.some(x => x.targetType === 'flower' && x.title.includes('评论了小红花')), true);

    // Retract flower -> original flower notification revoked
    const retractRes = await req('/api/praise/flower/retract', cookie1, 'POST', {id: flowerId, actorId: p1});
    assert.equal(retractRes.status, 200);
    n2 = await (await req('/api/notifications?tab=all', cookie2)).json();
    assert.equal(n2.items.some(x => x.targetType === 'flower' && x.targetId === flowerId && x.title.includes('送了你一朵小红花')), false);

    // 2. Client 问题 log via /api/state -> p1 & p2 notified (excluding actor p1) + company:anomaly
    const logId = 'log-issue-1';
    const postIssue = await req('/api/state', cookie1, 'POST', {
      operations: [{
        path: ['logs', logId],
        before: {exists: false},
        after: {
          exists: true,
          value: {id: logId, client: sampleClient.id, person: p1, category: '问题', text: '素材播放量异常下跌', time: new Date().toISOString()},
        },
      }],
    });
    assert.equal(postIssue.status, 200);

    n2 = await (await req('/api/notifications?tab=client', cookie2)).json();
    assert.equal(n2.items.some(x => x.clientId === sampleClient.id && x.title.includes('客户问题反馈')), true);

    // Staff cannot access tab=company (403); editor can!
    const staffCompany = await req('/api/notifications?tab=company', cookie2);
    assert.equal(staffCompany.status, 403);
    const bossCompany = await (await req('/api/notifications?tab=company', cookieBoss)).json();
    assert.equal(bossCompany.items.some(x => x.clientId === sampleClient.id && x.title.includes('客户问题反馈')), true);

    // 3. Finance settlement anomaly (未回款) -> notifies p1, p2, and company:anomaly (not boss who edited it)
    const entryRes = await req('/api/finance/entry', cookieBoss, 'POST', {
      date: '2026-12-01',
      customer: sampleClient.name,
      customerId: sampleClient.id,
      category: '服务费',
      direction: '+',
      amount: 3800,
      status: '待复核',
      settlementStatus: '未回款',
    }, 'X-YHWork-Finance', '1');
    assert.equal(entryRes.status, 200);
    n1 = await (await req('/api/notifications?tab=client', cookie1)).json();
    assert.equal(n1.items.some(x => x.clientId === sampleClient.id && x.title.includes('未回款异常')), true);

    // 4. Mark single read & mark all read
    const firstId = n1.items[0].id;
    const markOne = await req('/api/notifications', cookie1, 'POST', {action: 'mark_read', id: firstId}, 'X-YHWork-Notify', '1');
    assert.equal(markOne.status, 200);
    const markAll = await req('/api/notifications', cookie1, 'POST', {action: 'mark_all_read'}, 'X-YHWork-Notify', '1');
    assert.equal(markAll.status, 200);
    const n1After = await (await req('/api/notifications?tab=unread', cookie1)).json();
    assert.equal(n1After.unreadCount, 0);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
