import http from 'node:http';
import https from 'node:https';
import { readFileSync, existsSync, mkdirSync, statSync, createReadStream, chmodSync } from 'node:fs';
import { join, extname, resolve, dirname, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash, createHmac, createCipheriv, createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { atomicWriteFile, validBase64 } from './scripts/backup-safety.mjs';
import { verificationMinimum } from './public/verification-policy.js';
import { isDateMarkAvatar } from './public/date-marks-domain.js';
import { reviewQuestions, reviewDisabledFields } from './public/review-schema.js';
import { normalizeReviewMetricIds } from './public/review-metrics.js';
import { normalizeBackupSchedule, backupScheduleDue, backupHistoryCutoff } from './public/backup-schedule.js';
import { createFinanceLedger,normalizeFinanceDraft,financeDraftPending } from './finance-ledger.mjs';
import { createFinanceReceipts,isR2ReceiptStorage } from './finance-receipts.mjs';

process.umask(0o077);
const PORT = Number(process.env.SHENDU_PORT || 3000);
const DATA_DIR = resolve(process.env.SHENDU_DATA_DIR || './data');
const PUBLIC_DIR = resolve('./public');
const COOKIE_SECURE = process.env.SHENDU_SECURE_COOKIE === 'true';
// Forwarded addresses are trustworthy only behind an explicitly protected proxy.
const TRUST_PROXY = process.env.SHENDU_TRUST_PROXY === 'true';
const MASTER_KEY_PATH = resolve(process.env.SHENDU_MASTER_KEY_PATH || join(DATA_DIR, 'backup-master.key'));
const DATABASE_PATH = join(DATA_DIR, 'shendu.db');
mkdirSync(DATA_DIR, { recursive: true });
let masterKey = null;
let masterKeyError = null;

const db = new DatabaseSync(DATABASE_PATH);
for (const file of [DATABASE_PATH,`${DATABASE_PATH}-wal`,`${DATABASE_PATH}-shm`]) try { if(existsSync(file))chmodSync(file,0o600); } catch {}
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('superadmin','admin','member')),
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
    session_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_version INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS user_settings (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(user_id,key)
  );
  CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    period TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    data TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','completed','verified')),
    version INTEGER NOT NULL DEFAULT 1,
    verification TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    verified_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_records_user_period ON records(user_id,type,period);
  CREATE INDEX IF NOT EXISTS idx_records_user_status ON records(user_id,status);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_records_unique_period ON records(user_id,type,period) WHERE type!='decision';
  CREATE TABLE IF NOT EXISTS backup_targets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('webdav','s3')),
    encrypted_config TEXT NOT NULL,
    schedule TEXT NOT NULL DEFAULT 'manual' CHECK(schedule IN ('manual','daily','weekly')),
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at TEXT,
    last_success_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS backup_runs (
    id TEXT PRIMARY KEY,
    target_id TEXT NOT NULL REFERENCES backup_targets(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_backup_runs_user ON backup_runs(user_id,created_at DESC);
  CREATE TABLE IF NOT EXISTS activity_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    record_type TEXT,
    period TEXT,
    target_kind TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_activity_user_time ON activity_events(user_id,created_at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS idx_activity_time ON activity_events(created_at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS idx_activity_restore ON activity_events(action,user_id) WHERE action IN ('data_imported','site_imported');
  INSERT OR IGNORE INTO schema_meta(key,value) VALUES ('schema_version','9');
  INSERT OR IGNORE INTO schema_meta(key,value) VALUES ('public_registration','true');
`);

// Additive migration keeps existing credentials and backup data untouched.
function migrateBackupSchedules(){
  const columns=table=>new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column=>column.name));
  const targets=columns('backup_targets'),runs=columns('backup_runs');
  db.exec('BEGIN IMMEDIATE');
  try{
    for(const [name,definition] of [['schedule_time',"TEXT NOT NULL DEFAULT '02:00'"],['schedule_weekday','INTEGER NOT NULL DEFAULT 1'],['schedule_anchor_at','TEXT'],['last_scheduled_slot','TEXT'],['schedule_claim_token','TEXT'],['schedule_claim_until','TEXT']])if(!targets.has(name))db.exec(`ALTER TABLE backup_targets ADD COLUMN ${name} ${definition}`);
    for(const [name,definition] of [['operation',"TEXT NOT NULL DEFAULT 'legacy'"],['target_name',"TEXT NOT NULL DEFAULT ''"],['target_kind',"TEXT NOT NULL DEFAULT ''"],['trigger_kind',"TEXT NOT NULL DEFAULT 'unknown'"]])if(!runs.has(name))db.exec(`ALTER TABLE backup_runs ADD COLUMN ${name} ${definition}`);
    db.prepare(`UPDATE backup_targets SET schedule_anchor_at=? WHERE schedule_anchor_at IS NULL`).run(new Date().toISOString());
    // Old test failures were not distinguished from failed backups. Only migrate
    // outcomes known to represent real backups; do not invent their provenance.
    db.exec(`UPDATE backup_runs SET operation='backup',trigger_kind=CASE WHEN message='定时备份成功' THEN 'scheduled' ELSE 'manual' END WHERE operation='legacy' AND message IN ('备份成功','定时备份成功')`);
    // Names may already be encrypted for a different field. Fill missing names
    // in migrateSensitiveData only after the stored key has been validated.
    db.exec(`UPDATE backup_runs SET target_kind=COALESCE((SELECT kind FROM backup_targets WHERE id=target_id),'') WHERE target_kind=''`);
    // Older connection tests overwrote the target's backup dates. Repair only
    // timestamps positively identified as tests; ambiguous failures stay unknown.
    db.exec(`UPDATE backup_targets SET last_success_at=(SELECT MAX(created_at) FROM backup_runs WHERE target_id=backup_targets.id AND operation='backup' AND status='success') WHERE EXISTS(SELECT 1 FROM backup_runs WHERE target_id=backup_targets.id AND operation='legacy' AND message='连接测试成功' AND created_at=backup_targets.last_success_at) AND NOT EXISTS(SELECT 1 FROM backup_runs WHERE target_id=backup_targets.id AND operation='backup' AND status='success' AND created_at=backup_targets.last_success_at)`);
    db.exec(`UPDATE backup_targets SET last_run_at=(SELECT MAX(created_at) FROM backup_runs WHERE target_id=backup_targets.id AND operation='backup' AND status IN ('success','error')),last_error=(SELECT CASE WHEN status='error' THEN message ELSE NULL END FROM backup_runs WHERE target_id=backup_targets.id AND operation='backup' AND status IN ('success','error') ORDER BY created_at DESC,id DESC LIMIT 1) WHERE EXISTS(SELECT 1 FROM backup_runs WHERE target_id=backup_targets.id AND operation='legacy' AND message='连接测试成功' AND created_at=backup_targets.last_run_at) AND NOT EXISTS(SELECT 1 FROM backup_runs WHERE target_id=backup_targets.id AND operation='backup' AND created_at=backup_targets.last_run_at)`);
    db.exec('COMMIT');
  }catch(error){try{db.exec('ROLLBACK')}catch{}throw error}
}
migrateBackupSchedules();

const DATA_ENVELOPE_PREFIX = 'sd1.';
const dataScope = (...parts) => parts.join(':');
const isEncryptedData = value => typeof value === 'string' && value.startsWith(DATA_ENVELOPE_PREFIX);
const encryptDataWithKey = (value, key, scope) => {
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`shendu:data:v1:${scope}`));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return `${DATA_ENVELOPE_PREFIX}${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
};
const decryptDataWithKey = (value, key, scope) => {
  const parts = String(value || '').split('.');
  if (parts.length !== 4 || `${parts[0]}.` !== DATA_ENVELOPE_PREFIX) throw new Error('加密数据格式不正确');
  const iv = Buffer.from(parts[1], 'base64url');
  if (iv.length !== 12) throw new Error('加密数据格式不正确');
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(`shendu:data:v1:${scope}`));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8'));
};
const parseMasterKey = value => /^[a-f0-9]{64}$/i.test(String(value || '').trim()) ? Buffer.from(String(value).trim(), 'hex') : null;
const decryptSecretWithKey = (value, key, expectedScope = null) => {
  const x = JSON.parse(value);
  const iv = Buffer.from(x.iv, 'base64');
  if (iv.length !== 12) throw new Error('加密凭据格式不正确');
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  if (x.v === 2) {
    if (!expectedScope) throw new Error('加密凭据作用域缺失');
    decipher.setAAD(Buffer.from(`shendu:secret:v2:${expectedScope}`));
  }
  decipher.setAuthTag(Buffer.from(x.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(x.data, 'base64')), decipher.final()]).toString('utf8'));
};
const encryptedCredentialRows = () => {
  const rows = [];
  for (const row of db.prepare(`SELECT user_id,value FROM user_settings WHERE key='backup_secret'`).all()) {
    const scope = dataScope('backup-secret', row.user_id);
    try {
      const wrapped = JSON.parse(row.value);
      if (typeof wrapped === 'string' && wrapped) rows.push({ value: wrapped, scope });
    } catch { rows.push({ value: row.value, scope }); }
  }
  for (const row of db.prepare(`SELECT id,user_id,encrypted_config FROM backup_targets`).all()) if (row.encrypted_config) rows.push({ value: row.encrypted_config, scope: dataScope('backup-target', row.user_id, row.id) });
  return rows;
};
const encryptedContentRows = () => {
  const rows = [];
  for (const row of db.prepare(`SELECT user_id,key,value FROM user_settings WHERE key!='backup_secret'`).all()) {
    if (isEncryptedData(row.value)) rows.push({ value: row.value, scope: dataScope('setting', row.user_id, row.key) });
  }
  for (const row of db.prepare(`SELECT id,user_id,title,data,verification FROM records`).all()) {
    if (isEncryptedData(row.title)) rows.push({ value: row.title, scope: dataScope('record', row.user_id, row.id, 'title') });
    if (isEncryptedData(row.data)) rows.push({ value: row.data, scope: dataScope('record', row.user_id, row.id, 'data') });
    if (isEncryptedData(row.verification)) rows.push({ value: row.verification, scope: dataScope('record', row.user_id, row.id, 'verification') });
  }
  for(const [table,identity,scope] of [['finance_entries','id','finance-entry'],['finance_categories','id','finance-category'],['finance_days','date','finance-day']]){
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
    for(const row of db.prepare(`SELECT user_id,${identity} AS identity,data FROM ${table}`).all())if(isEncryptedData(row.data))rows.push({value:row.data,scope:dataScope(scope,row.user_id,row.identity)});
  }
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_receipts'").get())for(const row of db.prepare('SELECT user_id,id,data FROM finance_receipts').all())if(isEncryptedData(row.data))rows.push({value:row.data,scope:dataScope('finance-receipt',row.user_id,row.id,'data')});
  const targetCols = new Set(db.prepare(`PRAGMA table_info(backup_targets)`).all().map(col => col.name));
  if (targetCols.has('id') && targetCols.has('user_id')) {
    const cols = ['id', 'user_id', ...(targetCols.has('name') ? ['name'] : []), ...(targetCols.has('last_error') ? ['last_error'] : [])];
    if (cols.length > 2) {
      for (const row of db.prepare(`SELECT ${cols.join(',')} FROM backup_targets`).all()) {
        if (targetCols.has('name') && isEncryptedData(row.name)) rows.push({ value: row.name, scope: dataScope('backup-target-name', row.user_id, row.id) });
        if (targetCols.has('last_error') && isEncryptedData(row.last_error)) rows.push({ value: row.last_error, scope: dataScope('backup-target-error', row.user_id, row.id) });
      }
    }
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='backup_runs'").get()) {
    const runCols = new Set(db.prepare(`PRAGMA table_info(backup_runs)`).all().map(col => col.name));
    if (runCols.has('id') && runCols.has('user_id')) {
      const cols = ['id', 'user_id', ...(runCols.has('target_name') ? ['target_name'] : []), ...(runCols.has('message') ? ['message'] : [])];
      if (cols.length > 2) {
        for (const row of db.prepare(`SELECT ${cols.join(',')} FROM backup_runs`).all()) {
          if (runCols.has('target_name') && isEncryptedData(row.target_name)) rows.push({ value: row.target_name, scope: dataScope('backup-run-target', row.user_id, row.id) });
          if (runCols.has('message') && isEncryptedData(row.message)) rows.push({ value: row.message, scope: dataScope('backup-run-message', row.user_id, row.id) });
        }
      }
    }
  }
  return rows;
};
const maybeDecryptText = (value, scope, fallback = '') => {
  if (typeof value !== 'string' || !value) return fallback;
  if (!isEncryptedData(value)) return value;
  return String(decryptData(value, scope) ?? fallback);
};
const safeErrorText = value => safeText(String(value || '')
  .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, '[已脱敏地址]')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[已脱敏地址]')
  .replace(/\[[0-9a-f:]{3,}\](?::\d+)?/gi, '[已脱敏地址]')
  .replace(/(\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ECONNRESET)\s+)[^\s]+/gi, '$1[已脱敏主机]'), 300);
const hashFinanceEntry = (payload, userId) => createHmac('sha256', requireMasterKey()).update(dataScope('finance-create-hash', userId, payload)).digest('hex');
function scrubDatabaseFreePages() {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.exec('VACUUM');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  try { chmodSync(DATABASE_PATH, 0o600); } catch {}
}
const persistMasterKey = key => {
  mkdirSync(dirname(MASTER_KEY_PATH), { recursive: true });
  atomicWriteFile(MASTER_KEY_PATH, `${key.toString('hex')}\n`);
  try { chmodSync(MASTER_KEY_PATH, 0o600); } catch {}
};
const initialiseMasterKey = () => {
  const configured = parseMasterKey(process.env.SHENDU_MASTER_KEY);
  let persisted = null;
  if (existsSync(MASTER_KEY_PATH)) {
    try { persisted = parseMasterKey(readFileSync(MASTER_KEY_PATH, 'utf8')); } catch {}
  }
  const encryptedRows = encryptedCredentialRows();
  const encryptedContent = encryptedContentRows();
  const candidates = [configured, persisted]
    .filter(Boolean)
    .filter((key, index, all) => all.findIndex(candidate => candidate.equals(key)) === index);
  if (encryptedRows.length || encryptedContent.length) {
    masterKey = candidates.find(key => encryptedRows.every(item => {
      try { decryptSecretWithKey(item.value, key, item.scope); return true; } catch { return false; }
    }) && encryptedContent.every(item => {
      try { decryptDataWithKey(item.value, key, item.scope); return true; } catch { return false; }
    })) || null;
    if (!masterKey) {
      masterKeyError = '服务器数据加密密钥与现有数据库不匹配。请恢复正确的 backup-master.key；个人 .shendu 文件可在密钥正常的新站点使用原备份密码恢复。';
      console.error(masterKeyError);
      return;
    }
  } else {
    masterKey = persisted || configured || randomBytes(32);
  }
  try { persistMasterKey(masterKey); }
  catch (e) {
    masterKeyError = '内部备份密钥无法写入数据目录，请检查 data 目录权限。';
    if (!configured && !persisted) masterKey = null;
    console.error(masterKeyError, e);
  }
};
initialiseMasterKey();

