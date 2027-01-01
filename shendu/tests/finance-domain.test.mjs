import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMoneyExpression,parseFinanceLines,hasPendingFinanceDraft,formatFinanceMoney,suggestFinanceCategory,financeCategoryLabel,DEFAULT_FINANCE_CATEGORIES,normalizeReceiptCurrencyAmount,parseReceiptText} from '../public/finance-domain.js';
import {normalizeFinanceDraft,financeDraftPending} from '../finance-ledger.mjs';

test('decimal calculations use exact integer cents and never evaluate code',()=>{
  for(const [expression,cents] of [['8+8+8-1',2300],['0.1+0.2',30],[' 12.50 + 6 - 0.01 ',1849],['-1+2',100],['0',0],['1＋2－0.5',250]])assert.equal(parseMoneyExpression(expression),cents,expression);
  for(const expression of ['', '+','-','1+','1--2','1++2','1*2','1/2','1.001','1.','1 2','NaN','Infinity','1e3','globalThis.x=1','alert(1)','9999999999999999'])assert.throws(()=>parseMoneyExpression(expression),undefined,expression);
  assert.equal(formatFinanceMoney(1234567),'12,345.67');assert.equal(formatFinanceMoney(-101),'-1.01');assert.equal(formatFinanceMoney(NaN),'—');
});

test('classification respects custom names, archived categories and unknown purposes',()=>{
  assert.equal(suggestFinanceCategory('早餐'), 'food');assert.equal(suggestFinanceCategory('滴滴打车'), 'transport');
  const categories=[...DEFAULT_FINANCE_CATEGORIES,{id:'custom',name:'咖啡',keywords:['星巴克'],active:true}];
  assert.equal(suggestFinanceCategory('星巴克咖啡',categories),'custom');assert.equal(suggestFinanceCategory('咖啡',categories),'custom');
  assert.equal(suggestFinanceCategory('不明用途',categories),'uncategorized');assert.equal(suggestFinanceCategory('',categories,'income'),'other-income');
  assert.equal(suggestFinanceCategory('星巴克',categories.map(category=>category.id==='custom'?{...category,active:false}:category)),'food','inactive custom rules fall back to the recognized dining merchant');
  const archived=[...categories,{id:'archived',name:'修鞋',keywords:[],active:false}];
  assert.equal(financeCategoryLabel(' 修鞋 ',archived),'待分类','preview agrees with the archived-name fallback used on save');
});

test('automatic category labels recognize meal synonyms and retain an unknown full purpose without writing',()=>{
  for(const purpose of ['吃饭','周末聚餐','部门团建','火锅','夜宵','烧烤'])assert.equal(financeCategoryLabel(purpose),'餐饮',purpose);
  const customized=DEFAULT_FINANCE_CATEGORIES.map(category=>category.id==='food'?{...category,name:'伙食',keywords:['早餐']}:category);
  assert.equal(financeCategoryLabel('聚餐',customized),'伙食','updated synonyms also apply to stored built-in overrides');
  for(const [purpose,name] of [['地铁车票','交通'],['买鞋','购物'],['水费','居住'],['体检','医疗'],['培训','学习'],['电影','娱乐'],['礼金','人情']])assert.equal(financeCategoryLabel(purpose),name);
  assert.equal(financeCategoryLabel(' 修鞋 '),'修鞋');assert.equal(financeCategoryLabel('稿酬',DEFAULT_FINANCE_CATEGORIES,'income'),'稿酬');
  assert.equal(financeCategoryLabel('工资',DEFAULT_FINANCE_CATEGORIES,'income'),'工资');assert.equal(financeCategoryLabel(''),'待填写用途');
  const categories=JSON.stringify(DEFAULT_FINANCE_CATEGORIES);financeCategoryLabel('未知用途');assert.equal(JSON.stringify(DEFAULT_FINANCE_CATEGORIES),categories);
  assert.equal(financeCategoryLabel('甲'.repeat(160)),'甲'.repeat(160));
});

test('line entry shares exact cents, preserves expressions and physical line numbers, and suggests categories',()=>{
  const parsed=parseFinanceLines('\n60 打车\r\n\t \n50 吃饭\r8 + 8 + 8 - 1 早餐\n0.1+0.2 便利店');
  assert.deepEqual(parsed.errors,[]);
  assert.deepEqual(parsed.rows,[
    {line:2,expression:'60',purpose:'打车',amountCents:6000,categoryId:'transport'},
    {line:4,expression:'50',purpose:'吃饭',amountCents:5000,categoryId:'food'},
    {line:5,expression:'8 + 8 + 8 - 1',purpose:'早餐',amountCents:2300,categoryId:'food'},
    {line:6,expression:'0.1+0.2',purpose:'便利店',amountCents:30,categoryId:'uncategorized'}
  ]);
  assert.equal(parsed.totalCents,13330);
  assert.deepEqual(parseFinanceLines(' \n\t'),{rows:[],errors:[],totalCents:0});
  assert.equal(parseFinanceLines('8 早餐\n8 早餐').rows.length,2,'identical amounts remain separate entries');
  assert.equal(parseFinanceLines('60 7号线地铁').rows[0].purpose,'7号线地铁');
});

