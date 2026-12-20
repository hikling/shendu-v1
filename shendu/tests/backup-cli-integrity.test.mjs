import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const cli = fileURLToPath(new URL('../scripts/admin-cli.mjs', import.meta.url));
const secret = () => randomBytes(32).toString('hex');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shendu-cli-integrity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source'), destination = join(root, 'destination');
  mkdirSync(source);
  mkdirSync(destination);
  const password = join(root, 'password.txt'), file = join(root, 'site.shendu-db');
  const key = secret(), database = join(source, 'shendu.db');
  writeFileSync(password, secret() + '\n');
  writeFileSync(join(source, 'backup-master.key'), key + '\n');
  const db = new DatabaseSync(database);
  try {
    db.exec(`
      CREATE TABLE schema_meta(key,value);
      INSERT INTO schema_meta VALUES('schema_version','8'),('data_encryption','AES-256-GCM');
      CREATE TABLE users(id,session_version);
      INSERT INTO users VALUES('owner',7);
      CREATE TABLE sessions(user_id);
      INSERT INTO sessions VALUES('owner');
      CREATE TABLE records(id,user_id,title,data,verification);
      CREATE TABLE user_settings(user_id,key,value);
      CREATE TABLE backup_runs(id,user_id);
      CREATE TABLE activity_events(id);
      CREATE TABLE backup_targets(id,user_id,encrypted_config,schedule_claim_token,schedule_claim_until,last_scheduled_slot);
    `);
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
    cipher.setAAD(Buffer.from('shendu:secret:v2:backup-target:owner:daily'));
    const data = Buffer.concat([cipher.update('{}'), cipher.final()]);
    const config = JSON.stringify({ v: 2, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
    db.prepare('INSERT INTO backup_targets VALUES(?,?,?,?,?,?)').run('daily', 'owner', config, 'busy', '2099-01-01T00:00:00Z', '2026-01-01');
  } finally { db.close(); }
  function run(command, path = file, passwordFile = password) {
    const directory = command === 'restore' ? destination : source;
    const result = spawnSync(process.execPath, [cli, command, path, '--password-file', passwordFile], {
      cwd: root, encoding: 'utf8', env: { ...process.env, SHENDU_DATA_DIR: directory, SHENDU_MASTER_KEY: '', SHENDU_MASTER_KEY_PATH: join(directory, 'backup-master.key') }
    });
    assert.ifError(result.error);
    return result;
  }
  return { run, database, destination, file, key, password };
}

test('旧版迁移包恢复撤销会话和进行中的调度占用，保留已完成的时段', t => {
  const { run, database, destination } = fixture(t);
  for (const command of ['migration', 'restore']) {
    const result = run(command);
    assert.equal(result.status, 0, result.stderr);
  }
  for (const [path, restored] of [[database, false], [join(destination, 'shendu.db'), true]]) {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, restored ? 0 : 1);
      assert.equal(db.prepare('SELECT session_version FROM users').get().session_version, restored ? 8 : 7);
      const row = db.prepare('SELECT * FROM backup_targets').get();
      assert.equal(row.schedule_claim_token, restored ? null : 'busy');
      assert.equal(row.schedule_claim_until, restored ? null : '2099-01-01T00:00:00Z');
      assert.equal(row.last_scheduled_slot, '2026-01-01');
    } finally { db.close(); }
  }
});

test('迁移包拒绝归属其他账户的外部备份日志，旧输出保持不变', t => {
  const { run, database, file } = fixture(t);
  const db = new DatabaseSync(database);
  try {
    db.exec(`
      INSERT INTO users VALUES('other',1);
      ALTER TABLE backup_runs ADD COLUMN target_id TEXT;
      INSERT INTO backup_runs VALUES('job','other','daily');
    `);
  } finally { db.close(); }
  writeFileSync(file, 'previous');
  const rejected = run('migration');
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /备份记录与目标的账户不一致/);
  assert.equal(readFileSync(file, 'utf8'), 'previous');
});

