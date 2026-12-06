import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync} from 'node:fs';
import {dirname} from 'node:path';

const FINANCE_ENTRY_STRUCTURED_COLS = [
  ['customer_id', "TEXT NOT NULL DEFAULT ''"],
  ['entry_date', "TEXT NOT NULL DEFAULT ''"],
  ['entry_month', "TEXT NOT NULL DEFAULT ''"],
  ['renewal_month', "TEXT NOT NULL DEFAULT ''"],
  ['category', "TEXT NOT NULL DEFAULT ''"],
  ['status', "TEXT NOT NULL DEFAULT ''"],
  ['settlement_status', "TEXT NOT NULL DEFAULT ''"],
  ['direction', "TEXT NOT NULL DEFAULT ''"],
  ['deleted_at', "TEXT NOT NULL DEFAULT ''"],
  ['amount_cents', 'INTEGER'],
  ['recharge_cents', 'INTEGER'],
  ['linked_type', "TEXT NOT NULL DEFAULT ''"],
  ['linked_id', "TEXT NOT NULL DEFAULT ''"],
];

export function openDatabase(path){
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  const sql=new DatabaseSync(path);
  sql.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
  const finEntryTable=sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_entries'").get();
  if(finEntryTable){
    const existingEntryCols=new Set(sql.prepare('PRAGMA table_info(finance_entries)').all().map(c=>c.name));
    for(const [colName,colDef] of FINANCE_ENTRY_STRUCTURED_COLS){
      if(!existingEntryCols.has(colName)){
        sql.exec(`ALTER TABLE finance_entries ADD COLUMN ${colName} ${colDef}`);
      }
    }
  }
  const hadScriptsFts=Boolean(sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_scripts_fts'").get());
  sql.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
  if(!hadScriptsFts){
    sql.exec("INSERT INTO workspace_scripts_fts(workspace_scripts_fts) VALUES('rebuild')");
  }
  const needsEntryBackfill=sql.prepare("SELECT 1 FROM finance_entries WHERE status='' AND json_valid(payload) LIMIT 1").get();
  if(needsEntryBackfill){
    sql.exec(`
      UPDATE finance_entries
      SET customer_id = TRIM(COALESCE(json_extract(payload, '$.customerId'), '')),
          entry_date = TRIM(COALESCE(json_extract(payload, '$.date'), '')),
          entry_month = CASE
            WHEN length(TRIM(COALESCE(json_extract(payload, '$.date'), ''))) >= 7
            THEN substr(TRIM(json_extract(payload, '$.date')), 1, 7)
            ELSE ''
          END,
          renewal_month = TRIM(COALESCE(json_extract(payload, '$.renewalMonth'), '')),
          category = TRIM(COALESCE(NULLIF(TRIM(COALESCE(json_extract(payload, '$.category'), '')), ''), COALESCE(json_extract(payload, '$.type'), ''))),
          status = COALESCE(NULLIF(TRIM(COALESCE(json_extract(payload, '$.status'), '')), ''), '待复核'),
          settlement_status = TRIM(COALESCE(json_extract(payload, '$.settlementStatus'), '')),
          direction = TRIM(COALESCE(json_extract(payload, '$.direction'), '')),
          deleted_at = TRIM(COALESCE(json_extract(payload, '$.deletedAt'), '')),
          amount_cents = CASE
            WHEN json_type(payload, '$.amountCents') IN ('integer', 'real')
            THEN CAST(json_extract(payload, '$.amountCents') AS INTEGER)
            ELSE NULL
          END,
          recharge_cents = CASE
            WHEN json_type(payload, '$.rechargeCents') IN ('integer', 'real')
            THEN CAST(json_extract(payload, '$.rechargeCents') AS INTEGER)
            ELSE NULL
          END,
          linked_type = TRIM(COALESCE(json_extract(payload, '$.linkedType'), '')),
          linked_id = TRIM(COALESCE(json_extract(payload, '$.linkedId'), ''))
      WHERE status = '' AND json_valid(payload)
    `);
  }
  const accRow=sql.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='finance_accounts'").get();
  const cols=sql.prepare('PRAGMA table_info(finance_accounts)').all().map(c=>c.name);
  if(accRow&&(!String(accRow.sql).includes("'staff'")||!cols.includes('person_id'))){
    const selectPerson=cols.includes('person_id')?'person_id':"''";
    sql.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;');
    try{
      sql.exec(`CREATE TABLE finance_accounts_migrated (
        username TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('viewer', 'editor', 'staff')),
        password_hash TEXT NOT NULL,
        person_id TEXT NOT NULL DEFAULT ''
      )`);
      sql.exec(`INSERT INTO finance_accounts_migrated(username,name,role,password_hash,person_id)
        SELECT username,name,role,password_hash,${selectPerson} FROM finance_accounts`);
      sql.exec('DROP TABLE finance_accounts');
      sql.exec('ALTER TABLE finance_accounts_migrated RENAME TO finance_accounts');
      sql.exec('COMMIT');
    }catch(err){sql.exec('ROLLBACK');throw err;}
    finally{sql.exec('PRAGMA foreign_keys=ON;');}
  }
  const prodRow=sql.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='workspace_production_logs'").get();
  const prodCols=sql.prepare('PRAGMA table_info(workspace_production_logs)').all().map(c=>c.name);
  if(prodRow&&(!String(prodRow.sql).includes("'文案定稿'")||!prodCols.includes('script_body'))){
    const opt=c=>prodCols.includes(c)?c:"''";
    const optNum=c=>prodCols.includes(c)?c:'0';
    sql.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;');
    try{
      sql.exec(`CREATE TABLE workspace_production_logs_migrated (
        id TEXT PRIMARY KEY,
        work_date TEXT NOT NULL,
        month TEXT NOT NULL,
        editor_id TEXT NOT NULL DEFAULT '',
        client_id TEXT NOT NULL DEFAULT '',
        script_id TEXT NOT NULL DEFAULT '',
        project_name TEXT NOT NULL,
        task_type TEXT NOT NULL,
        quantity REAL NOT NULL,
        weight REAL NOT NULL,
        points REAL NOT NULL,
        counts_delivery INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT '待核对' CHECK (status IN ('文案定稿', '制作中', '待核对', '已确认', '已驳回')),
        note TEXT NOT NULL DEFAULT '',
        review_note TEXT NOT NULL DEFAULT '',
        reviewed_by TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT NOT NULL DEFAULT '',
        source_key TEXT NOT NULL DEFAULT '',
        batch_label TEXT NOT NULL DEFAULT '',
        seq_no INTEGER NOT NULL DEFAULT 0,
        format TEXT NOT NULL DEFAULT '',
        scene TEXT NOT NULL DEFAULT '',
        script_title TEXT NOT NULL DEFAULT '',
        subtitle_text TEXT NOT NULL DEFAULT '',
        script_body TEXT NOT NULL DEFAULT '',
        action_notes TEXT NOT NULL DEFAULT '',
        footage_code TEXT NOT NULL DEFAULT '',
        ref_url TEXT NOT NULL DEFAULT '',
        script_author TEXT NOT NULL DEFAULT '',
        source_mode TEXT NOT NULL DEFAULT 'script',
        deliverable_url TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      sql.exec(`INSERT INTO workspace_production_logs_migrated(
        id,work_date,month,editor_id,client_id,script_id,project_name,task_type,quantity,weight,points,counts_delivery,status,
        note,review_note,reviewed_by,reviewed_at,source_key,batch_label,seq_no,format,scene,script_title,subtitle_text,
        script_body,action_notes,footage_code,ref_url,script_author,source_mode,deliverable_url,created_by,created_at,updated_at
      ) SELECT id,work_date,month,editor_id,client_id,${opt('script_id')},project_name,task_type,quantity,weight,points,counts_delivery,status,
        note,review_note,reviewed_by,reviewed_at,source_key,${opt('batch_label')},${optNum('seq_no')},${opt('format')},${opt('scene')},
        ${opt('script_title')},${opt('subtitle_text')},${opt('script_body')},${opt('action_notes')},${opt('footage_code')},
        ${opt('ref_url')},${opt('script_author')},${prodCols.includes('source_mode')?'source_mode':"'direct'"},${opt('deliverable_url')},
        created_by,created_at,updated_at FROM workspace_production_logs`);
      sql.exec('DROP TABLE workspace_production_logs');
      sql.exec('ALTER TABLE workspace_production_logs_migrated RENAME TO workspace_production_logs');
      sql.exec('CREATE INDEX IF NOT EXISTS idx_prod_logs_month ON workspace_production_logs (month, work_date DESC, created_at DESC)');
      sql.exec('CREATE INDEX IF NOT EXISTS idx_prod_logs_editor_month ON workspace_production_logs (editor_id, month)');
      sql.exec('CREATE INDEX IF NOT EXISTS idx_prod_logs_script ON workspace_production_logs (script_id)');
      sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_prod_logs_source_key ON workspace_production_logs (source_key) WHERE source_key <> ''");
      sql.exec('COMMIT');
    }catch(err){sql.exec('ROLLBACK');throw err;}
    finally{sql.exec('PRAGMA foreign_keys=ON;');}
  } else if (prodRow && !prodCols.includes('script_id')) {
    sql.exec("ALTER TABLE workspace_production_logs ADD COLUMN script_id TEXT NOT NULL DEFAULT ''");
  }
  sql.exec('CREATE INDEX IF NOT EXISTS idx_prod_logs_script ON workspace_production_logs (script_id)');
  const prodColsNow=sql.prepare('PRAGMA table_info(workspace_production_logs)').all().map(c=>c.name);
  if(prodColsNow.length&&!prodColsNow.includes('is_completed')){
    sql.exec('ALTER TABLE workspace_production_logs ADD COLUMN is_completed INTEGER NOT NULL DEFAULT 0');
  }
  const scriptCols=sql.prepare('PRAGMA table_info(workspace_scripts)').all().map(c=>c.name);
  if(scriptCols.length&&!scriptCols.includes('is_edited')){
    sql.exec('ALTER TABLE workspace_scripts ADD COLUMN is_edited INTEGER NOT NULL DEFAULT 0');
  }
  const hvCols=sql.prepare('PRAGMA table_info(workspace_hot_videos)').all().map(c=>c.name);
  if(hvCols.length&&!hvCols.includes('sort_order')){
    sql.exec('ALTER TABLE workspace_hot_videos ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
  }
  sql.exec('CREATE INDEX IF NOT EXISTS idx_hot_videos_active ON workspace_hot_videos (deleted_at, sort_order ASC, created_at DESC)');
  return {
    sql,
    prepare(query){return {bind(...args){return {
      async first(){return sql.prepare(query).get(...args)||null},
      async run(){const result=sql.prepare(query).run(...args);return {meta:{changes:Number(result.changes)}}}
    }}}},
    close(){sql.close()}
  };
}

export function snapshot(DB){
  const row=DB.sql.prepare('SELECT payload, revision, updated_at FROM workspace_state WHERE id=?').get('main');
  if(!row)throw Error('数据库尚未导入正式数据，请先运行 seed.mjs。');
  return {state:JSON.parse(row.payload),revision:row.revision,updatedAt:row.updated_at};
}
