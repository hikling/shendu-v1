import {RECEIPT_NON_AMOUNT_FIELD,isUnsettledReceipt,normalizeReceiptCurrencyAmount,parseReceiptText} from './finance-domain.js?v=1.1.21-ocr2';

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
const yuanLookalike=text=>/^[YyXx]/.test(text)?normalizeReceiptCurrencyAmount(text.replace(/^[YyXx]/,'¥')):'';
const PAYMENT_CUE=/(?:支付|付款|扣款|收款|转账|退款|交易|账单|实付|待付|微信支付|支付宝)/;

function strictHeroAmount(value,allowDashKanji=false){
  let cleaned=amountCropText(value||'').replace(/[−–—‑‒﹣]/g,'-').replace(/[ \t]+/g,'');
  if(allowDashKanji)cleaned=cleaned.replace(/^一(?=\d+(?:,\d{3})*\.\d{2}$)/,'-');
  const currency=normalizeReceiptCurrencyAmount(cleaned);
  if(currency)return currency;
  if(/^[-+](?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})\.\d{2}$/.test(cleaned)&&/[1-9]/.test(cleaned))return cleaned;
  return '';
}

function medianByte(values){
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted[sorted.length>>1]||0;
}

function inspectReceiptCanvas(bitmap){
  const ow=bitmap.width||bitmap.naturalWidth,oh=bitmap.height||bitmap.naturalHeight;
  if(ow<200||oh<=120)return null;
  const sw=240,sh=Math.max(1,Math.round(oh*sw/ow));
  const canvas=document.createElement('canvas');
  canvas.width=sw;canvas.height=sh;
  try{
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx||typeof ctx.getImageData!=='function')return null;
    ctx.drawImage(bitmap,0,0,sw,sh);
    const data=ctx.getImageData(0,0,sw,sh).data;
    const rowBg=new Array(sh),rowMinX=new Int32Array(sh).fill(-1),rowMaxX=new Int32Array(sh).fill(-1);
    const rowCount=new Int32Array(sh),rowEdgeSpread=new Float32Array(sh);
    const eL0=2,eL1=Math.max(4,Math.floor(sw*.08)),eR0=Math.min(sw-4,Math.floor(sw*.92)),eR1=sw-2;
    const xStart=Math.floor(sw*.1),xEnd=Math.ceil(sw*.9);
    for(let y=0;y<sh;y++){
      const rs=[],gs=[],bs=[];
      for(let x=eL0;x<eL1;x++){const o=(y*sw+x)*4;rs.push(data[o]);gs.push(data[o+1]);bs.push(data[o+2])}
      for(let x=eR0;x<eR1;x++){const o=(y*sw+x)*4;rs.push(data[o]);gs.push(data[o+1]);bs.push(data[o+2])}
      const br=medianByte(rs),bg=medianByte(gs),bb=medianByte(bs);
      rowBg[y]=[br,bg,bb];
      let spread=0;
      for(let i=0;i<rs.length;i++)spread+=Math.abs(rs[i]-br)+Math.abs(gs[i]-bg)+Math.abs(bs[i]-bb);
      rowEdgeSpread[y]=spread/Math.max(1,rs.length);
      let cnt=0,mn=sw,mx=-1;
      for(let x=xStart;x<xEnd;x++){
        const o=(y*sw+x)*4;
        if(Math.abs(data[o]-br)+Math.abs(data[o+1]-bg)+Math.abs(data[o+2]-bb)>75){cnt++;if(x<mn)mn=x;if(x>mx)mx=x}
      }
      rowCount[y]=cnt;rowMinX[y]=mn;rowMaxX[y]=mx;
    }
    const upperStart=Math.floor(sh*.1),upperEnd=Math.min(sh,Math.ceil(sh*.45));
    const upperLumas=[],upperSpreads=[];
    for(let y=upperStart;y<upperEnd;y++){
      const [br,bg,bb]=rowBg[y];
      upperLumas.push((77*br+150*bg+29*bb)>>8);
      upperSpreads.push(rowEdgeSpread[y]);
    }
    const upperBgLuma=medianByte(upperLumas);
    const upperUniform=upperSpreads.length>0&&medianByte(upperSpreads)<28;
    const yMin=Math.floor(sh*.06),yMax=Math.min(sh,Math.ceil(sh*(oh<ow*1.6?.88:.62)));
    const bands=[],scale=ow/sw;
    let inBand=false,y0=0;
    const shortEdge=Math.min(ow,oh);
    for(let y=yMin;y<=yMax;y++){
      const active=y<yMax&&rowCount[y]>=3;
      if(active&&!inBand){inBand=true;y0=y}
      else if(!active&&inBand){
        inBand=false;
        const bh=y-y0;
        let x0=sw,x1=-1,spreadSum=0,fgPix=0,uxSum=0,uySum=0,uzSum=0;
        for(let yy=y0;yy<y;yy++){
          if(rowMinX[yy]>=0&&rowMinX[yy]<x0)x0=rowMinX[yy];
          if(rowMaxX[yy]>x1)x1=rowMaxX[yy];
          spreadSum+=rowEdgeSpread[yy];
          const [br,bg,bb]=rowBg[yy];
          for(let x=rowMinX[yy];x<=rowMaxX[yy];x++){
            const o=(yy*sw+x)*4;
            const dr=data[o]-br,dg=data[o+1]-bg,db=data[o+2]-bb;
            if(Math.abs(dr)+Math.abs(dg)+Math.abs(db)>75){
              fgPix++;
              const norm=Math.hypot(dr,dg,db)||1;
              uxSum+=dr/norm;uySum+=dg/norm;uzSum+=db/norm;
            }
          }
        }
        const bw=x1-x0+1,cx=(x0+x1)/(2*sw),aspect=bw/Math.max(1,bh);
        const avgSpread=spreadSum/Math.max(1,bh),colorCoherence=Math.hypot(uxSum,uySum,uzSum)/Math.max(1,fgPix);
        const fillRatio=fgPix/Math.max(1,bw*bh),bhOrig=Math.round(bh*scale);
        if(bhOrig>=shortEdge*.042&&bhOrig<=shortEdge*.16&&aspect>=1.6&&bw<=sw*.78&&cx>=.3&&cx<=.7&&avgSpread<25&&colorCoherence>=.85&&fillRatio>=.05&&fillRatio<=.72){
          bands.push({
            left:Math.max(0,Math.floor((x0-bh*.45)*scale)),
            top:Math.max(0,Math.floor((y0-bh*.3)*scale)),
            right:Math.min(ow,Math.ceil((x1+bh*.45)*scale)),
            bottom:Math.min(oh,Math.ceil((y+bh*.3)*scale)),
            bh:bhOrig,bw:Math.round(bw*scale),bg:rowBg[(y0+y)>>1]
          });
        }
      }
    }
    bands.sort((a,b)=>b.bh-a.bh);
    return {upperBgLuma,upperUniform,bands};
  }finally{canvas.width=1;canvas.height=1}
}

