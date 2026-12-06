import {randomUUID} from 'node:crypto';
import {applyOps, diff, validateAssignments, validateOps, validateState} from './shared-core.mjs';

const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers});

function resolveSql(DB) {
  if (!DB) return null;
  if (DB.sql && typeof DB.sql.prepare === 'function') return DB.sql;
  if (typeof DB.exec === 'function' && typeof DB.prepare === 'function') return DB;
  return null;
}

export function readWorkspaceSync(DB, initial) {
  const sql = resolveSql(DB);
  if (!sql) throw Error('共享数据库尚未连接');
  let row = sql.prepare('SELECT payload, revision, updated_at FROM workspace_state WHERE id = ?').get('main');
  if (!row) {
    if (initial === undefined || initial === null) return null;
    validateState(initial);
    sql.prepare('INSERT OR IGNORE INTO workspace_state (id, payload, revision, updated_at) VALUES (?, ?, 1, ?)')
      .run('main', JSON.stringify(initial), new Date().toISOString());
    row = sql.prepare('SELECT payload, revision, updated_at FROM workspace_state WHERE id = ?').get('main');
  }
  return {state: JSON.parse(row.payload), revision: Number(row.revision), updatedAt: row.updated_at};
}

export function mutateWorkspaceSync(DB, mutatorFn, {initial} = {}) {
  const sql = resolveSql(DB);
  if (!sql) throw Error('共享数据库尚未连接');
  const nested = Boolean(sql.isTransaction);
  if (nested) sql.exec('SAVEPOINT zl_ws_mutate');
  else sql.exec('BEGIN IMMEDIATE');
  try {
    const current = readWorkspaceSync(sql, initial);
    if (!current) {
      if (nested) sql.exec('RELEASE SAVEPOINT zl_ws_mutate');
      else sql.exec('COMMIT');
      return null;
    }
    const before = current.state;
    const draft = structuredClone(before);
    const outcome = mutatorFn(draft, {revision: current.revision, updatedAt: current.updatedAt});
    if (outcome === false || outcome === null || (outcome && typeof outcome === 'object' && outcome.changed === false)) {
      if (nested) sql.exec('RELEASE SAVEPOINT zl_ws_mutate');
      else sql.exec('COMMIT');
      return {
        state: before,
        revision: current.revision,
        updatedAt: current.updatedAt,
        changed: false,
        changedPaths: [],
      };
    }
    const nextState = (outcome && typeof outcome === 'object' && outcome.state) ? outcome.state : draft;
    const changedPaths = (outcome && typeof outcome === 'object' && Array.isArray(outcome.changedPaths))
      ? outcome.changedPaths
      : diff(before, nextState).map(op => op.path);
    try {
      validateState(nextState);
    } catch (validationErr) {
      if (validationErr && typeof validationErr === 'object' && !validationErr.status) {
        validationErr.status = 400;
      }
      throw validationErr;
    }
    const now = new Date().toISOString();
    const nextRevision = Number(current.revision || 0) + 1;
    const saved = sql.prepare(
      'UPDATE workspace_state SET payload = ?, revision = ?, updated_at = ? WHERE id = ? AND revision = ?'
    ).run(JSON.stringify(nextState), nextRevision, now, 'main', current.revision);
    if (Number(saved.changes) !== 1) throw Error('多人正在同时更新，请稍后重试');
    sql.prepare(
      'INSERT INTO workspace_changes (id, revision, changed_paths, created_at) VALUES (?, ?, ?, ?)'
    ).run(randomUUID(), nextRevision, JSON.stringify(changedPaths), now);
    if (nested) sql.exec('RELEASE SAVEPOINT zl_ws_mutate');
    else sql.exec('COMMIT');
    return {
      state: nextState,
      revision: nextRevision,
      updatedAt: now,
      changed: true,
      changedPaths,
    };
  } catch (err) {
    if (nested) {
      sql.exec('ROLLBACK TO SAVEPOINT zl_ws_mutate; RELEASE SAVEPOINT zl_ws_mutate');
    } else if (sql.isTransaction) {
      sql.exec('ROLLBACK');
    }
    throw err;
  }
}

export async function readWorkspace(DB, initial) {
  if (resolveSql(DB)) {
    const data = readWorkspaceSync(DB, initial);
    if (!data) throw Error('数据库尚未导入正式数据');
    return data;
  }
  let row = await DB.prepare('SELECT payload, revision, updated_at FROM workspace_state WHERE id = ?').bind('main').first();
  if (!row) {
    validateState(initial);
    await DB.prepare('INSERT OR IGNORE INTO workspace_state (id,payload,revision,updated_at) VALUES (?,?,1,?)')
      .bind('main', JSON.stringify(initial), new Date().toISOString()).run();
    row = await DB.prepare('SELECT payload, revision, updated_at FROM workspace_state WHERE id = ?').bind('main').first();
  }
  return {state: JSON.parse(row.payload), revision: row.revision, updatedAt: row.updated_at};
}

