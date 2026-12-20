import * as React from 'react';
import {createPortal} from 'react-dom';
import {zhCN} from 'date-fns/locale';
import {Button} from './components/ui/button';
import {AlmanacCalendar, CalendarAlmanacDayButton, calendarValue} from './calendar-almanac';
import {calendarDate, calendarDateLibrary} from './calendar-date';
import {lunarDateLabel} from './lunar-calendar';
import {mountComponent} from './runtime';
import {anniversaryInYear, dateMarksInMonth, formatMarkDate} from '../public/date-marks-domain.js';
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
          <h2 className="date-marks-almanac-head" id="date-marks-calendar-selected">
            <time dateTime={selected}>
              <span className="sr-only">{formatMarkDate(selected)} </span>
              {weekdayName(selectedDay)} · 农历{lunar.monthName}{lunar.dayName}
            </time>
            {observances.length > 0 && <span className="date-marks-calendar-observances"> · {observances.join(' · ')}</span>}
          </h2>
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

function validMarkIso(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 1900 || y > 9999) return false;
  const check = new Date(Date.UTC(y, m - 1, d, 12));
  return check.getUTCFullYear() === y && check.getUTCMonth() + 1 === m && check.getUTCDate() === d;
}

function parseManualDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(s);
  if (!m) {
    const digits = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
    if (digits) m = digits;
  }
  if (!m) return null;
  const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return validMarkIso(iso) ? iso : null;
}

