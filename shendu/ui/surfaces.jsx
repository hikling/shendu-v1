import * as React from 'react';
import {flushSync} from 'react-dom';
import {zhCN} from 'date-fns/locale';
import {toast as sonnerToast} from 'sonner';
import {Button} from './components/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from './components/ui/dialog';
import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem,DropdownMenuLabel} from './components/ui/dropdown-menu';
import {Toaster} from './components/ui/sonner';
import {mountComponent,enhanceUi,disposeUi} from './runtime';
import {AlmanacCalendar,CalendarAlmanacDayButton,calendarValue} from './calendar-almanac';
import {calendarDate,calendarDateLibrary} from './calendar-date';
import './surfaces.css';

export {calendarDate,calendarValue};
const monthDate=value=>calendarDate(`${value}-01`);
const raw=html=>({__html:html});
const dialogBodies=new WeakMap();
function clearDialog(container){for(const body of dialogBodies.get(container)||[])disposeUi(body);dialogBodies.delete(container);disposeUi(container);container.replaceChildren()}
export function dismissDialog(container){clearDialog(container)}
export function prepareDialogContainer(container){
  if(container.children.length)return container;
  // A parent Radix Dialog snapshots existing siblings for hideOthers. A fresh
  // body-level mount for each visit avoids portaling a child into that hidden
  // snapshot ancestor; copying/removing aria-hidden would fight Radix ownership.
  clearDialog(container);const fresh=document.createElement('div');fresh.id=container.id;fresh.className=container.className;container.replaceWith(fresh);return fresh;
}

/** The raw body is deliberately opaque to React. Business form bindings remain native. */
export function showDialog(container,{html,className='',title='慎独',description='',canClose=()=>true,onClose=()=>{},returnFocus}){
  clearDialog(container);
  mountComponent(container,<Dialog open onOpenChange={open=>{if(!open&&canClose())onClose()}}>
    <DialogContent container={container} className={`sd-surface sd-dialog modal ${className}`} overlayClassName="sd-surface sd-dialog-overlay modal-backdrop" showCloseButton={false}
      onOpenAutoFocus={event=>event.preventDefault()}
      onCloseAutoFocus={event=>event.preventDefault()}
      onEscapeKeyDown={event=>{if(!canClose())event.preventDefault()}}
      onInteractOutside={event=>{if(!canClose())event.preventDefault()}}>
      <DialogTitle className="sr-only">{title}</DialogTitle>
      <DialogDescription className="sr-only">{description||'在此完成设置或确认操作。'}</DialogDescription>
      <div data-legacy-dialog-body dangerouslySetInnerHTML={raw(html)}/>
    </DialogContent>
  </Dialog>);
  const body=container.querySelector('[data-legacy-dialog-body]');
  dialogBodies.set(container,[body]);enhanceUi(body);
  body.querySelector('.modal-head h2')?.setAttribute('aria-hidden','true');
  body.querySelector('.modal-head p')?.setAttribute('aria-hidden','true');
  return body;
}