test('everyday purposes recognize groceries, purchases and a wider range of living expenses',()=>{
  const cases={
    food:['买菜','菜市场买食材','超市买鸡蛋','买牛奶和面包','生鲜配送','公司食堂','下午茶甜品','麻辣烫'],
    shopping:['买东西','网购','买洗漱用品','换手机','牙膏纸巾','买文具','买菜刀'],
    transport:['顺风车','共享单车','汽车充电','高速费','车辆保养'],
    housing:['交网费','租房','天然气缴费','手机套餐','酒店住宿','家政保洁'],
    health:['诊所复诊','牙科补牙','疫苗接种','药品费用','配眼镜'],
    learning:['在线课程','教辅资料','考证报名费','报驾校','绘本'],
    entertainment:['演唱会','景区游玩','羽毛球场','密室逃脱','KTV'],
    social:['随礼','压岁钱','生日礼物','捐款'],
    salary:['年终奖','加班费','提成'],
    'other-income':['分红','出售闲置','租金收入','报销到账']
  };
  for(const [expected,purposes] of Object.entries(cases)){
    for(const purpose of purposes)assert.equal(suggestFinanceCategory(purpose),expected,purpose);
  }
  for(const purpose of ['便利店','修鞋','修伞','甲店','车间材料','卡套定制'])assert.equal(suggestFinanceCategory(purpose),'uncategorized',purpose);
});

test('specific purposes beat general shopping channels while custom and inactive categories retain their rules',()=>{
  for(const [purpose,expected] of [
    ['网购买菜','food'],['买东西：鸡蛋牛奶','food'],['拼多多买药','health'],
    ['买东西买药','health'],['京东买书','learning'],['淘宝买教材','learning'],
    ['网购火车票','transport'],['买东西送生日礼物','social'],['购物买日用品','shopping']
  ])assert.equal(suggestFinanceCategory(purpose),expected,purpose);
  const customized=DEFAULT_FINANCE_CATEGORIES.map(category=>({...category,keywords:category.id==='food'?['早餐']:category.keywords}));
  assert.equal(suggestFinanceCategory('网购买菜',customized),'food','new built-in words supplement previously saved built-in keyword lists');
  const custom={id:'own-groceries',name:'买菜',keywords:['有机菜篮'],active:true};
  assert.equal(suggestFinanceCategory('买菜',[...customized,custom]),custom.id,'preserve exact custom category names');
  assert.equal(suggestFinanceCategory('有机菜篮',[...customized,custom]),custom.id);
  assert.equal(suggestFinanceCategory('买菜',[...customized,{...custom,active:false}]),'food');
  assert.equal(suggestFinanceCategory('买菜',customized.map(category=>category.id==='food'?{...category,active:false}:category)),'uncategorized');
});

test('multiline preview, display labels and receipt drafts use the same expanded categorizer',()=>{
  const parsed=parseFinanceLines('25 买菜\n18 买东西\n35 京东买书');
  assert.deepEqual(parsed.errors,[]);assert.deepEqual(parsed.rows.map(row=>row.categoryId),['food','shopping','learning']);
  assert.equal(parsed.totalCents,7800);
  assert.equal(financeCategoryLabel('买菜'),'餐饮');assert.equal(financeCategoryLabel('买东西'),'购物');
  const receipt=parseReceiptText('商户名称：菜市场买菜\n支付金额 ¥25.00',{date:'2026-11-17'});
  assert.equal(receipt.length,1);assert.equal(receipt[0].categoryId,'food');assert.equal(receipt[0].purpose,'菜市场买菜');
});