async function renderHeroBandCrop(bitmap,band,targetHeight=56){
  const cw=band.right-band.left,ch=band.bottom-band.top;
  if(cw<8||ch<8)return null;
  const scale=Math.min(2.5,Math.max(.4,targetHeight/Math.max(16,band.bh)));
  const width=Math.max(1,Math.round(cw*scale)),height=Math.max(1,Math.round(ch*scale)),padding=24;
  const canvas=document.createElement('canvas');
  canvas.width=width+2*padding;canvas.height=height+2*padding;
  try{
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx||typeof ctx.getImageData!=='function')return null;
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(bitmap,band.left,band.top,cw,ch,padding,padding,width,height);
    const region=ctx.getImageData(padding,padding,width,height),pixels=region.data,count=width*height;
    const [br,bg,bb]=band.bg,dists=new Float32Array(count),histogram=new Uint32Array(256);
    for(let i=0;i<count;i++){
      const o=i*4,dr=pixels[o]-br,dg=pixels[o+1]-bg,db=pixels[o+2]-bb;
      const d=Math.sqrt(dr*dr+dg*dg+db*db);
      dists[i]=d;histogram[Math.min(255,Math.round(d))]++;
    }
    const peak=contrastLevel(histogram,.99,count);
    if(peak<24)return null;
    const lo=Math.max(12,peak*.16),hi=Math.max(lo+20,peak*.78);
    for(let i=0;i<count;i++){
      const t=Math.min(1,Math.max(0,(dists[i]-lo)/(hi-lo))),gray=Math.round((1-t)*255),o=i*4;
      pixels[o]=pixels[o+1]=pixels[o+2]=gray;pixels[o+3]=255;
    }
    ctx.putImageData(region,padding,padding);
    return await toBlob(canvas,'image/png');
  }finally{canvas.width=1;canvas.height=1}
}

