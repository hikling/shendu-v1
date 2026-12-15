import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {backupScheduleLabel} from '../public/backup-schedule.js';

const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const dom=new JSDOM(html,{url:'http://localhost',pretendToBeVisual:true}),win=dom.window;
for(const name of ['window','document','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','HTMLButtonElement','HTMLFormElement','Element','Node','NodeFilter','Event','CustomEvent','KeyboardEvent','MouseEvent','MutationObserver','getComputedStyle','FormData'])globalThis[name]=win[name];
Object.defineProperty(globalThis,'navigator',{value:win.navigator,configurable:true});
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
globalThis.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};
const ui=await import('../public/ui/shadcn.js');
const $=(selector,root=document)=>root.querySelector(selector),$$=(selector,root=document)=>[...root.querySelectorAll(selector)];
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const settle=()=>new Promise(resolve=>setTimeout(resolve,25));
const owner=name=>{
  const match=new RegExp(`(?:^|\\n)((?:async )?function ${name}\\()`).exec(source);assert.ok(match,name);
  const start=match.index+(source[match.index]==='\n'?1:0),next=/\n(?:async )?function /.exec(source.slice(start+1));
  return source.slice(start,next?start+1+next.index:source.length);
};
const status={configured:true,available:true},targets={targets:[],runs:[]};
function fixture(impl=async path=>path==='/api/backup/status'?status:targets,realRequest=false){
  ui.dismissDialog($('#modal-root'));ui.renderMarkup($('#app'),'');
  const state={user:{id:'owner',username:'owner',role:'superadmin'},saving:false},calls=[],notices=[],downloads=[];
  const request=(path,options)=>{calls.push({path,...options});return impl(path,options)};
  const shell=html=>ui.renderMarkup($('#app'),`<main>${html}</main>`);
  const session=[],noop=()=>{};
  const names=['sessionExpired','syncOverlayBackground','openModal','closeModal','dialogWriteTask','backupTargetKindLabel','backupRunRows','renderBackup','beginBackupRead','submitRestore','restoreFailed','refreshRestoredAccount','downloadBackup','targetAction','bindBackup','bindSiteBackup','refreshData','renderAuth'];
  const globals={
    $,$$,state,request,fetch:request,esc,shell,backupScheduleLabel,
    renderMarkup:ui.renderMarkup,prepareDialogContainer:ui.prepareDialogContainer,showDialog:ui.showDialog,dismissDialog:ui.dismissDialog,
    cancelDailyTypewriter:noop,setDailyImmersive:noop,openTargetModal:noop,applyTheme:noop,
    spacePageHead:()=>'<h1>数据备份</h1>',workspaceArt:()=>'',beijingDateTime:value=>value||'',today:()=> '2026-11-06',
    siteBackupSection:()=>'<button id="site-backup-export">整站导出</button><input id="site-backup-file" type="file">',
    toast:(...args)=>notices.push(args),downloadBlob:(blob,name)=>downloads.push({blob,name}),
    browserNavigation:{suspend:noop,reset:()=>session.push('reset')},reviewNavigation:{clear:noop},init:async()=>session.push('init'),
  };
  const functions=new Function(...Object.keys(globals),`let modalReturnFocus=null;\n${realRequest?owner('request'):''}\n${names.map(owner).join('\n')}\nreturn {renderBackup,bindBackup,bindSiteBackup,openModal,closeModal,refreshData};`)(...Object.values(globals));
  return {state,calls,notices,downloads,session,...functions};
}
function choose(id,file){const input=$(id);Object.defineProperty(input,'files',{value:[file],configurable:true});input.dispatchEvent(new win.Event('change',{bubbles:true}));}
function submit(id){$(id).dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true}));}
const file={name:'private.shendu',size:64,text:async()=> 'encrypted-backup-text'};
const preview={ownerUsername:'owner',count:1,counts:{record:1},requiresOwnerConfirmation:false};

