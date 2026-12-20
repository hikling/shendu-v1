import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {openingTasks, showOpeningReminder} from '../public/opening-reminder.js';
import {mountDateMarksPage} from '../public/date-marks-ui.js';

const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const dom=new JSDOM(html,{url:'http://localhost',pretendToBeVisual:true}),win=dom.window;
for(const name of ['window','document','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','HTMLButtonElement','HTMLFormElement','Element','Node','NodeFilter','Event','CustomEvent','KeyboardEvent','MouseEvent','MutationObserver','getComputedStyle','FormData'])globalThis[name]=win[name];
Object.defineProperty(globalThis,'navigator',{value:win.navigator,configurable:true});
globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);
globalThis.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};
win.HTMLElement.prototype.scrollIntoView=function(){};
const ui=await import('../public/ui/shadcn.js');
const $=(selector,root=document)=>root.querySelector(selector),$$=(selector,root=document)=>[...root.querySelectorAll(selector)];
const app=$('#app'),notifications=$('#toast-root');
ui.initializeToasts(notifications);
const owner=name=>{
  const start=source.indexOf(`function ${name}(`),next=/\n(?:async )?function /.exec(source.slice(start+1)),end=next?start+1+next.index:-1;
  assert.ok(start>=0&&end>start,`locate actual ${name} owner`);
  return source.slice(start,end);
};
const names=['syncOverlayBackground','openModal','closeModal','renderAuth','sessionExpired'];
const state={};
const logins=[];let loginOk=true;
const login=async(path,options)=>{logins.push({path,...options});return{ok:loginOk,json:async()=>loginOk?{user:{...state.user}}:{message:'登录失败'}}};
const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const controls=new Function('$','$$','state','prepareDialogContainer','showDialog','dismissDialog','cancelDailyTypewriter','setDailyImmersive','reviewNavigation','renderMarkup','esc','fetch','toast',`const browserNavigation={suspend(){}};let modalReturnFocus=null;\n${names.map(owner).join('\n')}\nreturn {openModal,closeModal,renderAuth,sessionExpired};`)($,$$,state,ui.prepareDialogContainer,ui.showDialog,ui.dismissDialog,()=>{},()=>{},{clear(){}},ui.renderMarkup,escape,login,()=>{});
const settle=()=>new Promise(resolve=>setTimeout(resolve,30));

test('opening tasks use the previous civil day and only actionable, unverified due records', () => {
  const record = (id, period, status, data) => ({id, period, status, type:'daily', data});
  const records = [
    record('legacy','2026-12-31','verified',{answers:{tomorrow:['散步']}}),
    record('today','2027-01-01','draft',{}),
    record('due','2026-12-30','completed',{verifyDate:'2027-01-01'}),
    record('late','2026-12-28','completed',{verifyDate:'2026-12-31'}),
    record('future','2026-12-29','completed',{verifyDate:'2027-01-03'}),
    record('locked','2026-12-26','completed',{verifyDate:'2026-12-30'}),
    record('done','2026-12-25','verified',{verifyDate:'2027-01-01'}),
  ];
  const tasks = openingTasks(records, '2027-01-01', r => r.id === 'locked' ? '2027-01-05' : '2026-12-01');
  assert.equal(tasks.plan, '散步');
  assert.equal(tasks.dailyStatus, 'draft');
  assert.deepEqual(tasks.due.map(r => r.id), ['due']);
  assert.deepEqual(tasks.overdue.map(r => r.id), ['late']);
});

test('opening tasks normalize old date fields without modifying records or including invalid days', () => {
  const record = (id, verifyDate) => ({id, type:'daily', status:'completed', data:{verifyDate}});
  const records = [
    record('normal','2028-02-28'), record('old',['2028-02-27']), record('today',['2028-02-29']),
    record('impossible','2027-02-29'), record('invalid',123),
  ];
  const tasks = openingTasks(records, '2028-02-29', () => '2027-01-01');
  assert.deepEqual(tasks.overdue.map(r => r.data.verifyDate), ['2028-02-27','2028-02-28']);
  assert.deepEqual(tasks.due.map(r => r.data.verifyDate), ['2028-02-29']);
  assert.deepEqual(records[1].data.verifyDate, ['2028-02-27']);
});