test('purpose-only categories do not hide recognized built-ins during future automatic inference',()=>{
  const purposeCategories=[
    {id:'old-groceries',name:'买菜',keywords:[],active:true},
    {id:'old-purchase',name:'买东西',keywords:[],active:true},
    {id:'old-unknown',name:'修鞋',keywords:[],active:true},
    {id:'old-marketplace',name:'淘宝修鞋',keywords:[],active:true},
    {id:'old-vague',name:'买东西补伞',keywords:[],active:true},
    {id:'old-market-groceries',name:'超市买菜',keywords:[],active:true}
  ],categories=[...DEFAULT_FINANCE_CATEGORIES,...purposeCategories],original=JSON.stringify(categories);
  assert.equal(suggestFinanceCategory('买菜',categories),'food');
  assert.equal(suggestFinanceCategory('买东西',categories),'shopping');
  assert.equal(suggestFinanceCategory('买东西买药',categories),'health');
  assert.equal(suggestFinanceCategory('网购买东西买药',categories),'health');
  assert.equal(suggestFinanceCategory('超市买菜刀',categories),'shopping');
  assert.equal(suggestFinanceCategory('修鞋',categories),'old-unknown');
  assert.equal(suggestFinanceCategory('淘宝修鞋',categories),'old-marketplace','a vague platform hint cannot override the complete existing purpose');
  assert.equal(suggestFinanceCategory('买东西补伞',categories),'old-vague');
  assert.equal(suggestFinanceCategory('修鞋',categories,'income'),'old-unknown','unknown purpose is not overridden by the generic income fallback');
  assert.deepEqual(parseFinanceLines('25 买菜\n18 买东西',{categories}).rows.map(row=>row.categoryId),['food','shopping']);
  assert.equal(financeCategoryLabel('买菜',categories),'餐饮');
  assert.equal(parseReceiptText('商户名称：买菜\n支付金额 ¥25.00',{categories})[0].categoryId,'food');
  assert.equal(suggestFinanceCategory('买菜',categories.map(category=>category.id==='food'?{...category,active:false}:category)),'old-groceries');
  assert.equal(suggestFinanceCategory('买菜',categories.map(category=>category.id==='old-groceries'?{...category,keywords:['有机菜篮']}:category)),'old-groceries','explicit custom keyword rules still win');
  assert.equal(JSON.stringify(categories),original,'inference never rewrites old category objects');
});

test('screenshot noodles and colloquial purchases share broad daily recognition across input modes',()=>{
  const cases={
    food:['买面条','买点吃的','吃点东西','早餐店买油条','馄饨','公司饭团','买调料','喝豆浆','炒饭','买桶装水','买冰淇淋','瑞幸咖啡','星巴克'],
    shopping:['买东西','买点东西','购买东西','买些东西','买点小东西','日常采购','天猫买东西','在网上买点东西','去超市买点东西','买雨伞','买收纳盒','手机配件','买猫砂','买面条机','买面包机','买水果刀'],
    transport:['租车费','飞机票','轮渡船票','补胎','换机油','邮寄快递费'],
    housing:['交水电煤','暖气费','宽带续费','手机充值','住旅馆','水管维修'],
    health:['感冒药','医用棉签','挂号费','牙套','验血','康复治疗'],
    learning:['买课','教辅资料','英语课','字帖','家教补课','论文打印'],
    entertainment:['音乐节','桌游','腾讯视频会员','瑜伽','滑雪','足浴'],
    social:['乔迁红包','满月酒','慈善捐款','礼品','人情费'],
    salary:['工资到账','月薪','全勤奖','销售提成'],
    'other-income':['稿费','劳务费','报销款','政府补贴','奖学金','二手出售']
  };
  const legacy=[...DEFAULT_FINANCE_CATEGORIES,...['买面条','买东西','买点东西','买点吃的','超市买面条'].map((name,index)=>({id:`old-purpose-${index}`,name,keywords:[],active:true}))],before=JSON.stringify(legacy);
  for(const [expected,purposes] of Object.entries(cases)){
    for(const purpose of purposes){
      assert.equal(suggestFinanceCategory(purpose),expected,purpose);
      assert.equal(suggestFinanceCategory(purpose,legacy),expected,`old fallback: ${purpose}`);
      assert.equal(financeCategoryLabel(purpose,legacy),DEFAULT_FINANCE_CATEGORIES.find(category=>category.id===expected).name,purpose);
    }
  }
  const lines=parseFinanceLines('8 买面条\n30 买点东西\n4 买点吃的',{categories:legacy});
  assert.deepEqual(lines.errors,[]);assert.deepEqual(lines.rows.map(row=>row.categoryId),['food','shopping','food']);assert.equal(lines.totalCents,4200);
  const receipt=parseReceiptText('商品说明：买面条\n支付金额 ¥8.00',{categories:legacy});
  assert.equal(receipt[0].categoryId,'food');assert.equal(receipt[0].purpose,'买面条');assert.equal(receipt[0].expression,'8.00');
  for(const [purpose,expected] of [['抖音商城买面条','food'],['购买东西买退烧药','health'],['天猫买字帖','learning'],['淘宝买面条机','shopping'],['超市买面条机','shopping']])assert.equal(suggestFinanceCategory(purpose,legacy),expected,purpose);
  assert.equal(JSON.stringify(legacy),before,'expanded inference is pure and never rewrites the old category records');
});

