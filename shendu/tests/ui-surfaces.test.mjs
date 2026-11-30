import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {installCalendarTimezoneSpoof} from './helpers/calendar-timezone.cjs';
import {verificationMinimum} from '../public/verification-policy.js';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const dom=new JSDOM('<!doctype html><body><button id="origin">打开</button><div id="surface"></div><div id="calendar"></div><div id="agenda"></div></body>',{url:'http://localhost'});
const win=dom.window;
for(const name of ['window','document','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','HTMLButtonElement','HTMLFormElement','Element','DocumentFragment','Node','NodeFilter','Event','CustomEvent','KeyboardEvent','MouseEvent','MutationObserver','getComputedStyle','FormData'])globalThis[name]=win[name];
Object.defineProperty(globalThis,'navigator',{value:win.navigator,configurable:true});
globalThis.requestAnimationFrame=callback=>setTimeout(callback,0);globalThis.cancelAnimationFrame=clearTimeout;
globalThis.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};
win.HTMLElement.prototype.scrollIntoView=function(){};
const ui=await import('../public/ui/shadcn.js');
const surface=document.getElementById('surface'),calendar=document.getElementById('calendar');
const agendaHost=document.getElementById('agenda');
const notifications=document.createElement('div');notifications.id='notifications';document.body.append(notifications);ui.initializeToasts(notifications);
const settle=()=>new Promise(resolve=>setTimeout(resolve,30));

test('review and date marks calendars display the same lunar days, festivals and solar terms',t=>{
  t.after(()=>ui.disposeUi(calendar));
  const today='2026-02-17';
  const expectLabels=selector=>{
    const day=number=>calendar.querySelector(selector(`2026-02-${number}`));
    for(const [number, label, kind] of [['15','廿八','plain'],['16','除夕','festival'],['17','春节','festival'],['18','雨水','term']]){
      const annotation=day(number).querySelector('.calendar-almanac-label');
      assert.equal(annotation.textContent,label,`visible ${label} on ${number}`);
      assert.equal(annotation.dataset.calendarAlmanac,kind);
      assert.match(day(number).getAttribute('aria-label'),new RegExp(`农历.*${label}`));
    }
  };
  ui.showVerificationCalendar(calendar,{value:'2026-02-18',month:'2026-02',minimum:today,locked:false,today,onSelect:()=>{}});
  expectLabels(date=>`[data-verify-day="${date}"]`);
  assert.equal(calendar.querySelector('[data-verify-day="2026-02-16"]').disabled,true);
  ui.disposeUi(calendar);
  const entries=[{id:'festival',kind:'countdown',date:today,title:'团圆饭'}];
  ui.showDateMarksCalendar(calendar,{agendaHost,today,entries,lunarDates:ui.dateMarkLunar,onCreate:()=>{}});
  expectLabels(date=>`button[data-day="${date}"]`);
  assert.ok(calendar.querySelector(`button[data-day="${today}"]`).closest('.date-marks-calendar-marked'));
  assert.equal(calendar.querySelector('.date-marks-calendar-agenda'),null);
  assert.match(agendaHost.textContent,/春节.*团圆饭/s);
});

test('date marks calendar displays lunar occurrences and opens an editor for the selected civil date',async t=>{
  t.after(()=>ui.disposeUi(calendar));
  const entries=[
    {id:'lunar',kind:'birthday',calendar:'lunar',date:'2000-02-05',title:'家人生日'},
    {id:'countdown',kind:'countdown',date:'2027-02-06',title:'旅行出发',note:'早班车'},
  ];
  const created=[];
  const options={agendaHost,today:'2027-02-05',entries,lunarDates:ui.dateMarkLunar,onCreate:date=>created.push(date)};
  const control=ui.showDateMarksCalendar(calendar,options);
  const day=date=>calendar.querySelector(`button[data-day="${date}"]`);
  const selected=()=>agendaHost.querySelector('#date-marks-calendar-selected time').dateTime;
  const add=agendaHost.querySelector('.date-marks-calendar-add');
  const root=calendar.querySelector('[data-slot="calendar"]');
  const next=calendar.querySelector('[aria-label="下个月"]');
  assert.equal(selected(),'2027-02-05');
  assert.equal(day('2027-02-05').getAttribute('aria-current'),'date');
  const marked=day('2027-02-06');
  assert.ok(marked.closest('.date-marks-calendar-marked'));
  assert.match(marked.getAttribute('aria-label'),/2 项记录/);
  day('2027-02-05').focus();
  await settle();
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
  await settle();
  assert.equal(document.activeElement.getAttribute('data-day'),'2027-02-06');
  assert.equal(selected(),'2027-02-05');
  marked.click();await settle();
  assert.equal(selected(),'2027-02-06');
  assert.match(agendaHost.textContent,/农历正月初一/);
  assert.deepEqual([...agendaHost.querySelectorAll('.date-marks-calendar-entries strong')].map(node=>node.textContent),['家人生日','旅行出发']);
  add.click();
  assert.deepEqual(created,['2027-02-06']);
  next.focus();next.click();await settle();
  assert.equal(calendar.querySelector('[data-slot="calendar"]'),root);
  assert.equal(document.activeElement,next);
  assert.ok(day('2027-03-01'));
  assert.equal(selected(),'2027-02-06');
  ui.showDateMarksCalendar(calendar,{...options,entries:[entries[0]]});
  assert.ok(day('2027-03-01'));
  assert.equal(document.activeElement,next);
  assert.deepEqual([...agendaHost.querySelectorAll('.date-marks-calendar-entries strong')].map(node=>node.textContent),['家人生日']);
  assert.equal(agendaHost.querySelector('.date-marks-calendar-add'),add);
  calendar.querySelector('.date-marks-calendar-today').click();await settle();
  assert.equal(selected(),'2027-02-05');
  assert.ok(day('2027-02-05'));
  control.dispose();
  assert.equal(calendar.children.length,0);
  assert.equal(agendaHost.children.length,0);
});