test('opening reminder can close while reading; retry and lunar dates belong to the current dialog',async t=>{
  t.after(()=>controls.closeModal(true));
  const requests=[],visited=[];
  const open=()=>showOpeningReminder({
    day:'2026-02-17',records:[],earliestVerification:()=>'2026-02-17',lunarDates:ui.dateMarkLunar,esc:escape,
    openModal:controls.openModal,closeModal:controls.closeModal,render:ui.renderMarkup,isCurrent:()=>true,
    request:(path,opts,current)=>new Promise((resolve,reject)=>requests.push({path,current,resolve,reject})),
    onDaily:()=>visited.push('daily'),onDates:()=>visited.push('dates'),
  });
  open();
  assert.ok(app.inert);
  assert.ok($('.opening-reminder [data-reminder-daily]'));
  $('.opening-reminder [data-close]').click();
  assert.equal(app.inert,false);
  open();
  requests[0].resolve({entries:[{kind:'countdown',title:'旧日期',date:'2026-02-17'}]});
  requests[1].reject(new Error('offline'));
  await settle();
  assert.equal(requests[0].current(),false);
  assert.doesNotMatch($('.opening-reminder').textContent,/旧日期/);
  $('[data-reminder-retry]').click();
  assert.equal(requests[2].path,'/api/date-marks');
  requests[2].resolve({entries:[
    {kind:'birthday',calendar:'lunar',title:'<生日>',date:'2025-01-29'},
    {kind:'countdown',title:'明天出发',date:'2026-02-18'},
    {kind:'countdown',title:'昨日',date:'2026-02-16'},
    {kind:'countdown',title:'第十五天',date:'2026-03-04'},
    {kind:'countdown',title:'第十六天',date:'2026-03-05'},
  ]});
  await settle();
  assert.deepEqual($$('.opening-dates strong').map(n=>n.textContent),['<生日>','明天出发','第十五天']);
  assert.match($('.opening-dates').textContent,/农历生日.*今天/s);
  assert.doesNotMatch($('.opening-dates').textContent,/第十六天/);
  $('[data-reminder-dates]').click();
  assert.deepEqual(visited,['dates']);
  assert.equal(app.inert,false);
});

function openReminderFor(accountId, day, request, manual = false) {
  showOpeningReminder({
    accountId, day, request, manual, records: [], earliestVerification: () => day,
    lunarDates: ui.dateMarkLunar, esc: escape, ...controls, render: ui.renderMarkup,
    isCurrent: () => true,
  });
}

test('the footer checkbox immediately sets or cancels the reminder preference for this account and Beijing day', async t => {
  let reads = 0;
  const request = async () => { reads++; return {entries: []}; };
  const today = '2026-12-31';
  const open = (account = 'alice', day = today) => openReminderFor(account, day, request);
  const toggle = () => $('.opening-footer [role="checkbox"]').click();
  t.after(() => { controls.closeModal(true); win.localStorage.clear(); });

  open();
  toggle();
  await settle();
  toggle();
  controls.closeModal(true);
  open();
  assert.equal(reads, 2, 'unchecking before closing restores the next opening');

  toggle();
  controls.closeModal(true); // Leaving the page does not press the acknowledgement button.
  open();
  assert.equal($('.opening-reminder'), null);
  assert.equal(reads, 2, 'a muted opening never fetches private dates');

  open('bob');
  assert.ok($('.opening-reminder'), 'the next login has an independent preference');
  controls.closeModal(true);
  open();
  assert.equal($('.opening-reminder'), null, 'switching accounts preserves the first account’s choice');

  open('alice', '2027-01-01');
  assert.ok($('.opening-reminder'));
  assert.equal($('.opening-footer [role="checkbox"]').getAttribute('aria-checked'), 'false');
});

test('opening the phone reminder manually preserves the muted day until explicitly changed', async t => {
  t.after(() => { controls.closeModal(true); win.localStorage.clear(); });
  const open = manual => openReminderFor('manual', '2026-12-12', async () => ({entries: []}), manual);
  const checkbox = () => $('.opening-footer [role="checkbox"]');
  open(false);
  checkbox().click();
  controls.closeModal(true);
  open(true);
  assert.equal(checkbox().getAttribute('aria-checked'), 'true');
  controls.closeModal(true);
  open(false);
  assert.equal($('.opening-reminder'), null);
  open(true);
  checkbox().click();
  controls.closeModal(true);
  open(false);
  assert.equal(checkbox().getAttribute('aria-checked'), 'false');
});