const now = () => new Date().toISOString();
const BEIJING_TIME_ZONE = 'Asia/Shanghai';
const beijingParts = (value = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BEIJING_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(value);
  return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
};
const todayDate = (value = new Date()) => {
  const p = beijingParts(value);
  return `${p.year}-${p.month}-${p.day}`;
};
const isoWeekValue = value => {
  const [year, month, day] = String(value).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1, 12));
  const week = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
};
const currentPeriodFor = type => {
  const current = todayDate();
  if (type === 'weekly') return isoWeekValue(current);
  if (type === 'monthly') return current.slice(0, 7);
  if (type === 'yearly') return current.slice(0, 4);
  return current;
};
const currentPeriodMessage = type => ({
  daily: '只能填写今天的每日复盘', weekly: '只能填写本周的每周复盘', monthly: '只能填写本月的每月复盘',
  quarterly: '只能填写今天的 90 天复盘', yearly: '只能填写本年的年度复盘', decision: '只能填写今天的重大决策'
}[type] || '只能填写当前周期的复盘');
const shiftCalendarDate = (value, days) => {
  const [year, month, day] = String(value).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days, 12));
  return date.toISOString().slice(0, 10);
};
const beijingFileStamp = () => {
  const p = beijingParts();
  return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}`;
};
const accountBackupFilename = () => `shendu-${beijingFileStamp()}-${randomBytes(3).toString('hex')}.shendu`;
const json = (res, status, data, headers = {}) => {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
};
const error = (res, status, message, code = 'request_error') => json(res, status, { error: code, message });
const parseCookies = req => {
  const cookies=Object.create(null);
  for(const part of String(req.headers.cookie||'').split(';')){
    const index=part.indexOf('=');if(index<1)continue;
    try{cookies[decodeURIComponent(part.slice(0,index).trim())]=decodeURIComponent(part.slice(index+1).trim())}catch{}
  }
  return cookies;
};
const setSessionCookie = (res, token, maxAge = 2592000) => {
  const secure = COOKIE_SECURE ? '; Secure' : '';
  res.setHeader('Set-Cookie', `shendu_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
};
const readBody = (req, limit = 2 * 1024 * 1024) => new Promise((resolveBody, reject) => {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    req.pause();
    return reject(Object.assign(new Error('请求内容过大'), { status: 413, code: 'payload_too_large' }));
  }
  const chunks = []; let size = 0, rejected = false;
  const onData = chunk => {
    if (rejected) return;
    size += chunk.length;
    if (size > limit) {
      rejected = true;
      chunks.length = 0;
      req.off('data', onData);
      req.pause();
      reject(Object.assign(new Error('请求内容过大'), { status: 413, code: 'payload_too_large' }));
      return;
    }
    chunks.push(chunk);
  };
  req.on('data', onData);
  req.on('end', () => { if (!rejected) resolveBody(Buffer.concat(chunks)); });
  req.on('error', err => { if (!rejected) { rejected = true; chunks.length = 0; reject(err); } });
});
const readJson = async (req, limit) => {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(String(req.headers['content-type'] || ''))) {
    throw Object.assign(new Error('请求必须使用 application/json 格式'), { status: 415, code: 'unsupported_media_type' });
  }
  const raw = await readBody(req, limit);
  if(req.authUser&&sessionUser(req)?.id!==req.authUser.id)throw Object.assign(new Error('登录已失效，请重新登录'),{status:401,code:'unauthorized'});
  if (!raw.length) return {};
  let value;try { value=JSON.parse(raw.toString('utf8')); } catch { throw Object.assign(new Error('请求格式不正确'), { status: 400 }); }
  if(!value||typeof value!=='object'||Array.isArray(value))throw Object.assign(new Error('请求必须是 JSON 对象'),{status:400});
  return value;
};
const hashPassword = (password) => {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$${salt.toString('base64')}$${hash.toString('base64')}`;
};
const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(32).toString('base64url'));
const verifyPassword = (password, stored) => {
  try {
    if (typeof password !== 'string' || password.length > 256 || !validPasswordHash(stored)) return false;
    const [, n, salt64, hash64] = stored.split('$');
    const expected = Buffer.from(hash64, 'base64');
    const actual = scryptSync(password, Buffer.from(salt64, 'base64'), expected.length, { N: Number(n), r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return timingSafeEqual(expected, actual);
  } catch { return false; }
};
const requireMasterKey = () => {
  if (masterKey) return masterKey;
  throw Object.assign(new Error(masterKeyError || '服务器数据加密密钥暂不可用；请恢复正确的密钥，或在新站点使用原备份密码恢复。'), { status: 503, code: 'data_key_unavailable' });
};
const encryptData = (value, scope) => encryptDataWithKey(value, requireMasterKey(), scope);
const decryptData = (value, scope) => {
  try { return decryptDataWithKey(value, requireMasterKey(), scope); }
  catch (error) {
    if (error?.code === 'data_key_unavailable') throw error;
    throw Object.assign(new Error('服务器无法解密现有数据，请恢复正确的 backup-master.key。'), { status: 503, code: 'data_key_mismatch' });
  }
};
const encryptSecret = (value, scope = null) => {
  const key = requireMasterKey(); const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (scope) cipher.setAAD(Buffer.from(`shendu:secret:v2:${scope}`));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return JSON.stringify({ ...(scope ? { v: 2 } : {}), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') });
};
const decryptSecret = (value, scope = null) => {
  const key = requireMasterKey();
  try { return decryptSecretWithKey(value, key, scope); }
  catch { throw Object.assign(new Error('服务器无法读取旧的备份配置，请恢复原 backup-master.key 或重新设置备份密码。'), { status: 503, code: 'backup_key_mismatch' }); }
};
const cleanUser = (u) => u && ({ id: u.id, username: u.username, displayName: u.display_name, role: u.role, status: u.status, createdAt: u.created_at });
const sessionUser = (req) => {
  const token = parseCookies(req).shendu_session;
  if (!token) return null;
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const row = db.prepare(`SELECT u.*,s.expires_at,s.session_version AS sv FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(tokenHash);
  const expires=row?Date.parse(row.expires_at):NaN;
  if (!row || row.status !== 'active' || row.session_version !== row.sv || !Number.isFinite(expires) || expires <= Date.now()) return null;
  return row;
};
const requireUser = (req, res) => { const u = sessionUser(req); if (!u) error(res, 401, '登录已失效，请重新登录', 'unauthorized'); return u; };
const createSession = (res, user) => {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const expires = new Date(Date.now() + 30 * 86400000).toISOString();
  withActivity(user.id,'login',{},()=>{
    db.prepare(`INSERT INTO sessions(token_hash,user_id,session_version,expires_at,created_at) VALUES(?,?,?,?,?)`).run(tokenHash,user.id,user.session_version,expires,now());
    db.prepare(`DELETE FROM sessions WHERE user_id=? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id=? ORDER BY created_at DESC LIMIT 20)`).run(user.id,user.id);
  });
  setSessionCookie(res, token);
};
const checkPasswordShape = p => typeof p === 'string' && p.length >= 15 && p.length <= 128;
const checkUsername = s => typeof s === 'string' && /^[\p{L}\p{N}_.-]{3,32}$/u.test(s);
const setting = (userId, key, fallback = null) => {
  const row = db.prepare(`SELECT value FROM user_settings WHERE user_id=? AND key=?`).get(userId, key);
  if (!row) return fallback;
  if (key !== 'backup_secret' && isEncryptedData(row.value)) return decryptData(row.value, dataScope('setting', userId, key));
  try { return JSON.parse(row.value); } catch { return fallback; }
};
const putSetting = (userId, key, value) => {
  const stored = key === 'backup_secret' ? JSON.stringify(value) : encryptData(value, dataScope('setting', userId, key));
  return db.prepare(`INSERT INTO user_settings(user_id,key,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`).run(userId, key, stored, now());
};
const REVIEW_TEMPLATE_DEFAULTS = {
  daily:{today:'今天，哪件事最值得记下来？',cause:'是什么让它发生？',actionTitle:'明天最重要的一件事',obstacleTitle:'如果遇到阻碍，那么我就……',verifyDateTitle:'预期何时验证？'},
  weekly:{plan:'这周原本要完成什么？实际呢？',progress:'本周最有价值的三个进展',patterns:'反复出现的成功条件与阻碍',keepStop:'下周保留一件事，停止一件事',nextThree:'下周最重要的三件事',actionTitle:'接下来，具体要做什么？',obstacleTitle:'如果遇到阻碍，那么我就……',verifyDateTitle:'预期什么时候验证？'},
  monthly:{goalResult:'月初的目标与现在的结果',change:'哪个变化真正改善了生活？',want:'这些目标，仍然是我想要的吗？',bottleneck:'下个月只主攻哪一个瓶颈？',experiment:'一个小实验：假设、做法、成功标准',actionTitle:'接下来，具体要做什么？',obstacleTitle:'如果遇到阻碍，那么我就……',verifyDateTitle:'预期什么时候验证？'},
  quarterly:{hope:'这一阶段原本希望生活发生什么变化？',evidence:'90 天后，哪些变化有证据？',worth:'目标值得继续吗？付出的代价能接受吗？',choices:'继续、调整、停止：分别是什么？',nextGoals:'下一阶段最多三个目标',actionTitle:'接下来，具体要做什么？',obstacleTitle:'如果遇到阻碍，那么我就……',verifyDateTitle:'预期什么时候验证？'},
  yearly:{coordinates:'用五件事，留下这一年的坐标',expectations:'年初的期待，哪些成为了现实？',areas:'人生几个重要领域，分别发生了什么？',decisions:'最重要的决定，现在怎么看？',keepRelease:'我想保留什么，又该放下什么？',nextYear:'明年的主题与最多三个目标',actionTitle:'接下来，具体要做什么？',obstacleTitle:'如果遇到阻碍，那么我就……',verifyDateTitle:'预期什么时候验证？'},
  decision:{recordTitle:'决定的名字',decision:'我正在做什么决定？为什么现在要做？',options:'有哪些选项？包括维持现状',facts:'我现在掌握哪些事实？哪些仍未知？',expectation:'预期结果、概率与出现的时间',failure:'如果决定失败，最可能因为什么？',choice:'最终选择与理由',firstStep:'决定后的第一步行动',actionTitle:'接下来，具体要做什么？',obstacleTitle:'如果遇到阻碍，那么我就……',verifyDateTitle:'预期什么时候验证？'}
};
const ACTION_TEMPLATE_DEFAULTS = {
  pageTitle:'行动验证',pageIntro:'预期验证日期和实际提交时间会同时保留，提前、按期或延后完成一眼可见。',historyButton:'查看全部历史',
  pendingTitle:'等待验证',pendingIntro:'按预期日期排列，实际验证时间将在提交时自动记录。',pendingEmptyTitle:'没有等待验证的行动',pendingEmptyText:'完成一份复盘后，约定的行动会出现在这里。',
  verifiedTitle:'已经验证',verifiedIntro:'保留预期与实际时间，便于以后判断是否提前完成。',verifiedEmptyTitle:'还没有已验证行动',verifiedEmptyText:'提交第一条验证结果后会显示在这里。',
  waitingStatus:'等待验证',overdueStatus:'已过约定日期',todayStatus:'今天验证',verifiedStatus:'已验证',countUnit:'项',earlyTimingText:'提前 {days} 天完成',lateTimingText:'晚于预期 {days} 天完成',onTimeText:'按预期日期完成',
  expectedDateLabel:'预期验证日期',actualDateLabel:'实际验证时间',expectedMissingText:'未设置',actualMissingText:'尚未验证',
  agreementEyebrow:'行动约定',agreementTitle:'复盘时锁定的计划',agreementNote:'原始记录',originalActionTitle:'原定行动',planTitle:'如果—那么预案',
  reviewEyebrow:'验证回看',reviewTitle:'实际结果与后续调整',reviewNote:'已永久锁定',resultTitle:'实际结果',adjustmentTitle:'保留或调整',
  ifLabel:'如果',thenLabel:'那么',responseLabel:'应对',missingActionText:'未填写行动',missingPlanText:'未填写预案',missingResponseText:'未填写应对动作',missingResultText:'未填写',
  submitActionButton:'提交验证结果',decisionActionButton:'进入结果后回看',viewRecordButton:'查看原复盘与验证结果',
  modalTitle:'提交行动验证',decisionModalTitle:'结果后回看',modalIntro:'提交后，验证结果与实际提交时间都会永久锁定。',originalActionLabel:'原定行动',actualAutoText:'提交时自动记录（北京时间）',
  resultPrompt:'实际发生了什么？与预期差在哪里？',outcomePrompt:'结果如何？',processPrompt:'当时的决策过程？',adjustmentPrompt:'我会保留、修正什么判断？',cancelButton:'取消',submitButton:'提交并锁定结果',
  decisionOutcomeLabel:'结果',decisionProcessLabel:'过程',lockedTitle:'行动验证结果',lockedIntro:'结果、预期日期与实际提交时间均已锁定。',
  lockedPendingTitle:'结果还没有验证',lockedPendingIntro:'无需等到当天；提前完成也可以直接提交，系统会记录实际验证时间。',lockedPendingButton:'填写行动验证'
};
const freshReviewTemplates = () => Object.fromEntries(Object.entries(REVIEW_TEMPLATE_DEFAULTS).map(([type,template])=>[type,{...template}]));
const defaultStage = () => ({
  name: '稳住底盘', focus: '建立稳定的身体、行动与财务节奏', startDate: todayDate(), days: 90,
  sleepTarget: 7, energyTarget: 70, showQuarter: false,
  metrics: [
    { name: '健身与身体执行', target: '训练日完成计划；休息日安排恢复' },
    { name: '收入能力行动', target: '专注 60 分钟，形成一个具体输出' },
    { name: '财务秩序', target: '完成记账；不新增非必要债务' }
  ],
  reviewTemplates: freshReviewTemplates(), actionTemplate: {...ACTION_TEMPLATE_DEFAULTS}
});
const defaultTheme = () => ({ preset: '潮汐青', primary: '#176B67', secondary: '#A86436', tertiary: '#536C9C', reduceMotion: false, reviewWheelNavigation: true, glassOpacity: 42 });
const normalizeTheme = value => {
  const defaults=defaultTheme(),source=isPlainObject(value)?value:{},color=(key)=>/^#[0-9a-f]{6}$/i.test(String(source[key]||''))?String(source[key]).toUpperCase():defaults[key];
  const rawGlass=Number(source.glassOpacity),glassOpacity=Number.isFinite(rawGlass)?Math.min(90,Math.max(10,Math.round(rawGlass))):defaults.glassOpacity;
  return {preset:templateText(source.preset,defaults.preset,40),primary:color('primary'),secondary:color('secondary'),tertiary:color('tertiary'),reduceMotion:source.reduceMotion===true,reviewWheelNavigation:source.reviewWheelNavigation!==false,glassOpacity};
};
const recordOut = r => {
  const titleScope=dataScope('record',r.user_id,r.id,'title'),dataValueScope=dataScope('record',r.user_id,r.id,'data'),verificationScope=dataScope('record',r.user_id,r.id,'verification');
  const title=isEncryptedData(r.title)?decryptData(r.title,titleScope):r.title;
  const data=isEncryptedData(r.data)?decryptData(r.data,dataValueScope):JSON.parse(r.data||'{}');
  const verification=!r.verification?null:isEncryptedData(r.verification)?decryptData(r.verification,verificationScope):JSON.parse(r.verification);
  return { ...r, title, data, verification, version: Number(r.version) };
};
const safeText = (v, max = 6000) => typeof v === 'string' ? v.slice(0, max) : '';
const MAX_USERS=10000;
const MAX_RECORDS_PER_USER=10000;
const MAX_RECORD_DATA_BYTES=1024*1024;
const MAX_ACCOUNT_CONTENT_BYTES=32*1024*1024;
const accountRecordBytes = userId => db.prepare(`SELECT COALESCE(SUM(length(CAST(title AS BLOB))+length(CAST(data AS BLOB))+COALESCE(length(CAST(verification AS BLOB)),0)),0) AS n FROM records WHERE user_id=?`).get(userId).n;
const recordStoredBytes = record => record ? Buffer.byteLength(record.title||'')+Buffer.byteLength(record.data||'')+Buffer.byteLength(record.verification||'') : 0;
const validRecordType = t => ['daily','weekly','monthly','quarterly','yearly','decision'].includes(t);
function assertRecordVersionCanAdvance(version){
  if(version>=Number.MAX_SAFE_INTEGER)throw Object.assign(new Error('复盘版本达到上限，无法继续写入'),{status:409,code:'record_version_limit'});
}
const isPlainObject = value => Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const templateText = (value,fallback,max=240) => safeText(value,max).trim()||fallback;
const normalizeReviewTemplate = (type,value) => {
  const defaults=REVIEW_TEMPLATE_DEFAULTS[type],source=isPlainObject(value)?value:{};
  const labels=Object.fromEntries(Object.entries(defaults).map(([key,fallback])=>[key,templateText(source[key],fallback,160)]));
  return {...labels,questions:reviewQuestions(type,{...source,...labels}),disabledFields:type==='daily'?reviewDisabledFields(source):[],...(type==='daily'?{financeEnabled:source.financeEnabled!==false}:{})};
};
const normalizeReviewTemplates = value => Object.fromEntries(Object.keys(REVIEW_TEMPLATE_DEFAULTS).map(type=>[type,normalizeReviewTemplate(type,isPlainObject(value)?value[type]:null)]));
const normalizeActionTemplate = value => {
  const source=isPlainObject(value)?value:{};
  return Object.fromEntries(Object.entries(ACTION_TEMPLATE_DEFAULTS).map(([key,fallback])=>[key,templateText(source[key],fallback,240)]));
};
const normalizeStage = value => {
  const defaults=defaultStage(),source=isPlainObject(value)?value:{},days=Number(source.days),sleep=Number(source.sleepTarget),energy=Number(source.energyTarget),metrics=Array.isArray(source.metrics)?source.metrics.slice(0,12):defaults.metrics;
  return {
    name:templateText(source.name,defaults.name,50),focus:templateText(source.focus,defaults.focus,300),
    startDate:validIsoDate(String(source.startDate||''))?source.startDate:defaults.startDate,
    days:Number.isFinite(days)?Math.min(366,Math.max(7,Math.round(days))):defaults.days,
    sleepTarget:Number.isFinite(sleep)?Math.min(24,Math.max(0,sleep)):defaults.sleepTarget,
    energyTarget:Number.isFinite(energy)?Math.min(100,Math.max(0,energy)):defaults.energyTarget,
    showQuarter:source.showQuarter===true,
    metrics:normalizeReviewMetricIds(metrics.map((metric,index)=>({id:metric?.id,name:templateText(metric?.name,defaults.metrics[index]?.name||`指标 ${index+1}`,80),target:templateText(metric?.target,defaults.metrics[index]?.target||'',240)}))),
    reviewTemplates:normalizeReviewTemplates(source.reviewTemplates),actionTemplate:normalizeActionTemplate(source.actionTemplate)
  };
};
const normalizeTemplateSnapshot = (value,type) => {
  if(!validRecordType(type)||!isPlainObject(value)||!isPlainObject(value.review)||!isPlainObject(value.action))return null;
  return {version:1,review:{...normalizeReviewTemplate(type,value.review),...(type==='daily'?{financeEnabled:value.review.financeEnabled===true}:{})},action:normalizeActionTemplate(value.action)};
};
const validIsoDate = value => {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return false;
  const date=new Date(`${value}T00:00:00Z`);return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
};
const validEntityId = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value||''));
const DATE_MARKS_KEY='date_marks';
function normalizeDateMarkEntries(entries){
  if(!Array.isArray(entries)||entries.length>100)return null;
  const ids=new Set(),normalized=[];
  for(const item of entries){
    if(!isPlainObject(item))return null;
    const {id,kind,date,calendar,avatar}=item;
    const recurring=kind==='anniversary'||kind==='birthday';
    if(!recurring&&kind!=='countdown')return null;
    if(avatar!==undefined&&!isDateMarkAvatar(avatar))return null;
    if(calendar!==undefined&&calendar!=='solar'&&!(recurring&&calendar==='lunar'))return null;
    const title=typeof item.title==='string'?item.title.trim():'';
    const note=typeof item.note==='string'?item.note.trim():null;
    const relation=item.relation===undefined?'':typeof item.relation==='string'?item.relation.trim():null;
    if(typeof id!=='string'||!validEntityId(id)||!title||title.length>60||
      note===null||note.length>240||relation===null||relation.length>20||
      typeof date!=='string'||!validIsoDate(date)||date<'1900-01-01')return null;
    const cleanId=id.toLowerCase();
    if(ids.has(cleanId))return null;
    ids.add(cleanId);
    normalized.push({id:cleanId,kind,title,date,note,...(avatar?{avatar}:{}),...(relation?{relation}:{}),...(recurring&&calendar!==undefined?{calendar}:{})});
  }
  return normalized;
}
function readDateMarks(userId){
  return setting(userId,DATE_MARKS_KEY,{revision:'',entries:[]});
}
function writeDateMarks(userId,entries){
  const value={revision:randomUUID(),entries};
  putSetting(userId,DATE_MARKS_KEY,value);
  return value;
}
// Older site databases may contain record IDs that predate UUID validation.
// Keep their IDs intact so encrypted content and restored links retain identity.
const validStoredRecordId = value => typeof value==='string'&&value.length>0&&value.length<=100&&!/[\x00-\x1f\x7f/\\]/.test(value);
const validStoredRecordPeriod = value => typeof value==='string'&&value.length>0&&value.length<=100&&!/[\x00-\x1f\x7f]/.test(value);
// Activity stores fixed operation metadata only, never titles, bodies or credentials.
const ACTIVITY_ACTIONS=new Set(['login','logout','draft_saved','draft_deleted','review_completed','action_verified','stage_updated','preferences_updated','password_updated','backup_password_updated','backup_success','backup_failed','backup_target_created','backup_target_updated','backup_target_deleted','data_exported','data_imported','site_exported','site_imported','finance_entry_created','finance_entry_updated','finance_entry_deleted','finance_entry_restored','finance_category_updated','finance_day_updated','finance_storage_updated','finance_receipt_uploaded']);
const activityPeriod=value=>typeof value==='string'&&/^\d{4}(?:-\d{2}(?:-\d{2})?|-W\d{2})?$/.test(value)?value:null;
// Import events commit in the same transaction as restored rows. Use insertion
// order, not the wall clock or the timestamps carried by a restored backup.
function cacheEpoch(userId){
  const latest=db.prepare(`SELECT id FROM activity_events
    WHERE action IN ('data_imported','site_imported') AND (user_id=? OR action='site_imported')
    ORDER BY rowid DESC LIMIT 1`).get(userId);
  return createHash('sha256').update(JSON.stringify([userId,latest?.id])).digest('hex');
}
function appendActivity(userId,action,{recordType=null,period=null,targetKind=null}={},stamp=now()){
  if(!ACTIVITY_ACTIONS.has(action))throw new Error('使用日志操作类型无效');
  db.prepare(`INSERT INTO activity_events(id,user_id,action,record_type,period,target_kind,created_at) VALUES(?,?,?,?,?,?,?)`).run(randomUUID(),userId,action,validRecordType(recordType)?recordType:null,activityPeriod(period),['s3','webdav'].includes(targetKind)?targetKind:null,stamp);
}
function withActivity(userId,action,metadata,write){
  db.exec('SAVEPOINT activity_write');
  try{const result=write();if(result!==false&&result?.changes!==0)appendActivity(userId,action,metadata);db.exec('RELEASE activity_write');return result}
  catch(error){db.exec('ROLLBACK TO activity_write; RELEASE activity_write');throw error}
}
function activityOut(row){return{id:row.id,actorName:row.actor_name,action:row.action,recordType:row.record_type,period:row.period,targetKind:row.target_kind,createdAt:row.created_at}}

function migrateSensitiveData() {
  if (!masterKey) return;
  const records=db.prepare(`SELECT id,user_id,title,data,verification FROM records`).all();
  const settings=db.prepare(`SELECT user_id,key,value FROM user_settings WHERE key!='backup_secret'`).all();
  let migrated=false;
  db.exec('BEGIN IMMEDIATE');
  try {
    const updateRecord=db.prepare(`UPDATE records SET title=?,data=?,verification=? WHERE id=?`);
    for (const row of records) {
      const title=isEncryptedData(row.title)?row.title:encryptData(safeText(row.title,200),dataScope('record',row.user_id,row.id,'title'));
      const data=isEncryptedData(row.data)?row.data:encryptData(JSON.parse(row.data||'{}'),dataScope('record',row.user_id,row.id,'data'));
      const verification=!row.verification?null:isEncryptedData(row.verification)?row.verification:encryptData(JSON.parse(row.verification),dataScope('record',row.user_id,row.id,'verification'));
      if(title!==row.title||data!==row.data||verification!==row.verification){updateRecord.run(title,data,verification,row.id);migrated=true}
    }
    const updateSetting=db.prepare(`UPDATE user_settings SET value=? WHERE user_id=? AND key=?`);
    for (const row of settings) {
      if(isEncryptedData(row.value))continue;
      updateSetting.run(encryptData(JSON.parse(row.value),dataScope('setting',row.user_id,row.key)),row.user_id,row.key);migrated=true;
    }
    for (const row of db.prepare(`SELECT user_id,value FROM user_settings WHERE key='backup_secret'`).all()) {
      const wrapped = JSON.parse(row.value);
      if (typeof wrapped === 'string' && wrapped) {
        const envelope = JSON.parse(wrapped);
        if (envelope.v !== 2) {
          const scope = dataScope('backup-secret', row.user_id);
          updateSetting.run(JSON.stringify(encryptSecret(decryptSecret(wrapped, scope), scope)), row.user_id, 'backup_secret');
          migrated = true;
        }
      }
    }
    const updateTarget = db.prepare(`UPDATE backup_targets SET encrypted_config=? WHERE id=? AND user_id=?`);
    const updateTargetMeta = db.prepare(`UPDATE backup_targets SET name=?,last_error=? WHERE id=? AND user_id=?`);
    for (const row of db.prepare(`SELECT id,user_id,name,last_error,encrypted_config FROM backup_targets`).all()) {
      if (row.encrypted_config) {
        const envelope = JSON.parse(row.encrypted_config);
        if (envelope.v !== 2) {
          const scope = dataScope('backup-target', row.user_id, row.id);
          updateTarget.run(encryptSecret(decryptSecret(row.encrypted_config, scope), scope), row.id, row.user_id);
          migrated = true;
        }
      }
      const nextName = isEncryptedData(row.name) ? row.name : encryptData(safeText(row.name, 80), dataScope('backup-target-name', row.user_id, row.id));
      const cleanLastError = row.last_error && !isEncryptedData(row.last_error) ? safeErrorText(row.last_error) : row.last_error;
      const nextLastError = !cleanLastError ? null : isEncryptedData(cleanLastError) ? cleanLastError : encryptData(cleanLastError, dataScope('backup-target-error', row.user_id, row.id));
      if (nextName !== row.name || nextLastError !== row.last_error) {
        updateTargetMeta.run(nextName, nextLastError, row.id, row.user_id);
        migrated = true;
      }
    }
    const updateRunMeta = db.prepare(`UPDATE backup_runs SET target_name=?,message=? WHERE id=? AND user_id=?`);
    const targetName = db.prepare(`SELECT name FROM backup_targets WHERE id=? AND user_id=?`);
    for (const row of db.prepare(`SELECT id,user_id,target_id,target_name,message FROM backup_runs`).all()) {
      const name = row.target_name || maybeDecryptText(targetName.get(row.target_id,row.user_id)?.name, dataScope('backup-target-name',row.user_id,row.target_id));
      const nextTargetName = isEncryptedData(row.target_name) ? row.target_name : encryptData(safeText(name, 80), dataScope('backup-run-target', row.user_id, row.id));
      const cleanMessage = !isEncryptedData(row.message) ? safeErrorText(row.message) : row.message;
      const nextMessage = isEncryptedData(cleanMessage) ? cleanMessage : encryptData(cleanMessage, dataScope('backup-run-message', row.user_id, row.id));
      if (nextTargetName !== row.target_name || nextMessage !== row.message) {
        updateRunMeta.run(nextTargetName, nextMessage, row.id, row.user_id);
        migrated = true;
      }
    }
    db.prepare(`INSERT INTO schema_meta(key,value) VALUES('schema_version','9') ON CONFLICT(key) DO UPDATE SET value='9'`).run();
    db.prepare(`INSERT INTO schema_meta(key,value) VALUES('data_encryption','AES-256-GCM') ON CONFLICT(key) DO UPDATE SET value='AES-256-GCM'`).run();
    db.exec('COMMIT');
    if (migrated) scrubDatabaseFreePages();
  } catch (error) {
    try{db.exec('ROLLBACK')}catch{}
    throw new Error(`敏感数据加密迁移失败：${error.message}`);
  }
}
migrateSensitiveData();

const financeReceipts=createFinanceReceipts({db,setting,putSetting,encryptData,decryptData,dataScope,now,readJson,json,error,assertPublicHttps,s3Request,normalizeBackupConfig,sessionUser,withActivity,isReceiptUsed:(userId,id)=>financeLedger.hasUsedReceipt(userId,[id]),getS3Targets:userId=>db.prepare("SELECT id,name FROM backup_targets WHERE user_id=? AND kind='s3'").all(userId).map(row=>({id:row.id,name:maybeDecryptText(row.name,dataScope('backup-target-name',userId,row.id),'')})).sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id)),getS3TargetConfig:(userId,id)=>{const target=db.prepare("SELECT encrypted_config FROM backup_targets WHERE user_id=? AND id=? AND kind='s3'").get(userId,id);return target?decryptSecret(target.encrypted_config,dataScope('backup-target',userId,id)):null}});
const financeLedger=createFinanceLedger({db,encryptData,decryptData,dataScope,now,readJson,json,today:todayDate,withActivity,verifyReceipts:(userId,ids)=>ids.every(id=>financeReceipts.hasReadyReceipt(userId,id)),digestEntry:hashFinanceEntry});
if (masterKey && db.prepare(`SELECT value FROM schema_meta WHERE key='finance_hash_keyed'`).get()?.value !== 'v1') {
  db.exec('BEGIN IMMEDIATE');
  let rekeyed = 0;
  try {
    rekeyed = financeLedger.migrateCreateHashes();
    db.prepare(`INSERT INTO schema_meta(key,value) VALUES('finance_hash_keyed','v1') ON CONFLICT(key) DO UPDATE SET value='v1'`).run();
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw new Error(`财务哈希密钥化迁移失败：${error.message}`);
  }
  if (rekeyed > 0) scrubDatabaseFreePages();
}

