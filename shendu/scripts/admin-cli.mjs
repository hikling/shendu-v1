import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync, realpathSync } from 'node:fs';
import { dirname, basename, resolve, join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { randomBytes, randomUUID, pbkdf2Sync, createCipheriv, createDecipheriv } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { atomicCopyFile, atomicWriteFile, validBase64, validateSnapshotDatabase } from './backup-safety.mjs';

process.umask(0o077);
const [command, output, passwordArgument, passwordFileArgument] = process.argv.slice(2);
const dataDir = resolve(process.env.SHENDU_DATA_DIR || './data');
const database = join(dataDir, 'shendu.db');
const masterKeyPath = resolve(process.env.SHENDU_MASTER_KEY_PATH || join(dataDir, 'backup-master.key'));
const sqliteSidecars = path => ['-wal', '-shm', '-journal'].map(suffix => path + suffix);
const databaseSidecars = sqliteSidecars(database);
const previousDatabase=`${database}.before-restore`, previousKey=`${masterKeyPath}.before-restore`;
// Resolve existing parent aliases as well as files: output directories can be links.
function canonicalPath(file) {
  const absolute = resolve(file);
  if (existsSync(absolute)) {
    const path = realpathSync(absolute);
    return process.platform === 'win32' ? path.toLowerCase() : path;
  }
  const parent = dirname(absolute);
  const path = parent === absolute ? absolute : join(canonicalPath(parent), basename(absolute));
  return process.platform === 'win32' ? path.toLowerCase() : path;
}
const databaseFiles=[database,...databaseSidecars,previousDatabase,...sqliteSidecars(previousDatabase)];
if(databaseFiles.some(file=>canonicalPath(file)===canonicalPath(masterKeyPath)))throw new Error('内部密钥路径与数据库、SQLite 边车文件或恢复保护副本冲突');
const protectedFiles = new Set([...databaseFiles, masterKeyPath, previousKey].map(canonicalPath));

function usage() {
  console.log('创建整站加密快照：node scripts/admin-cli.mjs snapshot ./backups/site.shendu-db --password-file ./password.txt');
  console.log('创建迁移包：      node scripts/admin-cli.mjs migration ./backups/site.shendu-migration --password-file ./password.txt');
  console.log('恢复：            node scripts/admin-cli.mjs restore ./backups/site.shendu-db --password-file ./password.txt');
  process.exit(1);
}
let password;
if (passwordArgument === '--password-file') {
  if (!passwordFileArgument || process.argv.length > 6) usage();
  if (command === 'restore' && protectedFiles.has(canonicalPath(passwordFileArgument))) throw new Error('恢复不能覆盖密码文件');
  password = readFileSync(resolve(passwordFileArgument), 'utf8').replace(/\r?\n$/, '');
} else {
  if (passwordFileArgument !== undefined) usage();
  password = passwordArgument;
}
if (!['snapshot','migration','restore'].includes(command) || !output || !password || password.length < 15 || password.length > 256) usage();

function seal(payload, kind) {
  const clear=Buffer.from(JSON.stringify(payload));
  if(clear.length>1024*1024*1024)throw new Error('快照内容超过 1 GiB 解压上限，已停止生成不可恢复的备份');
  const salt=randomBytes(16),iv=randomBytes(12),key=pbkdf2Sync(password,salt,600000,32,'sha256');
  const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(`shendu-${kind}-v1`));
  const encrypted=Buffer.concat([cipher.update(gzipSync(clear)),cipher.final()]);
  return Buffer.from(JSON.stringify({format:`shendu-${kind}-v1`,salt:salt.toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:encrypted.toString('base64')}));
}
function open(buffer) {
  const x=JSON.parse(buffer.toString('utf8'));if(!/^shendu-(snapshot|migration)-v1$/.test(x.format))throw new Error('不支持的整站备份格式');
  if(!validBase64(x.salt,16)||!validBase64(x.iv,12)||!validBase64(x.tag,16)||!validBase64(x.data))throw new Error('快照加密参数不正确');
  const key=pbkdf2Sync(password,Buffer.from(x.salt,'base64'),600000,32,'sha256'),decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(x.iv,'base64'),{authTagLength:16});
  decipher.setAAD(Buffer.from(x.format));decipher.setAuthTag(Buffer.from(x.tag,'base64'));
  return JSON.parse(gunzipSync(Buffer.concat([decipher.update(Buffer.from(x.data,'base64')),decipher.final()]),{maxOutputLength:1024*1024*1024}).toString('utf8'));
}

