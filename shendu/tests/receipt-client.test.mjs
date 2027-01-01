import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {inspectReceiptImage,receiptDimensions,validateReceiptFile,RECEIPT_LIMITS} from '../public/receipt-client.js';

const png=(width=800,height=1600)=>{const bytes=Buffer.alloc(24);bytes.set([137,80,78,71],0);bytes.write('IHDR',12);bytes.writeUInt32BE(width,16);bytes.writeUInt32BE(height,20);return bytes};
const screenshot=(width,height)=>{const bytes=png(width,height);return {type:'image/png',size:bytes.length,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}};
const config={endpoint:'https://storage.example.com/api',bucket:'private',directory:'journal',pathStyle:true};
const objectUrl=name=>`https://storage.example.com/api/private/journal/receipts/owner/id/random/${name}.webp?X-Amz-Signature=temporary`;

async function browser({recognize=async()=>({data:{text:'商户：早餐店\n支付金额 ¥23.00'}}),encode,createWorker,transfer,cropColors=[[255,255,255],[255,255,255]]}={}){
  const originals=new Map();const set=(name,value)=>{originals.set(name,Object.getOwnPropertyDescriptor(globalThis,name));Object.defineProperty(globalThis,name,{value,configurable:true,writable:true})};
  const canvases=[],bitmaps=[],workers=[],fetches=[],encodedSizes=new WeakMap();
  set('location',{origin:'https://shendu.test'});
  set('createImageBitmap',async file=>{
    const size=encodedSizes.get(file)||inspectReceiptImage(await file.arrayBuffer(),file.type);
    const image={...size,closed:false,close(){this.closed=true}};bitmaps.push(image);return image;
  });
  set('document',{createElement:()=>{
    const canvas={
      width:0,height:0,
      getContext:()=>({
        fillRect(){},drawImage(){},
        getImageData(x,y,width,height){
          const count=width*height,data=new Uint8ClampedArray(count*4);
          for(let i=0;i<count;i++){
            const [red,green,blue]=cropColors[i<count*.75?0:1];
            data.set([red,green,blue,255],i*4);
          }
          return {data,width,height};
        },
        putImageData(image,x,y){canvas.enhanced={image,x,y}}
      }),
      toBlob(callback,type,quality){
        const blob=encode?encode({type,quality,canvas}):new Blob(['compressed-only'],{type});
        if(blob)encodedSizes.set(blob,{width:canvas.width,height:canvas.height});
        callback(blob);
      }
    };
    canvases.push(canvas);return canvas;
  }});
  set('fetch',async(url,args)=>{fetches.push({url,args});return transfer?transfer(url,args):{ok:true}});
  set('__receiptOcrLibrary',{createWorker:async(...args)=>{const instance={recognize,terminate:async()=>{instance.terminated=true},args};workers.push(instance);return createWorker?await createWorker(instance):instance}});
  // Replace only the browser asset import. The tested processing/ownership code is unchanged.
  const source=(await readFile(new URL('../public/receipt-client.js',import.meta.url),'utf8')).replace(/'\.\/finance-domain\.js(?:\?[^']*)?'/,JSON.stringify(new URL('../public/finance-domain.js',import.meta.url).href)).replace("import('/ocr/tesseract.esm.min.js')","Promise.resolve({default:globalThis.__receiptOcrLibrary})");
  const client=await import('data:text/javascript;base64,'+Buffer.from(source+'\n// '+Math.random()).toString('base64'));
  return {client,workers,canvases,bitmaps,fetches,restore(){client.disposeReceiptWorker();for(const [name,descriptor]of originals)if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name]}};
}

test('receipt preflight rejects byte, type, pixel and malformed image bounds before decode',()=>{
  for(const file of [{type:'image/svg+xml',size:50},{type:'image/png',size:RECEIPT_LIMITS.fileBytes+1},{type:'image/jpeg',size:0}])assert.throws(()=>validateReceiptFile(file));
  assert.deepEqual(inspectReceiptImage(png(),'image/png'),{width:800,height:1600});
  assert.throws(()=>inspectReceiptImage(png(32000,32000),'image/png'),/尺寸/);
  assert.throws(()=>inspectReceiptImage(Buffer.alloc(24),'image/png'),/格式/);
  const jpg=Buffer.from([255,216,255,192,0,17,8,6,64,3,32,0,0,0,0,0,0,0,0,0,0]);
  assert.deepEqual(inspectReceiptImage(jpg,'image/jpeg'),{width:800,height:1600});
  const webp=Buffer.alloc(30);webp.write('RIFF',0);webp.write('WEBP',8);webp.write('VP8X',12);webp.writeUIntLE(799,24,3);webp.writeUIntLE(1599,27,3);
  assert.deepEqual(inspectReceiptImage(webp,'image/webp'),{width:800,height:1600});
});

