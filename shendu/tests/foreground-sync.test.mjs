import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function owner(name) {
  const match = new RegExp('^(?:async )?function ' + name + '\\(', 'm').exec(source);
  assert.ok(match, name);
  return source.slice(match.index).split(/\n(?:async )?function /, 1)[0];
}
const record = version => ({id:'daily', user_id:'owner', type:'daily', status:'draft', period:'2026-12-15', version, updated_at:String(version)});
const json = value => new Response(JSON.stringify(value), {headers:{'Content-Type':'application/json'}});

function fixture(t) {
  const {window} = new JSDOM('<div id="app"><main id="main-content"></main></div><div id="modal-root"></div>', {pretendToBeVisual:true});
  t.after(() => window.close());
  const {document, Event} = window, $ = selector => document.querySelector(selector);
  const state = {user:{id:'owner'}, bootOwner:{}, route:'overview', stage:{}, theme:{}, records:[record(1)], stats:{total:1}};
  const server = {user:{id:'owner'}, records:[record(1)], stats:{total:1}, stage:{}, theme:{}};
  const calls = [], draws = [], notices = [], timers = new Set();
  server.day='2026-12-15';
  window.setTimeout=fn=>{server.midnight=fn;return 1};
  const fetch = async (path, options) => {
    calls.push({path,...options});
    if(server.reply) return server.reply(path, options);
    if(path.startsWith('/api/me')) {
      const {user,stage,theme} = server;
      return json({user,stage,theme,cacheEpoch:server.cacheEpoch,reviewIndex:server.legacy ? undefined : server.records.map(({id,version,updated_at}) => ({id,version,updated_at}))});
    }
    if(path==='/api/records') {
      if(server.offline)throw new Error('connection lost');
      return json({records:server.records});
    }
    if(path==='/api/stats') return json(server.stats);
    throw new Error('Unexpected request ' + path);
  };
  window.scrollTo = ({top}) => assert.equal(top, 280);
  window.scrollY = 280;
  const context = {
    state, window, document, $, fetch, today:()=>server.day,
    renderMarkup:(node,html)=>{node.innerHTML=html;}, topbar:()=>'', bindCommon:()=>{},
    cancelDailyTypewriter:()=>{}, setDailyImmersive:()=>{}, overviewReelObserver:null,
    sessionExpired:() => {state.reauthOpen=true;},
    applyTheme:() => {}, toast:message => notices.push(message),
    renderOverview:() => draws.push('overview'), renderHistory:() => draws.push('history'), renderActions:() => draws.push('actions'),
    setTimeout:fn => {timers.add(fn);return fn;}, clearTimeout:fn => timers.delete(fn)
  };
  const functions = new Function(...Object.keys(context), [
    ...['request','refreshData','bindForegroundSync','shell'].map(owner),
    'bindForegroundSync();return {refreshData,request,shell};'
  ].join('\n'))(...Object.values(context));
  const flush = async () => {
    const queue = [...timers];timers.clear();
    await Promise.all(queue.map(fn => fn()));
  };
  const returnToPage = () => {
    window.dispatchEvent(new Event('blur'));
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    return flush();
  };
  return {...functions,state,server,calls,draws,notices,window,$,flush,returnToPage};
}

test('foreground read coalesces lifecycle events and fetches full records only on an index change', async t => {
  const f=fixture(t), saved=f.state.records;
  await f.returnToPage();
  assert.deepEqual(f.calls.map(c=>c.path),['/api/me?sync=1','/api/stats']);
  assert.equal(f.state.records,saved);
  assert.deepEqual(f.draws,[]);
  f.server.records=[record(2)];
  await f.returnToPage();
  assert.equal(f.calls.filter(c=>c.path==='/api/records').length,1);
  assert.equal(f.state.records[0].version,2);
  assert.deepEqual(f.draws,['overview']);
  assert.ok(f.calls.every(c=>c.headers['X-Shendu-Account-Id']==='owner'));
  f.state.route='history';f.server.records=[];f.server.stats={total:0};
  f.window.dispatchEvent(new f.window.PageTransitionEvent('pageshow',{persisted:true}));
  await f.flush();
  assert.deepEqual(f.state.records,[]);
  assert.deepEqual(f.draws,['overview','history']);
});

test('same-index restore updates live content without device storage and retries after native invalidation',async t=>{
  for(const native of [false,true]){
    const f=fixture(t);
    f.server.cacheEpoch='initial';
    f.server.records[0].data={journal:'恢复前'};
    await f.refreshData();
    if(native){
      let invalidated=false;
      f.state.view={cache:{generation:1},savedData:{
        sync:()=>{if(invalidated)return false;invalidated=true;return true},
        reconcile:()=>{throw new Error('must not reuse same-index rows after a restore')},save:()=>{}
      }};
    }
    f.calls.length=0;
    f.server.cacheEpoch='new';
    f.server.records[0].data={journal:'恢复后'};
    f.server.offline=true;
    await f.returnToPage();
    assert.equal(f.state.records[0].data.journal,'恢复前');
    assert.equal(f.notices.length,1);
    f.server.offline=false;
    await f.returnToPage();
    assert.equal(f.state.records[0].data.journal,'恢复后');
    assert.equal(f.state.cacheEpoch,'new');
    await f.returnToPage();
    assert.equal(f.calls.filter(c=>c.path==='/api/records').length,2);
    assert.deepEqual(f.draws,['overview']);
  }
});

