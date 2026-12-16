import {RECEIPT_NON_AMOUNT_FIELD,normalizeReceiptCurrencyAmount,parseReceiptText} from './finance-domain.js?v=1.0.0-finance-audit1';

export const RECEIPT_LIMITS=Object.freeze({files:20,fileBytes:20*1024*1024,pixels:32*1024*1024,imageBytes:2*1024*1024,thumbBytes:96*1024});
const OCR_TIMEOUT=90000;
// Installed only by the bundled app. A missing/unavailable reader keeps the
// same on-demand, local OCR path used in the browser.
let deviceRecognizer;
export function setDeviceReceiptRecognizer(recognizer){deviceRecognizer=recognizer}
let worker=null,workerPromise=null,workerGeneration=0,activeBatch=null,ocrProgress=()=>{};
const cancelled=()=>new DOMException('已取消图片处理','AbortError');
const assertCurrent=(isCurrent,signal)=>{if(signal?.aborted||!isCurrent())throw cancelled()};

function dimensions(width,height){
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||width>32000||height>32000||width*height>RECEIPT_LIMITS.pixels)throw new Error('截图尺寸过大，请裁剪或分成几张后上传');
  return {width,height};
}
export function inspectReceiptImage(buffer,type){
  const bytes=new Uint8Array(buffer),view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),ascii=(from,count)=>String.fromCharCode(...bytes.slice(from,from+count));
  if(type==='image/png'&&bytes.length>=24&&bytes[0]===137&&ascii(1,3)==='PNG'&&ascii(12,4)==='IHDR')return dimensions(view.getUint32(16),view.getUint32(20));
  if(type==='image/webp'&&bytes.length>=30&&ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP'){
    const chunk=ascii(12,4);
    if(chunk==='VP8X')return dimensions(1+bytes[24]+(bytes[25]<<8)+(bytes[26]<<16),1+bytes[27]+(bytes[28]<<8)+(bytes[29]<<16));
    if(chunk==='VP8L'&&bytes[20]===47)return dimensions(1+((bytes[21]|(bytes[22]<<8))&16383),1+(((bytes[22]>>6)|(bytes[23]<<2)|(bytes[24]<<10))&16383));
    if(chunk==='VP8 '&&bytes[23]===157&&bytes[24]===1&&bytes[25]===42)return dimensions(view.getUint16(26,true)&16383,view.getUint16(28,true)&16383);
  }
  if(type==='image/jpeg'&&bytes.length>=12&&bytes[0]===255&&bytes[1]===216){
    let offset=2;
    while(offset+4<=Math.min(bytes.length,512*1024)){
      if(bytes[offset]!==255)break;
      while(offset+1<bytes.length&&bytes[offset+1]===255)offset++;
      if(offset+2>bytes.length)break;
      const marker=bytes[offset+1];offset+=2;
      if(marker===217||marker===218)break;
      if(marker===1||marker===216||(marker>=208&&marker<=215))continue;
      if(offset+2>bytes.length)break;
      const length=view.getUint16(offset);if(length<2||offset+length>bytes.length)break;
      if(marker>=192&&marker<=207&&![196,200,204].includes(marker)&&length>=7)return dimensions(view.getUint16(offset+5),view.getUint16(offset+3));
      offset+=length;
    }
  }
  throw new Error('图片格式无法读取，请选择PNG、JPEG或WebP截图');
}
export function receiptDimensions(width,height,variant='image'){
  dimensions(width,height);
  const factor=Math.min(1,(variant==='thumb'?240:1440)/width,(variant==='thumb'?480:14000)/height,Math.sqrt((variant==='thumb'?115200:8*1024*1024)/(width*height)));
  return {width:Math.max(1,Math.floor(width*factor)),height:Math.max(1,Math.floor(height*factor))};
}
export function validateReceiptFile(file){
  if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type)||!Number.isSafeInteger(file.size)||file.size<1||file.size>RECEIPT_LIMITS.fileBytes)throw new Error('请选择20MB以内的PNG、JPEG或WebP截图');
}
const digest=async blob=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))].map(value=>value.toString(16).padStart(2,'0')).join('');

