import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const SSH_BIN = process.env.YHW_SSH_BIN || (process.platform === 'win32' ? 'C:\\Windows\\System32\\OpenSSH\\ssh.exe' : 'ssh');
const SSH_TARGET = process.env.YHW_SSH_TARGET || '';
const SSH_KEY = process.env.YHW_SSH_KEY || '';
const LOCAL_DIR = process.env.YHW_LOCAL_BACKUP_DIR || join(homedir(), 'Backups', 'yh-work');
const KEEP_DAYS = Math.max(1, Number(process.env.YHW_LOCAL_KEEP_DAYS || 14));
const REMOTE_NODE = process.env.YHW_REMOTE_NODE || '/usr/bin/node';
const REMOTE_DB = process.env.YHW_REMOTE_DB || '/var/lib/yh-work/workspace.db';
const REMOTE_BACKUP_DIR = process.env.YHW_REMOTE_BACKUP_DIR || '/var/lib/yh-work/backups';
const REMOTE_DATA_DIR = process.env.YHW_REMOTE_DATA_DIR || '/var/lib/yh-work';

if (!SSH_TARGET || !SSH_KEY) {
  console.error('Usage: set YHW_SSH_TARGET (e.g. ubuntu@your-server) and YHW_SSH_KEY (path to SSH private key) before running.');
  process.exit(1);
}

const now = new Date();
const today = now.toISOString().slice(0, 10);
mkdirSync(LOCAL_DIR, { recursive: true, mode: 0o700 });

const sshBase = ['-i', SSH_KEY, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', SSH_TARGET];

// 1. Stream full SQLite snapshot (reuse today's full backup if present, otherwise atomic VACUUM INTO /tmp)
const localDbPath = join(LOCAL_DIR, `full-${today}.db`);
const remoteDbCmd = [
  'set -e',
  `TODAY_BAK="${REMOTE_BACKUP_DIR}/full-${today}.db"`,
  'if sudo test -f "$TODAY_BAK"; then',
  '  sudo cat "$TODAY_BAK"',
  'else',
  '  TMP_DB="/tmp/yhw-offhost-$$.db"',
  '  trap \'sudo rm -f "$TMP_DB"\' EXIT',
  `  sudo ${REMOTE_NODE} -e "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync('${REMOTE_DB}',{readOnly:true}); db.exec(\\"VACUUM INTO '$TMP_DB'\\"); db.close();"`,
  '  sudo cat "$TMP_DB"',
  'fi',
].join('\n');

const dbRes = spawnSync(SSH_BIN, [...sshBase, 'bash -s'], {
  input: remoteDbCmd + '\n',
  maxBuffer: 256 * 1024 * 1024,
  timeout: 120000,
});
if (dbRes.status !== 0 || !dbRes.stdout?.length) {
  console.error('Off-host SQLite pull failed:', dbRes.stderr?.toString('utf8') || `exit=${dbRes.status}`);
  process.exit(dbRes.status || 1);
}
writeFileSync(localDbPath, dbRes.stdout, { mode: 0o600 });
try { chmodSync(localDbPath, 0o600); } catch {}

// Verify SQLite integrity locally
const verifyDb = new DatabaseSync(localDbPath, { readOnly: true });
let checkResult = '';
try {
  const row = verifyDb.prepare('PRAGMA quick_check').get();
  checkResult = Object.values(row || {})[0] || '';
} finally {
  verifyDb.close();
}
if (checkResult !== 'ok') {
  console.error('SQLite quick_check FAILED:', checkResult);
  process.exit(2);
}
console.log(`Off-host DB verified OK (${(dbRes.stdout.length / 1024 / 1024).toFixed(2)} MB): ${localDbPath}`);

// 2. Pull attachments archive (images + finance-attachments if present) once per day
const localAttachPath = join(LOCAL_DIR, `attachments-${today}.tar.gz`);
if (!existsSync(localAttachPath)) {
  const remoteTarCmd = [
    'set -e',
    'TARGETS=""',
    `sudo test -d "${REMOTE_DATA_DIR}/images" && TARGETS="$TARGETS images"`,
    `sudo test -d "${REMOTE_DATA_DIR}/finance-attachments" && TARGETS="$TARGETS finance-attachments"`,
    `if [ -n "$TARGETS" ]; then sudo tar -C "${REMOTE_DATA_DIR}" -czf - $TARGETS; fi`,
  ].join('\n');
  const tarRes = spawnSync(SSH_BIN, [...sshBase, 'bash -s'], {
    input: remoteTarCmd + '\n',
    maxBuffer: 512 * 1024 * 1024,
    timeout: 180000,
  });
  if (tarRes.status !== 0) {
    console.error('Off-host attachments pull failed:', tarRes.stderr?.toString('utf8') || `exit=${tarRes.status}`);
    process.exit(tarRes.status || 1);
  }
  if (tarRes.stdout?.length) {
    writeFileSync(localAttachPath, tarRes.stdout, { mode: 0o600 });
    try { chmodSync(localAttachPath, 0o600); } catch {}
    console.log(`Off-host attachments archived (${(tarRes.stdout.length / 1024 / 1024).toFixed(2)} MB): ${localAttachPath}`);
  } else {
    console.log('No attachment directories found on server.');
  }
} else {
  console.log(`Attachments archive already exists for today: ${localAttachPath}`);
}

// 3. Rotate local backups older than KEEP_DAYS
const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - KEEP_DAYS)).toISOString().slice(0, 10);
let pruned = 0;
for (const name of readdirSync(LOCAL_DIR)) {
  const m = /^(?:full|attachments)-(\d{4}-\d{2}-\d{2})\.(?:db|tar\.gz)$/.exec(name);
  if (m && m[1] < cutoff) {
    rmSync(join(LOCAL_DIR, name), { force: true });
    pruned += 1;
  }
}
console.log(`Off-host backup complete (keepDays=${KEEP_DAYS}, pruned=${pruned}).`);
