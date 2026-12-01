import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createCipheriv,createDecipheriv,pbkdf2Sync,randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after,before,test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {gunzipSync,gzipSync} from 'node:zlib';

const appDir=fileURLToPath(new URL('../',import.meta.url)),tempParent=realpathSync(tmpdir());
const root=mkdtempSync(join(tempParent,'shendu-date-marks-'));
const password='date-marks-login-'+randomUUID(),backupPassword='date-marks-backup-'+randomUUID();
const ownerName='date_marks_owner',memberName='date_marks_member';
const mark={id:randomUUID(),kind:'anniversary',title:'首次旅行',date:'2000-02-29',note:'留一张纪念卡'};
const countdown={id:randomUUID(),kind:'countdown',title:'读书计划',date:'2099-11-29',note:'',avatar:'countdown-07'};
const lunarAnniversary={id:randomUUID(),kind:'anniversary',title:'团聚纪念',date:'2025-07-25',note:'',calendar:'lunar',avatar:'anniversary-08'};
const lunarBirthday={id:randomUUID(),kind:'birthday',title:'农历生日',date:'2023-03-22',note:'',calendar:'lunar',avatar:'avatar-04'};
const solarBirthday={id:randomUUID(),kind:'birthday',title:'公历生日',date:'2000-02-29',note:'',calendar:'solar'};
let server,base,owner,member;

async function api(path,{method='GET',body,auth=owner}={}){
  const response=await fetch(base+path,{
    method,headers:{...(auth?{Cookie:auth}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body)
  });
  const text=await response.text();
  let value;try{value=JSON.parse(text)}catch{value=text}
  return{status:response.status,value,text,cookie:response.headers.get('set-cookie')?.split(';')[0]};
}
async function login(username){
  const result=await api('/api/auth/login',{method:'POST',auth:null,body:{username,password}});
  assert.equal(result.status,200,result.text);
  return result.cookie;
}
const dateMarks=auth=>api('/api/date-marks',{auth});
const save=(revision,entries,auth)=>api('/api/date-marks',{method:'PUT',auth,body:{revision,entries}});
async function put(entries,auth){
  const result=await save((await dateMarks(auth)).value.revision,entries,auth);
  assert.equal(result.status,200,result.text);
  return result.value;
}
function backupPayload(text){
  const {tag,data,...header}=JSON.parse(text);
  const key=pbkdf2Sync(backupPassword,Buffer.from(header.kdf.salt,'base64'),600000,32,'sha256');
  const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(header.cipher.iv,'base64'));
  decipher.setAAD(Buffer.from(JSON.stringify(header)));decipher.setAuthTag(Buffer.from(tag,'base64'));
  return JSON.parse(gunzipSync(Buffer.concat([decipher.update(Buffer.from(data,'base64')),decipher.final()])));
}
function sealBackup(text,payload){
  const {tag,data,...header}=JSON.parse(text);
  const salt=randomBytes(16),iv=randomBytes(12);
  header.kdf.salt=salt.toString('base64');header.cipher.iv=iv.toString('base64');
  const cipher=createCipheriv('aes-256-gcm',pbkdf2Sync(backupPassword,salt,600000,32,'sha256'),iv);
  cipher.setAAD(Buffer.from(JSON.stringify(header)));
  const encrypted=Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify(payload)))),cipher.final()]);
  return JSON.stringify({...header,tag:cipher.getAuthTag().toString('base64'),data:encrypted.toString('base64')});
}

before(async()=>{
  const listener=net.createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));base=`http://127.0.0.1:${port}`;
  server=spawn(process.execPath,['server.mjs'],{
    cwd:appDir,env:{...process.env,SHENDU_PORT:String(port),SHENDU_DATA_DIR:root,SHENDU_MASTER_KEY:'',
      SHENDU_MASTER_KEY_PATH:join(root,'backup-master.key'),SHENDU_SECURE_COOKIE:'false'},stdio:['ignore','pipe','pipe']
  });
  let logs='';server.stdout.on('data',value=>{logs+=value});server.stderr.on('data',value=>{logs+=value});
  let ready=false;
  for(let attempt=0;attempt<150&&!ready;attempt++){
    try{ready=(await fetch(base+'/healthz')).ok}catch{}
    if(!ready)await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.ok(ready,logs);
  const registered=await api('/api/auth/register',{method:'POST',body:{username:ownerName,password}});
  assert.equal(registered.status,201,registered.text);owner=registered.cookie;
  const created=await api('/api/admin/users',{method:'POST',body:{username:memberName,password}});
  assert.equal(created.status,201,created.text);member=await login(memberName);
});
after(async()=>{
  if(server&&server.exitCode===null){const stopped=once(server,'exit');server.kill('SIGTERM');await stopped}
  assert.equal(dirname(realpathSync(root)),tempParent);
  assert.ok(basename(root).startsWith('shendu-date-marks-'));rmSync(root,{recursive:true,force:true});
});