async function decode(file){
  if(typeof createImageBitmap==='function')return createImageBitmap(file);
  const url=URL.createObjectURL(file);
  try{return await new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>reject(new Error('图片解码失败，请换一张截图'));image.src=url})}finally{URL.revokeObjectURL(url)}
}
async function toBlob(canvas,type,quality){
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('无法压缩图片，请重试')),type,quality));
}
export async function compressReceipt(file,{isCurrent=()=>true,signal}={}){
  validateReceiptFile(file);const buffer=await file.arrayBuffer();assertCurrent(isCurrent,signal);inspectReceiptImage(buffer,file.type);
  const image=await decode(file);
  try{
    assertCurrent(isCurrent,signal);
    const width=image.width||image.naturalWidth,height=image.height||image.naturalHeight;dimensions(width,height);
    const result={};
    for(const name of ['image','thumb']){
      const size=receiptDimensions(width,height,name),canvas=document.createElement('canvas');canvas.width=size.width;canvas.height=size.height;
      try{
        const context=canvas.getContext('2d');if(!context)throw new Error('浏览器暂不支持图片压缩');
        context.fillStyle='#fff';context.fillRect(0,0,size.width,size.height);context.drawImage(image,0,0,size.width,size.height);
        let blob=await toBlob(canvas,'image/webp',name==='thumb'?.72:.82);
        if(!['image/webp','image/jpeg'].includes(blob.type))blob=await toBlob(canvas,'image/jpeg',name==='thumb'?.72:.82);
        if(!['image/webp','image/jpeg'].includes(blob.type))throw new Error('浏览器无法生成压缩凭证，请更换浏览器');
        if(name==='image'&&blob.size>300*1024)blob=await toBlob(canvas,blob.type,.72);
        const maximum=name==='image'?RECEIPT_LIMITS.imageBytes:RECEIPT_LIMITS.thumbBytes;
        if(blob.size>maximum)throw new Error('截图压缩后仍然过大，请裁剪或分成几张以保留清晰文字');
        assertCurrent(isCurrent,signal);result[name]={...size,blob,type:blob.type,bytes:blob.size,sha256:await digest(blob)};
      }finally{canvas.width=1;canvas.height=1}
    }
    return {...result,hash:[...new Uint8Array(await crypto.subtle.digest('SHA-256',buffer))].map(value=>value.toString(16).padStart(2,'0')).join('')};
  }finally{image.close?.()}
}

async function localWorker(isCurrent,signal){
  if(worker)return worker;
  if(workerPromise){
    const pending=workerPromise;
    if(pending.generation===workerGeneration)return pending.promise;
    // A canceled initialization may still be releasing a WASM worker.
    // Wait for its cleanup before creating the new batch's worker.
    await pending.promise.catch(()=>{});
    assertCurrent(isCurrent,signal);
    return localWorker(isCurrent,signal);
  }
  const generation=workerGeneration;
  let acceptWorker=true,startupError,timer;
  const startupFailure=new Promise((_,reject)=>{
    startupError=()=>{
      acceptWorker=false;
      reject(new Error('无法启动本地截图识别'));
    };
    timer=setTimeout(startupError,OCR_TIMEOUT);
  });
  const creating=(async()=>{
    const library=(await import('/ocr/tesseract.esm.min.js')).default;
    assertCurrent(isCurrent,signal);
    if(!acceptWorker)throw cancelled();
    const origin=location.origin;
    // Tesseract 7 reports failed language loading and initialization through
    // errorHandler without rejecting the promise returned by createWorker.
    const created=await library.createWorker(['chi_sim','eng'],1,{workerPath:origin+'/ocr/worker.min.js',corePath:origin+'/ocr/core',langPath:origin+'/ocr/lang',workerBlobURL:false,errorHandler:()=>startupError?.(),logger:message=>{if(acceptWorker&&generation===workerGeneration)ocrProgress(message)}});
    if(!acceptWorker||generation!==workerGeneration){await created.terminate();throw cancelled()}
    worker=created;return created;
  })();
  const initializing=Promise.race([creating,startupFailure]);
  const pending={generation,promise:initializing};
  workerPromise=pending;
  try{return await initializing}finally{clearTimeout(timer);startupError=null;if(workerPromise===pending)workerPromise=null}
}
function resetWorker(abortBatch){
  workerGeneration++;const prior=worker;worker=null;ocrProgress=()=>{};if(abortBatch)activeBatch?.abort();
  if(prior)Promise.resolve(prior.terminate()).catch(()=>{});
}
export function disposeReceiptWorker(){resetWorker(true)}

