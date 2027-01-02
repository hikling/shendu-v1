import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from './dom.mjs';
import {createSavedData} from '../../shendu/iphone/web/saved-data.js';
import {mountFinancePage} from '../../shendu/public/finance-ui.js';

const app = readFileSync(new URL('../../shendu/public/app.js',import.meta.url),'utf8');
function shared(context, ...names) {
  const source = names.map(name=>{
    const match = new RegExp('^(?:async )?function ' + name + '\\(', 'm').exec(app);
    return app.slice(match.index).split(/\n(?:async )?function /,1)[0];
  });
  return new Function(...Object.keys(context), source.join('\n') + '\nreturn {' + names + '}')(...Object.values(context));
}
const current = () => true;
const flush = () => new Promise(resolve=>setImmediate(resolve));
const user = {id:'owner',username:'never-store-user'};
const profile = {user,cacheEpoch:'first',receiptIndex:true};
const row = (id='one',version=1) => ({id,user_id:user.id,version,type:'daily',updated_at:String(version),
  status:'draft',period:'2026-12-16',data:{journal:'确认保存的正文'}});
const index = records => records.map(({id,version,updated_at})=>({id,version,updated_at}));
const period = 'month=2026-12';
const ledger = (amount=1234) => ({
  entries:[{id:'entry',date:'2026-12-16',kind:'expense',purpose:'午餐',amountCents:amount,version:1,receiptIds:['receipt']}],
  categories:[],summary:{count:1,expenseCents:amount,netExpenseCents:amount},expenseCategoryTotals:[],trend:[]
});

async function fixture(auth=profile) {
  const files=new Map(), events=[];
  const cache={
    account:'', generation:0,
    async open(id){this.account=id;events.push('open');return true},
    async get(key){return files.get(key)??null},
    async put(key,value){files.set(key,value);return true},
    async remove(key){files.delete(key)},
    async stats(){return {bytes:files.size}},
    async logout(){this.account='';this.generation++;files.clear();events.push('logout')},
    async clear(){this.generation++;files.clear();events.push('clear');return true},
    warm(options){events.push(options)}
  };
  const savedData=createSavedData(cache);
  const state={user,cacheEpoch:auth.cacheEpoch||'legacy',view:{cache,savedData},records:[row()],stage:{name:'阶段'},theme:{glassOpacity:42},
    stats:{total:0,week:0,pending:0},current:{data:{journal:'没保存的输入'}},password:'never-store-password'};
  assert.equal(await savedData.open(auth,current),null);
  await savedData.save(state);
  return {cache,savedData,state,files,events};
}

test('authenticated repeat boot restores a saved snapshot without the editor or credentials, then queues a guarded refresh',async()=>{
  for(const auth of [profile,{user}]){
    const {files,state}=await fixture(auth);
    assert.doesNotMatch([...files.values()].join(''),/没保存的输入|never-store/);
    const calls=[];
    state.records=[];state.current=null;state.queueSavedSync=()=>calls.push('revalidate');
    const {boot}=shared({
      state,location:{pathname:'/'},browserNavigation:{suspend(){},start(){calls.push('start')}},
      renderMarkup(){},cancelDailyTypewriter(){},setDailyImmersive(){},$(){},applyTheme(){},
      refreshData(){throw Error('blocking refresh')}
    },'boot');
    await boot(user,auth);
    assert.deepEqual(calls,['start','revalidate']);
    assert.deepEqual(state.records,[row()]);
    assert.equal(state.current,null);
  }
});

function oldJournal({state,files},records,parts=0) {
  const {stage,theme,stats}=state;
  const text=JSON.stringify({account:user.id,stage,theme,stats,records});
  if(!parts)return files.set('journal-v1',text);
  const revision='old',size=Math.ceil(text.length/parts);
  for(let i=0;i<parts;i++)files.set('journal-v1:'+i,revision+':'+text.slice(i*size,(i+1)*size));
  files.set('journal-v1',JSON.stringify({revision,parts}));
}