test('OCR spacing and fullwidth glyphs affect matching only, with custom rules and unknown names preserved',()=>{
  const purposes=[['买 面 条','food'],['买　东　西','shopping'],['买点 东西','shopping'],['ＫＴＶ','entertainment'],['CT 检查','health'],['买\u200b面条','food']];
  for(const [purpose,expected] of purposes){
    const legacy=[...DEFAULT_FINANCE_CATEGORIES,{id:'old',name:purpose,keywords:[],active:true}];
    assert.equal(suggestFinanceCategory(purpose,legacy),expected,purpose);
    const parsed=parseFinanceLines(`8 ${purpose}`,{categories:legacy});assert.equal(parsed.rows[0].categoryId,expected);assert.equal(parsed.rows[0].purpose,purpose,'normalizing for inference must not alter the entered purpose');
  }
  const specific={id:'own-noodles',name:'面食',keywords:['面条'],active:true};
  assert.equal(suggestFinanceCategory('买面条',[...DEFAULT_FINANCE_CATEGORIES,specific]),specific.id,'equally specific configured custom rules win over a built-in word');
  assert.equal(suggestFinanceCategory('买面条',[...DEFAULT_FINANCE_CATEGORIES,{...specific,active:false}]),'food');
  assert.equal(suggestFinanceCategory('买面条',DEFAULT_FINANCE_CATEGORIES.map(category=>category.id==='food'?{...category,active:false}:category)),'uncategorized');
  const unknown='修补 老式 装裱';assert.equal(financeCategoryLabel(unknown),unknown);assert.equal(suggestFinanceCategory(unknown),'uncategorized');
  const old={id:'old-unknown',name:unknown,keywords:[],active:true};assert.equal(suggestFinanceCategory(unknown,[...DEFAULT_FINANCE_CATEGORIES,old]),old.id);
});

test('colloquial activities and products keep their meaning across purchasing channels',()=>{
  const cases={
    food:['下班在超市买了点菜','拎了点菜','菜场称了两斤菜','超市买一袋面','上网买了点菜','京东买手擀面','买面条','盒马鲜生','美团买菜'],
    shopping:['买东西','昨晚在超市买了几样东西','上网买东西','上网购物','上网下单','买洗衣凝珠','逛街买日常用品','山姆会员','盒马鲜生买洗衣凝珠','菜市场买了一把菜刀','超市买了点面膜','淘宝买蔬菜种子','买了一台面条机','买一个篮球'],
    transport:['叫车接送机','高铁改签','寄包裹'],
    housing:['交宽带上网费','家里的网络账单','手机宽带','开通上网流量包','手机上网费','租房押金','酒店订房'],
    health:['拼多多取药','线上问诊','血糖试纸'],
    learning:['上网课','网课会员','网购买菜谱','上辅导课'],
    entertainment:['上网','上网费','网咖上机','网吧交网费','电玩城包夜','上网看电影','游戏订阅','追番'],
    social:['同事结婚随份','给父母生活费','探亲送礼'],
    salary:['补发工资','公司发绩效奖金'],
    'other-income':['兼职结算','租金收款','理财分红','回收闲置']
  };
  const oldPurposes=['买东西','买面条','上网','昨晚在超市买了几样东西','下班在超市买了点菜']
    .map((name,index)=>({id:`old-purpose-${index}`,name,keywords:[],active:true}));
  const categories=[...DEFAULT_FINANCE_CATEGORIES,...oldPurposes];
  for(const [category,purposes] of Object.entries(cases)){
    for(const purpose of purposes)assert.equal(suggestFinanceCategory(purpose,categories),category,purpose);
  }
  for(const purpose of ['微信支付','支付宝付款','定制工牌','便利店','修鞋','稿酬']){
    assert.equal(financeCategoryLabel(purpose,categories),purpose);
  }
  const rows=parseFinanceLines('11 上网\n12 买面条\n13 买东西',{categories}).rows;
  assert.deepEqual(rows.map(row=>row.categoryId),['entertainment','food','shopping']);
  const receipt=parseReceiptText('商户名称：網咖 网 咖 上 机\n支付金额 ¥11.00',{categories});
  assert.equal(receipt[0].categoryId,'entertainment');
  const custom={id:'custom-net',name:'个人网络',keywords:['上网'],active:true};
  assert.equal(suggestFinanceCategory('上网',[...categories,custom]),custom.id);
  assert.equal(suggestFinanceCategory('上网',[...categories,{...custom,active:false}]),'entertainment');
});