test('date marks calendar follows Beijing midnight until a different day is chosen',async t=>{
  t.after(()=>ui.disposeUi(calendar));
  const options={agendaHost,entries:[],lunarDates:ui.dateMarkLunar,onCreate:()=>{}};
  const show=today=>ui.showDateMarksCalendar(calendar,{...options,today});
  const selected=()=>agendaHost.querySelector('#date-marks-calendar-selected time').dateTime;
  show('2026-12-31');
  assert.equal(selected(),'2026-12-31');
  show('2027-01-01');
  assert.equal(selected(),'2027-01-01');
  assert.equal(calendar.querySelector('button[aria-current="date"]').dataset.day,'2027-01-01');
  calendar.querySelector('button[data-day="2027-01-08"]').click();await settle();
  show('2027-01-02');
  assert.equal(selected(),'2027-01-08');
  assert.equal(calendar.querySelector('button[aria-current="date"]').dataset.day,'2027-01-02');
});

test('date marks calendar shows daily review status alongside personal dates and updates the selected agenda',async t=>{
  t.after(()=>ui.disposeUi(calendar));
  const today='2026-11-30';
  const entries=[{id:'personal',kind:'countdown',date:today,title:'旅行出发'}];
  const options={agendaHost,today,entries,lunarDates:ui.dateMarkLunar,onCreate:()=>{}};
  ui.showDateMarksCalendar(calendar,{...options,reviewRecords:[
    {period:'2026-11-27',status:'draft'},
    {period:'2026-11-27',status:'verified'},
    {period:'2026-11-28',status:'completed'},
    {period:today,status:'verified'},
  ]});
  const day=date=>calendar.querySelector(`button[data-day="${date}"]`);
  const summary=()=>agendaHost.querySelector('.date-marks-calendar-review-summary');
  const draft=day('2026-11-27');
  for(const [date,status,mark,label] of [
    ['2026-11-27','draft','—','草稿'],['2026-11-28','completed','●','已完成'],[today,'verified','✓','已验证'],
  ]){
    assert.equal(day(date).dataset.reviewStatus,status);
    assert.equal(day(date).dataset.reviewMark,mark);
    assert.match(day(date).getAttribute('aria-label'),new RegExp(`每日复盘${label}`));
  }
  assert.equal(day('2026-11-29').hasAttribute('data-review-mark'),false);
  assert.ok(day(today).closest('.date-marks-calendar-marked'));
  assert.equal(day(today).getAttribute('aria-current'),'date');
  assert.equal(summary().dataset.reviewStatus,'verified');
  assert.match(agendaHost.textContent,/每日复盘\s*已验证.*旅行出发/s);
  assert.equal(calendar.querySelectorAll('.date-marks-calendar-legend li').length,4);

  draft.click();await settle();
  assert.equal(summary().dataset.reviewStatus,'draft');
  assert.equal(agendaHost.querySelector('.date-marks-calendar-empty'),null);
  ui.showDateMarksCalendar(calendar,{...options,reviewRecords:[{period:'2026-11-27',status:'verified'}]});
  assert.equal(day('2026-11-27'),draft);
  assert.equal(agendaHost.querySelector('#date-marks-calendar-selected time').dateTime,'2026-11-27');
  assert.equal(summary().dataset.reviewStatus,'verified');
  assert.equal(draft.dataset.reviewMark,'✓');
  assert.equal(day('2026-11-28').hasAttribute('data-review-mark'),false);
});