test('compression dimensions retain aspect ratio while bounding long screenshot pixels and thumbnail size',()=>{
  for(const [width,height]of [[800,1600],[1440,23000],[32000,1000],[1000,32000]])for(const variant of ['image','thumb']){
    const size=receiptDimensions(width,height,variant);assert.ok(size.width<=width&&size.height<=height);
    assert.ok(size.width<=(variant==='thumb'?240:1440));assert.ok(size.height<=(variant==='thumb'?480:14000));
    assert.ok(size.width*size.height<=(variant==='thumb'?115200:8*1024*1024));
    assert.ok(Math.abs(size.width/width-size.height/height)<=1/width+1/height);
  }
});

test('compression releases decoded/canvas memory and hashes only accepted encoded variants',async()=>{
  const b=await browser();try{const result=await b.client.compressReceipt(screenshot());assert.equal(result.image.type,'image/webp');assert.equal(result.thumb.bytes,15);assert.match(result.image.sha256,/^[a-f0-9]{64}$/);assert.ok(b.bitmaps.every(bitmap=>bitmap.closed));assert.ok(b.canvases.every(canvas=>canvas.width===1&&canvas.height===1));assert.equal(b.workers.length,0)}finally{b.restore()}
});

test('unsupported WebP encoders fall back to JPEG; overlarge compressed output fails and cleans up',async()=>{
  let b=await browser({encode:({type})=>new Blob(['fallback'],{type:type==='image/webp'?'image/png':type})});try{const compressed=await b.client.compressReceipt(screenshot());assert.equal(compressed.image.type,'image/jpeg')}finally{b.restore()}
  b=await browser({encode:({type})=>new Blob([new Uint8Array(RECEIPT_LIMITS.imageBytes+1)],{type})});try{await assert.rejects(b.client.compressReceipt(screenshot()),/压缩后仍然过大/);assert.equal(b.bitmaps[0].closed,true);assert.equal(b.canvases[0].width,1)}finally{b.restore()}
});

test('unconfigured storage still recognizes locally using one lazy worker across sequential files',async()=>{
  const b=await browser();try{
    let transfers=0;const result=await b.client.processReceiptFiles([screenshot(),screenshot()],{request:async path=>{assert.equal(path,'/api/finance/storage');transfers++;return {configured:false}},date:'2026-11-15'});
    assert.equal(result.imageStatus,'not_stored');assert.equal(result.candidates.length,2);assert.equal(result.candidates[0].expression,'23.00');assert.deepEqual(result.receiptIds,[]);assert.match(result.warnings[0],/不会长期保存/);assert.equal(transfers,1);assert.equal(b.fetches.length,0);assert.equal(b.workers.length,1);
    const [languages,oem,options]=b.workers[0].args;assert.deepEqual(languages,['chi_sim','eng']);assert.equal(oem,1);assert.equal(options.workerBlobURL,false);for(const name of ['workerPath','corePath','langPath'])assert.ok(options[name].startsWith('https://shendu.test/ocr/'));
  }finally{b.restore()}
});

test('device OCR gets the original per file, never starts WASM on success/conflict, and preserves saved IDs',async()=>{
  const b=await browser();
  try{
    const files=[screenshot(),screenshot(900,1800)];
    let reads=0;
    b.client.setDeviceReceiptRecognizer(async(file,image,{isCurrent,signal})=>{
      assert.equal(file,files[reads]);
      assert.equal(await image.blob.text(),'compressed-only');
      assert.equal(isCurrent(),true);
      assert.equal(signal.aborted,false);
      return ++reads===1?{text:'支付时间 2026-10-08\n实际支付 ￥32.90'}:{text:'',amountConflict:true};
    });
    const result=await b.client.processReceiptFiles(files,{request:async path=>
      path.endsWith('/storage')?{configured:true,config}:{receiptId:'image-'+reads,ready:true,duplicate:true}});
    assert.equal(reads,2);
    assert.equal(b.workers.length,0);
    assert.equal(b.fetches.length,0);
    assert.deepEqual(result.candidates.map(row=>[row.expression,row.receiptIds]),[['32.90',['image-1']],['',['image-2']]]);
    assert.equal(result.candidates[0].date,'2026-10-08');
    assert.match(result.candidates[1].warnings.join(' '),/不一致.*手动填写/);
  }finally{b.restore()}
});

