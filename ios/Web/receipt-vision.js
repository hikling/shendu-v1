import {setDeviceReceiptRecognizer} from '../../shendu/public/receipt-client.js';
import {parseMoneyExpression,formatFinanceMoney,RECEIPT_NON_AMOUNT_FIELD,isUnsettledReceipt} from '../../shendu/public/finance-domain.js';

const PAYMENT = /(?:支付|付款|扣款|交易|转账|收款|退款)(?:成功|完成|详情|时间)|已(?:支付|付款|扣款)|订单已完成|账单详情|微信支付|支付宝|云闪付|payment(?:successful|complete)/i;
const FAILED = /等待(?:买家)?付款|待支付|待付款|未(?:付款|支付)|(?:支付|付款|扣款|转账|交易|收款|退款)(?:失败|超时|中(?!心)|已?关闭|已?取消)|订单已?(?:关闭|取消)|已取消|处理中|payment(?:failed|pending|cancelled)/i;
const REFERENCE = /手机号|电话|尾号|卡号|账号|流水|时间|日期|编号|序号|积分|满减|已省|优惠券|代金券|抵用券|待领取|待使用|体验金|汇率|红包(?:过期|提醒|待使用|抵|立减)|我的零钱|零钱通|零钱余额|总资产|立减|服务费|小计|找零|原金额|余款|应付|待付|(?:balance|discount|subtotal|cashback|order(?:no|id)|fee|creditlimit|availablecredit|estimated|unitprice|deliveryfee|tax|tip)/i;
const EXCLUDED = value => RECEIPT_NON_AMOUNT_FIELD.test(value) || REFERENCE.test(value);
const PREFIX = /^(?:[+-]?(?:¥|[YyXx]|CNY|RMB|人民币)?[+-]?)$/i;
const LABELS = [
  [/^(?:本次)?(?:(?:实收款?|实际收款)(?:金额)?|到账金额|收款金额|收入金额)/, 'income', 4],
  [/^(?:已退金额|(?:实际|已)?退款金额|实际退款|refundamount)/i, 'refund', 4],
  [/^(?:(?:本次|订单|本单|优惠后|合计|总计)?(?:实付(?:款|价)?|实际(?:支付|付款|扣款))|amountpaid|totalpaid)(?:金额|合计)?/i, 'expense', 4],
  [/^(?:(?:本次|已)(?:支付|付款|扣款|支出|消费)(?:金额)?|(?:支付|付款|扣款|消费)金额|支出(?:金额)?(?=[:¥+人民币\d-]|$)|paymentamount|paid)/i, 'expense', 3],
  [/^(?:支付|付款|扣款|交易|转账|收款|退款)成功(?=[:¥+人民币\d-])/, '', 2],
  [/^(?:交易金额|转账金额|收支金额|(?:合计|总计)(?:金额)?|total(?:amount)?)(?!优惠|减免)/i, '', 1]
];
const CANONICAL = {expense:'实付金额',income:'实收金额',refund:'退款金额'};
const compact = value => value.normalize('NFKC').replace(/[\s\u200b\ufeff]/g,'').replace(/[−–—‑‒﹣]/g,'-');

// Vision may emit the currency, integer and smaller raised cents in separate
// observations. Use their baselines / overlap, not the order of the OCR array.
function receiptRows({lines,width,height}) {
  if (!Array.isArray(lines) || lines.length > 300 || !(width > 0 && height > 0)) return [];
  const groups = [];
  for (const part of [...lines].sort((a,b) => (a.y+a.h/2)-(b.y+b.h/2))) {
    if (!part.text?.trim() || ![part.x,part.y,part.w,part.h,part.confidence].every(Number.isFinite) ||
        part.w <= 0 || part.h <= 0) continue;
    const last = groups.at(-1);
    const overlap = last && Math.min(last.bottom,part.y+part.h)-Math.max(last.top,part.y);
    if (last && overlap >= Math.min(part.h,last.bottom-last.top)*.55) {
      last.parts.push(part);
      last.top = Math.min(last.top,part.y);
      last.bottom = Math.max(last.bottom,part.y+part.h);
    } else groups.push({parts:[part],top:part.y,bottom:part.y+part.h});
  }
  return groups.map(({parts,top,bottom}) => {
    parts.sort((a,b) => a.x-b.x);
    const text = parts.map(p => p.text.trim()).join(' ');
    const left = parts[0].x, right = Math.max(...parts.map(p => p.x+p.w));
    const confidence = Math.min(...parts.filter(p => /\d/u.test(compact(p.text))).map(p => p.confidence),1);
    return {text,value:compact(text),top,bottom,h:bottom-top,left,right,confidence};
  });
}

