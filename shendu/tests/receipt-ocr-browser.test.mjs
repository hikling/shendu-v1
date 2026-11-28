import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdtemp,rm,access} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {resolve,join,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';

const publicDir=resolve(fileURLToPath(new URL('../public/',import.meta.url)));
const csp="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'";
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

const fixtures=[
  {name:'labeled-payment',size:[1000,300],rows:[['支付金额 ¥23.00',60,160,64]],expected:{expression:'23.00'}},
  {name:'separate-payment-fields',size:[1100,1060],rows:[
    ['订单时间 2026-10-03',65,130,52],
    ['商品原价 ¥87.00',65,245,52],
    ['优惠金额 ¥12.00',65,360,52],
    ['实付金额',65,475,52],
    ['¥75.00',65,580,68],
    ['支付时间',65,695,52],
    ['2026-10-05',65,800,52],
    ['商户名称 测试书店',65,940,58]
  ],expected:{expression:'75.00',date:'2026-10-05',purpose:'测试书店'}},
  {name:'bright-payment-tile',size:[190,63],background:'#174fbb',color:'#fafafa',rows:[
    ['¥',20,40,18,'Arial'],
    ['42.80',38,40,30,'Arial']
  ],expected:{expression:'42.80'}},
  {name:'tiny-payment-tile',size:[119,34],background:'#1f76ff',color:'#deddef',rows:[
    ['¥16.28',28,22,16,'Arial','600']
  ],expected:{expression:'16.28'}},
  {name:'payment-metadata-only',size:[1000,680],rows:[
    ['交易单号 2026100312345678',60,135,55],
    ['账户余额 ¥983.60',60,255,55],
    ['优惠金额 ¥12.00',60,375,55],
    ['下单时间 2026-10-03',60,495,55]
  ],expected:{expression:''}}
];

async function scanFixtures(fixtures){
  while(document.readyState!=='complete')await new Promise(resolve=>setTimeout(resolve,10));
  const client=await import('/receipt-client.js'),results=[];
  try{
    for(const {name,size,rows,background='#fff',color='#111'} of fixtures){
      const canvas=document.createElement('canvas');
      [canvas.width,canvas.height]=size;
      const context=canvas.getContext('2d');
      context.fillStyle=background;
      context.fillRect(0,0,canvas.width,canvas.height);
      context.fillStyle=color;
      for(const [label,x,y,size,font='"Microsoft YaHei", "Noto Sans CJK SC", sans-serif',weight='400'] of rows){
        context.font=weight+' '+size+'px '+font;
        context.fillText(label,x,y);
      }
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      results.push(await client.processReceiptFiles([new File([blob],name+'.png',{type:'image/png'})],{upload:false,date:'2026-11-15'}));
    }
    return results;
  }finally{client.disposeReceiptWorker()}
}

async function chromeExecutable(){
  for(const path of [process.env.CHROME_EXECUTABLE_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium']){
    if(!path)continue;
    try{await access(path);return path}catch{}
  }
  return null;
}

function connectCdp(url){
  const socket=new WebSocket(url),pending=new Map(),listeners=new Set();let sequence=0;
  const ready=new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(new Error('Could not connect to isolated Chrome')),{once:true})});
  socket.addEventListener('message',event=>{
    const message=JSON.parse(event.data);
    if(message.id){const item=pending.get(message.id);if(!item)return;pending.delete(message.id);clearTimeout(item.timer);if(message.error)item.reject(new Error(message.error.message));else item.resolve(message.result);return}
    for(const listener of listeners)listener(message);
  });
  socket.addEventListener('close',()=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(new Error(`Isolated Chrome closed while running ${item.method}`))}pending.clear()});
  return {ready,onEvent:listener=>listeners.add(listener),close:()=>socket.close(),
    async send(method,params={},sessionId,timeout=10000){
      await ready;const id=++sequence;
      return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`CDP timeout: ${method}`))},timeout);pending.set(id,{resolve,reject,timer,method});socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}))});
    }
  };
}