test('personal backup actions carry the displayed password and target revisions',async()=>{
  const target={id:'sample',kind:'s3',name:'备份',schedule:'manual',revision:'displayed-target'};
  const f=fixture(async path=>{
    if(path==='/api/backup/status')return {...status,passwordRevision:'displayed-password'};
    if(path==='/api/backup/targets')return {targets:[target],runs:[]};
    if(path==='/api/backup/export')return new Blob(['exported']);
    return {ok:true};
  });
  await f.renderBackup();
  $('#backup-export').click();await settle();
  assert.equal(f.calls.find(c=>c.path==='/api/backup/export').body.passwordRevision,'displayed-password');
  $('#backup-password').click();await settle();
  $('#backup-pass-form input').value='replacement-backup-password';submit('#backup-pass-form');await settle();
  assert.equal(f.calls.find(c=>c.path==='/api/backup/password').body.passwordRevision,'displayed-password');
  $('[data-target-run]').click();await settle();
  const run=f.calls.find(c=>c.path.endsWith('/run'));
  assert.equal(run.headers['X-Shendu-Backup-Revision'],'displayed-password');
  assert.equal(run.headers['X-Shendu-Target-Revision'],'displayed-target');
  $('[data-target-delete]').click();await settle();$('#delete-target-confirm').click();await settle();
  assert.equal(f.calls.find(c=>c.method==='DELETE').headers['X-Shendu-Target-Revision'],'displayed-target');
});

test('backup page loads belong to their original visit and account, and metadata remains plain text',async()=>{
  const pending=[];const f=fixture(()=>new Promise((resolve,reject)=>pending.push({resolve,reject})));
  const first=f.renderBackup(),old=$('#backup-content'),second=f.renderBackup(),current=$('#backup-content');
  pending[0].resolve(status);pending[1].resolve(targets);await first;assert.notEqual(old,current);assert.equal(current.querySelector('.workspace-backup-grid'),null);
  pending[2].resolve(status);pending[3].resolve({targets:[{id:'target',name:'<img src=x onerror=alert(1)>',kind:'s3',schedule:'manual',last_error:'<script>bad</script>'}],runs:[{created_at:'2026-11-06',status:'error',message:'<svg onload=alert(1)>'}]});await second;
  assert.equal(current.querySelector('script,svg,[onerror],[onload]'),null);assert.match(current.textContent,/<img src=x onerror=alert\(1\)>/);
  const third=f.renderBackup();f.state.user={id:'other',username:'other'};pending[4].reject(new Error('late failure'));pending[5].resolve(targets);await third;
  assert.equal($('#backup-retry'),null,'old account errors cannot alter new account rendering');
});

test('backup page shows exact Beijing plans and complete target-aware result rows without the old twelve-row truncation',async()=>{
  const payload={targets:[
    {id:'cloud',name:'云存储',kind:'s3',schedule:'daily',scheduleTime:'02:35',scheduleWeekday:1},
    {id:'dav',name:'家里网络存储',kind:'webdav',schedule:'weekly',scheduleTime:'21:10',scheduleWeekday:7}
  ],runs:Array.from({length:16},(_,index)=>({operation:'backup',created_at:'2026-11-06',target_name:index%2?'家里网络存储':'云存储',target_kind:index%2?'webdav':'s3',trigger:index%2?'scheduled':'manual',status:index%2?'error':'success',message:index%2?'备份上传失败':'备份成功'}))};
  const f=fixture(async path=>path==='/api/backup/status'?status:payload);await f.renderBackup();
  assert.match($('.workspace-external-backup').textContent,/每天 02:35（北京时间）/);
  assert.match($('.workspace-external-backup').textContent,/每周日 21:10（北京时间）/);
  assert.deepEqual($$('.backup-runs-table th').map(node=>node.textContent),['时间','备份目标','执行方式','结果','说明']);
  assert.equal($$('.backup-runs-table tbody tr').length,16);
  assert.match($('.workspace-backup-runs').textContent,/最近十天（北京时间）/);
  const row=$('.backup-runs-table tbody tr');assert.match(row.textContent,/云存储.*S3 兼容存储.*手动备份.*备份成功/);
});