async function renderNormalizedPage(bitmap){
  const ow=bitmap.width||bitmap.naturalWidth,oh=bitmap.height||bitmap.naturalHeight;
  const scale=Math.min(1,960/ow);
  const width=Math.max(1,Math.round(ow*scale)),height=Math.max(1,Math.round(oh*scale));
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  try{
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx||typeof ctx.getImageData!=='function')return null;
    ctx.drawImage(bitmap,0,0,width,height);
    const region=ctx.getImageData(0,0,width,height),pixels=region.data;
    const eL0=2,eL1=Math.max(4,Math.floor(width*.06)),eR0=Math.min(width-4,Math.floor(width*.94)),eR1=width-2;
    for(let y=0;y<height;y++){
      const rs=[],gs=[],bs=[];
      for(let x=eL0;x<eL1;x+=2){const o=(y*width+x)*4;rs.push(pixels[o]);gs.push(pixels[o+1]);bs.push(pixels[o+2])}
      for(let x=eR0;x<eR1;x+=2){const o=(y*width+x)*4;rs.push(pixels[o]);gs.push(pixels[o+1]);bs.push(pixels[o+2])}
      const br=medianByte(rs),bg=medianByte(gs),bb=medianByte(bs);
      const luma=(77*br+150*bg+29*bb)>>8;
      if(luma<175){
        for(let x=0;x<width;x++){
          const o=(y*width+x)*4,dr=pixels[o]-br,dg=pixels[o+1]-bg,db=pixels[o+2]-bb;
          const d=Math.sqrt(dr*dr+dg*dg+db*db);
          const gray=Math.max(0,Math.min(255,Math.round(255-(d-18)*255/110)));
          pixels[o]=pixels[o+1]=pixels[o+2]=gray;pixels[o+3]=255;
        }
      }else{
        for(let x=0;x<width;x++){
          const o=(y*width+x)*4,gray=(77*pixels[o]+150*pixels[o+1]+29*pixels[o+2])>>8;
          pixels[o]=pixels[o+1]=pixels[o+2]=gray;pixels[o+3]=255;
        }
      }
    }
    ctx.putImageData(region,0,0);
    return {blob:await toBlob(canvas,'image/png'),scale};
  }finally{canvas.width=1;canvas.height=1}
}

function scaledLines(blocks,factor=1){
  return receiptLines(blocks).map(line=>({
    text:line.text,
    confidence:line.confidence,
    bbox:{x0:line.bbox.x0*factor,y0:line.bbox.y0*factor,x1:line.bbox.x1*factor,y1:line.bbox.y1*factor}
  }));
}

function bandPrecededByNonAmount(band,lines){
  let closest=null;
  for(const line of lines){
    const b=line.bbox;
    if(b.y1>band.top+band.bh*.25||b.y1<band.top-band.bh*3.6)continue;
    if(b.x1<band.left-band.bw*.5||b.x0>band.right+band.bw*.5)continue;
    if(!closest||b.y1>closest.bbox.y1)closest=line;
  }
  return Boolean(closest&&RECEIPT_NON_AMOUNT_FIELD.test(closest.text.replace(/\s/g,'')));
}