test('when browser storage is blocked the reminder remains usable and can be shown on re-entry', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(win, 'localStorage');
  Object.defineProperty(win, 'localStorage', {
    configurable: true,
    get() { throw new win.DOMException('Storage blocked', 'SecurityError'); },
  });
  t.after(() => { Object.defineProperty(win, 'localStorage', descriptor); controls.closeModal(true); });
  const open = () => openReminderFor('private', '2026-12-31', async () => ({entries: []}));
  open();
  $('.opening-footer [role="checkbox"]').click();
  await settle();
  assert.equal($('.opening-footer [role="checkbox"]').getAttribute('aria-checked'), 'false');
  assert.match($('.opening-footer [role="status"]').textContent, /未能保存/);
  $('.opening-footer [data-close]').click();
  assert.equal(app.inert, false);
  open();
  assert.ok($('.opening-reminder'));
});

test('the countdown year preset follows the civil calendar across leap days', async t => {
  ui.renderMarkup(app,'<div id="solar-picker"></div>');
  const host = $('#solar-picker');
  t.after(() => ui.disposeUi(host));
  for (const [today, preset, expected] of [
    ['2027-03-01','1年后','2028-03-01'],
    ['2028-02-29','1年后','2029-02-28'],
    ['9999-12-30','7天后','9999-12-31'],
  ]) {
    let selected;
    ui.showDateMarkSolarPicker(host, {today, value:'2027-03-01', onSelect:date => { selected = date; }});
    $('[data-solar-picker-trigger]').click();
    await settle();
    $$('.date-mark-solar-preset').find(button => button.textContent === preset).click();
    assert.equal(selected, expected);
    ui.disposeUi(host);
  }
});

test('manual solar date edits keep partial text while clearing the previous saved value', async t => {
  ui.renderMarkup(app,'<div id="solar-picker"></div>');
  const host = $('#solar-picker');
  t.after(() => ui.disposeUi(host));
  let selected;
  function select(value) {
    selected = value;
    ui.showDateMarkSolarPicker(host, {today:'2027-03-01', value, onSelect:select});
  }
  select('2027-03-01');
  const field = $('[data-solar-manual-input]');
  const type = async text => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, text);
    field.dispatchEvent(new Event('input', {bubbles:true}));
    await settle();
    assert.equal(field.value, text);
  };
  await type('2');
  assert.equal(selected, '');
  await type('2028-02-2');
  await type('2028-02-29');
  assert.equal(selected, '2028-02-29');
  await type('2029-02-29');
  assert.equal(selected, '');
  assert.equal(field.getAttribute('aria-invalid'), 'true');
});