test('personal backup inspection is single-flight, busy-protected and cannot replace a newer dialog',async()=>{
  let finish;const f=fixture(path=>path==='/api/data/inspect'?new Promise(resolve=>{finish=resolve}):Promise.resolve(path==='/api/backup/status'?status:targets));
  await f.renderBackup();choose('#backup-file',file);await settle();$('#restore-password-form input').value='private-backup-password';
  submit('#restore-password-form');submit('#restore-password-form');assert.equal(f.calls.filter(call=>call.path==='/api/data/inspect').length,1);
  assert.equal(f.state.saving,true);assert.equal($('#modal-root').dataset.persistent,'1');f.closeModal();assert.ok($('#restore-password-form'));
  f.closeModal(true);f.openModal('<div class="modal-head"><h2>另一个确认</h2></div><input id="new-dialog">','',true);
  finish(preview);await settle();assert.ok($('#new-dialog'));assert.equal($('#apply-restore'),null);assert.equal(f.state.saving,false);assert.equal($('#modal-root').dataset.persistent,'1');
});

test('personal restore keeps exact file/password/mode, retries failure and refreshes only its current owner',async()=>{
  let finish,fail=true;const f=fixture((path,options)=>{
    if(path==='/api/data/inspect')return Promise.resolve(preview);
    if(path==='/api/data/import')return new Promise((resolve,reject)=>{finish=()=>fail?reject(new Error('恢复失败')):resolve({ok:true})});
    if(path==='/api/me')return Promise.resolve({user:{id:'owner',username:'owner'},stage:{name:'kept'},theme:{}});
    if(path==='/api/records')return Promise.resolve({records:[{id:'restored'}]});
    if(path==='/api/stats')return Promise.resolve({total:1});
    return Promise.resolve(path==='/api/backup/status'?status:targets);
  });
  await f.renderBackup();choose('#backup-file',file);await settle();$('#restore-password-form input').value='private-backup-password';submit('#restore-password-form');await settle();
  $('#restore-mode').value='replace';const button=$('#apply-restore');button.click();button.click();assert.equal(f.calls.filter(call=>call.path==='/api/data/import').length,1);
  assert.deepEqual(f.calls.find(call=>call.path==='/api/data/import').body,{encryptedBackup:'encrypted-backup-text',password:'private-backup-password',sourceUsername:'',mode:'replace',confirmation:'RESTORE'});
  finish();await settle();assert.equal($('#apply-restore'),button);assert.equal(button.disabled,false);assert.equal($('#restore-mode').value,'replace');assert.equal(f.state.saving,false);
  fail=false;button.click();finish();await settle();assert.deepEqual(f.state.records,[{id:'restored'}]);assert.equal($('#apply-restore'),null);assert.ok($('#backup-export'));assert.equal(f.state.saving,false);
});

test('personal restore discloses date counts, replacement, and legacy preservation before confirmation',async()=>{
  for(const [dateMarks,expected] of [
    [3,/纪念日、生日与倒计时共 3 条.*安全合并会保留已有日期列表.*完整恢复会用备份中的日期替换当前列表/],
    [0,/纪念日、生日与倒计时共 0 条.*完整恢复会清空当前日期列表/],
    [null,/未包含日期记录.*保留现有日期列表/],
  ]){
    const f=fixture(async path=>path==='/api/data/inspect'?{...preview,dateMarks}:path==='/api/backup/status'?status:targets);
    await f.renderBackup();choose('#backup-file',file);await settle();
    $('#restore-password-form input').value='private-backup-password';submit('#restore-password-form');await settle();
    assert.match($('#modal-root .lock-summary').textContent,expected);
    f.closeModal(true);
  }
});

test('late personal file reads and stale account exports do not open dialogs or download data',async()=>{
  let read,download;const f=fixture(path=>path==='/api/backup/export'?new Promise(resolve=>{download=resolve}):Promise.resolve(path==='/api/backup/status'?status:targets));
  await f.renderBackup();choose('#backup-file',{...file,text:()=>new Promise(resolve=>{read=resolve})});
  const next=f.renderBackup();read('late-file');await next;await settle();assert.equal($('#restore-password-form'),null);
  $('#backup-export').click();$('#backup-export').click();assert.equal(f.calls.filter(call=>call.path==='/api/backup/export').length,1);
  f.state.user={id:'other',username:'other'};download(new win.Blob(['encrypted']));await settle();assert.deepEqual(f.downloads,[]);
});

