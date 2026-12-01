import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dateMarksToday,dateMarkDetails,sortDateMarks,upcomingDateMarks,dateMarksInMonth,formatMarkDate,dateMarkAvatar,isDateMarkAvatar} from '../public/date-marks-domain.js';
import {dateMarkLunar} from '../ui/lunar-calendar.js';

test('allowed illustrations have local assets, saved choices win, and defaults are stable within each occasion',()=>{
  for(const [prefix,count] of [['avatar',8],['anniversary',12],['countdown',12]]){
    for(let number=1;number<=count;number++){
      const avatar=prefix+'-'+String(number).padStart(2,'0');
      assert.equal(isDateMarkAvatar(avatar),true);
      assert.equal(dateMarkAvatar({avatar,kind:'birthday'}),avatar);
      const image=readFileSync(new URL('../public/assets/date-marks/avatars/'+avatar+'.webp',import.meta.url));
      assert.equal(image.toString('ascii',8,12),'WEBP');
    }
    assert.equal(isDateMarkAvatar(prefix+'-'+String(count+1).padStart(2,'0')),false);
  }
  for(const [kind,prefix] of [['birthday','avatar'],['countdown','countdown'],['anniversary','anniversary']]){
    assert.equal(dateMarkAvatar({kind,id:'0000001c-abcd'}),prefix+'-05');
    assert.equal(dateMarkAvatar({kind,id:'0000001c-abcd',avatar:'avatar-08'}),'avatar-08');
  }
});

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

test('a lunar birthday matches lunar new year before and after the civil New Year',()=>{
  const mark={kind:'birthday',calendar:'lunar',date:'2000-02-05'};
  assert.deepEqual(dateMarkLunar.fromSolar(mark.date),{year:2000,month:1,day:1});
  const before=dateMarkDetails(mark,'2026-12-31',dateMarkLunar);
  assert.equal(before.nextDate,'2027-02-06');
  assert.equal(before.untilNext,37);
  assert.equal(dateMarkDetails(mark,'2027-02-06',dateMarkLunar).untilNext,0);
  assert.equal(dateMarkDetails({...mark,calendar:'solar'},'2026-12-31',dateMarkLunar).nextDate,'2027-02-05');
});

test('upcoming dates mix countdowns and recurring dates, keep ties stable, and include today',()=>{
  const lunar={kind:'birthday',calendar:'lunar',date:'2000-02-05'};
  const expired={kind:'countdown',date:'2026-12-30'};
  const anniversary={kind:'anniversary',date:'2020-01-02'};
  const today={kind:'countdown',date:'2026-12-31'};
  const sameDay={kind:'countdown',date:'2027-01-02'};
  const entries=[lunar,expired,anniversary,today,sameDay];
  assert.deepEqual(upcomingDateMarks(entries,'2026-12-31',dateMarkLunar),[
    {entry:today,date:'2026-12-31',days:0},
    {entry:anniversary,date:'2027-01-02',days:2},
    {entry:sameDay,date:'2027-01-02',days:2},
    {entry:lunar,date:'2027-02-06',days:37}
  ]);
  assert.equal(entries[0],lunar);
});

test('upcoming dates use the leap-month fallback and omit dates with no next occurrence',()=>{
  const leapBirthday={kind:'birthday',calendar:'lunar',date:'2025-07-25'};
  const countdown={kind:'countdown',date:'2026-07-15'};
  assert.deepEqual(upcomingDateMarks([countdown,leapBirthday],'2026-07-01',dateMarkLunar),[
    {entry:leapBirthday,date:'2026-07-14',days:13},
    {entry:countdown,date:'2026-07-15',days:14}
  ]);
  const pastAnniversary={kind:'anniversary',date:'2020-02-29'};
  assert.deepEqual(upcomingDateMarks([pastAnniversary],'9999-03-01',dateMarkLunar),[]);
});

test('month view includes past targets, recurring dates and same-day entries in snapshot order',()=>{
  const historical={kind:'countdown',date:'2025-02-01'};
  const leapDay={kind:'anniversary',date:'2024-02-29'};
  const sameDay={kind:'countdown',date:'2025-02-28'};
  const notStarted={kind:'birthday',date:'2026-02-28'};
  const lunar={kind:'birthday',calendar:'lunar',date:'2000-02-05'};
  assert.deepEqual(dateMarksInMonth([historical,leapDay,sameDay,notStarted],'2025-02',dateMarkLunar),new Map([
    ['2025-02-01',[historical]],['2025-02-28',[leapDay,sameDay]]
  ]));
  assert.deepEqual(dateMarksInMonth([lunar],'2027-01',dateMarkLunar),new Map());
  assert.deepEqual(dateMarksInMonth([lunar],'2027-02',dateMarkLunar),new Map([['2027-02-06',[lunar]]]));
  const leapMonth={kind:'birthday',calendar:'lunar',date:'2025-07-25'};
  assert.deepEqual(dateMarksInMonth([leapMonth],'2026-07',dateMarkLunar),new Map([['2026-07-14',[leapMonth]]]));
  assert.deepEqual(dateMarksInMonth([lunar],'9999-12',dateMarkLunar),new Map());
});

test('lunar recurrence uses a named leap month when available and handles shorter months',()=>{
  assert.equal(dateMarkLunar.toSolar(2025,-6,1),'2025-07-25');
  assert.equal(dateMarkLunar.toSolar(2026,-6,1),null);
  const leapBirthday={kind:'birthday',calendar:'lunar',date:'2025-07-25'};
  assert.equal(dateMarkDetails(leapBirthday,'2026-07-01',dateMarkLunar).nextDate,'2026-07-14');
  const normalAnniversary={kind:'anniversary',calendar:'lunar',date:'2024-07-06'};
  assert.equal(dateMarkDetails(normalAnniversary,'2025-06-24',dateMarkLunar).nextDate,'2025-06-25');
  const dayThirty={kind:'anniversary',calendar:'lunar',date:dateMarkLunar.toSolar(2026,6,30)};
  assert.equal(dateMarkLunar.toSolar(2027,6,30),null);
  assert.equal(dateMarkDetails(dayThirty,'2027-07-01',dateMarkLunar).nextDate,dateMarkLunar.toSolar(2027,6,29));
  assert.equal(dateMarkLunar.format(-6,1),'闰六月初一');
  assert.equal(dateMarkLunar.toSolar(1899,12,1),'1900-01-01');
  assert.equal(dateMarkLunar.toSolar(9999,12,3),null);
  // HKO's 2033 and 2034 tables record a repeated eleventh month before January's twelfth month.
  assert.equal(dateMarkLunar.toSolar(2033,-11,1),'2033-12-22');
  assert.equal(dateMarkLunar.toSolar(2033,-11,29),'2034-01-19');
  assert.equal(dateMarkLunar.toSolar(2033,12,1),'2034-01-20');
});