const receiptLines=blocks=>(blocks||[]).flatMap(block=>block.paragraphs.flatMap(paragraph=>paragraph.lines));

function contrastLevel(histogram,fraction,pixels){
  let total=0;
  for(const [level,count] of histogram.entries()){
    total+=count;
    if(total>=pixels*fraction)return level;
  }
  return 255;
}

async function sharpenAmountCrop(image,isCurrent,signal){
  const source=await decode(image.blob),canvas=document.createElement('canvas');
  try{
    assertCurrent(isCurrent,signal);
    const scale=Math.min(96/image.height,960/image.width),padding=12;
    const width=Math.round(image.width*scale),height=Math.round(image.height*scale);
    canvas.width=width+2*padding;canvas.height=height+2*padding;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx)return null;
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.imageSmoothingQuality='high';ctx.drawImage(source,padding,padding,width,height);
    const region=ctx.getImageData(padding,padding,width,height),pixels=region.data,count=width*height;
    const levels=new Uint8Array(count),histogram=new Uint32Array(256);
    for(let i=0;i<count;i++){
      const offset=i*4;
      const level=(77*pixels[offset]+150*pixels[offset+1]+29*pixels[offset+2])>>8;
      histogram[level]++;levels[i]=level;
    }
    const low=contrastLevel(histogram,.02,count),high=contrastLevel(histogram,.98,count);
    if(high-low<8)return null;
    const background=contrastLevel(histogram,.5,count),invert=background-low<high-background;
    for(let i=0;i<count;i++){
      const value=(levels[i]-low)*255/(high-low),gray=invert?255-value:value,offset=i*4;
      pixels[offset]=pixels[offset+1]=pixels[offset+2]=gray;
    }
    ctx.putImageData(region,padding,padding);
    return await toBlob(canvas,'image/png');
  }finally{source.close?.();canvas.width=1;canvas.height=1}
}

const amountCropText=text=>text.normalize('NFKC').trim();
const yuanLookalike=text=>/^[Yy]/.test(text)?normalizeReceiptCurrencyAmount(text.replace(/^[Yy]/,'¥')):'';

async function readSmallAmount(engine,image,{text,isCurrent,signal}){
  if(image.height>64||image.width>240||image.width<image.height*1.5||image.height<12)return null;
  const original=amountCropText(text);
  if(original&&!/^[¥Yy\d., \t]+$/.test(original))return null;
  const [originalDraft]=parseReceiptText(original);
  const originalAmount=originalDraft?.expression?`¥${originalDraft.expression}`:yuanLookalike(original);
  const enhanced=await sharpenAmountCrop(image,isCurrent,signal);
  assertCurrent(isCurrent,signal);
  if(!enhanced)return null;
  const scan=await engine.recognize(enhanced,{tessedit_pageseg_mode:'7'});
  assertCurrent(isCurrent,signal);
  const amount=normalizeReceiptCurrencyAmount(scan.data?.text);
  if(!(scan.data?.confidence>=60)||!amount)return null;
  // Both reads concern the same isolated line. Conflicting numbers must be
  // verified by the user rather than chosen by the OCR confidence score.
  if(originalAmount&&originalAmount!==amount)return {text:'',amountConflict:true};
  return {text,primaryAmount:amount};
}

