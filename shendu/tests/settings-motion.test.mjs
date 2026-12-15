import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
function owner(name,next){
  const start=source.indexOf(`function ${name}(`),end=source.indexOf(`\nfunction ${next}(`,start);
  assert.ok(start>=0&&end>start,`${name} owner exists`);return source.slice(start,end);
}
const legacyTheme=()=>({preset:'自定义',primary:'#FFFFFF',secondary:'#AABBCC',tertiary:'#778899',reduceMotion:false});
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('legacy custom colors retain the approved brand while reduced motion still applies',()=>{
  const dom=new JSDOM('<body></body>'),document=dom.window.document,theme=Object.freeze(legacyTheme()),state={theme};
  const defaults=source.match(/const DEFAULT_ACCENTS = [^\n]+/)[0];
  let canceled=0;
  const apply=new Function('document','state','cancelDailyTypewriter',`${defaults}\n${owner('contrastFor','applyTheme')}\n${owner('applyTheme','beijingDateParts')}\nreturn applyTheme;`)(document,state,()=>{canceled++});
  apply(theme);
  for(const [key,value] of Object.entries({primary:'#176B67',secondary:'#A86436',tertiary:'#536C9C'})){
    assert.equal(document.documentElement.style.getPropertyValue(`--${key}`),value);
    assert.equal(document.documentElement.style.getPropertyValue(`--${key}-contrast`),'#fff');
  }
  assert.equal(document.documentElement.style.getPropertyValue('--glass-bg'),'rgba(255,255,255,0.42)');
  assert.equal(document.body.classList.contains('reduce-motion'),false);
  apply({...theme,reduceMotion:true,glassOpacity:20});
  assert.equal(document.documentElement.style.getPropertyValue('--glass-bg'),'rgba(255,255,255,0.2)');
  assert.equal(document.body.classList.contains('reduce-motion'),true);
  assert.equal(canceled,1);
  apply({...theme,glassOpacity:5});
  assert.equal(document.documentElement.style.getPropertyValue('--glass-bg'),'rgba(255,255,255,0.1)');
  apply({...theme,glassOpacity:120});
  assert.equal(document.documentElement.style.getPropertyValue('--glass-bg'),'rgba(255,255,255,0.9)');
  apply();
  assert.equal(document.documentElement.style.getPropertyValue('--glass-bg'),'rgba(255,255,255,0.42)');
  assert.equal(document.body.classList.contains('reduce-motion'),false);
  assert.equal(theme.primary,'#FFFFFF');
  dom.window.close();
});

function settingsFixture(requestImpl,theme=legacyTheme()){
  const dom=new JSDOM('<main id="settings-page"></main><div id="modal-root" data-persistent="0"></div>'),document=dom.window.document;
  const state={user:{displayName:'测试',username:'tester'},theme,dirty:false,saving:false},calls=[],applied=[],notices=[];
  const $=(selector,root=document)=>root.querySelector(selector),$$=(selector,root=document)=>[...root.querySelectorAll(selector)];
  const shell=html=>{$('#settings-page').innerHTML=html};
  const request=async(path,options)=>{calls.push({path,...options});return requestImpl(options.body)};
  const open=new Function('document','state','$','$$','shell','spacePageHead','workspaceArt','openSettingsTarget','FormData','request','applyTheme','toast',`${owner('renderSettings','bindMotionPreferences')}\n${owner('bindMotionPreferences','openSettingsTarget')}\nreturn renderSettings;`)(
    document,state,$,$$,shell,()=>'<header><h1>设置</h1></header>',()=>'',()=>{},dom.window.FormData,request,theme=>applied.push(theme),(...args)=>notices.push(args)
  );
  open();
  const form=$('#motion-form'),checkbox=form.elements.reduceMotion;
  const submit=()=>form.dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
  return {dom,document,state,calls,applied,notices,$,$$,form,checkbox,submit};
}