test('device OCR unavailable or empty falls back locally, while cancellation cannot start an upload or retry',async()=>{
  const b=await browser();
  try{
    let attempts=0;
    b.client.setDeviceReceiptRecognizer(async()=>{
      if(!attempts++)throw Error('unavailable');
      return null;
    });
    const result=await b.client.processReceiptFiles([screenshot(),screenshot()],{upload:false});
    assert.deepEqual(result.candidates.map(row=>row.expression),['23.00','23.00']);
    assert.equal(b.workers.length,1);
    const controller=new AbortController(),requests=[];
    b.client.setDeviceReceiptRecognizer(async()=>{controller.abort();return {text:'实付 ￥82.00'}});
    await assert.rejects(b.client.processReceiptFiles([screenshot()],{
      signal:controller.signal,request:async path=>{requests.push(path);return {configured:true,config}}
    }),{name:'AbortError'});
    assert.deepEqual(requests,['/api/finance/storage']);
    assert.equal(b.fetches.length,0);
  }finally{b.restore()}
});

test('only compressed variants go directly to validated S3 URLs and complete after both successful PUTs',async()=>{
  const b=await browser();try{
    const calls=[];const result=await b.client.processReceiptFiles([screenshot()],{date:'2026-11-15',request:async(path,args)=>{calls.push({path,args});if(path.endsWith('/storage'))return {configured:true,config};if(path.endsWith('/prepare'))return {receiptId:'receipt-id',uploads:Object.fromEntries(['image','thumb'].map(name=>[name,{url:objectUrl(name),headers:{'Content-Type':'image/webp'}}]))};if(path.endsWith('/complete')){assert.equal(b.fetches.length,2);return {receipt:{ready:true}}}throw Error(path)}});
    assert.equal(result.imageStatus,'stored');assert.deepEqual(result.receiptIds,['receipt-id']);assert.equal(calls.length,3);assert.ok(calls[1].args.body.variants.image.bytes<24);assert.equal(JSON.stringify(calls).includes('compressed-only'),false);
    for(const transfer of b.fetches){assert.equal(await transfer.args.body.text(),'compressed-only');assert.equal(transfer.args.credentials,'omit');assert.equal(transfer.args.redirect,'error');assert.match(transfer.url,/^https:\/\/storage\.example\.com\//)}
  }finally{b.restore()}
});

test('foreign or escaped upload targets fail visibly without leaking image bytes or ready IDs',async()=>{
  for(const url of ['https://other.example.com/receipts/image.webp','https://storage.example.com/api/private/elsewhere/image.webp','https://user:pass@storage.example.com/api/private/journal/receipts/image.webp']){
    const b=await browser();try{await assert.rejects(b.client.processReceiptFiles([screenshot()],{request:async path=>path.endsWith('/storage')?{configured:true,config}:{receiptId:'bad',uploads:{image:{url}}}}),{code:'receipt_upload_failed'});assert.equal(b.fetches.length,0)}finally{b.restore()}
  }
});

test('ready duplicate images reuse the owned receipt and ask for duplicate review without another upload',async()=>{
  const b=await browser();try{const result=await b.client.processReceiptFiles([screenshot()],{request:async path=>path.endsWith('/storage')?{configured:true,config}:{receiptId:'existing',ready:true,duplicate:true}});assert.equal(b.fetches.length,0);assert.deepEqual(result.receiptIds,['existing']);assert.equal(result.candidates[0].duplicate,true);assert.match(result.warnings.join(' '),/重复记账/)}finally{b.restore()}
});

test('the uploaded batch distinguishes already posted receipts from unassigned ready duplicates',async()=>{
  const b=await browser();
  try{
    const result=await b.client.processReceiptFiles([screenshot()],{request:async path=>path.endsWith('/storage')?{configured:true,config}:{receiptId:'posted',ready:true,duplicate:true,inUse:true}});
    assert.deepEqual(result.receiptIds,['posted']);assert.deepEqual(result.usedReceiptIds,['posted']);
    assert.equal(b.fetches.length,0);assert.match(result.warnings.join(' '),/已用于入账/);
  }finally{b.restore()}
});

test('bill geometry rescans the central amount as a single numeric line and keeps full-page metadata',async()=>{
  const calls=[],line=(text,y0,y1)=>({text,bbox:{x0:30,x1:770,y0,y1}});
  const lines=[line('账 单   全 部 账 单',175,213),line('当前 状态 支付成功',840,877),line('支付 时间 2026 年 10 月 3 日',900,936)];
  const b=await browser({recognize:async(blob,options,output)=>{
    calls.push({options,output});
    if(options.rectangle)return {data:{text:'-16.25\n',confidence:64}};
    return {data:{text:'账单\n14:57\n商户简称：地铁\n支付时间 2026 年 10 月 3 日',blocks:[{paragraphs:[{lines}]}]}};
  }});
  try{
    const {candidates}=await b.client.processReceiptFiles([screenshot()],{upload:false});
    assert.equal(calls.length,2);assert.equal(calls[0].output.blocks,true);
    const scan=calls[1].options;assert.equal(scan.tessedit_pageseg_mode,'13');
    assert.ok(scan.rectangle.top>500&&scan.rectangle.top+scan.rectangle.height<840);
    assert.equal(candidates[0].expression,'16.25');assert.equal(candidates[0].date,'2026-10-03');
    assert.equal(candidates[0].categoryId,'transport');
  }finally{b.restore()}
});

test('a compact payment amount is retried as a raw line, then uses a confirmed yuan symbol',async()=>{
  const calls=[];
  const b=await browser({recognize:async(blob,options,output)=>{
    calls.push({blob,options,output});
    return {data:calls.length===1?{text:'Y126.40\n',confidence:87}:{text:'¥126.40\n',confidence:86}};
  }});
  try{
    const result=await b.client.processReceiptFiles([screenshot(180,80)],{upload:false});
    assert.equal(calls.length,2);
    assert.equal(calls[0].output.blocks,true);
    assert.deepEqual(calls[1].options,{tessedit_pageseg_mode:'13'});
    assert.equal(calls[1].blob,calls[0].blob);
    assert.deepEqual(result.candidates.map(({expression,kind})=>({expression,kind})),[{expression:'126.40',kind:'expense'}]);
    assert.equal(result.imageStatus,'not_stored');
    assert.equal(b.fetches.length,0);
  }finally{b.restore()}
});

test('small light and dark amount crops are sharpened locally without changing the stored receipt',async()=>{
  const palettes=[
    [[227,232,235],[160,158,154]],
    [[35,43,66],[70,81,109]]
  ];
  for(const cropColors of palettes){
    const scans=[],encoded=[];
    const b=await browser({
      cropColors,
      encode:({type,canvas})=>{
        const blob=new Blob([type==='image/png'?'ocr-only':'compressed-only'],{type});
        encoded.push({blob,width:canvas.width,height:canvas.height});return blob;
      },
      recognize:async(blob,options)=>{
        scans.push({blob,options});
        return {data:{text:scans.length===1?'Y126.40':'¥126.40',confidence:87}};
      }
    });
    try{
      const result=await b.client.processReceiptFiles([screenshot(144,48)],{request:async path=>{
        if(path.endsWith('/storage'))return {configured:true,config};
        if(path.endsWith('/prepare'))return {receiptId:'receipt-id',uploads:Object.fromEntries(['image','thumb'].map(name=>[name,{url:objectUrl(name),headers:{}}]))};
        if(path.endsWith('/complete'))return {receipt:{ready:true}};
        throw Error(path);
      }});
      assert.equal(result.candidates[0].expression,'126.40');assert.equal(result.imageStatus,'stored');
      assert.equal(scans.length,2);assert.deepEqual(scans[1].options,{tessedit_pageseg_mode:'7'});
      const [image,thumb,enhanced]=encoded;
      assert.equal(scans[0].blob,image.blob);assert.equal(scans[1].blob,enhanced.blob);
      assert.equal(enhanced.blob.type,'image/png');assert.equal(enhanced.width,312);assert.equal(enhanced.height,120);
      const {image:{data,width,height},x,y}=b.canvases[2].enhanced;
      assert.deepEqual({width,height,x,y},{width:288,height:96,x:12,y:12});
      assert.deepEqual([...data.slice(0,4)],[255,255,255,255]);
      assert.deepEqual([...data.slice(-4)],[0,0,0,255]);
      assert.deepEqual(b.fetches.map(({args})=>args.body),[image.blob,thumb.blob]);
      assert.equal(b.bitmaps.length,2);assert.ok(b.bitmaps.every(bitmap=>bitmap.closed));
      assert.ok(b.canvases.every(canvas=>canvas.width===1&&canvas.height===1));
      b.client.disposeReceiptWorker();assert.ok(b.workers.every(worker=>worker.terminated));
    }finally{b.restore()}
  }
});

test('disagreeing reads of a small amount crop leave the amount for manual review',async()=>{
  const scans=[];
  const b=await browser({
    cropColors:[[252,250,246],[158,151,148]],
    recognize:async(blob,options)=>{
      scans.push({type:blob.type,options});
      const text=['¥126.40','¥126.90','¥126.80'][scans.length-1];
      return {data:{text,confidence:94}};
    }
  });
  try{
    const {candidates}=await b.client.processReceiptFiles([screenshot(144,48)],{upload:false});
    assert.equal(scans[1].type,'image/png');assert.deepEqual(scans[1].options,{tessedit_pageseg_mode:'7'});
    assert.equal(candidates.length,1);assert.equal(candidates[0].expression,'');
    assert.equal(candidates[0].confidence,0);assert.match(candidates[0].warnings.join(' '),/不一致.*手动填写/);
    assert.equal(b.fetches.length,0);
  }finally{b.restore()}
});

test('a full payment screenshot rereads only the prominent line and keeps receipt metadata',async()=>{
  const calls=[],amountBox={x0:280,x1:520,y0:317,y1:387};
  const b=await browser({recognize:async(blob,options)=>{
    calls.push(options);
    return {data:calls.length===1?{
      text:'支付成功\ny126.40\n商户简称：地铁\n支付时间 2026 年 10 月 3 日',
      blocks:[{paragraphs:[{lines:[{text:'y126.40',bbox:amountBox}]}]}]
    }:{text:'￥126.40',confidence:86}};
  }});
  try{
    const {candidates}=await b.client.processReceiptFiles([screenshot()],{upload:false});
    assert.equal(calls.length,2);
    const {rectangle,...options}=calls[1];
    assert.deepEqual(options,{tessedit_pageseg_mode:'13'});
    assert.ok(rectangle.left<=amountBox.x0&&rectangle.left+rectangle.width>=amountBox.x1);
    assert.ok(rectangle.top<=amountBox.y0&&rectangle.top+rectangle.height>=amountBox.y1);
    assert.ok(rectangle.width<800&&rectangle.height<1600);
    assert.equal(candidates.length,1);
    assert.equal(candidates[0].expression,'126.40');
    assert.equal(candidates[0].date,'2026-10-03');
    assert.equal(candidates[0].categoryId,'transport');
  }finally{b.restore()}
});

test('a compact amount stays unresolved when the second OCR pass cannot confirm the same value',async()=>{
  for(const scan of [{text:'126.40',confidence:90},{text:'¥126.41',confidence:90},{text:'¥126.40',confidence:44}]){
    let reads=0;
    const b=await browser({recognize:async()=>({data:++reads===1?{text:'Y126.40'}:scan})});
    try{
      const {candidates}=await b.client.processReceiptFiles([screenshot(180,80)],{upload:false});
      assert.equal(reads,2);
      assert.equal(candidates.length,1);
      assert.equal(candidates[0].expression,'',JSON.stringify(scan));
    }finally{b.restore()}
  }
});

test('a yuan recheck skips reference IDs, ambiguous payment lines and already readable amounts',async()=>{
  const cases=[
    {lines:['订单编号 Y126.40'],wide:true,expression:''},
    {lines:['Y126.40'],wide:false,expression:''},
    {lines:['支付成功','账户 余额','Y126.40'],wide:false,expression:''},
    {lines:['支付成功','订单 编号','Y126.40'],wide:false,expression:''},
    {lines:['支付成功','Y126.40','Y127.40'],wide:false,expression:''},
    {lines:['支付金额 ¥124.40','Y126.40'],wide:false,expression:'124.40'}
  ];
  for(const {lines,wide,expression} of cases){
    let reads=0;
    const b=await browser({recognize:async()=>{
      reads++;
      return {data:{text:lines.join('\n'),blocks:[{paragraphs:[{lines:lines.map((text,index)=>({text,bbox:{
        x0:20,x1:150,y0:20+index*55,y1:55+index*55
      }}))}]}]}};
    }});
    try{
      const {candidates}=await b.client.processReceiptFiles([wide?screenshot(180,80):screenshot()],{upload:false});
      assert.equal(reads,1,lines.join(' / '));
      assert.equal(candidates[0].expression,expression);
    }finally{b.restore()}
  }
});

test('OCR failure preserves manual candidates and never creates ledger entries',async()=>{
  const b=await browser({recognize:async()=>{throw new Error('runtime error')}});try{const result=await b.client.processReceiptFiles([screenshot()],{upload:false});assert.equal(result.candidates[0].expression,'');assert.equal(result.candidates[0].confidence,0);assert.match(result.warnings.join(' '),/手动补充/);assert.equal(b.fetches.length,0)}finally{b.restore()}
});

test('cancel terminates the OCR worker, releases batch ownership, and blocks stale upload completion',async()=>{
  let started;const entered=new Promise(resolve=>{started=resolve});const b=await browser({recognize:()=>{started();return new Promise(()=>{})}});try{
    const aborter=new AbortController(),task=b.client.processReceiptFiles([screenshot()],{signal:aborter.signal,upload:false});await entered;
    await assert.rejects(b.client.processReceiptFiles([screenshot()],{upload:false}),/上一批/);aborter.abort();await assert.rejects(task,{name:'AbortError'});assert.equal(b.workers[0].terminated,true);assert.equal(b.fetches.length,0);
    await assert.rejects(b.client.processReceiptFiles(Array(21).fill(screenshot())),/最多处理20张/);
  }finally{b.restore()}
});

test('a new batch can recognize after canceled initialization without overlapping workers',async()=>{
  let finish,start,initializations=0;const started=new Promise(resolve=>{start=resolve});
  const b=await browser({createWorker:instance=>{if(++initializations>1){assert.equal(b.workers[0].terminated,true);return instance}start();return new Promise(resolve=>{finish=()=>resolve(instance)})},recognize:async()=>({data:{text:'支付金额 ¥18.00'}})});try{
    const aborter=new AbortController(),first=b.client.processReceiptFiles([screenshot()],{signal:aborter.signal,upload:false});await started;aborter.abort();await assert.rejects(first,{name:'AbortError'});
    const secondAborter=new AbortController(),second=b.client.processReceiptFiles([screenshot()],{signal:secondAborter.signal,upload:false});while(b.canvases.length<4||b.canvases.at(-1).width!==1)await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));assert.equal(b.workers.length,1);
    finish();const result=await second;assert.equal(b.workers.length,2);assert.equal(b.workers[0].terminated,true);assert.equal(result.candidates[0].expression,'18.00');
  }finally{b.restore()}
});