test('line entry normalizes only safe fullwidth amount characters and respects current account categories',()=>{
  const categories=[...DEFAULT_FINANCE_CATEGORIES,{id:'custom',name:'咖啡',keywords:['星巴克'],active:true}];
  const parsed=parseFinanceLines('１２．５０ ＋ ６ − ０．０１　星巴克 Ａ店',{categories});
  assert.deepEqual(parsed,{rows:[{line:1,expression:'12.50 + 6 - 0.01',purpose:'星巴克 Ａ店',amountCents:1849,categoryId:'custom'}],errors:[],totalCents:1849});
  assert.equal(parseMoneyExpression(parsed.rows[0].expression),parsed.rows[0].amountCents,'normalized expression is accepted by the existing ledger API');
  assert.equal(parseFinanceLines('50 零散报酬',{kind:'income'}).rows[0].categoryId,'other-income');
  assert.equal(parseFinanceLines('50 星巴克',{categories:categories.map(item=>item.id==='custom'?{...item,active:false}:item)}).rows[0].categoryId,'food');
});

test('line errors retain valid rows and reject missing purposes, invalid arithmetic and nonpositive amounts',()=>{
  const invalid=['60','打车60','60打车','1.001 早餐','1. 早餐','1--2 早餐','1 + 早餐','1 2 早餐','1*2 早餐','1 * 2 早餐','1 / 2 早餐','1e3 早餐','globalThis.x=1 早餐','0 早餐','-1 早餐','9999999999999999 早餐','1 '+ 'a'.repeat(161)];
  const parsed=parseFinanceLines(['60 打车','',...invalid,'50 吃饭'].join('\n'));
  assert.equal(parsed.rows.length,2);assert.equal(parsed.totalCents,11000);
  assert.deepEqual(parsed.errors.map(item=>item.line),invalid.map((_,index)=>index+3));
  assert.ok(parsed.errors.every(item=>typeof item.message==='string'&&item.message));
  assert.equal(parseFinanceLines('1'.repeat(201)+' 早餐').errors.length,1);
});

test('line entry enforces text and nonempty line limits without silently truncating entries',()=>{
  const thirty=Array.from({length:30},()=> '1 早餐').join('\n\n'),accepted=parseFinanceLines(thirty);
  assert.equal(accepted.rows.length,30);assert.equal(accepted.totalCents,3000);assert.deepEqual(accepted.errors,[]);
  const overflow=parseFinanceLines(thirty+'\n\n2 打车\n3 吃饭');
  assert.equal(overflow.rows.length,30);assert.equal(overflow.totalCents,3000);assert.deepEqual(overflow.errors.map(item=>item.line),[61,62]);
  const atLimit='1 早餐'+' '.repeat(5996);assert.equal(parseFinanceLines(atLimit).rows.length,1);
  assert.deepEqual(parseFinanceLines(atLimit+' ').rows,[]);assert.equal(parseFinanceLines(atLimit+' ').errors.length,1);
  for(const value of [null,undefined,{},1])assert.equal(parseFinanceLines(value).errors.length,1);
});

test('bounded multiline drafts preserve legacy metadata and both browser and server pending rules',()=>{
  const receipt='a585b786-6b68-4327-a8b5-660d14b57440',legacy={expression:' 8+8-1 ',purpose:' 早餐 ',categoryId:' food ',note:' 核对备注 ',receiptIds:[receipt,receipt,'invalid']};
  assert.deepEqual(normalizeFinanceDraft(legacy),{text:'',expression:'8+8-1',purpose:'早餐',categoryId:'food',note:'核对备注',receiptIds:[receipt]});
  const text='\n60 打车\n50 吃饭\n',draft=normalizeFinanceDraft({...legacy,text});
  assert.equal(draft.text,text);assert.equal(draft.note,'核对备注');assert.deepEqual(draft.receiptIds,[receipt]);
  assert.equal(normalizeFinanceDraft({text:'x'.repeat(6001)}).text.length,6000);
  for(const pending of [hasPendingFinanceDraft,financeDraftPending]){
    assert.equal(pending({text}),true);assert.equal(pending({text:'尚未填写金额'}),true);
    for(const key of ['expression','purpose','note'])assert.equal(pending({[key]:'旧草稿'}),true);
    assert.equal(pending({receiptIds:[receipt]}),true);
    for(const empty of [null,{},{text:' \n\t',categoryId:'food'}])assert.equal(pending(empty),false);
  }
});

