import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {lunarDateLabel,lunarMonthLabels} from '../ui/lunar-calendar.js';
import {installCalendarTimezoneSpoof} from './helpers/calendar-timezone.cjs';

test('Spring Festival and the preceding lunar year remain correct across solar and lunar new years',()=>{
  const first=lunarDateLabel('2026-02-17');
  assert.equal(first.year,2026);assert.equal(first.month,1);assert.equal(first.day,1);
  assert.equal(first.label,'春节');assert.equal(first.fullLabel,'农历丙午年正月初一，春节');
  const eve=lunarDateLabel('2026-02-16');
  assert.equal(eve.year,2025);assert.equal(eve.month,12);assert.equal(eve.day,29);
  assert.equal(eve.label,'除夕');
  assert.equal(lunarDateLabel('2026-01-01').year,2025);
  assert.equal(lunarDateLabel('2027-02-05').label,'除夕');
  assert.equal(lunarDateLabel('2027-02-06').fullLabel,'农历丁未年正月初一，春节');
});

test('leap lunar months retain their marker and return to the ordinary next month',()=>{
  const leap=lunarDateLabel('2025-07-25');
  assert.equal(leap.month,-6);assert.equal(leap.day,1);assert.equal(leap.label,'闰六月');
  assert.match(leap.fullLabel,/闰六月初一/);
  const next=lunarDateLabel('2025-08-23');
  assert.equal(next.month,7);assert.equal(next.day,1);assert.equal(next.monthName,'七月');
  assert.equal(next.label,'处暑','a solar term also takes priority on a lunar first day');
  const leapFifth=lunarDateLabel('2009-06-27');
  assert.equal(leapFifth.month,-5);assert.equal(leapFifth.day,5);
  assert.equal(leapFifth.label,'初五');assert.deepEqual(leapFifth.festivals,[]);
  assert.equal(lunarDateLabel('2009-05-28').label,'端午节');
});

test('major festivals have visible labels, and coincident annotations keep each name once',()=>{
  for(const [date,festival] of [
    ['2026-01-01','元旦'],['2026-03-03','元宵节'],['2026-05-01','劳动节'],
    ['2026-06-19','端午节'],['2026-08-19','七夕节'],['2026-09-25','中秋节'],
    ['2026-10-01','国庆节'],['2026-10-18','重阳节']
  ]){
    const result=lunarDateLabel(date);
    assert.equal(result.kind,'festival',date);assert.equal(result.label,festival,date);
    assert.deepEqual(result.festivals,[festival]);assert.ok(result.fullLabel.endsWith(festival));
  }
  const qingming=lunarDateLabel('2026-04-05');
  assert.equal(qingming.kind,'festival');assert.equal(qingming.solarTerm,'清明');
  assert.deepEqual(qingming.festivals,['清明']);assert.equal(qingming.fullLabel.split('清明').length,2);
  const doubleFestival=lunarDateLabel('2020-10-01');
  assert.deepEqual(doubleFestival.festivals,['中秋节','国庆节']);
  assert.equal(doubleFestival.label,'中秋节');assert.match(doubleFestival.fullLabel,/，中秋节，国庆节$/);
  const festivalWithTerm=lunarDateLabel('2015-02-19');
  assert.equal(festivalWithTerm.label,'春节');assert.match(festivalWithTerm.fullLabel,/，春节，雨水$/);
});

test('exact civil-day solar terms take label priority without losing the full lunar date',()=>{
  for(const [date,term] of [['2026-02-04','立春'],['2026-04-05','清明'],['2026-11-07','立冬'],['2026-11-22','小雪'],['2026-12-22','冬至'],['2027-01-05','小寒']]){
    const result=lunarDateLabel(date);
    assert.equal(result.solarTerm,term,date);assert.equal(result.label,term,date);
    assert.match(result.fullLabel,/^农历.+年.+月.+，/);assert.ok(result.fullLabel.endsWith(term));
  }
  assert.equal(lunarDateLabel('2026-11-06').solarTerm,'');
  assert.equal(lunarDateLabel('2026-11-08').solarTerm,'');
  assert.equal(lunarDateLabel('2026-11-07').kind,'term');
  const ordinary=lunarDateLabel('2026-02-19');
  assert.equal(ordinary.label,'初三');assert.equal(ordinary.kind,'plain');assert.deepEqual(ordinary.festivals,[]);
});

test('a Gregorian month has one annotation per real day including leap day and all its solar terms',()=>{
  const leap=lunarMonthLabels('2028-02');assert.equal(leap.size,29);assert.ok(leap.has('2028-02-29'));assert.equal(leap.has('2028-03-01'),false);
  const november=lunarMonthLabels('2026-11');assert.equal(november.size,30);
  assert.deepEqual([...november.values()].filter(value=>value.solarTerm).map(value=>[value.date,value.solarTerm]),[['2026-11-07','立冬'],['2026-11-22','小雪']]);
  for(const invalid of ['','2026-02-29','2026-13-01','2026-11-31','2026-1-01',new Date(NaN)])assert.throws(()=>lunarDateLabel(invalid),RangeError);
});

test('the 1582 reform gap leaves just those date cells without annotations',()=>{
  const reform=lunarMonthLabels('1582-10');
  assert.equal(reform.size,21);
  assert.ok(reform.has('1582-10-04'));assert.ok(reform.has('1582-10-15'));
  assert.equal(reform.has('1582-10-05'),false);assert.equal(reform.has('1582-10-14'),false);
  assert.equal(lunarMonthLabels('0001-01').size,31);
  assert.equal(lunarMonthLabels('9999-12').size,31);
});

test('annotations use explicit local calendar fields rather than timezone-sensitive ISO parsing',()=>{
  const path=new URL('../ui/lunar-calendar.js',import.meta.url).href;
  const source=`import {lunarDateLabel} from ${JSON.stringify(path)}; console.log(JSON.stringify([lunarDateLabel('2026-02-17'),lunarDateLabel(new Date(2026,1,17,0,30))]));`;
  let baseline;
  for(const timezone of ['Asia/Shanghai','America/Los_Angeles','Pacific/Kiritimati']){
    const result=spawnSync(process.execPath,['--input-type=module','-e',source],{env:{...process.env,TZ:timezone},encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const annotations=JSON.parse(result.stdout);
    assert.equal(annotations[0].date,'2026-02-17');assert.deepEqual(annotations[0],annotations[1]);
    baseline??=annotations;assert.deepEqual(annotations,baseline);
  }
});

test('lunar annotations and Gregorian validation ignore inconsistent local timezone overrides',()=>{
  const months=['2025-09','2025-10','2025-11','2025-12','2026-02','2026-10','2026-11','2028-02'];
  const expected=months.map(month=>[...lunarMonthLabels(month)]);
  for(const mode of ['local-getters','partial-setters']){
    const restore=installCalendarTimezoneSpoof({mode,targetZone:'America/New_York'});
    try{
      assert.deepEqual(months.map(month=>[...lunarMonthLabels(month)]),expected);
      for(const invalid of ['2025-11-31','2026-02-29','2026-13-01'])assert.throws(()=>lunarDateLabel(invalid),RangeError);
    }finally{restore()}
  }
});
