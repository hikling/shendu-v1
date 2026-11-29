import * as React from 'react';
import {Calendar, CalendarDayButton} from './components/ui/calendar';
import {lunarMonthLabels} from './lunar-calendar';

const AlmanacContext = React.createContext(null);

export function calendarValue(date) {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Keep the same DayPicker instance through calendar navigation. Its day slots
// read the displayed month's labels without replacing their component types.
export function AlmanacCalendar({month, ...props}) {
  const displayed = calendarValue(month).slice(0, 7);
  const labels = React.useMemo(() => lunarMonthLabels(displayed), [displayed]);
  return <AlmanacContext.Provider value={labels}><Calendar {...props} month={month}/></AlmanacContext.Provider>;
}

export function CalendarAlmanacDayButton({day, className, numberClassName = '', labelClassName = '', marker, children, ...props}) {
  const value = calendarValue(day.date);
  const almanac = React.useContext(AlmanacContext).get(value);
  const name = props['aria-label'];
  return <CalendarDayButton {...props} day={day} className={`calendar-almanac-day ${className || ''}`}
    data-day={value} data-solar-term={almanac?.solarTerm || undefined}
    aria-label={almanac ? `${name}，${almanac.fullLabel}` : name}>
    <span className={`calendar-almanac-number ${numberClassName}`} aria-hidden="true">{children}</span>
    {almanac && <span className={`calendar-almanac-label ${labelClassName}`} data-calendar-almanac={almanac.kind}
      aria-hidden="true">{almanac.label}</span>}
    {marker}
  </CalendarDayButton>;
}