function numberField(value) {
  const cleaned = value.replace(/^一(?=[¥\d])/,'-').replace(/([0-9])[·。](?=\d\d$)/,'$1.');
  const match = cleaned.match(/^([+-]?)(¥|[YyXx]|CNY|RMB|人民币)?([+-]?)([\dOo〇Il|.,]+)(元(?:\(人民币\))?|CNY|RMB|人民币)?$/i);
  if (!match || (match[1] && match[3]) || !/\d/.test(match[4])) return;
  const digits = match[4].replace(/[Oo〇]/g,'0').replace(/[il|]/gi,'1');
  if (!/^(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?$/.test(digits)) return;
  const cents = parseMoneyExpression(digits.replaceAll(',',''));
  if (!cents) return;
  const sign = match[1] || match[3];
  const latinY = /^[YyXx]$/.test(match[2] || '');
  const yuan = !!match[5] || (!!match[2] && !latinY);
  return {cents,sign,yuan,decimal:/\.\d{2}$/.test(digits),latinY,
    corrected:digits !== match[4] || cleaned !== value};
}

function paymentField(value) {
  // Some checkout pages put the discount and final payment in one visual row,
  // and iOS notification banners can overlap the underlying "支付成功" line.
  value = value.replace(/^(?:优惠|立减|已省|原价|订单金额|商品金额)[^\d付]{0,12}\d[^付]{0,32}?(?=实付|实际支付)/,'');
  for (const [pattern,kind,rank] of LABELS) {
    const label = pattern.exec(value);
    if (!label) continue;
    const amount = value.slice(label[0].length).replace(/^:?(?:\((?:元|人民币|含运费)\))?:?/,'')
      .replace(/[,(;]?(?:优惠|折扣|已省|立减|满减|原价|补贴|含?手续费|含服务费|含运费|(?:账户|支付后|剩余)?余额|(?:支付|付款|扣款|交易|转账|收款|退款)成功).*$/,'');
    return {amount,kind,rank};
  }
}

function cropBox(row,{width,height}) {
  const pad = row.h*.35;
  const x = Math.max(0,Math.floor(row.left-pad)), y = Math.max(0,Math.floor(row.top-pad));
  return [x,y,Math.min(width,Math.ceil(row.right+pad))-x,Math.min(height,Math.ceil(row.bottom+pad))-y];
}

function receiptDirection(text) {
  if (/退款成功|已退款|退回金额/.test(text)) return 'refund';
  if (/收款成功|(?:^|(?:当前|交易|转账)?状态:?|你|本人)已收款|已存入零钱|已到账|转账收入|收入金额/m.test(text)) return 'income';
  if (/^(?:(?:交易状态|当前状态):?)?(?:支付|付款|扣款)成功/m.test(text)) return 'expense';
  return '';
}

// The shared parser still owns calendar, merchant, category, cents and warning
// handling. Pass only the strongest money fields to it; never pass a price
// suppressed by a balance/discount label back to its general number matcher.
export async function interpretReceipt(scan,recheck) {
  const rows = receiptRows(scan);
  if (!rows.length) return null;
  const content = rows.map(row => row.value).join('\n');
  if (FAILED.test(content) || isUnsettledReceipt(content)) return {text:''};
  const payment = PAYMENT.test(content);
  const direction = receiptDirection(content);
  const median = rows.map(row => row.h).sort((a,b) => a-b)[Math.floor((rows.length-1)/2)];
  const metadata = [], candidates = [];
  let blocked = false, explicit = 0;
  for (let i=0; i<rows.length; i++) {
    let row = rows[i];
    const field = paymentField(row.value);
    let value = field ? field.amount : row.value;
    const status = /^(?:已支付|已付款|已扣款|paid)$/i.test(row.value);
    const excluded = !field && EXCLUDED(value);
    // Skip through a detached currency marker following e.g. "账户余额".
    // Never bind a distant number from another section to an empty label.
    if (excluded || field || PREFIX.test(value)) {
      if (excluded) metadata.push(row.text);
      if (excluded && !/\d/.test(value)) value = '';
      while (PREFIX.test(value) && rows[i+1]) {
        const next = rows[i+1];
        if (next.top-row.bottom > 2.5*Math.max(next.h,row.h) ||
            (!numberField(next.value) && !PREFIX.test(next.value))) break;
        value += next.value;
        row = next;
        i++;
      }
      if (excluded) {
        if (numberField(value) || /[¥元]/.test(value)) blocked = true;
        continue;
      }
    }
    if (field && (!status || value)) explicit = Math.max(explicit,field.rank);
    const amount = numberField(value);
    if (!amount) {
      if (!field) metadata.push(row.text);
      continue;
    }
    const topLimit = scan.height * (scan.height < scan.width * 1.6 ? .85 : .65);
    const shortEdge = Math.min(scan.width, scan.height);
    const centered = Math.abs((row.left+row.right)/2-scan.width/2) < scan.width*.20;
    const prominent = payment && row.top < topLimit && row.h >= Math.max(shortEdge*.035,median*1.2) && centered;
    const isolated = rows.length === 1 && scan.width >= scan.height*1.5;
    const prevRow = rows[i-1];
    const compactCard = rows.length <= 3 && scan.height < scan.width*1.6 && row.h >= shortEdge*.035 && centered &&
      !(prevRow && EXCLUDED(prevRow.value));
    if (!field && !amount.yuan && !(amount.sign && amount.decimal) &&
        !(prominent && amount.decimal) && !((isolated || compactCard) && amount.latinY && amount.decimal)) continue;
    // A bare date or ID is not a large integer payment. Never reconstruct a
    // decimal point that neither OCR pass could see.
    if (!amount.yuan && !value.includes('.') && amount.cents >= 1000000*100) continue;
    const kind = field?.kind || direction || (amount.sign === '+' ? 'income' : 'expense');
    if ((amount.sign === '+' && kind === 'expense') || (amount.sign === '-' && kind === 'income')) {
      return {text:'',amountConflict:true};
    }
    const tiny = isolated && scan.height <= 64;
    candidates.push({amount,kind,rank:field?.rank || (prominent ? 2 : 1),row,
      retry:amount.corrected || amount.latinY || row.confidence < .45 || tiny,
      requireYuan:amount.latinY || (tiny && amount.yuan)});
  }
  const rank = Math.max(0,...candidates.map(item => item.rank));
  if (explicit > rank) return {text:metadata.concat('实付金额：').join('\n')};
  if (!candidates.length) return blocked ? {text:''} : null;
  const best = candidates.filter(item => item.rank === rank);
  const distinct = new Set(best.map(({kind,amount}) => kind+amount.cents));
  if (distinct.size > 1) return {text:'',amountConflict:true};
  const chosen = best.find(item => !item.retry) || best[0];
  const {kind,amount,row} = chosen;
  if (direction && direction !== kind) return {text:'',amountConflict:true};
  if (chosen.retry) {
    if (!recheck) return null;
    const second = await recheck(cropBox(row,scan));
    if (!second) return null;
    const checked = receiptRows(second);
    if (checked.length !== 1 || checked[0].confidence < .45) return null;
    const value = checked[0].value;
    const field = paymentField(value);
    const exact = numberField(field?.amount ?? value);
    if (!exact || exact.corrected) return null;
    const checkedKind = field?.kind || receiptDirection(value);
    if ((checkedKind && checkedKind !== kind) || exact.cents !== amount.cents ||
        (exact.sign && amount.sign && exact.sign !== amount.sign) ||
        (exact.sign === '+' && kind === 'expense') || (exact.sign === '-' && kind === 'income')) {
      return {text:'',amountConflict:true};
    }
    if (exact.latinY || (chosen.requireYuan && !exact.yuan)) return null;
  }
  metadata.push(CANONICAL[kind]+'：'+formatFinanceMoney(amount.cents));
  return {text:metadata.join('\n')};
}

export async function readDeviceReceipt(handler,file,image,{isCurrent,signal}) {
  // Keep ordinary screenshots lossless. Do not send arbitrarily large strings
  // through WebKit; oversized originals already have a bounded upload variant.
  const source = file.size <= 8*1024*1024 ? file : image.blob;
  const reader = new FileReader();
  let timer,stop,expired = false;
  try {
    const timeout = new Promise(resolve => {
      stop = () => { expired = true; resolve(null); reader.abort(); };
      timer = setTimeout(stop,20000);
      signal.addEventListener('abort',stop,{once:true});
    });
    const job = (async () => {
      const image = await new Promise((resolve,reject) => {
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onabort = reader.onerror = () => reject(new Error('无法读取截图'));
        reader.readAsDataURL(source);
      });
      const read = crop => {
        if (expired || signal.aborted || !isCurrent()) return null;
        return handler.postMessage(crop ? {image,crop} : {image});
      };
      const result = await read();
      return result && !expired && !signal.aborted && isCurrent() ? interpretReceipt(result,read) : null;
    })();
    return await Promise.race([job,timeout]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',stop);
  }
}

export function installReceiptRecognition() {
  const handler = globalThis.webkit?.messageHandlers?.shenduReceiptVision;
  if (handler?.postMessage) {
    setDeviceReceiptRecognizer((...args) => readDeviceReceipt(handler,...args));
  }
}
