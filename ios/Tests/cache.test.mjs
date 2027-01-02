import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {createCache,MiB} from '../../shendu/iphone/web/cache.js';
import {installReceiptCache,loadReceiptUrls} from '../../shendu/public/receipt-client.js';

const id=randomUUID(),account=randomUUID();
const bytes=Buffer.from([255,216,255,192,0,17,8,6,64,3,32,0,0,0,0,0,0,0,0,0,0]);
const sha256=createHash('sha256').update(bytes).digest('hex');
const src='data:image/jpeg;base64,'+bytes.toString('base64');
const config={endpoint:'https://bucket.test',bucket:'b',pathStyle:true};
const url=config.endpoint+'/b/receipts/'+id+'/image.jpg?X-Amz-Signature=temporary';
const image=()=>new Response(bytes,{headers:{'Content-Type':'image/jpeg'}});

async function fixture({wifi=true,limit=500*MiB,fetchImage=image,checksum=sha256,writable=true}={}) {
  const disk=new Map(),requests=[],transfers=[];
  const bridge={postMessage({op,key,value,account:owner}){
    if (op==='open') return owner===account;
    if (owner!==account) return false;
    if (op==='stats') return {wifi,bytes:0,limit,images:disk.size};
    if (op==='get') return disk.get(key);
    if (op==='has') return disk.has(key);
    if (op==='put'&&!writable) return false;
    if (op==='put') disk.set(key,value);
    if (op==='remove') disk.delete(key);
    if (op==='clear'||op==='logout') disk.clear();
    return true;
  }};
  const cache=createCache({bridge,fetchImage:(target,opts)=>{
    transfers.push({target,opts});
    return fetchImage(target,opts);
  }});
  const request=async(path,{body})=>{
    requests.push(path);
    if (path.startsWith('/api/finance/receipts/index?')) return {receipts:[{id,sha256,bytes:bytes.length}]};
    if (path.startsWith('/api/finance?')) return {entries:[{date:'2099-01-01',receiptIds:[id]}]};
    if (path==='/api/finance/storage') return {configured:true,config};
    assert.equal(path,'/api/finance/receipts/read');
    assert.deepEqual(body.ids,[id]);
    return {urls:{[id]:url},checksums:{[id]:checksum}};
  };
  cache.setRequest(request);
  installReceiptCache(cache.receipts);
  assert.ok(await cache.open(account));
  const read=()=>loadReceiptUrls([id],'image',{request});
  return {cache,disk,requests,transfers,read};
}

test('a verified upload is available immediately with no storage config, signing or download',async()=>{
  const {cache,requests,disk,read}=await fixture();
  cache.receipts.remember(id,{type:'image/jpeg',sha256,blob:new Blob([bytes])});
  assert.equal((await read())[id],src);
  assert.equal((await read())[id],src);
  assert.deepEqual(requests,[]);
  assert.deepEqual([...disk.values()],[src]);
});

test('concurrent opens share one read and retain only image bytes under the receipt ID',async()=>{
  const {requests,transfers,disk,read}=await fixture();
  const results=await Promise.all([read(),read(),read()]);
  assert.ok(results.every(row=>row[id]===src));
  assert.equal((await read())[id],src);
  assert.equal(requests.length,2);
  assert.equal(transfers.length,1);
  assert.equal(transfers[0].opts.credentials,'omit');
  assert.equal(transfers[0].opts.redirect,'error');
  assert.deepEqual([...disk],[['image:'+id,src]]);
});

test('clear and logout during a download cannot repopulate the cache or return stale pixels',async()=>{
  for (const op of ['clear','logout']) {
    let entered,finish;
    const started=new Promise(resolve=>{entered=resolve});
    const {cache,disk,read}=await fixture({fetchImage:()=>new Promise(resolve=>{finish=resolve;entered()})});
    const loading=read();
    await started;
    await cache[op]();
    finish(image());
    await assert.rejects(loading,{name:'AbortError'});
    assert.equal(disk.size,0);
    if (op==='logout') assert.equal(await cache.put('stale','secret'),null);
  }
});

test('manual cleanup preserves only the restore marker, a restore or sign-out never does',async()=>{
  const {cache,disk,read}=await fixture();
  await cache.put('restore-v1','latest');
  await read();
  assert.equal(disk.size,2);
  assert.equal(await cache.clear({manual:true}),true);
  assert.deepEqual([...disk],[['restore-v1','latest']]);
  await cache.clear();
  assert.equal(disk.size,0);
});

test('bad checksums never render and CORS failures preserve the ordinary, unpersisted image link',async()=>{
  const broken=await fixture({checksum:'0'.repeat(64)});
  await assert.rejects(broken.read(),/完整性/);
  assert.equal(broken.disk.size,0);
  const blocked=await fixture({fetchImage:()=>{throw new TypeError('CORS')}});
  assert.equal((await blocked.read())[id],url);
  assert.equal(blocked.disk.size,0);
});

test('opening a receipt during preload shares the fallback or verified image even when it cannot be cached',async()=>{
  for(const scenario of ['cors','full','corrupt']){
    const started=Promise.withResolvers(),response=Promise.withResolvers();
    const {cache,disk,read,transfers}=await fixture({
      writable:scenario!=='full',checksum:scenario==='corrupt'?'0'.repeat(64):sha256,
      fetchImage:()=>{started.resolve();return response.promise}
    });
    const warm=cache.warm({receiptIndex:true});
    await started.promise;
    const loading=read();
    if(scenario==='cors')response.reject(new TypeError('CORS'));
    else response.resolve(image());
    if(scenario==='corrupt')await assert.rejects(loading,/完整性/);
    else assert.equal((await loading)[id],scenario==='cors'?url:src);
    assert.equal((await warm).failed,1);
    assert.equal(transfers.length,1);
    assert.equal(disk.size,0);
  }
});

test('preload defaults to Wi-Fi and 30 days, deduplicates, and supports manual all-history',async()=>{
  const cellular=await fixture({wifi:false});
  await cellular.cache.warm({receiptIndex:true});
  assert.equal(cellular.requests.length,0);
  const {cache,requests,transfers,read}=await fixture();
  await cache.warm({receiptIndex:true});
  await cache.warm();
  assert.equal(requests[0],'/api/finance/receipts/index?days=30');
  assert.equal(transfers.length,1);
  assert.equal((await read())[id],src);
  assert.equal(requests.length,3);
  const report=await cache.download(()=>{});
  assert.equal(requests.at(-1),'/api/finance/receipts/index?days=0');
  assert.equal(report.existing,1);
  assert.equal(transfers.length,1);
});

test('legacy ledger, disabled preload, low space and offline bridge fail independently',async()=>{
  const old=await fixture();
  await old.cache.warm({receiptIndex:false});
  assert.match(old.requests[0],/^\/api\/finance\?month=/);
  assert.equal(old.transfers.length,1);
  const limited=await fixture({limit:100});
  await limited.cache.warm({receiptIndex:true});
  assert.equal(limited.transfers.length,0);
  const disabled=await fixture();
  disabled.cache.configure({enabled:false});
  await disabled.cache.warm();
  assert.deepEqual(disabled.requests,[]);
  const unsupported=createCache({bridge:{postMessage(){throw new Error('unsupported')}}});
  assert.equal(await unsupported.open(account),false);
  assert.equal(await unsupported.get('key'),null);
});