function paymentAmountRegion(blocks,{width,height}){
  const lines=receiptLines(blocks)
    .map(line=>({text:line.text.replace(/\s/g,''),box:line.bbox})).sort((a,b)=>a.box.y0-b.box.y0);
  const heading=lines.find(line=>/交易详情|[账帐]单/.test(line.text));
  if(!heading)return null;
  const details=lines.find(line=>line.box.y0>heading.box.y1&&/^当前状态/.test(line.text));
  if(!details||!lines.some(line=>line.box.y0>=details.box.y0&&/(?:支付时间|转账时间|交易单号|转账单号)/.test(line.text)))return null;
  // A bill puts the merchant above the amount. Transaction details put the
  // amount first, including when the details are below a separate profile.
  const detailsTab=heading.text.includes('交易详情'),distance=details.box.y0-heading.box.y0;
  const top=Math.round(heading.box.y0+distance*(detailsTab?.34:.565));
  const amountHeight=Math.round(distance*(detailsTab?.22:.156));
  if(amountHeight<16||top<heading.box.y1||top+amountHeight>height)return null;
  return {top,left:Math.round(width*.245),width:Math.round(width*.565),height:amountHeight};
}

function currencyRetryRegion(data,{width,height}){
  const expectedAmount=value=>yuanLookalike(amountCropText(value));
  const cropped=width>=height*1.5&&expectedAmount(data.text||'');
  if(cropped)return {expected:cropped};
  if(!/(?:支付|付款|收款|交易详情|[账帐]单)/.test((data.text||'').replace(/\s/g,'')))return null;
  const lines=receiptLines(data.blocks).sort((a,b)=>a.bbox.y0-b.bbox.y0);
  const candidates=lines.filter(({text,bbox},index)=>
    bbox.y0<height*.55&&bbox.y1-bbox.y0>=Math.max(16,width*.035)&&expectedAmount(text)&&
    !RECEIPT_NON_AMOUNT_FIELD.test((lines[index-1]?.text||'').replace(/\s/g,'')));
  if(candidates.length!==1)return null;
  const [{text,bbox}]=candidates,padding=Math.ceil((bbox.y1-bbox.y0)*.18);
  const left=Math.max(0,bbox.x0-padding),top=Math.max(0,bbox.y0-padding);
  const regionWidth=Math.min(width,bbox.x1+padding)-left,regionHeight=Math.min(height,bbox.y1+padding)-top;
  if(regionWidth<=0||regionHeight<=0)return null;
  return {expected:expectedAmount(text),rectangle:{left,top,width:regionWidth,height:regionHeight}};
}

async function recognize(file,image,{isCurrent,signal,onProgress}){
  const generation=workerGeneration;
  const current=()=>generation===workerGeneration&&isCurrent();
  const reportProgress=message=>{if(!signal?.aborted&&current())onProgress({stage:'recognizing',message:'正在本地识别截图',progress:Number(message.progress)||0})};
  if(deviceRecognizer){
    assertCurrent(current,signal);reportProgress({progress:0});
    let result;
    try{result=await deviceRecognizer(file,image,{signal,isCurrent:current})}
    catch{assertCurrent(current,signal)}
    assertCurrent(current,signal);
    if(result)return result;
  }
  ocrProgress=reportProgress;
  let timer,abort;
  try{
    const task=(async()=>{
      const engine=await localWorker(current,signal);assertCurrent(current,signal);
      const {data}=await engine.recognize(image.blob,{},{blocks:true});
      assertCurrent(current,signal);
      const text=data?.text||'',rectangle=paymentAmountRegion(data?.blocks,image);
      try{
        if(rectangle){
          // Preserve the signed amount pass for WeChat's full-page layout.
          const scan=await engine.recognize(image.blob,{rectangle,tessedit_pageseg_mode:'13',tessedit_char_whitelist:'0123456789.-+'});
          return {text,primaryAmount:scan.data?.confidence>=45?scan.data.text:''};
        }
        const small=await readSmallAmount(engine,image,{text,isCurrent:current,signal});
        if(small)return small;
        const retry=data&&currencyRetryRegion(data,image);
        if(!retry||parseReceiptText(text).length)return {text};
        // Do not force a Latin Y to match a currency sign. Re-read the line
        // without a whitelist and require both scans to agree on the digits.
        const scan=await engine.recognize(image.blob,{tessedit_pageseg_mode:'13',...(retry.rectangle?{rectangle:retry.rectangle}:{})});
        const amount=normalizeReceiptCurrencyAmount(scan.data?.text);
        return {text,primaryAmount:scan.data?.confidence>=45&&amount===retry.expected?amount:''};
      }catch(caught){assertCurrent(current,signal);return {text}}
    })();
    const result=await Promise.race([task,new Promise((_,reject)=>{
      timer=setTimeout(()=>{resetWorker(false);reject(new Error('本地识别用时较长，可先手动填写账目'))},OCR_TIMEOUT);
      abort=()=>{resetWorker(false);reject(cancelled())};signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    })]);
    assertCurrent(current,signal);return result;
  }finally{clearTimeout(timer);if(abort)signal?.removeEventListener('abort',abort);if(ocrProgress===reportProgress)ocrProgress=()=>{}}
}

