import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { randomBytes, createCipheriv, createDecipheriv, pbkdf2Sync, createHmac, createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';
import { atomicCopyFile, atomicWriteFile, validBase64, validateSnapshotDatabase } from '../scripts/backup-safety.mjs';
import { verificationMinimum } from '../public/verification-policy.js';

const appDir = fileURLToPath(new URL('../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'shendu-security-'));
const dataDir = join(root, 'source');
const password = 'audit-login-' + randomBytes(16).toString('hex');
const backupPassword = 'audit-backup-' + randomBytes(16).toString('hex');
const secretText = 'PRIVATE-JOURNAL-' + randomBytes(16).toString('hex');
const passwordFile = join(root, 'password.txt');
writeFileSync(passwordFile, backupPassword + '\n', { mode: 0o600 });
let child, base, cookie, memberCookie, accountBackup, siteBackup, recordId, sourceId;
let logs = '';

async function api(path, { method = 'GET', body, auth = cookie, headers = {} } = {}) {
  const response = await fetch(base + path, {
    method, headers: { Connection: 'close', ...(auth ? { Cookie: auth } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let value; try { value = JSON.parse(text); } catch { value = text; }
  return { status: response.status, value, text, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}
function envelopePayload(text, pass = backupPassword) {
  const x = JSON.parse(text);
  const { tag, data, ...header } = x;
  const key = pbkdf2Sync(pass, Buffer.from(x.kdf.salt, 'base64'), 600000, 32, 'sha256');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(x.cipher.iv, 'base64'), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(JSON.stringify(header))); decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return JSON.parse(gunzipSync(Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()])));
}
function reseal(text, payload) {
  const { tag, data, ...header } = JSON.parse(text);
  header.kdf.salt = randomBytes(16).toString('base64'); header.cipher.iv = randomBytes(12).toString('base64');
  const key = pbkdf2Sync(backupPassword, Buffer.from(header.kdf.salt, 'base64'), 600000, 32, 'sha256');
  const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(header.cipher.iv, 'base64'));
  cipher.setAAD(Buffer.from(JSON.stringify(header)));
  const encrypted = Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify(payload)))), cipher.final()]);
  return JSON.stringify({ ...header, tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') });
}
function cli(command, file, directory = dataDir) {
  return spawnSync(process.execPath, ['scripts/admin-cli.mjs', command, file, '--password-file', passwordFile], {
    cwd: appDir, env: { ...process.env, SHENDU_DATA_DIR: directory, SHENDU_MASTER_KEY: '', SHENDU_MASTER_KEY_PATH: join(directory, 'backup-master.key') }, encoding: 'utf8'
  });
}
before(async () => {
  const listener = net.createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.mjs'], { cwd: appDir, env: { ...process.env, SHENDU_PORT: String(port), SHENDU_DATA_DIR: dataDir, SHENDU_MASTER_KEY: '', SHENDU_MASTER_KEY_PATH: join(dataDir, 'backup-master.key') }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  let ready = false;
  for (let i = 0; i < 150 && !ready; i++) {
    try { ready = (await fetch(base + '/healthz')).ok; } catch {}
    if (!ready) await new Promise(r => setTimeout(r, 20));
  }
  assert.ok(ready, logs);
  const registration = await api('/api/auth/register', { method: 'POST', auth: '', body: { username: 'audit_owner', password } });
  assert.equal(registration.status, 201, registration.text); cookie = registration.cookie; sourceId = registration.value.user.id;
  assert.equal((await api('/api/admin/users', { method: 'POST', body: { username: 'audit_member', password } })).status, 201);
  const member = await api('/api/auth/login', { method: 'POST', auth: '', body: { username: 'audit_member', password } }); memberCookie = member.cookie;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const record = await api('/api/records', { method: 'PUT', body: { type: 'daily', period: today, title: secretText, data: { answers: { today: [secretText] }, journal: secretText, action: '行动', ifCondition: '阻碍', ifThen: '应对', verifyDate: today } } });
  assert.equal(record.status, 200, record.text); recordId = record.value.record.id;
  assert.equal((await api(`/api/records/${recordId}/complete`, { method: 'POST' })).status, 200);
  assert.equal((await api(`/api/records/${recordId}/verify`, { method: 'POST', body: { result: secretText, adjustment: '保留方法' } })).status, 200);
  assert.equal((await api('/api/backup/password', { method: 'POST', body: { password: backupPassword } })).status, 200);
  const exported = await api('/api/backup/export', { method: 'POST', body: {} }); assert.equal(exported.status, 200, exported.text); accountBackup = exported.text;
  const site = await api('/api/admin/site-backup/export', { method: 'POST', body: { currentPassword: password, backupPassword } }); assert.equal(site.status, 200, site.text); siteBackup = site.text;
});
after(async () => {
  if (child && child.exitCode === null) { const stopped = once(child, 'exit'); child.kill('SIGTERM'); await stopped; }
  rmSync(root, { recursive: true, force: true });
});

test('轮播 WebP 素材以正确的媒体类型提供', async () => {
  const response = await fetch(base + '/assets/reel-emotions/emotion-01.webp');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/webp');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
});
test('个人与整站备份不暴露正文或用户名；数据库正文和验证结果使用密文', () => {
  for (const text of [accountBackup, siteBackup]) { assert.ok(!text.includes(secretText)); assert.ok(!text.includes('audit_owner')); }
  const db = new DatabaseSync(join(dataDir, 'shendu.db'), { readOnly: true });
  try { const r = db.prepare('SELECT title,data,verification FROM records WHERE id=?').get(recordId); for (const v of Object.values(r)) assert.ok(v.startsWith('sd1.') && !v.includes(secretText)); }
  finally { db.close(); }
  if (process.platform !== 'win32') assert.equal(statSync(join(dataDir, 'backup-master.key')).mode & 0o777, 0o600);
});
test('个人备份可解密，保留标题、日记、验证内容、状态和模板快照', () => {
  const record = envelopePayload(accountBackup).entries.find(e => e.kind === 'record').value;
  assert.equal(record.title, secretText); assert.equal(record.data.journal, secretText); assert.equal(record.verification.result, secretText); assert.equal(record.status, 'verified'); assert.ok(record.data.templateSnapshot);
});
test('错误密码与篡改的密文、标签、AAD 均不能通过校验', async () => {
  assert.equal((await api('/api/data/inspect', { method: 'POST', body: { encryptedBackup: accountBackup, password: 'wrong-backup-password' } })).status, 400);
  for (const key of ['data', 'tag', 'cipher']) {
    const x = JSON.parse(accountBackup);
    if (key === 'cipher') x.cipher.iv = randomBytes(12).toString('base64'); else { const b = Buffer.from(x[key], 'base64'); b[0] ^= 1; x[key] = b.toString('base64'); }
    assert.equal((await api('/api/data/inspect', { method: 'POST', body: { encryptedBackup: JSON.stringify(x), password: backupPassword } })).status, 400, key);
  }
});
test('非法 Base64 和整包后附加的数据必须被拒绝', async () => {
  const x = JSON.parse(accountBackup); x.data += '!';
  for (const text of [JSON.stringify(x), accountBackup + '\n{"injected":true}']) {
    assert.equal((await api('/api/data/inspect', { method: 'POST', body: { encryptedBackup: text, password: backupPassword } })).status, 400);
  }
});
test('账户隔离与跨账户恢复确认', async () => {
  assert.equal((await api(`/api/records/${recordId}`, { auth: memberCookie })).status, 404);
  assert.equal((await api('/api/admin/site-backup/export', { auth: memberCookie, method: 'POST', body: { currentPassword: password, backupPassword } })).status, 403);
  const body = { encryptedBackup: accountBackup, password: backupPassword, mode: 'merge' };
  assert.equal((await api('/api/data/import', { auth: memberCookie, method: 'POST', body })).status, 403);
  assert.equal((await api('/api/data/import', { auth: memberCookie, method: 'POST', body: { ...body, sourceUsername: 'audit_owner' } })).status, 200);
  const rows = (await api('/api/records', { auth: memberCookie })).value.records;
  assert.equal(rows.length, 1); assert.notEqual(rows[0].id, recordId); assert.equal(rows[0].data.journal, secretText);
});
test('安全合并不能用较新草稿覆盖已锁定记录', async () => {
  const payload = envelopePayload(accountBackup), record = payload.entries.find(e => e.kind === 'record').value;
  record.updated_at = '2099-01-01T00:00:00.000Z'; record.status = 'draft'; record.data.journal = 'overwritten'; record.verification = null;
  const result = await api('/api/data/import', { method: 'POST', body: { encryptedBackup: reseal(accountBackup, payload), password: backupPassword, mode: 'merge' } });
  assert.equal(result.status, 200, result.text);
  assert.equal(result.value.restored, 0);
  const restored = (await api(`/api/records/${recordId}`)).value.record;
  assert.equal(restored.status, 'verified'); assert.equal(restored.data.journal, secretText);
});
test('无效个人恢复不删除旧数据', async () => {
  const before = (await api('/api/records')).text;
  const payload = envelopePayload(accountBackup); payload.entries.find(e => e.kind === 'record').value.type = 'invalid';
  assert.equal((await api('/api/data/import', { method: 'POST', body: { encryptedBackup: reseal(accountBackup, payload), password: backupPassword, mode: 'replace', confirmation: 'RESTORE' } })).status, 400);
  assert.equal((await api('/api/records')).text, before);
});
test('个人替换在写入后触发账户容量限制时整笔回滚', async () => {
  const before = (await api('/api/records')).text;
  const payload = envelopePayload(accountBackup);
  const record = payload.entries.find(entry => entry.kind === 'record').value;
  payload.entries = payload.entries.filter(entry => entry.kind !== 'record');
  for (let i = 0; i < 35; i++) payload.entries.push({ kind: 'record', value: {
    ...record, id: `44444444-4444-4444-8444-${String(i + 1).padStart(12, '0')}`,
    type: 'decision', period: '2026-09-28', status: 'draft', verification: null,
    completed_at: null, verified_at: null, data: { journal: 'x'.repeat(960 * 1024) }
  } });
  const backup = reseal(accountBackup, payload);
  const result = await api('/api/data/import', { method: 'POST', body: { encryptedBackup: backup, password: backupPassword, mode: 'replace', confirmation: 'RESTORE' } });
  assert.equal(result.status, 400, result.text);
  assert.equal((await api('/api/records')).text, before);
});
test('个人合并和替换时重新编号同一草稿的版本，已有编辑器必须刷新', async () => {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const body = { type: 'decision', period: today, title: '旧草稿', data: { journal: '旧草稿' } };
  const id = '66666666-6666-4666-8666-666666666666', version = 1_000_000;
  const payload = envelopePayload(accountBackup), source = payload.entries.find(entry => entry.kind === 'record').value;
  const draft = { ...source, ...body, id, version, status: 'draft', verification: null, verified_at: null, completed_at: null };
  payload.entries.push({ kind: 'record', value: draft });
  const seeded = await api('/api/data/import', { method: 'POST', body: { encryptedBackup: reseal(accountBackup, payload), password: backupPassword, mode: 'merge' } });
  assert.equal(seeded.status, 200, seeded.text);
  assert.equal((await api(`/api/records/${id}`)).value.record.version, version);
  Object.assign(draft, { title: '恢复草稿', data: { journal: '恢复内容' }, updated_at: new Date(Date.now() + 60_000).toISOString(), version: 1 });
  const encryptedBackup = reseal(accountBackup, payload);
  let openVersion = version;
  for (const mode of ['merge', 'replace']) {
    const imported = await api('/api/data/import', { method: 'POST', body: { encryptedBackup, password: backupPassword, mode, confirmation: 'RESTORE' } });
    assert.equal(imported.status, 200, imported.text);
    assert.equal(imported.value.restored, mode === 'merge' ? 1 : 2);
    const staleSave = await api('/api/records', { method: 'PUT', body: { ...body, id, version: openVersion } });
    assert.equal(staleSave.status, 409, staleSave.text);
    const restored = (await api(`/api/records/${id}`)).value.record;
    assert.equal(restored.data.journal, '恢复内容');
    assert.equal(restored.version, openVersion + 1);
    openVersion = restored.version;
  }
  assert.equal(openVersion, 1_000_002);
  const site = await api('/api/admin/site-backup/export', { method: 'POST', body: { currentPassword: password, backupPassword } });
  assert.equal(site.status, 200, site.text);
  assert.equal((await api('/api/admin/site-backup/inspect', { method: 'POST', body: { backupPassword, encryptedBackup: site.text } })).status, 200);
  const siteRestored = await api('/api/admin/site-backup/restore', { method: 'POST', body: { currentPassword: password, backupPassword, confirmation: 'RESTORE_SITE', encryptedBackup: site.text } });
  assert.equal(siteRestored.status, 200, siteRestored.text);
  const login = await api('/api/auth/login', { method: 'POST', auth: '', body: { username: 'audit_owner', password } });
  assert.equal(login.status, 200, login.text);
  cookie = login.cookie;
  assert.equal((await api(`/api/records/${id}`)).value.record.version, openVersion);
});
test('整站校验和恢复均拒绝重复复盘周期，既有账户、记录和会话保持可用', async () => {
  const before = (await api('/api/records')).text, payload = envelopePayload(siteBackup);
  payload.records.push({ ...payload.records[0], id: '11111111-1111-4111-8111-111111111111' });
  const encryptedBackup = reseal(siteBackup, payload);
  for (const operation of ['inspect', 'restore']) {
    const result = await api(`/api/admin/site-backup/${operation}`, { method: 'POST', body: { encryptedBackup, currentPassword: password, backupPassword, confirmation: 'RESTORE_SITE' } });
    assert.equal(result.status, 400, result.text);
    assert.equal(result.value.error, 'site_backup_invalid_record');
    assert.match(result.value.message, /重复周期/);
  }
  assert.equal((await api('/api/records')).text, before);
});
test('整站校验严格识别公开注册开关，旧备份可缺省', async () => {
  const payload = envelopePayload(siteBackup);
  const inspect = value => api('/api/admin/site-backup/inspect', { method: 'POST', body: { backupPassword, encryptedBackup: reseal(siteBackup, value) } });
  const invalid = await inspect({ ...payload, publicRegistration: 'false' });
  assert.equal(invalid.status, 400);
  assert.match(invalid.value.message, /公开注册状态/);
  delete payload.publicRegistration;
  const missing = await inspect(payload);
  assert.equal(missing.status, 200, missing.text);
});
test('网页整站恢复能恢复原账户、加密记录并注销旧会话', async () => {
  assert.equal((await api('/api/admin/site-backup/restore', { method: 'POST', body: { encryptedBackup: siteBackup, currentPassword: password, backupPassword, confirmation: 'RESTORE_SITE' } })).status, 200);
  assert.equal((await api('/api/records')).status, 401);
  const login = await api('/api/auth/login', { method: 'POST', auth: '', body: { username: 'audit_owner', password } }); cookie = login.cookie;
  const record = (await api(`/api/records/${recordId}`)).value.record; assert.equal(record.status, 'verified'); assert.equal(record.data.journal, secretText);
});
test('服务器快照往返恢复可解密；数据库与密钥匹配', () => {
  const file = join(root, 'snapshot.shendu-db'); assert.equal(cli('snapshot', file).status, 0);
  const envelope=JSON.parse(readFileSync(file,'utf8')),snapshotKey=pbkdf2Sync(backupPassword,Buffer.from(envelope.salt,'base64'),600000,32,'sha256'),snapshotDecipher=createDecipheriv('aes-256-gcm',snapshotKey,Buffer.from(envelope.iv,'base64'));
  snapshotDecipher.setAAD(Buffer.from(envelope.format));snapshotDecipher.setAuthTag(Buffer.from(envelope.tag,'base64'));
  const snapshotPayload=JSON.parse(gunzipSync(Buffer.concat([snapshotDecipher.update(Buffer.from(envelope.data,'base64')),snapshotDecipher.final()])));
  const sourceDb=new DatabaseSync(join(dataDir,'shendu.db'),{readOnly:true});try{assert.equal(snapshotPayload.schemaVersion,Number(sourceDb.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get().value))}finally{sourceDb.close()}
  const dest = join(root, 'restored'); assert.equal(cli('restore', file, dest).status, 0);
  const restoredKey = readFileSync(join(dest, 'backup-master.key')); assert.deepEqual(restoredKey, readFileSync(join(dataDir, 'backup-master.key')));
  const db = new DatabaseSync(join(dest, 'shendu.db'), { readOnly: true });
  try {
    const record = db.prepare('SELECT * FROM records WHERE id=?').get(recordId);
    const [, iv, tag, data] = record.data.split('.'), key = Buffer.from(restoredKey.toString().trim(), 'hex');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`shendu:data:v1:record:${sourceId}:${recordId}:data`)); decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    assert.equal(JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()])).journal, secretText);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  } finally { db.close(); }
});
test('快照兼容旧数据库，并认证每个财务表的账户、编号和密文', () => {
  const db = new DatabaseSync(':memory:'), key = randomBytes(32);
  const seal = (value, scope) => {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`shendu:data:v1:${scope}`));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return `sd1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
  };
  try {
    db.exec(`CREATE TABLE schema_meta(key,value); INSERT INTO schema_meta VALUES('data_encryption','AES-256-GCM'); CREATE TABLE records(id,user_id,title,data,verification); CREATE TABLE user_settings(user_id,key,value); CREATE TABLE backup_targets(encrypted_config);`);
    db.prepare('INSERT INTO user_settings VALUES(?,?,?)').run('owner', 'theme', seal({ reduceMotion: false }, 'setting:owner:theme'));
    assert.doesNotThrow(() => validateSnapshotDatabase(db, key.toString('hex')), 'legacy snapshots have no finance tables');
    assert.throws(() => validateSnapshotDatabase(db, randomBytes(32).toString('hex')), /内部密钥与快照数据库不匹配/);
    for (const [table, identity, scope] of [
      ['finance_entries', 'id', 'finance-entry:owner:item'],
      ['finance_categories', 'id', 'finance-category:owner:item'],
      ['finance_days', 'date', 'finance-day:owner:item'],
      ['finance_receipts', 'id', 'finance-receipt:owner:item:data']
    ]) {
      db.exec(`CREATE TABLE ${table}(user_id,${identity},data)`);
      const stored = seal({ marker: table }, scope);
      db.prepare(`INSERT INTO ${table} VALUES(?,?,?)`).run('owner', 'item', stored);
      assert.doesNotThrow(() => validateSnapshotDatabase(db, key.toString('hex')), table);
      const parts = stored.split('.'), tag = Buffer.from(parts[2], 'base64url'); tag[0] ^= 1; parts[2] = tag.toString('base64url');
      db.prepare(`UPDATE ${table} SET data=?`).run(parts.join('.'));
      assert.throws(() => validateSnapshotDatabase(db, key.toString('hex')), /内部密钥与快照数据库不匹配/, `${table} rejects a changed authentication tag`);
      db.prepare(`UPDATE ${table} SET data=?,user_id=?`).run(stored, 'another-owner');
      assert.throws(() => validateSnapshotDatabase(db, key.toString('hex')), /内部密钥与快照数据库不匹配/, `${table} rejects ciphertext moved across owners`);
      db.prepare(`UPDATE ${table} SET user_id=?,${identity}=?`).run('owner', 'another-item');
      assert.throws(() => validateSnapshotDatabase(db, key.toString('hex')), /内部密钥与快照数据库不匹配/, `${table} rejects ciphertext moved across identities`);
      db.exec(`DELETE FROM ${table}`);
    }
  } finally { db.close(); }
});
test('财务密文损坏时快照创建与恢复均停止，保留原输出和目标数据', () => {
  const file = join(root, 'snapshot.shendu-db'), directory = join(root, 'finance-corrupt-source');
  assert.equal(cli('restore', file, directory).status, 0);
  const dbFile = join(directory, 'shendu.db'), masterKeyFile = join(directory, 'backup-master.key');
  const db = new DatabaseSync(dbFile), receiptId = '55555555-5555-4555-8555-555555555555';
  try {
    db.prepare('INSERT INTO finance_receipts(id,user_id,hash,ready,data,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(receiptId, sourceId, 'a'.repeat(64), 0, 'sd1.corrupted.corrupted.corrupted', 1, new Date().toISOString(), new Date().toISOString());
  } finally { db.close(); }
  const beforeSource = readFileSync(dbFile), beforeSourceKey = readFileSync(masterKeyFile), output = join(root, 'preserved-output.shendu-db');
  writeFileSync(output, 'existing-backup-bytes');
  const failedSnapshot = cli('snapshot', output, directory);
  assert.notEqual(failedSnapshot.status, 0); assert.match(failedSnapshot.stderr, /内部密钥与快照数据库不匹配/);
  assert.equal(readFileSync(output, 'utf8'), 'existing-backup-bytes');
  assert.deepEqual(readFileSync(dbFile), beforeSource); assert.deepEqual(readFileSync(masterKeyFile), beforeSourceKey);
  const envelope = JSON.parse(readFileSync(file, 'utf8')), envelopeKey = pbkdf2Sync(backupPassword, Buffer.from(envelope.salt, 'base64'), 600000, 32, 'sha256');
  const decipher = createDecipheriv('aes-256-gcm', envelopeKey, Buffer.from(envelope.iv, 'base64')); decipher.setAAD(Buffer.from(envelope.format)); decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const payload = JSON.parse(gunzipSync(Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()])));
  payload.database = beforeSource.toString('base64'); envelope.iv = randomBytes(12).toString('base64');
  const cipher = createCipheriv('aes-256-gcm', envelopeKey, Buffer.from(envelope.iv, 'base64')); cipher.setAAD(Buffer.from(envelope.format));
  envelope.data = Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify(payload)))), cipher.final()]).toString('base64'); envelope.tag = cipher.getAuthTag().toString('base64');
  const corruptSnapshot = join(root, 'finance-corrupt.shendu-db'); writeFileSync(corruptSnapshot, JSON.stringify(envelope));
  const destination = join(root, 'finance-preserved-target'); assert.equal(cli('restore', file, destination).status, 0);
  const targetDb = join(destination, 'shendu.db'), targetKey = join(destination, 'backup-master.key'), beforeDb = readFileSync(targetDb), beforeKey = readFileSync(targetKey);
  const failedRestore = cli('restore', corruptSnapshot, destination);
  assert.notEqual(failedRestore.status, 0); assert.match(failedRestore.stderr, /内部密钥与快照数据库不匹配/);
  assert.deepEqual(readFileSync(targetDb), beforeDb); assert.deepEqual(readFileSync(targetKey), beforeKey);
});
test('快照拒绝截短认证标签和错误密码', () => {
  const x = JSON.parse(readFileSync(join(root, 'snapshot.shendu-db'), 'utf8')); x.tag = Buffer.from(x.tag, 'base64').subarray(0, 4).toString('base64');
  const file = join(root, 'truncated.shendu-db'); writeFileSync(file, JSON.stringify(x));
  assert.notEqual(cli('restore', file, join(root, 'truncated-target')).status, 0);
  const original = readFileSync(passwordFile); writeFileSync(passwordFile, 'a-different-backup-password');
  try { assert.notEqual(cli('restore', join(root, 'snapshot.shendu-db'), join(root, 'wrong-password')).status, 0); }
  finally { writeFileSync(passwordFile, original); }
});
test('快照必须拒绝与现有密文不匹配的主密钥', () => {
  const keyFile = join(dataDir, 'backup-master.key'), original = readFileSync(keyFile), file = join(root, 'bad-key.shendu-db');
  writeFileSync(keyFile, randomBytes(32).toString('hex') + '\n');
  try { assert.notEqual(cli('snapshot', file).status, 0); assert.ok(!existsSync(file)); }
  finally { writeFileSync(keyFile, original); }
});

test('已认证但内含错误主密钥的快照不能替换现有数据库', () => {
  const x = JSON.parse(readFileSync(join(root, 'snapshot.shendu-db'), 'utf8'));
  const key = pbkdf2Sync(backupPassword, Buffer.from(x.salt, 'base64'), 600000, 32, 'sha256');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(x.iv, 'base64'), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(x.format)); decipher.setAuthTag(Buffer.from(x.tag, 'base64'));
  const payload = JSON.parse(gunzipSync(Buffer.concat([decipher.update(Buffer.from(x.data, 'base64')), decipher.final()])));
  payload.masterKey = randomBytes(32).toString('hex'); x.iv = randomBytes(12).toString('base64');
  const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(x.iv, 'base64')); cipher.setAAD(Buffer.from(x.format));
  x.data = Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify(payload)))), cipher.final()]).toString('base64'); x.tag = cipher.getAuthTag().toString('base64');
  const file = join(root, 'wrong-internal-key.shendu-db'); writeFileSync(file, JSON.stringify(x));
  const dest = join(root, 'restored'), dbFile = join(dest, 'shendu.db'), keyFile = join(dest, 'backup-master.key');
  const beforeDb = readFileSync(dbFile), beforeKey = readFileSync(keyFile);
  assert.notEqual(cli('restore', file, dest).status, 0); assert.deepEqual(readFileSync(dbFile), beforeDb); assert.deepEqual(readFileSync(keyFile), beforeKey);
});
test('主密钥及快照写入失败保留旧文件；输出不能覆盖数据库或密钥', () => {
  const file = join(root, 'atomic.txt'); writeFileSync(file, 'previous');
  assert.throws(() => atomicWriteFile(file, Symbol('invalid data'))); assert.equal(readFileSync(file, 'utf8'), 'previous');
  assert.throws(() => atomicCopyFile(join(root, 'missing-copy-source'), file)); assert.equal(readFileSync(file, 'utf8'), 'previous');
  for (const output of [join(dataDir, 'shendu.db'), join(dataDir, 'backup-master.key'), passwordFile]) assert.notEqual(cli('snapshot', output).status, 0);
});
test('快照输出拒绝 SQLite 边车文件和目录别名，原数据库与密钥保持不变', () => {
  const snapshot = join(root, 'output-guard.shendu-db'), directory = join(root, 'output-guard-data');
  assert.equal(cli('snapshot', snapshot).status, 0);
  assert.equal(cli('restore', snapshot, directory).status, 0);
  const database = join(directory, 'shendu.db'), key = join(directory, 'backup-master.key');
  const beforeDatabase = readFileSync(database), beforeKey = readFileSync(key);
  const alias = join(root, 'output-guard-alias');
  symlinkSync(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const output of [database + '-wal', database + '-shm', database + '-journal', database + '.before-restore', key + '.before-restore', join(alias, 'shendu.db'), join(alias, 'backup-master.key')]) {
    const result = cli('snapshot', output, directory);
    assert.notEqual(result.status, 0, output);
    assert.match(result.stderr, /备份输出不能覆盖/);
    assert.deepEqual(readFileSync(database), beforeDatabase);
    assert.deepEqual(readFileSync(key), beforeKey);
  }
  assert.equal(existsSync(database + '-wal'), false);
  assert.equal(existsSync(database + '-shm'), false);
});
test('重做服务器恢复前完整保留原数据库和原密钥两份副本', () => {
  const snapshot = join(root, 'snapshot.shendu-db'), directory = join(root, 'snapshot-restore-pair');
  assert.equal(cli('restore', snapshot, directory).status, 0);
  const database = join(directory, 'shendu.db'), key = join(directory, 'backup-master.key');
  const before = new DatabaseSync(database);
  try {
    before.exec("UPDATE schema_meta SET value='false' WHERE key='public_registration';");
  } finally { before.close(); }
  const previousKey = readFileSync(key);
  assert.equal(cli('restore', snapshot, directory).status, 0);
  assert.deepEqual(readFileSync(key + '.before-restore'), previousKey);
  const previous = new DatabaseSync(database + '.before-restore', { readOnly: true });
  try {
    assert.equal(previous.prepare("SELECT value FROM schema_meta WHERE key='public_registration'").get().value, 'false');
  } finally { previous.close(); }
});
test('网页整站导出检查解压上限，避免生成无法导入的高压缩率文件', () => {
  const source = readFileSync(join(appDir, 'server.mjs'), 'utf8');
  const implementation = source.slice(source.indexOf('function createSiteBackupBuffer('), source.indexOf('function siteBackupTextFrom('));
  const context = { Buffer, randomBytes, pbkdf2Sync, createCipheriv, gzipSync, MAX_SITE_BACKUP_REQUEST_BYTES: 1024, siteBackupPayload: () => ({ journal: 'x'.repeat(1024) }), validateSiteBackupPayload: () => {} };
  assert.throws(() => runInNewContext(implementation + ';createSiteBackupBuffer("test-password-for-export")', context), e => e.status === 413);
});
test('个人及外部备份共用可恢复的解压和文件大小边界，超限不上传且释放任务', async () => {
  const source = readFileSync(join(appDir, 'server.mjs'), 'utf8');
  const builder = source.slice(source.indexOf('function createBackupBuffer('), source.indexOf('const validTime ='));
  const parser = source.slice(source.indexOf('function parseCurrentEnvelope('), source.indexOf('function parseBackupBuffer('));
  const external = source.slice(source.indexOf('const activeExternalBackupUsers ='), source.indexOf('function saveBackupOutcome('));
  const profile = { username: 'audit_backup_limit' }, payload = { profile, records: [{ data: { journal: '复盘'.repeat(1000) } }], stage: {}, theme: {}, finance: { entries: [{ note: '账本'.repeat(1000) }] }, exportedAt: '2026-11-18T00:00:00.000Z' };
  let uploads = 0;
  const context = {
    Buffer, randomBytes, pbkdf2Sync, createCipheriv, createDecipheriv, gzipSync, gunzipSync,
    MAX_BACKUP_REQUEST_BYTES: 64 * 1024, MAX_BACKUP_FILE_BYTES: 64 * 1024,
    exportPayload: () => payload, prepareBackup: () => {}, hasFinanceData: value => Boolean(value), checkUsername: value => value === profile.username,
    validBackupCipherFields: value => validBase64(value.kdf?.salt, 16) && validBase64(value.cipher?.iv, 12) && validBase64(value.tag, 16) && validBase64(value.data),
    normalizeBackupConfig: (_kind, config) => config, decryptSecret: config => config,
    getBackupPassword: () => backupPassword, accountBackupFilename: () => 'synthetic-backup.shendu',
    uploadWebdav: async () => { uploads++; }, s3Request: async (_config,_key,method,_body,options) => {
      if (method==='PUT') uploads++;
      else { assert.equal(method,'GET'); assert.ok(Buffer.isBuffer(options.expectedBody)); }
    }
  };
  const functions = runInNewContext(builder + parser + external + ';({createBackupBuffer,parseCurrentEnvelope,runExternalBackup})', context);
  const valid = functions.createBackupBuffer('owner', backupPassword), decoded = envelopePayload(valid);
  assert.equal(functions.parseCurrentEnvelope(JSON.parse(valid), backupPassword).entries.length, decoded.entries.length);
  const expandedBytes = Buffer.byteLength(JSON.stringify(decoded));
  context.MAX_BACKUP_REQUEST_BYTES = expandedBytes; context.MAX_BACKUP_FILE_BYTES = valid.length;
  assert.doesNotThrow(() => functions.parseCurrentEnvelope(JSON.parse(functions.createBackupBuffer('owner', backupPassword)), backupPassword), 'exact limits remain recoverable');
  const tooLarge = error => error.status === 413 && error.code === 'backup_limit_exceeded' && /服务器整站快照/.test(error.message);
  for (const kind of ['webdav', 's3']) {
    const target = { user_id: kind, kind, encrypted_config: {} }, before = uploads;
    context.MAX_BACKUP_REQUEST_BYTES = expandedBytes - 1;
    assert.throws(() => functions.createBackupBuffer(kind, backupPassword), tooLarge);
    await assert.rejects(functions.runExternalBackup(target), tooLarge);
    assert.equal(uploads, before, 'expanded over-limit backups never reach storage');
    context.MAX_BACKUP_REQUEST_BYTES = expandedBytes; context.MAX_BACKUP_FILE_BYTES = valid.length - 1;
    assert.throws(() => functions.createBackupBuffer(kind, backupPassword), tooLarge);
    await assert.rejects(functions.runExternalBackup(target), tooLarge);
    assert.equal(uploads, before, 'sealed over-limit backups never reach storage');
    context.MAX_BACKUP_FILE_BYTES = valid.length;
    await functions.runExternalBackup(target);
    assert.equal(uploads, before + 1, 'both failure paths release the account slot for a valid retry');
  }
});
test('旧 v3 与 v2 个人加密备份保持兼容', async () => {
  const payload = envelopePayload(accountBackup), { tag, data, kind, ...header } = JSON.parse(accountBackup);
  header.format = 'shendu-v3'; header.version = 3; payload.version = 3;
  const v3 = reseal(JSON.stringify({ ...header, tag, data }), payload);
  const entries = payload.entries, salt = randomBytes(16), key = pbkdf2Sync(backupPassword, salt, 600000, 64, 'sha256');
  const lines = [JSON.stringify({ format: 'shendu-v2', iterations: 600000, salt: salt.toString('base64'), count: entries.length })];
  for (let i = 0; i < entries.length; i++) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key.subarray(0, 32), iv);
    cipher.setAAD(Buffer.from(`shendu-v2|${i}|${entries.length}`));
    const data = Buffer.concat([cipher.update(JSON.stringify(entries[i])), cipher.final()]);
    lines.push(JSON.stringify({ seq: i, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }));
  }
  lines.push(JSON.stringify({ end: true, count: entries.length, mac: createHmac('sha256', key.subarray(32)).update(lines.join('\n')).digest('base64') }));
  for (const backup of [v3, lines.join('\n')]) assert.equal((await api('/api/data/inspect', { method: 'POST', body: { encryptedBackup: backup, password: backupPassword } })).status, 200);
});
test('旧流式备份保持兼容，并拒绝截断或重排条目', async () => {
  const salt = randomBytes(16), key = pbkdf2Sync(backupPassword, salt, 600000, 32, 'sha256');
  const header = JSON.stringify({ format: 'shendu-stream-v2', kind: 'account', iterations: 600000, salt: salt.toString('hex') });
  const scope = createHash('sha256').update(header).digest('hex');
  const entries = [{ kind: 'metadata', source: { username: 'audit_owner' } }, { kind: 'review', review: { type: 'daily', period: '2026-09-28', data: { journal: secretText } } }, { kind: 'end', total: 1 }];
  const lines = [header, ...entries.map((value, i) => {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(Buffer.from(`shendu:backup-credential:v1:${scope}:${i}`));
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${data.toString('base64url')}`;
  })];
  const inspect = text => api('/api/data/inspect', { method: 'POST', body: { encryptedBackup: text, password: backupPassword } });
  assert.equal((await inspect(lines.join('\n'))).status, 200);
  assert.equal((await inspect(lines.slice(0, -1).join('\n'))).status, 400);
  assert.equal((await inspect([lines[0], lines[2], lines[1], lines[3]].join('\n'))).status, 400);
});
test('固定的五种个人备份格式可逐项恢复中文记录、状态、设置和模板', async () => {
  const names = ['v4', 'v3', 'v2', 'stream-v2', 'encrypted-v1'];
  for (const [index, name] of names.entries()) {
    const encryptedBackup = readFileSync(join(appDir, 'tests', 'fixtures', 'personal', `${name}.shendu`), 'utf8');
    const created = await api('/api/admin/users', { method: 'POST', body: { username: `fixture_member_${index}`, password } });
    assert.equal(created.status, 201, created.text);
    const login = await api('/api/auth/login', { method: 'POST', auth: '', body: { username: `fixture_member_${index}`, password } });
    assert.equal(login.status, 200, login.text);
    const auth = login.cookie;
    const body = { encryptedBackup, password: 'fixture-password-2026', sourceUsername: 'fixture_owner' };
    const inspected = await api('/api/data/inspect', { method: 'POST', auth, body });
    assert.equal(inspected.status, 200, `${name}: ${inspected.text}`);
    assert.equal(inspected.value.format, ({ 'encrypted-v1': 'shendu-encrypted-backup' })[name] || `shendu-${name}`);
    assert.equal(inspected.value.total, 6);
    assert.equal(inspected.value.requiresOwnerConfirmation, true);
    assert.equal(inspected.value.replace.import, 6);
    assert.equal(inspected.value.merge.create, 6);
    if (name.startsWith('stream') || name.startsWith('encrypted')) {
      assert.ok(inspected.value.unsupportedFields.includes('settings.legacyColor'), name);
      assert.ok(inspected.value.unsupportedFields.includes('review.data.oldCustomField'), name);
    }
    const restored = await api('/api/data/import', { method: 'POST', auth, body: { ...body, mode: 'replace', confirmation: 'RESTORE' } });
    assert.equal(restored.status, 200, `${name}: ${restored.text}`);
    assert.equal(restored.value.restored, 6);
    const rows = (await api('/api/records', { auth })).value.records;
    assert.equal(rows.length, 6, name);
    assert.deepEqual(new Set(rows.map(row => row.type)), new Set(['daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'decision']));
    const daily = rows.find(row => row.type === 'daily');
    assert.equal(daily.title, 'daily 中文标题');
    assert.equal(daily.status, 'verified');
    assert.equal(daily.data.journal, 'daily 的日记');
    assert.equal(daily.verification.result, '已完成，中文验证');
    assert.equal(rows.find(row => row.type === 'weekly').status, 'completed');
    assert.equal(rows.find(row => row.type === 'yearly').status, 'draft');
    if (index < 3) assert.equal(daily.data.templateSnapshot.review.pageTitle, '旧模板');
    const me = (await api('/api/me', { auth })).value;
    assert.equal(me.user.displayName, '测试用户');
    assert.equal(me.stage.name, '深度工作');
    assert.equal(me.stage.sleepTarget, 8);
    if (index < 3) { assert.equal(me.stage.reviewTemplates.daily.today, '自己的日课'); assert.equal(me.theme.primary, '#123456'); }
    const repeated = await api('/api/data/import', { method: 'POST', auth, body: { ...body, mode: 'merge' } });
    assert.equal(repeated.status, 200, `${name}: ${repeated.text}`);
    assert.equal(repeated.value.merge.skip, 6);
    assert.equal((await api('/api/records', { auth })).value.records.length, 6);
  }
});
test('固定旧备份的错误密码、截断与篡改返回稳定错误码且不写入数据', async () => {
  const text = readFileSync(join(appDir, 'tests', 'fixtures', 'personal', 'v4.shendu'), 'utf8');
  const before = (await api('/api/records')).text;
  const wrong = await api('/api/data/inspect', { method: 'POST', body: { encryptedBackup: text, password: 'wrong' } });
  assert.equal(wrong.status, 400); assert.equal(wrong.value.error, 'backup_auth_failed');
  const cut = await api('/api/data/inspect', { method: 'POST', body: { encryptedBackup: text.slice(0, -40), password: 'fixture-password-2026' } });
  assert.equal(cut.status, 400); assert.equal(typeof cut.value.error, 'string');
  const tampered = JSON.parse(text); tampered.tag = Buffer.alloc(16, 1).toString('base64');
  const changed = await api('/api/data/import', { method: 'POST', body: { encryptedBackup: JSON.stringify(tampered), password: 'fixture-password-2026', sourceUsername: 'fixture_owner', mode: 'merge' } });
  assert.equal(changed.status, 400); assert.equal(changed.value.error, 'backup_auth_failed');
  assert.equal((await api('/api/records')).text, before);
});
test('已认证但解压超限的个人备份返回容量错误', async () => {
  const payload = envelopePayload(accountBackup);
  payload.entries.find(entry => entry.kind === 'record').value.data.journal = 'x'.repeat(48 * 1024 * 1024);
  const result = await api('/api/data/inspect', { method: 'POST', body: { encryptedBackup: reseal(accountBackup, payload), password: backupPassword } });
  assert.equal(result.status, 400, result.text);
  assert.equal(result.value.error, 'backup_limit_exceeded');
});
test('跨站写入、非当前周期、修改已锁定记录被拒绝', async () => {
  assert.equal((await api('/api/backup/password', { method: 'POST', headers: { Origin: 'https://attacker.invalid' }, body: { password: backupPassword } })).status, 403);
  assert.equal((await api('/api/records', { method: 'PUT', body: { type: 'daily', period: '2099-01-01', data: {} } })).status, 400);
  const record = (await api(`/api/records/${recordId}`)).value.record;
  assert.equal((await api('/api/records', { method: 'PUT', body: record })).status, 409);
});
test('WebDAV 和 S3 的正式备份逐段读回密文，不误报截断、错字节或失败响应，不删除备份对象', async () => {
  const source=readFileSync(join(appDir,'server.mjs'),'utf8');
  const implementation=source.slice(source.indexOf('function pinnedHttpsRequest('),source.indexOf('function backupRunMetadata('));
  const body=randomBytes(2*1024*1024+1),requests=[];
  let failure;
  const context={
    Buffer,URL,net,randomBytes,createHash,createHmac,setTimeout,clearTimeout,
    assertPublicHttps:async url=>({url:new URL(url),addresses:[]}),
    normalizeBackupConfig:(_kind,config)=>config,decryptSecret:value=>value,
    getBackupPassword:()=>backupPassword,createBackupBuffer:()=>body,accountBackupFilename:()=>'test.shendu',
    https:{request(options,callback){
      const req=new EventEmitter();
      req.destroy=error=>{req.emit('error',error);req.emit('close')};
      req.end=bytes=>{
        requests.push([options.method,options.path]);
        const res=new EventEmitter();
        res.statusCode=options.method==='GET'&&failure==='denied'?403:200;
        callback(res);
        if(options.method==='PUT')assert.equal(bytes,body);
        else{
          assert.equal(bytes.length,0);
          res.emit('data',body.subarray(0,101));
          const rest=Buffer.from(body.subarray(101));
          if(failure==='different')rest[1]^=1;
          res.emit('data',failure==='short'?rest.subarray(0,-1):rest);
          if(failure==='extra')res.emit('data',Buffer.from('x'));
        }
        res.emit('end');req.emit('close');
      };
      return req;
    }}
  };
  const run=runInNewContext(implementation+';runExternalBackup',context);
  const config={url:'https://backup.example.com',endpoint:'https://backup.example.com',bucket:'sample',pathStyle:true};
  for(const kind of ['webdav','s3']){
    for(failure of ['short','different','extra','denied',null]){
      requests.length=0;
      const operation=run({user_id:'test',kind,encrypted_config:config});
      if(failure)await assert.rejects(operation,/读回/);
      else await operation;
      assert.deepEqual(requests.map(([method])=>method),['PUT','GET']);
      assert.equal(requests[0][1],requests[1][1]);
    }
  }
});
test('外部备份响应中断或超限只使本次请求失败，正常响应仍可完成', async () => {
  const source = readFileSync(join(appDir, 'server.mjs'), 'utf8');
  const implementation = source.slice(source.indexOf('function pinnedHttpsRequest('), source.indexOf('const awsDate ='));
  for (const failure of ['error', 'closed-error', 'aborted', 'oversize', null]) {
    const response = new EventEmitter(); response.statusCode = 200;
    const request = new EventEmitter(); let callback, cleared = false;
    request.end = () => callback(response);
    request.destroy = error => queueMicrotask(() => { request.emit('error', error); request.emit('close'); });
    const context = {
      Buffer, URL,
      https: { request(_options, onResponse) { callback = onResponse; return request; } },
      setTimeout() { return 1; }, clearTimeout() { cleared = true; }
    };
    const transport = runInNewContext(implementation + ';pinnedHttpsRequest', context);
    const target = new URL('https://backup.acme.org/object');
    const pending = transport({ url: target, addresses: [{ address: '93.184.216.34', family: 4 }] }, target, { maxResponseBytes: 4 });
    if (failure) {
      if (failure === 'closed-error') { request.emit('close'); request.destroy = () => {}; }
      assert.doesNotThrow(() => {
        if (failure === 'error' || failure === 'closed-error') response.emit('error', new Error('connection reset'));
        else if (failure === 'aborted') response.emit('aborted');
        else { response.emit('data', Buffer.from('too large')); response.emit('end'); }
      });
      await assert.rejects(pending, /connection reset|响应中断|返回内容过大/);
    } else {
      response.emit('data', Buffer.from('ok')); response.emit('end'); request.emit('close');
      assert.equal((await pending).body.toString(), 'ok');
    }
    assert.equal(cleared, true, 'request deadline is cleared when the connection closes');
  }
});
test('外部备份在解密和生成文件前限制账户及全局并发，成功失败均释放名额', async () => {
  const source = readFileSync(join(appDir, 'server.mjs'), 'utf8');
  const implementation = source.slice(source.indexOf('const activeExternalBackupUsers ='), source.indexOf('function saveBackupOutcome('));
  let decrypted = 0, generated = 0;
  const uploads = [];
  const context = {
    normalizeBackupConfig(_kind, config) { return config; },
    decryptSecret(config) { decrypted++; if (config === 'invalid') throw new Error('invalid credential'); return config; },
    getBackupPassword() { return 'test-backup-password'; },
    createBackupBuffer() { generated++; return Buffer.from('encrypted backup'); },
    accountBackupFilename() { return 'backup.shendu'; }, randomBytes, randomUUID: () => 'test',
    uploadWebdav() { return new Promise((resolve, reject) => uploads.push({ resolve, reject })); }
  };
  const run = runInNewContext(implementation + ';runExternalBackup', context);
  const target = userId => ({ user_id: userId, kind: 'webdav', encrypted_config: {} });
  const first = [1, 2, 3, 4].map(userId => run(target(userId)));
  const busy = error => error.status === 429 && error.code === 'backup_busy';
  await assert.rejects(run(target(1), true), busy, 'connection tests share the account lock');
  await assert.rejects(run(target(5)), busy, 'four retained bodies is the global limit');
  assert.equal(decrypted, 4, 'busy requests cannot decrypt credentials');
  assert.equal(generated, 4, 'busy requests cannot derive keys or allocate backup bodies');
  assert.equal(uploads.length, 4, 'busy requests cannot reach a remote target');

  uploads[0].resolve(); await first[0];
  const fifth = run(target(5));
  assert.equal(uploads.length, 5, 'successful completion releases the global slot');
  uploads[1].reject(new Error('upload failed'));
  await assert.rejects(first[1], /upload failed/);
  const retry = run(target(2));
  assert.equal(uploads.length, 6, 'failed upload releases its account and global slots');
  for (const upload of uploads.slice(2)) upload.resolve();
  await Promise.all([first[2], first[3], fifth, retry]);

  await assert.rejects(run({ ...target(6), encrypted_config: 'invalid' }), /invalid credential/);
  const preparationRetry = run(target(6));
  assert.equal(uploads.length, 7, 'credential failure releases the slot before any upload');
  uploads[6].resolve(); await preparationRetry;
});
test('外部备份拒绝本机、内网、非 HTTPS 和包含 URL 凭据的地址', async () => {
  for (const url of ['https://127.0.0.1', 'https://0x7f000001', 'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://169.254.169.254', 'http://example.com', 'https://user:pass@example.com']) {
    const result = await api('/api/backup/targets', { method: 'POST', body: { name: 'rejected', kind: 'webdav', config: { url, username: 'user', password: 'secret', directory: 'backups' } } });
    assert.equal(result.status, 400, url);
  }
});
test('已认证的整站备份仍须核对运行记录与备份目标的账户归属', async () => {
  const payload = envelopePayload(siteBackup), owner = payload.users.find(x => x.username === 'audit_owner'), member = payload.users.find(x => x.username === 'audit_member');
  const targetId = '22222222-2222-4222-8222-222222222222';
  payload.targets.push({ id: targetId, user_id: owner.id, name: 'test', kind: 'webdav', schedule: 'manual', config: { url: 'https://example.com/dav', username: 'user', password: 'secret', directory: 'backup' } });
  payload.runs.push({ id: '33333333-3333-4333-8333-333333333333', target_id: targetId, user_id: member.id, status: 'success', message: 'wrong owner' });
  assert.equal((await api('/api/admin/site-backup/inspect', { method: 'POST', body: { encryptedBackup: reseal(siteBackup, payload), backupPassword } })).status, 400);
});
test('密码文件保留首尾空格，不静默改变用户的备份密码', () => {
  const original = readFileSync(passwordFile), withSpaces = ` ${backupPassword} `, file = join(root, 'spaces.shendu-db');
  writeFileSync(passwordFile, withSpaces + '\n');
  try {
    assert.equal(cli('snapshot', file).status, 0);
    const x = JSON.parse(readFileSync(file, 'utf8')), key = pbkdf2Sync(withSpaces, Buffer.from(x.salt, 'base64'), 600000, 32, 'sha256');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(x.iv, 'base64'), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(x.format)); decipher.setAuthTag(Buffer.from(x.tag, 'base64'));
    const clear = gunzipSync(Buffer.concat([decipher.update(Buffer.from(x.data, 'base64')), decipher.final()]));
    assert.equal(JSON.parse(clear).masterKey, readFileSync(join(dataDir, 'backup-master.key'), 'utf8').trim());
  } finally { writeFileSync(passwordFile, original); }
});
test('整站备份可恢复完成后超过草稿上限的正文及旧版周期，个人备份仍可导入', async () => {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const data = { answers: Object.fromEntries(['decision','options','facts','expectation','failure','choice','firstStep'].map(key => [key, ['内容']])), action: '行动', ifThen: '应对', verifyDate: verificationMinimum('decision',today), journal: '' };
  data.journal = 'x'.repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify(data)) - 64);
  const saved = await api('/api/records', { method: 'PUT', body: { type: 'decision', period: today, title: '接近上限的记录', data } });
  assert.equal(saved.status, 200, saved.text.slice(0, 500));
  const decisionId = saved.value.record.id;
  const completed = await api(`/api/records/${decisionId}/complete`, { method: 'POST' });
  assert.equal(completed.status, 200, completed.text.slice(0, 500));
  assert.ok(Buffer.byteLength(JSON.stringify(completed.value.record.data)) > 1024 * 1024);

  const legacyId = 'legacy-record-1';
  const original = (await api(`/api/records/${recordId}`)).value.record;
  const masterKey = Buffer.from(readFileSync(join(dataDir, 'backup-master.key'), 'utf8').trim(), 'hex');
  const seal = (value, field) => {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', masterKey, iv);
    cipher.setAAD(Buffer.from(`shendu:data:v1:record:${sourceId}:${legacyId}:${field}`));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return `sd1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
  };
  const db = new DatabaseSync(join(dataDir, 'shendu.db'));
  try { db.prepare('UPDATE records SET id=?,period=?,title=?,data=?,verification=? WHERE id=?').run(legacyId, '2025-Q1', seal(original.title, 'title'), seal(original.data, 'data'), seal(original.verification, 'verification'), recordId); }
  finally { db.close(); }

  const site = await api('/api/admin/site-backup/export', { method: 'POST', body: { currentPassword: password, backupPassword } });
  assert.equal(site.status, 200, site.text.slice(0, 500));
  const payload = envelopePayload(site.text);
  assert.equal(payload.records.find(row => row.id === legacyId).period, '2025-Q1');
  assert.equal(payload.records.find(row => row.id === decisionId).data.journal, data.journal);
  const inspectedSite = await api('/api/admin/site-backup/inspect', { method: 'POST', body: { encryptedBackup: site.text, backupPassword } });
  assert.equal(inspectedSite.status, 200, inspectedSite.text);

  const personal = await api('/api/backup/export', { method: 'POST', body: {} });
  assert.equal(personal.status, 200, personal.text.slice(0, 500));
  const inspectedPersonal = await api('/api/data/inspect', { method: 'POST', body: { encryptedBackup: personal.text, password: backupPassword } });
  assert.equal(inspectedPersonal.status, 200, inspectedPersonal.text.slice(0, 500));
  const created = await api('/api/admin/users', { method: 'POST', body: { username: 'large_record_restore', password } });
  assert.equal(created.status, 201, created.text);
  const memberLogin = await api('/api/auth/login', { method: 'POST', auth: '', body: { username: 'large_record_restore', password } });
  assert.equal(memberLogin.status, 200, memberLogin.text);
  const imported = await api('/api/data/import', { method: 'POST', auth: memberLogin.cookie, body: { encryptedBackup: personal.text, password: backupPassword, sourceUsername: 'audit_owner', mode: 'merge' } });
  assert.equal(imported.status, 200, imported.text.slice(0, 500));
  const memberRecords = (await api('/api/records', { auth: memberLogin.cookie })).value.records;
  assert.equal(memberRecords.find(row => row.type === 'decision').data.journal, data.journal);

  const invalidPayload = structuredClone(payload);
  invalidPayload.records.find(row => row.id === decisionId).data = null;
  const invalid = await api('/api/admin/site-backup/inspect', { method: 'POST', body: { encryptedBackup: reseal(site.text, invalidPayload), backupPassword } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.value.error, 'site_backup_invalid_record');
  assert.match(invalid.value.message, /复盘数据无效（正文）/);

  const restored = await api('/api/admin/site-backup/restore', { method: 'POST', body: { encryptedBackup: site.text, currentPassword: password, backupPassword, confirmation: 'RESTORE_SITE' } });
  assert.equal(restored.status, 200, restored.text);
  const login = await api('/api/auth/login', { method: 'POST', auth: '', body: { username: 'audit_owner', password } });
  assert.equal(login.status, 200, login.text); cookie = login.cookie;
  assert.equal((await api(`/api/records/${legacyId}`)).value.record.period, '2025-Q1');
  assert.equal((await api(`/api/records/${decisionId}`)).value.record.data.journal, data.journal);
});

test('旧站点决策记录导出后在原账户合并，保留旧编号并且不重复建档', async () => {
  const payload = envelopePayload(siteBackup);
  const record = payload.records[0];
  Object.assign(record, {
    id: 'legacy-decision-1', type: 'decision', status: 'draft', title: '旧版决定',
    verification: null, completed_at: null, verified_at: null, data: { journal: '初稿' }
  });
  const restored = await api('/api/admin/site-backup/restore', { method: 'POST', body: {
    encryptedBackup: reseal(siteBackup, payload), currentPassword: password, backupPassword, confirmation: 'RESTORE_SITE'
  } });
  assert.equal(restored.status, 200, restored.text);
  const login = await api('/api/auth/login', { method: 'POST', auth: '', body: { username: 'audit_owner', password } });
  assert.equal(login.status, 200, login.text);
  cookie = login.cookie;
  const exported = await api('/api/backup/export', { method: 'POST', body: {} });
  assert.equal(exported.status, 200, exported.text);
  const body = { encryptedBackup: exported.text, password: backupPassword, mode: 'merge' };
  const preview = await api('/api/data/inspect', { method: 'POST', body });
  assert.equal(preview.status, 200, preview.text);
  assert.deepEqual(preview.value.merge, { create: 0, update: 0, skip: 1 });
  const personal = envelopePayload(exported.text);
  const draft = personal.entries.find(entry => entry.kind === 'record').value;
  draft.updated_at = new Date(Date.parse(draft.updated_at) + 60_000).toISOString();
  draft.data.journal = '修订稿';
  const revised = { ...body, encryptedBackup: reseal(exported.text, personal) };
  const updated = await api('/api/data/import', { method: 'POST', body: revised });
  assert.equal(updated.status, 200, updated.text);
  assert.deepEqual(updated.value.merge, { create: 0, update: 1, skip: 0 });
  const { records } = (await api('/api/records')).value;
  assert.equal(records.length, 1);
  assert.equal(records[0].id, record.id);
  assert.equal(records[0].data.journal, '修订稿');

  const deleted = await api('/api/records/' + record.id, { method: 'DELETE', body: { version: records[0].version } });
  assert.equal(deleted.status, 200, deleted.text);
  const recovered = await api('/api/data/import', { method: 'POST', body });
  assert.equal(recovered.status, 200, recovered.text);
  assert.deepEqual(recovered.value.merge, { create: 1, update: 0, skip: 0 });
  const [recreated] = (await api('/api/records')).value.records;
  assert.notEqual(recreated.id, record.id);
  const again = await api('/api/data/inspect', { method: 'POST', body: revised });
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(again.value.merge, { create: 0, update: 1, skip: 0 });
  const merged = await api('/api/data/import', { method: 'POST', body: { ...revised, restoreRevision: again.value.restoreRevision } });
  assert.equal(merged.status, 200, merged.text);
  const final = (await api('/api/records')).value.records;
  assert.equal(final.length, 1);
  assert.equal(final[0].id, recreated.id);
  assert.equal(final[0].data.journal, '修订稿');
  assert.equal(final[0].version, recreated.version + 1);
});

test('旧版本已用正文生成编号的决策再次导入时沿用已存记录', async () => {
  const username = 'legacy_merge_member';
  const created = await api('/api/admin/users', { method: 'POST', body: { username, password } });
  assert.equal(created.status, 201, created.text);
  const login = await api('/api/auth/login', { method: 'POST', auth: '', body: { username, password } });
  assert.equal(login.status, 200, login.text);
  const auth = login.cookie;
  const payload = envelopePayload(accountBackup);
  const entry = payload.entries.find(item => item.kind === 'record');
  // Fixed ID produced by the old importer for this exact serialized record.
  const previousId = '5339a2d2-c0ca-8b56-9db0-63e1d6b73bf6';
  const draft = { id: 'legacy-2025-01-01', type: 'decision', period: '2025-01-01', status: 'draft', title: '当年决定', data: { journal: '最初记录' } };
  async function merge(record) {
    entry.value = record;
    const body = { encryptedBackup: reseal(accountBackup, payload), password: backupPassword, sourceUsername: 'audit_owner', mode: 'merge' };
    const response = await api('/api/data/import', { method: 'POST', auth, body });
    assert.equal(response.status, 200, response.text);
    return response.value;
  }
  assert.equal((await merge({ ...draft, id: previousId })).restored, 1);
  const repeated = await merge(draft);
  assert.deepEqual(repeated.merge, { create: 0, update: 0, skip: 1 });
  assert.equal(repeated.restored, 0);
  const { records } = (await api('/api/records', { auth })).value;
  assert.deepEqual(records.map(row => row.id), [previousId]);
});