test('日期记录隔离、加密，并拒绝同一版本的并发改写',async()=>{
  assert.equal((await dateMarks(null)).status,401);
  assert.deepEqual((await dateMarks()).value,{revision:'',entries:[]});
  const first=await put([{...mark,title:`  ${mark.title}  `}]);
  assert.deepEqual(first.entries,[mark]);
  assert.ok(first.revision);
  const changes=await Promise.all([
    save(first.revision,[mark,countdown]),
    save(first.revision,[{...mark,note:'修改后的备注'}])
  ]);
  assert.deepEqual(changes.map(result=>result.status).sort(),[200,409]);
  const saved=changes.find(result=>result.status===200).value;
  assert.equal(changes.find(result=>result.status===409).value.error,'version_conflict');
  assert.notEqual(saved.revision,first.revision);
  assert.deepEqual((await dateMarks(await login(ownerName))).value,saved);
  assert.deepEqual((await dateMarks(member)).value,{revision:'',entries:[]});
  assert.equal((await save(saved.revision,[mark],member)).status,409);

  const db=new DatabaseSync(join(root,'shendu.db'),{readOnly:true});
  try{
    const encrypted=db.prepare("SELECT value FROM user_settings WHERE key='date_marks'").get().value;
    assert.match(encrypted,/^sd1\./);
    assert.ok(!encrypted.includes(mark.title));
  }finally{db.close()}
});

test('生日和纪念日保留各自历法，旧日期继续使用原有字段，关系字段可选且参与验证与备份',async()=>{
  const withRelation={...solarBirthday,relation:'家人'};
  const saved=await put([mark,lunarAnniversary,lunarBirthday,{...withRelation,relation:'  家人  '},{...countdown,calendar:'solar',relation:''}]);
  assert.deepEqual(saved.entries,[mark,lunarAnniversary,lunarBirthday,withRelation,countdown]);
  assert.deepEqual((await dateMarks()).value,saved);
});

test('日期记录验证日期、类型、历法、关系、长度、编号和条数，提交空数组删除所有条目',async()=>{
  const current=(await dateMarks()).value;
  const invalid=[
    [{...mark,date:'1900-02-29'}],[{...mark,date:'1899-12-31'}],[{...mark,date:'10000-01-01'}],
    [{...mark,kind:'unknown'}],[{...mark,title:' '}],[{...mark,title:'字'.repeat(61)}],
    [{...mark,relation:'字'.repeat(21)}],[{...mark,relation:123}],[{...mark,relation:['家人']}],
    [{...mark,avatar:'avatar-09'}],[{...mark,avatar:'../avatar-01'}],[{...mark,avatar:null}],[{...mark,avatar:['avatar-01']}],
    [{...mark,avatar:'anniversary-13'}],[{...mark,avatar:'countdown-00'}],[{...mark,avatar:'constructor'}],
    [{...lunarBirthday,calendar:'gregorian'}],[{...lunarBirthday,calendar:null}],[{...lunarAnniversary,calendar:['lunar']}],
    [{...countdown,calendar:'lunar'}],[{...lunarBirthday,date:'2026-02-30'}],
    [{...mark,note:'字'.repeat(241)}],[{...mark,id:[mark.id]}],[mark,{...mark,id:mark.id.toUpperCase()}],
    Array.from({length:101},()=>({...mark,id:randomUUID()}))
  ];
  for(const entries of invalid){
    const result=await save(current.revision,entries);
    assert.equal(result.status,400,result.text);assert.equal(result.value.error,'date_marks_invalid');
  }
  assert.equal((await save([current.revision],[mark])).status,400);
  assert.deepEqual((await dateMarks()).value,current);
  assert.deepEqual((await put([])).entries,[]);
});

