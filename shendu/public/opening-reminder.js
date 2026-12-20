import {formatMarkDate, upcomingDateMarks} from './date-marks-domain.js?v=1.1.18-audit1';
import {dailyCalendarValue} from './daily-calendar.js?v=1.1.18-audit1';

const kindLabels = {birthday: '生日', anniversary: '纪念日', countdown: '倒计时'};

export function openingTasks(records, day, earliestVerification) {
  const previousDay = new Date(day + 'T00:00:00Z');
  previousDay.setUTCDate(previousDay.getUTCDate() - 1);
  const yesterday = previousDay.toISOString().slice(0, 10);
  const previous = records.find(r => r.type === 'daily' && r.period === yesterday && ['completed', 'verified'].includes(r.status));
  const daily = records.find(r => r.type === 'daily' && r.period === day);
  const pending = [];
  for (const record of records) {
    if (record.status !== 'completed') continue;
    const verifyDate = dailyCalendarValue(record.data?.verifyDate);
    if (verifyDate && verifyDate <= day && earliestVerification(record) <= day) {
      pending.push(verifyDate === record.data.verifyDate ? record : {...record, data: {...record.data, verifyDate}});
    }
  }
  return {
    plan: previous?.data?.action || previous?.data?.answers?.tomorrow?.[0] || '',
    dailyStatus: daily?.status || 'new',
    due: pending.filter(r => r.data.verifyDate === day),
    overdue: pending.filter(r => r.data.verifyDate < day).sort((a, b) => a.data.verifyDate.localeCompare(b.data.verifyDate)),
  };
}