const rateMap = new Map();
const clientAddress = req => {
  const forwarded=TRUST_PROXY?String(req.headers['x-forwarded-for']||'').split(',').map(value=>value.trim()).filter(Boolean):[];
  const candidate=forwarded.at(-1)||String(req.socket.remoteAddress||'').replace(/^::ffff:/,'');
  return net.isIP(candidate)?candidate:'unknown';
};
const recordLimit = (key, max, windowMs) => {
  const t = Date.now(); let x = rateMap.get(key);
  if (!x || x.until < t) x = { count: 0, max, until: t + windowMs };
  else x.max = max;
  x.count += 1;
  rateMap.delete(key);
  rateMap.set(key, x);
  if (rateMap.size > 10000) {
    for (const [entryKey, entry] of rateMap) if (entry.until < t) rateMap.delete(entryKey);
    if (rateMap.size > 8000) {
      for (const [entryKey, entry] of rateMap) {
        if (rateMap.size <= 8000) break;
        if (entryKey !== key && entry.count < entry.max) rateMap.delete(entryKey);
      }
    }
    if (rateMap.size > 9000) {
      for (const entryKey of rateMap.keys()) {
        if (rateMap.size <= 9000) break;
        if (entryKey !== key) rateMap.delete(entryKey);
      }
    }
  }
  return x.count > max;
};
const limited = (req, bucket, max, windowMs) => recordLimit(`${bucket}:${clientAddress(req)}`, max, windowMs);
const limitedUser = (userId, bucket, max, windowMs) => recordLimit(`user:${bucket}:${userId}`, max, windowMs);

function exportPayload(userId) {
  db.exec('BEGIN');
  try{
    const user=db.prepare(`SELECT username,display_name FROM users WHERE id=?`).get(userId);
    if(!user)throw new Error('账户不存在');
    const records=db.prepare(`SELECT * FROM records WHERE user_id=? ORDER BY updated_at`).all(userId).map(recordOut);
    const payload={profile:{username:user.username,displayName:user.display_name},records,stage:normalizeStage(setting(userId,'stage',defaultStage())),theme:normalizeTheme(setting(userId,'theme',defaultTheme())),finance:{...financeLedger.exportUser(userId),receipts:financeReceipts.exportUser(userId)},dateMarks:{entries:readDateMarks(userId).entries},exportedAt:now()};
    db.exec('COMMIT');return payload;
  }catch(error){try{db.exec('ROLLBACK')}catch{}throw error}
}

function financeEnvelope(userId){return {...financeLedger.exportUser(userId),receipts:financeReceipts.exportUser(userId)}}
function hasFinanceData(value){return Boolean(value&&(value.entries.length||value.categories.length||value.days.length||value.receipts?.storage||value.receipts?.receipts?.length))}
function prepareFinance(value){
  const ledger=financeLedger.validateImport(value);
  const receipts=financeReceipts.validateImport(value.receipts);
  const readyIds=new Set((receipts.receipts||[]).filter(item=>item.ready).map(item=>item.id));
  for(const entry of ledger.entries)if(entry.receiptIds.some(id=>!readyIds.has(id)))throw Object.assign(new Error('备份中的账目凭证关联无效'),{status:400,code:'finance_backup_invalid'});
  return {...ledger,receipts};
}
function importFinance(userId,value,{replace=false}={}){
  financeReceipts.importUser(userId,value.receipts,{replace});
  financeLedger.importUser(userId,value,{replace});
  for(const entry of financeLedger.exportUser(userId).entries)if(entry.receiptIds.some(id=>!financeReceipts.hasReadyReceipt(userId,id)))throw Object.assign(new Error('恢复后的账目凭证关联无效'),{status:400,code:'finance_backup_invalid'});
}

function createBackupBuffer(userId, password) {
  const payload = exportPayload(userId);
  const entries = [
    { kind: 'profile', value: payload.profile }, { kind: 'stage', value: payload.stage },
    { kind: 'theme', value: payload.theme }, ...(hasFinanceData(payload.finance)?[{kind:'finance',value:payload.finance}]:[]),
    ...(payload.dateMarks?[{kind:DATE_MARKS_KEY,value:payload.dateMarks}]:[]), ...payload.records.map(value => ({ kind: 'record', value }))
  ];
  const serialized=Buffer.from(JSON.stringify({format:'shendu-account-data',version:4,owner:payload.profile,exportedAt:payload.exportedAt,entries}));
  if(serialized.length>MAX_BACKUP_REQUEST_BYTES)throw Object.assign(new Error('个人备份解压后超过网页恢复上限，请使用服务器整站快照备份'),{status:413,code:'backup_limit_exceeded'});
  // Match the importer's structural checks before marking any export successful.
  prepareBackup({owner:payload.profile,entries});
  const salt=randomBytes(16),iv=randomBytes(12),key=pbkdf2Sync(password,salt,600000,32,'sha256');
  const header={format:'shendu-v4',version:4,kind:'account',kdf:{name:'PBKDF2-HMAC-SHA-256',iterations:600000,salt:salt.toString('base64')},cipher:{name:'AES-256-GCM',iv:iv.toString('base64')},compression:'gzip'};
  const clear=gzipSync(serialized,{level:9});
  const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(JSON.stringify(header)));
  const encrypted=Buffer.concat([cipher.update(clear),cipher.final()]);
  const sealed=Buffer.from(JSON.stringify({...header,tag:cipher.getAuthTag().toString('base64'),data:encrypted.toString('base64')}));
  if(sealed.length>MAX_BACKUP_FILE_BYTES)throw Object.assign(new Error('个人备份超过 36 MB，无法生成可恢复的文件，请使用服务器整站快照备份'),{status:413,code:'backup_limit_exceeded'});
  return sealed;
}

const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
function legacyPeriod(type, period) {
  if (type === 'weekly' && validIsoDate(period)) return isoWeekValue(period);
  if (type === 'monthly' && /^\d{4}-\d{2}/.test(period || '')) return period.slice(0,7);
  if (type === 'yearly' && /^\d{4}/.test(period || '')) return period.slice(0,4);
  return period;
}
function legacyReviewToRecord(review, unsupportedFields = null) {
  if (!review || !validRecordType(review.type) || typeof review.period !== 'string') throw Object.assign(new Error('旧备份包含无法识别的复盘记录'),{code:'backup_invalid_record'});
  const source=review.data&&typeof review.data==='object'&&!Array.isArray(review.data)?review.data:{};
  const aliases={
    daily:{fact:'today',cause:'cause'}, weekly:{expected:'plan',fact:'progress',pattern:'patterns',stop:'keepStop',priorities:'nextThree'},
    monthly:{expected:'goalResult',fact:'change',ownership:'want',bottleneck:'bottleneck',experiment:'experiment'},
    quarterly:{expected:'hope',fact:'evidence',ownership:'worth',direction:'choices',priorities:'nextGoals'},
    yearly:{fact:'coordinates',expected:'expectations',balance:'areas',decisions:'decisions',ownership:'keepRelease',priorities:'nextYear'},
    decision:{expected:'decision',options:'options',fact:'facts',prediction:'expectation',risk:'failure',choice:'choice'}
  }[review.type]||{};
  if (unsupportedFields) {
    const known = new Set(['action','ifThen','journal','sleep','energy','risk','firstStep','outcome','lesson','resultQuality','processQuality']);
    for (const key of Object.keys(aliases)) { known.add(key); known.add(`entries:${key}`); }
    for (let i=0;i<3;i+=1) for (const name of ['metricName','metricTarget','metric','metricStatus']) known.add(`${name}${i}`);
    for (const key of Object.keys(source)) if (!known.has(key)) unsupportedFields.add(`review.data.${key}`);
    for (const key of Object.keys(review)) if (!['id','type','period','title','data','verified','status','revision','createdAt','updatedAt','verificationDate'].includes(key)) unsupportedFields.add(`review.${key}`);
  }
  const answers={};
  for (const [oldKey,newKey] of Object.entries(aliases)) {
    const values=[]; if(typeof source[oldKey]==='string')values.push(source[oldKey]);
    try { const extra=JSON.parse(source[`entries:${oldKey}`]||'[]'); if(Array.isArray(extra))values.push(...extra.filter(x=>typeof x==='string')); } catch {}
    if(values.length)answers[newKey]=values.slice(0,5);
  }
  if(review.type==='decision'&&source.firstStep&&!answers.firstStep)answers.firstStep=[String(source.firstStep)];
  const statusMap={done:'已达标',partial:'部分达标',missed:'未达标',rest:'计划休息'};
  const metrics=[0,1,2].map(i=>{const rawStatus=source[`metricStatus${i}`];return {name:String(source[`metricName${i}`]||`指标 ${i+1}`),target:String(source[`metricTarget${i}`]||''),action:String(source[`metric${i}`]||''),status:Object.hasOwn(statusMap,rawStatus)?statusMap[rawStatus]:String(rawStatus||'')}});
  const verified=review.verified===true, stamp=validTime(review.updatedAt)?new Date(review.updatedAt).toISOString():'1970-01-01T00:00:00.000Z';
  const createdAt=validTime(review.createdAt)?new Date(review.createdAt).toISOString():stamp;
  return {id:safeText(review.id,100)||stableImportId(JSON.stringify(review)),type:review.type,period:legacyPeriod(review.type,review.period),title:safeText(review.title,200),status:verified?'verified':review.status==='completed'?'completed':'draft',version:Math.max(1,Number(review.revision)||1),created_at:createdAt,updated_at:stamp,completed_at:review.status==='completed'||verified?stamp:null,verified_at:verified?stamp:null,verification:verified?{result:safeText(source.outcome,6000),adjustment:safeText(source.lesson,6000),outcome:source.resultQuality==='good'?'好':source.resultQuality==='poor'?'差':null,process:source.processQuality==='good'?'好':source.processQuality==='poor'?'差':null}:null,data:{answers,action:String(source.action||''),ifThen:String(source.ifThen||''),verifyDate:String(review.verificationDate||''),journal:String(source.journal||''),sleep:String(source.sleep||''),energy:String(source.energy||''),risk:String(source.risk||''),metrics}};
}
function legacySettingsEntries(settings, unsupportedFields = null) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return [];
  if (unsupportedFields) for (const key of Object.keys(settings)) if (!['stage','focus','start','days','sleep','energy','metrics','showQuarterly'].includes(key)) unsupportedFields.add(`settings.${key}`);
  const sleep=Number.parseFloat(settings.sleep), energy=Number.parseFloat(settings.energy);
  return [{kind:'stage',value:{name:safeText(settings.stage||'稳住底盘',50),focus:safeText(settings.focus||'建立稳定的身体、行动与财务节奏',300),startDate:/^\d{4}-\d{2}-\d{2}$/.test(settings.start||'')?settings.start:todayDate(),days:Math.min(366,Math.max(7,Number(settings.days)||90)),sleepTarget:Number.isFinite(sleep)?sleep:7,energyTarget:Number.isFinite(energy)?energy:70,metrics:Array.isArray(settings.metrics)&&settings.metrics.length===3?settings.metrics.map(x=>({name:safeText(x.name,40),target:safeText(x.target,200)})):defaultStage().metrics,showQuarter:settings.showQuarterly===true}}];
}
function openLegacyCredential(stored, key, scope) {
  const parts=String(stored||'').split('.'); if(parts.length!==4||parts[0]!=='v1')throw new Error('旧备份加密条目无效');
  try { const iv=Buffer.from(parts[1],'base64url'),tag=Buffer.from(parts[2],'base64url'),ciphertext=Buffer.from(parts[3],'base64url'); const decipher=createDecipheriv('aes-256-gcm',key,iv,{authTagLength:16});decipher.setAAD(Buffer.from(`shendu:backup-credential:v1:${scope}`));decipher.setAuthTag(tag);return JSON.parse(Buffer.concat([decipher.update(ciphertext),decipher.final()]).toString('utf8')); } catch { throw new Error('备份密码错误，或文件已经损坏'); }
}
function parseLegacyStream(lines,password) {
  let header; try{header=JSON.parse(lines[0])}catch{throw new Error('旧备份文件头无效')}
  if(header.format!=='shendu-stream-v2'||header.kind!=='account'||header.iterations!==600000||!/^[a-f0-9]{32}$/i.test(header.salt||''))throw new Error('不支持的备份格式');
  const key=pbkdf2Sync(password,Buffer.from(header.salt,'hex'),600000,32,'sha256'),scope=createHash('sha256').update(lines[0]).digest('hex');
  let metadata=null,ended=false,total=0;const records=[],unsupportedFields=new Set();
  for(let i=1;i<lines.length;i+=1){if(!lines[i])continue;if(ended)throw new Error('备份结束后出现额外数据');const value=openLegacyCredential(lines[i],key,`${scope}:${i-1}`);if(i===1&&value.kind==='metadata')metadata=value;else if(value.kind==='review'){records.push(legacyReviewToRecord(value.review,unsupportedFields));total+=1}else if(value.kind==='end'&&value.total===total)ended=true;else throw new Error('备份条目或数量校验失败')}
  if(!metadata||!ended)throw new Error('备份被截断或缺少结束校验');const entries=[{kind:'profile',value:metadata.source||{}},...legacySettingsEntries(metadata.settings,unsupportedFields),...records.map(value=>({kind:'record',value}))];return{header:{format:'shendu-stream-v2',exportedAt:metadata.exportedAt||'',count:entries.length},entries,unsupportedFields:[...unsupportedFields].slice(0,50)};
}
function parseLegacyEnvelope(buffer,password) {
  let envelope;try{envelope=JSON.parse(buffer.toString('utf8'))}catch{throw new Error('这不是有效的慎独加密备份文件')}
  if(envelope?.format!=='shendu-encrypted-backup'||envelope.version!==1||envelope.kind!=='account')throw new Error('不支持的备份格式');
  if(envelope.kdf?.iterations!==600000||typeof envelope.kdf?.salt!=='string'||envelope.kdf.salt.length>128||typeof envelope.cipher?.iv!=='string'||envelope.cipher.iv.length>128)throw new Error('旧备份密钥参数不正确');
  const header={format:envelope.format,version:envelope.version,kind:envelope.kind,createdAt:envelope.createdAt,kdf:envelope.kdf,cipher:envelope.cipher,payloadBytes:envelope.payloadBytes,...(typeof envelope.label==='string'?{label:envelope.label}:{})};
  let payload;
  try {
    const key=pbkdf2Sync(password,Buffer.from(envelope.kdf.salt,'base64url'),envelope.kdf.iterations,32,'sha256');
    const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.cipher.iv,'base64url'),{authTagLength:16});
    decipher.setAAD(Buffer.from(JSON.stringify(header)));decipher.setAuthTag(Buffer.from(envelope.tag,'base64url'));
    payload=JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext,'base64url')),decipher.final()]).toString('utf8'));
  } catch { throw new Error('备份密码错误，或文件已经损坏'); }
  if(payload?.format!=='shendu-user-backup'||payload.version!==1||!Array.isArray(payload.reviews))throw Object.assign(new Error('旧备份内容格式无效'),{code:'backup_invalid_file'});
  const unsupportedFields=new Set(),entries=[{kind:'profile',value:payload.source||{}},...legacySettingsEntries(payload.settings,unsupportedFields),...payload.reviews.map(value=>({kind:'record',value:legacyReviewToRecord(value,unsupportedFields)}))];
  return{header:{format:'shendu-encrypted-backup',exportedAt:payload.exportedAt||envelope.createdAt||'',count:entries.length},entries,unsupportedFields:[...unsupportedFields].slice(0,50)};
}
function parseCurrentEnvelope(envelope,password) {
  const isV3=envelope?.format==='shendu-v3'&&envelope.version===3;
  const isV4=envelope?.format==='shendu-v4'&&envelope.version===4&&envelope.kind==='account';
  if((!isV3&&!isV4)||envelope.kdf?.name!=='PBKDF2-HMAC-SHA-256'||envelope.kdf?.iterations!==600000||envelope.cipher?.name!=='AES-256-GCM'||envelope.compression!=='gzip')throw new Error('不支持的备份格式');
  if(!validBackupCipherFields(envelope))throw new Error('备份加密参数不正确');
  const header=isV4?{format:'shendu-v4',version:4,kind:'account',kdf:envelope.kdf,cipher:envelope.cipher,compression:'gzip'}:{format:'shendu-v3',version:3,kdf:envelope.kdf,cipher:envelope.cipher,compression:'gzip'};
  let compressed;
  try {
    const key=pbkdf2Sync(password,Buffer.from(envelope.kdf.salt,'base64'),600000,32,'sha256'),decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.cipher.iv,'base64'),{authTagLength:16});
    decipher.setAAD(Buffer.from(JSON.stringify(header)));decipher.setAuthTag(Buffer.from(envelope.tag,'base64'));
    compressed=Buffer.concat([decipher.update(Buffer.from(envelope.data,'base64')),decipher.final()]);
  } catch { throw new Error('备份密码错误，或文件已经损坏'); }
  let payload;
  try { payload=JSON.parse(gunzipSync(compressed,{maxOutputLength:MAX_BACKUP_REQUEST_BYTES}).toString('utf8')); }
  catch(error) { if(error.code==='ERR_BUFFER_TOO_LARGE')throw Object.assign(new Error('备份解压后超过导入上限'),{code:'backup_limit_exceeded'});throw Object.assign(new Error('备份内容格式无效'),{code:'backup_invalid_file'}); }
  if(payload?.format!=='shendu-account-data'||payload.version!==(isV4?4:3)||!Array.isArray(payload.entries))throw Object.assign(new Error('备份内容格式无效'),{code:'backup_invalid_file'});
  if(isV4&&!checkUsername(payload.owner?.username))throw Object.assign(new Error('备份缺少有效的账户归属信息'),{code:'backup_owner_missing'});
  return{header:{format:header.format,exportedAt:payload.exportedAt||'',count:payload.entries.length},owner:payload.owner||null,entries:payload.entries};
}
function parseBackupBuffer(buffer, password) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer || '');
  if (buffer.length > MAX_BACKUP_FILE_BYTES) throw new Error('备份文件超过 36 MB，无法导入');
  const raw=buffer.toString('utf8').trim(), lines=raw.split('\n');
  if(!raw)throw new Error('备份文件为空');
  let first;try{first=JSON.parse(lines[0])}catch{throw new Error('备份文件头无效')}
  if(!isPlainObject(first))throw new Error('备份文件头无效');
  if(first.format==='shendu-v4'||first.format==='shendu-v3'){let full;try{full=JSON.parse(raw)}catch{throw new Error('备份文件格式无效')}return parseCurrentEnvelope(full,password)}
  if(first.format==='shendu-stream-v2')return parseLegacyStream(lines,password);
  if(first.format==='shendu-encrypted-backup')return parseLegacyEnvelope(buffer,password);
  if (lines.length < 3) throw new Error('备份文件不完整');
  const header = first;
  if (header.format !== 'shendu-v2' || header.iterations !== 600000 || !Number.isSafeInteger(header.count) || header.count < 0 || !validBase64(header.salt, 16)) throw new Error('不支持的备份格式');
  let footer;try{footer=JSON.parse(lines.at(-1))}catch{throw new Error('备份文件尾无效')}
  if (!isPlainObject(footer) || !footer.end || footer.count !== header.count || lines.length !== header.count + 2 || !validBase64(footer.mac, 32)) throw new Error('备份条目缺失或顺序异常');
  const keyMaterial = pbkdf2Sync(password, Buffer.from(header.salt, 'base64'), 600000, 64, 'sha256');
  const expected = createHmac('sha256', keyMaterial.subarray(32)).update(lines.slice(0,-1).join('\n')).digest();
  const received = Buffer.from(footer.mac, 'base64');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) throw new Error('密码错误或备份已被篡改');
  const entries = [];
  for (let i = 1; i < lines.length - 1; i += 1) {
    let x;try{x=JSON.parse(lines[i])}catch{throw new Error('备份条目格式无效')}
    if (!isPlainObject(x) || x.seq !== i - 1 || !validBase64(x.iv, 12) || !validBase64(x.tag, 16) || !validBase64(x.data)) throw new Error('备份条目顺序异常');
    try {
      const decipher = createDecipheriv('aes-256-gcm', keyMaterial.subarray(0,32), Buffer.from(x.iv,'base64'),{authTagLength:16});
      decipher.setAAD(Buffer.from(`shendu-v2|${x.seq}|${header.count}`)); decipher.setAuthTag(Buffer.from(x.tag,'base64'));
      entries.push(JSON.parse(Buffer.concat([decipher.update(Buffer.from(x.data,'base64')), decipher.final()]).toString('utf8')));
    } catch { throw new Error('密码错误或备份已被篡改'); }
  }
  return { header, entries };
}