const RECEIPT_FAILURE_REASONS=Object.freeze({
  finance_storage_required:'图片存储尚未配置或已被删除，请先保存存储配置，再重新上传。',
  finance_storage_conflict:'图片存储设置已变化，请刷新网页后重新选择截图。',
  finance_receipt_id_conflict:'本次上传编号发生冲突，请重新选择截图。',
  finance_receipt_conflict:'这张截图的旧上传状态或编号发生冲突，请更新程序后重新选择截图。',
  finance_receipt_stale_upload:'这次上传已被新的重试替代，请重新选择截图。',
  version_conflict:'凭证或存储配置已更新，请重新选择截图。',
  finance_receipt_not_found:'这次上传记录已失效，请重新选择截图。',
  finance_receipt_quota:'凭证图片数量已达到上限，本次未创建上传记录。',
  finance_storage_invalid:'图片存储地址或配置未通过验证，请检查已保存的S3配置。',
  finance_receipt_invalid:'图片上传参数未通过验证，请重新选择截图。'
});

let receiptCache;
export function installReceiptCache(adapter){receiptCache=adapter}

async function uploadVariants(compressed,{request,isCurrent,signal,config}){
  let stage='prepare';
  try{
  assertCurrent(isCurrent,signal);
  const variants=Object.fromEntries(['image','thumb'].map(name=>[name,{bytes:compressed[name].bytes,type:compressed[name].type,sha256:compressed[name].sha256}]));
  const ticket=await request('/api/finance/receipts/prepare',{method:'POST',body:{id:crypto.randomUUID(),hash:compressed.hash,variants},signal},isCurrent);assertCurrent(isCurrent,signal);
  if(typeof ticket.receiptId!=='string'||!ticket.receiptId)throw new Error('凭证保存响应不完整，请重试');
  if(ticket.ready)return {id:ticket.receiptId,duplicate:ticket.duplicate===true,inUse:ticket.inUse===true};
  if(ticket.uploadVersion!==undefined&&(!Number.isSafeInteger(ticket.uploadVersion)||ticket.uploadVersion<1))throw Object.assign(new Error('上传版本无效'),{code:'finance_receipt_stale_upload'});
  for(const name of ['image','thumb']){
    stage=name==='image'?'upload-image':'upload-thumb';
    assertCurrent(isCurrent,signal);const upload=ticket.uploads?.[name],target=storageTarget(upload?.url,config);
    const transfer=new AbortController(),stop=()=>transfer.abort(),deadline=setTimeout(stop,60000);signal?.addEventListener('abort',stop,{once:true});
    try{
      const response=await fetch(target.href,{method:'PUT',headers:upload.headers,body:compressed[name].blob,mode:'cors',credentials:'omit',redirect:'error',signal:transfer.signal});
      if(!response.ok)throw Object.assign(new Error('存储服务拒绝上传'),{status:response.status});
    }catch(caught){if(signal?.aborted)throw cancelled();throw caught.name==='AbortError'?Object.assign(new Error('图片上传超时'),{receiptTimeout:true}):caught}
    finally{clearTimeout(deadline);signal?.removeEventListener('abort',stop)}
  }
  stage='complete';assertCurrent(isCurrent,signal);const completed=await request(`/api/finance/receipts/${encodeURIComponent(ticket.receiptId)}/complete`,{method:'POST',body:ticket.uploadVersion===undefined?{}:{uploadVersion:ticket.uploadVersion},signal},isCurrent);assertCurrent(isCurrent,signal);
  if(!completed?.receipt?.ready)throw new Error('图片尚未通过存储校验，请重试');
  receiptCache?.remember(ticket.receiptId,compressed.image);
  return {id:ticket.receiptId,duplicate:false};
  }catch(caught){
    assertCurrent(isCurrent,signal);
    if(caught.name==='AbortError')throw caught;
    throw Object.assign(new Error('凭证保存步骤失败'),{receiptStage:stage,receiptReason:Object.hasOwn(RECEIPT_FAILURE_REASONS,caught.code)?caught.code:undefined,status:Number.isInteger(caught.status)?caught.status:null,receiptTimeout:caught.receiptTimeout===true,cause:caught});
  }
}