test('a Beijing date change redraws time-sensitive pages even if the account and records are unchanged',async t=>{
  for(const route of ['actions','overview','history']){
    const f=fixture(t);f.state.route=route;f.server.day='2026-12-16';
    await f.returnToPage();await f.returnToPage();
    assert.deepEqual(f.draws,[route]);
    assert.ok(f.calls.every(call=>call.path!=='/api/records'));
  }
});

test('midnight refreshes an open action list without replacing an editor or posting data',async t=>{
  const f=fixture(t);f.state.route='actions';
  f.server.day='2026-12-16';f.server.midnight();await f.flush();
  assert.deepEqual(f.draws,['actions']);
  f.state.route='daily';f.state.dirty=true;f.server.day='2026-12-17';
  f.server.midnight();await f.flush();
  assert.deepEqual(f.draws,['actions']);
  assert.ok(f.calls.every(call=>(call.method||'GET')==='GET'));
});

test('deferred sync resumes when a history filter or ledger search loses focus',async t=>{
  for(const [route,control] of [['history','<select id="history-month"></select>'],['finance','<input type="search">']]){
    const f=fixture(t);f.state.route=route;f.server.records=[record(6)];
    f.shell('<section id="filters">'+control+'</section>');
    if(route==='finance'){
      f.$('section').id='finance-workspace';
      f.$('section').financeController={refresh:()=>f.draws.push('finance')};
    }
    const input=f.$('main').querySelector('input,select');
    input.focus();await f.returnToPage();assert.equal(f.calls.length,0);
    input.blur();await f.flush();
    assert.deepEqual(f.draws,[route]);assert.equal(f.state.records[0].version,6);
  }
});

test('reconnection retries interrupted reads, coalesces events and never posts a draft',async t=>{
  const f=fixture(t);
  f.server.reply=()=>{throw new TypeError('offline')};
  await f.returnToPage();
  assert.equal(f.state.records[0].version,1);
  assert.equal(f.notices.length,1);
  f.server.reply=null;f.server.records=[record(2)];
  const reconnect=()=>f.window.dispatchEvent(new f.window.Event('online'));
  reconnect();reconnect();await f.flush();
  assert.equal(f.state.records[0].version,2);
  assert.equal(f.calls.filter(c=>c.path==='/api/records').length,1);
  f.state.dirty=true;f.server.records=[record(3)];
  reconnect();await f.flush();
  assert.equal(f.state.records[0].version,2);
  assert.ok(f.calls.every(call=>(call.method||'GET')==='GET'));
});

test('legacy servers without an index and profile-only updates both synchronize',async t=>{
  const f=fixture(t);f.state.route='actions';f.server.legacy=true;
  await f.returnToPage();
  assert.equal(f.calls.at(-1).path,'/api/records');
  assert.deepEqual(f.draws,[]);
  f.server.stage={name:'another device'};f.server.theme={glassOpacity:45};
  await f.returnToPage();
  assert.deepEqual(f.state.stage,f.server.stage);
  assert.deepEqual(f.state.theme,f.server.theme);
  assert.deepEqual(f.draws,['actions']);
});

test('returning to a ledger refreshes the shared review cache without remounting the ledger',async t=>{
  for(const route of ['finance','finance-annual']){
    const f=fixture(t);f.state.route=route;
    f.shell('<div id="finance-workspace"></div>');
    const mounted=f.$('#finance-workspace');
    let reads=0;
    mounted.financeController={refresh:visible=>{assert.ok(visible());reads++;},dispose(){}};
    f.server.records.push({...record(1),id:'record-from-phone'});
    await f.returnToPage();
    assert.equal(reads,1);
    assert.equal(f.$('#finance-workspace'),mounted);
    assert.deepEqual(f.draws,[]);
    f.state.route='history';f.shell('');await f.flush();
    assert.equal(f.state.records[1].id,'record-from-phone');
    assert.equal(f.calls.filter(call=>call.path==='/api/records').length,1);
  }
});

test('skipped foreground checks resume on the next mounted archive',async t=>{
  for(const route of ['daily','weekly','stage-settings','settings','activity','guide','users','backup','finance']){
    const f=fixture(t);f.state.route=route;f.server.records=[record(5)];
    f.state.dirty=route==='finance';
    await f.returnToPage();
    assert.equal(f.calls.length,0,route);
    f.state.route='history';f.state.dirty=false;f.shell('');await f.flush();
    assert.equal(f.state.records[0].version,5,route);
    assert.deepEqual(f.draws,['history'],route);
  }
});