test('initialization errors release OCR when the library never rejects its worker promise',async()=>{
  let attempts=0;
  const b=await browser({createWorker:instance=>{
    if(++attempts!==1)return instance;
    instance.args[2].errorHandler('language data unavailable');
    return new Promise(()=>{});
  },recognize:async()=>({data:{text:'支付金额 ¥18.00'}})});
  try{
    const failed=await b.client.processReceiptFiles([screenshot()],{upload:false});
    assert.equal(failed.candidates[0].expression,'');
    assert.match(failed.warnings.join(' '),/手动补充/);
    const retried=await b.client.processReceiptFiles([screenshot()],{upload:false});
    assert.equal(retried.candidates[0].expression,'18.00');
  }finally{b.restore()}
});

test('timed-out worker initialization releases retries and terminates any late worker',async context=>{
  context.mock.timers.enable({apis:['setTimeout']});
  let attempts=0,finish,start;
  const started=new Promise(resolve=>{start=resolve});
  const b=await browser({createWorker:instance=>{
    if(++attempts!==1)return instance;
    start();return new Promise(resolve=>{finish=()=>resolve(instance)});
  },recognize:async()=>({data:{text:'支付金额 ¥18.00'}})});
  try{
    const first=b.client.processReceiptFiles([screenshot()],{upload:false});
    await started;context.mock.timers.tick(90000);
    assert.equal((await first).candidates[0].expression,'');
    assert.equal((await b.client.processReceiptFiles([screenshot()],{upload:false})).candidates[0].expression,'18.00');
    finish();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(b.workers[0].terminated,true);
    assert.notEqual(b.workers[1].terminated,true);
  }finally{b.restore()}
});