test('real Chrome runs self-hosted receipt OCR under strict CSP without external requests',{timeout:60000},async t=>{
  if(process.env.SHENDU_BROWSER_OCR_SMOKE!=='1'){t.skip('Set SHENDU_BROWSER_OCR_SMOKE=1 in a browser-capable environment');return}
  const executable=await chromeExecutable();if(!executable){t.skip('Chrome is not installed; local OCR asset and client unit tests remain required');return}
  const profile=await mkdtemp(join(tmpdir(),'shendu-receipt-ocr-'));
  const requested=[],external=[],runtimeErrors=[],childSetups=[];
  let chrome,cdp,browserLog='';
  const server=createServer(async(req,res)=>{
    res.setHeader('Content-Security-Policy',csp);
    try{
      const pathname=new URL(req.url,'http://localhost').pathname;
      if(pathname==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end('<!doctype html><meta charset="utf-8"><title>Isolated local receipt OCR</title>');return}
      const path=resolve(publicDir,'.'+decodeURIComponent(pathname));
      if(!path.startsWith(publicDir+sep)){res.writeHead(404);res.end();return}
      const bytes=await readFile(path);
      res.writeHead(200,{'Content-Type':({'.js':'text/javascript; charset=utf-8','.wasm':'application/wasm','.gz':'application/octet-stream'})[extname(path)]||'application/octet-stream'});res.end(bytes);
    }catch{res.writeHead(404);res.end()}
  });
  t.after(async()=>{
    try{if(cdp)await cdp.send('Browser.close',{},undefined,2000)}catch{}
    cdp?.close();
    if(chrome&&chrome.exitCode===null){chrome.kill();await Promise.race([new Promise(resolve=>chrome.once('exit',resolve)),delay(2000)])}
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    // Chrome may release its profile handles a moment after the browser process exits.
    assert.ok(resolve(profile).startsWith(resolve(tmpdir())+sep+'shendu-receipt-ocr-'));
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  chrome=spawn(executable,['--headless=new','--disable-gpu','--disable-software-rasterizer','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-domain-reliability','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  chrome.stderr.on('data',chunk=>{browserLog=(browserLog+chunk).slice(-4000)});
  const browserUrl=await new Promise((resolve,reject)=>{
    let output='';const timer=setTimeout(()=>reject(new Error('Isolated Chrome did not start within 10 seconds')),10000);
    chrome.once('error',error=>{clearTimeout(timer);reject(error)});
    chrome.once('exit',code=>{clearTimeout(timer);reject(new Error(`Isolated Chrome exited before ready (${code})`))});
    chrome.stderr.on('data',chunk=>{output+=chunk;const match=output.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(match){clearTimeout(timer);resolve(match[1])}});
  });
  cdp=connectCdp(browserUrl);await cdp.ready;
  const track=message=>{
    if(message.method==='Network.requestWillBeSent'){
      const raw=message.params.request.url;requested.push(raw);
      if(/^https?:/.test(raw)&&new URL(raw).origin!==origin)external.push(raw);
    }
    if(message.method==='Runtime.exceptionThrown')runtimeErrors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);
    if(message.method==='Target.attachedToTarget'&&message.params.targetInfo.type==='worker'){
      const {sessionId}=message.params;
      const setup=(async()=>{await cdp.send('Network.enable',{},sessionId);await cdp.send('Runtime.enable',{},sessionId);await cdp.send('Runtime.runIfWaitingForDebugger',{},sessionId)})();
      childSetups.push(setup);setup.catch(error=>runtimeErrors.push(error.message));
    }
  };
  cdp.onEvent(track);
  let sessionId;
  try{
    const {targetId}=await cdp.send('Target.createTarget',{url:'about:blank'});
    // Initial page setup is explicit; automatic child attachment then catches the OCR worker.
    ({sessionId}=await cdp.send('Target.attachToTarget',{targetId,flatten:true}));
    await cdp.send('Network.enable',{},sessionId);await cdp.send('Runtime.enable',{},sessionId);
    await cdp.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true,filter:[{type:'worker'},{exclude:true}]},sessionId);
    await cdp.send('Page.enable',{},sessionId);await cdp.send('Page.navigate',{url:origin},sessionId);
  }catch(error){
    if(browserLog.includes("GPU process isn't usable")){t.skip('Chrome GPU subprocess is unavailable in this environment; OCR was not reached');return}
    throw error;
  }
  const expression='('+scanFixtures.toString()+')('+JSON.stringify(fixtures)+')';
  let result;
  try{result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId,45000)}catch(error){
    t.diagnostic(`Isolated Chrome exit: ${chrome.exitCode}; ${browserLog}`);
    t.diagnostic('Requests: '+JSON.stringify(requested)+' Errors: '+JSON.stringify(runtimeErrors));
    throw error;
  }
  await Promise.all(childSetups);
  assert.equal(result.exceptionDetails,undefined,result.exceptionDetails?.exception?.description);
  const processed=result.result.value;
  assert.equal(processed.length,fixtures.length);
  for(const [index,{name,expected}] of fixtures.entries()){
    await t.test(name,()=>{
      const receipt=processed[index];
      assert.equal(receipt.candidates.length,1,JSON.stringify(receipt.candidates));
      for(const [key,value] of Object.entries(expected)){
        assert.equal(receipt.candidates[0][key],value,key+' '+JSON.stringify(receipt.candidates[0]));
      }
      assert.deepEqual(receipt.receiptIds,[]);
      assert.equal(receipt.imageStatus,'not_stored');
      assert.ok(!receipt.warnings.some(warning=>/未能自动识别|识别失败/.test(warning)),JSON.stringify(receipt.warnings));
    });
  }
  for(const path of ['/ocr/tesseract.esm.min.js','/ocr/worker.min.js','/ocr/lang/chi_sim.traineddata.gz','/ocr/lang/eng.traineddata.gz'])assert.ok(requested.some(raw=>new URL(raw).pathname===path),`Missing local OCR request: ${path}`);
  assert.ok(requested.some(raw=>/\/ocr\/core\/tesseract-core[^/]*\.wasm\.js$/.test(new URL(raw).pathname)),'No local OCR core loaded');
  assert.deepEqual(external,[]);assert.deepEqual(runtimeErrors,[]);
});
