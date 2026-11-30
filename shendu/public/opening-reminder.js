import {formatMarkDate, upcomingDateMarks} from './date-marks-domain.js?v=1.0.0-date-calendar1';

const kindLabels = {birthday: '生日', anniversary: '纪念日', countdown: '倒计时'};

export function openingTasks(records, day, earliestVerification) {
  const previousDay = new Date(day + 'T00:00:00Z');
  previousDay.setUTCDate(previousDay.getUTCDate() - 1);
  const yesterday = previousDay.toISOString().slice(0, 10);
  const previous = records.find(r => r.type === 'daily' && r.period === yesterday && ['completed', 'verified'].includes(r.status));
  const daily = records.find(r => r.type === 'daily' && r.period === day);
  const pending = records.filter(r => r.status === 'completed' && r.data?.verifyDate &&
    r.data.verifyDate <= day && earliestVerification(r) <= day);
  return {
    plan: previous?.data?.action || previous?.data?.answers?.tomorrow?.[0] || '',
    dailyStatus: daily?.status || 'new',
    due: pending.filter(r => r.data.verifyDate === day),
    overdue: pending.filter(r => r.data.verifyDate < day).sort((a, b) => a.data.verifyDate.localeCompare(b.data.verifyDate)),
  };
}

export function showOpeningReminder({day, records, earliestVerification, lunarDates, esc, openModal, closeModal,
  request, render, isCurrent, onDaily, onVerify, onDates}) {
  const {plan, dailyStatus, due, overdue} = openingTasks(records, day, earliestVerification);
  const dailyDone = ['completed', 'verified'].includes(dailyStatus);
  const verifyRow = record => `<li><div><strong>${esc(record.data.action || record.title || '行动验证')}</strong>
    <small>${record.data.verifyDate === day ? '今天到期' : '原定 ' + esc(formatMarkDate(record.data.verifyDate))}</small></div>
    <button type="button" class="btn btn-ghost" data-reminder-verify="${esc(record.id)}">去验证</button></li>`;
  openModal(`<div class="opening-sheet">
    <div class="opening-bar"><button type="button" class="btn btn-ghost" data-close>关闭提醒</button></div>
    <header class="modal-head opening-heading"><div><p>${esc(formatMarkDate(day))}</p><h2>今日提醒</h2></div>
      <img src="/assets/records/daily-01-morning-window.webp" width="144" height="144" alt=""></header>
    <div class="opening-columns">
      <section aria-labelledby="opening-tasks"><h3 id="opening-tasks">今天要做的事</h3>
        ${plan ? `<div class="opening-plan"><small>昨天为今天定下的行动</small><p>${esc(plan)}</p></div>` : ''}
        <ul class="opening-list">
          <li><div><strong>每日复盘</strong><small>${dailyDone ? '今天已完成' : dailyStatus === 'draft' ? '今天有一份未写完的草稿' : '今天还没写'}</small></div>
          ${dailyDone ? '' : `<button type="button" class="btn btn-ghost" data-reminder-daily>${dailyStatus === 'draft' ? '继续填写' : '去复盘'}</button>`}</li>
        </ul>
        ${due.length ? `<h4>今天要验证的行动</h4><ul class="opening-list">${due.map(verifyRow).join('')}</ul>` : '<p class="opening-muted">今天没有到期的行动验证。</p>'}
        ${overdue.length ? `<details class="opening-overdue"><summary>逾期待验证 · ${overdue.length} 项</summary><ul class="opening-list">${overdue.map(verifyRow).join('')}</ul></details>` : ''}
      </section>
      <section aria-labelledby="opening-dates"><div class="opening-section-head"><h3 id="opening-dates">最近的日子</h3>
        <button type="button" class="btn btn-ghost" data-reminder-dates>查看日历</button></div>
        <div data-opening-list aria-live="polite">正在读取日期…</div>
      </section>
    </div>
  </div>`, 'opening-reminder');
  const sheet = document.querySelector('#modal-root .opening-sheet');
  const list = sheet.querySelector('[data-opening-list]');
  const current = () => sheet.isConnected && isCurrent();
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
      const upcoming = upcomingDateMarks(entries, day, lunarDates);
      const soon = upcoming.filter(item => item.days === 0).concat(upcoming.filter(item => item.days > 0).slice(0, 5));
      render(list, soon.length ? `<ul class="opening-list opening-dates">${soon.map(({entry, date, days}) =>
        `<li><div><strong>${esc(entry.title)}</strong><small>${entry.calendar === 'lunar' ? '农历' : ''}${kindLabels[entry.kind]} · ${esc(formatMarkDate(date))}</small></div>
          <span class="opening-distance${days === 0 ? ' is-today' : ''}">${days === 0 ? '今天' : '还有 ' + days + ' 天'}</span></li>`).join('')}</ul>` : '<p class="opening-muted">暂无即将到来的生日、纪念日或倒计时。</p>');
    } catch {
      if (current()) render(list, '<p class="opening-muted">暂时无法读取日期。</p><button type="button" class="btn btn-ghost" data-reminder-retry>重新读取</button>');
    }
  }
  void loadDates();
}
