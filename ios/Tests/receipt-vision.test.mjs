import test from 'node:test';
import assert from 'node:assert/strict';
import {interpretReceipt,readDeviceReceipt} from '../../shendu/iphone/web/receipt-vision.js';
import {parseReceiptText} from '../../shendu/public/finance-domain.js';
import {matchFinanceReceipts} from '../../shendu/public/finance-receipt-matching.js';

const line = (text,y,x=40,w=720,h=36,confidence=.91) => ({text,y,x,w,h,confidence});
const scan = (...items) => ({width:800,height:1600,lines:items.map((item,i) => typeof item === 'string' ? line(item,80+i*85) : item)});
const draft = async (...args) => {
  const result = await interpretReceipt(...args);
  return parseReceiptText(result?.text,{date:'2026-12-16'});
};

test('spatial order joins a split actual-paid value and keeps the transaction date and merchant',async () => {
  const page = scan(
    line('４０',498,680,62,42),line('¥',481,411,44,55),
    line('实 付 金 额',498,42,211,40),line('1,236.',476,462,211,67),
    line('支付成功',52),line('¥1,288.00',289,233,340,82),
    line('订单金额 ¥1288.00',363),line('优惠金额 ¥51.60',600),
    line('商户名称',910,40,138),line('地铁',908,600,160),
    line('支付时间',1111,40,130),line('2026年10月3日 15:23',1108,350,420),
    line('余额 ¥8200.00',1350));
  const rows = await draft(page);
  assert.equal(rows.length,1);
  const [row] = rows;
  assert.equal(row.expression,'1236.40');
  assert.equal(row.date,'2026-10-03');
  assert.equal(row.purpose,'地铁');
  assert.equal(row.categoryId,'transport');
  const matched = matchFinanceReceipts([{amountCents:123640}],{
    candidates:[{...row,receiptIds:['synthetic']}],receiptIds:['synthetic']
  });
  assert.deepEqual(matched.rows[0].receiptIds,['synthetic']);
});

test('WeChat, Alipay, transfers, order receipts, receipts in English and decimal CNY',async () => {
  for (const [items,expression,kind] of [
    [['微信支付','交易详情','− 18 . 90','当前状态：支付成功','订单号 1234567890'],'18.90','expense'],
    [['支付宝','实付金额（元）','￥',' 8 . 9 0','账户余额','¥312.08'],'8.90','expense'],
    [['消费金额：人民币 1,204.5 元','手续费 ¥5.00'],'1204.50','expense'],
    [['本次扣款 12','优惠 ¥8.88'],'12.00','expense'],
    [['转账成功','转账金额','+￥125.00','转账时间：2026-11-28'],'125.00','income'],
    [['已退金额：CNY 4.50','原交易金额 ¥24.50'],'4.50','refund'],
    [['收款成功','实际收款：￥80.00','到账时间 2026-10-12'],'80.00','income'],
    [['支付成功','订单总额 ¥55.00','优惠后实付 ￥36.20（优惠 ¥18.80）'],'36.20','expense'],
    [['已支付','订单实付款（含运费）：￥30.90','商品金额 ¥32.90'],'30.90','expense'],
    [['订单已完成','￥30.90','商品金额 ¥32.90'],'30.90','expense'],
    [['支付成功','已省￥22.50 实付￥18.80'],'18.80','expense'],
    [['付款成功 ￥18.20','支付方式 余额'],'18.20','expense'],
    [['微信支付','总计金额 ¥55.00','优惠 ¥5'],'55.00','expense'],
    [['支付成功','实付 ￥15.00 余额 ￥300.00'],'15.00','expense'],
    [['支付宝','已支付 ¥23.00（含服务费 ¥3.00）'],'23.00','expense'],
    [['支付成功','支出 ¥8.88','余额 ¥90.00'],'8.88','expense'],
    [['支付宝','实付金额 100.00元 (账户余额 15.00元)'],'100.00','expense'],
    [['收款成功 ￥715.00','到账时间：2026-10-12'],'715.00','income'],
    [['微信支付中心','账单详情','−32.10','已付款','支付时间 2026年10月4日'],'32.10','expense'],
    [['支付成功','已付款 RMB 90.00','支付金额 ￥90.00'],'90.00','expense'],
    [['退款成功','+¥17.88','已退款'],'17.88','refund'],
    [['Amount paid: CNY 42.10','Discount ¥10.00','Order ID 4567288'],'42.10','expense'],
    [['账单详情','支付成功',line('26.40',232,255,290,86),'当前状态 支付成功','余额 ￥856.99'],'26.40','expense'],
    [['示例好友 已收款',line('¥ 18.90',820,320,160,80),'转账时间 2026年12月26日 19:41:29','账单详情'],'18.90','expense'],
    [['你已收款','¥ 88.00','转账时间 2026年12月26日'],'88.00','income'],
    [['微信支付','已支付 ¥10.00 支付成功','示例商家',line('¥ 10.00',600,260,280,90)],'10.00','expense'],
    [[line('支付成功',80),line('¥ 729.35',220,220,360,90),line('示例公寓 ¥ 730.00',400),line('到店支付立减券 -¥ 0.65',480),line('红包过期提醒 仅剩02天',720),line('¥ 0.65',820,60,180,82),line('到店支付立减红包',820,280,420,40)],'729.35','expense']
  ]) {
    const rows = await draft(scan(...items));
    assert.deepEqual(rows.map(({expression,kind}) => [expression,kind]),[[expression,kind]],JSON.stringify(items));
  }
});