function hasReadableHeaderAbove(band,lines){
  const limit=band?band.top+band.bh*.15:Infinity;
  return lines.some(line=>line.bbox.y1<=limit&&/[\p{Script=Han}\d]{2,}/u.test(line.text.replace(/\s/g,'')));
}

const heroAmountValue=amount=>amount.replace(/^[-+¥]/,'').replace(/,/g,'');

function bandLineAmounts(band,lines,minConfidence=0){
  const values=[];
  for(const line of lines){
    const b=line.bbox;
    const overlapY=Math.min(b.y1,band.bottom)-Math.max(b.y0,band.top);
    if(overlapY<Math.min(b.y1-b.y0,band.bottom-band.top)*.4||b.x1<band.left||b.x0>band.right)continue;
    if(Number.isFinite(line.confidence)&&line.confidence<minConfidence)continue;
    const amount=strictHeroAmount(line.text,false);
    if(amount)values.push(heroAmountValue(amount));
  }
  return [...new Set(values)];
}

function pass1MatchesHeroBand(band,lines,expression){
  return bandLineAmounts(band,lines,0).includes(expression);
}

async function recoverVisualReceipt(engine,image,{text,blocks,initialParsed,isCurrent,signal}){
  const bitmap=await decode(image.blob);
  try{
    assertCurrent(isCurrent,signal);
    const info=inspectReceiptCanvas(bitmap);
    if(!info)return null;
    const pass1Lines=scaledLines(blocks,1);
    let effectiveText=text,lines=pass1Lines,parsed=initialParsed;
    const compactText=text.replace(/\s/g,'');
    const missingHeader=info.bands.length>0&&!hasReadableHeaderAbove(info.bands[0],lines);
    if(info.upperBgLuma<170&&info.upperUniform&&(missingHeader||!PAYMENT_CUE.test(compactText))){
      const normalized=await renderNormalizedPage(bitmap);
      assertCurrent(isCurrent,signal);
      if(normalized){
        const pageScan=await engine.recognize(normalized.blob,{},{blocks:true});
        assertCurrent(isCurrent,signal);
        const pageText=pageScan.data?.text||'';
        if(pageText.trim()){
          effectiveText=[pageText,text].filter(Boolean).join('\n');
          lines=[...scaledLines(pageScan.data?.blocks,1/normalized.scale),...lines];
          if(isUnsettledReceipt(effectiveText))return {text:effectiveText};
          parsed=parseReceiptText(effectiveText);
          if(parsed.length===1&&parsed[0].confidence==='medium'&&parsed[0].expression)return {text:effectiveText};
        }
      }
    }
    if(isUnsettledReceipt(effectiveText))return {text:effectiveText};
    if(!info.bands.length)return effectiveText!==text?{text:effectiveText}:null;
    if(parsed.length===1&&parsed[0].expression&&pass1MatchesHeroBand(info.bands[0],lines,parsed[0].expression)){
      return effectiveText!==text?{text:effectiveText}:null;
    }
    const hasPaymentCue=PAYMENT_CUE.test(effectiveText.replace(/\s/g,''));
    const found=[];
    for(const band of info.bands.slice(0,3)){
      if(found.length&&band.bh<found[0].bh*.85)break;
      if(bandPrecededByNonAmount(band,lines))continue;
      const cropBlob=await renderHeroBandCrop(bitmap,band,56);
      assertCurrent(isCurrent,signal);
      if(!cropBlob)continue;
      const scan=await engine.recognize(cropBlob,{tessedit_pageseg_mode:'7'});
      assertCurrent(isCurrent,signal);
      let amount=scan.data?.confidence>=55?strictHeroAmount(scan.data?.text,hasPaymentCue):'';
      if(!amount&&scan.data?.confidence>=55){
        const expected=yuanLookalike(amountCropText(scan.data?.text||''));
        if(expected){
          const largerCrop=await renderHeroBandCrop(bitmap,band,76);
          assertCurrent(isCurrent,signal);
          if(largerCrop){
            const confirm=await engine.recognize(largerCrop,{tessedit_pageseg_mode:'7'});
            assertCurrent(isCurrent,signal);
            const confirmed=normalizeReceiptCurrencyAmount(confirm.data?.text);
            if(confirm.data?.confidence>=55&&confirmed===expected)amount=confirmed;
          }
        }
      }
      if(amount){
        const sameBandPass1=bandLineAmounts(band,pass1Lines,55);
        if(sameBandPass1.some(value=>value!==heroAmountValue(amount))){
          return {text:effectiveText,amountConflict:true};
        }
        found.push({amount,bh:band.bh});
      }
    }
    if(!found.length)return effectiveText!==text?{text:effectiveText}:null;
    const distinct=new Set(found.map(item=>heroAmountValue(item.amount)));
    if(distinct.size>1)return {text:effectiveText,amountConflict:true};
    return {text:effectiveText,primaryAmount:found[0].amount};
  }finally{bitmap.close?.()}
}