test('receipt OCR produces editable drafts with warnings, excludes balances and keeps repeated amounts',()=>{
  const drafts=parseReceiptText('商户名称：早餐铺\n支付金额 ¥23.00\n2026年11月15日\n账户余额 ¥500.00',{date:'2026-11-15'});
  assert.equal(drafts.length,1);assert.equal(drafts[0].expression,'23.00');assert.equal(drafts[0].categoryId,'food');assert.equal(drafts[0].date,'2026-11-15');assert.ok(drafts[0].warnings.length);
  const list=parseReceiptText('¥8.00 早餐\n¥8.00 早餐\n余额 ¥200.00',{date:'2026-11-15'});assert.equal(list.length,2);
  assert.deepEqual(parseReceiptText('早餐8.50元\n商店￥38').map(item=>item.expression),['8.50','38.00']);
  assert.deepEqual(parseReceiptText('没有金额的文字'),[]);
  const refund=parseReceiptText('退款金额 ¥12.00',{date:'2026-11-15'})[0];assert.equal(refund.kind,'refund');assert.equal(refund.expression,'12.00');
});

test('receipt OCR recognizes a spaced signed amount and prefers payment date over other dates',()=>{
  const [draft]=parseReceiptText('09:59\n服务   交易 详 情\n− 6 . 78\n当前 状态 支付 成 功\n付 款 时 间 2026 年 10 月 3 日 07:00:19\n商品 早餐铺-订单编号 123456789012345\n商户单号 981234567890123\n2\n商品日期 2026-10-02');
  assert.equal(draft.expression,'6.78');assert.equal(draft.kind,'expense');assert.equal(draft.date,'2026-10-03');
  assert.equal(draft.purpose,'早餐铺');assert.equal(draft.categoryId,'food');
});

test('a dedicated amount read replaces the whole-page guess but yields to explicit actual payment',()=>{
  const detail='账单 全部账单\n-10.90\n当前状态 支付成功\n支付时间 2026-10-03 11:00:01\n订单编号 9831234567890367';
  const matches=parseReceiptText(detail,{primaryAmount:'− 10.96'});
  assert.equal(matches.length,1);assert.equal(matches[0].expression,'10.96');
  assert.equal(parseReceiptText(detail+'\n实付金额 ￥ 9.99\n合计金额 ¥18.00',{primaryAmount:'-10.96'})[0].expression,'9.99');
  assert.equal(parseReceiptText('当前状态 支付失败\n-10.96',{primaryAmount:'-10.96'}).length,0);
  assert.equal(parseReceiptText('账单',{primaryAmount:'10.96'}).length,0);
  assert.ok(parseReceiptText('一 12.30',{date:'2026-10-03'})[0].warnings.some(value=>value.includes('核对预填日期')));
});

test('receipt OCR ignores order numbers, dates and non-payment money fields',()=>{
  assert.deepEqual(parseReceiptText('14:57\n交易时间 2026.11.24 10:32:07\n交易单号 -8.00\n订单编号 ¥944.00\n手续费 ¥9.00\n账户余额 ¥199.00\n商品 2026-11-24\n001'),[]);
});

test('recognizes a standalone yuan amount when the whole-page pass finds no text',()=>{
  for(const [raw,expression] of [['¥ 26.00','26.00'],['￥６１０．００','610.00'],['¥7 . 42\n','7.42'],['￥ 1,234.56','1234.56']]){
    assert.equal(normalizeReceiptCurrencyAmount(raw),'¥'+expression);
    const rows=parseReceiptText('',{primaryAmount:raw,date:'2026-10-03'});
    assert.equal(rows.length,1);
    assert.equal(rows[0].expression,expression);
    assert.equal(rows[0].kind,'expense');
    assert.equal(rows[0].date,'2026-10-03');
    assert.ok(rows[0].warnings.some(warning=>warning.includes('核对预填日期')));
  }
});

test('an isolated amount pass requires currency or a sign and cannot override the payment status',()=>{
  for(const partial of ['26.00','Y26.00','¥26.000','¥0.00','¥1,00.00','¥123456789012.00','¥12 34.56','¥26\n.00','¥26.00\n610.00','余额 ¥26.00']){
    assert.equal(normalizeReceiptCurrencyAmount(partial),'',partial);
    assert.deepEqual(parseReceiptText('',{primaryAmount:partial}),[],partial);
  }
  assert.equal(parseReceiptText('实付金额 ¥7.42',{primaryAmount:'¥26.00'})[0].expression,'7.42');
  assert.deepEqual(parseReceiptText('当前状态：待支付',{primaryAmount:'¥26.00'}),[]);
  assert.equal(parseReceiptText('支付成功',{primaryAmount:'- 12.\n34'})[0].expression,'12.34');
});