test('receipt reads batch IDs, validate storage path and origin, and suppress obsolete owners',async()=>{
  const b=await browser();try{
    const ids=Array.from({length:51},(_,index)=>'receipt-'+index),calls=[];const request=async(path,args)=>{calls.push({path,args});return path.endsWith('/storage')?{configured:true,config}:{urls:Object.fromEntries(args.body.ids.map(id=>[id,objectUrl('image')]))}};
    const urls=await b.client.loadReceiptUrls(ids,'image',{request});assert.equal(Object.keys(urls).length,51);assert.equal(calls.length,3);assert.equal(calls[1].args.body.ids.length,50);assert.equal(calls[2].args.body.ids.length,1);
    await assert.rejects(b.client.loadReceiptUrls(['receipt'],'image',{request:async path=>path.endsWith('/storage')?{configured:true,config}:{urls:{receipt:'https://other.example.com/image'}}}),/私有存储设置/);
    let current=true;await assert.rejects(b.client.loadReceiptUrls(['receipt'],'thumb',{isCurrent:()=>current,request:async()=>{current=false;return {configured:true,config}}}),{name:'AbortError'});
  }finally{b.restore()}
});

test('bundled OCR manifest includes every selectable core and both pinned language files with exact hashes',async()=>{
  const root=new URL('../public/ocr/',import.meta.url),manifest=JSON.parse(await readFile(new URL('manifest.json',root),'utf8'));
  assert.equal(manifest.engine,'tesseract.js@7.0.0');assert.equal(manifest.core,'tesseract.js-core@7.0.0');
  const names=new Set(manifest.files.map(item=>item.path));for(const language of ['eng','chi_sim'])assert.ok(names.has(`lang/${language}.traineddata.gz`));
  for(const variant of ['','-lstm','-simd','-simd-lstm','-relaxedsimd','-relaxedsimd-lstm'])for(const extension of ['wasm','wasm.js'])assert.ok(names.has(`core/tesseract-core${variant}.${extension}`));
  for(const file of manifest.files){const data=await readFile(new URL(file.path,root));assert.equal(data.byteLength,file.bytes,file.path);assert.equal(createHash('sha256').update(data).digest('hex'),file.sha256,file.path)}
});


