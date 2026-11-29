import test from 'node:test';
import assert from 'node:assert/strict';
import {dateMarksToday,dateMarkDetails,sortDateMarks,formatMarkDate} from '../public/date-marks-domain.js';

test('the calendar advances at Beijing midnight regardless of the local time zone',()=>{
  assert.equal(dateMarksToday(new Date('2026-11-29T15:59:59.999Z')),'2026-11-29');
  assert.equal(dateMarksToday(new Date('2026-11-29T16:00:00.000Z')),'2026-11-30');
});

test('countdowns distinguish today, a passed date and a future date across a year boundary',()=>{
  const reference='2026-12-31';
  for(const [date,days] of [['2026-12-29',-2],['2026-12-31',0],['2027-01-01',1]]){
    assert.deepEqual(dateMarkDetails({kind:'countdown',date},reference),{days,nextDate:null,untilNext:null});
  }
});

test('annual recurrence includes today and handles February 29 and future starting dates',()=>{
  const mark={kind:'anniversary',date:'2024-02-29'};
  assert.deepEqual(dateMarkDetails(mark,'2025-02-27'),{days:364,nextDate:'2025-02-28',untilNext:1});
  assert.deepEqual(dateMarkDetails(mark,'2025-02-28'),{days:365,nextDate:'2025-02-28',untilNext:0});
  assert.deepEqual(dateMarkDetails(mark,'2025-03-01'),{days:366,nextDate:'2026-02-28',untilNext:364});
  assert.equal(dateMarkDetails(mark,'2028-02-28').nextDate,'2028-02-29');
  assert.deepEqual(dateMarkDetails(mark,'2024-02-28'),{days:-1,nextDate:'2024-02-29',untilNext:1});
  assert.equal(dateMarkDetails(mark,'9999-03-01').nextDate,null);
  assert.equal(formatMarkDate(mark.date),'2024年2月29日');
});

test('sort puts upcoming countdowns and upcoming anniversaries first without changing input order',()=>{
  const entries=[
    {id:'passed-old',kind:'countdown',date:'2026-01-01'},
    {id:'annual-later',kind:'anniversary',date:'2024-01-04'},
    {id:'future',kind:'countdown',date:'2027-01-02'},
    {id:'passed-last',kind:'countdown',date:'2026-12-30'},
    {id:'today',kind:'countdown',date:'2026-12-31'},
    {id:'annual-soon',kind:'anniversary',date:'2024-12-31'}
  ];
  assert.deepEqual(sortDateMarks(entries,'2026-12-31').map(item=>item.id),[
    'today','future','passed-last','passed-old','annual-soon','annual-later'
  ]);
  assert.equal(entries[0].id,'passed-old');
});