test('finance month menu browses without committing, keeps controls mounted and commits once per real change',async()=>{
  const changes=[];let alive=true;
  const control=ui.showFinanceMonthPicker(calendar,{value:'2026-11',today:'2026-11-16',isCurrent:()=>alive,onChange:month=>changes.push(month)});
  const trigger=calendar.querySelector('[aria-haspopup="menu"]'),next=calendar.querySelector('[aria-label="下个月"]');
  trigger.focus();trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));await settle();
  assert.ok(document.querySelector('.finance-period-menu'));assert.deepEqual(changes,[]);
  document.querySelector('[aria-label="下一年"]').click();await settle();assert.deepEqual(changes,[]);assert.ok(document.querySelector('[aria-label="2027年2月"]'));assert.equal(calendar.querySelector('[aria-haspopup="menu"]'),trigger);
  document.querySelector('[aria-label="2027年2月"]').click();await settle();assert.deepEqual(changes,['2027-02']);assert.equal(document.querySelector('.finance-period-menu'),null);assert.equal(document.activeElement,trigger);
  next.click();await settle();assert.deepEqual(changes,['2027-02','2027-03']);assert.equal(calendar.querySelector('[aria-label="下个月"]'),next);
  control.setValue('2026-12');assert.deepEqual(changes,['2027-02','2027-03']);next.click();await settle();assert.equal(changes.at(-1),'2027-01');
  control.setDisabled(true);next.click();assert.equal(changes.length,3);control.setDisabled(false);alive=false;next.click();trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));await settle();assert.equal(changes.length,3);assert.equal(document.querySelector('.finance-period-menu'),null);
  control.dispose();assert.equal(calendar.children.length,0);
});

test('finance month menu closes without selecting and prevents unsupported year boundaries',async()=>{
  const changes=[],control=ui.showFinanceMonthPicker(calendar,{value:'2026-11',today:'2026-11-16',onChange:value=>changes.push(value)});
  const trigger=calendar.querySelector('[aria-haspopup="menu"]'),previous=calendar.querySelector('[aria-label="上个月"]'),next=calendar.querySelector('[aria-label="下个月"]');
  const open=async()=>{trigger.focus();trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));await settle()};
  await open();document.querySelector('[aria-label="2026年11月"]').click();await settle();
  assert.deepEqual(changes,[]);assert.equal(document.querySelector('.finance-period-menu'),null);assert.equal(document.activeElement,trigger);
  await open();document.querySelector('[aria-label="上一年"]').click();await settle();
  document.querySelector('.finance-period-menu').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();
  assert.deepEqual(changes,[]);assert.equal(document.querySelector('.finance-period-menu'),null);assert.equal(document.activeElement,trigger);
  control.setValue('0001-01');assert.equal(previous.disabled,true);previous.click();assert.deepEqual(changes,[]);
  await open();assert.equal(document.querySelector('[aria-label="上一年"]').getAttribute('aria-disabled'),'true');
  control.setDisabled(true);await settle();assert.equal(document.querySelector('.finance-period-menu'),null);control.setDisabled(false);
  control.setValue('9999-12');assert.equal(next.disabled,true);next.click();assert.deepEqual(changes,[]);
  control.setValue('0000-01');assert.ok(trigger.textContent.replace(/\s/g,'').includes('9999年12月'));
  await open();document.querySelector('.finance-period-today').click();await settle();assert.deepEqual(changes,['2026-11']);
  control.dispose();
});

test('finance daily Calendar selects only the requested month and keeps dismissal, stale and disabled paths read-only',async()=>{
  let alive=true;const changes=[],control=ui.showFinanceDayPicker(calendar,{month:'2028-02',value:'2028-02-28',today:'2028-02-16',isCurrent:()=>alive,onChange:value=>changes.push(value)});
  const trigger=calendar.querySelector('button'),open=async()=>{trigger.click();await settle()};
  await open();const popup=document.querySelector('.finance-day-menu');assert.ok(popup.querySelector('[data-slot="calendar"]'));assert.deepEqual(changes,[]);
  assert.equal(popup.querySelectorAll('[data-slot="calendar"] button[data-day]').length,29);
  popup.querySelector('button[aria-label="2028-02-29"]').click();await settle();assert.deepEqual(changes,['2028-02-29']);assert.equal(document.activeElement,trigger);assert.equal(document.querySelector('.finance-day-menu'),null);
  control.setMonth('2026-11');control.setValue('2026-11-15');assert.deepEqual(changes,['2028-02-29']);assert.match(trigger.textContent,/11月15日/);
  control.setValue('2026-12-15');assert.match(trigger.textContent,/11月15日/);
  await open();document.querySelector('.finance-day-menu').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();assert.deepEqual(changes,['2028-02-29']);assert.equal(document.activeElement,trigger);
  control.setDisabled(true);await open();assert.equal(document.querySelector('.finance-day-menu'),null);control.setDisabled(false);
  alive=false;await open();assert.equal(document.querySelector('.finance-day-menu'),null);control.dispose();assert.equal(calendar.children.length,0);
});

