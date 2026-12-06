import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openDatabase, snapshot} from '../database.mjs';

export function cleanupZeroFeeDeals(DB, {apply = false} = {}) {
  const sql = DB.sql;
  const {state} = snapshot(DB);
  const clientMap = new Map((state.clients || []).map(c => [c.id, c]));
  const pendingDeals = sql.prepare("SELECT * FROM sales_deals WHERE verify_status='待财务核实'").all();
  const targets = pendingDeals.filter(d => {
    const c = clientMap.get(d.client_id);
    const fee = Math.max(Number(d.contract_fee_cents || 0), Number(d.first_payment_cents || 0));
    const isZeroClient = c && ((c.price !== undefined && Number(c.price) === 0) || c.packageType === '纯返点投放');
    return fee === 0 && (Number(d.is_rebate) === 1 || isZeroClient || !c);
  });

  if (!apply) {
    return {
      apply: false,
      matchedCount: targets.length,
      targets: targets.map(d => ({id: d.id, clientId: d.client_id, clientName: d.client_name, dealDate: d.deal_date})),
    };
  }

  const now = new Date().toISOString();
  sql.exec('BEGIN IMMEDIATE');
  try {
    for (const d of targets) {
      sql.prepare("UPDATE sales_deals SET verify_status='已驳回', verified_at=?, verified_by=?, note=?, updated_at=? WHERE id=?")
        .run(now, '系统清理', '0元/纯返点客户不计入销售新单', now, d.id);
      if (d.linked_entry_id) {
        const entry = sql.prepare('SELECT payload FROM finance_entries WHERE id=?').get(d.linked_entry_id);
        if (entry) {
          const payload = JSON.parse(entry.payload);
          if (payload.status === '待复核') {
            payload.status = '已作废';
            payload.note = `${payload.note || ''}（0元/纯返点自动清理）`;
            sql.prepare('UPDATE finance_entries SET payload=?, updated_at=?, updated_by=? WHERE id=?')
              .run(JSON.stringify(payload), now, '系统清理', d.linked_entry_id);
          }
        }
      }
      sql.prepare("UPDATE finance_commission_cycles SET is_rebate=1, package_type='纯返点投放', status='已退单', updated_at=?, updated_by=? WHERE client_id=? AND status IN ('待上线', '执行中', '待核算')")
        .run(now, '系统清理', d.client_id);
    }
    sql.exec('COMMIT');
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }

  return {
    apply: true,
    cleanedCount: targets.length,
    targets: targets.map(d => ({id: d.id, clientId: d.client_id, clientName: d.client_name})),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const idx = args.indexOf('--db');
  const dbPath = resolve((idx >= 0 ? args[idx + 1] : '') || process.env.DB_PATH || 'data/workspace.db');
  const apply = args.includes('--apply');
  const DB = openDatabase(dbPath);
  try {
    console.log(JSON.stringify(cleanupZeroFeeDeals(DB, {apply}), null, 2));
  } finally {
    DB.close();
  }
}