export function showOpeningReminder({day, accountId, records, earliestVerification, lunarDates, esc, openModal, closeModal,
  request, render, isCurrent, onDaily, onVerify, onDates, manual = false}) {
  const muteKey = `shendu.opening-reminder.muted-day.${accountId}`;
  let muted = false;
  try {
    muted = window.localStorage.getItem(muteKey) === day;
    if (muted && !manual) return;
  } catch {
    // Browsers can deny storage access. The reminder still opens normally.
  }
  const {plan, dailyStatus, due, overdue} = openingTasks(records, day, earliestVerification);
  const dailyDone = ['completed', 'verified'].includes(dailyStatus);
  const verifyRow = record => `<li><div class="opening-task-info"><strong>${esc(record.data.action || record.title || '行动验证')}</strong>
    <small>${record.data.verifyDate === day ? '行动验证 · 今天到期' : '原定 ' + esc(formatMarkDate(record.data.verifyDate))}</small></div>
    <button type="button" class="opening-action-btn" data-reminder-verify="${esc(record.id)}">去验证</button></li>`;
  const weekday = new Intl.DateTimeFormat('zh-CN', {weekday: 'long', timeZone: 'UTC'}).format(new Date(day + 'T00:00:00Z'));
  openModal(`<div class="opening-sheet">
    <header class="modal-head opening-heading">
      <time class="opening-date-tile" datetime="${day}" aria-hidden="true"><span>${Number(day.slice(5, 7))}月</span><b>${String(Number(day.slice(8))).padStart(2, '0')}</b></time>
      <div class="opening-heading-copy"><h2 id="opening-reminder-title">今日提醒</h2><p>${esc(formatMarkDate(day))} · ${weekday}</p></div>
      <button type="button" class="modal-close opening-close" aria-label="关闭提醒" data-close>×</button>
    </header>
    <div class="opening-content">
      <section class="opening-card is-tasks" aria-labelledby="opening-tasks"><div class="opening-section-head"><h3 id="opening-tasks"><i aria-hidden="true"></i>今天要做的事</h3></div>
        ${plan ? `<div class="opening-plan"><small>昨天定下的行动</small><p>${esc(plan)}</p></div>` : ''}
        <ul class="opening-list opening-tasks-list">
          <li><div class="opening-task-info"><strong>每日复盘</strong><small>${dailyDone ? '今天已完成' : dailyStatus === 'draft' ? '今天有一份未写完的草稿' : '今天还没写'}</small></div>
          ${dailyDone ? '<span class="opening-done-tag">已完成</span>' : `<button type="button" class="opening-action-btn opening-review" data-reminder-daily>${dailyStatus === 'draft' ? '继续填写' : '去复盘'}</button>`}</li>
          ${due.map(verifyRow).join('')}
        </ul>
        ${overdue.length ? `<details class="opening-overdue"><summary>逾期待验证 · ${overdue.length} 项</summary><ul class="opening-list opening-tasks-list">${overdue.map(verifyRow).join('')}</ul></details>` : ''}
      </section>
      <section class="opening-card is-dates" aria-labelledby="opening-dates"><div class="opening-section-head"><h3 id="opening-dates"><i aria-hidden="true"></i>最近的日子</h3>
        <button type="button" class="link-button opening-link" data-reminder-dates>查看全部 →</button></div>
        <div data-opening-list aria-live="polite">正在读取日期…</div>
      </section>
    </div>
    <footer class="opening-footer">
      <div class="opening-preference">
        <label for="opening-mute-today"><input id="opening-mute-today" type="checkbox"${muted ? ' checked' : ''}>今天不再提醒</label>
        <small role="status" data-mute-status></small>
      </div>
      <button type="button" class="btn btn-primary" data-close>知道了</button>
    </footer>
  </div>`, 'opening-reminder');
  const sheet = document.querySelector('#modal-root .opening-sheet');
  const list = sheet.querySelector('[data-opening-list]');
  const current = () => sheet.isConnected && isCurrent();
  sheet.addEventListener('change', event => {
    const checkbox = event.target;
    if (checkbox.id !== 'opening-mute-today' || !current()) return;
    const status = sheet.querySelector('[data-mute-status]');
    try {
      const storage = window.localStorage;
      const storedDay = storage.getItem(muteKey);
      if (checkbox.checked) {
        // A dialog left open overnight must not overwrite a newer day's choice.
        if (!storedDay || storedDay <= day) storage.setItem(muteKey, day);
      } else if (storedDay === day) {
        storage.removeItem(muteKey);
      }
      status.textContent = '';
    } catch {
      checkbox.checked = !checkbox.checked;
      checkbox.dispatchEvent(new Event('change')); // Sync the visible checkbox only.
      status.textContent = '浏览器未能保存此选项，请重试。';
    }
  });
  sheet.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || !current()) return;
    if (button.hasAttribute('data-reminder-retry')) { void loadDates(); return; }
    if (button.hasAttribute('data-reminder-daily')) { closeModal(); onDaily(); }
    else if (button.hasAttribute('data-reminder-verify')) { closeModal(); onVerify(button.dataset.reminderVerify); }
    else if (button.hasAttribute('data-reminder-dates')) { closeModal(); onDates(); }
  });

  async function loadDates() {
    render(list, '<p class="opening-muted">正在读取日期…</p>');
    try {
      const {entries} = await request('/api/date-marks', {}, current);
      if (!current()) return;
      const soon = upcomingDateMarks(entries, day, lunarDates).filter(item => item.days <= 15);
      render(list, soon.length ? `<ul class="opening-list opening-dates">${soon.map(({entry, date, days}) =>
        `<li class="kind-${esc(entry.kind)}${days === 0 ? ' is-today-row' : ''}"><time datetime="${esc(date)}" class="opening-mini-stamp"><span aria-hidden="true"><em>${Number(date.slice(5, 7))}月</em><b>${date.slice(8)}</b></span><span class="sr-only">${esc(formatMarkDate(date))}</span></time>
          <div class="opening-date-main"><strong>${esc(entry.title)}</strong><small>${entry.calendar === 'lunar' ? '农历' : ''}${kindLabels[entry.kind]}${date.slice(0, 4) === day.slice(0, 4) ? '' : ' · ' + esc(date.slice(0, 4)) + '年'}</small></div>
          <span class="opening-distance${days === 0 ? ' is-today' : ''}">${days === 0 ? '今天' : '还有 <b>' + days + '</b> 天'}</span></li>`).join('')}</ul>` : '<p class="opening-muted">近 15 天内暂无生日、纪念日或倒计时。</p>');
    } catch {
      if (current()) render(list, '<p class="opening-muted">暂时无法读取日期。</p><button type="button" class="btn btn-ghost" data-reminder-retry>重新读取</button>');
    }
  }
  void loadDates();
}