test('real Dialog enhances opaque form fields and disposes nested roots before replacement',async()=>{
  const origin=document.getElementById('origin');origin.focus();let closed=0;
  const options={html:'<div class="modal-head"><h2>测试弹窗</h2><p>说明</p></div><form><label for="answer">回答</label><input id="answer" name="answer" value="原答案"></form>',title:'测试弹窗',description:'说明',returnFocus:origin,onClose:()=>closed++};
  ui.showDialog(surface,options);await settle();
  assert.ok(surface.querySelector('[data-slot="dialog-content"]'));
  const input=surface.querySelector('#answer');assert.ok(input.hasAttribute('data-ui-component'));assert.equal(input.dataset.slot,'input');input.value='已修改';
  assert.equal(new FormData(input.form).get('answer'),'已修改');
  ui.showDialog(surface,{...options,html:'<div class="modal-head"><h2>另一个设置</h2></div><input id="other" value="下一页">'});
  assert.equal(surface.querySelector('#answer'),null);assert.equal(surface.querySelector('#other').value,'下一页');
  ui.dismissDialog(surface);await settle();assert.equal(document.querySelector('[data-slot="dialog-content"]'),null);assert.equal(surface.childElementCount,0);assert.equal(closed,0);
});

test('verification Calendar has six weeks, preserves date-only values and does not select on browse',async()=>{
  const selections=[],months=[];
  ui.showVerificationCalendar(calendar,{value:'2026-11-14',month:'2026-11',minimum:'2026-11-11',locked:false,today:'2026-11-04',onSelect:value=>selections.push(value),onMonthChange:value=>months.push(value)});
  await settle();assert.equal(calendar.querySelectorAll('.rdp-week').length,6);assert.equal(calendar.querySelectorAll('[data-verify-day][tabindex="0"]').length,1);
  assert.equal(calendar.querySelectorAll('button.rdp-day').length,0,'day controls must not inherit the table-cell layout identity');
  assert.equal(calendar.querySelectorAll('button.rdp-day_button').length,30);
  assert.equal(calendar.querySelector('[data-verify-day="2026-11-10"]').disabled,true);
  calendar.querySelector('[data-verify-day="2026-11-14"]').click();await settle();assert.deepEqual(selections,['2026-11-14']);
  calendar.querySelector('[aria-label="下个月"]').click();await settle();assert.equal(months.at(-1),'2026-12');assert.equal(selections.length,1);
  calendar.querySelector('[data-verify-today]').click();await settle();assert.equal(selections.at(-1),'2026-11-11');
  ui.disposeUi(calendar);calendar.replaceChildren();
  ui.showVerificationCalendar(calendar,{value:'2026-10-01',month:'2026-10',minimum:'2026-11-11',locked:true,today:'2026-11-04',onSelect:()=>assert.fail('readonly selection'),onMonthChange:()=>assert.fail('readonly browse')});
  await settle();assert.ok([...calendar.querySelectorAll('[data-verify-day]')].every(button=>button.disabled));
  assert.ok(calendar.querySelector('[data-verify-day="2026-10-01"]').dataset.selectedSingle==='true');
  ui.disposeUi(calendar);calendar.replaceChildren();
});