function MenuSurface({trigger,items,label,className,clickActivation=false,controls}){
  const [open,setOpen]=React.useState(false);controls.close=restore=>{flushSync(()=>setOpen(false));if(restore)controls.trigger?.focus()};
  return <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
    <DropdownMenuTrigger asChild onPointerDown={clickActivation?event=>event.preventDefault():undefined} onClick={clickActivation?()=>setOpen(value=>!value):undefined}><Button {...trigger.props} ref={node=>{controls.trigger=node}} className={trigger.className} variant="ghost" dangerouslySetInnerHTML={raw(trigger.html)}/></DropdownMenuTrigger>
    <DropdownMenuContent align="end" sideOffset={10} className={`sd-surface sd-menu ${className||''}`} onInteractOutside={clickActivation?event=>{if(controls.trigger?.contains(event.target))event.preventDefault()}:undefined} onCloseAutoFocus={event=>{event.preventDefault();if(!document.querySelector('[data-slot="dialog-content"]')&&controls.trigger?.isConnected)controls.trigger.focus({preventScroll:true})}}>
      {label&&<DropdownMenuLabel className="header-menu-caption">{label}</DropdownMenuLabel>}
      {items.map((item,index)=><DropdownMenuItem key={index} className={`header-menu-item ${item.className||''}`} onSelect={event=>{event.preventDefault();controls.close(false);controls.trigger?.focus({preventScroll:true});item.onSelect()}} aria-current={item.current?'page':undefined} dangerouslySetInnerHTML={raw(item.html)}/>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}
export function showMenu(container,options){const controls={};mountComponent(container,<MenuSurface {...options} controls={controls}/>);return controls}

const calendarLabels={labelDayButton:(date,modifiers)=>`${date.getFullYear()}年${date.getMonth()+1}月${date.getDate()}日 星期${'日一二三四五六'[date.getDay()]}${modifiers.today?'，今天':''}${modifiers.selected?'，已选择':''}`,labelNext:()=>'下个月',labelPrevious:()=>'上个月',labelGrid:date=>`${date.getFullYear()}年${date.getMonth()+1}月`,labelWeekday:date=>`星期${'日一二三四五六'[date.getDay()]}`};
function VerificationDay(props){
  return <CalendarAlmanacDayButton {...props} className="daily-calendar-day" data-verify-day={calendarValue(props.day.date)} aria-pressed={!!props.modifiers.selected}/>;
}
function DateCalendar({value,month,minimum,locked,today,onSelect,onMonthChange,canSelect=()=>true}){
  const [visible,setVisible]=React.useState(monthDate(month)),[selected,setSelected]=React.useState(calendarDate(value));
  const dateLib=React.useMemo(()=>calendarDateLibrary(today),[today]);
  const choose=date=>{if(!date||locked||!canSelect()||calendarValue(date)<minimum)return;setSelected(date);onSelect(calendarValue(date))};
  return <div className="sd-surface sd-calendar sd-verification-calendar">
    <AlmanacCalendar mode="single" required month={visible} selected={selected} onMonthChange={date=>{if(locked)return;setVisible(date);onMonthChange?.(calendarValue(date).slice(0,7))}} onSelect={choose} locale={zhCN} weekStartsOn={1} fixedWeeks showOutsideDays={false} today={calendarDate(today)} dateLib={dateLib} disabled={date=>locked||calendarValue(date)<minimum} disableNavigation={locked} startMonth={locked?undefined:monthDate(minimum.slice(0,7))} endMonth={monthDate('9999-12')} components={{DayButton:VerificationDay}} labels={calendarLabels} formatters={{formatCaption:date=>`${date.getFullYear()} 年 ${date.getMonth()+1} 月`,formatWeekdayName:date=>'一二三四五六日'[(date.getDay()+6)%7]}}/>
    <div className="daily-calendar-foot"><span className="daily-calendar-help">{locked?'日期已锁定':minimum===today?'可选择今天及以后的日期':`最早 ${minimum.replace(/-/g,' / ')}`}</span><Button type="button" variant="ghost" className="daily-calendar-today" data-verify-today disabled={locked} onClick={()=>{const date=calendarDate(minimum);setVisible(monthDate(minimum.slice(0,7)));onMonthChange?.(minimum.slice(0,7));choose(date)}}>{minimum===today?'今天':'最早可选'}</Button></div>
  </div>;
}
export function showVerificationCalendar(container,options){mountComponent(container,<DateCalendar key={`${options.value}|${options.month}|${options.locked}`} {...options}/>)}

export function initializeToasts(container){
  // Mount the existing live region before any Dialog hideOthers snapshot.
  if(!container.querySelector('[data-sonner-toaster]'))mountComponent(container,<div className="sd-surface"><Toaster position="top-center" containerAriaLabel="通知" closeButton duration={3200} toastOptions={{className:'sd-toast',closeButtonAriaLabel:'关闭通知'}}/></div>);
}
export function showToast(container,message,kind='success'){
  initializeToasts(container);
  (sonnerToast[kind]||sonnerToast)(String(message));
}
