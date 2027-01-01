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
  ],expected:{expression:''}},
  {name:'wechat-dark-hero',size:[1177,2200],background:'#232323',color:'#ececec',rows:[
    ['支付成功',480,220,44,'sans-serif','500','#26b864'],
    ['示例商铺',495,520,40,'sans-serif','400','#cccccc'],
    ['¥ 19.00',410,700,98,'Arial','700','#f5f5f5']
  ],expected:{expression:'19.00',kind:'expense'}},
  {name:'wechat-coupon-hero',size:[1177,2200],background:'#ffffff',color:'#111111',rows:[
    ['支付成功',480,220,44,'sans-serif','500','#26b864'],
    ['示例商城',495,520,40],
    ['¥ 9.80',430,700,98,'Arial','700','#111111'],
    ['你有一个1.05元满减券待领取',220,980,36,'sans-serif','400','#555555']
  ],expected:{expression:'9.80',kind:'expense'}},
  {name:'alipay-blue-multi',size:[1177,2200],background:'#1677ff',color:'#ffffff',rects:[
    [0,920,1177,1280,'#f6f7f9'],
    [70,960,1037,320,'#ffffff']
  ],rows:[
    ['支付成功',480,220,44,'sans-serif','500','#ffffff'],
    ['¥ 729.35',370,420,98,'Arial','700','#ffffff'],
    ['示例公寓',90,580,36,'sans-serif','400','#e8f2ff'],
    ['¥ 730.00',880,580,36,'Arial','400','#e8f2ff'],
    ['到店支付立减券',90,650,36,'sans-serif','400','#e8f2ff'],
    ['-¥ 0.65',900,650,36,'Arial','400','#e8f2ff'],
    ['交易方式',90,720,36,'sans-serif','400','#e8f2ff'],
    ['余额宝',900,720,36,'sans-serif','400','#e8f2ff'],
    ['红包过期提醒 仅剩02天',120,1030,38,'sans-serif','600','#222222'],
    ['¥ 0.65',120,1170,74,'Arial','700','#e53935'],
    ['到店支付立减红包',420,1145,42,'sans-serif','600','#d32f2f']
  ],expected:{expression:'729.35',kind:'expense'}},
  {name:'alipay-blue-failed',size:[1177,2200],background:'#1677ff',color:'#ffffff',rects:[
    [0,920,1177,1280,'#f6f7f9'],
    [70,960,1037,320,'#ffffff']
  ],rows:[
    ['支付失败',480,220,44,'sans-serif','600','#ffffff'],
    ['¥ 50.00',410,420,98,'Arial','700','#ffffff'],
    ['到店支付立减红包',420,1145,42,'sans-serif','600','#d32f2f'],
    ['¥ 0.65',120,1170,74,'Arial','700','#e53935']
  ],expected:{expression:''}},
  {name:'wallet-balance-dark',size:[1177,2200],background:'#191919',color:'#f0f0f0',rows:[
    ['我的零钱',495,520,44,'sans-serif','400','#dddddd'],
    ['¥ 888.00',390,700,98,'Arial','700','#f5f5f5']
  ],expected:{expression:''}},
  {name:'wechat-redpacket-bill',size:[1177,2200],background:'#ffffff',color:'#111111',rows:[
    ['微信红包-发给示例朋友',340,540,42],
    ['-30.00',460,700,72,'Arial','700','#111111'],
    ['当前状态  支付成功',110,980,36],
    ['支付时间  2026年12月16日 14:50:42',110,1120,36],
    ['支付方式  零钱',110,1200,36],
    ['交易单号  1800008896261216000501217406040',110,1280,36]
  ],expected:{expression:'30.00',kind:'expense',date:'2026-12-16'}},
  {name:'product-page-unpaid',size:[1177,2200],background:'#ffffff',color:'#111111',rows:[
    ['示例蓝牙耳机',440,420,44],
    ['¥ 199.00',390,640,98,'Arial','700','#111111'],
    ['加入购物车',180,1920,44],
    ['立即购买',740,1920,44]
  ],expected:{expression:''}},
  {name:'cart-checkout-unpaid',size:[1177,2200],background:'#ffffff',color:'#111111',rows:[
    ['购物车',500,220,44],
    ['¥ 88.00',410,640,98,'Arial','700','#111111'],
    ['去结算',760,1920,44]
  ],expected:{expression:''}},
  {name:'credit-limit-promo',size:[1177,2200],background:'#ffffff',color:'#111111',rows:[
    ['可用额度',485,500,44],
    ['¥ 20,000.00',320,700,98,'Arial','700','#111111'],
    ['消费券 ¥ 15.00',420,980,40]
  ],expected:{expression:''}},
  {name:'wechat-gold-income',size:[1177,2200],background:'#ffffff',color:'#111111',rows:[
    ['收款成功',480,220,44,'sans-serif','500','#07c160'],
    ['示例收款方',475,520,40],
    ['+18.00',420,700,98,'Arial','700','#fa9d3b']
  ],expected:{expression:'18.00',kind:'income'}},
  {name:'explicit-yuan-integer',size:[1177,2200],background:'#ffffff',color:'#111111',rows:[
    ['支付成功',480,220,44,'sans-serif','500','#26b864'],
    ['示例咖啡馆',475,520,40],
    ['¥ 50',475,700,98,'Arial','700','#111111']
  ],expected:{expression:'50.00',kind:'expense'}},
  {name:'explicit-yuan-one-decimal',size:[1177,2200],background:'#ffffff',color:'#111111',rows:[
    ['支付成功',480,220,44,'sans-serif','500','#26b864'],
    ['示例面馆',490,520,40],
    ['¥ 12.5',430,700,98,'Arial','700','#111111']
  ],expected:{expression:'12.50',kind:'expense'}},
  {name:'landscape-desktop-receipt',size:[1600,900],background:'#ffffff',color:'#111111',rows:[
    ['支付成功',715,170,38,'sans-serif','500','#26b864'],
    ['示例书店',720,310,34],
    ['¥ 68.00',670,450,64,'Arial','700','#111111']
  ],expected:{expression:'68.00',kind:'expense'}}
];

async function scanFixtures(fixtures){
  while(document.readyState!=='complete')await new Promise(resolve=>setTimeout(resolve,10));
  const client=await import('/receipt-client.js'),results=[];
  try{
    for(const {name,size,rows,rects=[],background='#fff',color='#111'} of fixtures){
      const canvas=document.createElement('canvas');
      [canvas.width,canvas.height]=size;
      const context=canvas.getContext('2d');
      context.fillStyle=background;
      context.fillRect(0,0,canvas.width,canvas.height);
      for(const [rx,ry,rw,rh,fill] of rects){
        context.fillStyle=fill;
        context.fillRect(rx,ry,rw,rh);
      }
      for(const [label,x,y,size,font='"Microsoft YaHei", "Noto Sans CJK SC", sans-serif',weight='400',fill=color] of rows){
        context.fillStyle=fill;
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

test('real Chrome runs self-hosted receipt OCR under strict CSP without external requests',{timeout:120000},async t=>{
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
  try{result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId,75000)}catch(error){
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