test('verification calendar month browsing preserves navigation nodes and keyboard focus',async()=>{
  const months=[],selections=[];
  ui.showVerificationCalendar(calendar,{value:'2026-11-14',month:'2026-11',minimum:'2026-11-11',locked:false,today:'2026-11-04',onMonthChange:value=>months.push(value),onSelect:value=>selections.push(value)});
  await settle();
  const root=calendar.querySelector('[data-slot="calendar"]'),next=calendar.querySelector('[aria-label="下个月"]'),previous=calendar.querySelector('[aria-label="上个月"]');
  next.focus();next.click();await settle();
  assert.equal(months.at(-1),'2026-12');
  assert.equal(calendar.querySelector('[data-slot="calendar"]'),root);
  assert.equal(calendar.querySelector('[aria-label="下个月"]'),next);
  assert.equal(calendar.querySelector('[aria-label="上个月"]'),previous);
  assert.equal(document.activeElement,next);
  next.click();await settle();assert.equal(months.at(-1),'2027-01');assert.equal(document.activeElement,next);
  previous.focus();previous.click();await settle();assert.equal(months.at(-1),'2026-12');assert.equal(document.activeElement,previous);
  assert.deepEqual(selections,[],'month browsing never selects a date');
});

test('verification calendar retains civil dates under inconsistent timezone APIs',async()=>{
  const originalZone=process.env.TZ;process.env.TZ='Asia/Shanghai';
  try{for(const mode of ['partial-setters','local-getters','offset-only']){
    const restore=installCalendarTimezoneSpoof({mode,targetZone:'America/New_York'}),months=[],selections=[];
    try{
      ui.showVerificationCalendar(calendar,{value:'',month:'2025-09',minimum:'2025-09-10',today:'2025-09-10',locked:false,onMonthChange:value=>months.push(value),onSelect:value=>selections.push(value)});
      await settle();
      const root=calendar.querySelector('[data-slot="calendar"]'),next=calendar.querySelector('[aria-label="下个月"]'),previous=calendar.querySelector('[aria-label="上个月"]');
      assert.equal(calendar.querySelector('.rdp-month_grid').tagName,'TABLE','verification retains its ordinary DayPicker table');
      for(let index=0;index<30;index++){
        const y=2025+Math.floor((8+index)/12),m=(8+index)%12+1,month=`${y}-${String(m).padStart(2,'0')}`;
        const total=new Date(Date.UTC(y,m,0)).getUTCDate(),first=(new Date(Date.UTC(y,m-1,1)).getUTCDay()+6)%7;
        const rows=[...calendar.querySelectorAll('.rdp-week')],buttons=[...calendar.querySelectorAll('[data-verify-day]')];
        assert.deepEqual([...calendar.querySelectorAll('.rdp-weekday')].map(day=>day.textContent),[...'一二三四五六日'],`${mode} ${month}: civil weekday labels`);
        assert.equal(rows.length,6,`${mode} ${month}: exactly six weeks`);
        assert.ok(rows.every(row=>row.children.length===7),`${mode} ${month}: exactly seven dates per week`);
        assert.equal(buttons.length,total,`${mode} ${month}: one button per real day`);
        assert.equal(calendar.querySelectorAll('[data-outside="true"] button').length,0,'outside cells stay empty');
        buttons.forEach((button,day)=>{
          const value=`${month}-${String(day+1).padStart(2,'0')}`;
          assert.equal(button.dataset.verifyDay,value);assert.equal(button.dataset.day,value,'day identity ignores spoofed Intl defaults');
          assert.equal(button.querySelector('.calendar-almanac-number').textContent,String(day+1));
          assert.equal([...button.parentElement.parentElement.children].indexOf(button.parentElement),(first+day)%7,`${value}: actual weekday cell`);
          assert.equal(rows.indexOf(button.closest('.rdp-week')),Math.floor((first+day)/7),`${value}: actual week`);
        });
        if(month==='2025-09'){
          assert.equal(buttons[8].disabled,true);buttons[8].click();await settle();assert.deepEqual(selections,[]);
          assert.equal(calendar.querySelector('[data-selected-single="true"]'),null,'empty value stays empty until selection');
        }
        if(month==='2025-11'){
          const button=calendar.querySelector('[data-verify-day="2025-11-02"]');button.click();await settle();
          assert.deepEqual(selections,['2025-11-02']);assert.equal(button.dataset.selectedSingle,'true');
          assert.match(button.getAttribute('aria-label'),/星期日，已选择/);
        }
        next.focus();next.click();await settle();
        assert.equal(document.activeElement,next);assert.equal(calendar.querySelector('[data-slot="calendar"]'),root);
        assert.equal(calendar.querySelector('[aria-label="上个月"]'),previous);
        assert.ok(buttons.every(button=>!button.isConnected),'old month dates are removed');
      }
      assert.equal(months.length,30);assert.deepEqual(selections,['2025-11-02'],'month browsing never selects');
      calendar.querySelector('[data-verify-today]').click();await settle();
      assert.equal(months.at(-1),'2025-09');assert.deepEqual(selections,['2025-11-02','2025-09-10']);
      assert.equal(calendar.querySelector('[data-verify-day="2025-09-10"]').dataset.selectedSingle,'true');
    }finally{ui.disposeUi(calendar);calendar.replaceChildren();restore()}
  }}finally{if(originalZone===undefined)delete process.env.TZ;else process.env.TZ=originalZone}
});