function addDaysIso(iso, offsetDays) {
  const base = validMarkIso(iso) ? iso : '2026-01-01';
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays, 12));
  if (dt.getUTCFullYear() > 9999) return '9999-12-31';
  const out = `${String(dt.getUTCFullYear()).padStart(4, '0')}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  return out < '1900-01-01' ? '1900-01-01' : out > '9999-12-31' ? '9999-12-31' : out;
}

function SolarDatePicker({value, today, kind = 'countdown', disabled, ariaInvalid = false, onSelect}) {
  const safeToday = validMarkIso(today) ? today : '2026-01-01';
  const currentIso = validMarkIso(value) ? value : '';
  const initialMonth = `${(currentIso || safeToday).slice(0, 7)}-01`;
  const [open, setOpen] = React.useState(false);
  const [visible, setVisible] = React.useState(initialMonth);
  const [draftText, setDraftText] = React.useState(currentIso);
  const popoverRef = React.useRef(null);
  const dateLib = React.useMemo(() => calendarDateLibrary(safeToday), [safeToday]);

  React.useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  React.useEffect(() => {
    // A partial edit clears the native date. Keep its text until blur or a different selection.
    setDraftText(text => (parseManualDate(text) || '') === currentIso ? text : currentIso);
    if (currentIso) setVisible(`${currentIso.slice(0, 7)}-01`);
  }, [currentIso]);

  React.useEffect(() => {
    if (open && popoverRef.current) {
      requestAnimationFrame(() => popoverRef.current?.scrollIntoView({block: 'nearest', behavior: 'smooth'}));
    }
  }, [open]);

  const parsedDraft = parseManualDate(draftText);
  const activeIso = currentIso || parsedDraft || '';
  const lunar = React.useMemo(() => {
    if (!activeIso) return null;
    try { return lunarDateLabel(activeIso); } catch { return null; }
  }, [activeIso]);
  const observances = lunar ? [...new Set([...lunar.festivals, lunar.solarTerm].filter(Boolean))] : [];

  const visibleYear = Number(visible.slice(0, 4));
  const visibleMonth = Number(visible.slice(5, 7));
  const totalMonths = visibleYear * 12 + (visibleMonth - 1);
  const canPrev = totalMonths > 1900 * 12;
  const canNext = totalMonths < 9999 * 12 + 11;
  const minYear = Math.min(1940, visibleYear);
  const maxYear = Math.max(2060, visibleYear);
  const years = React.useMemo(() => {
    const list = [];
    for (let y = minYear; y <= maxYear; y++) list.push(y);
    return list;
  }, [minYear, maxYear]);

  function setYearMonth(nextYear, nextMonth) {
    const y = Math.min(9999, Math.max(1900, Number(nextYear)));
    const m = Math.min(12, Math.max(1, Number(nextMonth)));
    setVisible(`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`);
  }

  function shiftMonth(delta) {
    const nextTotal = Math.min(9999 * 12 + 11, Math.max(1900 * 12, totalMonths + delta));
    const y = Math.floor(nextTotal / 12);
    const m = (nextTotal % 12) + 1;
    setVisible(`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`);
  }

  function chooseIso(iso, closeAfter = false) {
    if (!validMarkIso(iso)) return;
    setDraftText(iso);
    setVisible(`${iso.slice(0, 7)}-01`);
    onSelect(iso);
    if (closeAfter) setOpen(false);
  }

  function handleManualChange(event) {
    const text = event.target.value;
    setDraftText(text);
    if (!text.trim()) {
      onSelect('');
      return;
    }
    const parsed = parseManualDate(text);
    if (parsed) {
      setVisible(`${parsed.slice(0, 7)}-01`);
      onSelect(parsed);
    } else if (currentIso) {
      onSelect('');
    }
  }

  function handleManualBlur() {
    const parsed = parseManualDate(draftText);
    if (parsed) {
      setDraftText(parsed);
      setVisible(`${parsed.slice(0, 7)}-01`);
      if (parsed !== value) onSelect(parsed);
    } else if (!draftText.trim() && value) {
      onSelect('');
    }
  }

  const invalidVisual = ariaInvalid || (Boolean(draftText.trim()) && !parsedDraft);
  const nextYear = Number(safeToday.slice(0, 4)) + 1;

  return <div className="date-mark-solar-widget">
    <div className={`date-mark-solar-bar${invalidVisual ? ' is-invalid' : ''}`}>
      <input
        type="text"
        className="date-mark-solar-manual"
        data-solar-manual-input
        inputMode="numeric"
        value={draftText}
        disabled={disabled}
        aria-label="手动输入公历日期，例如 2026-12-25"
        aria-invalid={invalidVisual ? 'true' : undefined}
        placeholder="YYYY-MM-DD（可手输）"
        onChange={handleManualChange}
        onBlur={handleManualBlur}
      />
      {lunar ? (
        <span className="date-mark-solar-lunar" title={lunar.fullLabel}>
          农历{lunar.monthName}{lunar.dayName}{observances.length ? ` · ${observances[0]}` : ''}
        </span>
      ) : (
        draftText.trim() ? <span className="date-mark-solar-hint">例：2026-12-25</span> : null
      )}
      <button type="button" className="date-mark-solar-trigger" data-solar-picker-trigger aria-expanded={open} disabled={disabled}
        onClick={() => { if (!disabled) setOpen(prev => !prev); }}>
        <svg className="date-mark-solar-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="18" rx="3"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
        </svg>
        <span>{open ? '收起' : '日历'}</span>
      </button>
    </div>
    {open && !disabled && <div ref={popoverRef} className="sd-surface sd-calendar sd-solar-picker-popover" role="region" aria-label="公历与农历对照日历">
      <div className="date-mark-solar-head">
        <button type="button" className="date-mark-solar-arrow" data-solar-prev aria-label="上个月" disabled={!canPrev} onClick={() => shiftMonth(-1)}>‹</button>
        <div className="date-mark-solar-ym">
          <select data-date-native aria-label="选择年份" value={visibleYear} onChange={e => setYearMonth(e.target.value, visibleMonth)}>
            {years.map(y => <option key={y} value={y}>{y}年</option>)}
          </select>
          <select data-date-native aria-label="选择月份" value={visibleMonth} onChange={e => setYearMonth(visibleYear, e.target.value)}>
            {Array.from({length: 12}, (_, i) => i + 1).map(m => <option key={m} value={m}>{m}月</option>)}
          </select>
        </div>
        <Button type="button" variant="ghost" className="date-mark-solar-today" onClick={() => chooseIso(safeToday, false)}>今天</Button>
        <button type="button" className="date-mark-solar-arrow" data-solar-next aria-label="下个月" disabled={!canNext} onClick={() => shiftMonth(1)}>›</button>
      </div>
      {kind === 'countdown' && <div className="date-mark-solar-presets" aria-label="常用倒计时快捷日期">
        {[
          ['7天后', addDaysIso(safeToday, 7)],
          ['30天后', addDaysIso(safeToday, 30)],
          ['100天后', addDaysIso(safeToday, 100)],
          ['1年后', nextYear > 9999 ? '9999-12-31' : anniversaryInYear(safeToday, nextYear)],
        ].map(([text, targetIso]) => {
          return <button key={text} type="button" className={`date-mark-solar-preset${currentIso === targetIso ? ' is-active' : ''}`}
            onClick={() => chooseIso(targetIso, false)}>{text}</button>;
        })}
      </div>}
      <AlmanacCalendar mode="single" fixedWeeks showOutsideDays={false} hideNavigation
        month={calendarDate(visible)} selected={activeIso ? calendarDate(activeIso) : undefined}
        today={calendarDate(safeToday)} dateLib={dateLib} locale={zhCN} weekStartsOn={1}
        startMonth={firstMonth} endMonth={lastMonth}
        onMonthChange={d => setVisible(`${calendarValue(d).slice(0, 7)}-01`)}
        onSelect={d => {
          if (!d) return;
          chooseIso(calendarValue(d), true);
        }}
        components={{DayButton: CalendarAlmanacDayButton}}
        labels={{
          labelGrid: monthName,
          labelWeekday: weekdayName,
          labelDayButton(date, modifiers) {
            return `${formatMarkDate(calendarValue(date))} ${weekdayName(date)}${modifiers.today ? '，今天' : ''}${modifiers.selected ? '，已选择' : ''}`;
          },
        }}
        formatters={{formatCaption: monthName, formatWeekdayName: date => weekdays[date.getDay()]}}/>
      <div className="date-mark-solar-foot">
        <span>{lunar ? lunar.fullLabel : '点击日历日期或直接输入 YYYY-MM-DD'}</span>
        <button type="button" className="date-mark-solar-close" onClick={() => setOpen(false)}>收起</button>
      </div>
    </div>}
  </div>;
}

export function showDateMarkSolarPicker(container, options) {
  return mountComponent(container, <SolarDatePicker {...options}/>);
}
