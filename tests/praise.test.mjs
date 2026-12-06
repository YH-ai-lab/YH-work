import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openDatabase} from '../database.mjs';
import {createWorkspaceServer} from '../server.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {PRAISE_TAGS, previousMonth, shanghaiDate} from '../lib/praise-service.mjs';

test('praise system enforces daily limit, 5-min retract window, top3 cap, prevChampions ties, and celebration claps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zl-praise-'));
  const DB = openDatabase(join(dir, 'test.db'));
  let server;
  try {
    const initial = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
    initial.people.push({id: 'test-fin', name: '测试财务', role: '财务'});
    DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
      .run('main', JSON.stringify(initial), 5, new Date().toISOString());

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const {port} = probe.address();
    await new Promise(r => probe.close(r));
    const origin = 'http://127.0.0.1:' + port;
    server = createWorkspaceServer({DB, origin});
    await new Promise(r => server.listen(port, '127.0.0.1', r));

    const get = path => fetch(origin + path);
    const post = (path, payload, source = origin) => fetch(origin + path, {
      method: 'POST',
      headers: {Origin: source, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
      body: JSON.stringify(payload),
    });

    const today = shanghaiDate();
    const month = today.slice(0, 7);
    const prevMonth = previousMonth(month);
    const [p1, p2, p3, p4, p5] = initial.people.map(p => p.id);

    // 1. Initial empty state
    let summary = await (await get('/api/praise')).json();
    assert.equal(summary.month, month);
    assert.deepEqual(summary.top3, []);
    assert.deepEqual(summary.prevChampions, []);

    // 2. Origin check & self-send block
    assert.equal((await post('/api/praise/flower', {fromId: p1, toId: p2, tag: PRAISE_TAGS[0]}, 'https://evil.test')).status, 403);
    assert.equal((await post('/api/praise/flower', {fromId: p1, toId: p1, tag: PRAISE_TAGS[0]})).status, 400);

    // 3. Send flower & same-day duplicate block
    const send1 = await post('/api/praise/flower', {fromId: p1, toId: p3, tag: PRAISE_TAGS[0], note: '昨晚救场给力'});
    assert.equal(send1.status, 201);
    const send1Body = await send1.json();
    assert.equal(send1Body.summary.monthCounts[p3], 1);
    assert.equal((await post('/api/praise/flower', {fromId: p1, toId: p4, tag: PRAISE_TAGS[1]})).status, 409);

    // 4. Retract within 5 min & wrong-actor guard & re-send
    assert.equal((await post('/api/praise/flower/retract', {id: send1Body.flower.id, actorId: p2})).status, 403);
    assert.equal((await post('/api/praise/flower/retract', {id: send1Body.flower.id, actorId: p1})).status, 200);
    const resend = await post('/api/praise/flower', {fromId: p1, toId: p2, tag: PRAISE_TAGS[2], note: '配合超顺畅'});
    assert.equal(resend.status, 201);
    const resendBody = await resend.json();
    assert.equal(resendBody.summary.monthCounts[p3] || 0, 0);
    assert.equal(resendBody.summary.monthCounts[p2], 1);

    // 5. Expired (> 5 min) retract rejected
    const expiredIso = new Date(Date.now() - 6 * 60 * 1000).toISOString();
    DB.sql.prepare('UPDATE workspace_flowers SET created_at=? WHERE id=?').run(expiredIso, resendBody.flower.id);
    assert.equal((await post('/api/praise/flower/retract', {id: resendBody.flower.id, actorId: p1})).status, 409);

    // 6. Top3 cap (only top 3 of 4 recipients returned) & prevChampions ties
    await post('/api/praise/flower', {fromId: p2, toId: p3, tag: PRAISE_TAGS[0]});
    await post('/api/praise/flower', {fromId: p3, toId: p4, tag: PRAISE_TAGS[1]});
    await post('/api/praise/flower', {fromId: p4, toId: p5, tag: PRAISE_TAGS[2]});
    await post('/api/praise/flower', {fromId: p5, toId: p4, tag: PRAISE_TAGS[3]});

    // Seed tied previous-month flowers directly (p3=2, p5=2, p2=1)
    const prevIso = new Date().toISOString();
    for (const [idx, [fromId, toId]] of [[p1, p3], [p2, p3], [p1, p5], [p4, p5], [p3, p2]].entries()) {
      DB.sql.prepare(
        "INSERT INTO workspace_flowers(id,day,month,from_id,to_id,tag,note,created_at,retracted_at) VALUES(?,?,?,?,?,?,?,?,'')"
      ).run(`prev-${idx}`, `${prevMonth}-0${idx + 1}`, prevMonth, fromId, toId, PRAISE_TAGS[0], '', prevIso);
    }

    summary = await (await get('/api/praise')).json();
    assert.equal(summary.top3.length, 3);
    assert.equal(summary.top3[0].personId, p4);
    assert.equal(summary.top3[0].count, 2);
    assert.deepEqual(new Set(summary.prevChampions), new Set([p3, p5]));
    assert.equal(summary.totalCounts[p3], 3);
    assert.ok(summary.availableMonths.includes(month));
    assert.ok(summary.availableMonths.includes(prevMonth));

    // 6b. Per-person flower history & monthly stats
    const p3HistoryAll = await (await get(`/api/praise/history?personId=${encodeURIComponent(p3)}`)).json();
    assert.equal(p3HistoryAll.personId, p3);
    assert.equal(p3HistoryAll.selectedMonth, 'all');
    assert.equal(p3HistoryAll.totalCount, 3);
    assert.equal(p3HistoryAll.thisMonthCount, 1);
    assert.deepEqual(p3HistoryAll.monthlyStats, [{month, count: 1}, {month: prevMonth, count: 2}]);
    assert.equal(p3HistoryAll.flowers.length, 3);
    assert.equal(p3HistoryAll.tagStats[0].tag, PRAISE_TAGS[0]);
    assert.equal(p3HistoryAll.tagStats[0].count, 3);

    const p3HistoryPrev = await (await get(`/api/praise/history?personId=${encodeURIComponent(p3)}&month=${prevMonth}`)).json();
    assert.equal(p3HistoryPrev.selectedMonth, prevMonth);
    assert.equal(p3HistoryPrev.totalCount, 3);
    assert.equal(p3HistoryPrev.flowers.length, 2);
    assert.deepEqual(p3HistoryPrev.monthlyStats, [{month, count: 1}, {month: prevMonth, count: 2}]);

    assert.equal((await get('/api/praise/history?personId=nonexistent')).status, 404);

    // 7. Celebrations idempotency & claps toggle
    const cel1 = await (await post('/api/praise/celebration', {
      type: 'won',
      eventKey: 'won:test-new:',
      month,
      clientId: 'test-new',
      clientName: '测试首月客户',
      actorId: p1,
      actorName: '测试销售',
      title: '🎉 新签成交',
      message: '测试首月客户 · 漂亮！恭喜 测试销售 成功签下新客户',
    })).json();
    assert.equal(cel1.created, true);
    const celDup = await (await post('/api/praise/celebration', {
      type: 'won',
      eventKey: 'won:test-new:',
      month,
      title: '🎉 新签成交',
      message: 'duplicate',
    })).json();
    assert.equal(celDup.created, false);

    const celId = cel1.summary.celebrations[0].id;
    const clapOn = await (await post('/api/praise/clap', {celebrationId: celId, actorId: p2})).json();
    assert.equal(clapOn.clapped, true);
    assert.deepEqual(clapOn.claps, [p2]);
    const clapOff = await (await post('/api/praise/clap', {celebrationId: celId, actorId: p2})).json();
    assert.equal(clapOff.clapped, false);
    assert.deepEqual(clapOff.claps, []);

    // 8. Monthly rewards ranking (tied rank-1 both earn 2 meals, rank-3 earns 0) & comments
    assert.equal(summary.prevMonthAwards.settled, true);
    assert.equal(summary.prevMonthAwards.winners.length, 2);
    assert.ok(summary.prevMonthAwards.winners.every(w => w.rank === 1 && w.entitledMeals === 2 && w.redeemedMeals === 0));
    assert.equal(summary.monthAwards.settled, false);
    assert.equal(summary.monthAwards.winners[0].personId, p4);
    assert.equal(summary.monthAwards.winners[0].entitledMeals, 2);

    // Current unsettled month cannot be redeemed yet
    assert.equal((await post('/api/praise/reward/redeem', {month, personId: p4, redeemedMeals: 1})).status, 400);
    // Settled previous month can be redeemed step-by-step
    const redeem1 = await post('/api/praise/reward/redeem', {month: prevMonth, personId: p3, redeemedMeals: 1, viewMonth: month});
    assert.equal(redeem1.status, 200);
    const redeem1Body = await redeem1.json();
    assert.equal(redeem1Body.redeemedMeals, 1);
    assert.equal(redeem1Body.summary.prevMonthAwards.winners.find(w => w.personId === p3).redeemedMeals, 1);

    // Flower comments: empty rejected, >3 images rejected, valid text+images visible in summary & history
    const flowerId = resendBody.flower.id;
    const fakeImg1 = '11111111-1111-4111-8111-111111111111';
    const fakeImg2 = '22222222-2222-4222-8222-222222222222';
    const fakeImg3 = '33333333-3333-4333-8333-333333333333';
    const fakeImg4 = '44444444-4444-4444-8444-444444444444';
    assert.equal((await post('/api/praise/comment', {flowerId, authorId: p1, content: '   ', imageIds: []})).status, 400);
    assert.equal((await post('/api/praise/comment', {flowerId, authorId: p1, content: '图多', imageIds: [fakeImg1, fakeImg2, fakeImg3, fakeImg4]})).status, 400);

    const cRes = await post('/api/praise/comment', {flowerId, authorId: p1, content: '必须请奶茶！', imageIds: [fakeImg1, fakeImg2]});
    assert.equal(cRes.status, 201);
    const cBody = await cRes.json();
    assert.equal(cBody.comment.content, '必须请奶茶！');
    assert.deepEqual(cBody.comment.imageIds, [fakeImg1, fakeImg2]);

    const summaryAfterComment = await (await get('/api/praise')).json();
    const commentedFlower = summaryAfterComment.flowers.find(f => f.id === flowerId);
    assert.equal(commentedFlower.commentCount, 1);
    assert.equal(commentedFlower.comments[0].id, cBody.comment.id);

    const histAfterComment = await (await get(`/api/praise/history?personId=${encodeURIComponent(p2)}`)).json();
    assert.equal(histAfterComment.flowers.find(f => f.id === flowerId).commentCount, 1);

    // Wrong actor cannot delete, author can delete
    assert.equal((await post('/api/praise/comment/delete', {id: cBody.comment.id, actorId: p2})).status, 403);
    assert.equal((await post('/api/praise/comment/delete', {id: cBody.comment.id, actorId: p1})).status, 200);

    // 9. With accounts enabled, staff cannot redeem rewards or delete other users' comments; editor can do both
    setFinanceAccount(DB, 'praise_editor', '行政管理员', 'editor', 'EditorPass#2026', {personId: p1});
    setFinanceAccount(DB, 'praise_staff', '普通员工', 'staff', 'StaffPass#2026', {personId: p2});
    const login = async (username, password) => {
      const r = await fetch(origin + '/api/auth/login', {
        method: 'POST',
        headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Finance': '1'},
        body: JSON.stringify({username, password}),
      });
      return r.headers.get('set-cookie').split(';')[0];
    };
    const editorCookie = await login('praise_editor', 'EditorPass#2026');
    const staffCookie = await login('praise_staff', 'StaffPass#2026');

    const postAuth = (path, payload, cookie) => fetch(origin + path, {
      method: 'POST',
      headers: {Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
      body: JSON.stringify(payload),
    });

    assert.equal((await postAuth('/api/praise/reward/redeem', {month: prevMonth, personId: p3, redeemedMeals: 2}, staffCookie)).status, 403);
    assert.equal((await postAuth('/api/praise/reward/redeem', {month: prevMonth, personId: p3, redeemedMeals: 2}, editorCookie)).status, 200);

    const staffComment = await (await postAuth('/api/praise/comment', {flowerId, authorId: p1, content: '身份锁定测试', imageIds: [fakeImg3]}, staffCookie)).json();
    assert.equal(staffComment.comment.authorId, p2);
    assert.equal((await postAuth('/api/praise/comment/delete', {id: staffComment.comment.id, actorId: p2}, editorCookie)).status, 200);
  } finally {
    if (server) await new Promise(r => server.close(r));
    DB.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