test('personal and site reads share one owner, and a late read cannot displace another dialog',async()=>{
  const f=fixture();await f.renderBackup();
  for(const [first,second,form] of [['#backup-file','#site-backup-file','#site-inspect-form'],['#site-backup-file','#backup-file','#restore-password-form']]){
    let finish;
    choose(first,{...file,text:()=>new Promise(resolve=>{finish=resolve})});
    choose(second,file);await settle();assert.ok($(form));f.closeModal();
    finish('old encrypted data');await settle();assert.equal($('#modal-root .modal'),null);
  }
  let finish;
  choose('#backup-file',{...file,text:()=>new Promise(resolve=>{finish=resolve})});
  $('#backup-password').click();finish('old encrypted data');await settle();
  assert.ok($('#backup-pass-form'));assert.equal($('#restore-password-form'),null);
});

test('both restore pickers reject oversized files before reading and reject empty content',async()=>{
  const f=fixture();await f.renderBackup();
  for(const [id,limit] of [['#backup-file',36],['#site-backup-file',128]]){
    let reads=0;
    choose(id,{...file,size:limit*1024*1024+1,text:async()=>{reads++;return 'oversized'}});
    assert.equal(reads,0);assert.match(f.notices.at(-1)[0],new RegExp(String(limit)));
    choose(id,{...file,size:0,text:async()=>''});await settle();
    assert.match(f.notices.at(-1)[0],/文件为空/);assert.equal($('#modal-root .modal'),null);
  }
});

test('committed restore with a failed reload retries only the reads, never the import',async()=>{
  let fail=true;
  const f=fixture(async path=>{
    if(path==='/api/data/inspect')return preview;
    if(path==='/api/data/import')return {ok:true};
    if(path==='/api/me')return {user:{id:'owner',username:'owner'},theme:{}};
    if(path==='/api/records'){if(fail)throw new Error('offline');return {records:[{id:'restored'}]}}
    if(path==='/api/stats')return {total:1};
    return path==='/api/backup/status'?status:targets;
  });
  await f.renderBackup();choose('#backup-file',file);await settle();
  $('#restore-password-form input').value='private-backup-password';submit('#restore-password-form');await settle();
  $('#apply-restore').click();await settle();
  assert.equal($('#apply-restore'),null);assert.match($('#modal-root').textContent,/备份已恢复/);
  f.closeModal();assert.ok($('#retry-restore-refresh'));fail=false;
  const retry=$('#retry-restore-refresh');retry.click();retry.click();await settle();
  assert.equal(f.calls.filter(c=>c.path==='/api/data/import').length,1);
  assert.equal(f.calls.filter(c=>c.path==='/api/records').length,2);
  assert.deepEqual(f.state.records,[{id:'restored'}]);assert.equal(f.state.saving,false);
  assert.equal($('#modal-root .modal'),null);
});

test('a changed restore revision invalidates both personal modes and site confirmation',async()=>{
  for(const mode of ['replace','merge','site']){
    const site=mode==='site',revision='checked-'+mode;
    const f=fixture(async path=>{
      if(path.endsWith('/inspect'))return {...preview,users:1,records:1,settings:0,targets:0,restoreRevision:revision};
      if(path==='/api/data/import'||path==='/api/admin/site-backup/restore')throw Object.assign(new Error('stale'),{status:409,code:'backup_preview_stale'});
      return path==='/api/backup/status'?status:targets;
    });
    await f.renderBackup();choose(site?'#site-backup-file':'#backup-file',file);await settle();
    const form=site?'#site-inspect-form':'#restore-password-form';
    $(form+' input').value='private-backup-password';submit(form);await settle();
    if(site){
      $('#site-restore-current-password').value='current-login-password';$('#site-restore-confirmation').value='恢复全部资料';
      submit('#site-restore-form');
    }else{$('#restore-mode').value=mode;$('#apply-restore').click()}
    await settle();
    const call=f.calls.at(-1);
    assert.equal(call.path,site?'/api/admin/site-backup/restore':'/api/data/import');
    assert.equal(call.body.restoreRevision,revision);if(!site)assert.equal(call.body.mode,mode);
    assert.equal($('#modal-root .modal'),null);assert.match(f.notices.at(-1)[0],/重新选择备份文件并校验/);
    assert.equal(f.state.saving,false);assert.equal(f.state.user.id,'owner');
  }
});

