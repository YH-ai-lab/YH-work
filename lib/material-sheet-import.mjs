import {randomUUID} from 'node:crypto';
import {roundPoints} from './commission-service.mjs';
import {inferMaterialTypeConfig, matchClientIdByProject} from './production-service.mjs';
import {mutateWorkspaceSync, readWorkspaceSync} from './state-service.mjs';

const VALID_DATE = /^\d{4}-\d{2}-\d{2}$/;

function clean(v, limit = 300) {
  return String(v ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim().slice(0, limit);
}

function splitEditorBlocks(lines) {
  const splitIdx = lines.findIndex((line, idx) => idx > 0 && line.startsWith('2026-07-27,示例客户M混剪2条'));
  if (splitIdx === -1) {
    return [{editorName: '剪辑师A', longCol: 8, shortCol: 9, lines}];
  }
  return [
    {editorName: '剪辑师A', longCol: 8, shortCol: 9, lines: lines.slice(0, splitIdx)},
    {editorName: '剪辑师B', longCol: 7, shortCol: 8, lines: lines.slice(splitIdx)},
  ];
}

export function parseMaterialSheetCsv(csvText, clients = []) {
  const lines = String(csvText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter(l => l.trim().length > 0);
  const blocks = splitEditorBlocks(lines);
  const rows = [];

  for (const block of blocks) {
    let mode = 'legacy';
    let curDate = '';
    let seqCounter = 0;

    for (const rawLine of block.lines) {
      const cells = rawLine.split(',');
      const c0 = clean(cells[0], 20);

      if (c0 === '日期' && clean(cells[1], 20) === '项目') {
        mode = 'standard';
        continue;
      }

      if (mode === 'legacy') {
        const longHeader = clean(cells[block.longCol], 10);
        const shortHeader = clean(cells[block.shortCol], 10);
        if (c0 === '日期' || longHeader === '长' || shortHeader === '短') continue;
        if (cells.some(c => /\/250|\/200|1\.4\*/.test(String(c || '')))) continue;

        if (VALID_DATE.test(c0)) curDate = c0;
        if (!curDate) continue;

        const descParts = [];
        for (let i = 1; i < block.longCol; i += 1) {
          const val = clean(cells[i], 120);
          if (val) descParts.push(val);
        }
        const desc = descParts.join('；');
        const longQty = Number(clean(cells[block.longCol], 20) || 0);
        const shortQty = Number(clean(cells[block.shortCol], 20) || 0);
        const hasFormulaCol = clean(cells[block.shortCol + 1], 20) !== '';
        if (!desc && hasFormulaCol) continue;

        if (longQty > 0) {
          seqCounter += 1;
          const proj = (desc || '长视频汇总').slice(0, 120);
          const clientId = matchClientIdByProject(proj, clients);
          rows.push({
            editorName: block.editorName,
            workDate: curDate,
            month: curDate.slice(0, 7),
            clientId,
            projectName: proj,
            quantity: longQty,
            taskType: '口播/长视频',
            weight: 1.4,
            points: roundPoints(longQty * 1.4),
            countsDelivery: clientId ? 1 : 0,
            note: '',
            seqNo: seqCounter,
          });
        }
        if (shortQty > 0) {
          seqCounter += 1;
          const proj = (longQty > 0 && desc ? `${desc}（混剪/短）` : (desc || '短视频汇总')).slice(0, 120);
          const clientId = matchClientIdByProject(proj, clients);
          rows.push({
            editorName: block.editorName,
            workDate: curDate,
            month: curDate.slice(0, 7),
            clientId,
            projectName: proj,
            quantity: shortQty,
            taskType: '混剪/短视频',
            weight: 1.0,
            points: roundPoints(shortQty * 1.0),
            countsDelivery: clientId ? 1 : 0,
            note: '',
            seqNo: seqCounter,
          });
        } else if (longQty === 0 && desc) {
          seqCounter += 1;
          rows.push({
            editorName: block.editorName,
            workDate: curDate,
            month: curDate.slice(0, 7),
            clientId: matchClientIdByProject(desc, clients),
            projectName: desc.slice(0, 120),
            quantity: 0,
            taskType: '',
            weight: 0,
            points: 0,
            countsDelivery: 0,
            note: '',
            seqNo: seqCounter,
          });
        }
        continue;
      }

      if (c0 === '日期') continue;
      if (VALID_DATE.test(c0)) curDate = c0;
      if (!curDate) continue;

      const projRaw = clean(cells[1], 120);
      const qtyRaw = clean(cells[2], 40);
      const typeRaw = clean(cells[3], 60);
      const weightRaw = clean(cells[4], 30);
      const extraRaw = clean(cells[5], 80);

      if (!projRaw && !qtyRaw && !typeRaw) continue;

      if (projRaw && qtyRaw && !typeRaw && !/^\d+(?:\.\d+)?(?:\s*(?:组|条|个))?$/.test(qtyRaw)) {
        for (const memoProj of [projRaw, qtyRaw]) {
          seqCounter += 1;
          rows.push({
            editorName: block.editorName,
            workDate: curDate,
            month: curDate.slice(0, 7),
            clientId: matchClientIdByProject(memoProj, clients),
            projectName: memoProj.slice(0, 120),
            quantity: 0,
            taskType: '',
            weight: 0,
            points: 0,
            countsDelivery: 0,
            note: '',
            seqNo: seqCounter,
          });
        }
        continue;
      }

      if (!projRaw) continue;

      const qtyMatch = qtyRaw.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
      const quantity = qtyMatch ? Math.round(Number(qtyMatch[1]) * 100) / 100 : 0;
      const qtyUnit = qtyMatch?.[2] ? qtyMatch[2].trim() : '';

      const inferred = inferMaterialTypeConfig(typeRaw, projRaw);
      let weight = 0;
      if (weightRaw !== '' && Number.isFinite(Number(weightRaw))) {
        weight = Math.round(Number(weightRaw) * 1000) / 1000;
      } else if (extraRaw === '0') {
        weight = 0;
      } else if (quantity > 0 && typeRaw) {
        weight = inferred.weight;
      }

      const points = roundPoints(quantity * weight);
      const clientId = matchClientIdByProject(projRaw, clients);
      const countsDelivery = (quantity > 0 && weight > 0 && clientId) ? inferred.countsDelivery : 0;

      const notes = [];
      if (qtyUnit) notes.push(`单位：${qtyUnit}`);
      if (extraRaw && !Number.isFinite(Number(extraRaw))) notes.push(extraRaw);

      seqCounter += 1;
      rows.push({
        editorName: block.editorName,
        workDate: curDate,
        month: curDate.slice(0, 7),
        clientId,
        projectName: projRaw,
        quantity,
        taskType: typeRaw,
        weight,
        points,
        countsDelivery,
        note: notes.join(' · ').slice(0, 300),
        seqNo: seqCounter,
      });
    }
  }

  return rows;
}

export function replaceAllMaterialLogs(DB, csvText) {
  const sql = DB.sql;
  const ws = readWorkspaceSync(DB);
  if (!ws) throw Error('工作台状态未初始化');
  const initialClients = ws.state.clients || [];

  const parsed = parseMaterialSheetCsv(csvText, initialClients);
  const now = new Date().toISOString();

  sql.exec('BEGIN IMMEDIATE');
  try {
    const oldRows = sql.prepare("SELECT client_id, month, quantity FROM workspace_production_logs WHERE status='已确认' AND counts_delivery=1 AND client_id<>''").all();
    const deltas = new Map();
    for (const r of oldRows) {
      const k = `${r.client_id}:${r.month}`;
      deltas.set(k, (deltas.get(k) || 0) - Number(r.quantity || 0));
    }

    sql.prepare('DELETE FROM workspace_production_logs').run();

    const ins = sql.prepare(
      `INSERT INTO workspace_production_logs(
        id,work_date,month,editor_id,client_id,script_id,project_name,task_type,quantity,weight,points,counts_delivery,status,
        note,source_key,seq_no,source_mode,created_by,created_at,updated_at
      ) VALUES(?,?,?,?,?,'',?,?,?,?,?,?,'已确认',?,?,?,'sheet','Excel导入',?,?)`
    );

    const summary = {};
    mutateWorkspaceSync(DB, st => {
      st.people ??= [];
      st.clients ??= [];
      st.periods ??= {};
      const peopleByName = new Map(st.people.filter(p => p && !p.deletedAt).map(p => [p.name.trim(), p]));
      const changedPaths = [];
      const ensureEditor = name => {
        let p = peopleByName.get(name);
        if (!p) {
          p = {id: randomUUID(), name, role: '剪辑'};
          st.people.push(p);
          peopleByName.set(name, p);
          changedPaths.push(['people', p.id]);
        }
        return p.id;
      };

      for (const r of parsed) {
        const editorId = ensureEditor(r.editorName);
        const id = randomUUID();
        ins.run(
          id, r.workDate, r.month, editorId, r.clientId || '',
          r.projectName, r.taskType, r.quantity, r.weight, r.points, r.countsDelivery,
          r.note || '', `sheet-2026:${r.editorName}:${r.seqNo}`, r.seqNo, now, now
        );
        if (r.countsDelivery === 1 && r.clientId && r.quantity > 0) {
          const k = `${r.clientId}:${r.month}`;
          deltas.set(k, (deltas.get(k) || 0) + r.quantity);
        }
        summary[r.editorName] ??= {};
        summary[r.editorName][r.month] = roundPoints((summary[r.editorName][r.month] || 0) + r.points);
      }

      for (const [key, delta] of deltas.entries()) {
        if (!delta) continue;
        const [cid] = key.split(':');
        const c = st.clients.find(x => x.id === cid && !x.deletedAt);
        if (!c) continue;
        const p = st.periods[key] || {
          fee: Number(c.price || 0),
          received: 0,
          recharge: 0,
          spend: 0,
          inquiries: 0,
          leads: 0,
          renewal: '待沟通',
          note: '',
          hasReport: false,
          deliveredCount: 0,
          tasks: ['剧本', '拍摄', '剪辑', '发布', '投放'].map(() => ({owner: '', status: '进行中'})),
        };
        if (!Array.isArray(p.tasks) || p.tasks.length !== 5) {
          p.tasks = ['剧本', '拍摄', '剪辑', '发布', '投放'].map(() => ({owner: '', status: '进行中'}));
        }
        p.deliveredCount = Math.max(0, Math.round(Number(p.deliveredCount || 0) + delta));
        st.periods[key] = p;
        changedPaths.push(['periods', key, 'deliveredCount']);
      }
      return {changedPaths};
    });

    sql.exec('COMMIT');
    return {inserted: parsed.length, summary};
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }
}
