import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,basename,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import net from 'node:net';

const root=mkdtempSync(join(tmpdir(),'shendu-sync-'));
const password=randomUUID(),backupPassword=randomUUID();
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
let child,base,pc,phone,other,ownerId;
async function request(cookie,path,body,method=body===undefined?'GET':'POST',account){
  const response=await fetch(base+path,{method,headers:{
    ...(cookie?{Cookie:cookie}:{}),...(account?{'X-Shendu-Account-Id':account}:{}),
    ...(body===undefined?{}:{'Content-Type':'application/json'})
  },body:JSON.stringify(body)});
  const text=await response.text();
  return {status:response.status,value:JSON.parse(text),text,cookie:response.headers.get('set-cookie')?.split(';')[0]};
}
async function ok(...args){
  const result=await request(...args);
  assert.ok(result.status>=200&&result.status<300,result.value.message||String(result.status));
  return result;
}
async function conflict(code,...args){
  const result=await request(...args);
  assert.equal(result.status,409);
  assert.equal(result.value.error,code);
}
const login=async username=>(await ok(null,'/api/auth/login',{username,password})).cookie;
const profile=async auth=>(await ok(auth,'/api/me')).value;
const epoch=async auth=>(await ok(auth,'/api/auth/state?sync=1')).value.cacheEpoch;
before(async()=>{
  const listener=net.createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  base='http://127.0.0.1:'+port;
  child=spawn(process.execPath,['server.mjs'],{
    cwd:fileURLToPath(new URL('../',import.meta.url)),
    env:{...process.env,SHENDU_PORT:String(port),SHENDU_DATA_DIR:root,SHENDU_MASTER_KEY:'',SHENDU_MASTER_KEY_PATH:join(root,'backup-master.key')},
    stdio:'ignore'
  });
  for(let n=0;n<200;n++){
    try{if((await fetch(base+'/healthz')).ok)break}catch{}
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  const owner=await ok(null,'/api/auth/register',{username:'sync_owner',password});
  pc=owner.cookie;
  ownerId=owner.value.user.id;
  await ok(pc,'/api/admin/users',{username:'sync_member',password});
  phone=await login('sync_owner');
  other=await login('sync_member');
  await ok(pc,'/api/backup/password',{password:backupPassword});
});
after(async()=>{
  if(child&&child.exitCode===null){const stopped=once(child,'exit');child.kill();await stopped}
  assert.equal(dirname(root),tmpdir());
  assert.ok(basename(root).startsWith('shendu-sync-'));
  rmSync(root,{recursive:true,force:true});
});

test('cookie switch rejects the old account on both reads and writes, preferences use independent baselines',async()=>{
  const old=await profile(pc),member=await profile(other);
  const edit={theme:{...old.theme,glassOpacity:26},expectedTheme:old.theme};
  assert.equal((await request(other,'/api/settings',edit,'PUT',ownerId)).status,401);
  assert.equal((await request(other,'/api/me',undefined,'GET',ownerId)).status,401);
  assert.equal((await request(other,'/api/auth/logout',{},'POST',ownerId)).status,401);
  assert.deepEqual(await profile(other),member);
  await ok(phone,'/api/settings',edit,'PUT',ownerId);
  const stage={...old.stage,name:'本月新计划'};
  await ok(pc,'/api/settings',{stage,expectedStage:old.stage},'PUT');
  await conflict('version_conflict',pc,'/api/settings',{...edit,theme:old.theme,stage:old.stage},'PUT');
  await conflict('version_conflict',phone,'/api/settings',{stage:old.stage,expectedStage:old.stage},'PUT');
  const latest=await profile(pc);
  assert.equal(latest.stage.name,stage.name);
  assert.equal(latest.theme.glassOpacity,26);
});

test('foreground index is scoped and omits private fields, stale action verification cannot lock a newer record',async()=>{
  const sync=(await ok(phone,'/api/me?sync=1')).value;
  assert.equal(sync.receiptIndex,true);
  assert.match(sync.cacheEpoch,/^[a-f0-9]{64}$/);
  assert.equal(await epoch(pc),sync.cacheEpoch);
  assert.notEqual(await epoch(other),sync.cacheEpoch);
  assert.equal(await epoch(null),undefined);
  assert.equal((await ok(phone,'/api/auth/state')).value.cacheEpoch,undefined);
  const data={answers:{today:['进展']},journal:'私人记录',action:'行动',ifCondition:'阻碍',ifThen:'应对',verifyDate:today};
  const draft=(await ok(pc,'/api/records',{type:'daily',period:today,title:'标题',data},'PUT')).value.record;
  const record=(await ok(pc,'/api/records/'+draft.id+'/complete',{version:draft.version})).value.record;
  const index=async auth=>(await ok(auth,'/api/me?sync=1')).value.reviewIndex;
  assert.deepEqual(await index(phone),[{id:record.id,version:record.version,updated_at:record.updated_at}]);
  assert.deepEqual(await index(other),[]);
  assert.equal((await profile(phone)).reviewIndex,undefined);
  const path='/api/records/'+record.id+'/verify',body={result:'已行动',adjustment:'继续'};
  await conflict('version_conflict',phone,path,{...body,version:draft.version});
  await ok(pc,path,{...body,version:record.version});
  assert.equal((await index(phone))[0].version,record.version+1);
  assert.equal(await epoch(phone),sync.cacheEpoch);
});

test('personal preview covers the chosen file and account changes and rejects stale edits after restore',async()=>{
  const before=await epoch(phone),unaffected=await epoch(other);
  const id=randomUUID(),category={id,name:'新分类',keywords:[],active:true};
  await ok(pc,'/api/finance/categories',category);
  const day={date:today,state:'zero',version:0};
  await ok(pc,'/api/finance/day',day);
  const encryptedBackup=(await ok(pc,'/api/backup/export',{})).text;
  const body={encryptedBackup,password:backupPassword};
  const inspect=async()=>(await ok(pc,'/api/data/inspect',body)).value.restoreRevision;
  const restore=(restoreRevision,overrides={})=>({...body,mode:'replace',confirmation:'RESTORE',restoreRevision,...overrides});
  const revision=await inspect();
  assert.match(revision,/^[a-f0-9]{64}$/);
  const otherFile=(await ok(phone,'/api/backup/export',{})).text;
  await conflict('backup_preview_stale',pc,'/api/data/import',restore(revision,{encryptedBackup:otherFile}));
  const mark={id:randomUUID(),kind:'anniversary',title:'新纪念日',date:'2000-02-29',note:'手机保存'};
  await ok(phone,'/api/date-marks',{revision:'',entries:[mark]},'PUT');
  for(const mode of ['merge','replace'])await conflict('backup_preview_stale',pc,'/api/data/import',restore(revision,{mode}));
  assert.deepEqual((await ok(phone,'/api/date-marks')).value.entries,[mark]);
  const beforeDay=await inspect();
  await ok(phone,'/api/finance/day',{...day,state:'unrecorded',version:1});
  await conflict('backup_preview_stale',pc,'/api/data/import',restore(beforeDay));
  const fresh=await inspect();
  await ok(other,'/api/settings',{theme:{glassOpacity:49}},'PUT');
  assert.equal(await epoch(phone),before);
  await ok(pc,'/api/data/import',restore(fresh));
  assert.notEqual(await epoch(phone),before);
  assert.equal(await epoch(other),unaffected);
  assert.deepEqual((await ok(phone,'/api/date-marks')).value.entries,[]);
  await conflict('version_conflict',phone,'/api/finance/categories/'+id,{...category,name:'过期编辑',version:1},'PUT');
  await conflict('version_conflict',phone,'/api/finance/day',{...day,state:'unrecorded',version:2});
  const ledger=(await ok(phone,'/api/finance?date='+today)).value;
  assert.equal(ledger.day.state,'zero');
  assert.equal(ledger.day.version,3);
  assert.equal(ledger.categories.find(item=>item.id===id).version,2);
  assert.equal((await profile(other)).theme.glassOpacity,49);
});

test('repeating a confirmed cross-account merge after the source draft is deleted keeps the same decision',async()=>{
  const draft=(await ok(pc,'/api/records',{type:'decision',period:today,title:'待定计划',data:{}},'PUT')).value.record;
  const encryptedBackup=(await ok(pc,'/api/backup/export',{})).text;
  const body={encryptedBackup,password:backupPassword,sourceUsername:'sync_owner',mode:'merge'};
  await ok(other,'/api/data/import',body);
  const decisions=async()=>(await ok(other,'/api/records')).value.records.filter(row=>row.type==='decision');
  const merged=await decisions();
  assert.equal(merged.length,1);
  assert.notEqual(merged[0].id,draft.id);
  await ok(phone,'/api/records/'+draft.id,{version:draft.version},'DELETE');
  const preview=(await ok(other,'/api/data/inspect',body)).value;
  assert.equal(preview.merge.create,0);
  const repeat=await ok(other,'/api/data/import',{...body,restoreRevision:preview.restoreRevision});
  assert.equal(repeat.value.restored,0);
  assert.deepEqual(await decisions(),merged);
});

test('site restore detects another member’s changes, rolls back cleanly and invalidates both sessions only on success',async()=>{
  const before=await epoch(other);
  const stage={...(await profile(pc)).stage,name:'整站备份时的目标'};
  const theme={...(await profile(other)).theme,glassOpacity:37};
  await ok(pc,'/api/settings',{stage},'PUT');
  await ok(other,'/api/settings',{theme},'PUT');
  const auth={currentPassword:password,backupPassword};
  const file=(await ok(pc,'/api/admin/site-backup/export',auth)).text;
  const body={encryptedBackup:file,backupPassword};
  const inspect=async()=>(await ok(pc,'/api/admin/site-backup/inspect',body)).value.restoreRevision;
  const restore=restoreRevision=>({...body,...auth,confirmation:'RESTORE_SITE',restoreRevision});
  const revision=await inspect();
  await ok(other,'/api/settings',{theme:{glassOpacity:63}},'PUT');
  await conflict('backup_preview_stale',pc,'/api/admin/site-backup/restore',restore(revision));
  assert.equal((await profile(other)).theme.glassOpacity,63);
  await profile(phone);
  await ok(pc,'/api/admin/site-backup/restore',restore(await inspect()));
  for(const auth of [pc,phone,other])assert.equal((await request(auth,'/api/me')).status,401);
  const renewed=await login('sync_member');
  assert.deepEqual((await profile(renewed)).theme,theme);
  assert.notEqual(await epoch(renewed),before);
  assert.deepEqual((await profile(await login('sync_owner'))).stage,stage);
});