test('configured upload or verification failure rejects without exposing image-free confirmation candidates',async()=>{
  for(const failure of ['put','verify']){
    const b=await browser({transfer:()=>({ok:failure!=='put',status:403})});try{
      const calls=[];await assert.rejects(b.client.processReceiptFiles([screenshot()],{request:async path=>{
        calls.push(path);if(path.endsWith('/storage'))return {configured:true,config};
        if(path.endsWith('/prepare'))return {receiptId:'receipt-id',uploads:Object.fromEntries(['image','thumb'].map(name=>[name,{url:objectUrl(name),headers:{}}]))};
        if(path.endsWith('/complete'))return {receipt:{ready:false}};
        throw Error(path);
      }}),error=>error.code==='receipt_upload_failed'&&/本批次尚未入账/.test(error.message));
      assert.ok(!calls.some(path=>path.includes('/entries')));if(failure==='put')assert.ok(!calls.some(path=>path.endsWith('/complete')));
    }finally{b.restore()}
  }
});

test('each stored screenshot retains its receipt even when OCR has no amount',async()=>{
  let index=0;const b=await browser({recognize:async()=>({data:{text:++index===1?'支付金额 ¥23.00':'没有金额'}})});try{
    let receipt=0;const result=await b.client.processReceiptFiles([screenshot(),screenshot()],{date:'2026-11-16',request:async path=>{
      if(path.endsWith('/storage'))return {configured:true,config};if(path.endsWith('/prepare'))return {receiptId:'stored-'+(++receipt),ready:true};throw Error(path);
    }});
    assert.equal(result.imageStatus,'stored');assert.equal(result.candidates.length,2);
    assert.deepEqual(result.candidates.map(row=>row.receiptIds),[['stored-1'],['stored-2']]);assert.equal(result.candidates[1].expression,'');
  }finally{b.restore()}
});