const ALLOWED_DELIVERY_CLIENT_FIELDS = new Set([
  'currentTasks', 'cycleNo', 'cycleHistory', 'updatedAt', 'summaryUpdatedAt',
  'imageIds', 'documents', 'requiresFilming',
]);

export function validateRoleWriteOps(state, ops, account) {
  if (!account || account.role === 'editor') return;
  if (account.role === 'viewer') {
    throw Object.assign(new Error('当前账号为只读权限，不能修改工作台数据'), { status: 403 });
  }
  if (account.role !== 'staff') return;
  const person = account.personId ? (state.people || []).find(p => p && p.id === account.personId) : null;
  const personRole = String(person?.role || '');
  const isCommercialRole = personRole.includes('销售') || personRole.includes('运营') || personRole.includes('财务');
  for (const op of ops) {
    const root = op.path[0];
    if (root === 'people') {
      throw Object.assign(new Error('仅管理员可新增、删除或修改团队成员档案'), { status: 403 });
    }
    if (root === 'clients') {
      const isSoftDeleting =
        (op.path[2] === 'deletedAt' && Boolean(op.after?.value)) ||
        (op.path.length === 2 && Boolean(op.after?.value?.deletedAt) && !op.before?.value?.deletedAt);
      if (isSoftDeleting) {
        const existing = (state.clients || []).find(c => c && c.id === op.path[1]);
        if (existing?.stage === '已成交') {
          throw Object.assign(new Error('已成交客户仅管理员可移入回收站'), { status: 403 });
        }
      }
      if (!isCommercialRole) {
        if (op.path.length === 2 || !ALLOWED_DELIVERY_CLIENT_FIELDS.has(op.path[2])) {
          throw Object.assign(new Error('当前岗位权限不支持新建客户或修改合同金额、返点与归属信息'), { status: 403 });
        }
      }
    }
  }
}

export async function serveState(request, DB, initial, { account = null } = {}) {
  if (!DB) return json({error: '共享数据库尚未连接'}, 503);
  try {
    if (request.method === 'GET') {
      const data = await readWorkspace(DB, initial);
      return json(
        new URL(request.url).searchParams.get('revision') === String(data.revision)
          ? {revision: data.revision, unchanged: true}
          : data
      );
    }
    if (request.method !== 'POST') return json({error: '不支持此操作'}, 405);
    // The owner explicitly chose public viewing and public editing. Same-origin JSON
    // requests authorize that public editing policy; there is no hidden member gate.
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    if (
      origin !== url.origin ||
      request.headers.get('x-yhwork-edit') !== 'public-workspace' ||
      !request.headers.get('content-type')?.startsWith('application/json')
    ) {
      return json({error: '请从工作台页面提交修改'}, 403);
    }
    const raw = await request.text();
    if (raw.length > 500000) return json({error: '本次修改太大，请分批保存'}, 413);
    const body = JSON.parse(raw);
    validateOps(body.operations);

    if (resolveSql(DB)) {
      let conflictPayload = null;
      const saved = mutateWorkspaceSync(
        DB,
        (state, meta) => {
          validateRoleWriteOps(state, body.operations, account);
          const result = applyOps(state, body.operations);
          if (result.conflicts.length) {
            conflictPayload = {state, ...meta, conflicts: result.conflicts};
            return false;
          }
          validateAssignments(result.state, body.operations);
          return {state: result.state, changedPaths: body.operations.map(op => op.path)};
        },
        {initial}
      );
      if (!saved) return json({error: '数据库尚未导入正式数据'}, 503);
      if (conflictPayload) {
        return json({error: '其他人修改了相同内容，请核对后再保存', ...conflictPayload}, 409);
      }
      return json({state: saved.state, revision: saved.revision, updatedAt: saved.updatedAt});
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await readWorkspace(DB, initial);
      validateRoleWriteOps(current.state, body.operations, account);
      const result = applyOps(current.state, body.operations);
      if (result.conflicts.length) {
        return json({error: '其他人修改了相同内容，请核对后再保存', ...current, conflicts: result.conflicts}, 409);
      }
      validateState(result.state);
      validateAssignments(result.state, body.operations);
      const now = new Date().toISOString();
      const saved = await DB.prepare(
        'UPDATE workspace_state SET payload = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?'
      ).bind(JSON.stringify(result.state), now, 'main', current.revision).run();
      if (saved.meta?.changes === 1) {
        const revision = current.revision + 1;
        try {
          await DB.prepare('INSERT INTO workspace_changes (id,revision,changed_paths,created_at) VALUES (?,?,?,?)')
            .bind(randomUUID(), revision, JSON.stringify(body.operations.map(op => op.path)), now).run();
        } catch {}
        return json({state: result.state, revision, updatedAt: now});
      }
    }
    return json({error: '多人正在同时更新，请稍后重试'}, 503);
  } catch (error) {
    const status = error && typeof error === 'object' && error.status === 403 ? 403 : 400;
    return json({error: error instanceof Error ? error.message : '保存失败，请稍后重试'}, status);
  }
}