async function readSmallAmount(engine,image,{text,isCurrent,signal}){
  if(image.height>64||image.width>240||image.width<image.height*1.5||image.height<12)return null;
  const original=amountCropText(text);
  if(original&&!/^[¥YyXx\d., \t]+$/.test(original))return null;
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

async function scanBillAmountRegion(engine,image,rectangle,{text,isCurrent,signal}){
  // Prefer pixel-aligned hero band detection inside the bill region without a
  // numeric whitelist so shifted layouts can never hallucinate digits.
  let aligned=null;
  if(image.width>=200&&image.height>120){
    const bitmap=await decode(image.blob);
    try{
      assertCurrent(isCurrent,signal);
      const info=inspectReceiptCanvas(bitmap);
      const yLow=rectangle.top-rectangle.height*.6,yHigh=rectangle.top+rectangle.height*1.6;
      const band=info?.bands.find(item=>{const cy=(item.top+item.bottom)/2;return cy>=yLow&&cy<=yHigh});
      if(band){
        const cropBlob=await renderHeroBandCrop(bitmap,band,56);
        assertCurrent(isCurrent,signal);
        if(cropBlob){
          const scan=await engine.recognize(cropBlob,{tessedit_pageseg_mode:'7'});
          assertCurrent(isCurrent,signal);
          const primary=scan.data?.confidence>=55?strictHeroAmount(scan.data?.text,true):'';
          aligned=primary||'';
        }
      }
    }finally{bitmap.close?.()}
  }
  if(aligned!==null){
    return aligned&&parseReceiptText(text,{primaryAmount:aligned}).some(row=>row.expression)?{text,primaryAmount:aligned}:null;
  }
  const scan=await engine.recognize(image.blob,{rectangle,tessedit_pageseg_mode:'13'});
  assertCurrent(isCurrent,signal);
  const primary=scan.data?.confidence>=55?strictHeroAmount(scan.data?.text,false):'';
  return primary&&parseReceiptText(text,{primaryAmount:primary}).some(row=>row.expression)?{text,primaryAmount:primary}:null;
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
        if(rectangle&&!isUnsettledReceipt(text)){
          const billed=await scanBillAmountRegion(engine,image,rectangle,{text,isCurrent:current,signal});
          if(billed)return billed;
        }
        const small=await readSmallAmount(engine,image,{text,isCurrent:current,signal});
        if(small)return small;
        const invalidStatus=isUnsettledReceipt(text);
        const initialParsed=invalidStatus?[]:parseReceiptText(text);
        const explicitLabeled=initialParsed.length===1&&initialParsed[0].confidence==='medium'&&Boolean(initialParsed[0].expression);
        if(!invalidStatus&&!explicitLabeled&&image.width>=200&&image.height>120){
          const visual=await recoverVisualReceipt(engine,image,{text,blocks:data?.blocks,initialParsed,isCurrent:current,signal});
          if(visual)return visual;
        }
        const retry=data&&currencyRetryRegion(data,image);
        if(!retry||initialParsed.length)return {text};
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
      const parsed=parseReceiptText(recognized.text,{date,categories,primaryAmount:recognized.primaryAmount,amountConflict:recognized.amountConflict===true});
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