test('verification civil dates preserve six category minima, busy guards and locked leap-day history',async()=>{
  const originalZone=process.env.TZ;process.env.TZ='Asia/Shanghai';
  try{for(const mode of ['partial-setters','local-getters']){
    const restore=installCalendarTimezoneSpoof({mode,targetZone:'America/New_York'});
    try{
      for(const type of ['daily','weekly','monthly','quarterly','yearly','decision']){
        const today='2026-11-06',minimum=verificationMinimum(type,today),selections=[],months=[];let available=false;
        ui.showVerificationCalendar(calendar,{value:'',month:minimum.slice(0,7),minimum,today,locked:false,canSelect:()=>available,onMonthChange:value=>months.push(value),onSelect:value=>selections.push(value)});
        await settle();
        assert.equal(calendar.querySelector('[data-selected-single="true"]'),null,`${type}: empty value is not selected`);
        const days=[...calendar.querySelectorAll('[data-verify-day]')],earliest=calendar.querySelector(`[data-verify-day="${minimum}"]`);
        assert.ok(earliest);assert.equal(earliest.disabled,false);
        assert.ok(days.every(day=>day.disabled===(day.dataset.verifyDay<minimum)),`${type}: exact minimum boundary`);
        assert.deepEqual(days.filter(day=>day.closest('[data-today="true"]')).map(day=>day.dataset.verifyDay),today.slice(0,7)===minimum.slice(0,7)?[today]:[],`${type}: business today is distinct from minimum`);
        earliest.click();calendar.querySelector('[data-verify-today]').click();await settle();assert.deepEqual(selections,[],`${type}: busy owner refuses selection`);
        available=true;calendar.querySelector('[data-verify-today]').click();await settle();assert.deepEqual(selections,[minimum],`${type}: minimum jump retains canonical value`);
        assert.equal(calendar.querySelector(`[data-verify-day="${minimum}"]`).dataset.selectedSingle,'true');
        ui.disposeUi(calendar);calendar.replaceChildren();
      }
      ui.showVerificationCalendar(calendar,{value:'2024-02-29',month:'2024-02',minimum:'2026-11-06',today:'2026-11-06',locked:true,onMonthChange:()=>assert.fail('locked history cannot browse'),onSelect:()=>assert.fail('locked history cannot change date')});
      await settle();
      const days=[...calendar.querySelectorAll('[data-verify-day]')];assert.equal(days.length,29);
      assert.ok(days.every(day=>day.disabled));
      assert.equal(calendar.querySelector('[data-verify-day="2024-02-29"]').dataset.selectedSingle,'true','past locked leap-day selection remains visible');
      assert.equal(calendar.querySelector('[data-verify-today]').disabled,true);
      for(const button of calendar.querySelectorAll('[aria-label="上个月"],[aria-label="下个月"],[data-verify-day]'))button.click();
      await settle();assert.equal(calendar.querySelector('[role="grid"]').getAttribute('aria-label'),'2024年2月');
    }finally{ui.disposeUi(calendar);calendar.replaceChildren();restore()}
  }}finally{if(originalZone===undefined)delete process.env.TZ;else process.env.TZ=originalZone}
});

test('DropdownMenu keyboard opening and item selection have one interaction owner',async()=>{
  let selected=0;
  ui.showMenu(surface,{trigger:{html:'账户菜单',className:'header-account-trigger',props:{type:'button','aria-label':'账户菜单'}},label:'我的空间',items:[{html:'设置',onSelect:()=>{selected++;assert.equal(document.activeElement.getAttribute('aria-label'),'账户菜单')}}]});
  const trigger=surface.querySelector('[data-slot="dropdown-menu-trigger"]');
  trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));await settle();
  const menu=document.querySelector('[role="menu"]');assert.ok(menu);assert.equal(trigger.getAttribute('aria-expanded'),'true');
  menu.querySelector('[role="menuitem"]').click();await settle();assert.equal(selected,1);assert.equal(document.querySelector('[role="menu"]'),null);
});