test('settings saves both interaction preferences through the existing API and preserves legacy theme fields',async()=>{
  let finish;
  const fixture=settingsFixture(()=>new Promise(resolve=>{finish=resolve})),{dom,state,calls,applied,notices,$,$$,form,checkbox,submit}=fixture;
  const original=state.theme;Object.freeze(original);
  assert.deepEqual($$('[data-settings-target]').map(node=>node.dataset.settingsTarget),['stage','activity','guide']);
  assert.equal($('input[type="color"],#theme-form,[data-palette]'),null);
  checkbox.checked=true;submit();submit();
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,'/api/settings');assert.equal(calls[0].method,'PUT');
  assert.deepEqual(calls[0].body,{theme:{...original,reduceMotion:true,reviewWheelNavigation:true,glassOpacity:42},expectedTheme:original});
  assert.equal(original.reduceMotion,false);
  assert.equal(form.getAttribute('aria-busy'),'true');
  assert.equal($('fieldset',form).disabled,true);
  assert.equal(state.saving,true);
  assert.equal($('#modal-root').childElementCount,0,'settings is a page, not a dialog');
  finish({theme:calls[0].body.theme});await flush();
  assert.deepEqual(state.theme,{...original,reduceMotion:true,reviewWheelNavigation:true,glassOpacity:42});
  assert.equal(applied[0],state.theme);assert.deepEqual(notices,[['偏好已保存']]);
  assert.equal(form.isConnected,true);assert.equal(form.hasAttribute('aria-busy'),false);
  assert.equal($('fieldset',form).disabled,false);assert.equal($('#modal-root').dataset.persistent,'0');
  assert.equal(state.saving,false);assert.equal(state.dirty,false);
  dom.window.close();
});

test('failed motion save keeps the chosen preference available for retry without changing saved settings',async()=>{
  let attempt=0;
  const {dom,state,calls,notices,form,checkbox,submit,$}=settingsFixture(async body=>{
    if(++attempt===1)throw new Error('连接失败');return {theme:body.theme};
  });
  const original=state.theme;
  checkbox.checked=true;checkbox.dispatchEvent(new dom.window.Event('change',{bubbles:true}));submit();await flush();
  assert.equal(state.theme,original);assert.equal(checkbox.checked,true);
  assert.equal(state.dirty,true);
  assert.deepEqual(notices,[['连接失败','error']]);
  assert.equal($('fieldset',form).disabled,false);assert.equal($('#modal-root').dataset.persistent,'0');
  submit();await flush();
  assert.equal(calls.length,2);assert.equal(state.theme.reduceMotion,true);
  assert.equal(state.theme.primary,original.primary);
  dom.window.close();
});

test('obsolete motion completion cannot replace another account preference or release its newer write',async()=>{
  let finish;
  const {dom,state,calls,applied,notices,checkbox,submit}=settingsFixture(()=>new Promise(resolve=>{finish=resolve}));
  checkbox.checked=true;submit();
  const otherTheme={...legacyTheme(),reduceMotion:false,owner:'other'},newOwner={};
  state.user={username:'other'};state.theme=otherTheme;state.settingsWriteOwner=newOwner;state.saving=true;
  finish({theme:calls[0].body.theme});await flush();
  assert.equal(state.theme,otherTheme);assert.equal(applied.length,0);assert.equal(notices.length,0);
  assert.equal(state.saving,true);assert.equal(state.settingsWriteOwner,newOwner);
  dom.window.close();
});

test('unchecking motion persists false while reauthentication remains a separate guarded dialog',async()=>{
  let finish;
  const {dom,state,calls,applied,$,checkbox,submit}=settingsFixture(()=>new Promise(resolve=>{finish=resolve}),{...legacyTheme(),reduceMotion:true});
  checkbox.checked=false;submit();
  assert.equal(calls[0].body.theme.reduceMotion,false);
  // A session-expiry dialog overlays the retained settings page.
  $('#modal-root').innerHTML='<form id="reauth-form"></form>';
  $('#modal-root').dataset.persistent='1';
  finish({theme:calls[0].body.theme});await flush();
  assert.equal(state.theme.reduceMotion,false);assert.equal(applied.length,1);
  assert.equal($('#modal-root').dataset.persistent,'1');assert.ok($('#reauth-form'));
  dom.window.close();
});