test('the built date dialog switches its real radio group and selects a valid lunar birthday',async()=>{
  ui.renderMarkup(app,'<div id="date-test"></div>');
  const controller=mountDateMarksPage($('#date-test'),{
    render:ui.renderMarkup,openModal:controls.openModal,closeModal:controls.closeModal,toast(){},
    lunarDates:ui.dateMarkLunar,
    request:async (path,options)=>({revision:'test',entries:options.body?.entries||[]}),
    writeTask:form=>({current:()=>form.isConnected,begin:()=>true,finish(){}})
  });
  try{
    await settle();
    $('button[data-mark-kind="birthday"]').click();
    const picker=$('[data-ui-choice-for="date-mark-calendar"]');
    $('[aria-label="农历"]',picker).click();
    await settle();
    const fieldset=$('[data-date-lunar]');
    assert.equal(fieldset.hidden,false);
    assert.equal($('[data-date-solar]').hidden,true);
    const year=$('#date-mark-lunar-year'),month=$('#date-mark-lunar-month'),day=$('#date-mark-lunar-day');
    assert.equal(month.dataset.slot,'native-select');
    assert.equal(day.dataset.slot,'native-select');
    year.value='2025';year.dispatchEvent(new Event('input',{bubbles:true}));
    month.value='-6';month.dispatchEvent(new Event('change',{bubbles:true}));
    day.value='5';day.dispatchEvent(new Event('change',{bubbles:true}));
    assert.match($('[data-date-conversion]').textContent,/2025年7月29日/);
    $('#date-mark-title').value='农历生日';
    $('#date-mark-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    await settle();
    assert.equal($('.is-birthday h3').textContent,'农历生日');
    assert.equal($('.is-birthday .date-mark-date time').dateTime,'2025-07-29');
    assert.equal(app.inert,false);
  }finally{controller.dispose();controls.closeModal(true)}
});

test('contextual finance receipt preview owns its header without generic dialog artwork',async()=>{
  ui.renderMarkup(app,'<button id="receipt-entry">查看截图</button>');const trigger=$('#receipt-entry');trigger.focus();
  controls.openModal('<div class="modal-head"><div><h2>买菜</h2><p>餐饮 · 支出 · ¥5.60 · 2026-11-17</p></div></div><div data-finance-image-view></div><button data-close>关闭</button>','finance-image-dialog');await settle();
  const modal=$('.modal.finance-image-dialog');assert.ok(modal);assert.equal(modal.classList.contains('legacy-dialog'),false);assert.equal($('.legacy-dialog-art',modal),null);assert.equal($('h2',modal).textContent,'买菜');assert.match(modal.textContent,/¥5\.60.*2026-11-17/);assert.equal(app.inert,true);
  $('[data-close]',modal).click();await settle();assert.equal(app.inert,false);assert.equal(document.activeElement,trigger);
  controls.openModal('<div class="modal-head"><h2>普通确认</h2></div><button data-close>关闭</button>');await settle();assert.ok($('.modal.legacy-dialog .legacy-dialog-art'));controls.closeModal(true);await settle();
});

test('application overlay owner makes live review descendants inert without disabling either overlay or notifications',async()=>{
  app.innerHTML='<header><button>设置</button></header><main id="daily-editor"><p aria-live="polite">预期验证日期</p><div><span aria-live="polite">已保存</span><button id="underlying-save">保存草稿</button><button>完成并锁定</button></div></main>';
  const save=$('#underlying-save');save.focus();
  controls.openModal('<div class="modal-head"><h2>完成确认</h2></div><button data-close>继续填写</button>');await settle();
  assert.equal(app.inert,true,'live date/save regions cannot expose the surrounding review controls');
  assert.equal($('#daily-editor').closest('#app'),app);assert.equal($('#modal-root .modal').closest('#app'),null);
  assert.notEqual($('#modal-root').inert,true);assert.notEqual(notifications.inert,true);
  ui.showToast(notifications,'请确认填写内容','info');await settle();assert.equal(notifications.closest('#app'),null);
  controls.closeModal();await settle();assert.equal(app.inert,false);assert.equal(document.activeElement,save);

});

test('full logged-out render removes body-level overlays and restores an interactive authentication screen',async()=>{
  controls.openModal('<div class="modal-head"><h2>正在验证</h2></div><button>继续</button>','',true);await settle();
  assert.equal(app.inert,true);
  controls.renderAuth();await settle();
  assert.equal(state.user,null);assert.equal(app.inert,false);
  assert.equal(document.querySelector('[role="dialog"]'),null);assert.ok($('#auth-form'));
});

test('notice decoration preserves close controls and excludes specialized dialog surfaces',async()=>{
  controls.openModal('<div class="modal-head"><div><h2>还有未保存内容</h2><p>继续填写后再保存。</p></div></div><button id="continue-writing" data-close>继续填写</button>');await settle();
  assert.ok($('.modal.legacy-dialog'));assert.equal($('.legacy-dialog-art').getAttribute('aria-hidden'),'true');assert.equal($('.legacy-dialog-art img').alt,'');
  $('#continue-writing').click();await settle();assert.equal($('.modal'),null);
  for(const [size,content] of [['workspace-dialog','<div class="modal-head"><h2>设置</h2></div><button data-close>关闭</button>'],['verification-dialog','<div class="modal-head"><h2>验证</h2></div><button data-close>关闭</button>'],['','<div class="modal-head"><h2>新建用户</h2></div><form id="user-form"><input name="username"></form>']]){
    controls.openModal(content,size);await settle();assert.equal($('.modal.legacy-dialog'),null);assert.equal($('.legacy-dialog-art'),null);controls.closeModal();await settle();
  }
});

test('persistent illustrated reauthentication retains the original unsaved editor on failure and success',async()=>{
  ui.renderMarkup(app,'<main><textarea id="unsaved-editor">未保存的原文</textarea><button id="editor-save">保存</button></main>');
  const editor=$('#unsaved-editor');state.user={id:'editor-owner',username:'<private-user>'};state.dirty=true;state.route='daily';$('#editor-save').focus();
  controls.sessionExpired();await settle();
  assert.equal(state.reauthOpen,true);assert.equal(state.dirty,true);assert.equal($('#unsaved-editor'),editor);assert.equal(app.inert,true);
  assert.ok($('.modal.legacy-reauth.legacy-dialog'));assert.equal($('.modal-close'),null);assert.equal($('#reauth-username').readOnly,true);assert.equal($('#reauth-username').value,'<private-user>');
  assert.equal($('#reauth-password').minLength,15);assert.equal($('#reauth-password').autocomplete,'current-password');
  controls.closeModal();assert.ok($('#reauth-form'),'persistent guard prevents dismissal');
  const submit=()=>$('#reauth-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  $('#reauth-password').value='a-secure-password';loginOk=false;submit();await settle();
  assert.ok($('#reauth-form'));assert.equal($('#unsaved-editor'),editor);assert.equal(editor.value,'未保存的原文');assert.equal(state.reauthOpen,true);
  loginOk=true;submit();await settle();
  assert.equal($('#reauth-form'),null);assert.equal(state.reauthOpen,false);assert.equal(state.dirty,true);assert.equal($('#unsaved-editor'),editor);assert.equal(app.inert,false);assert.equal(document.activeElement,$('#editor-save'));
  assert.equal(logins.length,2);assert.equal(logins[1].path,'/api/auth/login');assert.equal(logins[1].credentials,'same-origin');assert.deepEqual(JSON.parse(logins[1].body),{username:'<private-user>',password:'a-secure-password'});
});

test('a real date dialog retains the lunar selection through reauthentication without resubmitting', async t => {
  ui.renderMarkup(app, '<div id="date-test"></div>');
  state.user = {id:'date-owner', username:'date-owner'};
  state.route = 'date-marks';
  state.dirty = false;
  const writeTask = new Function('$','$$','state', owner('dialogWriteTask') + '\nreturn dialogWriteTask;')($,$$,state);
  const entry = {id:'b6248f88-f109-4cb6-b9bb-fdc649be1f41', kind:'birthday', title:'生日', date:'2025-07-29', note:'', calendar:'lunar'};
  const writes = [];
  const controller = mountDateMarksPage($('#date-test'), {
    render:ui.renderMarkup, ...controls, toast(){}, writeTask, lunarDates:ui.dateMarkLunar,
    showSolarPicker:ui.showDateMarkSolarPicker,
    request:async (path, options) => {
      if (!options.method) return {revision:'old', entries:[entry]};
      writes.push(options.body);
      if (writes.length === 1) {
        controls.sessionExpired();
        throw Object.assign(new Error('请重新登录'), {status:401});
      }
      return {revision:'new', entries:options.body.entries};
    },
  });
  t.after(() => {controller.dispose(); controls.closeModal(true);});
  await settle();
  $('[data-date-action="edit"]').click();
  $('#date-mark-note').value = '需要保留的备注';
  $('[name="avatarChoice"][value="avatar-05"]').click();
  $('#date-mark-form').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
  await settle();
  assert.equal(state.saving, false);
  $('#reauth-password').value = 'a-secure-password';
  $('#reauth-form').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
  await settle();
  assert.equal(controller.hasUnsavedDateForm(), true);
  $('[data-date-action="resume"]').click();
  assert.equal($('#date-mark-lunar-month').value, '-6');
  assert.equal($('#date-mark-lunar-day').value, '5');
  assert.equal($('#date-mark-note').value, '需要保留的备注');
  assert.equal($('[name="avatarChoice"]:checked').value, 'avatar-05');
  assert.equal(writes.length, 1);
  $('#date-mark-form').dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
  await settle();
  assert.deepEqual(writes[1], writes[0]);
  assert.equal(controller.hasUnsavedDateForm(), false);
});

test('illustrated registration preserves original identity and password constraints when switching to login',async()=>{
  controls.renderAuth({mode:'register',registrationOpen:true});await settle();
  assert.ok($('.auth-paper-shell'));assert.equal($('#displayName').name,'displayName');assert.equal($('#displayName').maxLength,32);assert.equal($('#username').minLength,3);assert.equal($('#username').maxLength,32);
  assert.equal($('#password').minLength,15);assert.equal($('#password').maxLength,128);assert.equal($('#password').autocomplete,'new-password');assert.equal($('#auth-error').getAttribute('role'),'status');
  $('#auth-switch').click();await settle();assert.equal($('#displayName'),null);assert.equal($('#password').autocomplete,'current-password');assert.ok($('#auth-form'));
});

test('backup target deletion waits for explicit confirmation and keeps cancellation, focus and retry safe',async()=>{
  ui.renderMarkup(app,'<button id="delete-test-target" data-target-delete="only-this-target">删除</button>');
  const requests=[];let fail=false,refreshed=0;
  const request=async(path,options)=>{requests.push({path,...options});if(fail)throw new Error('连接暂时失败');return{}};
  const bind=new Function('$','$$','state','openModal','closeModal','request','toast','renderBackup','bindSiteBackup',`${owner('dialogWriteTask')}\n${owner('bindBackup')}\nreturn bindBackup;`)($,$$,state,controls.openModal,controls.closeModal,request,()=>{},()=>{refreshed++},()=>{});
  bind({});const trigger=$('#delete-test-target');trigger.focus();trigger.click();await settle();
  assert.equal(requests.length,0);assert.ok($('.modal.legacy-dialog'));assert.match($('.backup-notice').textContent,/远端的备份文件不会被删除/);
  $('.modal-actions [data-close]').click();await settle();assert.equal(requests.length,0);assert.equal(document.activeElement,trigger);
  trigger.click();await settle();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();
  assert.equal($('.modal'),null);assert.equal(requests.length,0);assert.equal(document.activeElement,trigger);
  trigger.click();await settle();fail=true;$('#delete-target-confirm').click();await settle();
  assert.equal(requests.length,1);assert.ok($('.modal'));assert.equal($('#delete-target-confirm').disabled,false);assert.equal(refreshed,0);
  fail=false;$('#delete-target-confirm').click();await settle();assert.equal(requests.length,2);assert.deepEqual(requests[1],{path:'/api/backup/targets/only-this-target',method:'DELETE'});assert.equal($('.modal'),null);assert.equal(refreshed,1);assert.equal(document.activeElement,trigger);
});

test('pending target deletion cannot dismiss or later replace a newer dialog',async()=>{
  ui.renderMarkup(app,'<button id="pending-delete-target" data-target-delete="pending-target">删除</button>');
  let finish,refreshed=0,requests=0;
  const request=()=>{requests++;return new Promise(resolve=>{finish=resolve})};
  const bind=new Function('$','$$','state','openModal','closeModal','request','toast','renderBackup','bindSiteBackup',`${owner('dialogWriteTask')}\n${owner('bindBackup')}\nreturn bindBackup;`)($,$$,state,controls.openModal,controls.closeModal,request,()=>{},()=>{refreshed++},()=>{});
  bind({});$('#pending-delete-target').click();await settle();
  const confirm=$('#delete-target-confirm');confirm.click();confirm.click();
  assert.equal(requests,1);assert.equal(confirm.disabled,true);
  $('.modal-actions [data-close]').click();controls.closeModal();
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();
  assert.equal($('#delete-target-confirm'),confirm,'pending deletion retains its confirmation surface');
  assert.equal($('#modal-root').dataset.persistent,'1');
  controls.closeModal(true);
  controls.openModal('<div class="modal-head"><h2>重新认证</h2></div><form id="new-reauth-form"><input name="password"></form>','',true);await settle();
  finish({});await settle();
  assert.ok($('#new-reauth-form'),'late completion cannot close a replacement dialog');
  assert.equal($('#modal-root').dataset.persistent,'1');assert.equal(refreshed,0);
  controls.closeModal(true);await settle();
});

test.after(()=>{ui.dismissDialog($('#modal-root'));ui.disposeUi(app);ui.disposeUi(notifications);dom.window.close()});