test('mobile menu supports click-only activation and each touch or mouse tap toggles once',async()=>{
  let selected=0;
  ui.showMenu(surface,{clickActivation:true,trigger:{html:'<span>菜单</span>',className:'header-mobile-trigger',props:{type:'button','aria-label':'手机菜单'}},items:[{html:'历史复盘',onSelect:()=>selected++}]});
  const trigger=surface.querySelector('[data-slot="dropdown-menu-trigger"]'),icon=trigger.querySelector('span');
  const pointer=(target,type,pointerType)=>{const event=new MouseEvent(type,{button:0,ctrlKey:false,bubbles:true,cancelable:true});Object.defineProperty(event,'pointerType',{value:pointerType});target.dispatchEvent(event);return event};
  const isOpen=value=>{assert.equal(trigger.getAttribute('aria-expanded'),String(value));assert.equal(document.querySelectorAll('[role="menu"]').length,value?1:0)};
  trigger.click();await settle();isOpen(true);trigger.click();await settle();isOpen(false);
  for(const pointerType of ['touch','mouse']){
    pointer(icon,'pointerdown',pointerType);await settle();isOpen(false);
    pointer(icon,'pointerup',pointerType);icon.click();await settle();isOpen(true);
    pointer(icon,'pointerdown',pointerType);await settle();isOpen(true);
    pointer(icon,'pointerup',pointerType);icon.click();await settle();isOpen(false);
  }
  pointer(icon,'pointerdown','touch');pointer(icon,'pointercancel','touch');await settle();isOpen(false);
  trigger.click();await settle();isOpen(true);
  const outside=document.getElementById('origin');pointer(outside,'pointerdown','touch');outside.click();await settle();isOpen(false);
  trigger.click();await settle();document.querySelector('[role="menuitem"]').click();await settle();isOpen(false);assert.equal(selected,1);assert.equal(document.activeElement,trigger);
});

test('mobile menu retains Radix keyboard activation and desktop pointer activation stays unchanged',async()=>{
  for(const key of ['Enter',' ','ArrowDown']){
    ui.showMenu(surface,{clickActivation:true,trigger:{html:'菜单',props:{type:'button'}},items:[{html:'历史复盘',onSelect:()=>{}}]});
    const trigger=surface.querySelector('[data-slot="dropdown-menu-trigger"]');trigger.focus();
    const event=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true});trigger.dispatchEvent(event);
    assert.equal(event.defaultPrevented,true,'Radix prevents the native keyboard-generated click');
    await settle();assert.equal(trigger.getAttribute('aria-expanded'),'true');assert.equal(document.querySelectorAll('[role="menu"]').length,1);
    document.querySelector('[role="menu"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();
    assert.equal(trigger.getAttribute('aria-expanded'),'false');assert.equal(document.activeElement,trigger);ui.disposeUi(surface);
  }
  ui.showMenu(surface,{trigger:{html:'账户菜单',props:{type:'button'}},items:[{html:'设置',onSelect:()=>{}}]});
  const trigger=surface.querySelector('[data-slot="dropdown-menu-trigger"]');
  trigger.dispatchEvent(new MouseEvent('pointerdown',{button:0,ctrlKey:false,bubbles:true,cancelable:true}));await settle();
  assert.equal(trigger.getAttribute('aria-expanded'),'true');trigger.click();await settle();assert.equal(trigger.getAttribute('aria-expanded'),'true');
});

