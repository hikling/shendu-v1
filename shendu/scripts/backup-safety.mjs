import { constants, openSync, closeSync, writeFileSync, copyFileSync, chmodSync, fsyncSync, renameSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, createDecipheriv } from 'node:crypto';

export function validBase64(value, bytes) {
  if (typeof value !== 'string' || !value.length || (bytes !== undefined && value.length !== Math.ceil(bytes / 3) * 4) || value.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return false;
  const decoded = Buffer.from(value, 'base64');
  return (bytes === undefined || decoded.length === bytes) && decoded.toString('base64') === value;
}

// Write beside the destination so a failed/interrupted write cannot truncate its previous contents.
function replaceWithTemporaryFile(file, prepare) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    prepare(temporary);
    const fd = openSync(temporary, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, file);
    // Windows does not support opening/syncing directories through this fs API.
    // The file itself was synced before rename; keep the directory sync on POSIX.
    if (process.platform !== 'win32') {
      const directory = openSync(dirname(file), 'r');
      try { fsyncSync(directory); } finally { closeSync(directory); }
    }
  } finally {
    try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export function atomicWriteFile(file, contents) {
  replaceWithTemporaryFile(file, temporary => writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 }));
}

export function atomicCopyFile(source, destination) {
  replaceWithTemporaryFile(destination, temporary => {
    copyFileSync(source, temporary, constants.COPYFILE_EXCL);
    chmodSync(temporary, 0o600);
  });
}

// A syntactically valid key is not enough: authenticate every encrypted field in the snapshot.
export function validateSnapshotDatabase(db, keyHex) {
  if (!/^[a-f0-9]{64}$/i.test(keyHex)) throw new Error('快照缺少有效的内部数据加密密钥');
  db.exec('PRAGMA trusted_schema = OFF;');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('trigger','view')").get()) throw new Error('快照数据库包含不支持的触发器或视图');
  const integrity = db.prepare('PRAGMA integrity_check').all();
  if (integrity.length !== 1 || Object.values(integrity[0])[0] !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('快照数据库完整性校验失败');
  // The two foreign keys in backup_runs check existence independently. Also
  // require their owners to agree, as the web restore path does.
  const targetCols = new Set(db.prepare('PRAGMA table_info(backup_targets)').all().map(col => col.name));
  const runCols = new Set(db.prepare('PRAGMA table_info(backup_runs)').all().map(col => col.name));
  if (targetCols.has('id') && targetCols.has('user_id') && runCols.has('target_id') && runCols.has('user_id')) {
    const mismatched = db.prepare(`SELECT 1 FROM backup_runs r
      LEFT JOIN backup_targets t ON t.id=r.target_id AND t.user_id=r.user_id
      WHERE t.id IS NULL LIMIT 1`).get();
    if (mismatched) throw new Error('快照中的备份记录与目标的账户不一致');
  }
  const key = Buffer.from(keyHex, 'hex');
  const encrypted = db.prepare("SELECT value FROM schema_meta WHERE key='data_encryption'").get()?.value === 'AES-256-GCM';
  const content = (value, scope) => {
    if (!String(value).startsWith('sd1.')) {
      if (encrypted) throw new Error('快照中的加密字段缺失');
      if (!scope.endsWith(':title')) JSON.parse(value);
      return;
    }
    const parts = value.split('.'); if (parts.length !== 4) throw new Error('快照中的加密字段格式无效');
    const iv = Buffer.from(parts[1], 'base64url');
    if (iv.length !== 12) throw new Error('快照中的加密字段 IV 无效');
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`shendu:data:v1:${scope}`)); decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
    JSON.parse(Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8'));
  };
  const credential = (value, expectedScope = null) => {
    const x = JSON.parse(value), iv = Buffer.from(x.iv, 'base64');
    if (iv.length !== 12) throw new Error('快照中的凭据 IV 无效');
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    if (x.v === 2) {
      if (!expectedScope) throw new Error('快照中的凭据作用域缺失');
      decipher.setAAD(Buffer.from(`shendu:secret:v2:${expectedScope}`));
    }
    decipher.setAuthTag(Buffer.from(x.tag, 'base64'));
    JSON.parse(Buffer.concat([decipher.update(Buffer.from(x.data, 'base64')), decipher.final()]).toString('utf8'));
  };
  try {
    for (const row of db.prepare('SELECT id,user_id,title,data,verification FROM records').iterate()) {
      for (const field of ['title', 'data', 'verification']) if (field !== 'verification' || row[field] !== null) content(row[field], `record:${row.user_id}:${row.id}:${field}`);
    }
    for (const row of db.prepare('SELECT user_id,key,value FROM user_settings').iterate()) {
      if (row.key === 'backup_secret') { const wrapped = JSON.parse(row.value); if (wrapped) credential(wrapped, `backup-secret:${row.user_id}`); }
      else content(row.value, `setting:${row.user_id}:${row.key}`);
    }
    if (targetCols.has('id') && targetCols.has('user_id')) {
      const cols = ['id', 'user_id', 'encrypted_config', ...(targetCols.has('name') ? ['name'] : []), ...(targetCols.has('last_error') ? ['last_error'] : [])];
      for (const row of db.prepare(`SELECT ${cols.join(',')} FROM backup_targets`).iterate()) {
        credential(row.encrypted_config, `backup-target:${row.user_id}:${row.id}`);
        if (targetCols.has('name') && typeof row.name === 'string' && row.name.startsWith('sd1.')) content(row.name, `backup-target-name:${row.user_id}:${row.id}`);
        if (targetCols.has('last_error') && typeof row.last_error === 'string' && row.last_error.startsWith('sd1.')) content(row.last_error, `backup-target-error:${row.user_id}:${row.id}`);
      }
    } else {
      for (const row of db.prepare('SELECT encrypted_config FROM backup_targets').iterate()) credential(row.encrypted_config);
    }
    if (runCols.size) {
      if (runCols.has('id') && runCols.has('user_id')) {
        const cols = ['id', 'user_id', ...(runCols.has('target_name') ? ['target_name'] : []), ...(runCols.has('message') ? ['message'] : [])];
        if (cols.length > 2) {
          for (const row of db.prepare(`SELECT ${cols.join(',')} FROM backup_runs`).iterate()) {
            if (runCols.has('target_name') && typeof row.target_name === 'string' && row.target_name.startsWith('sd1.')) content(row.target_name, `backup-run-target:${row.user_id}:${row.id}`);
            if (runCols.has('message') && typeof row.message === 'string' && row.message.startsWith('sd1.')) content(row.message, `backup-run-message:${row.user_id}:${row.id}`);
          }
        }
      }
    }
    // Older snapshots predate finance. Authenticate every field when its table
    // exists, using the same owner/identity AAD as the live ledger and receipts.
    for (const [table, identity, scope, suffix] of [
      ['finance_entries', 'id', 'finance-entry', ''],
      ['finance_categories', 'id', 'finance-category', ''],
      ['finance_days', 'date', 'finance-day', ''],
      ['finance_receipts', 'id', 'finance-receipt', ':data']
    ]) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
      for (const row of db.prepare(`SELECT user_id,${identity} AS identity,data FROM ${table}`).iterate()) {
        content(row.data, `${scope}:${row.user_id}:${row.identity}${suffix}`);
      }
    }
  } catch {
    throw new Error('内部密钥与快照数据库不匹配，或加密数据损坏；操作已停止');
  }
}
