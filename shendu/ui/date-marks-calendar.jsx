import * as React from 'react';
import {createPortal} from 'react-dom';
import {zhCN} from 'date-fns/locale';
import {Button} from './components/ui/button';
import {AlmanacCalendar, CalendarAlmanacDayButton, calendarValue} from './calendar-almanac';
import {calendarDate, calendarDateLibrary} from './calendar-date';
import {lunarDateLabel} from './lunar-calendar';
import {mountComponent} from './runtime';
import {dateMarksInMonth, formatMarkDate} from '../public/date-marks-domain.js';
import './date-marks-calendar.css';

const firstMonth = calendarDate('1900-01-01');
const lastMonth = calendarDate('9999-12-01');
const kindLabels = {birthday: '生日', anniversary: '纪念日', countdown: '倒计时'};
const reviewStatuses = {
  draft: {label: '草稿', mark: '—'},
  completed: {label: '已完成', mark: '●'},
  verified: {label: '已验证', mark: '✓'},
};
const emptyReviews = [];
const ReviewStatusByDate = React.createContext(null);
const weekdays = '日一二三四五六';
const weekdayName = date => `星期${weekdays[date.getDay()]}`;
const monthName = date => `${date.getFullYear()}年${date.getMonth() + 1}月`;

function DateMarkDayButton(props) {
  const status = React.useContext(ReviewStatusByDate).get(calendarValue(props.day.date));
  const review = reviewStatuses[status];
  return <CalendarAlmanacDayButton {...props}
    data-review-status={status} data-review-mark={review?.mark}
    aria-label={review ? `${props['aria-label']}，每日复盘${review.label}` : props['aria-label']}
    aria-current={props.modifiers.today ? 'date' : undefined}/>;
}