test('receipt failure messages identify authorization, each variant upload and verification without leaking provider errors',async()=>{
  for(const stage of ['prepare','upload-image','upload-thumb','complete']){
    let transfers=0;const b=await browser({transfer:()=>({ok:!(stage==='upload-image'&&++transfers===1||stage==='upload-thumb'&&++transfers===2),status:403})});
    try{
      const raw='https://private.example.test/secret?X-Amz-Signature=PRIVATE_TOKEN';
      await assert.rejects(b.client.processReceiptFiles([screenshot()],{request:async path=>{
        if(path.endsWith('/storage'))return {configured:true,config};
        if(path.endsWith('/prepare')){if(stage==='prepare')throw Object.assign(new Error(raw),{status:409});return {receiptId:'receipt-id',uploads:Object.fromEntries(['image','thumb'].map(name=>[name,{url:objectUrl(name),headers:{}}]))};}
        if(path.endsWith('/complete'))throw Object.assign(new Error(raw),{status:409});throw Error(path);
      }}),error=>{
        assert.equal(error.receiptStage,stage);assert.equal(error.code,'receipt_upload_failed');assert.doesNotMatch(error.message,/PRIVATE_TOKEN|private\.example|X-Amz/);
        assert.match(error.message,{prepare:/申请上传授权/, 'upload-image':/上传清晰图/, 'upload-thumb':/上传缩略图/,complete:/完整性校验/}[stage]);return true;
      });
    }finally{b.restore()}
  }
});

test('browser fetch failure advises CORS or network without claiming an exact production cause',async()=>{
  const b=await browser({transfer:()=>{throw new TypeError('Failed to fetch https://private.example.test/?signature=secret')}});try{
    await assert.rejects(b.client.processReceiptFiles([screenshot()],{request:async path=>path.endsWith('/storage')?{configured:true,config}:{receiptId:'receipt-id',uploads:{image:{url:objectUrl('image'),headers:{}}}}}),error=>{
      assert.equal(error.receiptStage,'upload-image');assert.match(error.message,/浏览器.*跨域规则.*网络/);assert.doesNotMatch(error.message,/private\.example|signature=secret/);return true;
    });
  }finally{b.restore()}
});

test('completion echoes the current pending upload ticket revision and supports an older first-attempt server',async()=>{
  for(const uploadVersion of [undefined,3]){
    const b=await browser();try{
      let completed=false;await b.client.processReceiptFiles([screenshot()],{request:async(path,args)=>{
        if(path.endsWith('/storage'))return {configured:true,config};
        if(path.endsWith('/prepare'))return {receiptId:'receipt-id',uploadVersion,uploads:Object.fromEntries(['image','thumb'].map(name=>[name,{url:objectUrl(name),headers:{}}]))};
        if(path.endsWith('/complete')){assert.deepEqual(args.body,uploadVersion===undefined?{}:{uploadVersion});completed=true;return {receipt:{ready:true}}}throw Error(path);
      }});assert.equal(completed,true);
    }finally{b.restore()}
  }
});