test('old journals lacking a usable legacy route reload once without evicting ledgers or receipts',async()=>{
  const normal=row('fa0800e1-0a28-4031-9c04-bcc8c01a12fd');
  const legacy=row('旧编号?#行动');
  for(const [record,parts] of [
    [legacy,0],[row(normal.id.toUpperCase()),3],
    [{...legacy,routeId:'bad route'},2],[{...legacy,routeId:[normal.id]},0]
  ]){
    const f=await fixture();
    const {cache,files,savedData,state}=f;
    const page=savedData.ledger(period);
    await page.put(ledger());
    files.set('image:one','photo');
    const before=cache.generation;
    oldJournal(f,[normal,record],parts);
    assert.equal(await savedData.open(profile,current),null);
    assert.equal([...files.keys()].some(key=>key.startsWith('journal-v1')),false);
    assert.equal(cache.generation,before);
    assert.equal(files.get('restore-v1'),profile.cacheEpoch);
    assert.equal(files.get('image:one'),'photo');
    assert.deepEqual(await page.get(),ledger());
    // A server that still omits aliases must not force a blocking load on every launch.
    await savedData.save({...state,records:[legacy]});
    assert.deepEqual((await savedData.open(profile,current)).records,[legacy]);
  }
});

test('old UUID journals and server-issued aliases are immediately usable',async()=>{
  const f=await fixture();
  const uuid='fa0800e1-0a28-4031-9c04-bcc8c01a12fd';
  for(const record of [row(uuid),{...row('旧编号?#行动'),routeId:uuid}]){
    oldJournal(f,[record]);
    assert.deepEqual((await f.savedData.open(profile,current)).records,[record]);
  }
});

test('a cold upgrade fetches the missing alias once despite an unchanged record index',async()=>{
  const f=await fixture(), legacy=row('旧编号?#行动'), routeId='0525fc81-bb0b-8117-b16d-fecdc1cae1dd';
  oldJournal(f,[legacy]);
  const {state}=f, calls=[], opened=[], server=Promise.withResolvers();
  state.records=[];
  state.queueSavedSync=()=>calls.push('revalidate');
  const {boot}=shared({
    state,location:{pathname:'/history'},browserNavigation:{suspend(){},start(){opened.push(state.records[0].routeId)}},
    renderMarkup(){},cancelDailyTypewriter(){},setDailyImmersive(){},$(){},applyTheme(){},openAccountReminder(){},
    request:async path=>{
      calls.push(path);
      if(path==='/api/me?sync=1')return {...profile,stage:state.stage,theme:state.theme,reviewIndex:index([legacy])};
      if(path==='/api/stats')return state.stats;
      if(path==='/api/records')return server.promise;
      throw Error('unexpected request '+path);
    }
  },'boot','refreshData');
  const first=boot(user,profile);
  await flush();
  assert.deepEqual(opened,[]);
  server.resolve({records:[{...legacy,routeId}]});
  await first;
  state.records=[];
  await boot(user,profile);
  assert.deepEqual(opened,[routeId,routeId]);
  assert.deepEqual(calls,['/api/me?sync=1','/api/records','/api/stats','revalidate']);
});

test('a slow obsolete journal read cannot remove a newer confirmed snapshot',async()=>{
  const f=await fixture();
  oldJournal(f,[row('旧编号')]);
  const old=f.files.get('journal-v1'),pending=Promise.withResolvers(),get=f.cache.get;
  f.cache.get=key=>key==='journal-v1'?pending.promise:get(key);
  const read=f.savedData.open(profile,current);
  await flush();
  const records=[row('fa0800e1-0a28-4031-9c04-bcc8c01a12fd')];
  await f.savedData.save({...f.state,records});
  pending.resolve(old);
  assert.equal(await read,null);
  f.cache.get=get;
  assert.deepEqual((await f.savedData.open(profile,current)).records,records);
});