test('real mobile header binding retains single guarded navigation and safely rebinds after rendering',async()=>{
  const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8'),state={dirty:false,saving:false,reauthOpen:false},routes=[],notices=[];
  const modal=document.createElement('div');modal.id='modal-root';document.body.append(modal);
  const header=`<div class="header-account-menu" data-ui-native><button data-menu-trigger aria-label="账户菜单">账户</button><div id="account-menu"><button class="account-fixture-item" data-nav="settings">设置</button></div></div><button id="menu-toggle" class="header-mobile-trigger" data-ui-native><span></span><span></span><span></span></button><nav id="mobile-nav" data-ui-native><button class="header-link active" data-nav="history" aria-current="page">历史复盘</button><button data-nav="settings">设置</button></nav>`;
  const context={document,state,showMenu:ui.showMenu,disposeUi:ui.disposeUi,$:(selector,root=document)=>root?.querySelector(selector),$$:(selector,root=document)=>[...root.querySelectorAll(selector)],navigate:route=>routes.push(route),openSettings:()=>assert.fail('settings should use its normal route'),toast:message=>notices.push(message),openModal:html=>{modal.innerHTML=html},closeModal:()=>modal.replaceChildren()};
  const bind=runInNewContext(source.slice(source.indexOf('function attemptNavigate('),source.indexOf('function bindCommon('))+';bindHeaderMenus',context);
  try{
    for(let visit=0;visit<2;visit++){
      ui.renderMarkup(surface,header);bind();const trigger=surface.querySelector('#menu-toggle');assert.ok(trigger.hasAttribute('data-slot'));
      const choose=async()=>{trigger.click();await settle();const menu=document.querySelector('[role="menu"]');assert.ok(menu);const items=[...menu.querySelectorAll('[role="menuitem"]')];assert.deepEqual(items.map(item=>item.textContent),['历史复盘','设置']);assert.equal(items[0].getAttribute('aria-current'),'page');assert.equal(items[1].hasAttribute('aria-current'),false);assert.equal(menu.querySelector('.header-link'),null,'mobile row descriptors cannot inherit desktop navigation presentation');items[0].click();await settle();assert.equal(document.querySelector('[role="menu"]'),null)};
      state.saving=true;await choose();assert.equal(routes.length,visit*2);assert.ok(notices.length);state.saving=false;
      state.dirty=true;await choose();assert.equal(routes.length,visit*2);assert.match(modal.textContent,/未保存内容/);
      modal.querySelector('#discard-change').click();assert.equal(state.dirty,false);assert.equal(routes.length,visit*2+1);
      await choose();assert.equal(routes.length,visit*2+2);assert.equal(routes.at(-1),'history');
      surface.querySelector('[aria-label="账户菜单"]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));await settle();assert.ok(document.querySelector('[role="menuitem"].account-fixture-item'),'desktop account descriptors retain their original classes');document.querySelector('[role="menu"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();
    }
  }finally{ui.disposeUi(surface);modal.remove()}
});

test('persistent and busy Dialog refuses Escape dismissal until the business guard permits it',async()=>{
  let allowed=false,closed=0;
  ui.showDialog(surface,{html:'<div class="modal-head"><h2>保存中</h2></div><input id="focus-target">',title:'保存中',canClose:()=>allowed,onClose:()=>closed++});await settle();
  surface.querySelector('#focus-target').focus();
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();assert.equal(closed,0);assert.ok(surface.querySelector('[role="dialog"]'));
  allowed=true;document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();assert.equal(closed,1);
});

test('fresh nested dialog visit avoids the parent hideOthers snapshot and restores parent access',async()=>{
  let child=document.createElement('div');child.id='nested-modal-root';document.body.append(child);
  ui.showDialog(surface,{html:'<div class="modal-head"><h2>父弹窗</h2></div><button id="open-child">编辑阶段</button>',title:'父弹窗'});await settle();
  assert.equal(child.getAttribute('aria-hidden'),'true');assert.equal(document.getElementById('origin').getAttribute('aria-hidden'),'true');
  const parent=surface.querySelector('[role="dialog"]'),trigger=surface.querySelector('#open-child');
  for(let visit=0;visit<2;visit++){
    trigger.focus();const old=child;child=ui.prepareDialogContainer(child);assert.notEqual(child,old);
    ui.showDialog(child,{html:'<div class="modal-head"><h2>阶段设置</h2></div><input name="stage">',title:'阶段设置',canClose:()=>visit===0});await settle();
    assert.equal(child.querySelector('[role="dialog"]').closest('[aria-hidden="true"]'),null);assert.ok(parent.closest('[aria-hidden="true"]'));
    ui.showToast(notifications,'弹窗内的首次通知','info');await settle();assert.equal(notifications.querySelector('[data-sonner-toaster]').closest('[aria-hidden="true"]'),null);
    ui.dismissDialog(child);await settle();assert.equal(parent.closest('[aria-hidden="true"]'),null);trigger.focus();assert.equal(document.activeElement,trigger);
  }
  child.remove();
});

test('verification calendar keeps clean navigation and toaster avoids bottom occlusion',async()=>{
  const selections=[],months=[];
  ui.showVerificationCalendar(calendar,{value:'2026-11-04',month:'2026-11',minimum:'2026-11-04',locked:false,today:'2026-11-04',onSelect:value=>selections.push(value),onMonthChange:value=>months.push(value)});
  await settle();
  assert.equal(calendar.querySelector('[data-verify-preset]'),null);
  calendar.querySelector('[data-verify-day="2026-11-07"]').click();await settle();
  assert.deepEqual(selections,['2026-11-07']);
  assert.equal(notifications.querySelector('[data-sonner-toaster]').dataset.yPosition,'top');
});

test.afterEach(()=>{ui.dismissDialog(surface);ui.disposeUi(calendar);calendar.replaceChildren()});

test.after(()=>{ui.dismissDialog(surface);ui.disposeUi(calendar);ui.disposeUi(notifications);dom.window.close()});