function receiptFailureMessage(error){
  const stage=error.receiptStage,status=error.status,http=status?`（${status}）`:'';
  if(status===401)return '登录已失效，请重新登录后重试。';
  if(status===429)return '图片操作过于频繁，请稍候再试。';
  if(error.receiptReason)return `${stage==='prepare'?'申请上传授权失败':'凭证保存未完成'}${http}：${RECEIPT_FAILURE_REASONS[error.receiptReason]}`;
  if(error.cause?.receiptTargetMismatch)return '上传地址与已保存的图片存储配置不一致，请核对S3接口地址并刷新网页后重试。';
  if(stage==='prepare')return `申请上传授权失败${http}，请核对已保存的图片存储配置；配置修改后先保存并刷新网页。`;
  if(stage==='complete')return `图片已上传，但完整性校验未通过${http}，请检查存储兼容性；若刚修改配置，请刷新网页后重试。`;
  const label=stage==='upload-thumb'?'上传缩略图':'上传清晰图';
  if(error.receiptTimeout)return `${label}超时，请检查网络后重试。`;
  if(status)return `${label}被存储服务拒绝${http}，请检查存储桶权限、密钥和上传参数。`;
  return `${label}失败，浏览器未能完成请求。请检查存储桶跨域规则、网络连接，并在保存配置后刷新网页。`;
}

