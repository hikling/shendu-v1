const MILLISECONDS_PER_DAY=86_400_000;
const KIND_ORDER=['countdown','anniversary','birthday'];
const beijingCalendar=new Intl.DateTimeFormat('en-US',{
  timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'
});

export function dateMarksToday(now=new Date()){
  const parts=Object.fromEntries(beijingCalendar.formatToParts(now).map(({type,value})=>[type,value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function dayNumber(value){
  return Date.parse(`${value}T00:00:00Z`)/MILLISECONDS_PER_DAY;
}

function anniversaryInYear(date,year){
  const monthDay=date.slice(5);
  const leap=year%4===0&&(year%100!==0||year%400===0);
  return `${year}-${monthDay==='02-29'&&!leap?'02-28':monthDay}`;
}

export function dateMarkDetails(entry,today,lunarDates){
  const todayNumber=dayNumber(today);
  const elapsed=todayNumber-dayNumber(entry.date);
  if(entry.kind==='countdown'){
    return {days:-elapsed||0,nextDate:null,untilNext:null};
  }
  let nextDate=entry.date;
  if(entry.calendar==='lunar'){
    nextDate=lunarDates?.nextOccurrence(entry.date,today)??null;
  }else if(elapsed>=0){
    const year=Number(today.slice(0,4));
    nextDate=anniversaryInYear(entry.date,year);
    if(nextDate<today)nextDate=year<9999?anniversaryInYear(entry.date,year+1):null;
  }
  return {days:elapsed,nextDate,untilNext:nextDate?dayNumber(nextDate)-todayNumber:null};
}

export function sortDateMarks(entries,today,lunarDates){
  const dated=entries.map(entry=>({entry,...dateMarkDetails(entry,today,lunarDates)}));
  dated.sort((left,right)=>{
    if(left.entry.kind!==right.entry.kind)return KIND_ORDER.indexOf(left.entry.kind)-KIND_ORDER.indexOf(right.entry.kind);
    if(left.entry.kind!=='countdown')return (left.untilNext??Infinity)-(right.untilNext??Infinity)||right.days-left.days;
    if((left.days<0)!==(right.days<0))return left.days<0?1:-1;
    return left.days<0?right.days-left.days:left.days-right.days;
  });
  return dated.map(({entry})=>entry);
}

export function upcomingDateMarks(entries,today,lunarDates){
  const upcoming=[];
  for(const entry of entries){
    const {days,nextDate,untilNext}=dateMarkDetails(entry,today,lunarDates);
    const countdown=entry.kind==='countdown';
    const date=countdown?entry.date:nextDate;
    const remaining=countdown?days:untilNext;
    if(date&&remaining>=0)upcoming.push({entry,date,days:remaining});
  }
  return upcoming.sort((left,right)=>left.days-right.days);
}

export function dateMarksInMonth(entries,month,lunarDates){
  const dates=new Map();
  const firstDate=`${month}-01`;
  for(const entry of entries){
    const date=entry.kind==='countdown'?entry.date:dateMarkDetails(entry,firstDate,lunarDates).nextDate;
    if(date?.slice(0,7)!==month)continue;
    const dayEntries=dates.get(date);
    if(dayEntries)dayEntries.push(entry);
    else dates.set(date,[entry]);
  }
  return dates;
}

export function formatMarkDate(date){
  const [year,month,day]=date.split('-').map(Number);
  return `${year}年${month}月${day}日`;
}