test('navigation during a delayed foreground check hands the read to the next screen',async t=>{
  const f=fixture(t);
  let release;
  f.server.reply=path=>path.startsWith('/api/me')?new Promise(resolve=>{release=resolve}):json({total:1});
  const previous=f.returnToPage();
  f.state.route='history';f.shell('');
  f.server.reply=null;f.server.records=[record(3)];
  await f.flush();
  release(json({user:{id:'owner'},reviewIndex:[record(1)]}));await previous;
  assert.deepEqual(f.draws,['history']);
  assert.equal(f.state.records[0].version,3);
});

test('foreground checks defer while editing, saving or authenticating and resume on a read screen',async t=>{
  const f=fixture(t);f.server.records=[record(2)];
  for(const flag of ['dirty','saving','reauthOpen']){
    f.state[flag]=true;await f.returnToPage();f.state[flag]=false;
  }
  f.state.route='daily';await f.returnToPage();
  f.state.route='history';f.$('#modal-root').innerHTML='<form class="modal"></form>';
  await f.returnToPage();
  f.$('#modal-root').replaceChildren();f.$('main').innerHTML='<input id="history-search" value="未提交">';
  f.$('input').focus();await f.returnToPage();
  assert.equal(f.calls.length,0);
  f.$('input').blur();await f.flush();
  assert.equal(f.state.records[0].version,2);
  assert.deepEqual(f.draws,['history']);
});

test('late profile and record responses never commit after a route, account or draft change',async t=>{
  for(const changed of ['route','page','account','dirty','saving','modal']){
    const f=fixture(t), original=f.state.records;
    let finish;
    f.server.reply=path=>path==='/api/records'?new Promise(resolve=>{finish=resolve}):
      json(path==='/api/stats'?{total:3}:{user:{id:'owner'},theme:{},stage:{},reviewIndex:[record(5)]});
    const reading=f.returnToPage();await new Promise(resolve=>setImmediate(resolve));
    if(changed==='route')f.state.route='daily';
    if(changed==='page')f.$('main').replaceWith(f.$('main').cloneNode());
    if(changed==='account')f.state.user={id:'replacement'};
    if(changed==='dirty'||changed==='saving')f.state[changed]=true;
    if(changed==='modal')f.$('#modal-root').innerHTML='<form class="modal"></form>';
    finish(json({records:[record(5)]}));await reading;
    assert.equal(f.state.records,original,changed);
    assert.deepEqual(f.draws,[],changed);
    assert.deepEqual(f.notices,[],changed);
  }
});

test('refresh refuses another account even when the page owner did not change',async t=>{
  for(const field of ['user','records']){
    const f=fixture(t), original=f.state.records;
    if(field==='user')f.server.user={id:'other'};
    else f.server.records=[{...record(3),user_id:'other'}];
    await assert.rejects(f.refreshData(),{status:401});
    assert.equal(f.state.reauthOpen,true);
    assert.equal(f.state.records,original);
    assert.equal(f.state.user.id,'owner');
  }
});

test('latest refresh owns the commit and stale successful writes cannot cross an account boundary',async t=>{
  const f=fixture(t);
  const delayed=[];
  f.server.reply=()=>new Promise(resolve=>delayed.push(resolve));
  const stale=f.refreshData();
  f.server.reply=null;f.server.records=[record(8)];
  assert.equal(await f.refreshData(),true);
  delayed[0](json({user:{id:'owner'},theme:{},stage:{}}));delayed[1](json({records:[record(2)]}));delayed[2](json({total:1}));
  assert.equal(await stale,false);
  assert.equal(f.state.records[0].version,8);
  const saving=f.request('/api/records',{method:'PUT',body:record(9)});
  f.state.user={id:'other'};
  await assert.rejects(saving,/账户已切换/);
  assert.equal(f.calls.at(-1).headers['X-Shendu-Account-Id'],'owner');
});

test('logout is bound to the active account but authentication discovery and login are not',async t=>{
  const f=fixture(t);
  f.server.reply=()=>json({});
  await f.request('/api/auth/state');
  await f.request('/api/auth/login',{method:'POST'});
  await f.request('/api/auth/logout',{method:'POST'});
  f.state.user={id:'next'};
  await f.request('/api/auth/logout',{method:'POST'});
  assert.deepEqual(f.calls.map(call=>call.headers['X-Shendu-Account-Id']),[undefined,undefined,'owner','next']);
});

test('unexpected successful HTML or malformed JSON never confirms an API write',async t=>{
  const f=fixture(t);
  for(const path of ['/api/backup/password','/api/records']){
    for(const [body,type] of [['<html>Gateway</html>','text/html'],['{"broken"','application/json']]){
      f.server.reply=()=>new Response(body,{headers:{'Content-Type':type}});
      await assert.rejects(f.request(path,{method:'POST',body:{}}),{code:'response_invalid'});
    }
  }
});