test('date, order, balance, coupon, phone, fees, pending, failed, and foreign currency are not expense candidates',async () => {
  for (const items of [
    ['订单编号','¥126.40'], ['账户余额','¥','800.00'], ['银行卡尾号','1234'],
    ['支付成功','优惠券','￥8.00'], ['支付成功','手续费','￥0.10'], ['抵扣金额 ¥10.50'],
    ['交易时间 2026.10.12 12:55','交易单号 192826824300','手机号 13800000000'],
    ['支付成功','订单金额 ￥98','立减 ¥12.30','余额 ¥400.00'],
    ['当前状态：交易已关闭','实付金额 ￥50.30'], ['支付失败，请重试','实付 30.00'],
    ['订单状态','待付款','应付金额 32.10','实付 32.10'], ['付款金额 $18.00'],
    ['退款中','实付金额 ￥41.20'],['实付金额：20261012'],['实付 12.345'],['无标记','188.00'],
    ['支付成功','实付金额','订单编号 42200345','原价 ¥28.00'],['支付金额 +¥15.00'],
    ['支付成功','你有一个1.05元满减券待领取'],
    ['我的零钱','¥ 888.00'],
    ['示例耳机','¥ 199.00','加入购物车','立即购买'],
    ['购物车','¥ 88.00','去结算'],
    ['可用额度','¥ 20,000.00'],
    ['消费券','¥ 15.00']
  ]) {
    const rows = await draft(scan(...items));
    assert.ok(rows.every(row => row.expression === ''),JSON.stringify(items));
  }
});

test('equally strong conflicting amounts stay manual, duplicate evidence is not duplicated',async () => {
  for (const items of [
    ['实付金额 ￥12.90','实际支付金额 ￥12.00'],
    ['退款成功','实付金额 ￥12.90','+¥3.00'],
    ['支付成功','￥1.00','-2.00'],
    ['实收金额 90.00','实付金额 90.00'],
    ['付款成功','+¥50.00'],
    ['支付成功','实收金额 ¥15.00']
  ]) {
    const result = await interpretReceipt(scan(...items));
    assert.equal(result.amountConflict,true);
    assert.equal(result.text,'');
  }
  assert.equal((await draft(scan('实付金额 ￥12.90','实际支付：12.90'))).length,1);
});