test('receipt OCR binds split payment fields and favors the actual payment over order figures',()=>{
  const text='交易详情\n商品名称：编辑本\n原价 ￥100.00\n订单金额 ￥95.00\n付款金额 CNY88.00\n实 付 金 额（元）：\n￥\n４３．２５\n优惠 ￥20.00\n交易时间 2026-10-01\n付 款 时 间\n2026 年 10 月 3 日 08:30:22\n商户简称：\n早餐铺\n交易单号\n123456789012';
  const rows=parseReceiptText(text,{primaryAmount:'¥95.00',date:'2026-10-02'});
  assert.equal(rows.length,1);assert.equal(rows[0].expression,'43.25');assert.equal(rows[0].kind,'expense');
  assert.equal(rows[0].date,'2026-10-03');assert.equal(rows[0].purpose,'早餐铺');assert.equal(rows[0].categoryId,'food');
  assert.equal(parseReceiptText('实付金额：¥43.25（优惠 ¥20.00）')[0].expression,'43.25');
  assert.equal(parseReceiptText('实付金额 -￥23.00')[0].expression,'23.00');
});

test('explicit payment labels support currency codes and compete by exact paid amount',()=>{
  const repeated=parseReceiptText('本次支付（人民币）：\n1,204.50元\n付款金额 RMB1,204.50\n合计金额 ￥1210.00',{primaryAmount:'¥1210.00'});
  assert.equal(repeated.length,1);assert.equal(repeated[0].expression,'1204.50');
  const conflicting=parseReceiptText('实付金额\n￥25.70\n实际支付金额 CNY26.70\n扣款日期：2026/10/03\n商户名称：早餐铺',{primaryAmount:'¥25.70'});
  assert.equal(conflicting.length,1);assert.equal(conflicting[0].expression,'');assert.equal(conflicting[0].confidence,0);
  assert.equal(conflicting[0].date,'2026-10-03');assert.equal(conflicting[0].purpose,'早餐铺');
  assert.ok(conflicting[0].warnings.some(warning=>warning.includes('多个不同的实付金额')));
});

test('unreadable payment fields and split non-payment fields stay out of recognized amounts',()=>{
  const fields='订单金额\n¥89.00\n优惠\n¥8.00\n账户余额\n¥515.00\n订单编号\n123456789012\n原价 ¥95.00';
  assert.deepEqual(parseReceiptText(fields),[]);
  assert.deepEqual(parseReceiptText('交易成功\n优惠金额\n￥\n5.20元'),[]);
  assert.deepEqual(parseReceiptText('交易成功\n账户余额\n人民币\n515.20元'),[]);
  assert.deepEqual(parseReceiptText('交易成功\n账户余额\n￥\n人民币\n515.20元'),[]);
  const unreadable=parseReceiptText('实付金额\n订单编号 123456789012\n'+fields,{primaryAmount:'¥89.00'});
  assert.equal(unreadable.length,1);assert.equal(unreadable[0].expression,'');
  assert.ok(unreadable[0].warnings.some(warning=>warning.includes('手动填写')));
});

test('receipt OCR keeps missing or conflicting transaction dates editable and avoids adjacent merchant metadata',()=>{
  const fields='商户名称\n商户地址 迎春路\n交易说明 购买文具\n付款金额 ¥28.00\n订单创建时间\n2026-09-30';
  const missing=parseReceiptText(fields,{date:'2026-10-03'})[0];
  assert.equal(missing.date,'2026-10-03');assert.equal(missing.purpose,'购买文具');
  assert.ok(missing.warnings.some(warning=>warning.includes('核对预填日期')));
  const conflict=parseReceiptText(fields+'\n扣款时间\n2026-10-01\n付款时间\n2026-10-02',{date:'2026-10-03'})[0];
  assert.equal(conflict.date,'2026-10-03');assert.ok(conflict.warnings.some(warning=>warning.includes('核对预填日期')));
  const invalid=parseReceiptText(fields+'\n2026-09-29\n支付时间：2026-02-30',{date:'2026-10-03'})[0];
  assert.equal(invalid.date,'2026-10-03');assert.ok(invalid.warnings.some(warning=>warning.includes('核对预填日期')));
  const dateInsteadOfMerchant=parseReceiptText('商户名称\n2026年10月6日\n实付金额 ¥32.00')[0];
  assert.equal(dateInsteadOfMerchant.date,'2026-10-06');assert.equal(dateInsteadOfMerchant.purpose,'截图识别');
});