test('site backup inspection and restore cannot duplicate or finish into another account/dialog',async()=>{
  let inspect,restore;const f=fixture(path=>{
    if(path==='/api/admin/site-backup/inspect')return new Promise(resolve=>{inspect=resolve});
    if(path==='/api/admin/site-backup/restore')return new Promise(resolve=>{restore=resolve});
    return Promise.resolve(path==='/api/backup/status'?status:targets);
  });
  await f.renderBackup();choose('#site-backup-file',{...file,name:'site.shendu-site'});await settle();$('#site-inspect-form input').value='site-backup-password';submit('#site-inspect-form');submit('#site-inspect-form');
  assert.equal(f.calls.filter(call=>call.path==='/api/admin/site-backup/inspect').length,1);inspect({createdAt:'2026-11-06',users:1,records:1,settings:1,targets:0});await settle();
  $('#site-restore-current-password').value='current-login-password';$('#site-restore-confirmation').value='恢复全部资料';submit('#site-restore-form');submit('#site-restore-form');
  assert.equal(f.calls.filter(call=>call.path==='/api/admin/site-backup/restore').length,1);assert.equal(f.state.saving,true);f.closeModal();assert.ok($('#site-restore-form'));
  f.closeModal(true);f.openModal('<div class="modal-head"><h2>重新连接</h2></div><input id="new-owner-dialog">','',true);const replacement={id:'other',username:'other'};f.state.user=replacement;
  restore({});await settle();assert.equal(f.state.user,replacement);assert.ok($('#new-owner-dialog'));assert.equal(f.state.saving,false);
});

test('personal preview explains merge skips and full replacement, and remains bound to its original account',async()=>{
  const info={...preview,merge:{create:2,update:1,skip:3},replace:{deleteExisting:5,import:6},unsupportedFields:['legacy']};
  const f=fixture(async path=>path==='/api/data/inspect'?info:path==='/api/backup/status'?status:targets);
  await f.renderBackup();choose('#backup-file',file);await settle();
  choose('#site-backup-file',file);await settle(); // A late picker notification must not invalidate an open dialog.
  $('#restore-password-form input').value='private-backup-password';submit('#restore-password-form');await settle();
  assert.match($('.lock-summary').textContent,/新增 2 条复盘、更新 1 条、跳过 3 条.*删除现有 5 条复盘，再导入 6 条.*不支持的字段/);
  f.state.user={id:'different'};$('#apply-restore').click();await settle();
  assert.equal(f.calls.some(c=>c.path==='/api/data/import'),false);
});

test('a malformed preview or restore response cannot produce a successful restore or log out a new account',async()=>{
  for(const site of [true,false]){
    let malformed=true;
    const f=fixture(async path=>{
      if(path.endsWith('/inspect')&&!malformed)return site?{users:1,records:0,settings:0,targets:0}:preview;
      if(path==='/api/backup/status')return status;
      if(path==='/api/backup/targets')return targets;
      if(path.endsWith('/restore'))throw Object.assign(new Error('invalid response'),{code:'response_invalid'});
      return new Blob(['unexpected response']);
    });
    await f.renderBackup();choose(site?'#site-backup-file':'#backup-file',file);await settle();
    const form=site?'#site-inspect-form':'#restore-password-form';
    $(form+' input').value='private-backup-password';submit(form);await settle();
    assert.ok($(form));assert.match(f.notices.at(-1)[0],/重新校验/);malformed=false;submit(form);await settle();
    if(site){
      $('#site-restore-current-password').value='current-login-password';$('#site-restore-confirmation').value='恢复全部资料';
      submit('#site-restore-form');
    }else $('#apply-restore').click();
    await settle();
    assert.equal($('#modal-root .modal'),null);assert.equal(f.state.saving,false);assert.equal(f.state.user.id,'owner');
    assert.match(f.notices.at(-1)[0],/未收到恢复结果/);assert.deepEqual(f.session,[]);
  }
});