test('wheel navigation defaults on for legacy preferences and both controls independently mark dirty',()=>{
  const f=settingsFixture(async body=>({theme:body.theme})),wheel=f.form.elements.reviewWheelNavigation;
  assert.equal(wheel.checked,true);assert.equal(f.checkbox.checked,false);
  wheel.checked=false;wheel.dispatchEvent(new f.dom.window.Event('change',{bubbles:true}));assert.equal(f.state.dirty,true);
  wheel.checked=true;wheel.dispatchEvent(new f.dom.window.Event('change',{bubbles:true}));assert.equal(f.state.dirty,false);
  f.checkbox.checked=true;f.checkbox.dispatchEvent(new f.dom.window.Event('change',{bubbles:true}));assert.equal(f.state.dirty,true);
  f.dom.window.close();
});

test('wheel off persists alongside independent reduced motion, survives failure and retries without duplicate writes',async()=>{
  let reject,finish;const pending=[],f=settingsFixture(()=>new Promise((resolve,no)=>{finish=resolve;reject=no;pending.push(resolve)}));
  const wheel=f.form.elements.reviewWheelNavigation;wheel.checked=false;f.checkbox.checked=true;
  wheel.dispatchEvent(new f.dom.window.Event('change',{bubbles:true}));f.submit();f.submit();assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].body.theme.reviewWheelNavigation,false);assert.equal(f.calls[0].body.theme.reduceMotion,true);
  reject(new Error('保存失败'));await flush();assert.equal(wheel.checked,false);assert.equal(f.checkbox.checked,true);assert.equal(f.state.dirty,true);assert.equal(f.state.theme.reviewWheelNavigation,undefined);
  f.submit();finish({theme:f.calls[1].body.theme});await flush();assert.equal(f.state.theme.reviewWheelNavigation,false);assert.equal(f.state.theme.reduceMotion,true);assert.equal(f.state.dirty,false);
  const reopened=settingsFixture(async body=>({theme:body.theme}),f.state.theme);assert.equal(reopened.form.elements.reviewWheelNavigation.checked,false);assert.equal(reopened.checkbox.checked,true);
  f.dom.window.close();reopened.dom.window.close();
});

test('glassOpacity slider previews live, marks dirty only when changed, resets to 42, and persists',async()=>{
  let finish;
  const f=settingsFixture(()=>new Promise(resolve=>{finish=resolve})),slider=f.form.elements.glassOpacity,reset=f.$('[data-glass-opacity-reset]',f.form),out=f.$('[data-glass-opacity-value]',f.form);
  assert.equal(slider.value,'42');assert.equal(out.textContent,'42%');
  slider.value='24';slider.dispatchEvent(new f.dom.window.Event('input',{bubbles:true}));
  assert.equal(out.textContent,'24%');assert.equal(f.state.dirty,true);
  assert.equal(f.applied.at(-1).glassOpacity,24);
  reset.click();
  assert.equal(slider.value,'42');assert.equal(out.textContent,'42%');assert.equal(f.state.dirty,false);
  assert.equal(f.applied.at(-1).glassOpacity,42);
  slider.value='68';slider.dispatchEvent(new f.dom.window.Event('input',{bubbles:true}));
  f.submit();
  assert.equal(f.calls[0].body.theme.glassOpacity,68);
  finish({theme:f.calls[0].body.theme});await flush();
  assert.equal(f.state.theme.glassOpacity,68);assert.equal(f.state.dirty,false);
  f.dom.window.close();
});
