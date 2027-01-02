import {createReceiptStore} from './receipt-store.js';

export const MiB = 1024 * 1024;
const prefsKey = 'shendu.iphone.preload.v1';
const defaults = {enabled:true, days:30, wifiOnly:true};
function preferences(input) {
  return {
    enabled: input?.enabled !== false,
    days: [7,30,90].includes(input?.days) ? input.days : defaults.days,
    wifiOnly: input?.wifiOnly !== false
  };
}

// A failed native service is a cache miss. Access to the server remains
// available to a signed-in user even when Keychain or device storage is full.
export function createCache({
  bridge=globalThis.webkit?.messageHandlers?.shenduCache,
  fetchImage=globalThis.fetch,
  warmDelayMs=0
}={}) {
  let generation=0, account='', request, prefs=defaults, indexed=false, warmTimer=0, warmResolve=null;
  try { prefs=preferences(JSON.parse(localStorage.getItem(prefsKey))) } catch {}
  function clearWarmTimer() {
    if (warmTimer) {
      clearTimeout(warmTimer);
      warmTimer = 0;
    }
    if (warmResolve) {
      const finish = warmResolve;
      warmResolve = null;
      finish(undefined);
    }
  }
  async function call(op, fields={}) {
    if (!bridge || (!account && !['open','logout'].includes(op))) return null;
    const current=generation;
    try {
      const result=await bridge.postMessage({op,account,...fields});
      return current===generation ? result : null;
    } catch { return null }
  }
  function reset() {
    clearWarmTimer();
    generation++;
    receipts.reset();
  }
  const cache={
    get generation(){return generation},
    get account(){return account},
    get prefs(){return {...prefs}},
    get indexed(){return indexed},
    setRequest(handler){request=handler},
    async open(id) {
      if (!id || typeof id!=='string') return false;
      if (id===account) return true;
      reset();
      account='';
      indexed=false;
      if (await call('open',{account:id})!==true) return false;
      account=id;
      return true;
    },
    logout() {
      reset();
      const previous=account;
      account='';
      indexed=false;
      return call('logout',{account:previous});
    },
    async clear({manual=false}={}) {
      // Keep only the current restore marker on a user-initiated purge. A new
      // upload before the next sync must not look like an orphan from a restore.
      const before=generation;
      const marker=manual?await cache.get('restore-v1'):null;
      if (generation!==before) return false;
      reset();
      const after=generation;
      const cleared=await call('clear');
      if (cleared && marker && generation===after) await cache.put('restore-v1',marker);
      return cleared;
    },
    async get(key) {
      const value=await call('get',{key});
      return typeof value==='string'?value:null;
    },
    has:key=>call('has',{key}),
    put:(key,value)=>call('put',{key,value}),
    remove:key=>call('remove',{key}),
    stats:()=>call('stats'),
    limit:limit=>call('limit',{limit}),
    configure(changes) {
      clearWarmTimer();
      prefs=preferences({...prefs,...changes});
      try { localStorage.setItem(prefsKey,JSON.stringify(prefs)) } catch {}
      receipts.cancel(true);
    },
    warm({receiptIndex=indexed}={}) {
      indexed=receiptIndex;
      if (!account || !request || !prefs.enabled) return;
      if (!(warmDelayMs > 0)) return receipts.preload(request);
      clearWarmTimer();
      const expectedGen = generation;
      return new Promise(resolve => {
        warmResolve = resolve;
        const timer = setTimeout(() => {
          warmTimer = 0;
          warmResolve = null;
          if (generation !== expectedGen || !account || !request || !prefs.enabled || globalThis.document?.hidden) {
            resolve(undefined);
            return;
          }
          resolve(receipts.preload(request));
        }, warmDelayMs);
        timer.unref?.();
        warmTimer = timer;
      });
    },
    download(report) {
      clearWarmTimer();
      return receipts.preload(request,report);
    },
    cancel() {
      clearWarmTimer();
      receipts.cancel();
    }
  };
  const receipts=createReceiptStore(cache,fetchImage,{yieldBetweenAutoItems:warmDelayMs>0});
  return Object.assign(cache,{receipts});
}