test('rechecks just the amount for lookalikes and small/low-confidence fields with no guessing',async () => {
  for (const [first,second] of [
    ['实付 ￥I2.O0','实付 ￥12.00'], ['实付 12。00','实付 12.00'],
    ['实际付款 12.0〇','实际付款 12.00'], ['Y12.00','￥12.00'], ['x12.00','¥12.00']
  ]) {
    const page = scan('支付成功',line(first,312,190,420,92),'交易时间 2026-10-10');
    const rows = await draft(page,async rect => {
      assert.ok(rect[0] > 0 && rect[1] > 200 && rect[2] < page.width && rect[3] < 250);
      return scan(second);
    });
    assert.deepEqual(rows.map(r => r.expression),['12.00'],first);
  }
  const small = {width:160,height:48,lines:[line('¥12.00',4,0,158,40,.25)]};
  assert.equal((await interpretReceipt(small,async () => scan('¥12.80'))).amountConflict,true);
  assert.equal((await interpretReceipt(small,async () => scan('+¥12.00'))).amountConflict,true);
  for(const label of ['实收金额','退款金额','收款成功']){
    const conflict=await interpretReceipt(scan('实付金额 ¥I2.00'),async()=>scan(label+' ¥12.00'));
    assert.deepEqual(conflict,{text:'',amountConflict:true});
  }
  assert.equal(await interpretReceipt(small,async () => scan('12.00')),null);
  const ambiguous = scan('交易详情',line('Y12.00',300,190,420,92));
  for (const value of ['12.00','Y12.00','￥I2.00']) {
    assert.equal(await interpretReceipt(ambiguous,async () => scan(value)),null);
  }
});

function readerFixture(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis,'FileReader');
  globalThis.FileReader = class {
    abort() { this.onabort?.(); }
    async readAsDataURL(file) {
      this.result = 'data:image/png;base64,' + Buffer.from(await file.arrayBuffer()).toString('base64');
      this.onload();
    }
  };
  t.after(() => {
    if (original) Object.defineProperty(globalThis,'FileReader',original);
    else delete globalThis.FileReader;
  });
}

test('bridge uses the original when bounded, retries only a crop, and bounds large inputs',async t => {
  readerFixture(t);
  const source = new Blob(['original']), image = {blob:new Blob(['bounded'])};
  const handler = {postMessage:async body => {
    assert.equal(atob(body.image),'original');
    if (body.crop) return scan('¥42.00');
    return scan('支付成功',line('Y42.00',315,180,440,85));
  }};
  const opts = {isCurrent:()=>true,signal:new AbortController().signal};
  const result = await readDeviceReceipt(handler,source,image,opts);
  assert.equal(parseReceiptText(result.text)[0].expression,'42.00');
  await readDeviceReceipt({postMessage:async body => {
    assert.equal(atob(body.image),'bounded');
    return null;
  }},{size:9*1024*1024},image,opts);
});

test('aborted OCR releases callers without waiting for Vision and suppresses late retries',async t => {
  readerFixture(t);
  let entered, complete, calls=0;
  const started = new Promise(resolve => { entered=resolve; });
  const aborter = new AbortController();
  const result = readDeviceReceipt({postMessage:() => {
    calls++;
    entered();
    return new Promise(resolve => { complete=resolve; });
  }},new Blob(['synthetic']),{}, {isCurrent:()=>true,signal:aborter.signal});
  await started;
  aborter.abort();
  assert.equal(await result,null);
  complete(scan('支付成功',line('Y42.00',315,180,440,85)));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await draft(scan('支付成功',line('¥4.60',920,260,280,90)))).map(r=>r.expression).join(''),'4.60');
  const cropped={width:1206,height:1255,lines:[line('支付成功',120,460,280,50),line('示例商户',680,450,300,45),line('4.60',920,420,360,100)]};
  assert.deepEqual((await draft(cropped)).map(r=>[r.expression,r.kind]),[['4.60','expense']]);
  const partialCard={width:1000,height:800,lines:[line('示例咖啡店',220,360,280,45),line('Y19.90',360,330,340,86)]};
  assert.deepEqual((await draft(partialCard,async () => scan('¥19.90'))).map(r=>[r.expression,r.kind]),[['19.90','expense']]);
  assert.equal(await interpretReceipt(partialCard,async () => scan('19.90')),null);
  assert.equal(calls,1);
});