// Creation and restore must agree on the schema needed to invalidate sessions.
// Older CLI releases hard-coded the envelope version, so read SQLite itself.
function checkSnapshot(db, key) {
  validateSnapshotDatabase(db, key);
  const version = Number(db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value ?? 0);
  if (!Number.isSafeInteger(version) || version < 0 || version > 9) throw new Error('快照数据库版本不受支持，请使用与来源匹配的慎独版本');
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  const required = ['users', 'sessions'];
  if (version >= 9) required.push('backup_runs', 'activity_events', 'finance_entries', 'finance_categories', 'finance_days', 'finance_receipts');
  if (required.some(table => !tables.has(table)) || !db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='session_version'").get()) {
    throw new Error('快照数据库结构不完整，已停止操作');
  }
  return version;
}

function checkpoint(db) {
  const result = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  if (result.busy) throw new Error('数据库仍被占用，请先停止应用再恢复');
}

if (command === 'snapshot' || command === 'migration') {
  if (passwordArgument === '--password-file') protectedFiles.add(canonicalPath(passwordFileArgument));
  if (protectedFiles.has(canonicalPath(output))) throw new Error('备份输出不能覆盖正在使用的数据库、SQLite 边车文件、内部密钥、恢复保护副本或密码文件');
  if (!existsSync(database)) throw new Error('找不到数据库，请先启动慎独');
  const temp=join(dataDir,`.snapshot-${randomUUID()}.db`);let snapshotDb;
  try {
    snapshotDb=new DatabaseSync(database);snapshotDb.exec('PRAGMA busy_timeout=5000;');snapshotDb.exec(`VACUUM INTO '${temp.replaceAll("'","''")}'`);snapshotDb.close();snapshotDb=null;
    const persistedMasterKey=existsSync(masterKeyPath)?readFileSync(masterKeyPath,'utf8').trim():String(process.env.SHENDU_MASTER_KEY||'').trim();
    if(!/^[a-f0-9]{64}$/i.test(persistedMasterKey))throw new Error('找不到有效的 64 位内部数据加密密钥，已停止创建快照');
    const check = new DatabaseSync(temp);
    let schemaVersion;
    try { schemaVersion = checkSnapshot(check, persistedMasterKey); } finally { check.close(); }
    const payload={createdAt:new Date().toISOString(),schemaVersion,masterKey:persistedMasterKey,database:readFileSync(temp).toString('base64')};
    mkdirSync(dirname(resolve(output)),{recursive:true});atomicWriteFile(resolve(output),seal(payload,command));
    console.log(resolve(output));
  } finally {
    try{snapshotDb?.close()}catch{}
    for(const candidate of [temp,`${temp}-wal`,`${temp}-shm`,`${temp}-journal`])try{if(existsSync(candidate))unlinkSync(candidate)}catch{}
  }
} else {
  if (protectedFiles.has(canonicalPath(output))) throw new Error('恢复不能覆盖输入的备份文件');
  const payload=open(readFileSync(resolve(output)));mkdirSync(dataDir,{recursive:true});
  if(!/^[a-f0-9]{64}$/i.test(payload.masterKey||'')||typeof payload.database!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(payload.database))throw new Error('快照内容缺少有效的数据库或内部加密密钥');
  const incomingDatabase=Buffer.from(payload.database,'base64');if(!incomingDatabase.subarray(0,16).equals(Buffer.from('SQLite format 3\0')))throw new Error('快照中的数据库文件头无效');
  const hadDatabase=existsSync(database),hadKey=existsSync(masterKeyPath);
  const token=randomUUID(),temp=`${database}.${token}.incoming`,tempKey=`${masterKeyPath}.${token}.incoming`;
  let databaseReplaced=false,keyReplaced=false;
  try{
    writeFileSync(temp,incomingDatabase,{mode:0o600,flag:'wx'});
    const check = new DatabaseSync(temp);
    try {
      checkSnapshot(check, payload.masterKey);
      check.exec('BEGIN IMMEDIATE; DELETE FROM sessions; UPDATE users SET session_version=session_version+1');
      // An in-flight job belongs to the old process. Keep completed schedule slots.
      const columns = new Set(check.prepare('PRAGMA table_info(backup_targets)').all().map(row => row.name));
      if (columns.has('schedule_claim_token') && columns.has('schedule_claim_until')) {
        check.exec('UPDATE backup_targets SET schedule_claim_token=NULL,schedule_claim_until=NULL WHERE schedule_claim_token IS NOT NULL OR schedule_claim_until IS NOT NULL');
      }
      check.exec('COMMIT');
      checkpoint(check);
    } finally { check.close(); }
    mkdirSync(dirname(masterKeyPath),{recursive:true});atomicWriteFile(tempKey,`${payload.masterKey}\n`);
    if (hadDatabase) {
      if (sqliteSidecars(previousDatabase).some(file => existsSync(file))) throw new Error('恢复保护副本仍有 SQLite 边车文件，请先保留并检查原数据目录');
      const current = new DatabaseSync(database);
      try {
        // A successful checkpoint alone does not exclude idle WAL connections.
        current.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT');
        checkpoint(current);
      } catch (error) {
        if (error.errcode === 5 || error.errcode === 6) throw new Error('数据库仍被占用，请先停止应用再恢复', { cause: error });
        throw error;
      } finally { current.close(); }
    }
    // SQLite removes its own sidecars on clean close. Never discard a journal
    // left without a database or created by another connection during restore.
    if (databaseSidecars.some(file => existsSync(file))) throw new Error('仍有 SQLite 边车文件，请先停止应用，保留并检查原数据目录');
    if (hadDatabase) atomicCopyFile(database, previousDatabase);
    if(hadKey)atomicCopyFile(masterKeyPath,previousKey);
    if (databaseSidecars.some(file => existsSync(file))) throw new Error('恢复期间数据库再次被打开，请先停止应用再恢复');
    renameSync(temp,database);databaseReplaced=true;renameSync(tempKey,masterKeyPath);keyReplaced=true;
  }catch(error){
    for(const candidate of [temp,`${temp}-wal`,`${temp}-shm`,`${temp}-journal`,tempKey])try{if(existsSync(candidate))unlinkSync(candidate)}catch{}
    const rollbackErrors=[];
    try{if(databaseReplaced){if(hadDatabase)atomicCopyFile(previousDatabase,database);else unlinkSync(database)}}catch(e){rollbackErrors.push(e)}
    try{if(keyReplaced){if(hadKey)atomicCopyFile(previousKey,masterKeyPath);else unlinkSync(masterKeyPath)}}catch(e){rollbackErrors.push(e)}
    if(rollbackErrors.length)throw new AggregateError([error,...rollbackErrors],'恢复失败且回滚未完成；请保持应用停止，使用 .before-restore 数据库和密钥恢复');
    throw error
  }
  console.log('数据库与内部备份密钥已恢复。');
  if(hadDatabase)console.log(`旧数据库保留在：${previousDatabase}`);
  if(hadKey)console.log(`旧密钥保留在：${previousKey}`);
}
