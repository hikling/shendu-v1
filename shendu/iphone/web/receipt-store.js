import {inspectReceiptImage, RECEIPT_LIMITS, resolveReceiptUrls} from '../../public/receipt-client.js';

const key=id=>'image:'+id;
const maxBytes=RECEIPT_LIMITS.imageBytes;
const abort=()=>new DOMException('已停止读取截图','AbortError');
const assertActive=active=>{if (!active()) throw abort()};
const invalid=()=>Object.assign(new Error('截图未通过完整性校验，请检查备份和存储桶。'),{invalidImage:true});
const validId=id=>/^[a-f0-9-]{36}$/i.test(id);

function blobToDataUrl(blob,type) {
  if (typeof FileReader === 'function') {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(invalid());
      reader.onerror = () => reject(reader.error || new Error('无法编码截图'));
      reader.readAsDataURL(blob);
    });
  }
  return blob.arrayBuffer().then(buffer => {
    const data=new Uint8Array(buffer);
    let binary='';
    for (let offset=0;offset<data.length;offset+=8192)
      binary+=String.fromCharCode(...data.subarray(offset,offset+8192));
    return 'data:'+type+';base64,'+btoa(binary);
  });
}

async function encode(buffer,type,expected) {
  if (!buffer.byteLength || buffer.byteLength>maxBytes || !['image/jpeg','image/webp'].includes(type)) throw invalid();
  try { inspectReceiptImage(buffer,type) } catch {throw invalid()}
  if (expected) {
    const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',buffer));
    if (Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('')!==expected) throw invalid();
  }
  return blobToDataUrl(new Blob([buffer],{type}),type);
}

async function download(fetchImage,url,expected,signal) {
  const response=await fetchImage(url,{credentials:'omit',mode:'cors',redirect:'error',cache:'no-store',signal});
  if (!response.ok) throw new Error('无法下载截图');
  const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (Number(response.headers.get('content-length'))>maxBytes) throw invalid();
  const reader=response.body?.getReader();
  if (!reader) throw new Error('无法读取截图');
  const chunks=[];
  let size=0;
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>maxBytes) {await reader.cancel();throw invalid()}
    chunks.push(value);
  }
  return encode(await new Blob(chunks).arrayBuffer(),type,expected);
}

// Older servers return receipt IDs only in the ledger. Read just the
// overlapping months, including paginated entries in the boundary month.
async function* manifest(cache,days,request,current) {
  if (cache.indexed) {
    let cursor;
    do {
      const query=new URLSearchParams({days});
      if (cursor) query.set('cursor',cursor);
      const page=await request('/api/finance/receipts/index?'+query,{},current);
      assertActive(current);
      if (!Array.isArray(page.receipts) || (page.nextCursor && page.nextCursor===cursor)) throw new Error('截图列表无效');
      yield page.receipts;
      cursor=page.nextCursor;
    } while (cursor && current());
    return;
  }
  const now=Date.now()+8*3600000;
  const cutoff=new Date(now-(days-1)*86400000).toISOString().slice(0,10);
  const date=new Date(now);
  date.setUTCDate(1);
  while (date.toISOString().slice(0,7)>=cutoff.slice(0,7) && current()) {
    const query=new URLSearchParams({month:date.toISOString().slice(0,7)});
    let cursor;
    do {
      if (cursor) query.set('cursor',cursor);
      const page=await request('/api/finance?'+query,{},current);
      assertActive(current);
      yield page.entries.filter(row=>row.date>=cutoff).flatMap(row=>(row.receiptIds||[]).map(id=>({id})));
      if (page.nextCursor && page.nextCursor===cursor) throw new Error('账本列表无效');
      cursor=page.nextCursor;
    } while (cursor && current());
    date.setUTCMonth(date.getUTCMonth()-1);
  }
}