test('incremental refresh fetches only changed rows, removes deletions and falls back on older servers',async()=>{
  const {state,events,savedData}=await fixture();
  state.records=[row(),row('gone')];
  const requests=[];
  let records=[row(),row('new',2)],legacy=false;
  const request=async path=>{
    requests.push(path);
    if(path==='/api/me?sync=1')return {...profile,stage:state.stage,theme:state.theme,reviewIndex:legacy?undefined:index(records)};
    if(path==='/api/stats')return state.stats;
    if(path==='/api/records')return {records};
    if(path==='/api/records/new')return {record:records[1]};
    throw Error('unexpected request '+path);
  };
  const {refreshData}=shared({state,request,applyTheme(){}},'refreshData');
  assert.equal(await refreshData(current,true),true);
  assert.deepEqual(state.records,records);
  assert.deepEqual(requests,['/api/me?sync=1','/api/stats','/api/records/new']);
  assert.deepEqual(events.at(-1),{receiptIndex:true});
  assert.deepEqual((await savedData.open(profile,current)).records,records);
  requests.length=0;
  assert.equal(await refreshData(current,true),false);
  assert.deepEqual(requests,['/api/me?sync=1','/api/stats']);
  legacy=true;records=[];
  assert.equal(await refreshData(current,true),true);
  assert.equal(requests.at(-1),'/api/records');
  assert.deepEqual(state.records,[]);
});

test('restore, missing marker, logout and account switch invalidate receipts, stale snapshots and pending ledger writes',async()=>{
  for (const action of ['restore','marker','logout','switch']) {
    const {cache,files,savedData}=await fixture();
    files.set('image:one','private pixels');
    const previous=savedData.ledger(period);
    if(action==='marker')files.delete('restore-v1');
    if(action==='logout')await cache.logout();
    const next=action==='switch'?{user:{id:'second'}}:action==='restore'?{...profile,cacheEpoch:'second'}:profile;
    assert.equal(await savedData.open(next,current),null);
    await previous.put(ledger());
    assert.equal(await previous.get(),null);
    assert.equal(files.has('image:one'),false);
    assert.equal(files.has('journal-v1'),false);
  }
});

test('a failed native purge cannot bless old journal or receipt files with a new restore marker',async()=>{
  for(const failure of ['rejected','unavailable','missing-stats']) {
    const {cache,savedData,files}=await fixture();
    files.set('image:one','old photo');
    if(failure==='missing-stats'){
      files.delete('restore-v1');
      cache.stats=async()=>null;
    }
    cache.clear=async()=>{
      cache.generation++;
      if(failure==='rejected')throw Error('unavailable');
      return false;
    };
    // Even a native logout that cannot remove the files must retire the live binding.
    cache.logout=async()=>{cache.account='';cache.generation++;return false};
    const next={...profile,cacheEpoch:'second'};
    assert.equal(await savedData.open(next,current),null);
    assert.notEqual(files.get('restore-v1'),'second');
    assert.equal(cache.account,'');
    assert.equal(await savedData.open(next,current),null);
  }
});

test('a failed replacement retires a stale journal, incomplete parts and obsolete ledger totals',async()=>{
  const {cache,savedData,files,state}=await fixture();
  const page=savedData.ledger(period);
  await page.put(ledger());
  const put=cache.put;
  cache.put=async()=>false;
  await page.put(ledger(5000));
  await savedData.save({...state,records:[]});
  assert.equal(await page.get(),null);
  assert.equal(await savedData.open(profile,current),null);
  cache.put=async(key,value)=>key==='journal-v1:1'?false:put(key,value);
  await savedData.save({...state,records:[{...row(),data:{journal:'x'.repeat(2200000)}}]});
  assert.deepEqual([...files.keys()],['restore-v1']);
});