test('prepare 409 preserves safe server reasons instead of falsely blaming saved configuration',async()=>{
  for(const [reason,copy] of [['finance_receipt_conflict',/旧上传状态/],['finance_storage_required',/尚未配置/],['finance_storage_conflict',/设置已变化/],['finance_receipt_id_conflict',/编号发生冲突/],['finance_receipt_stale_upload',/新的重试替代/]]){
    const b=await browser();try{
      await assert.rejects(b.client.processReceiptFiles([screenshot()],{request:async path=>{
        if(path.endsWith('/storage'))return {configured:true,config};throw Object.assign(new Error('PRIVATE_SECRET signed-url'),{code:reason,status:409});
      }}),error=>{assert.equal(error.receiptReason,reason);assert.equal(error.receiptStage,'prepare');assert.match(error.message,copy);assert.doesNotMatch(error.message,/PRIVATE_SECRET|signed-url/);return true});
    }finally{b.restore()}
  }
});

test('malformed upload revisions stop before sending either image or completion',async()=>{
  for(const uploadVersion of [null,0,-1,1.5,'2',Number.MAX_SAFE_INTEGER+1]){
    const b=await browser();try{
      let completes=0;
      await assert.rejects(b.client.processReceiptFiles([screenshot()],{request:async path=>{
        if(path.endsWith('/storage'))return {configured:true,config};
        if(path.endsWith('/prepare'))return {receiptId:'receipt-id',uploadVersion,uploads:{image:{url:objectUrl('image')}}};
        completes++;throw Error(path);
      }}),error=>error.code==='receipt_upload_failed'&&error.receiptReason==='finance_receipt_stale_upload');
      assert.equal(b.fetches.length,0);assert.equal(completes,0);
    }finally{b.restore()}
  }
});

test('unknown provider reasons use safe stage fallback without exposing a reason or private text',async()=>{
  const b=await browser();try{
    await assert.rejects(b.client.processReceiptFiles([screenshot()],{request:async path=>{
      if(path.endsWith('/storage'))return {configured:true,config};
      throw Object.assign(new Error('PRIVATE_KEY https://private.example.test/?signature=secret'),{status:409,code:'PRIVATE_PROVIDER_CODE'});
    }}),error=>{assert.equal(error.receiptReason,undefined);assert.equal(error.receiptStage,'prepare');assert.match(error.message,/申请上传授权失败（409）/);assert.doesNotMatch(error.message,/PRIVATE|private\.example|signature=secret/);return true});
  }finally{b.restore()}
});

test('bill region scan omits numeric whitelist and amountConflict never falls back to pass-1 text amount',async()=>{
  const calls=[],line=(text,y0,y1)=>({text,bbox:{x0:30,x1:770,y0,y1}});
  const lines=[line('账单 全部账单',175,213),line('当前状态 支付成功',840,877),line('支付时间 2026年10月3日',900,936)];
  const b=await browser({recognize:async(blob,options)=>{
    calls.push(options);
    if(options.rectangle)return {data:{text:'-16.25\n',confidence:64}};
    return {data:{text:'账单\n当前状态 支付成功\n支付时间 2026年10月3日',blocks:[{paragraphs:[{lines}]}]}};
  }});
  try{
    await b.client.processReceiptFiles([screenshot()],{upload:false});
    assert.equal(calls[1].tessedit_char_whitelist,undefined);
    b.client.setDeviceReceiptRecognizer(async()=>({text:'支付成功\n商户名称：早餐铺\n支付时间 2026-10-08\n¥ 12.40',amountConflict:true}));
    const conflict=await b.client.processReceiptFiles([screenshot()],{upload:false,date:'2026-10-01'});
    assert.equal(conflict.candidates.length,1);
    assert.equal(conflict.candidates[0].expression,'');
    assert.equal(conflict.candidates[0].date,'2026-10-08');
    assert.equal(conflict.candidates[0].purpose,'早餐铺');
    assert.match(conflict.candidates[0].warnings.join(' '),/不一致.*手动填写/);
  }finally{b.restore()}
});

test('small amount crops misread with leading x/X enter sharpened re-read and require confirmed yuan',async()=>{
  let scans=0;
  const b=await browser({
    cropColors:[[240,242,245],[120,124,130]],
    recognize:async()=>{
      scans++;
      return {data:{text:scans===1?'x16.28':'¥16.28',confidence:88}};
    }
  });
  try{
    const {candidates}=await b.client.processReceiptFiles([screenshot(144,48)],{upload:false});
    assert.equal(scans,2);
    assert.equal(candidates[0].expression,'16.28');
  }finally{b.restore()}
});