export function createReceiptStore(cache,fetchImage,{yieldBetweenAutoItems=false}={}) {
  let job, nextWarm=0;
  const pending=new Map(),transfers=new Set();
  function cancel(reschedule=false){
    job?.controller.abort();
    job=null;
    if (reschedule) nextWarm=0;
  }
  function reset(){
    cancel(true);
    pending.clear();
    for (const controller of transfers) controller.abort();
  }
  function once(id,read) {
    if (pending.has(id)) return pending.get(id);
    const task=read().finally(()=>{if (pending.get(id)===task) pending.delete(id)});
    pending.set(id,task);
    return task;
  }
  function remember(id,image) {
    if (!cache.account || !validId(id)) return;
    const generation=cache.generation;
    void once(id,async()=>{
      const src=await encode(await image.blob.arrayBuffer(),image.type,image.sha256);
      if (cache.generation!==generation) throw abort();
      return {src,saved:!!await cache.put(key(id),src)};
    }).catch(()=>{});
  }
  async function transfer(id,url,sha,current,signal) {
    assertActive(current);
    if (!url) throw new Error('找不到截图');
    const controller=new AbortController();
    const stop=()=>controller.abort();
    transfers.add(controller);
    signal?.addEventListener('abort',stop,{once:true});
    const timer=setTimeout(stop,25000);
    try {
      let src;
      try { src=await download(fetchImage,url,sha,controller.signal) }
      catch (error) {
        assertActive(current);
        if (error.invalidImage) throw error;
        // A bucket may allow display but not cross-origin reads. A tap that
        // joined this preload can still use the temporary URL, never persist it.
        return {src:url,saved:false};
      }
      assertActive(current);
      return {src,saved:!!await cache.put(key(id),src)};
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort',stop);
      transfers.delete(controller);
    }
  }
  async function load(ids,isCurrent,resolve) {
    assertActive(isCurrent);
    if (!cache.account) return (await resolve(ids)).urls;
    const generation=cache.generation;
    const current=()=>isCurrent() && generation===cache.generation;
    const result={};
    for (const id of ids) {
      assertActive(current);
      if (!validId(id)) continue;
      const read=async()=>{
        const local=await cache.get(key(id));
        assertActive(current);
        if (local && /^data:image\/(webp|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(local)) return {src:local,saved:true};
        const {urls,hashes}=await resolve([id]);
        assertActive(current);
        return transfer(id,urls[id],hashes[id],current);
      };
      try {result[id]=(await once(id,read)).src}
      catch (error) {
        if (!current() || error.name!=='AbortError') throw error;
        result[id]=(await once(id,read)).src;
      }
      assertActive(current);
    }
    return result;
  }
  async function preload(request,report) {
    const manual=typeof report==='function';
    if (!manual && (job || Date.now()<nextWarm || globalThis.document?.hidden)) return;
    if (manual) cancel();
    const owner={controller:new AbortController()},generation=cache.generation;
    job=owner;
    const current=()=>job===owner && cache.generation===generation && !!cache.account && !globalThis.document?.hidden;
    let saved=0,existing=0,failed=0;
    const result=message=>({message,saved,existing,failed});
    const seen=new Set();
    try {
      const stats=await cache.stats();
      if (!stats || !current()) return result('本机缓存暂不可用');
      if (cache.prefs.wifiOnly && !stats.wifi) return result('等待 Wi-Fi 连接');
      if (!manual) nextWarm=Date.now()+15*60000;
      const days=manual?(cache.indexed?0:90):cache.prefs.days;
      for await (const rows of manifest(cache,days,request,current)) {
        const missing=[];
        for (const row of rows) {
          if (!validId(row.id) || seen.has(row.id)) continue;
          assertActive(current);
          seen.add(row.id);
          if (await cache.has(key(row.id))) existing++;
          else missing.push(row);
        }
        for (let i=0;i<missing.length;i+=10) {
          assertActive(current);
          const batch=missing.slice(i,i+10);
          const {urls,hashes}=await resolveReceiptUrls(batch.map(row=>row.id),'image',{request,isCurrent:current,checksums:true});
          for (const row of batch) {
            assertActive(current);
            const state=await cache.stats();
            if (!state || (cache.prefs.wifiOnly && !state.wifi)) return result('下载已暂停，请连接 Wi-Fi 后重试');
            // Preloading must not keep evicting the same recent images on every launch.
            if (state.limit-state.bytes < Math.ceil((row.bytes||maxBytes)/3)*4+128) return result('缓存空间不足，已停止下载');
            assertActive(current);
            if (await cache.has(key(row.id))) {existing++;continue}
            assertActive(current);
            try {
              const shared=pending.has(row.id);
              const item=await once(row.id,()=>transfer(row.id,urls[row.id],hashes[row.id]||row.sha256,current,owner.controller.signal));
              if (!item.saved) failed++;
              else if (shared) existing++;
              else saved++;
            } catch {
              assertActive(current);
              failed++;
            }
            if (current()) report?.(result('正在下载'));
            if (!manual && yieldBetweenAutoItems && current()) {
              await new Promise(resolve => setTimeout(resolve, 40));
            }
          }
        }
      }
      return result(current()?'下载结束':'下载已停止');
    } catch {
      nextWarm=0;
      return result(current()?'下载中断，请检查网络与图片存储':'下载已停止');
    } finally {if (job===owner) job=null}
  }
  return {load,remember,preload,cancel,reset};
}