test('only a fully refreshed journal can populate a newly restored cache',async()=>{
  const {savedData,state,files}=await fixture();
  const restored={...profile,cacheEpoch:'restored'};
  assert.equal(await savedData.sync(restored,current),true);
  // /api/records failed after /api/me. A later theme change still holds old rows.
  await savedData.save({...state,theme:{glassOpacity:45}});
  assert.equal(files.has('journal-v1'),false);
  assert.equal(await savedData.open(restored,current),null);
  await savedData.save({...state,cacheEpoch:'restored',records:[row('restored')]});
  assert.deepEqual((await savedData.open(restored,current)).records,[row('restored')]);
});

test('a queued save freezes confirmed state before another edit can change the same array',async()=>{
  const {savedData,state}=await fixture();
  state.records=[row('saved')];
  const queued=savedData.save(state);
  state.records[0].data.journal='未保存的后续编辑';
  state.records.push(row('new'));
  state.stats.total++;
  await queued;
  const snapshot=await savedData.open(profile,current);
  assert.deepEqual(snapshot.records,[row('saved')]);
  assert.equal(snapshot.stats.total,0);
});

test('a cancelled read or later cache clear cannot republish old records or cross account boundaries',async()=>{
  const {cache,files,savedData,state}=await fixture();
  const pending=Promise.withResolvers(), get=cache.get;
  cache.get=key=>key==='journal-v1'?pending.promise:get(key);
  const read=savedData.open(profile,current);
  await flush();
  const old=files.get('journal-v1');
  await cache.clear();
  pending.resolve(old);
  assert.equal(await read,null);
  await savedData.save({...state,records:[{...row(),user_id:'someone-else'}]});
  assert.equal(files.size,0);
  const write=savedData.save(state);
  await cache.logout();
  await write;
  assert.equal(files.size,0);
});

test('large journals preserve Unicode across encrypted parts and reject incomplete or malformed data', async()=>{
  const {savedData,state,files}=await fixture();
  state.records=Array.from({length:8},(_,i)=>({...row(String(i)),data:{journal:'山🌙'.repeat(100000)}}));
  await savedData.save(state);
  assert.deepEqual((await savedData.open(profile,current)).records,state.records);
  await savedData.save({...state,records:[row()]});
  assert.equal(files.has('journal-v1:0'),false);
  assert.equal(files.has('journal-v1:1'),false);
  await savedData.save(state);
  files.delete('journal-v1:1');
  assert.equal(await savedData.open(profile,current),null);
  files.set('journal-v1','invalid');
  assert.equal(await savedData.open(profile,current),null);
});

test('manual cleanup while a refresh is pending keeps the live response without refilling the cache',async()=>{
  const {state,cache,files}=await fixture();
  const remote=Promise.withResolvers();
  const request=async path=>path.startsWith('/api/me')?remote.promise:
    path==='/api/records'?{records:[row('new')]}:state.stats;
  const {refreshData}=shared({state,request,applyTheme(){}},'refreshData');
  const pending=refreshData();
  await cache.clear();
  remote.resolve({...profile,stage:state.stage,theme:state.theme});
  assert.equal(await pending,true);
  await flush();
  assert.equal(files.size,0);
  assert.deepEqual(state.records,[row('new')]);
});

test('ledger cache accepts only clean first pages and never stores private endpoint or credential fields',async()=>{
  const {savedData,files}=await fixture();
  for (const query of [period+'&q=private',period+'&cursor=two','storage','date=2026-12-16'])
    assert.equal(savedData.ledger(query),null);
  const page=savedData.ledger(period);
  await page.put({...ledger(),storage:{password:'never-store'},url:'https://example.test/private'});
  assert.deepEqual(await page.get(),ledger());
  assert.doesNotMatch([...files.values()].join(''),/never-store|example.test/);
  const signed=ledger();
  signed.entries[0].url='https://example.test/private?X-Amz-Signature=never-store';
  await page.put(signed);
  assert.equal(await page.get(),null);
});