function storageTarget(raw,config){
  let target,expected;
  try{
    target=new URL(raw);expected=new URL(config.endpoint);
    if(!config.pathStyle)expected.hostname=`${config.bucket}.${expected.hostname}`;
    const parts=[...expected.pathname.split('/').filter(Boolean).map(part=>{try{return decodeURIComponent(part)}catch{return part}}),...(config.pathStyle?[config.bucket]:[]),...String(config.directory||'').split('/').filter(Boolean),'receipts'];
    const prefix='/'+parts.map(part=>encodeURIComponent(part).replace(/[!'()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase())).join('/')+'/';
    if(target.protocol!=='https:'||target.origin!==expected.origin||target.username||target.password||target.hash||!target.pathname.startsWith(prefix))throw new Error();
  }catch{throw Object.assign(new Error('图片地址与私有存储设置不一致，请重新读取设置'),{receiptTargetMismatch:true})}
  return target;
}

export async function processReceiptFiles(files,{request,isCurrent=()=>true,onProgress=()=>{},signal,categories,date,upload=true}={}){
  const list=Array.from(files||[]);if(!list.length)return {candidates:[],receiptIds:[],warnings:[]};
  if(list.length>RECEIPT_LIMITS.files)throw new Error('每次最多处理20张截图，请分批选择');
  if(activeBatch)throw new Error('上一批截图还在处理中，请稍候');list.forEach(validateReceiptFile);
  const owner=new AbortController();activeBatch=owner;const abort=()=>{owner.abort();if(activeBatch===owner)activeBatch=null};signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  const current=()=>!owner.signal.aborted&&isCurrent(),candidates=[],receiptIds=[],usedReceiptIds=new Set(),warnings=[];
  try{
    let configured=null;
    if(upload&&request){const result=await request('/api/finance/storage',{signal:owner.signal},current);assertCurrent(current,owner.signal);configured=result.configured?result.config:null;if(!configured)warnings.push('尚未配置凭证存储：本次图片不会长期保存，请先配置图片存储，再上传并确认支出。')}
    for(let index=0;index<list.length;index++){
      assertCurrent(current,owner.signal);onProgress({stage:'compressing',message:`正在压缩第${index+1}/${list.length}张截图`,index,total:list.length});
      const compressed=await compressReceipt(list[index],{isCurrent:current,signal:owner.signal});
      let recognized={},imageWarning=[];
      try{recognized=await recognize(list[index],compressed.image,{isCurrent:current,signal:owner.signal,onProgress})}
      catch(caught){assertCurrent(current,owner.signal);imageWarning.push('未能自动识别完整账目，请核对并手动补充。')}
      assertCurrent(current,owner.signal);let receiptId=null,duplicate=false;
      if(configured){
        onProgress({stage:'uploading',message:`正在保存第${index+1}/${list.length}张压缩凭证`,index,total:list.length});
        try{
          const stored=await uploadVariants(compressed,{request,isCurrent:current,signal:owner.signal,config:configured});
          receiptId=stored.id;duplicate=stored.duplicate;receiptIds.push(receiptId);
          if(stored.inUse){usedReceiptIds.add(receiptId);imageWarning.push('这张截图已用于入账。')}
          else if(duplicate)imageWarning.push('这张截图已保存过，请核对是否重复记账。');
        }
        catch(caught){assertCurrent(current,owner.signal);throw Object.assign(new Error(`第 ${index+1} 张截图未能保存，本批次尚未入账。${receiptFailureMessage(caught)}`),{code:'receipt_upload_failed',receiptStage:caught.receiptStage,receiptReason:caught.receiptReason,status:caught.status,cause:caught})}
      }
      const parsed=parseReceiptText(recognized.text,{date,categories,primaryAmount:recognized.primaryAmount});
      const amountWarning=recognized.amountConflict?'两次识别的金额不一致，请核对截图后手动填写。':'未识别到金额，请手动填写。';
      const rows=parsed.length?parsed:[{date,expression:'',purpose:'',kind:'expense',categoryId:'uncategorized',confidence:0,warnings:[amountWarning]}];
      for(const row of rows)candidates.push({...row,duplicate,receiptIds:receiptId?[receiptId]:[],warnings:[...(row.warnings||[]),...imageWarning]});
      warnings.push(...imageWarning);onProgress({stage:'processed',message:`已处理${index+1}/${list.length}张截图`,index:index+1,total:list.length});
    }
    return {candidates,receiptIds:[...new Set(receiptIds)],usedReceiptIds:[...usedReceiptIds],warnings:[...new Set(warnings)],imageStatus:configured?'stored':'not_stored'};
  }finally{signal?.removeEventListener('abort',abort);if(activeBatch===owner)activeBatch=null}
}

export async function loadReceiptUrls(ids,variant,{request,isCurrent=()=>true}={}){
  const unique=[...new Set(ids||[])];if(!unique.length)return {};
  if(receiptCache&&variant==='image')
    return receiptCache.load(unique,isCurrent,missing=>resolveReceiptUrls(missing,variant,{request,isCurrent,checksums:true}));
  return (await resolveReceiptUrls(unique,variant,{request,isCurrent})).urls;
}

export async function resolveReceiptUrls(unique,variant,{request,isCurrent,checksums=false}){
  const hashes={};
  if(!['thumb','image'].includes(variant))throw new Error('图片类型无效');const urls={};
  assertCurrent(isCurrent);const storage=await request('/api/finance/storage',{},isCurrent);assertCurrent(isCurrent);
  if(!storage.configured||!storage.config)throw new Error('尚未配置凭证图片存储');
  for(let offset=0;offset<unique.length;offset+=50){
    assertCurrent(isCurrent);const result=await request('/api/finance/receipts/read',{method:'POST',body:{ids:unique.slice(offset,offset+50),variant,...(checksums?{checksums:true}:{})}},isCurrent);assertCurrent(isCurrent);
    if(checksums)for(const id of unique)if(result.checksums?.[id])hashes[id]=result.checksums[id];
    for(const [id,raw]of Object.entries(result.urls||{}))if(unique.includes(id))urls[id]=storageTarget(raw,storage.config).href;
  }
  return {urls,hashes};
}