const MAX_BACKUP_FILE_BYTES = 36 * 1024 * 1024;
const MAX_BACKUP_REQUEST_BYTES = 48 * 1024 * 1024;
function validBackupCipherFields(envelope) {
  return validBase64(envelope.kdf?.salt,16)&&validBase64(envelope.cipher?.iv,12)&&validBase64(envelope.tag,16)&&validBase64(envelope.data);
}
function backupPasswordFrom(value) {
  const password = typeof value === 'string' ? value : '';
  if (!password || password.length > 256) throw Object.assign(new Error('请输入生成这份备份时使用的密码'),{code:'backup_password_required'});
  return password;
}
function backupTextFrom(value) {
  if (typeof value !== 'string' || !value.trim()) throw Object.assign(new Error('请选择完整的 .shendu 加密备份文件'),{code:'backup_file_required'});
  const buffer = Buffer.from(value, 'utf8');
  if (buffer.length > MAX_BACKUP_FILE_BYTES) throw Object.assign(new Error('备份文件超过 36 MB，无法导入'),{code:'backup_limit_exceeded'});
  return buffer;
}
function backupErrorCode(cause, fallback) {
  if (typeof cause?.code==='string'&&cause.code.startsWith('backup_')) return cause.code;
  const message=String(cause?.message||'');
  if (/密码错误|已被篡改|文件已经损坏/.test(message)) return 'backup_auth_failed';
  if (/不支持的备份格式/.test(message)) return 'backup_unsupported_format';
  if (/超过.*(?:MB|上限)|最多恢复/.test(message)) return 'backup_limit_exceeded';
  if (/截断|缺少|无效|异常|不完整|不是有效|为空/.test(message)) return 'backup_invalid_file';
  return fallback;
}
function backupOwner(parsed) {
  const profile=parsed.owner||parsed.entries.find(entry=>entry?.kind==='profile')?.value||null;
  const username=typeof profile?.username==='string'?profile.username.trim():'';
  return {username,displayName:typeof profile?.displayName==='string'?profile.displayName.trim():''};
}
function backupOwnerMatches(username,ownerUsername) {
  return Boolean(username&&ownerUsername&&username.localeCompare(ownerUsername,undefined,{sensitivity:'accent'})===0);
}
function stableImportId(seed) {
  const bytes=createHash('sha256').update(`shendu:personal-import:v1:${seed}`).digest().subarray(0,16);
  bytes[6]=(bytes[6]&0x0f)|0x80; bytes[8]=(bytes[8]&0x3f)|0x80;
  const hex=bytes.toString('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
// Keep arbitrary old IDs out of page addresses and use the existing UUID routes.
// The alias is client navigation metadata only, never stored in a backup or row.
function clientRecord(row){
  const record=recordOut(row);
  if(!validEntityId(row.id)||row.id!==row.id.toLowerCase()){
    record.routeId=stableImportId(JSON.stringify(['legacy-route',row.user_id,row.id]));
  }
  return record;
}
function importedRecordId(user, rec, sourceUsername) {
  const userId=user.id,sourceId=rec.id;
  const find=db.prepare('SELECT user_id,type,period FROM records WHERE id=?');
  const matches=row=>row?.user_id===userId&&row.type===rec.type&&row.period===rec.period;
  const collision=find.get(sourceId);
  if(rec.legacyContentId){
    // A pre-UUID ID can be local to the source account. Only reuse an existing
    // original in that account. New imports get a UUID independent of edits.
    if(matches(collision)&&backupOwnerMatches(user.username,sourceUsername))return sourceId;
    const id=stableImportId(JSON.stringify(['legacy',userId,sourceUsername.toLowerCase(),sourceId,rec.type,rec.period]));
    const mapped=find.get(id);
    if(mapped&&!matches(mapped))throw Object.assign(new Error('导入记录编号冲突'),{code:'backup_id_conflict'});
    if(mapped)return id;
    // Older imports used the entire record and, on collision, a second mapping.
    const old=rec.legacyContentId;
    if(matches(find.get(old)))return old;
    const previous=stableImportId(`${userId}:${old}:${rec.type}:${rec.period}`);
    return matches(find.get(previous))?previous:id;
  }
  if(matches(collision)||(!collision&&rec.type!=='decision'))return sourceId;
  // Decisions have no unique period. A previous remap still identifies the
  // destination draft if the original account has since deleted its copy.
  const id=stableImportId(`${userId}:${sourceId}:${rec.type}:${rec.period}`);
  const mapped=find.get(id);
  if(!collision&&!matches(mapped))return sourceId;
  if(mapped&&!matches(mapped))throw Object.assign(new Error('导入记录编号冲突'),{code:'backup_id_conflict'});
  return id;
}
function assertBackupOwner(user,parsed,sourceUsername='') {
  const owner=backupOwner(parsed);
  if(!checkUsername(owner.username))throw Object.assign(new Error('这份备份没有可验证的所属用户名，无法恢复。请先在原账户恢复后重新导出新版备份。'),{status:400,code:'backup_owner_missing'});
  if(backupOwnerMatches(user.username,owner.username))return {owner,crossAccount:false};
  if(!backupOwnerMatches(String(sourceUsername||'').trim(),owner.username))throw Object.assign(new Error('这份备份属于其他账户，请准确输入备份所属用户名和生成时使用的备份密码。'),{status:403,code:'backup_owner_confirmation_required'});
  return {owner,crossAccount:true};
}
function backupPreview(parsed,currentUser=null) {
  const prepared=prepareBackup(parsed);
  const counts = parsed.entries.reduce((result, entry) => {
    result[entry.kind] = (result[entry.kind] || 0) + 1;
    return result;
  }, Object.create(null));
  const owner=backupOwner(parsed),unsupportedFields=new Set(parsed.unsupportedFields||[]);
  for (const entry of parsed.entries) {
    if (!['profile','stage','theme','record','finance',DATE_MARKS_KEY].includes(entry.kind)) unsupportedFields.add(`entry.${entry.kind}`);
    if (entry.kind==='stage'||entry.kind==='theme') reportDroppedPaths(entry.value,entry.kind==='stage'?normalizeStage(entry.value):normalizeTheme(entry.value),entry.kind,unsupportedFields);
  }
  const conflicts={existing:0,protected:0,newerOrEqualDraft:0,willUpdate:0,willCreate:0,idRemapped:0};
  if (currentUser) for (const rec of prepared.records) {
    const natural=rec.type==='decision'?null:db.prepare(`SELECT id,updated_at,status FROM records WHERE user_id=? AND type=? AND period=?`).get(currentUser.id,rec.type,rec.period);
    const id=natural?.id||importedRecordId(currentUser,rec,owner.username);
    if(id!==rec.id)conflicts.idRemapped++;
    const existing=natural||db.prepare(`SELECT updated_at,status FROM records WHERE id=? AND user_id=?`).get(id,currentUser.id);
    if (!existing) { conflicts.willCreate++; continue; }
    conflicts.existing++;
    if (existing.status!=='draft') conflicts.protected++;
    else if (Date.parse(existing.updated_at)>=Date.parse(rec.updated_at)) conflicts.newerOrEqualDraft++;
    else conflicts.willUpdate++;
  }
  const existingRecords=currentUser?db.prepare(`SELECT COUNT(*) AS n FROM records WHERE user_id=?`).get(currentUser.id).n:0;
  return {
    format:parsed.header.format,
    exportedAt: parsed.header.exportedAt || parsed.header.createdAt || '',
    count: parsed.entries.length,
    total: counts.record || 0,
    counts,
    settings: Boolean(counts.stage || counts.theme),
    dateMarks:prepared.dateMarks?.length??null,
    finance:prepared.finance?{entries:prepared.finance.entries.filter(item=>!item.deletedAt).length,deleted:prepared.finance.entries.filter(item=>item.deletedAt).length,receipts:prepared.finance.receipts.receipts.length,externalImages:true}:null,
    financeImagesNote:prepared.finance?'凭证图片保存在外部存储，恢复账目不会重新上传或找回已丢失的图片。':'此旧备份不含财务资料，恢复将保留当前财务账本。',
    ownerUsername: owner.username,
    ownerDisplayName: owner.displayName,
    ownerMatches:currentUser?backupOwnerMatches(currentUser.username,owner.username):null,
    requiresOwnerConfirmation:currentUser?!backupOwnerMatches(currentUser.username,owner.username):false,
    unsupportedFields:[...unsupportedFields].slice(0,50),
    merge:{create:conflicts.willCreate,update:conflicts.willUpdate,skip:conflicts.protected+conflicts.newerOrEqualDraft},
    replace:{deleteExisting:existingRecords,import:prepared.records.length},
    conflicts,
    profile:{displayName:owner.displayName,usernameRetained:true},
    settingsActions:{stage:counts.stage?(currentUser&&db.prepare(`SELECT 1 FROM user_settings WHERE user_id=? AND key='stage'`).get(currentUser.id)?'merge-keeps-current':'import'):'absent',theme:counts.theme?(currentUser&&db.prepare(`SELECT 1 FROM user_settings WHERE user_id=? AND key='theme'`).get(currentUser.id)?'merge-keeps-current':'import'):'absent'}
  };
}

function reportDroppedPaths(source,normalized,prefix,fields,depth=0) {
  if(!isPlainObject(source)||depth>5||fields.size>=50)return;
  for(const [key,value] of Object.entries(source)) {
    const path=`${prefix}.${key}`;
    if(!isPlainObject(normalized)||!Object.hasOwn(normalized,key))fields.add(path);
    else if(isPlainObject(value))reportDroppedPaths(value,normalized[key],path,fields,depth+1);
    else if(typeof value==='string'&&typeof normalized[key]==='string'&&value.length>normalized[key].length&&value!==normalized[key])fields.add(path);
    if(fields.size>=50)break;
  }
}

function prepareBackup(parsed) {
  if(!Array.isArray(parsed.entries)||parsed.entries.length>MAX_RECORDS_PER_USER+10)throw Object.assign(new Error('备份条目数量不正确'),{code:'backup_invalid_entries'});
  const singleton=new Set(),records=[],ids=new Set(),periods=new Set();
  for(const entry of parsed.entries) {
    if(!isPlainObject(entry)||typeof entry.kind!=='string')throw Object.assign(new Error('备份包含无效条目'),{code:'backup_invalid_entries'});
    if(['profile','stage','theme','finance',DATE_MARKS_KEY].includes(entry.kind)) {
      if(singleton.has(entry.kind)||!isPlainObject(entry.value))throw Object.assign(new Error('备份的账户或设置条目无效'),{code:'backup_invalid_entries'});
      singleton.add(entry.kind);
    }
    if(entry.kind!=='record')continue;
    const record=normalizeImportedRecord(entry.value);
    if(!record)throw Object.assign(new Error('备份中包含无效的复盘记录'),{code:'backup_invalid_record'});
    const periodKey=record.type==='decision'?null:`${record.type}:${record.period}`;
    if(ids.has(record.id)||(periodKey&&periods.has(periodKey)))throw Object.assign(new Error('备份中存在重复的复盘记录'),{code:'backup_duplicate_record'});
    ids.add(record.id);if(periodKey)periods.add(periodKey);records.push(record);
  }
  if(records.length>MAX_RECORDS_PER_USER)throw Object.assign(new Error(`单个账户最多恢复 ${MAX_RECORDS_PER_USER} 条复盘记录`),{code:'backup_record_limit'});
  const profile=parsed.entries.find(entry=>entry.kind==='profile')?.value||parsed.owner||null;
  if(parsed.owner&&profile&&parsed.owner.username!==profile.username)throw Object.assign(new Error('备份账户归属信息不一致'),{code:'backup_owner_mismatch'});
  const financeEntry=parsed.entries.find(entry=>entry.kind==='finance');
  const dateMarkEntry=parsed.entries.find(entry=>entry.kind===DATE_MARKS_KEY);
  const dateMarks=dateMarkEntry?normalizeDateMarkEntries(dateMarkEntry.value.entries):null;
  if(dateMarkEntry&&!dateMarks)throw Object.assign(new Error('备份中的日期记录无效'),{code:'backup_invalid_date_marks'});
  return {records,profile,finance:financeEntry?prepareFinance(financeEntry.value):null,dateMarks};
}

function getBackupPassword(userId) {
  const wrapped = setting(userId, 'backup_secret');
  if (!wrapped) return null;
  return decryptSecret(wrapped, dataScope('backup-secret', userId)).password;
}

// Use the stored ciphertext, never a digest of a user's password.
function backupPasswordRevision(userId) {
  const row=db.prepare("SELECT value FROM user_settings WHERE user_id=? AND key='backup_secret'").get(userId);
  return createHash('sha256').update(row?.value||'unset').digest('hex');
}
function getBackupStatus(userId) {
  const wrapped = setting(userId, 'backup_secret');
  if (!wrapped) return { configured: false, available: Boolean(masterKey), error: masterKeyError };
  if (!masterKey) return { configured: false, available: false, error: masterKeyError || '服务器内部备份密钥暂不可用。' };
  try {
    return { configured: Boolean(decryptSecret(wrapped, dataScope('backup-secret', userId))?.password), available: true, error: masterKeyError };
  } catch {
    return { configured: false, available: true, error: '原备份密码配置无法读取，可重新设置；已有 .shendu 文件仍可用原密码直接恢复。' };
  }
}

function normalizeImportedRecord(value) {
  if(!isPlainObject(value)||!validRecordType(value.type)||!validStoredRecordPeriod(value.period)||!isPlainObject(value.data)||typeof value.title!=='string'||!['draft','completed','verified'].includes(value.status)||(value.verification!=null&&!isPlainObject(value.verification)))return null;
  // A completed record can exceed the draft limit after its template snapshot is attached.
  // The account-wide storage and backup decompression limits still bound imports.
  if(Buffer.byteLength(JSON.stringify(value.data))>MAX_ACCOUNT_CONTENT_BYTES)return null;
  const updatedAt=validTime(value.updated_at)?new Date(value.updated_at).toISOString():validTime(value.created_at)?new Date(value.created_at).toISOString():'1970-01-01T00:00:00.000Z';
  const createdAt=validTime(value.created_at)?new Date(value.created_at).toISOString():updatedAt;
  const verification=isPlainObject(value.verification)?value.verification:null;
  const status=value.status;
  const id=validStoredRecordId(value.id)?value.id:stableImportId(JSON.stringify(value));
  return {
    id,legacyContentId:validEntityId(id)?null:stableImportId(JSON.stringify(value)),
    type:value.type,period:String(value.period),title:safeText(value.title,200),data:value.data,
    status,version:Math.max(1,Math.min(1000000,Math.trunc(Number(value.version)||1))),verification,created_at:createdAt,updated_at:updatedAt,
    completed_at:validTime(value.completed_at)?new Date(value.completed_at).toISOString():null,
    verified_at:status==='verified'&&validTime(value.verified_at)?new Date(value.verified_at).toISOString():null
  };
}

// Bind a preview to its exact encrypted file, actor and destination. Stream rows
// so a large site never needs a second in-memory copy of all stored content.
function restoreRevision(scope, actorId, file) {
  const site=scope==='site';
  const mac=createHmac('sha256',requireMasterKey());
  mac.update(JSON.stringify(['restore-preview-v1',scope,actorId,file.length])).update(file);
  const rows=(sql,...args)=>{
    mac.update(sql);
    for(const row of db.prepare(sql).iterate(...args))mac.update(JSON.stringify(row)).update('\n');
  };
  if(site){
    rows('SELECT * FROM users ORDER BY id');
    rows("SELECT value FROM schema_meta WHERE key='public_registration'");
    rows('SELECT * FROM backup_targets ORDER BY id');
    rows('SELECT * FROM backup_runs ORDER BY id');
    rows('SELECT * FROM activity_events ORDER BY id');
  }else rows('SELECT id,username,display_name FROM users WHERE id=?',actorId);
  // Session churn must not invalidate an otherwise unchanged preview.
  for(const [table,key] of [['user_settings','key'],['records','id'],['finance_entries','id'],['finance_categories','id'],['finance_days','date'],['finance_receipts','id']]){
    if(site)rows('SELECT * FROM '+table+' ORDER BY user_id,'+key);
    else rows('SELECT * FROM '+table+' WHERE user_id=? ORDER BY '+key,actorId);
  }
  return mac.digest('hex');
}
function inspectRestore(scope,actorId,file,preview) {
  db.exec('BEGIN');
  try{
    const result={...preview(),restoreRevision:restoreRevision(scope,actorId,file)};
    db.exec('COMMIT');
    return result;
  }catch(error){try{db.exec('ROLLBACK')}catch{}throw error}
}
function checkRestoreRevision(scope,actorId,file,expected) {
  // Clients predating preview revisions can still restore older files.
  if(expected===undefined)return;
  if(typeof expected!=='string'||expected.length!==64||expected!==restoreRevision(scope,actorId,file)){
    throw Object.assign(new Error('预览后资料或备份文件已变化，未执行恢复。请重新选择文件并核对预览。'),{status:409,code:'backup_preview_stale'});
  }
}
function scrubAfterRestore() {
  // The transaction has committed. A busy database during housekeeping must
  // never tell the client that it should perform the destructive restore again.
  try{scrubDatabaseFreePages()}catch{console.warn('恢复已完成，数据库空间清理未完成，请在维护时重试清理。')}
}
function applyBackup(user, parsed, mode, file, expected) {
  const userId=user.id,sourceUsername=backupOwner(parsed).username;
  const {records,profile,finance,dateMarks}=prepareBackup(parsed);
  db.exec('BEGIN IMMEDIATE');
  try {
    checkRestoreRevision('account',userId,file,expected);
    let restored=0;
    let previousVersions;
    if (mode === 'replace') {
      previousVersions=new Map(db.prepare(`SELECT id,version FROM records WHERE user_id=?`).all(userId).map(record=>[record.id,record.version]));
      db.prepare(`DELETE FROM records WHERE user_id=?`).run(userId);
      db.prepare(`DELETE FROM user_settings WHERE user_id=? AND key IN ('stage','theme')`).run(userId);
      if(typeof profile?.displayName==='string'&&profile.displayName.trim())db.prepare(`UPDATE users SET display_name=? WHERE id=?`).run(safeText(profile.displayName,32),userId);
    }
    for (const rec of records) {
      const natural = rec.type==='decision'?null:db.prepare(`SELECT id FROM records WHERE user_id=? AND type=? AND period=?`).get(userId,rec.type,rec.period);
      const recordId=natural?.id||importedRecordId(user,rec,sourceUsername);
      const existing = db.prepare(`SELECT updated_at,status,version FROM records WHERE id=? AND user_id=?`).get(recordId, userId);
      if (existing && (existing.status!=='draft' || Date.parse(existing.updated_at) >= Date.parse(rec.updated_at || 0))) continue;
      const title=encryptData(safeText(rec.title,200),dataScope('record',userId,recordId,'title'));
      const data=encryptData(rec.data||{},dataScope('record',userId,recordId,'data'));
      const verification=rec.verification?encryptData(rec.verification,dataScope('record',userId,recordId,'verification')):null;
      const previousVersion=existing?.version??previousVersions?.get(recordId);
      if(previousVersion===Number.MAX_SAFE_INTEGER)throw Object.assign(new Error('复盘记录已达到版本上限，无法覆盖恢复'),{status:409,code:'backup_record_version_exhausted'});
      const version=previousVersion===undefined?rec.version:previousVersion+1;
      const status=rec.status,updatedAt=rec.updated_at,createdAt=rec.created_at,completedAt=rec.completed_at,verifiedAt=rec.verified_at;
      if(existing)db.prepare(`UPDATE records SET type=?,period=?,title=?,data=?,status=?,version=?,verification=?,updated_at=?,completed_at=?,verified_at=? WHERE id=? AND user_id=?`).run(rec.type,rec.period,title,data,status,version,verification,updatedAt,completedAt,verifiedAt,recordId,userId);
      else db.prepare(`INSERT INTO records(id,user_id,type,period,title,data,status,version,verification,created_at,updated_at,completed_at,verified_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(recordId,userId,rec.type,rec.period,title,data,status,version,verification,createdAt,updatedAt,completedAt,verifiedAt);
      restored+=1;
    }
    for (const e of parsed.entries) {
      if (!['stage','theme'].includes(e?.kind)) continue;
      const exists=db.prepare(`SELECT 1 FROM user_settings WHERE user_id=? AND key=?`).get(userId,e.kind);
      if (mode==='replace'||!exists) putSetting(userId,e.kind,e.kind==='stage'?normalizeStage(e.value):normalizeTheme(e.value));
    }
    if(finance)importFinance(userId,finance,{replace:mode==='replace'});
    if(dateMarks&&(mode==='replace'||!readDateMarks(userId).revision))writeDateMarks(userId,dateMarks);
    if(db.prepare(`SELECT COUNT(*) AS n FROM records WHERE user_id=?`).get(userId).n>MAX_RECORDS_PER_USER)throw new Error('恢复后的复盘记录数量超过账户上限');
    if(accountRecordBytes(userId)>MAX_ACCOUNT_CONTENT_BYTES)throw new Error('恢复后的复盘内容超过账户存储上限');
    appendActivity(userId,'data_imported');
    db.exec('COMMIT');
    if (mode === 'replace') scrubAfterRestore();
    return restored;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

const MAX_SITE_BACKUP_FILE_BYTES = 128 * 1024 * 1024;
const MAX_SITE_BACKUP_REQUEST_BYTES = 176 * 1024 * 1024;
function siteBackupPayload() {
  requireMasterKey();
  db.exec('BEGIN');
  try{
    const users=db.prepare(`SELECT id,username,display_name,password_hash,role,status,session_version,created_at FROM users ORDER BY created_at,id`).all();
    const settings=db.prepare(`SELECT user_id,key,value,updated_at FROM user_settings WHERE key NOT IN ('finance_receipt_storage',?) ORDER BY user_id,key`).all(DATE_MARKS_KEY).map(row=>{
      if(row.key==='backup_secret'){
        const wrapped=setting(row.user_id,'backup_secret');
        return {user_id:row.user_id,key:row.key,value:wrapped?decryptSecret(wrapped,dataScope('backup-secret',row.user_id)):null,updated_at:row.updated_at};
      }
      return {user_id:row.user_id,key:row.key,value:setting(row.user_id,row.key),updated_at:row.updated_at};
    });
    const dateMarks=db.prepare('SELECT user_id FROM user_settings WHERE key=? ORDER BY user_id').all(DATE_MARKS_KEY)
      .map(({user_id})=>({user_id,entries:readDateMarks(user_id).entries}));
    const records=db.prepare(`SELECT * FROM records ORDER BY user_id,updated_at,id`).all().map(recordOut);
    const targets=db.prepare(`SELECT * FROM backup_targets ORDER BY user_id,created_at,id`).all().map(row=>({
      id:row.id,user_id:row.user_id,name:maybeDecryptText(row.name,dataScope('backup-target-name',row.user_id,row.id),''),kind:row.kind,config:decryptSecret(row.encrypted_config,dataScope('backup-target',row.user_id,row.id)),...normalizeBackupSchedule(row),schedule_anchor_at:row.schedule_anchor_at,last_scheduled_slot:row.last_scheduled_slot,
      enabled:Number(row.enabled),last_run_at:row.last_run_at,last_success_at:row.last_success_at,last_error:row.last_error?maybeDecryptText(row.last_error,dataScope('backup-target-error',row.user_id,row.id),''):null,created_at:row.created_at,updated_at:row.updated_at
    }));
    const runs=db.prepare(`SELECT id,target_id,user_id,status,message,created_at,operation,target_name,target_kind,trigger_kind AS 'trigger' FROM backup_runs ORDER BY created_at,id`).all().map(row=>({
      ...row,
      message:maybeDecryptText(row.message,dataScope('backup-run-message',row.user_id,row.id),''),
      target_name:maybeDecryptText(row.target_name,dataScope('backup-run-target',row.user_id,row.id),'')
    }));
    const payload={
      format:'shendu-site-data',version:1,createdAt:now(),
      schemaVersion:Number(db.prepare(`SELECT value FROM schema_meta WHERE key='schema_version'`).get()?.value||9),
      publicRegistration:db.prepare(`SELECT value FROM schema_meta WHERE key='public_registration'`).get()?.value==='true',
      users,settings,records,targets,runs,dateMarks,activity:db.prepare(`SELECT * FROM activity_events ORDER BY created_at,id`).all(),finance:users.map(user=>({user_id:user.id,value:financeEnvelope(user.id)})).filter(item=>hasFinanceData(item.value))
    };
    db.exec('COMMIT');
    return payload;
  }catch(error){try{db.exec('ROLLBACK')}catch{}throw error}
}
function createSiteBackupBuffer(password) {
  const salt=randomBytes(16),iv=randomBytes(12),key=pbkdf2Sync(password,salt,600000,32,'sha256');
  const header={format:'shendu-site-v1',version:1,kind:'site',kdf:{name:'PBKDF2-HMAC-SHA-256',iterations:600000,salt:salt.toString('base64')},cipher:{name:'AES-256-GCM',iv:iv.toString('base64')},compression:'gzip'};
  const payload=siteBackupPayload();validateSiteBackupPayload(payload);
  const serialized=Buffer.from(JSON.stringify(payload));
  if(serialized.length>MAX_SITE_BACKUP_REQUEST_BYTES)throw Object.assign(new Error('整站资料解压后超过网页恢复上限，请使用服务器整站快照备份'),{status:413});
  const clear=gzipSync(serialized,{level:9});
  const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(JSON.stringify(header)));
  const encrypted=Buffer.concat([cipher.update(clear),cipher.final()]);
  return Buffer.from(JSON.stringify({...header,tag:cipher.getAuthTag().toString('base64'),data:encrypted.toString('base64')}));
}
function siteBackupTextFrom(value) {
  if(typeof value!=='string'||!value.trim())throw new Error('请选择完整的 .shendu-site 整站加密备份文件');
  const buffer=Buffer.from(value,'utf8');
  if(buffer.length>MAX_SITE_BACKUP_FILE_BYTES)throw new Error('整站备份超过 128 MB，无法通过网页恢复');
  return buffer;
}
function parseSiteBackupBuffer(buffer,password) {
  if(!Buffer.isBuffer(buffer))buffer=Buffer.from(buffer||'');
  if(buffer.length>MAX_SITE_BACKUP_FILE_BYTES)throw new Error('整站备份超过 128 MB，无法通过网页恢复');
  let envelope;try{envelope=JSON.parse(buffer.toString('utf8'))}catch{throw new Error('这不是有效的慎独整站备份文件')}
  if(envelope?.format!=='shendu-site-v1'||envelope.version!==1||envelope.kind!=='site'||envelope.kdf?.name!=='PBKDF2-HMAC-SHA-256'||envelope.kdf?.iterations!==600000||envelope.cipher?.name!=='AES-256-GCM'||envelope.compression!=='gzip')throw new Error('不支持的整站备份格式');
  if(!validBackupCipherFields(envelope))throw new Error('整站备份加密参数不正确');
  const header={format:'shendu-site-v1',version:1,kind:'site',kdf:envelope.kdf,cipher:envelope.cipher,compression:'gzip'};
  try{
    const key=pbkdf2Sync(backupPasswordFrom(password),Buffer.from(envelope.kdf.salt,'base64'),600000,32,'sha256'),decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.cipher.iv,'base64'),{authTagLength:16});
    decipher.setAAD(Buffer.from(JSON.stringify(header)));decipher.setAuthTag(Buffer.from(envelope.tag,'base64'));
    const compressed=Buffer.concat([decipher.update(Buffer.from(envelope.data,'base64')),decipher.final()]);
    const payload=JSON.parse(gunzipSync(compressed,{maxOutputLength:MAX_SITE_BACKUP_REQUEST_BYTES}).toString('utf8'));
    if(payload?.format!=='shendu-site-data'||payload.version!==1)throw new Error('整站备份内容格式无效');
    validateSiteBackupPayload(payload);
    return payload;
  }catch(error){
    if(['整站备份内容格式无效','整站备份数据结构无效','整站备份必须包含且只能包含一个超级管理员账户'].includes(error.message)||error.message.startsWith('整站备份中的'))throw error;
    throw new Error('整站备份密码错误，或文件已经损坏');
  }
}
function validPasswordHash(value) {
  const parts=String(value||'').split('$');if(parts.length!==4||parts[0]!=='scrypt')return false;
  const cost=Number(parts[1]);if(![16384,32768].includes(cost))return false;
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(parts[2])||!/^[A-Za-z0-9+/]+={0,2}$/.test(parts[3]))return false;
  try{return Buffer.from(parts[2],'base64').length===16&&Buffer.from(parts[3],'base64').length===64}catch{return false}
}
function backupTargetEnabled(value, fallback=1) {
  if(value===undefined)return fallback;
  if(value===false||value===0||value==='0')return 0;
  if(value===true||value===1||value==='1')return 1;
  throw new Error('外部备份启用状态无效');
}
function validateSiteBackupPayload(payload) {
  const groups=['users','settings','records','targets','runs'];
  if(groups.some(key=>!Array.isArray(payload[key])))throw new Error('整站备份数据结构无效');
  if(!payload.users.length||payload.users.length>MAX_USERS||payload.settings.length>30000||payload.records.length>500000||payload.targets.length>80000||payload.runs.length>500000)throw new Error('整站备份数据结构无效');
  if(payload.publicRegistration!==undefined&&typeof payload.publicRegistration!=='boolean')throw new Error('整站备份中的公开注册状态无效');
  if(payload.activity!==undefined&&(!Array.isArray(payload.activity)||payload.activity.length>1000000))throw new Error('整站备份中的使用日志无效');
  const userIds=new Set(),usernames=new Set();let superadmins=0;
  for(const user of payload.users){
    if(!isPlainObject(user))throw new Error('整站备份中的账户数据无效');
    const usernameKey=String(user.username||'').toLocaleLowerCase();
    if(!validEntityId(user.id)||!checkUsername(user.username)||userIds.has(user.id)||usernames.has(usernameKey)||!validPasswordHash(user.password_hash)||!['superadmin','admin','member'].includes(user.role)||!['active','disabled'].includes(user.status)||!Number.isSafeInteger(Number(user.session_version))||Number(user.session_version)<1)throw new Error('整站备份中的账户数据无效');
    userIds.add(user.id);usernames.add(usernameKey);if(user.role==='superadmin')superadmins+=1;
  }
  if(superadmins!==1)throw new Error('整站备份必须包含且只能包含一个超级管理员账户');
  if(payload.users.find(user=>user.role==='superadmin')?.status!=='active')throw new Error('整站备份中的超级管理员必须处于正常状态');
  const settingKeys=new Set();
  for(const item of payload.settings){
    if(!isPlainObject(item))throw new Error('整站备份中的设置数据无效');
    const identity=`${item.user_id}:${item.key}`;
    if(!userIds.has(item.user_id)||!['stage','theme','backup_secret'].includes(item.key)||settingKeys.has(identity))throw new Error('整站备份中的设置数据无效');
    if(['stage','theme'].includes(item.key)&&(typeof item.value!=='object'||item.value===null||Array.isArray(item.value)))throw new Error('整站备份中的设置数据无效');
    if(item.key==='backup_secret'&&item.value!==null&&(!item.value||!checkPasswordShape(item.value.password)))throw new Error('整站备份中的备份密码配置无效');
    settingKeys.add(identity);
  }
  const recordIds=new Set(),recordPeriods=new Set(),recordCounts=new Map();
  for(const [index,record] of payload.records.entries()){
    const version=record?.version===undefined?1:Number(record.version);
    const invalid = !isPlainObject(record)?'结构':!userIds.has(record.user_id)?'所属账户':!validStoredRecordId(record.id)?'编号':recordIds.has(record.id)?'重复编号':!validRecordType(record.type)?'类型':!validStoredRecordPeriod(record.period)?'周期':!['draft','completed','verified'].includes(record.status)?'状态':(!Number.isSafeInteger(version)||version<1)?'版本':typeof record.title!=='string'?'标题':!isPlainObject(record.data)?'正文':record.verification!==null&&record.verification!==undefined&&!isPlainObject(record.verification)?'验证结果':null;
    if(invalid)throw Object.assign(new Error(`整站备份中的第 ${index+1} 条复盘数据无效（${invalid}）`),{code:'site_backup_invalid_record'});
    if(record.type!=='decision'){
      const identity=`${record.user_id}:${record.type}:${record.period}`;
      if(recordPeriods.has(identity))throw Object.assign(new Error(`整站备份中的第 ${index+1} 条复盘数据无效（重复周期）`),{code:'site_backup_invalid_record'});
      recordPeriods.add(identity);
    }
    recordIds.add(record.id);const count=(recordCounts.get(record.user_id)||0)+1;if(count>MAX_RECORDS_PER_USER)throw new Error(`整站备份中的单个账户不能超过 ${MAX_RECORDS_PER_USER} 条复盘记录`);recordCounts.set(record.user_id,count);
  }
  const targetOwners=new Map();
  for(const target of payload.targets){
    if(!isPlainObject(target)||!userIds.has(target.user_id)||!validEntityId(target.id)||targetOwners.has(target.id)||!['webdav','s3'].includes(target.kind)||!['manual','daily','weekly'].includes(target.schedule)||!isPlainObject(target.config))throw new Error('整站备份中的外部备份配置无效');
    try{normalizeBackupConfig(target.kind,target.config);normalizeBackupSchedule(target);backupTargetEnabled(target.enabled)}catch{throw new Error('整站备份中的外部备份配置无效')}
    targetOwners.set(target.id,target.user_id);
  }
  const activityIds=new Set();
  for(const event of payload.activity||[]){
    if(!isPlainObject(event)||!validEntityId(event.id)||activityIds.has(event.id)||!userIds.has(event.user_id)||!ACTIVITY_ACTIONS.has(event.action)||(event.record_type!==null&&!validRecordType(event.record_type))||(event.period!==null&&activityPeriod(event.period)!==event.period)||(event.target_kind!==null&&!['s3','webdav'].includes(event.target_kind))||!validTime(event.created_at))throw new Error('整站备份中的使用日志无效');
    activityIds.add(event.id);
  }
  const runIds=new Set();
  for(const run of payload.runs){
    if(!isPlainObject(run)||!userIds.has(run.user_id)||targetOwners.get(run.target_id)!==run.user_id||!validEntityId(run.id)||runIds.has(run.id))throw new Error('整站备份中的运行记录无效');
    runIds.add(run.id);
  }
  if(payload.finance!==undefined){
    if(!Array.isArray(payload.finance)||payload.finance.length>payload.users.length)throw new Error('整站备份中的财务资料无效');
    const owners=new Set();
    for(const item of payload.finance){if(!isPlainObject(item)||!userIds.has(item.user_id)||owners.has(item.user_id))throw new Error('整站备份中的财务归属无效');owners.add(item.user_id);prepareFinance(item.value)}
  }
  if(payload.dateMarks!==undefined){
    if(!Array.isArray(payload.dateMarks)||payload.dateMarks.length>userIds.size)throw new Error('整站备份中的日期记录无效');
    const owners=new Set();
    for(const item of payload.dateMarks){
      if(!isPlainObject(item)||!userIds.has(item.user_id)||owners.has(item.user_id)||!normalizeDateMarkEntries(item.entries))throw new Error('整站备份中的日期记录无效');
      owners.add(item.user_id);
    }
  }
}
function siteBackupPreview(payload) {
  return {createdAt:payload.createdAt||'',schemaVersion:Number(payload.schemaVersion||0),users:payload.users.length,records:payload.records.length,settings:payload.settings.length,targets:payload.targets.length,runs:payload.runs.length,dateMarks:(payload.dateMarks||[]).reduce((sum,item)=>sum+item.entries.length,0),legacyDateMarksPreserved:payload.dateMarks===undefined,financeEntries:(payload.finance||[]).reduce((sum,item)=>sum+item.value.entries.length,0),financeReceipts:(payload.finance||[]).reduce((sum,item)=>sum+item.value.receipts.receipts.length,0),financeImagesExternal:true,legacyFinancePreserved:payload.finance===undefined};
}
function applySiteBackup(payload, actorId, file, expected) {
  requireMasterKey();
  db.exec('BEGIN IMMEDIATE');
  try{
    checkRestoreRevision('site',actorId,file,expected);
    const financeToRestore=payload.finance===undefined?payload.users.flatMap(user=>{const existing=db.prepare('SELECT username FROM users WHERE id=?').get(user.id);return existing?.username===user.username?[{user_id:user.id,value:financeEnvelope(user.id)}]:[]}):payload.finance;
    const dateMarksToRestore=payload.dateMarks??payload.users.flatMap(user=>{
      const existing=db.prepare('SELECT username FROM users WHERE id=?').get(user.id);
      const current=existing?.username===user.username?readDateMarks(user.id):null;
      return current?.revision?[{user_id:user.id,entries:current.entries}]:[];
    });
    db.exec('DELETE FROM sessions; DELETE FROM backup_runs; DELETE FROM backup_targets; DELETE FROM records; DELETE FROM user_settings; DELETE FROM users;');
    const insertUser=db.prepare(`INSERT INTO users(id,username,display_name,password_hash,role,status,session_version,created_at) VALUES(?,?,?,?,?,?,?,?)`);
    for(const user of payload.users)insertUser.run(user.id,user.username,safeText(user.display_name||user.username,32),user.password_hash,user.role,user.status,Math.max(1,Number(user.session_version)||1),validTime(user.created_at)?user.created_at:now());
    for(const item of payload.settings){
      if(item.key==='backup_secret'){if(item.value)putSetting(item.user_id,item.key,encryptSecret({password:item.value.password,createdAt:validTime(item.value.createdAt)?new Date(item.value.createdAt).toISOString():now()},dataScope('backup-secret',item.user_id)));}
      else putSetting(item.user_id,item.key,item.key==='stage'?normalizeStage(item.value):normalizeTheme(item.value));
      if(validTime(item.updated_at))db.prepare(`UPDATE user_settings SET updated_at=? WHERE user_id=? AND key=?`).run(item.updated_at,item.user_id,item.key);
    }
    for(const item of dateMarksToRestore)writeDateMarks(item.user_id,normalizeDateMarkEntries(item.entries));
    const insertRecord=db.prepare(`INSERT INTO records(id,user_id,type,period,title,data,status,version,verification,created_at,updated_at,completed_at,verified_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for(const record of payload.records){
      const createdAt=validTime(record.created_at)?record.created_at:now(),updatedAt=validTime(record.updated_at)?record.updated_at:createdAt;
      insertRecord.run(record.id,record.user_id,record.type,record.period,encryptData(safeText(record.title,200),dataScope('record',record.user_id,record.id,'title')),encryptData(record.data||{},dataScope('record',record.user_id,record.id,'data')),record.status,Number(record.version??1),record.verification?encryptData(record.verification,dataScope('record',record.user_id,record.id,'verification')):null,createdAt,updatedAt,validTime(record.completed_at)?record.completed_at:null,validTime(record.verified_at)?record.verified_at:null);
    }
    for(const user of payload.users)if(accountRecordBytes(user.id)>MAX_ACCOUNT_CONTENT_BYTES)throw new Error('整站备份中的单个账户内容超过存储上限');
    const insertTarget=db.prepare(`INSERT INTO backup_targets(id,user_id,name,kind,encrypted_config,schedule,schedule_time,schedule_weekday,schedule_anchor_at,last_scheduled_slot,enabled,last_run_at,last_success_at,last_error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for(const target of payload.targets){
      const plan=normalizeBackupSchedule(target),cleanConfig=normalizeBackupConfig(target.kind,target.config);
      const encryptedName=encryptData(safeText(target.name,80),dataScope('backup-target-name',target.user_id,target.id));
      const cleanLastError=target.last_error?safeErrorText(target.last_error):'';
      const encryptedLastError=cleanLastError?encryptData(cleanLastError,dataScope('backup-target-error',target.user_id,target.id)):null;
      insertTarget.run(target.id,target.user_id,encryptedName,target.kind,encryptSecret(cleanConfig,dataScope('backup-target',target.user_id,target.id)),plan.schedule,plan.scheduleTime,plan.scheduleWeekday,validTime(target.schedule_anchor_at)?new Date(target.schedule_anchor_at).toISOString():now(),validTime(target.last_scheduled_slot)?new Date(target.last_scheduled_slot).toISOString():null,backupTargetEnabled(target.enabled),validTime(target.last_run_at)?target.last_run_at:null,validTime(target.last_success_at)?target.last_success_at:null,encryptedLastError,validTime(target.created_at)?target.created_at:now(),validTime(target.updated_at)?target.updated_at:now());
    }
    const insertRun=db.prepare(`INSERT INTO backup_runs(id,target_id,user_id,status,message,created_at,operation,target_name,target_kind,trigger_kind) VALUES(?,?,?,?,?,?,?,?,?,?)`);
    const targetsById=new Map(payload.targets.map(target=>[target.id,target]));
    const historyCutoff=backupHistoryCutoff();
    for(const run of payload.runs){
      const metadata=backupRunMetadata(run,targetsById.get(run.target_id));
      if(metadata.operation!=='backup'||!['success','error'].includes(run.status))continue;
      const stamp=validTime(run.created_at)?new Date(run.created_at).toISOString():now();if(stamp<historyCutoff)continue;
      const cleanMsg=safeErrorText(run.message);
      insertRun.run(run.id,run.target_id,run.user_id,run.status,encryptData(cleanMsg,dataScope('backup-run-message',run.user_id,run.id)),stamp,'backup',encryptData(metadata.target_name,dataScope('backup-run-target',run.user_id,run.id)),metadata.target_kind,metadata.trigger);
    }
    const insertActivity=db.prepare(`INSERT INTO activity_events(id,user_id,action,record_type,period,target_kind,created_at) VALUES(?,?,?,?,?,?,?)`);
    for(const event of payload.activity||[])insertActivity.run(event.id,event.user_id,event.action,event.record_type,event.period,event.target_kind,new Date(event.created_at).toISOString());
    for(const item of financeToRestore)importFinance(item.user_id,prepareFinance(item.value),{replace:true});
    const restoredOwner=payload.users.find(user=>user.role==='superadmin');appendActivity(restoredOwner.id,'site_imported');
    db.prepare(`INSERT INTO schema_meta(key,value) VALUES('public_registration',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(payload.publicRegistration===true?'true':'false');
    db.exec('COMMIT');
    scrubAfterRestore();
    return siteBackupPreview(payload);
  }catch(error){try{db.exec('ROLLBACK')}catch{}throw error}
}

const parseIpv6Groups = raw => {
  const clean = String(raw || '').toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!net.isIPv6(clean)) return null;
  let headStr = clean, tailStr = '';
  const doubleIndex = clean.indexOf('::');
  if (doubleIndex >= 0) {
    if (clean.indexOf('::', doubleIndex + 2) >= 0) return null;
    headStr = clean.slice(0, doubleIndex);
    tailStr = clean.slice(doubleIndex + 2);
  }
  const parsePart = str => {
    if (!str) return [];
    const tokens = str.split(':'), out = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (i === tokens.length - 1 && token.includes('.')) {
        if (!net.isIPv4(token)) return null;
        const q = token.split('.').map(Number);
        out.push((q[0] << 8) | q[1], (q[2] << 8) | q[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(parseInt(token, 16));
      }
    }
    return out;
  };
  const head = parsePart(headStr), tail = parsePart(tailStr);
  if (!head || !tail) return null;
  if (doubleIndex < 0) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
};
const isPrivateIp = ip => {
  const clean = String(ip || '').trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(clean)) {
    const p = clean.split('.').map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 || p[0] >= 224 ||
      (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && (p[1] === 0 || p[1] === 168 || (p[1] === 88 && p[2] === 99))) ||
      (p[0] === 198 && (p[1] === 18 || p[1] === 19 || (p[1] === 51 && p[2] === 100))) ||
      (p[0] === 203 && p[1] === 0 && p[2] === 113);
  }
  const g = parseIpv6Groups(clean);
  if (!g) return true; // Fail closed on unparseable/unknown addresses
  const embeddedIpv4 = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  // ::/96 (includes ::, ::1, and IPv4-compatible ::a.b.c.d)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true;
  // ::ffff:0:0/96 (IPv4-mapped)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) return isPrivateIp(embeddedIpv4(g[6], g[7]));
  // ::ffff:0:0:0/96 (IPv4-translated RFC 2765)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return true;
  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (g[0] === 0x0064 && g[1] === 0xff9b && ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 1)) return true;
  // 100::/64 (Discard-Only RFC 6666)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // 2001::/32 (Teredo), 2001:2::/48 (Benchmarking), 2001:10::/28 & 2001:20::/28 (ORCHID), 2001:db8::/32 (Documentation)
  if (g[0] === 0x2001 && (g[1] === 0 || (g[1] === 2 && g[2] === 0) || (g[1] & 0xfff0) === 0x0010 || (g[1] & 0xfff0) === 0x0020 || g[1] === 0x0db8)) return true;
  // 2002::/16 (6to4)
  if (g[0] === 0x2002) return true;
  // fc00::/7 (ULA), fe80::/10 (Link-Local), fec0::/10 (Site-Local), ff00::/8 (Multicast)
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00) return true;
  // Only allow Global Unicast (2000::/3) outside the reserved blocks above
  return (g[0] & 0xe000) !== 0x2000;
};
function endpointUrl(raw,label='地址') {
  let url;try{url=new URL(String(raw||''))}catch{throw new Error(`${label}格式不正确`)}
  if(url.protocol!=='https:')throw new Error(`${label}只允许 HTTPS`);
  if(url.username||url.password)throw new Error(`${label}不能包含账号或密码`);
  if(url.search||url.hash)throw new Error(`${label}不能包含查询参数或片段`);
  const hostname=url.hostname.toLowerCase(),hostNoDot=hostname.replace(/\.+$/,''),literal=hostNoDot.replace(/^\[|\]$/g,'');
  if(hostNoDot==='localhost'||hostNoDot.endsWith('.localhost')||hostNoDot==='localhost.localdomain'||hostNoDot.endsWith('.localhost.localdomain')||(net.isIP(literal)&&isPrivateIp(literal)))throw new Error(`${label}不允许本机或内网地址`);
  return url;
}
function backupDirectory(value) {
  const directory=String(value||'shendu').trim().replace(/^\/+|\/+$/g,'');
  if(!directory||directory.length>300||/[\0\r\n\\%?#]/.test(directory)||directory.split('/').some(part=>!part||part==='.'||part==='..'))throw new Error('远端目录格式不正确');
  return directory;
}
function credentialText(value,label,max=1024) {
  const text=String(value||'');if(!text||text.length>max||/[\r\n\0]/.test(text))throw new Error(`${label}格式不正确`);return text;
}
function normalizeBackupConfig(kind,value) {
  if(!isPlainObject(value))throw new Error('外部备份配置不正确');
  const directory=backupDirectory(value.directory);
  if(kind==='webdav'){
    const url=endpointUrl(value.url,'WebDAV 地址');
    return {url:url.href.replace(/\/$/,''),username:credentialText(value.username,'WebDAV 账号',256),password:credentialText(value.password,'WebDAV 密码'),directory};
  }
  if(kind==='s3'){
    const endpoint=endpointUrl(value.endpoint,'存储服务地址'),pathStyle=value.pathStyle===true;
    const literal=endpoint.hostname.replace(/^\[|\]$/g,'');
    if(!pathStyle&&net.isIP(literal))throw new Error('IP 地址存储服务仅支持路径风格访问');
    const bucket=String(value.bucket||'').trim();
    const bucketPattern=pathStyle?/^[A-Za-z0-9][A-Za-z0-9._-]{1,61}[A-Za-z0-9]$/:/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
    if(!bucketPattern.test(bucket)||bucket.includes('..'))throw new Error('存储桶名称格式不正确');
    const region=String(value.region||'auto').trim();if(!/^[A-Za-z0-9-]{1,64}$/.test(region))throw new Error('存储区域格式不正确');
    return {endpoint:endpoint.href.replace(/\/$/,''),region,bucket,accessKey:credentialText(value.accessKey,'访问密钥标识',256),secretKey:credentialText(value.secretKey,'访问密钥密码'),directory,pathStyle};
  }
  throw new Error('目标类型不正确');
}
async function assertPublicHttps(raw) {
  const u=endpointUrl(raw);
  const host=u.hostname.replace(/^\[|\]$/g,'');
  const ipFamily=net.isIP(host);
  if(ipFamily){
    if(isPrivateIp(host))throw new Error('目标解析到了内网或保留地址');
    return {url:u,addresses:[{address:host,family:ipFamily}]};
  }
  const addresses = await lookup(host, { all: true });
  if (!addresses.length || addresses.some(a => isPrivateIp(a.address))) throw new Error('目标解析到了内网或保留地址');
  return {url:u,addresses};
}
function pinnedHttpsRequest(validated,target,{method='GET',headers={},body=Buffer.alloc(0),maxResponseBytes=1024*1024,expectedBody}={}) {
  return new Promise((resolveRequest,rejectRequest)=>{
    const targetUrl=target instanceof URL?target:new URL(target);
    const allowedHost=targetUrl.hostname===validated.url.hostname||targetUrl.hostname.endsWith(`.${validated.url.hostname}`);
    if(targetUrl.protocol!=='https:'||targetUrl.port!==validated.url.port||!allowedHost)return rejectRequest(new Error('外部备份目标地址校验失败'));
    const rawHost=targetUrl.hostname.replace(/^\[|\]$/g,'');
    const isIpHost=typeof net!=='undefined'?Boolean(net.isIP(rawHost)):(/^\d+\.\d+\.\d+\.\d+$/.test(rawHost)||rawHost.includes(':'));
    const requestHeaders={...headers};if(body.length&&!Object.keys(requestHeaders).some(name=>name.toLowerCase()==='content-length'))requestHeaders['Content-Length']=String(body.length);
    const request=https.request({protocol:'https:',hostname:rawHost,port:targetUrl.port||443,path:`${targetUrl.pathname}${targetUrl.search}`,method,headers:requestHeaders,...(isIpHost?{}:{servername:rawHost}),rejectUnauthorized:true,lookup(_hostname,options,callback){
      const candidates=options?.family?validated.addresses.filter(item=>item.family===options.family):validated.addresses;
      const available=candidates.length?candidates:validated.addresses;
      if(options?.all)return callback(null,available.map(item=>({address:item.address,family:item.family})));
      const selected=available[0];return callback(null,selected.address,selected.family);
    }},response=>{
      const chunks=[];let size=0;
      const failResponse=error=>{rejectRequest(error);request.destroy(error)};
      response.once('error',failResponse);
      response.once('aborted',()=>failResponse(new Error('外部备份服务响应中断')));
      // A real backup may be much larger than the normal response cap. Compare
      // each segment with the retained ciphertext without buffering a second copy.
      response.on('data',chunk=>{
        if(expectedBody){
          if(!chunk.equals(expectedBody.subarray(size,size+chunk.length)))return failResponse(new Error('外部备份读回内容不一致，无法确认备份成功'));
        }else{
          if(size+chunk.length>maxResponseBytes)return failResponse(new Error('外部备份服务返回内容过大'));
          chunks.push(chunk);
        }
        size+=chunk.length;
      });
      response.on('end',()=>{
        if(expectedBody&&(response.statusCode!==200||size!==expectedBody.length))return failResponse(new Error('外部备份读回不完整，请检查读取权限和文件内容'));
        resolveRequest({ok:response.statusCode>=200&&response.statusCode<300,status:response.statusCode||0,headers:response.headers,body:Buffer.concat(chunks)});
      });
    });
    const deadline=setTimeout(()=>request.destroy(new Error('外部备份服务响应超时')),30000);
    request.once('close',()=>clearTimeout(deadline));request.once('error',rejectRequest);request.end(body);
  });
}
const awsDate = d => d.toISOString().replace(/[:-]|\.\d{3}/g, '');
async function s3Request(config, key, method, body = Buffer.alloc(0), {maxResponseBytes=1024*1024,expectedBody}={}) {
  if(!Number.isSafeInteger(maxResponseBytes)||maxResponseBytes<1||maxResponseBytes>2*1024*1024)throw new Error('S3 响应读取上限无效');
  const endpoint=typeof endpointUrl==='function'?endpointUrl(config.endpoint,'存储服务地址'):new URL(config.endpoint),region=config.region||'auto';
  const objectPath = `${String(config.directory || 'shendu').replace(/^\/+|\/+$/g,'')}/${key}`;
  let hostname,pathname;
  if(config.pathStyle){hostname=endpoint.hostname;pathname=`${endpoint.pathname.replace(/\/$/,'')}/${config.bucket}/${objectPath}`}
  else{hostname=`${config.bucket}.${endpoint.hostname}`;pathname=`${endpoint.pathname.replace(/\/$/,'')}/${objectPath}`}
  pathname='/'+pathname.split('/').filter(Boolean).map(part=>{let value;try{value=decodeURIComponent(part)}catch{value=part}return encodeURIComponent(value).replace(/[!'()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase())}).join('/');
  const target=new URL(endpoint.href);target.hostname=hostname;target.pathname=pathname;target.search='';target.hash='';
  const validated=await assertPublicHttps(target.origin);
  const host=`${target.hostname}${target.port?`:${target.port}`:''}`;
  const stamp = awsDate(new Date()), date = stamp.slice(0,8), payloadHash = createHash('sha256').update(body).digest('hex');
  const headers = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': stamp, 'content-type': 'application/octet-stream' };
  if(method==='HEAD'&&!isR2ReceiptStorage(config))headers['x-amz-checksum-mode']='ENABLED';
  const signedHeaders = Object.keys(headers).sort().join(';');
  const canonicalHeaders = Object.keys(headers).sort().map(k => `${k}:${headers[k].trim()}\n`).join('');
  const canonicalRequest = `${method}\n${pathname}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${date}/${region}/s3/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${stamp}\n${scope}\n${createHash('sha256').update(canonicalRequest).digest('hex')}`;
  const hmac = (keyData, value) => createHmac('sha256', keyData).update(value).digest();
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${config.secretKey}`, date), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response=await pinnedHttpsRequest(validated,target,{method,headers:{...headers,Authorization:authorization},body:['GET','HEAD'].includes(method)?Buffer.alloc(0):body,maxResponseBytes,expectedBody});
  if (!response.ok) throw new Error(`S3 返回 ${response.status}`);
  return response;
}
async function uploadWebdav(config, key, body, test = false) {
  const validated=await assertPublicHttps(config.url),base=validated.url,dir=String(config.directory||'shendu').replace(/^\/+|\/+$/g,'');
  const target=new URL(base.href);target.pathname=`${base.pathname.replace(/\/$/,'')}/${dir.split('/').map(encodeURIComponent).join('/')}/${encodeURIComponent(key)}`;target.search='';target.hash='';
  const auth = 'Basic ' + Buffer.from(`${config.username}:${config.password}`).toString('base64');
  const response=await pinnedHttpsRequest(validated,target,{method:'PUT',headers:{Authorization:auth,'Content-Type':'application/octet-stream'},body});
  if (!response.ok) throw new Error(`WebDAV 返回 ${response.status}`);
  if(!test){
    await pinnedHttpsRequest(validated,target,{method:'GET',headers:{Authorization:auth},expectedBody:body});
    return;
  }
  if (test) {
    let validationError=null;
    try{const check=await pinnedHttpsRequest(validated,target,{headers:{Authorization:auth}});if(!check.ok||!check.body.equals(body))throw new Error('WebDAV 读回校验失败')}catch(error){validationError=error}
    try{const removed=await pinnedHttpsRequest(validated,target,{method:'DELETE',headers:{Authorization:auth}});if(!removed.ok&&!validationError)throw new Error(`WebDAV 测试文件清理失败（${removed.status}）`)}catch(error){if(!validationError)throw error}
    if(validationError)throw validationError;
  }
}
const activeExternalBackupUsers = new Set();
async function runExternalBackup(target, test = false) {
  if(activeExternalBackupUsers.has(target.user_id)||activeExternalBackupUsers.size>=4)throw Object.assign(new Error('已有备份任务正在运行，请稍后再试'),{status:429,code:'backup_busy'});
  activeExternalBackupUsers.add(target.user_id);
  try {
    const targetScope=target.id?`backup-target:${target.user_id}:${target.id}`:'';
    const config=normalizeBackupConfig(target.kind,decryptSecret(target.encrypted_config,targetScope));const password=getBackupPassword(target.user_id);
    if (!password) throw new Error('请先设置个人备份密码');
    const body = test ? randomBytes(64) : createBackupBuffer(target.user_id, password);
    const key = test ? `connection-test-${randomUUID()}.bin` : accountBackupFilename();
    if (target.kind === 'webdav') await uploadWebdav(config, key, body, test);
    else {
      await s3Request(config, key, 'PUT', body);
      if(!test)await s3Request(config,key,'GET',undefined,{expectedBody:body});
      if (test) {
        let validationError=null;
        try{const check=await s3Request(config,key,'GET');if(!check.body.equals(body))throw new Error('S3 读回校验失败')}catch(error){validationError=error}
        try{await s3Request(config,key,'DELETE')}catch(error){if(!validationError)throw error}
        if(validationError)throw validationError;
      }
    }
  } finally { activeExternalBackupUsers.delete(target.user_id); }
}

function backupRunMetadata(run,target){
  const known=run.message==='备份成功'||run.message==='定时备份成功';
  const operation=run.operation==='backup'?'backup':!run.operation&&known?'backup':'legacy';
  return {operation,target_name:safeText(run.target_name||target?.name||'',80),target_kind:['s3','webdav'].includes(run.target_kind)?run.target_kind:target?.kind||'',trigger:['manual','scheduled'].includes(run.trigger)?run.trigger:run.message==='定时备份成功'?'scheduled':known?'manual':'unknown'};
}
function pruneBackupRuns(stamp=new Date()){
  return db.prepare(`DELETE FROM backup_runs WHERE created_at<? OR operation!='backup' OR status NOT IN ('success','error')`).run(backupHistoryCutoff(stamp)).changes;
}
function backupTargetRevision(target){
  // A completed run updates runtime fields without changing the destination.
  const {id,user_id,name,kind,encrypted_config,schedule,schedule_time,schedule_weekday,enabled,updated_at}=target;
  return createHash('sha256').update(JSON.stringify([id,user_id,name,kind,encrypted_config,schedule,schedule_time,schedule_weekday,enabled,updated_at])).digest('hex');
}
function safeBackupTarget(target){
  const name=maybeDecryptText(target.name,dataScope('backup-target-name',target.user_id,target.id),'');
  const lastError=target.last_error?maybeDecryptText(target.last_error,dataScope('backup-target-error',target.user_id,target.id),''):null;
  const result={id:target.id,revision:backupTargetRevision(target),name,kind:target.kind,...normalizeBackupSchedule(target),enabled:target.enabled,last_run_at:target.last_run_at,last_success_at:target.last_success_at,last_error:lastError,created_at:target.created_at};
  try{
    const config=decryptSecret(target.encrypted_config,dataScope('backup-target',target.user_id,target.id));
    result.config=target.kind==='s3'?{endpoint:config.endpoint,region:config.region,bucket:config.bucket,directory:config.directory,pathStyle:config.pathStyle===true}:{url:config.url,username:config.username,directory:config.directory};
  }catch{result.config={}}
  return result;
}
function saveBackupOutcome(target,status,message,trigger='manual',scheduled=null) {
  const stamp=now(),success=status==='success';
  const sanitized=String(message||'')
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi,'[已脱敏地址]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g,'[已脱敏地址]')
    .replace(/\[[0-9a-f:]{3,}\](?::\d+)?/gi,'[已脱敏地址]')
    .replace(/(\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ECONNRESET)\s+)[^\s]+/gi,'$1[已脱敏主机]');
  const cleanMessage=safeText(sanitized,300);
  const canSeal=typeof encryptData==='function'&&typeof decryptData==='function'&&typeof dataScope==='function'&&typeof isEncryptedData==='function'&&typeof masterKey!=='undefined'&&Boolean(masterKey);
  const targetName=safeText(canSeal&&isEncryptedData(target.name)?String(decryptData(target.name,dataScope('backup-target-name',target.user_id,target.id))||''):target.name,80);
  const storedError=success?null:(canSeal?encryptData(cleanMessage,dataScope('backup-target-error',target.user_id,target.id)):cleanMessage);
  const runId=randomUUID();
  const storedRunMessage=canSeal?encryptData(cleanMessage,dataScope('backup-run-message',target.user_id,runId)):cleanMessage;
  const storedTargetName=canSeal?encryptData(targetName,dataScope('backup-run-target',target.user_id,runId)):targetName;
  let pruned=0;
  db.exec('BEGIN IMMEDIATE');
  try{
    const fields=success?'last_run_at=?,last_success_at=?,last_error=NULL':'last_run_at=?,last_error=?';
    const values=success?[stamp,stamp]:[stamp,storedError];
    const leaseFields=scheduled?',last_scheduled_slot=?,schedule_claim_token=NULL,schedule_claim_until=NULL':'';
    if(scheduled)values.push(scheduled.slot);
    values.push(target.id,target.user_id,target.kind,target.encrypted_config);
    if(scheduled)values.push(scheduled.claimToken);
    const updated=db.prepare(`UPDATE backup_targets SET ${fields}${leaseFields} WHERE id=? AND user_id=? AND kind=? AND encrypted_config=?${scheduled?' AND schedule_claim_token=?':''}`).run(...values);
    if(updated.changes!==1){db.exec('ROLLBACK');return false}
    db.prepare(`INSERT INTO backup_runs(id,target_id,user_id,status,message,created_at,operation,target_name,target_kind,trigger_kind) VALUES(?,?,?,?,?,?,'backup',?,?,?)`).run(runId,target.id,target.user_id,status,storedRunMessage,stamp,storedTargetName,target.kind,trigger);
    pruned=Number(pruneBackupRuns(new Date(stamp))||0);
    appendActivity(target.user_id,success?'backup_success':'backup_failed',{targetKind:target.kind},stamp);
    db.exec('COMMIT');
  }catch(error){try{db.exec('ROLLBACK')}catch{}throw error}
  if(pruned>0&&typeof scrubDatabaseFreePages==='function')scrubDatabaseFreePages();
  return true;
}

function staticFile(req, res, pathname) {
  if(!['GET','HEAD'].includes(req.method||'GET'))return false;
  let relative;try{relative=pathname==='/'?'index.html':decodeURIComponent(pathname.slice(1))}catch{throw Object.assign(new Error('页面地址格式不正确'),{status:400})}
  const file = resolve(PUBLIC_DIR, relative);
  if (!file.startsWith(`${PUBLIC_DIR}${sep}`) || !existsSync(file)) return false;
  const info=statSync(file);if(info.isDirectory())return false;
  const types = { '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.pack':'application/octet-stream','.wasm':'application/wasm','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.jpeg':'image/jpeg','.ico':'image/x-icon','.ttf':'font/ttf','.woff2':'font/woff2' };
  const isHtml = extname(file) === '.html';
  const noCache = isHtml || pathname === '/iphone-client/manifest.json' || pathname === '/iphone-client/version.json';
  const versioned = !noCache && /[?&]v=/.test(String(req.url || ''));
  res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Content-Length':info.size, 'Cache-Control': noCache ? 'no-cache' : versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' });
  if(req.method==='HEAD')res.end();else createReadStream(file).on('error',()=>{if(!res.headersSent)res.writeHead(500);res.destroy()}).pipe(res);return true;
}

const usernameCollision = value => {
  const target = String(value || '').trim().normalize('NFKC').toLowerCase();
  if (!target) return false;
  for (const row of db.prepare('SELECT username FROM users').all()) {
    if (String(row.username || '').trim().normalize('NFKC').toLowerCase() === target) return true;
  }
  return false;
};

async function api(req, res, url) {
  const method = req.method || 'GET';
  // Decode the explicit legacy segment only. Keep ordinary IDs byte-for-byte
  // compatible, including existing clients that already send a percent sign.
  const legacy=/^\/api\/records\/legacy\/~([^/]+)(\/complete|\/verify)?$/.exec(url.pathname);
  let legacyId;
  if(legacy){
    try{legacyId=decodeURIComponent(legacy[1])}catch{}
    if(!validStoredRecordId(legacyId))return error(res,400,'记录编号不正确');
  }
  const path=legacy?'/api/records/_'+(legacy[2]||''):url.pathname;
  const fetchSite=String(req.headers['sec-fetch-site']||'').toLowerCase();
  if(fetchSite&&!['same-origin','none'].includes(fetchSite))return error(res,403,'已阻止跨站接口请求','csrf');
  if (!['GET','HEAD','OPTIONS'].includes(method)) {
    const origin=String(req.headers.origin||''),referer=String(req.headers.referer||'');
    if(origin||referer){
      const expectedHost=String(req.headers.host||'').toLowerCase();
      const forwardedProto=TRUST_PROXY?String(req.headers['x-forwarded-proto']||'').split(',').map(v=>v.trim().toLowerCase()).filter(Boolean).at(-1):'';
      const secureDefault=COOKIE_SECURE||Boolean(req.socket?.encrypted);
      const expectedProtocol=['http','https'].includes(forwardedProto)?forwardedProto:(secureDefault?'https':'http');
      let sourceUrl;try{sourceUrl=new URL(origin||referer)}catch{return error(res,403,'已阻止来源不明的写入','csrf')}
      if(sourceUrl.host.toLowerCase()!==expectedHost||sourceUrl.protocol!==`${expectedProtocol}:`)return error(res,403,'已阻止跨站写入','csrf');
    }
  }
  if (path === '/api/auth/state' && method === 'GET') {
    const user = sessionUser(req); const count = db.prepare(`SELECT COUNT(*) AS n FROM users`).get().n;
    const sync=user&&url.searchParams.get('sync')==='1'?{cacheEpoch:cacheEpoch(user.id),receiptIndex:true}:{};
    return json(res, 200, { user: cleanUser(user), firstRun: count === 0, registrationOpen: db.prepare(`SELECT value FROM schema_meta WHERE key='public_registration'`).get().value === 'true', ...sync });
  }
  if (path === '/api/auth/register' && method === 'POST') {
    if (limited(req,'register',8,3600000)) return error(res,429,'尝试次数过多，请稍后再试');
    const body = await readJson(req); const count = db.prepare(`SELECT COUNT(*) AS n FROM users`).get().n;
    const open = db.prepare(`SELECT value FROM schema_meta WHERE key='public_registration'`).get().value === 'true';
    if (count > 0 && !open) return error(res,403,'公开注册已关闭');
    if(count>=MAX_USERS)return error(res,403,'本站账户数量已达上限');
    if (!checkUsername(body.username)) return error(res,400,'用户名需为 3–32 个汉字、字母、数字或 _ . -');
    if (!checkPasswordShape(body.password)) return error(res,400,'密码需为 15–128 个字符');
    if(!masterKey)return error(res,503,masterKeyError||'服务器数据加密密钥暂不可用','data_key_unavailable');
    const cleanName = body.username.trim(), stamp = now();
    const user = { id: randomUUID(), username: cleanName, display_name: safeText(body.displayName || cleanName,32), role: count === 0 ? 'superadmin' : 'member', status: 'active', session_version: 1, created_at: stamp };
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare(`SELECT 1 FROM users WHERE username=? COLLATE NOCASE`).get(cleanName)||usernameCollision(cleanName)){db.exec('ROLLBACK');return error(res,409,'这个用户名已经存在')}
      db.prepare(`INSERT INTO users(id,username,display_name,password_hash,role,created_at) VALUES(?,?,?,?,?,?)`).run(user.id,user.username,user.display_name,hashPassword(body.password),user.role,stamp);
      putSetting(user.id,'stage',defaultStage());putSetting(user.id,'theme',defaultTheme());
      if(count===0)db.prepare(`UPDATE schema_meta SET value='false' WHERE key='public_registration'`).run();
      db.exec('COMMIT');
    }catch(registerError){try{db.exec('ROLLBACK')}catch{}throw registerError}
    createSession(res,user);
    return json(res,201,{ user: cleanUser(user) });
  }
  if (path === '/api/auth/login' && method === 'POST') {
    if (limited(req,'login-total',60,15*60000)) return error(res,429,'登录尝试过多，请 15 分钟后再试');
    const body=await readJson(req),loginName=String(body.username||'').trim(),loginBucket=createHash('sha256').update(loginName.toLocaleLowerCase()).digest('hex').slice(0,24);
    if (limited(req,`login:${loginBucket}`,12,15*60000)) return error(res,429,'登录尝试过多，请 15 分钟后再试');
    const user = db.prepare(`SELECT * FROM users WHERE username=? COLLATE NOCASE`).get(loginName);
    const passwordMatches=verifyPassword(body.password||'',user?.password_hash||DUMMY_PASSWORD_HASH);
    if (!user || !passwordMatches) return error(res,401,'用户名或密码不正确');
    if (user.status !== 'active') return error(res,403,'该账户已停用'); createSession(res,user); return json(res,200,{user:cleanUser(user),...(setting(user.id,'finance_receipt_storage',null)?.config?{reloadForStorage:true}:{})});
  }
  const expectedAccount=req.headers['x-shendu-account-id'];
  if (path === '/api/auth/logout' && method === 'POST') {
    const actor=sessionUser(req),token=parseCookies(req).shendu_session;
    if(actor&&expectedAccount!==undefined&&expectedAccount!==actor.id)return error(res,401,'登录账户已切换，请重新登录原账户','account_changed');
    if(token){const remove=()=>db.prepare(`DELETE FROM sessions WHERE token_hash=?`).run(createHash('sha256').update(token).digest('hex'));if(actor)withActivity(actor.id,'logout',{},remove);else remove()}
    setSessionCookie(res,'',0); return json(res,200,{ok:true});
  }
  const user = requireUser(req,res); if (!user) return;
  // The session cookie may have been replaced in another tab since the UI loaded.
  if(expectedAccount!==undefined&&expectedAccount!==user.id)return error(res,401,'登录账户已切换，请重新登录原账户','account_changed');
  req.authUser=user;
  if(path==='/api/date-marks'&&method==='GET')return json(res,200,readDateMarks(user.id));
  if(path==='/api/date-marks'&&method==='PUT'){
    const body=await readJson(req,256*1024),entries=normalizeDateMarkEntries(body.entries);
    if(typeof body.revision!=='string'||(body.revision!==''&&!validEntityId(body.revision))||!entries){
      return error(res,400,'日期记录格式不正确，请检查名称、日期和备注。','date_marks_invalid');
    }
    let saved;
    db.exec('BEGIN IMMEDIATE');
    try{
      if(readDateMarks(user.id).revision===body.revision)saved=writeDateMarks(user.id,entries);
      db.exec('COMMIT');
    }catch(writeError){try{db.exec('ROLLBACK')}catch{}throw writeError}
    if(!saved)return error(res,409,'日期记录已在其他页面更新，请刷新后再试。','version_conflict');
    return json(res,200,saved);
  }
  if(path==='/api/finance'||path.startsWith('/api/finance/')){
    if(method==='GET'&&limitedUser(user.id,'finance-read',120,60000))return error(res,429,'读取账目过于频繁，请稍后再试','finance_rate_limited');
    if(method!=='GET'&&limitedUser(user.id,'finance-write',360,3600000))return error(res,429,'记账操作过于频繁，请稍后再试','finance_rate_limited');
    if(await financeReceipts.handle(req,res,url,user))return;
    if(await financeLedger.handle(req,res,url,user))return;
    return error(res,404,'财务接口不存在','not_found');
  }
  if (path === '/api/me' && method === 'GET') {
    const profile={user:cleanUser(user),stage:normalizeStage(setting(user.id,'stage',defaultStage())),theme:normalizeTheme(setting(user.id,'theme',defaultTheme()))};
    // A desktop cold load needs the same restore marker as later index checks.
    profile.cacheEpoch=cacheEpoch(user.id);
    if(url.searchParams.get('sync')==='1'){
      profile.reviewIndex=db.prepare('SELECT id,version,updated_at FROM records WHERE user_id=? ORDER BY period DESC,updated_at DESC').all(user.id);
      profile.receiptIndex=true;
    }
    return json(res,200,profile);
  }
  if (path === '/api/me/password' && method === 'POST') {
    if (limitedUser(user.id,'password',6,3600000)) return error(res,429,'尝试次数过多');
    const body=await readJson(req); if (!verifyPassword(body.currentPassword || '',user.password_hash)) return error(res,400,'当前密码不正确');
    if (!checkPasswordShape(body.newPassword)) return error(res,400,'新密码需为 15–128 个字符');
    withActivity(user.id,'password_updated',{},()=>{db.prepare(`UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=?`).run(hashPassword(body.newPassword),user.id);db.prepare(`DELETE FROM sessions WHERE user_id=?`).run(user.id)});setSessionCookie(res,'',0); return json(res,200,{ok:true,relogin:true});
  }
  if (path === '/api/settings' && method === 'PUT') {
    const body=await readJson(req),response={ok:true};
    const hasStage=Object.hasOwn(body,'stage'),hasTheme=Object.hasOwn(body,'theme');
    if((hasStage&&!isPlainObject(body.stage))||(hasTheme&&!isPlainObject(body.theme)))return error(res,400,'设置内容格式不正确','invalid_settings');
    if(hasStage)response.stage=normalizeStage(body.stage);
    if(hasTheme)response.theme=normalizeTheme(body.theme);
    db.exec('SAVEPOINT settings_activity');
    try{
      const staleStage=hasStage&&Object.hasOwn(body,'expectedStage')&&!isDeepStrictEqual(body.expectedStage,normalizeStage(setting(user.id,'stage',defaultStage())));
      const staleTheme=hasTheme&&Object.hasOwn(body,'expectedTheme')&&!isDeepStrictEqual(body.expectedTheme,normalizeTheme(setting(user.id,'theme',defaultTheme())));
      if(staleStage||staleTheme){
        db.exec('RELEASE settings_activity');
        return error(res,409,'设置已在其他设备更新，请保留你的修改，刷新核对后再保存。','version_conflict');
      }
      if(hasStage){putSetting(user.id,'stage',response.stage);appendActivity(user.id,'stage_updated')}
      if(hasTheme){putSetting(user.id,'theme',response.theme);appendActivity(user.id,'preferences_updated')}
      db.exec('RELEASE settings_activity');
    }catch(writeError){db.exec('ROLLBACK TO settings_activity; RELEASE settings_activity');throw writeError}
    return json(res,200,response);
  }
  if(path==='/api/activity'&&method==='GET'){
    const date=url.searchParams.has('date')?url.searchParams.get('date'):null,cursor=url.searchParams.get('cursor'),scope=['admin','superadmin'].includes(user.role)?'site':'personal';
    if(date!==null&&!validIsoDate(date))return error(res,400,'请选择有效的日志日期','activity_date_invalid');
    const args=[now()];let where='e.created_at<=?';
    if(scope==='personal'){where+=' AND e.user_id=?';args.push(user.id)}
    if(date!==null){const start=new Date(`${date}T00:00:00+08:00`).toISOString(),end=new Date(Date.parse(start)+86400000).toISOString();where+=' AND e.created_at>=? AND e.created_at<?';args.push(start,end)}
    if(cursor!==null){
      if(!validEntityId(cursor))return error(res,400,'日志分页位置无效，请重新加载','activity_cursor_invalid');
      const anchor=db.prepare(`SELECT e.id,e.created_at FROM activity_events e WHERE e.id=? AND ${where}`).get(cursor,...args);
      if(!anchor)return error(res,404,'日志分页位置不存在，请重新加载','activity_cursor_not_found');
      where+=' AND (e.created_at<? OR (e.created_at=? AND e.id<?))';args.push(anchor.created_at,anchor.created_at,anchor.id);
    }
    const rows=db.prepare(`SELECT e.*,u.username AS actor_name FROM activity_events e JOIN users u ON u.id=e.user_id WHERE ${where} ORDER BY e.created_at DESC,e.id DESC LIMIT 51`).all(...args),entries=rows.slice(0,50).map(activityOut);
    return json(res,200,{date,scope,entries,nextCursor:rows.length>50?entries.at(-1).id:null});
  }
  if (path === '/api/stats' && method === 'GET') {
    const current = todayDate();
    const currentDate = new Date(`${current}T12:00:00Z`);
    const ws = shiftCalendarDate(current, -((currentDate.getUTCDay() + 6) % 7));
    const week = db.prepare(`SELECT COUNT(*) AS n FROM records WHERE user_id=? AND type='daily'
      AND period BETWEEN ? AND ? AND date(period)=period AND status!='draft'`).get(user.id,ws,current).n;
    const pending = db.prepare(`SELECT COUNT(*) AS n FROM records WHERE user_id=? AND status='completed'`).get(user.id).n;
    const total = db.prepare(`SELECT COUNT(*) AS n FROM records WHERE user_id=? AND status IN ('completed','verified')`).get(user.id).n;
    return json(res,200,{week,pending,total});
  }
  if (path === '/api/records' && method === 'GET') {
    const type=url.searchParams.get('type'), status=url.searchParams.get('status'), q=url.searchParams.get('q'); const args=[user.id]; let where='user_id=?';
    if(type&&validRecordType(type)){where+=' AND type=?';args.push(type)} if(status){where+=' AND status=?';args.push(status)}
    let rows=db.prepare(`SELECT * FROM records WHERE ${where} ORDER BY period DESC,updated_at DESC LIMIT ${MAX_RECORDS_PER_USER}`).all(...args).map(clientRecord);
    if(q){const needle=String(q).trim().toLowerCase();rows=rows.filter(row=>`${row.title} ${JSON.stringify(row.data)} ${JSON.stringify(row.verification||{})}`.toLowerCase().includes(needle))}
    return json(res,200,{records:rows});
  }
  if (/^\/api\/records\/[^/]+$/.test(path) && method === 'GET') {
    const id=legacyId??path.split('/')[3]; const row=db.prepare(`SELECT * FROM records WHERE id=? AND user_id=?`).get(id,user.id); if(!row)return error(res,404,'记录不存在'); return json(res,200,{record:clientRecord(row)});
  }
  if (/^\/api\/records\/[^/]+$/.test(path) && method === 'DELETE') {
    const body=await readJson(req),id=legacyId??path.split('/')[3],row=db.prepare(`SELECT status,version,type,period FROM records WHERE id=? AND user_id=?`).get(id,user.id);
    if(!row)return error(res,404,'记录不存在或已被删除','record_not_found');
    if(row.status!=='draft')return error(res,409,'已提交的记录不能删除','locked');
    if(!Number.isSafeInteger(body.version)||body.version<1)return error(res,400,'请提供有效的草稿版本后重试','invalid_record_version');
    if(body.version!==row.version)return error(res,409,'这条草稿已在其他设备更新，请刷新后再删除','version_conflict');
    const deleted=withActivity(user.id,'draft_deleted',{recordType:row.type,period:row.period},()=>db.prepare(`DELETE FROM records WHERE id=? AND user_id=? AND status='draft' AND version=?`).run(id,user.id,body.version));
    if(deleted.changes!==1)return error(res,409,'这条草稿状态已变化，请刷新后再试','version_conflict');
    scrubDatabaseFreePages();
    return json(res,200,{ok:true});
  }
  if (path === '/api/records' && method === 'PUT') {
    const body=await readJson(req); if(!validRecordType(body.type)||typeof body.period!=='string'||!body.period)return error(res,400,'记录类型或周期不正确');
    if(body.period!==currentPeriodFor(body.type))return error(res,400,currentPeriodMessage(body.type),'period_locked');
    if(body.id&&!validStoredRecordId(body.id))return error(res,400,'记录编号不正确');
    const id=body.id||randomUUID(), existing=db.prepare(`SELECT * FROM records WHERE id=? AND user_id=?`).get(id,user.id);
    if(body.id&&!existing)return error(res,404,'记录不存在或已被删除','record_not_found');
    if(existing&&existing.status!=='draft')return error(res,409,'已完成的记录不能修改','locked');
    if(existing&&(existing.type!==body.type||existing.period!==String(body.period)))return error(res,409,'已保存草稿的类型和周期不能更改，请重新打开原记录','record_identity_conflict');
    if(existing&&(!Number.isSafeInteger(body.version)||body.version<1))return error(res,400,'请提供有效的草稿版本后重试','invalid_record_version');
    if(existing&&body.version!==existing.version)return error(res,409,'这条记录已在其他设备更新，请刷新后再继续','version_conflict');
    if(existing)assertRecordVersionCanAdvance(existing.version);
    if(!existing&&body.type!=='decision'&&db.prepare(`SELECT 1 FROM records WHERE user_id=? AND type=? AND period=?`).get(user.id,body.type,body.period))return error(res,409,'这个周期已有复盘记录，请刷新后打开原记录','period_conflict');
    if((existing||Object.hasOwn(body,'data'))&&!isPlainObject(body.data))return error(res,400,'复盘内容格式不正确','invalid_record_data');
    const stamp=now(),cleanData=body.data??{};
    delete cleanData.financeSnapshot;
    if('financeDraft' in cleanData){const draft=normalizeFinanceDraft(cleanData.financeDraft);if(body.type==='daily'&&draft)cleanData.financeDraft=draft;else delete cleanData.financeDraft}
    if('templateSnapshot' in cleanData){const snapshot=normalizeTemplateSnapshot(cleanData.templateSnapshot,body.type);if(snapshot)cleanData.templateSnapshot=snapshot;else delete cleanData.templateSnapshot}
    if(Buffer.byteLength(JSON.stringify(cleanData))>MAX_RECORD_DATA_BYTES)return error(res,413,'单条复盘内容过大，请精简后再保存','record_too_large');
    if(!existing&&db.prepare(`SELECT COUNT(*) AS n FROM records WHERE user_id=?`).get(user.id).n>=MAX_RECORDS_PER_USER)return error(res,403,`每个账户最多保存 ${MAX_RECORDS_PER_USER} 条复盘记录`,'record_limit_reached');
    const data=encryptData(cleanData,dataScope('record',user.id,id,'data')),title=encryptData(safeText(body.title||'',200),dataScope('record',user.id,id,'title'));
    if(accountRecordBytes(user.id)-recordStoredBytes(existing)+Buffer.byteLength(data)+Buffer.byteLength(title)>MAX_ACCOUNT_CONTENT_BYTES)return error(res,413,'账户复盘内容已达到存储上限','account_storage_limit');
    try{
      const saved=withActivity(user.id,'draft_saved',{recordType:body.type,period:body.period},()=>{
        if(existing)return db.prepare(`UPDATE records SET title=?,data=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND status='draft' AND version=?`).run(title,data,stamp,id,user.id,body.version);
        return db.prepare(`INSERT INTO records(id,user_id,type,period,title,data,status,version,created_at,updated_at) VALUES(?,?,?,?,?,?,'draft',1,?,?)`).run(id,user.id,body.type,body.period,title,data,stamp,stamp);
      });
      if(saved.changes!==1)return error(res,409,'这条草稿状态已变化，请刷新后再试','version_conflict');
    }
    catch(saveError){if(!existing&&body.type!=='decision'&&saveError.errcode===2067&&db.prepare(`SELECT 1 FROM records WHERE user_id=? AND type=? AND period=?`).get(user.id,body.type,body.period))return error(res,409,'这个周期已有复盘记录，请刷新后打开原记录','period_conflict');throw saveError}
    return json(res,200,{record:clientRecord(db.prepare(`SELECT * FROM records WHERE id=?`).get(id))});
  }
  if (/^\/api\/records\/[^/]+\/complete$/.test(path) && method === 'POST') {
    // Older clients sent no body. New clients identify the exact reviewed
    // version; both paths wait for the body and revalidate the session.
    const body=req.headers['content-type']||req.headers['transfer-encoding']||Number(req.headers['content-length']||0)>0?await readJson(req):(await readBody(req,0),{});
    if(sessionUser(req)?.id!==user.id)return error(res,401,'登录已失效，请重新登录','unauthorized');
    const id=legacyId??path.split('/')[3], row=db.prepare(`SELECT * FROM records WHERE id=? AND user_id=?`).get(id,user.id); if(!row)return error(res,404,'记录不存在'); if(row.status!=='draft')return error(res,409,'记录已经完成');
    if(row.period!==currentPeriodFor(row.type))return error(res,400,currentPeriodMessage(row.type),'period_locked');
    if(Object.hasOwn(body,'version')&&(!Number.isSafeInteger(body.version)||body.version<1))return error(res,400,'请提供有效的草稿版本后重试','invalid_record_version');
    if(Object.hasOwn(body,'version')&&body.version!==row.version)return error(res,409,'这条草稿已在其他设备更新，请重新打开并核对后再提交','version_conflict');
    assertRecordVersionCanAdvance(row.version);
    const decoded=recordOut(row),data=decoded.data,normalizedSnapshot=normalizeTemplateSnapshot(data.templateSnapshot,row.type);
    const stage=normalizedSnapshot?null:normalizeStage(setting(user.id,'stage',defaultStage()));
    const snapshot=normalizedSnapshot||{version:1,review:{...stage.reviewTemplates[row.type],...(row.type==='daily'?{financeEnabled:false}:{})},action:stage.actionTemplate};
    const required=reviewQuestions(row.type,snapshot.review).filter(question=>question.required).map(question=>question.id);
    const earliest=verificationMinimum(row.type,todayDate());
    const hasText=value=>typeof value==='string'&&value.trim().length>0;
    const missing=required.some(k=>!Array.isArray(data.answers?.[k])||!data.answers[k].some(hasText))||!hasText(data.action)||(row.type==='daily'&&!hasText(data.ifCondition))||!hasText(data.ifThen)||!validIsoDate(data.verifyDate)||data.verifyDate<earliest||(row.type==='decision'&&!decoded.title.trim());
    if(missing)return error(res,400,`请先完成所有必填项，并确认预期验证日期不早于 ${earliest}`);
    if(row.type==='daily'&&snapshot.review.financeEnabled&&financeDraftPending(data.financeDraft))return error(res,400,'请先确认入账或清空尚未保存的花销','finance_draft_pending');
    data.templateSnapshot=snapshot;
    const completed=withActivity(user.id,'review_completed',{recordType:row.type,period:row.period},()=>{
      if(row.type==='daily'&&snapshot.review.financeEnabled)data.financeSnapshot=financeLedger.snapshot(user.id,row.period);else delete data.financeSnapshot;
      if(row.type==='daily'&&snapshot.review.financeEnabled&&Buffer.byteLength(JSON.stringify(data))>MAX_RECORD_DATA_BYTES)throw Object.assign(new Error('加入当日财务快照后复盘内容过大，请精简正文后再提交；已入账账目仍然保留'),{status:413,code:'record_too_large'});
      const stamp=now(),storedData=encryptData(data,dataScope('record',user.id,id,'data'));
      if(accountRecordBytes(user.id)-Buffer.byteLength(row.data)+Buffer.byteLength(storedData)>MAX_ACCOUNT_CONTENT_BYTES)throw Object.assign(new Error('账户复盘内容已达到存储上限'),{status:413,code:'account_storage_limit'});
      return db.prepare(`UPDATE records SET data=?,status='completed',version=version+1,completed_at=?,updated_at=? WHERE id=? AND user_id=? AND status='draft' AND version=?`).run(storedData,stamp,stamp,id,user.id,row.version);
    });if(completed.changes!==1)return error(res,409,'这条草稿状态已变化，请重新打开并核对后再提交','version_conflict');return json(res,200,{record:clientRecord(db.prepare(`SELECT * FROM records WHERE id=?`).get(id))});
  }
  if (/^\/api\/records\/[^/]+\/verify$/.test(path) && method === 'POST') {
    const id=legacyId??path.split('/')[3],body=await readJson(req),row=db.prepare(`SELECT * FROM records WHERE id=? AND user_id=?`).get(id,user.id);if(!row)return error(res,404,'记录不存在');if(row.status!=='completed')return error(res,409,'只有待验证记录可以提交结果');
    if(Object.hasOwn(body,'version')&&body.version!==row.version)return error(res,409,'这条行动已在其他设备更新，请重新打开核对后再验证','version_conflict');
    assertRecordVersionCanAdvance(row.version);
    const earliest=verificationMinimum(row.type,todayDate(new Date(row.completed_at||row.created_at)));
    if(todayDate()<earliest)return error(res,400,`最早可在 ${earliest} 提交验证结果`,'verification_too_early');
    if(!safeText(body.result).trim()||!safeText(body.adjustment).trim()||(row.type==='decision'&&(!['好','差'].includes(body.outcome)||!['好','差'].includes(body.process))))return error(res,400,'请完整填写验证结果');
    const stamp=now(),decoded=recordOut(row),verification=encryptData({result:safeText(body.result),adjustment:safeText(body.adjustment),outcome:row.type==='decision'?body.outcome:null,process:row.type==='decision'?body.process:null,expectedDate:decoded.data.verifyDate||null,actualAt:stamp},dataScope('record',user.id,id,'verification'));
    if(accountRecordBytes(user.id)-Buffer.byteLength(row.verification||'')+Buffer.byteLength(verification)>MAX_ACCOUNT_CONTENT_BYTES)return error(res,413,'账户复盘内容已达到存储上限','account_storage_limit');
    const updated=withActivity(user.id,'action_verified',{recordType:row.type,period:row.period},()=>db.prepare(`UPDATE records SET status='verified',verification=?,verified_at=?,updated_at=?,version=version+1 WHERE id=? AND user_id=? AND status='completed' AND version=?`).run(verification,stamp,stamp,id,user.id,row.version));
    if(updated.changes!==1)return error(res,409,'这条行动已经被其他请求验证，请刷新后查看','already_verified');
    return json(res,200,{record:clientRecord(db.prepare(`SELECT * FROM records WHERE id=?`).get(id))});
  }
  if (path === '/api/backup/password' && method === 'POST') {
    if (limitedUser(user.id,'backup-password',20,3600000)) return error(res,429,'设置备份密码过于频繁，请稍后再试');
    const body=await readJson(req);
    if(body.passwordRevision!==undefined&&body.passwordRevision!==backupPasswordRevision(user.id))return error(res,409,'备份密码已在其他设备更新，请刷新备份页核对。','backup_password_changed');
    if(activeExternalBackupUsers.has(user.id))return error(res,409,'外部备份正在进行，请完成后再修改密码。','backup_busy');
    if(!checkPasswordShape(body.password))return error(res,400,'备份密码需为 15–128 个字符');
    withActivity(user.id,'backup_password_updated',{},()=>putSetting(user.id,'backup_secret',encryptSecret({password:body.password,createdAt:now()},dataScope('backup-secret',user.id))));
    return json(res,200,{ok:true});
  }
  if (path === '/api/backup/status' && method === 'GET') return json(res,200,{...getBackupStatus(user.id),passwordRevision:backupPasswordRevision(user.id)});
  if (path === '/api/backup/export' && method === 'POST') {
    if(limitedUser(user.id,'backup-export',12,3600000))return error(res,429,'备份导出次数过多，请稍后再试');
    const {passwordRevision}=await readJson(req);
    if(passwordRevision!==undefined&&passwordRevision!==backupPasswordRevision(user.id))return error(res,409,'备份密码已变更，请刷新备份页并确认新密码后再导出。','backup_password_changed');
    const password=getBackupPassword(user.id); if(!password)return error(res,400,'请先设置备份密码'); const body=createBackupBuffer(user.id,password);
    appendActivity(user.id,'data_exported');
    const filename=accountBackupFilename();
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename="shendu-account-${todayDate()}.shendu"; filename*=UTF-8''${encodeURIComponent(filename)}`,'Content-Length':body.length,'Cache-Control':'no-store'}); return res.end(body);
  }
  if (path === '/api/data/inspect' && method === 'POST') {
    if (limitedUser(user.id,'backup-inspect',20,3600000)) return error(res,429,'备份校验次数过多，请稍后再试');
    const body=await readJson(req,MAX_BACKUP_REQUEST_BYTES);
    try {
      const file=backupTextFrom(body.encryptedBackup);
      const parsed=parseBackupBuffer(file,backupPasswordFrom(body.password));
      const preview=inspectRestore('account',user.id,file,()=>backupPreview(parsed,user));
      if(!checkUsername(preview.ownerUsername))return error(res,400,'这份备份没有可验证的所属用户名，无法恢复。请先在原账户恢复后重新导出新版备份。','backup_owner_missing');
      return json(res,200,preview);
    } catch(e) { if(e instanceof TypeError||e instanceof SyntaxError||e?.errcode)return error(res,400,'无法校验这份备份','backup_inspect_failed'); return error(res,e.status||400,e.message||'无法校验这份备份',backupErrorCode(e,'backup_inspect_failed')); }
  }
  if (path === '/api/data/import' && method === 'POST') {
    if (limitedUser(user.id,'backup-import',10,3600000)) return error(res,429,'备份恢复次数过多，请稍后再试');
    const body=await readJson(req,MAX_BACKUP_REQUEST_BYTES);
    if (!['merge','replace'].includes(body.mode)) return error(res,400,'请选择安全合并或完整恢复','backup_mode_required');
    if (body.mode==='replace'&&body.confirmation!=='RESTORE') return error(res,400,'完整恢复需要再次确认','backup_replace_confirmation_required');
    try {
      const file=backupTextFrom(body.encryptedBackup);
      const parsed=parseBackupBuffer(file,backupPasswordFrom(body.password));
      assertBackupOwner(user,parsed,body.sourceUsername);
      const preview=backupPreview(parsed,user);
      const restored=applyBackup(user,parsed,body.mode,file,body.restoreRevision);
      return json(res,200,{ok:true,mode:body.mode,...preview,restored});
    } catch(e) { if(e instanceof TypeError||e instanceof SyntaxError||e?.errcode)return error(res,400,'无法恢复这份备份','backup_import_failed'); return error(res,e.status||400,e.message||'无法恢复这份备份',backupErrorCode(e,'backup_import_failed')); }
  }
  if (path === '/api/admin/site-backup/export' && method === 'POST') {
    if(user.role!=='superadmin')return error(res,403,'只有超级管理员可以导出整站备份','forbidden');
    if(limitedUser(user.id,'site-backup-export',4,3600000))return error(res,429,'整站备份导出次数过多，请稍后再试');
    const body=await readJson(req);
    if(!verifyPassword(body.currentPassword||'',user.password_hash))return error(res,400,'当前超级管理员登录密码不正确','current_password_invalid');
    if(!checkPasswordShape(body.backupPassword))return error(res,400,'整站备份密码需为 15–128 个字符');
    try{
      const backup=createSiteBackupBuffer(body.backupPassword);
      if(backup.length>MAX_SITE_BACKUP_FILE_BYTES)return error(res,413,'整站备份超过 128 MB，无法通过网页下载');
      appendActivity(user.id,'site_exported');
      const filename=`shendu-site-${beijingFileStamp()}.shendu-site`;
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename="${filename}"`,'Content-Length':backup.length,'Cache-Control':'no-store'});return res.end(backup);
    }catch(e){return error(res,e.status||500,e.message||'整站备份生成失败',e.code||'site_backup_export_failed')}
  }
  if (path === '/api/admin/site-backup/inspect' && method === 'POST') {
    if(user.role!=='superadmin')return error(res,403,'只有超级管理员可以校验整站备份','forbidden');
    if(limitedUser(user.id,'site-backup-inspect',10,3600000))return error(res,429,'整站备份校验次数过多，请稍后再试');
    const body=await readJson(req,MAX_SITE_BACKUP_REQUEST_BYTES);
    try{
      const file=siteBackupTextFrom(body.encryptedBackup);
      const payload=parseSiteBackupBuffer(file,body.backupPassword);
      return json(res,200,inspectRestore('site',user.id,file,()=>siteBackupPreview(payload)));
    }
    catch(e){return error(res,e.status||400,e.message||'无法校验整站备份',e.code||'site_backup_inspect_failed')}
  }
  if (path === '/api/admin/site-backup/restore' && method === 'POST') {
    if(user.role!=='superadmin')return error(res,403,'只有超级管理员可以恢复整站备份','forbidden');
    if(limitedUser(user.id,'site-backup-restore',5,3600000))return error(res,429,'整站恢复尝试次数过多，请稍后再试');
    const body=await readJson(req,MAX_SITE_BACKUP_REQUEST_BYTES);
    if(!verifyPassword(body.currentPassword||'',user.password_hash))return error(res,400,'当前超级管理员登录密码不正确','current_password_invalid');
    if(body.confirmation!=='RESTORE_SITE')return error(res,400,'请确认将完整替换本站全部资料','site_restore_confirmation_required');
    try{
      const file=siteBackupTextFrom(body.encryptedBackup);
      const payload=parseSiteBackupBuffer(file,body.backupPassword),restored=applySiteBackup(payload,user.id,file,body.restoreRevision);
      setSessionCookie(res,'',0);return json(res,200,{ok:true,restored,relogin:true});
    }catch(e){return error(res,e.status||400,e.message||'无法恢复整站备份',e.code||'site_backup_restore_failed')}
  }
  if (path === '/api/backup/targets' && method === 'GET') {
    if(pruneBackupRuns()>0)scrubDatabaseFreePages();
    const targets=db.prepare(`SELECT * FROM backup_targets WHERE user_id=? ORDER BY created_at DESC`).all(user.id).map(safeBackupTarget);
    const runs=db.prepare(`SELECT id,target_id,status,message,created_at,target_name,target_kind,trigger_kind AS 'trigger',operation FROM backup_runs WHERE user_id=? AND operation='backup' AND status IN ('success','error') AND created_at>=? AND created_at<=? ORDER BY created_at DESC,id DESC`).all(user.id,backupHistoryCutoff(),now()).map(row=>({
      ...row,
      message:maybeDecryptText(row.message,dataScope('backup-run-message',user.id,row.id),''),
      target_name:maybeDecryptText(row.target_name,dataScope('backup-run-target',user.id,row.id),'')
    }));
    return json(res,200,{targets,runs});
  }
  if (path === '/api/backup/targets' && method === 'POST') {
    const body=await readJson(req); if(!['webdav','s3'].includes(body.kind))return error(res,400,'目标类型不正确'); if(db.prepare(`SELECT COUNT(*) AS n FROM backup_targets WHERE user_id=?`).get(user.id).n>=8)return error(res,400,'最多设置 8 个外部目标');
    const name=safeText(body.name,80).trim();if(!name)return error(res,400,'请填写备份目标名称');
    let config;try{config=normalizeBackupConfig(body.kind,body.config)}catch(validationError){return error(res,400,validationError.message,'backup_target_invalid')}
    let plan,enabled;try{plan=normalizeBackupSchedule(body);enabled=backupTargetEnabled(body.enabled)}catch(validationError){return error(res,400,validationError.message,'backup_schedule_invalid')}
    const id=randomUUID(),stamp=now();withActivity(user.id,'backup_target_created',{targetKind:body.kind},()=>db.prepare(`INSERT INTO backup_targets(id,user_id,name,kind,encrypted_config,schedule,schedule_time,schedule_weekday,schedule_anchor_at,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,user.id,encryptData(name,dataScope('backup-target-name',user.id,id)),body.kind,encryptSecret(config,dataScope('backup-target',user.id,id)),plan.schedule,plan.scheduleTime,plan.scheduleWeekday,stamp,enabled,stamp,stamp));return json(res,201,{id});
  }
  if (/^\/api\/backup\/targets\/[^/]+$/.test(path) && method === 'PATCH') {
    const id=path.split('/')[4], body=await readJson(req), target=db.prepare(`SELECT * FROM backup_targets WHERE id=? AND user_id=?`).get(id,user.id); if(!target)return error(res,404,'备份目标不存在');
    if(body.revision!==undefined&&body.revision!==backupTargetRevision(target))return error(res,409,'备份目标已变更，请刷新备份页核对。','backup_target_changed');
    const kind=['webdav','s3'].includes(body.kind)?body.kind:target.kind;
    let plan,enabled;try{plan=normalizeBackupSchedule(body,target);enabled=backupTargetEnabled(body.enabled,target.enabled)}catch(validationError){return error(res,400,validationError.message,'backup_schedule_invalid')}
    const existingName=maybeDecryptText(target.name,dataScope('backup-target-name',user.id,id),'');
    const name=safeText(body.name||existingName,80).trim();if(!name)return error(res,400,'请填写备份目标名称');
    if(kind!==target.kind&&!body.config)return error(res,400,'切换目标类型时必须重新填写连接配置');
    let encryptedConfig=target.encrypted_config;
    if(body.config){try{encryptedConfig=encryptSecret(normalizeBackupConfig(kind,body.config),dataScope('backup-target',user.id,id))}catch(validationError){return error(res,400,validationError.message,'backup_target_invalid')}}
    const changed=plan.schedule!==target.schedule||plan.scheduleTime!==target.schedule_time||plan.scheduleWeekday!==target.schedule_weekday||(target.enabled===0&&enabled===1),stamp=now();
    const changedConfig=encryptedConfig!==target.encrypted_config;
    const resetLease=changed||changedConfig||enabled!==target.enabled;
    const leaseFields=resetLease?',schedule_claim_token=NULL,schedule_claim_until=NULL':'';
    const outcomeFields=changedConfig?',last_run_at=NULL,last_success_at=NULL,last_error=NULL':'';
    withActivity(user.id,'backup_target_updated',{targetKind:kind},()=>db.prepare(`UPDATE backup_targets SET name=?,kind=?,encrypted_config=?,schedule=?,schedule_time=?,schedule_weekday=?,schedule_anchor_at=?,enabled=?,updated_at=?${leaseFields}${outcomeFields} WHERE id=? AND user_id=?`).run(encryptData(name,dataScope('backup-target-name',user.id,id)),kind,encryptedConfig,plan.schedule,plan.scheduleTime,plan.scheduleWeekday,changed?stamp:target.schedule_anchor_at,enabled,stamp,id,user.id));return json(res,200,{ok:true});
  }
  if (/^\/api\/backup\/targets\/[^/]+$/.test(path) && method === 'DELETE') {
    const id=path.split('/')[4];const target=db.prepare(`SELECT * FROM backup_targets WHERE id=? AND user_id=?`).get(id,user.id);
    if(target){
      const expected=req.headers['x-shendu-target-revision'];
      if(expected!==undefined&&expected!==backupTargetRevision(target))return error(res,409,'备份目标已变更，请刷新备份页核对。','backup_target_changed');
      withActivity(user.id,'backup_target_deleted',{targetKind:target.kind},()=>db.prepare(`DELETE FROM backup_targets WHERE id=? AND user_id=?`).run(id,user.id));
      scrubDatabaseFreePages();
    }
    return json(res,200,{ok:true});
  }
  if (/^\/api\/backup\/targets\/[^/]+\/(test|run)$/.test(path) && method === 'POST') {
    const [,,, ,id,action]=path.split('/'); const target=db.prepare(`SELECT * FROM backup_targets WHERE id=? AND user_id=?`).get(id,user.id); if(!target)return error(res,404,'备份目标不存在');
    const expectedTarget=req.headers?.['x-shendu-target-revision'],expectedPassword=req.headers?.['x-shendu-backup-revision'];
    if(expectedTarget!==undefined&&expectedTarget!==backupTargetRevision(target))return error(res,409,'备份目标已变更，请刷新备份页核对。','backup_target_changed');
    if(expectedPassword!==undefined&&expectedPassword!==backupPasswordRevision(user.id))return error(res,409,'备份密码已变更，请刷新备份页核对。','backup_password_changed');
    if(typeof limitedUser==='function'?limitedUser(user.id,'backup-run',12,3600000):limited(req,'backup-run',12,3600000))return error(res,429,'外部备份操作过多，请稍后再试','backup_rate_limited');
    try{await runExternalBackup(target,action==='test')}
    catch(e){if(action==='run'&&e.code!=='backup_busy')saveBackupOutcome(target,'error',e.message,'manual');return error(res,e.status||400,e.message,e.code||'request_error')}
    if(action==='run'&&!saveBackupOutcome(target,'success','备份成功','manual'))return error(res,409,'备份目标已修改或删除','backup_target_changed');
    return json(res,200,{ok:true});
  }
  if (path === '/api/admin/users' && method === 'GET') {
    if(!['admin','superadmin'].includes(user.role))return error(res,403,'没有权限'); const q=safeText(url.searchParams.get('q')||'',100); return json(res,200,{users:db.prepare(`SELECT id,username,display_name,role,status,created_at FROM users WHERE username LIKE ? OR display_name LIKE ? ORDER BY created_at DESC`).all(`%${q}%`,`%${q}%`).map(cleanUser),registrationOpen:db.prepare(`SELECT value FROM schema_meta WHERE key='public_registration'`).get().value==='true'});
  }
  if (path === '/api/admin/users' && method === 'POST') {
    if(!['admin','superadmin'].includes(user.role))return error(res,403,'没有权限');if(limitedUser(user.id,'user-create',30,3600000))return error(res,429,'创建账户次数过多，请稍后再试');
    const body=await readJson(req),actor=db.prepare(`SELECT role,status FROM users WHERE id=?`).get(user.id);if(!actor||actor.status!=='active'||!['admin','superadmin'].includes(actor.role))return error(res,403,'权限已经变化，请重新登录');
    if(db.prepare(`SELECT COUNT(*) AS n FROM users`).get().n>=MAX_USERS)return error(res,403,'本站账户数量已达上限');
    if(!checkUsername(body.username)||!checkPasswordShape(body.password))return error(res,400,'请检查用户名与密码'); const role=body.role==='admin'&&actor.role==='superadmin'?'admin':'member';
    const cleanName=body.username.trim(),newUserId=randomUUID();db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare(`SELECT 1 FROM users WHERE username=? COLLATE NOCASE`).get(cleanName)||usernameCollision(cleanName)){db.exec('ROLLBACK');return error(res,409,'用户名已存在')}
      db.prepare(`INSERT INTO users(id,username,display_name,password_hash,role,created_at) VALUES(?,?,?,?,?,?)`).run(newUserId,cleanName,safeText(body.displayName||cleanName,32),hashPassword(body.password),role,now());putSetting(newUserId,'stage',defaultStage());putSetting(newUserId,'theme',defaultTheme());db.exec('COMMIT');return json(res,201,{ok:true})
    }
    catch(createError){try{db.exec('ROLLBACK')}catch{}throw createError}
  }
  if (/^\/api\/admin\/users\/[^/]+$/.test(path) && method === 'PATCH') {
    if(!['admin','superadmin'].includes(user.role))return error(res,403,'没有权限'); const id=path.split('/')[4],body=await readJson(req),actor=db.prepare(`SELECT role,status FROM users WHERE id=?`).get(user.id),target=db.prepare(`SELECT * FROM users WHERE id=?`).get(id);
    if(!actor||actor.status!=='active'||!['admin','superadmin'].includes(actor.role))return error(res,403,'权限已经变化，请重新登录');
    if(!target||target.id===user.id||target.role==='superadmin'||(actor.role==='admin'&&target.role==='admin'))return error(res,403,'不能管理该账户');
    if(body.role!==undefined&&actor.role!=='superadmin')return error(res,403,'只有超级管理员可以修改角色');
    if(body.role!==undefined&&!['admin','member'].includes(body.role))return error(res,400,'账户角色不正确','invalid_user_role');
    if(body.status!==undefined&&!['active','disabled'].includes(body.status))return error(res,400,'账户状态不正确','invalid_user_status');
    if(body.password!==undefined&&!checkPasswordShape(body.password))return error(res,400,'密码需为 15–128 个字符');
    const passwordHash=body.password?hashPassword(body.password):null;
    db.exec('BEGIN IMMEDIATE');
    try{
      let updated=false;
      if(body.status!==undefined){db.prepare(`UPDATE users SET status=?,session_version=session_version+1 WHERE id=?`).run(body.status,id);updated=true}
      if(body.role!==undefined){db.prepare(`UPDATE users SET role=?,session_version=session_version+1 WHERE id=?`).run(body.role,id);updated=true}
      if(passwordHash){db.prepare(`UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=?`).run(passwordHash,id);updated=true}
      if(updated)db.prepare(`DELETE FROM sessions WHERE user_id=?`).run(id);
      db.exec('COMMIT');return json(res,200,{ok:true});
    }catch(updateError){try{db.exec('ROLLBACK')}catch{}throw updateError}
  }
  if (/^\/api\/admin\/users\/[^/]+$/.test(path) && method === 'DELETE') {
    if(!['admin','superadmin'].includes(user.role))return error(res,403,'没有权限');
    if(limitedUser(user.id,'user-delete',6,3600000))return error(res,429,'删除验证次数过多，请稍后再试');
    const id=path.split('/')[4],body=await readJson(req),actor=db.prepare(`SELECT role,status,password_hash FROM users WHERE id=?`).get(user.id),target=db.prepare(`SELECT * FROM users WHERE id=?`).get(id);
    if(!actor||actor.status!=='active'||!['admin','superadmin'].includes(actor.role))return error(res,403,'权限已经变化，请重新登录');
    if(!target)return error(res,404,'账户不存在');
    if(target.id===user.id)return error(res,403,'不能删除当前登录账户');
    if(target.role==='superadmin')return error(res,403,'不能删除超级管理员账户');
    if(actor.role==='admin'&&target.role==='admin')return error(res,403,'管理员不能删除其他管理员');
    if(!verifyPassword(body.currentPassword||'',actor.password_hash))return error(res,400,'当前登录密码不正确','current_password_invalid');
    const confirmation=String(body.confirmationUsername||'').trim().normalize('NFKC').toLocaleLowerCase('zh-CN');
    const expected=String(target.username).trim().normalize('NFKC').toLocaleLowerCase('zh-CN');
    if(confirmation!==expected)return error(res,400,'确认用户名与待删除账户不一致','username_confirmation_invalid');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result=db.prepare(`DELETE FROM users WHERE id=?`).run(id);
      if(result.changes!==1)throw new Error('账户删除失败');
      db.exec('COMMIT');
    } catch (deleteError) {
      try{db.exec('ROLLBACK')}catch{}
      throw deleteError;
    }
    scrubDatabaseFreePages();
    return json(res,200,{ok:true,deleted:{username:target.username,displayName:target.display_name}});
  }
  if (path === '/api/admin/registration' && method === 'PUT') {
    if(user.role!=='superadmin')return error(res,403,'只有超级管理员可以修改');
    const body=await readJson(req);
    if(typeof body.open!=='boolean')return error(res,400,'公开注册状态不正确','invalid_registration_state');
    db.prepare(`UPDATE schema_meta SET value=? WHERE key='public_registration'`).run(body.open?'true':'false');
    return json(res,200,{ok:true});
  }
  return error(res,404,'接口不存在','not_found');
}

const server = http.createServer(async (req,res) => {
  res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('X-Frame-Options','DENY'); res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cross-Origin-Resource-Policy','same-origin');res.setHeader('X-Permitted-Cross-Domain-Policies','none');
  if (COOKIE_SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  try {
    const storageOrigins=financeReceipts.storageOrigins(sessionUser(req)?.id).join(' ');
    res.setHeader('Content-Security-Policy',`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob: ${storageOrigins}; connect-src 'self' ${storageOrigins}; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const requestTarget=req.url||'/';if(!requestTarget.startsWith('/')||requestTarget.startsWith('//'))return error(res,400,'请求地址格式不正确');
    const url=new URL(requestTarget,'http://localhost');
    if (url.pathname === '/healthz') {
      const schema=Number(db.prepare(`SELECT value FROM schema_meta WHERE key='schema_version'`).get()?.value||9);
      return masterKey?json(res,200,{ok:true,schema,dataEncryption:'AES-256-GCM'}):json(res,503,{ok:false,schema,error:'data_key_unavailable'});
    }
    if (url.pathname==='/api'||url.pathname.startsWith('/api/')) return await api(req,res,url);
    if (staticFile(req,res,url.pathname)) return;
    if (req.method==='GET'||req.method==='HEAD') return staticFile(req,res,'/');
    return error(res,404,'页面不存在');
  } catch (e) { if(!e.status||e.status>=500)console.error(e);if(!res.headersSent)error(res,e.status||500,e.status?e.message:'服务器暂时无法完成请求',e.code||'server_error');else res.end(); }
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

const cleanup = () => {
  if(pruneBackupRuns()>0)scrubDatabaseFreePages();
  db.prepare(`DELETE FROM sessions WHERE expires_at<?`).run(now());
  const stamp=Date.now();for(const [key,value] of rateMap)if(value.until<stamp)rateMap.delete(key);
};
const scheduledBackups = async () => {
  const targets=db.prepare(`SELECT t.* FROM backup_targets t JOIN users u ON u.id=t.user_id WHERE t.enabled=1 AND t.schedule!='manual' AND u.status='active'`).all();
  for(const target of targets){
    const slot=backupScheduleDue(target);if(!slot)continue;
    // Busy work must not consume this schedule slot. An expiring lease allows
    // a restarted process to retry an interrupted upload, but known terminal
    // outcomes consume the slot once in the same transaction as their log.
    if(activeExternalBackupUsers.has(target.user_id)||activeExternalBackupUsers.size>=4)continue;
    const claimToken=randomUUID(),stamp=now(),claimUntil=new Date(Date.parse(stamp)+5*60000).toISOString();
    // Site restore can keep timestamps and schedules while replacing credentials.
    // Claim only the exact destination loaded before the preceding upload.
    const claimed=db.prepare(`UPDATE backup_targets SET schedule_claim_token=?,schedule_claim_until=?
      WHERE id=? AND user_id=? AND kind=? AND encrypted_config=? AND last_scheduled_slot IS ?
        AND schedule=? AND schedule_time=? AND schedule_weekday=? AND schedule_anchor_at IS ? AND updated_at IS ?
        AND enabled=1 AND (schedule_claim_until IS NULL OR schedule_claim_until<=?)
        AND EXISTS(SELECT 1 FROM users u WHERE u.id=backup_targets.user_id AND u.status='active')`)
      .run(claimToken,claimUntil,target.id,target.user_id,target.kind,target.encrypted_config,target.last_scheduled_slot,
        target.schedule,target.schedule_time,target.schedule_weekday,target.schedule_anchor_at,target.updated_at,stamp);
    if(claimed.changes!==1)continue;
    const scheduled={slot,claimToken};
    try{await runExternalBackup(target,false);saveBackupOutcome(target,'success','定时备份成功','scheduled',scheduled)}
    catch(error){
      if(error.code==='backup_busy'){db.prepare(`UPDATE backup_targets SET schedule_claim_token=NULL,schedule_claim_until=NULL WHERE id=? AND user_id=? AND schedule_claim_token=?`).run(target.id,target.user_id,claimToken);continue}
      try{saveBackupOutcome(target,'error',error.message,'scheduled',scheduled)}catch(saveError){console.error('定时备份状态写入失败',saveError)}
    }
  }
};

let scheduledBackupRunning=false;
const runScheduledBackups=async()=>{if(scheduledBackupRunning)return;scheduledBackupRunning=true;try{await scheduledBackups()}catch(error){console.error('定时备份任务失败',error)}finally{scheduledBackupRunning=false}};
setInterval(cleanup,15*60000).unref();setInterval(runScheduledBackups,60000).unref();cleanup();
server.listen(PORT,'0.0.0.0',()=>console.log(`慎独已启动：http://0.0.0.0:${PORT}`));
void runScheduledBackups();
const shutdown=()=>{server.closeIdleConnections?.();server.close(()=>{db.close();process.exit(0)})}; process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