test('cached ledger paints before the network without replacing a new quick-entry draft',async t=>{
  const {savedData}=await fixture();
  const {window}=new JSDOM('<section></section>'), container=window.document.querySelector('section');
  t.after(()=>window.close());
  const server=Promise.withResolvers();
  const saved=ledger();
  saved.categories=[{id:'lunch',name:'工作餐'}];
  saved.entries[0].categoryId='lunch';
  await savedData.ledger(period).put(saved);
  const controller=mountFinancePage(container,{
    savedData,today:()=> '2026-12-16',renderMarkup:(node,html)=>{node.innerHTML=html},
    request:async path=>path==='/api/finance?'+period?server.promise:{}
  });
  t.after(()=>controller.dispose());
  await flush();
  const status=container.querySelector('[data-finance-status]');
  assert.match(status.textContent,/本机账目/);
  assert.match(container.querySelector('[data-finance-entries]').textContent,/工作餐/);
  const draft=container.querySelector('textarea');
  draft.value='12 午饭';draft.dispatchEvent(new window.Event('input',{bubbles:true}));
  server.resolve(ledger(9876));
  await flush();
  assert.equal(container.querySelector('textarea'),draft);
  assert.equal(draft.value,'12 午饭');
  assert.doesNotMatch(status.textContent,/本机账目/);
  assert.deepEqual(await savedData.ledger(period).get(),ledger(9876));
});

test('a cached split day stays a subtotal and its chart recovers after a failed server read',async t=>{
  const {savedData}=await fixture();
  const {window}=new JSDOM('<section></section>'), container=window.document.querySelector('section');
  t.after(()=>window.close());
  const server=Promise.withResolvers(), dayCharts=[];
  const saved={...ledger(),nextCursor:'older',partialDate:'2026-12-16'};
  await savedData.ledger(period).put(saved);
  let online=false;
  const controller=mountFinancePage(container,{
    savedData,today:()=> '2026-12-16',renderMarkup:(node,html)=>{node.innerHTML=html},
    showFinancePie(node,initial){
      const setData=value=>{if(node.hasAttribute('data-finance-day-pie'))dayCharts.push(value)};
      setData(initial);
      return {setData,dispose(){}};
    },
    request:async path=>path==='/api/finance?'+period?(online?saved:server.promise):ledger()
  });
  t.after(()=>controller.dispose());
  await flush();
  assert.match(container.querySelector('[data-finance-status]').textContent,/本机账目/);
  server.reject(new Error('离线'));
  await flush();
  assert.equal(dayCharts.at(-1).loading,false);
  assert.ok(dayCharts.at(-1).error);
  assert.match(container.querySelector('[data-finance-day-card]').textContent,/已加载小计/);
  assert.match(container.querySelector('[data-finance-ledger-meta]').textContent,/已加载/);
  assert.equal(container.querySelector('[data-finance-more]').hidden,true);
  online=true;
  await controller.refresh(current);
  await flush();
  assert.equal(dayCharts.at(-1).loading,false);
  assert.equal(dayCharts.at(-1).error,'');
  assert.equal(container.querySelector('[data-finance-more]').hidden,false);
});

test('a protected 401 revokes cache access before reauthentication, and a confirmed import clears before refresh',async()=>{
  const {cache,state,events}=await fixture();
  const {request}=shared({state,fetch:async()=>new Response(null,{status:401}),openModal(){},
    $:()=>({addEventListener(){}}),esc:String},'request','sessionExpired');
  await assert.rejects(request('/api/stats'),{status:401});
  assert.equal(cache.account,'');
  assert.equal(events.at(-1),'logout');
  const {submitRestore}=shared({state,request:async()=>({ok:true})},'submitRestore');
  for(const path of ['/api/data/import','/api/admin/site-backup/restore']){
    await submitRestore(path,{},{},{current});
    assert.equal(events.pop(),'clear');
  }
});
