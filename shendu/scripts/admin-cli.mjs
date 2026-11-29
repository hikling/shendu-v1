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
const databaseSidecars=['-wal','-shm','-journal'].map(suffix=>database+suffix);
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
const databaseFiles=[database,...databaseSidecars,previousDatabase];
if(databaseFiles.some(file=>canonicalPath(file)===canonicalPath(masterKeyPath)))throw new Error('内部密钥路径与数据库、SQLite 边车文件或恢复保护副本冲突');

function usage() {
  console.log('创建整站加密快照：node scripts/admin-cli.mjs snapshot ./backups/site.shendu-db --password-file ./password.txt');
  console.log('创建迁移包：      node scripts/admin-cli.mjs migration ./backups/site.shendu-migration --password-file ./password.txt');
  console.log('恢复：            node scripts/admin-cli.mjs restore ./backups/site.shendu-db --password-file ./password.txt');
  process.exit(1);
}
let password;
if (passwordArgument === '--password-file') {
  if (!passwordFileArgument || process.argv.length > 6) usage();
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

if (command === 'snapshot' || command === 'migration') {
  const protectedFiles=[...databaseFiles,masterKeyPath,previousKey,...(passwordArgument==='--password-file'?[resolve(passwordFileArgument)]:[])],outputPath=canonicalPath(output);
  if(protectedFiles.some(file=>canonicalPath(file)===outputPath))throw new Error('备份输出不能覆盖正在使用的数据库、SQLite 边车文件、内部密钥、恢复保护副本或密码文件');
  if (!existsSync(database)) throw new Error('找不到数据库，请先启动慎独');
  const temp=join(dataDir,`.snapshot-${randomUUID()}.db`);let snapshotDb;
  try {
    snapshotDb=new DatabaseSync(database);snapshotDb.exec('PRAGMA busy_timeout=5000;');snapshotDb.exec(`VACUUM INTO '${temp.replaceAll("'","''")}'`);snapshotDb.close();snapshotDb=null;
    const persistedMasterKey=existsSync(masterKeyPath)?readFileSync(masterKeyPath,'utf8').trim():String(process.env.SHENDU_MASTER_KEY||'').trim();
    if(!/^[a-f0-9]{64}$/i.test(persistedMasterKey))throw new Error('找不到有效的 64 位内部数据加密密钥，已停止创建快照');
    const check=new DatabaseSync(temp);let schemaVersion;try{check.exec('PRAGMA trusted_schema = OFF;');validateSnapshotDatabase(check,persistedMasterKey);schemaVersion=Number(check.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value||0)}finally{check.close()}
    const payload={createdAt:new Date().toISOString(),schemaVersion,masterKey:persistedMasterKey,database:readFileSync(temp).toString('base64')};
    mkdirSync(dirname(resolve(output)),{recursive:true});atomicWriteFile(resolve(output),seal(payload,command));
    console.log(resolve(output));
  } finally {
    try{snapshotDb?.close()}catch{}
    for(const candidate of [temp,`${temp}-wal`,`${temp}-shm`,`${temp}-journal`])try{if(existsSync(candidate))unlinkSync(candidate)}catch{}
  }
} else {
  const payload=open(readFileSync(resolve(output)));mkdirSync(dataDir,{recursive:true});
  if(!/^[a-f0-9]{64}$/i.test(payload.masterKey||'')||typeof payload.database!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(payload.database))throw new Error('快照内容缺少有效的数据库或内部加密密钥');
  const incomingDatabase=Buffer.from(payload.database,'base64');if(!incomingDatabase.subarray(0,16).equals(Buffer.from('SQLite format 3\0')))throw new Error('快照中的数据库文件头无效');
  const hadDatabase=existsSync(database),hadKey=existsSync(masterKeyPath);
  const token=randomUUID(),temp=`${database}.${token}.incoming`,tempKey=`${masterKeyPath}.${token}.incoming`;
  let databaseReplaced=false,keyReplaced=false;
  try{
    writeFileSync(temp,incomingDatabase,{mode:0o600,flag:'wx'});
    const check=new DatabaseSync(temp);try{check.exec('PRAGMA trusted_schema = OFF;');validateSnapshotDatabase(check,payload.masterKey);check.exec('DELETE FROM sessions');check.exec('UPDATE users SET session_version=session_version+1');check.exec('PRAGMA wal_checkpoint(TRUNCATE)')}finally{check.close()}
    mkdirSync(dirname(masterKeyPath),{recursive:true});atomicWriteFile(tempKey,`${payload.masterKey}\n`);
    if(hadDatabase){const current=new DatabaseSync(database);try{const result=current.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();if(result.busy)throw new Error('数据库仍被占用，请先停止应用再恢复')}finally{current.close()}atomicCopyFile(database,previousDatabase)}
    if(hadKey)atomicCopyFile(masterKeyPath,previousKey);
    for(const suffix of ['-wal','-shm'])try{unlinkSync(`${database}${suffix}`)}catch(e){if(e.code!=='ENOENT')throw e}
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
