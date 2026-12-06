CREATE TABLE IF NOT EXISTS `workspace_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`changed_paths` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `workspace_state` (
	`id` text PRIMARY KEY NOT NULL,
	`payload` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_accounts (
  username TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'editor', 'staff')),
  password_hash TEXT NOT NULL,
  person_id TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS finance_sessions (
  token_hash TEXT PRIMARY KEY,
  username TEXT NOT NULL REFERENCES finance_accounts(username) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_imports (
  id TEXT PRIMARY KEY,
  imported_at TEXT NOT NULL,
  row_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_entries (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  customer_id TEXT NOT NULL DEFAULT '',
  entry_date TEXT NOT NULL DEFAULT '',
  entry_month TEXT NOT NULL DEFAULT '',
  renewal_month TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  settlement_status TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL DEFAULT '',
  deleted_at TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER,
  recharge_cents INTEGER,
  linked_type TEXT NOT NULL DEFAULT '',
  linked_id TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_finance_entries_customer ON finance_entries (customer_id, status, deleted_at, entry_month);
CREATE INDEX IF NOT EXISTS idx_finance_entries_month ON finance_entries (entry_month, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_finance_entries_renewal_month ON finance_entries (renewal_month, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_finance_entries_spend_window ON finance_entries (customer_id, category, status, deleted_at, entry_date);
CREATE INDEX IF NOT EXISTS idx_finance_entries_linked ON finance_entries (linked_type, linked_id) WHERE linked_type <> '';

CREATE TRIGGER IF NOT EXISTS trg_finance_entries_ai
AFTER INSERT ON finance_entries
WHEN json_valid(NEW.payload)
BEGIN
  UPDATE finance_entries
  SET customer_id = TRIM(COALESCE(json_extract(NEW.payload, '$.customerId'), '')),
      entry_date = TRIM(COALESCE(json_extract(NEW.payload, '$.date'), '')),
      entry_month = CASE
        WHEN length(TRIM(COALESCE(json_extract(NEW.payload, '$.date'), ''))) >= 7
        THEN substr(TRIM(json_extract(NEW.payload, '$.date')), 1, 7)
        ELSE ''
      END,
      renewal_month = TRIM(COALESCE(json_extract(NEW.payload, '$.renewalMonth'), '')),
      category = TRIM(COALESCE(NULLIF(TRIM(COALESCE(json_extract(NEW.payload, '$.category'), '')), ''), COALESCE(json_extract(NEW.payload, '$.type'), ''))),
      status = COALESCE(NULLIF(TRIM(COALESCE(json_extract(NEW.payload, '$.status'), '')), ''), '待复核'),
      settlement_status = TRIM(COALESCE(json_extract(NEW.payload, '$.settlementStatus'), '')),
      direction = TRIM(COALESCE(json_extract(NEW.payload, '$.direction'), '')),
      deleted_at = TRIM(COALESCE(json_extract(NEW.payload, '$.deletedAt'), '')),
      amount_cents = CASE
        WHEN json_type(NEW.payload, '$.amountCents') IN ('integer', 'real')
        THEN CAST(json_extract(NEW.payload, '$.amountCents') AS INTEGER)
        ELSE NULL
      END,
      recharge_cents = CASE
        WHEN json_type(NEW.payload, '$.rechargeCents') IN ('integer', 'real')
        THEN CAST(json_extract(NEW.payload, '$.rechargeCents') AS INTEGER)
        ELSE NULL
      END,
      linked_type = TRIM(COALESCE(json_extract(NEW.payload, '$.linkedType'), '')),
      linked_id = TRIM(COALESCE(json_extract(NEW.payload, '$.linkedId'), ''))
  WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_finance_entries_au
AFTER UPDATE OF payload ON finance_entries
WHEN json_valid(NEW.payload)
BEGIN
  UPDATE finance_entries
  SET customer_id = TRIM(COALESCE(json_extract(NEW.payload, '$.customerId'), '')),
      entry_date = TRIM(COALESCE(json_extract(NEW.payload, '$.date'), '')),
      entry_month = CASE
        WHEN length(TRIM(COALESCE(json_extract(NEW.payload, '$.date'), ''))) >= 7
        THEN substr(TRIM(json_extract(NEW.payload, '$.date')), 1, 7)
        ELSE ''
      END,
      renewal_month = TRIM(COALESCE(json_extract(NEW.payload, '$.renewalMonth'), '')),
      category = TRIM(COALESCE(NULLIF(TRIM(COALESCE(json_extract(NEW.payload, '$.category'), '')), ''), COALESCE(json_extract(NEW.payload, '$.type'), ''))),
      status = COALESCE(NULLIF(TRIM(COALESCE(json_extract(NEW.payload, '$.status'), '')), ''), '待复核'),
      settlement_status = TRIM(COALESCE(json_extract(NEW.payload, '$.settlementStatus'), '')),
      direction = TRIM(COALESCE(json_extract(NEW.payload, '$.direction'), '')),
      deleted_at = TRIM(COALESCE(json_extract(NEW.payload, '$.deletedAt'), '')),
      amount_cents = CASE
        WHEN json_type(NEW.payload, '$.amountCents') IN ('integer', 'real')
        THEN CAST(json_extract(NEW.payload, '$.amountCents') AS INTEGER)
        ELSE NULL
      END,
      recharge_cents = CASE
        WHEN json_type(NEW.payload, '$.rechargeCents') IN ('integer', 'real')
        THEN CAST(json_extract(NEW.payload, '$.rechargeCents') AS INTEGER)
        ELSE NULL
      END,
      linked_type = TRIM(COALESCE(json_extract(NEW.payload, '$.linkedType'), '')),
      linked_id = TRIM(COALESCE(json_extract(NEW.payload, '$.linkedId'), ''))
  WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS finance_audit_logs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  actor_username TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL DEFAULT '',
  target_summary TEXT NOT NULL DEFAULT '',
  changes_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_finance_audit_created ON finance_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_audit_target ON finance_audit_logs (target_id);

CREATE TABLE IF NOT EXISTS finance_fixed_templates (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_fixed_expenses (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_reimbursements (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_custom_categories (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('fixed', 'reimbursement')),
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  UNIQUE(kind, name)
);

CREATE TABLE IF NOT EXISTS workspace_flowers (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  month TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  retracted_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_workspace_flowers_month ON workspace_flowers (month, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workspace_flowers_sender_day ON workspace_flowers (from_id, day);
CREATE INDEX IF NOT EXISTS idx_workspace_flowers_recipient ON workspace_flowers (to_id, month, created_at DESC);

CREATE TABLE IF NOT EXISTS workspace_celebrations (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  month TEXT NOT NULL,
  client_id TEXT NOT NULL DEFAULT '',
  client_name TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workspace_celebrations_created ON workspace_celebrations (created_at DESC);

CREATE TABLE IF NOT EXISTS workspace_claps (
  celebration_id TEXT NOT NULL REFERENCES workspace_celebrations(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (celebration_id, actor_id)
);

CREATE TABLE IF NOT EXISTS sales_deals (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  client_name TEXT NOT NULL,
  sales_id TEXT NOT NULL,
  ops_id TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '本地推',
  package_type TEXT NOT NULL DEFAULT '自定义',
  is_rebate INTEGER NOT NULL DEFAULT 0,
  platform_rebate_rate REAL NOT NULL DEFAULT 12,
  pass_through_rate REAL NOT NULL DEFAULT 0,
  contract_fee_cents INTEGER NOT NULL DEFAULT 0,
  first_payment_cents INTEGER NOT NULL DEFAULT 0,
  deal_date TEXT NOT NULL,
  deal_month TEXT NOT NULL,
  launch_date TEXT NOT NULL DEFAULT '',
  verify_status TEXT NOT NULL DEFAULT '待财务核实' CHECK (verify_status IN ('待财务核实', '已核实', '已驳回')),
  verified_at TEXT NOT NULL DEFAULT '',
  verified_by TEXT NOT NULL DEFAULT '',
  verified_fee_cents INTEGER NOT NULL DEFAULT 0,
  linked_entry_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sales_deals_month ON sales_deals (deal_month, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_deals_sales_month ON sales_deals (sales_id, deal_month);

CREATE TABLE IF NOT EXISTS finance_commission_rules (
  effective_month TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_commission_cycles (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  cycle_index INTEGER NOT NULL,
  launch_date TEXT NOT NULL DEFAULT '',
  maturity_date TEXT NOT NULL DEFAULT '',
  settle_month TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '本地推',
  package_type TEXT NOT NULL DEFAULT '自定义',
  is_rebate INTEGER NOT NULL DEFAULT 0,
  platform_rebate_rate REAL NOT NULL DEFAULT 12,
  pass_through_rate REAL NOT NULL DEFAULT 0,
  sales_id TEXT NOT NULL DEFAULT '',
  ops_id TEXT NOT NULL DEFAULT '',
  sales_splits_json TEXT NOT NULL DEFAULT '[]',
  ops_splits_json TEXT NOT NULL DEFAULT '[]',
  service_fee_cents INTEGER NOT NULL DEFAULT 0,
  cost_override_cents INTEGER,
  has_actor INTEGER NOT NULL DEFAULT 0,
  ad_spend_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '待上线' CHECK (status IN ('待上线', '执行中', '待核算', '已核算', '已退单')),
  linked_entry_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  UNIQUE(client_id, cycle_index)
);

CREATE INDEX IF NOT EXISTS idx_commission_cycles_month ON finance_commission_cycles (settle_month, status);
CREATE INDEX IF NOT EXISTS idx_commission_cycles_client ON finance_commission_cycles (client_id);

CREATE TABLE IF NOT EXISTS finance_commission_adjustments (
  id TEXT PRIMARY KEY,
  month TEXT NOT NULL,
  person_id TEXT NOT NULL,
  role_type TEXT NOT NULL DEFAULT 'other',
  kind TEXT NOT NULL CHECK (kind IN ('allowance', 'bonus', 'deduction', 'clawback')),
  amount_cents INTEGER NOT NULL,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  linked_cycle_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_commission_adj_month ON finance_commission_adjustments (month, person_id);

CREATE TABLE IF NOT EXISTS finance_commission_locks (
  month TEXT PRIMARY KEY,
  locked_at TEXT NOT NULL,
  locked_by TEXT NOT NULL,
  snapshot_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_praise_rewards (
  month TEXT NOT NULL,
  person_id TEXT NOT NULL,
  redeemed_meals INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (month, person_id)
);

CREATE TABLE IF NOT EXISTS workspace_flower_comments (
  id TEXT PRIMARY KEY,
  flower_id TEXT NOT NULL REFERENCES workspace_flowers(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  image_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  deleted_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_workspace_flower_comments_flower ON workspace_flower_comments (flower_id, created_at ASC);

CREATE TABLE IF NOT EXISTS workspace_scripts (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL DEFAULT '',
  project_name TEXT NOT NULL DEFAULT '',
  cycle_no INTEGER NOT NULL DEFAULT 1,
  batch_label TEXT NOT NULL DEFAULT '',
  seq_no INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  task_type TEXT NOT NULL DEFAULT '真人口播',
  tags TEXT NOT NULL DEFAULT '',
  shoot_status TEXT NOT NULL DEFAULT '待拍' CHECK (shoot_status IN ('待拍', '已拍', '无需拍摄')),
  footage_code TEXT NOT NULL DEFAULT '',
  subtitle_text TEXT NOT NULL DEFAULT '',
  script_body TEXT NOT NULL DEFAULT '',
  action_notes TEXT NOT NULL DEFAULT '',
  is_hot INTEGER NOT NULL DEFAULT 0,
  is_edited INTEGER NOT NULL DEFAULT 0,
  hot_url TEXT NOT NULL DEFAULT '',
  disabled INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workspace_scripts_client ON workspace_scripts (client_id, cycle_no, seq_no ASC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workspace_scripts_hot ON workspace_scripts (is_hot, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS workspace_scripts_fts USING fts5(
  project_name, title, tags, subtitle_text, script_body, action_notes, footage_code,
  content='workspace_scripts', content_rowid='rowid', tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS trg_workspace_scripts_fts_ai AFTER INSERT ON workspace_scripts BEGIN
  INSERT INTO workspace_scripts_fts(rowid, project_name, title, tags, subtitle_text, script_body, action_notes, footage_code)
  VALUES (new.rowid, new.project_name, new.title, new.tags, new.subtitle_text, new.script_body, new.action_notes, new.footage_code);
END;

CREATE TRIGGER IF NOT EXISTS trg_workspace_scripts_fts_ad AFTER DELETE ON workspace_scripts BEGIN
  INSERT INTO workspace_scripts_fts(workspace_scripts_fts, rowid, project_name, title, tags, subtitle_text, script_body, action_notes, footage_code)
  VALUES ('delete', old.rowid, old.project_name, old.title, old.tags, old.subtitle_text, old.script_body, old.action_notes, old.footage_code);
END;

CREATE TRIGGER IF NOT EXISTS trg_workspace_scripts_fts_au AFTER UPDATE ON workspace_scripts BEGIN
  INSERT INTO workspace_scripts_fts(workspace_scripts_fts, rowid, project_name, title, tags, subtitle_text, script_body, action_notes, footage_code)
  VALUES ('delete', old.rowid, old.project_name, old.title, old.tags, old.subtitle_text, old.script_body, old.action_notes, old.footage_code);
  INSERT INTO workspace_scripts_fts(rowid, project_name, title, tags, subtitle_text, script_body, action_notes, footage_code)
  VALUES (new.rowid, new.project_name, new.title, new.tags, new.subtitle_text, new.script_body, new.action_notes, new.footage_code);
END;

CREATE TABLE IF NOT EXISTS workspace_production_logs (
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
  is_completed INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_prod_logs_month ON workspace_production_logs (month, work_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prod_logs_editor_month ON workspace_production_logs (editor_id, month);
CREATE UNIQUE INDEX IF NOT EXISTS idx_prod_logs_source_key ON workspace_production_logs (source_key) WHERE source_key <> '';

CREATE TABLE IF NOT EXISTS workspace_attendance (
  id TEXT PRIMARY KEY,
  work_date TEXT NOT NULL,
  month TEXT NOT NULL,
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('事假', '病假', '调休', '外出', '其他扣款')),
  slot TEXT NOT NULL DEFAULT '全天' CHECK (slot IN ('全天', '上午', '下午')),
  days REAL NOT NULL DEFAULT 1,
  deduct_override_cents INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  deleted_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_workspace_attendance_month ON workspace_attendance (month, work_date ASC);
CREATE INDEX IF NOT EXISTS idx_workspace_attendance_person_month ON workspace_attendance (person_id, month);

CREATE TABLE IF NOT EXISTS workspace_notifications (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL DEFAULT '',
  recipient_key TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('praise', 'client', 'review', 'due', 'announce')),
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'ok', 'warn', 'urgent')),
  actor_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  client_id TEXT NOT NULL DEFAULT '',
  client_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  source_ref TEXT NOT NULL DEFAULT '',
  read_at TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON workspace_notifications (recipient_key, revoked_at, read_at, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe ON workspace_notifications (recipient_key, dedupe_key) WHERE dedupe_key <> '' AND revoked_at = '';
CREATE INDEX IF NOT EXISTS idx_notifications_source_ref ON workspace_notifications (source_ref) WHERE source_ref <> '';

CREATE TABLE IF NOT EXISTS workspace_hot_videos (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL DEFAULT '',
  client_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  video_url TEXT NOT NULL,
  url_norm TEXT NOT NULL DEFAULT '',
  industry TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL DEFAULT '',
  video_type TEXT NOT NULL DEFAULT '',
  perf_tags TEXT NOT NULL DEFAULT '[]',
  custom_tags TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_hot_videos_active ON workspace_hot_videos (deleted_at, sort_order ASC, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hot_videos_url_norm ON workspace_hot_videos (url_norm) WHERE deleted_at = '' AND url_norm <> '';

CREATE TABLE IF NOT EXISTS workspace_script_folders (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_script_folders_client ON workspace_script_folders (client_id) WHERE client_id <> '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_script_folders_name ON workspace_script_folders (name) WHERE client_id = '' AND hidden = 0;