function DateMarksCalendar({agendaHost, today, entries, reviewRecords = emptyReviews, lunarDates, onCreate, isCurrent}) {
  // An unpinned date follows Beijing midnight. Browsed months and explicitly
  // selected days stay put when a record changes or the page regains focus.
  const [pinnedMonth, setPinnedMonth] = React.useState(null);
  const [pinnedDate, setPinnedDate] = React.useState(null);
  const todayMonth = today.slice(0, 7);
  const month = pinnedMonth ?? todayMonth;
  const selected = pinnedDate ?? today;
  const selectedMonth = selected.slice(0, 7);
  const dateLib = React.useMemo(() => calendarDateLibrary(today), [today]);
  const markedDays = React.useMemo(() => dateMarksInMonth(entries, month, lunarDates), [entries, month, lunarDates]);
  const dayEntries = React.useMemo(() => {
    const byDay = selectedMonth === month ? markedDays : dateMarksInMonth(entries, selectedMonth, lunarDates);
    return byDay.get(selected) ?? [];
  }, [entries, lunarDates, markedDays, month, selected, selectedMonth]);
  const lunar = React.useMemo(() => lunarDateLabel(selected), [selected]);
  const observances = [...new Set([...lunar.festivals, lunar.solarTerm].filter(Boolean))];
  const reviewByDate = React.useMemo(() => {
    const statuses = new Map();
    for (const {period, status} of reviewRecords) {
      if (Object.hasOwn(reviewStatuses, status) && !statuses.has(period)) statuses.set(period, status);
    }
    return statuses;
  }, [reviewRecords]);
  const selectedStatus = reviewByDate.get(selected);
  const selectedReview = reviewStatuses[selectedStatus];

  function returnToToday() {
    if (!isCurrent()) return;
    setPinnedMonth(null);
    setPinnedDate(null);
  }

  function selectDate(date) {
    if (!date || !isCurrent()) return;
    const value = calendarValue(date);
    setPinnedDate(value === today ? null : value);
    setPinnedMonth(value === today ? null : value.slice(0, 7));
  }

  const selectedDay = calendarDate(selected);
  return <><section className="date-marks-calendar sd-surface" aria-label="日历">
    <div className="date-marks-calendar-grid sd-calendar">
      <ReviewStatusByDate.Provider value={reviewByDate}>
        <AlmanacCalendar mode="single" required fixedWeeks showOutsideDays={false}
          month={calendarDate(`${month}-01`)} selected={calendarDate(selected)}
          today={calendarDate(today)} dateLib={dateLib} locale={zhCN} weekStartsOn={1}
          startMonth={firstMonth} endMonth={lastMonth}
          onMonthChange={date => {
            if (isCurrent()) setPinnedMonth(calendarValue(date).slice(0, 7));
          }}
          onSelect={selectDate}
          modifiers={{hasEntries: date => markedDays.has(calendarValue(date))}}
          modifiersClassNames={{hasEntries: 'date-marks-calendar-marked'}}
          components={{DayButton: DateMarkDayButton}}
          labels={{
            labelNav: () => '切换月份',
            labelNext: () => '下个月',
            labelPrevious: () => '上个月',
            labelGrid: monthName,
            labelWeekday: weekdayName,
            labelDayButton(date, modifiers) {
              const value = calendarValue(date);
              const count = markedDays.get(value)?.length ?? 0;
              return `${formatMarkDate(value)} ${weekdayName(date)}${modifiers.today ? '，今天' : ''}${modifiers.selected ? '，已选择' : ''}${count ? `，${count} 项记录` : ''}`;
            },
          }}
          formatters={{formatCaption: monthName, formatWeekdayName: date => weekdays[date.getDay()]}}/>
      </ReviewStatusByDate.Provider>
    </div>
    <div className="date-marks-calendar-foot">
      <ul className="date-marks-calendar-legend" aria-label="日历标记" role="list">
        <li><i aria-hidden="true"/>个人日期</li>
        {Object.entries(reviewStatuses).map(([status, {label, mark}]) => <li key={status}>
          <span className="date-marks-calendar-review-symbol" data-review-status={status} aria-hidden="true">{mark}</span>复盘{label}
        </li>)}
      </ul>
      <Button type="button" variant="ghost" className="date-marks-calendar-today" onClick={returnToToday}>回到今天</Button>
    </div>
  </section>
  {createPortal(
      <section className="date-marks-calendar-agenda sd-surface" aria-labelledby="date-marks-calendar-selected">
        <div className="date-marks-calendar-selection" aria-live="polite" aria-atomic="true">
          <div className="date-marks-almanac-head">
            <div>
              <h2 id="date-marks-calendar-selected"><time dateTime={selected} aria-label={formatMarkDate(selected)}>
                <span className="date-marks-month">{monthName(selectedDay)}</span>
                <span className="date-marks-day">{selectedDay.getDate()}<small>日</small></span>
              </time></h2>
              <p>{weekdayName(selectedDay)} · 农历{lunar.monthName}{lunar.dayName}
                {observances.length > 0 && <span className="date-marks-calendar-observances"> · {observances.join(' · ')}</span>}</p>
            </div>
            <img className="date-marks-desk-art" src="/assets/date-marks/calendar.webp?v=1.0.0-date-marks1" width="760" height="570" alt="" draggable="false"/>
          </div>
          {selectedReview && <p className="date-marks-calendar-review-summary" data-review-status={selectedStatus}>
            <span className="date-marks-calendar-review-symbol" aria-hidden="true">{selectedReview.mark}</span>
            每日复盘 <strong>{selectedReview.label}</strong>
          </p>}
          {dayEntries.length ? <ul className="date-marks-calendar-entries" role="list">
            {dayEntries.map(entry => <li key={entry.id}>
              <div className="date-marks-calendar-entry-title">
                <strong>{entry.title}</strong>
                <span>{entry.calendar === 'lunar' ? '农历' : ''}{kindLabels[entry.kind]}</span>
              </div>
              {entry.note && <p>{entry.note}</p>}
            </li>)}
          </ul> : !selectedReview && <p className="date-marks-calendar-empty">这天暂无记录。</p>}
        </div>
        <Button type="button" variant="outline" className="date-marks-calendar-add"
          onClick={() => {if (isCurrent()) onCreate(selected);}}>添加这一天</Button>
      </section>, agendaHost)}
  </>;
}

export function showDateMarksCalendar(container, {agendaHost, isCurrent, ...options}) {
  return mountComponent(container, <DateMarksCalendar {...options} agendaHost={agendaHost}
    isCurrent={() => container.isConnected && agendaHost.isConnected && (isCurrent?.() ?? true)}/>, {owner: agendaHost});
}