test('新版数据库缺少凭证表时，不能发布快照或替换恢复目标', t => {
  const { run, database, destination, file, key, password } = fixture(t);
  const db = new DatabaseSync(database);
  try {
    db.exec(`
      UPDATE schema_meta SET value='9' WHERE key='schema_version';
      CREATE TABLE finance_entries(id,user_id,data);
      CREATE TABLE finance_categories(id,user_id,data);
      CREATE TABLE finance_days(date,user_id,data);
    `);
  } finally { db.close(); }
  writeFileSync(file, 'previous');
  const create = run('snapshot');
  assert.notEqual(create.status, 0);
  assert.match(create.stderr, /快照数据库结构不完整/);
  assert.equal(readFileSync(file, 'utf8'), 'previous');

  // Reproduce a file published by the previous CLI, before schema checks.
  const salt = randomBytes(16), iv = randomBytes(12), format = 'shendu-snapshot-v1';
  const cipher = createCipheriv('aes-256-gcm', pbkdf2Sync(readFileSync(password, 'utf8').trim(), salt, 600000, 32, 'sha256'), iv);
  cipher.setAAD(Buffer.from(format));
  const payload = { schemaVersion: 9, masterKey: key, database: readFileSync(database).toString('base64') };
  const data = Buffer.concat([cipher.update(gzipSync(JSON.stringify(payload))), cipher.final()]);
  writeFileSync(file, JSON.stringify({ format, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }));
  const target = join(destination, 'shendu.db'), targetKey = join(destination, 'backup-master.key');
  const original = new DatabaseSync(target);
  try { original.exec('CREATE TABLE retained(id)'); } finally { original.close(); }
  writeFileSync(targetKey, secret());
  const previousDb = readFileSync(target), previousKey = readFileSync(targetKey);
  const restore = run('restore');
  assert.notEqual(restore.status, 0);
  assert.match(restore.stderr, /快照数据库结构不完整/);
  assert.deepEqual(readFileSync(target), previousDb);
  assert.deepEqual(readFileSync(targetKey), previousKey);
});

test('恢复拒绝覆盖输入文件和密码', t => {
  const { run, destination, file, password } = fixture(t);
  const snapshot = run('snapshot');
  assert.equal(snapshot.status, 0, snapshot.stderr);
  const target = join(destination, 'shendu.db');
  const saved = run('restore');
  assert.equal(saved.status, 0, saved.stderr);
  const original = readFileSync(target);
  const backup = target + '.before-restore', key = join(destination, 'backup-master.key.before-restore');
  writeFileSync(backup, readFileSync(file));
  writeFileSync(key, readFileSync(password));
  assert.match(run('restore', backup).stderr, /恢复不能覆盖输入的备份文件/);
  assert.match(run('restore', file, key).stderr, /恢复不能覆盖密码文件/);
  assert.deepEqual(readFileSync(backup), readFileSync(file));
  assert.deepEqual(readFileSync(key), readFileSync(password));
  writeFileSync(backup + '-journal', 'unrecovered');
  assert.match(run('restore').stderr, /恢复保护副本仍有 SQLite 边车文件/);
  assert.equal(readFileSync(backup + '-journal', 'utf8'), 'unrecovered');
  assert.deepEqual(readFileSync(backup), readFileSync(file));
  assert.deepEqual(readFileSync(target), original);
});

test('恢复至缺少主库的目录时保留孤立的 SQLite 日志', t => {
  const { run, destination } = fixture(t);
  const snapshot = run('snapshot');
  assert.equal(snapshot.status, 0, snapshot.stderr);
  const target = join(destination, 'shendu.db');
  writeFileSync(target + '-wal', 'unrecovered');
  const result = run('restore');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /边车文件/);
  assert.equal(readFileSync(target + '-wal', 'utf8'), 'unrecovered');
  assert.equal(existsSync(target), false);
});

test('仍有空闲 WAL 连接时停止恢复，关闭连接后可重试并保留原数据', t => {
  const { run, destination } = fixture(t);
  const snapshot = run('snapshot');
  assert.equal(snapshot.status, 0, snapshot.stderr);
  const target = join(destination, 'shendu.db'), targetKey = join(destination, 'backup-master.key');
  const oldKey = secret();
  writeFileSync(targetKey, oldKey);
  const active = new DatabaseSync(target);
  try {
    active.exec('PRAGMA journal_mode=WAL; CREATE TABLE retained(id); INSERT INTO retained VALUES(42)');
    const result = run('restore');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /先停止应用/);
    assert.equal(existsSync(target + '.before-restore'), false);
    assert.equal(readFileSync(targetKey, 'utf8'), oldKey);
    assert.equal(active.prepare('SELECT id FROM retained').get().id, 42);
    active.exec('INSERT INTO retained VALUES(43)');
  } finally { active.close(); }
  const retry = run('restore');
  assert.equal(retry.status, 0, retry.stderr);
  const saved = new DatabaseSync(target + '.before-restore', { readOnly: true });
  try { assert.equal(saved.prepare('SELECT COUNT(*) AS n FROM retained').get().n, 2); }
  finally { saved.close(); }
  assert.equal(readFileSync(targetKey + '.before-restore', 'utf8'), oldKey);
});