for(const failure of [new TypeError('Network request failed'),...[408,502,504].map(status=>Object.assign(new Error('Gateway timeout'),{status}))]){
test('a lost restore reply requires verification before another write – '+(failure.status||failure.name),async()=>{
  const f=fixture(async path=>{
    if(path==='/api/data/inspect')return preview;
    if(path==='/api/data/import')throw failure;
    return path==='/api/backup/status'?status:targets;
  });
  await f.renderBackup();choose('#backup-file',file);await settle();
  $('#restore-password-form input').value='private-backup-password';submit('#restore-password-form');await settle();
  const button=$('#apply-restore');button.click();await settle();
  assert.equal($('#apply-restore'),null);assert.equal(f.state.saving,false);
  assert.match(f.notices.at(-1)[0],/未收到恢复结果/);
  button.click();await settle();assert.equal(f.calls.filter(c=>c.path==='/api/data/import').length,1);
});
}

test('confirmed site restore immediately clears the previous session before reloading authentication',async()=>{
  const f=fixture(async path=>{
    if(path.endsWith('/inspect'))return {users:1,records:1,settings:0,targets:0};
    if(path.endsWith('/restore'))return {ok:true,relogin:true};
    return path==='/api/backup/status'?status:targets;
  });
  f.state.records=[{id:'previous'}];f.state.current=f.state.records[0];
  await f.renderBackup();choose('#site-backup-file',file);await settle();
  $('#site-inspect-form input').value='site-backup-password';submit('#site-inspect-form');await settle();
  $('#site-restore-current-password').value='current-login-password';$('#site-restore-confirmation').value='恢复全部资料';submit('#site-restore-form');await settle();
  assert.equal(f.state.user,null);assert.deepEqual(f.state.records,[]);assert.equal(f.state.current,null);
  assert.equal($('#site-restore-form'),null);assert.equal($('#backup-content'),null);
  assert.deepEqual(f.session,['reset','init']);assert.equal(f.state.saving,false);
});

test('site restore distinguishes an explicitly empty date list from a backup without date data',async()=>{
  for(const [dateMarks,legacyDateMarksPreserved,expected] of [
    [3,false,/纪念日、生日与倒计时共 3 条.*用备份中的日期替换现有列表/],
    [0,false,/纪念日、生日与倒计时共 0 条.*清空现有日期列表/],
    [0,true,/未包含日期记录.*保留同一账户的现有日期列表/],
  ]){
    const sitePreview={users:1,records:0,settings:0,targets:0,dateMarks,legacyDateMarksPreserved};
    const f=fixture(async path=>path==='/api/admin/site-backup/inspect'?sitePreview:path==='/api/backup/status'?status:targets);
    await f.renderBackup();choose('#site-backup-file',{...file,name:'site.shendu-site'});await settle();
    $('#site-inspect-form input').value='site-backup-password';submit('#site-inspect-form');await settle();
    assert.match($('#modal-root .lock-summary').textContent,expected);
    f.closeModal(true);
  }
});

test('site export blocks duplicate submissions and a cancelled owner cannot download or close new UI',async()=>{
  let finish;const f=fixture(path=>path==='/api/admin/site-backup/export'?new Promise(resolve=>{finish=resolve}):Promise.resolve(path==='/api/backup/status'?status:targets));
  await f.renderBackup();$('#site-backup-export').click();$('#site-current-password').value='current-login-password';$('#site-export-password').value='site-backup-password';$('#site-export-password-confirm').value='site-backup-password';
  submit('#site-export-form');submit('#site-export-form');assert.equal(f.calls.filter(call=>call.path==='/api/admin/site-backup/export').length,1);
  f.closeModal(true);f.openModal('<div class="modal-head"><h2>新页面</h2></div><input id="replacement-dialog">');finish(new win.Blob(['encrypted']));await settle();
  assert.deepEqual(f.downloads,[]);assert.ok($('#replacement-dialog'));assert.equal(f.state.saving,false);
});

