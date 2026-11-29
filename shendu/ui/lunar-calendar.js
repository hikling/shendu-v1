import lunarCalendar from 'lunar-javascript';

const {Solar,LunarYear,LunarUtil}=lunarCalendar;
const pad=value=>String(value).padStart(2,'0');
const CHINESE_SOLAR_FESTIVALS=new Set([
  '元旦节','妇女节','植树节','劳动节','青年节','儿童节','建党节','建军节','教师节','国庆节'
]);

// Date-only values are interpreted by their explicit calendar fields. Never
// parse them as UTC or let the browser timezone shift a Beijing calendar day.
function dateParts(value){
  const parts=value instanceof Date
    ? [value.getFullYear(),value.getMonth()+1,value.getDate()]
    : /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value||''))?.slice(1).map(Number);
  if(!parts||parts.some(part=>!Number.isInteger(part)))throw new RangeError('Invalid calendar date');
  const [year,month,day]=parts;
  const check=new Date(0);check.setUTCFullYear(year,month-1,day);check.setUTCHours(12,0,0,0);
  if(year<1||year>9999||check.getUTCFullYear()!==year||check.getUTCMonth()+1!==month||check.getUTCDate()!==day)throw new RangeError('Invalid calendar date');
  return parts;
}

export function lunarDateLabel(value){
  const [year,month,day]=dateParts(value);
  const solar=Solar.fromYmd(year,month,day);
  const lunar=solar.getLunar();
  const monthName=`${lunar.getMonthInChinese()}月`,dayName=lunar.getDayInChinese(),solarTerm=lunar.getJieQi();
  const festivals=[
    ...lunar.getFestivals(),
    ...(solarTerm==='清明'?[solarTerm]:[]),
    ...solar.getFestivals().filter(name=>CHINESE_SOLAR_FESTIVALS.has(name)).map(name=>name==='元旦节'?'元旦':name)
  ];
  const annotations=new Set(festivals);
  if(solarTerm)annotations.add(solarTerm);
  return {
    date:`${String(year).padStart(4,'0')}-${pad(month)}-${pad(day)}`,
    year:lunar.getYear(),month:lunar.getMonth(),day:lunar.getDay(),
    monthName,dayName,solarTerm,festivals,
    kind:festivals.length?'festival':solarTerm?'term':'plain',
    label:festivals[0]||solarTerm||(lunar.getDay()===1?monthName:dayName),
    fullLabel:[`农历${lunar.getYearInGanZhi()}年${monthName}${dayName}`,...annotations].join('，'),
  };
}

export function lunarMonthLabels(month){
  const [year,number]=dateParts(`${month}-01`);
  const end=new Date(0);end.setUTCFullYear(year,number,0);end.setUTCHours(12,0,0,0);
  const days=new Map();
  for(let day=1;day<=end.getUTCDate();day++){
    // Keep the civil day in the picker when the lunar library has no label
    // for one of the dates skipped in the 1582 Gregorian calendar reform.
    if(year===1582&&number===10&&day>=5&&day<=14)continue;
    const value=`${String(year).padStart(4,'0')}-${pad(number)}-${pad(day)}`;
    days.set(value,lunarDateLabel(value));
  }
  return days;
}

const MIN_MARK_DATE='1900-01-01';
const MAX_MARK_DATE='9999-12-31';
const markDateInRange=date=>typeof date==='string'&&date>=MIN_MARK_DATE&&date<=MAX_MARK_DATE;
// 1900-01-01 is still the twelfth month of lunar year 1899.
const validLunarMarkYear=year=>Number.isInteger(year)&&year>=1899&&year<=9999;
const lunarMarkMonthLabel=month=>`${month<0?'闰':''}${LunarUtil.MONTH[Math.abs(month)]}月`;
const solarInLunarMonth=(info,day)=>Solar.fromJulianDay(info.getFirstJulianDay()+day-1).toYmd();

function markLunarParts(date){
  if(!markDateInRange(date))return null;
  let parts;
  try{parts=dateParts(date)}catch(error){
    if(error instanceof RangeError)return null;
    throw error;
  }
  const lunar=Solar.fromYmd(...parts).getLunar();
  return {year:lunar.getYear(),month:lunar.getMonth(),day:lunar.getDay()};
}

function markSolarDate(year,month,day){
  if(!validLunarMarkYear(year)||!Number.isInteger(month)||!Number.isInteger(day)||day<1)return null;
  const info=LunarYear.fromYear(year).getMonth(month);
  if(!info||day>info.getDayCount())return null;
  const date=solarInLunarMonth(info,day);
  return markDateInRange(date)?date:null;
}

function markLunarMonths(year){
  if(!validLunarMarkYear(year))return [];
  const months=[];
  for(const info of LunarYear.fromYear(year).getMonthsInYear()){
    if(!markDateInRange(solarInLunarMonth(info,1)))continue;
    const month=info.getMonth();
    let days=info.getDayCount();
    while(!markDateInRange(solarInLunarMonth(info,days)))days--;
    months.push({month,days,label:lunarMarkMonthLabel(month)});
  }
  return months;
}

function nextLunarOccurrence(origin,today){
  const original=markLunarParts(origin);
  const reference=markLunarParts(today);
  if(!original||!reference)return null;
  if(origin>=today)return origin;
  for(let year=reference.year;year<=Math.min(reference.year+1,9999);year++){
    const lunarYear=LunarYear.fromYear(year);
    const month=lunarYear.getMonth(original.month)??lunarYear.getMonth(Math.abs(original.month));
    const date=solarInLunarMonth(month,Math.min(original.day,month.getDayCount()));
    if(markDateInRange(date)&&date>=today)return date;
  }
  return null;
}

export const dateMarkLunar=Object.freeze({
  fromSolar:markLunarParts,
  toSolar:markSolarDate,
  months:markLunarMonths,
  format(month,day){return lunarMarkMonthLabel(month)+LunarUtil.DAY[day]},
  nextOccurrence:nextLunarOccurrence
});