test('个人备份支持日期条目合并、替换与旧备份保留',async()=>{
  const entries=[mark,lunarBirthday,lunarAnniversary,countdown];
  const original=await put(entries);
  assert.equal((await api('/api/backup/password',{method:'POST',body:{password:backupPassword}})).status,200);
  const backup=await api('/api/backup/export',{method:'POST',body:{}});
  assert.equal(backup.status,200,backup.text);
  assert.ok(!backup.text.includes(mark.title));
  const clear=backupPayload(backup.text);
  assert.deepEqual(clear.entries.find(item=>item.kind==='date_marks').value,{entries});
  const inspect=await api('/api/data/inspect',{method:'POST',body:{encryptedBackup:backup.text,password:backupPassword}});
  assert.equal(inspect.status,200,inspect.text);assert.equal(inspect.value.dateMarks,entries.length);

  const importBackup=(mode,encryptedBackup=backup.text,auth=owner)=>api('/api/data/import',{
    method:'POST',auth,body:{encryptedBackup,password:backupPassword,mode,confirmation:'RESTORE',sourceUsername:ownerName}
  });
  assert.equal((await importBackup('merge',backup.text,member)).status,200);
  assert.deepEqual((await dateMarks(member)).value.entries,entries);
  const changed=await put([countdown]);
  assert.equal((await importBackup('merge')).status,200);
  assert.deepEqual((await dateMarks()).value,changed);
  assert.equal((await importBackup('replace')).status,200);
  const restored=(await dateMarks()).value;
  assert.deepEqual(restored.entries,entries);
  assert.notEqual(restored.revision,original.revision);
  assert.notEqual(restored.revision,changed.revision);
  assert.equal((await save(changed.revision,[])).status,409);

  clear.entries=clear.entries.filter(item=>item.kind!=='date_marks');
  const legacy=sealBackup(backup.text,clear);
  assert.equal((await importBackup('replace',legacy)).status,200);
  assert.deepEqual((await dateMarks()).value,restored);
});

test('整站备份还原两账户的日期，并只为同身份账户保留旧备份缺少的日期',async()=>{
  const ownerEntries=[countdown,lunarAnniversary],memberEntries=[mark,lunarBirthday,solarBirthday];
  const original=await put(ownerEntries);await put(memberEntries,member);
  const exported=await api('/api/admin/site-backup/export',{method:'POST',body:{currentPassword:password,backupPassword}});
  assert.equal(exported.status,200,exported.text);
  const clear=backupPayload(exported.text);
  assert.equal(clear.dateMarks.length,2);
  assert.ok(clear.settings.every(item=>item.key!=='date_marks'));
  const inspect=await api('/api/admin/site-backup/inspect',{method:'POST',body:{encryptedBackup:exported.text,backupPassword}});
  assert.equal(inspect.status,200,inspect.text);assert.equal(inspect.value.dateMarks,ownerEntries.length+memberEntries.length);
  assert.equal(inspect.value.legacyDateMarksPreserved,false);
  const empty=sealBackup(exported.text,{...clear,dateMarks:[]});
  const emptyPreview=await api('/api/admin/site-backup/inspect',{method:'POST',body:{encryptedBackup:empty,backupPassword}});
  assert.equal(emptyPreview.status,200,emptyPreview.text);assert.equal(emptyPreview.value.dateMarks,0);
  assert.equal(emptyPreview.value.legacyDateMarksPreserved,false);
  await put([mark]);await put([],member);

  const restore=encryptedBackup=>api('/api/admin/site-backup/restore',{
    method:'POST',body:{encryptedBackup,currentPassword:password,backupPassword,confirmation:'RESTORE_SITE'}
  });
  const restored=await restore(exported.text);assert.equal(restored.status,200,restored.text);
  assert.equal((await dateMarks()).status,401);
  owner=await login(ownerName);member=await login(memberName);
  assert.deepEqual((await dateMarks()).value.entries,ownerEntries);
  assert.notEqual((await dateMarks()).value.revision,original.revision);
  assert.deepEqual((await dateMarks(member)).value.entries,memberEntries);

  delete clear.dateMarks;
  const newMemberName='date_marks_renamed';
  clear.users.find(user=>user.username===memberName).username=newMemberName;
  const legacyBackup=sealBackup(exported.text,clear);
  const legacyPreview=await api('/api/admin/site-backup/inspect',{method:'POST',body:{encryptedBackup:legacyBackup,backupPassword}});
  assert.equal(legacyPreview.status,200,legacyPreview.text);assert.equal(legacyPreview.value.dateMarks,0);
  assert.equal(legacyPreview.value.legacyDateMarksPreserved,true);
  const legacy=await restore(legacyBackup);assert.equal(legacy.status,200,legacy.text);
  owner=await login(ownerName);member=await login(newMemberName);
  assert.deepEqual((await dateMarks()).value.entries,ownerEntries);
  assert.deepEqual((await dateMarks(member)).value,{revision:'',entries:[]});
});