test('split receipt amounts preserve refunds and income and reject clearly unsettled status',()=>{
  for(const status of ['交易状态：\n交易已关闭','等待买家付款','订单状态：未付款','当前状态：支付中','付款失败。','支付失败，请重新支付','交易失败','扣款失败','转账状态：转账失败']){
    assert.deepEqual(parseReceiptText(status+'\n实付金额\n¥28.00',{primaryAmount:'¥28.00'}),[],status);
  }
  const income=parseReceiptText('收款成功\n实收款金额\nCNY 64.00\n收款日期\n2026-10-08')[0];
  assert.equal(income.kind,'income');assert.equal(income.date,'2026-10-08');
  assert.equal(parseReceiptText('退款成功\n已退金额\n人民币 15.00')[0].kind,'refund');
});

test('receipt OCR excludes coupon promos, wallet balances, exchange rates and accepts comma-grouped signed primary amounts',()=>{
  for(const promo of [
    '支付成功\n京东\n你有一个1.05元满减券待领取\n领取后再邀1人变为2元满减',
    '支付成功\n到店支付立减券 -¥ 0.65\n红包过期提醒 仅剩02天\n到店支付立减红包 ¥0.65',
    '支付成功\n交易方式 余额宝\n汇率 1美元 = 6.73475人民币\n体验金 +18.00元',
    '我的零钱\n¥ 888.00',
    '总资产\n¥ 12,345.67'
  ]){
    assert.deepEqual(parseReceiptText(promo),[],promo);
  }
  const signedComma=parseReceiptText('当前状态 支付成功\n支付时间 2026年12月20日',{primaryAmount:'-1,250.00'});
  assert.equal(signedComma.length,1);
  assert.equal(signedComma[0].expression,'1250.00');
  assert.equal(signedComma[0].kind,'expense');
  assert.equal(signedComma[0].date,'2026-12-20');
});

test('receipt OCR blocks pre-checkout/product pages, expanded non-amount fields, and enforces amountConflict',()=>{
  for(const unpaid of [
    '示例蓝牙耳机\n¥ 199.00\n加入购物车\n立即购买',
    '购物车\n合计金额 ¥ 88.00\n去结算',
    '收银台\n¥ 128.00\n立即支付',
    '待付款订单\n实付金额 ¥ 45.00\n确认付款'
  ]){
    assert.deepEqual(parseReceiptText(unpaid,{primaryAmount:'¥199.00'}),[],unpaid);
  }
  const completedWithAd=parseReceiptText('支付成功\n实付金额 ¥ 32.00\n立即购买');
  assert.equal(completedWithAd.length,1);
  assert.equal(completedWithAd[0].expression,'32.00');
  for(const promo of [
    '可用额度\n¥ 20,000.00',
    '昨日收益 ¥ 12.34\n累计收益 ¥ 567.89',
    '消费券 ¥ 15.00\n配送费 ¥ 4.00\n打包费 ¥ 2.00',
    '参考价 ¥ 299.00\n划线价 ¥ 399.00\n单价 ¥ 19.90'
  ]){
    assert.deepEqual(parseReceiptText(promo),[],promo);
  }
  const conflict=parseReceiptText('支付成功\n商户名称：早餐铺\n支付时间 2026-10-08\n¥ 12.40',{date:'2026-10-01',amountConflict:true});
  assert.equal(conflict.length,1);
  assert.equal(conflict[0].expression,'');
  assert.equal(conflict[0].date,'2026-10-08');
  assert.equal(conflict[0].purpose,'早餐铺');
  assert.equal(conflict[0].confidence,0);
  assert.ok(conflict[0].warnings.some(w=>w.includes('不一致')));
});

test('explicit currency amounts support integers and 1-decimal values while rejecting bare or ID-like digits',()=>{
  for(const [raw,expected] of [['¥50','¥50.00'],['￥ 1,200','¥1200.00'],['¥12.5','¥12.50'],['￥ 0.5','¥0.50']]){
    assert.equal(normalizeReceiptCurrencyAmount(raw),expected,raw);
  }
  for(const bad of ['¥0','¥0.0','¥05','¥1234567','¥20260101','50','12.5','Y50']){
    assert.equal(normalizeReceiptCurrencyAmount(bad),'',bad);
  }
  assert.equal(parseReceiptText('消费金额：¥ 66.5')[0].expression,'66.50');
  assert.equal(parseReceiptText('交易金额 ¥ 48.00')[0].expression,'48.00');
  assert.equal(parseReceiptText('收款金额 ¥ 120.00')[0].kind,'income');
  assert.equal(parseReceiptText('交易金额 ¥ 100.00\n实付金额 ¥ 85.00')[0].expression,'85.00');
});