test('account refresh never commits responses after its caller or account became stale',async()=>{
  const pending=[];const f=fixture(()=>new Promise(resolve=>pending.push(resolve)));const original=f.state.user;
  const refresh=f.refreshData();const replacement={id:'other',username:'other'};f.state.user=replacement;
  pending[0]({user:original,stage:{name:'old'},theme:{}});pending[1]({records:[{id:'old'}]});pending[2]({total:7});assert.equal(await refresh,false);assert.equal(f.state.user,replacement);assert.equal(f.state.records,undefined);
  const guarded=f.refreshData(()=>false);pending[3]({user:replacement,stage:{},theme:{}});pending[4]({records:[]});pending[5]({total:0});assert.equal(await guarded,false);assert.equal(f.state.records,undefined);
});

test.afterEach(()=>{ui.dismissDialog($('#modal-root'));ui.disposeUi($('#app'));$('#app').replaceChildren()});
test.after(()=>dom.window.close());

const jsonResponse=value=>({ok:true,status:200,headers:{get:()=> 'application/json'},json:async()=>value});
const unauthorized=()=>({ok:false,status:401,headers:{get:()=> 'application/json'},json:async()=>({error:'unauthorized',message:'expired session'})});

test('desktop and iPhone backup downloads require a complete response bound to the original account',async()=>{
  for(const site of [false,true]){
    let response;
    const path=site?'/api/admin/site-backup/export':'/api/backup/export';
    const f=fixture(async route=>route===path?response:jsonResponse(route==='/api/backup/status'?status:targets),true);
    await f.renderBackup();
    if(site){
      $('#site-backup-export').click();$('#site-current-password').value='current-login-password';
      $('#site-export-password').value='site-backup-password';$('#site-export-password-confirm').value='site-backup-password';
    }
    const start=()=>site?submit('#site-export-form'):$('#backup-export').click();
    for(const [code,type,bytes,body] of [[200,'text/html',5,'error'],[200,'application/octet-stream',0,''],[206,'application/octet-stream',4,'part'],[200,'application/octet-stream',8,'part']]){
      response=new Response(body,{status:code,headers:{'content-type':type,'content-length':String(bytes)}});
      start();await settle();assert.equal(f.downloads.length,0);assert.equal(f.notices.at(-1)[1],'error');
    }
    try{
      if(site)document.documentElement.dataset.shenduClient='iphone';
      response=new Response('encrypted',{headers:{'content-type':'application/octet-stream','content-length':'9'}});
      start();await settle();
      assert.equal(f.downloads.length,1);assert.equal(await f.downloads[0].blob.text(),'encrypted');
      assert.match(f.downloads[0].name,site?/^shendu-site-2026-11-06-[a-f0-9]{8}\.shendu-site$/:/^shendu-2026-11-06-[a-f0-9]{8}\.shendu$/);
      assert.match(f.notices.at(-1)[0],site?/存储到文件/:/确认文件已保存/);
      for(const call of f.calls.filter(c=>c.path===path))assert.equal(new Headers(call.headers).get('X-Shendu-Account-Id'),'owner');
    }finally{delete document.documentElement.dataset.shenduClient}
  }
});

test('obsolete backup load, export and inspect 401 responses preserve newer account dialogs',async()=>{
  for(const phase of ['load','export','inspect']){
    let finish,hold=phase==='load';
    const f=fixture(path=>hold?new Promise(resolve=>{finish=resolve}):Promise.resolve(jsonResponse(path==='/api/backup/status'?status:targets)),true);
    if(phase==='load')void f.renderBackup();else{
      await f.renderBackup();hold=true;
      if(phase==='export')$('#backup-export').click();
      else{choose('#backup-file',file);await settle();$('#restore-password-form input').value='private-backup-password';submit('#restore-password-form')}
    }
    f.closeModal(true);f.state.user={id:'new-owner',username:'new-owner',role:'member'};
    f.openModal('<div class="modal-head"><h2>新的操作</h2></div><input id="replacement-value" value="保留新账户输入">','',true);
    finish(unauthorized());await settle();
    assert.equal($('#replacement-value')?.value,'保留新账户输入',phase);assert.equal($('#reauth-form'),null);assert.deepEqual(f.downloads,[]);assert.notEqual(f.state.reauthOpen,true);
  }
});
