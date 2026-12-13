import {overviewDateParts, overviewRecordExcerpt} from './overview-reel.js?v=1.0.0-audit1';

// Reuse the overview's verified selection, including its period de-duplication.
// Daily, 90-day and decision dates are civil days. Week/month/year keys are not, so use
// the actual Beijing verification day and keep the original period in the label.
const localDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
});
function recapDate(record) {
  if (overviewDateParts(record.period)) return String(record.period);
  for (const value of [record.verified_at, record.verification?.actualAt, record.updated_at, record.created_at]) {
    if (typeof value !== 'string') continue;
    const stamp = Date.parse(value);
    if (Number.isFinite(stamp)) return localDay.format(stamp);
  }
  return '';
}

export function phoneRecapGroups(records) {
  const groups = new Map();
  for (const record of records) {
    if (record.status !== 'verified') continue;
    const day = recapDate(record);
    // A legacy record without any timestamp has no trustworthy day. Do not
    // combine unrelated unknown dates, or invent a date for them.
    const key = day || 'legacy:' + record.id;
    if (!groups.has(key)) groups.set(key, {day, items: []});
    groups.get(key).items.push(record);
  }
  for (const {items} of groups.values()) {
    items.sort((a, b) => Number(b.type === 'daily') - Number(a.type === 'daily') ||
      String(b.verified_at || '').localeCompare(String(a.verified_at || '')) ||
      String(a.id).localeCompare(String(b.id)));
  }
  return Array.from(groups.values()).sort((a, b) => b.day.localeCompare(a.day));
}

const chevron = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>';

export function createPhoneRecaps({records, types, artwork, formatDate, summary, esc, openModal, closeModal, openRecord}) {
  const groups = phoneRecapGroups(records);
  const root = document.createElement('div');
  root.className = 'phone-recaps mobile-only-chrome';
  const shortType = type => types[type].label.replace(/复盘$/, '').replace(/^重大决策$/, '决策');
  const label = item => overviewDateParts(item.period) ? types[item.type].label : shortType(item.type) + ' · ' + formatDate(item.period);
  const excerpt = item => overviewRecordExcerpt(item, summary(item)).replace(/\s+/g, ' ');
  const kind = (item, text) => `<span data-recap-kind="${esc(item.type)}">${esc(text)}</span>`;
  let lastMonth;
  root.innerHTML = groups.map(({day, items}, index) => {
    const first = items[0], date = overviewDateParts(day), month = day.slice(0, 7);
    const header = month === lastMonth ? '' : `<h3 class="phone-recap-month">${date ? day.slice(0, 4)+' 年 '+Number(day.slice(5, 7))+' 月' : '其他周期'}</h3>`;
    lastMonth = month;
    const kinds = [...new Set(items.map(r => r.type))];
    const tags = items.length === 1 ? kind(first, label(first)) :
      kinds.slice(0, 2).map(type => kind({type}, shortType(type))).join(' · ') +
      `<small>${kinds.length > 2 ? '等 ' : ''}${items.length} 篇</small>`;
    const when = date ? `<time datetime="${day}" aria-label="${date.full}"><b>${day.slice(-2)}</b>${date.weekday.replace('星期', '周')}</time>` : '<span aria-hidden="true">回看</span>';
    const pic = artwork.get(first.id);
    return header + `<button type="button" class="phone-recap" data-recap-index="${index}"${items.length > 1 ? ' aria-haspopup="dialog"' : ''}>
      ${when}
      <span class="phone-recap-copy"><span class="phone-recap-kinds">${tags}</span><strong>${esc(excerpt(first))}</strong></span>
      ${pic ? `<img src="${esc(pic.src)}" alt="" width="56" height="56" loading="lazy" draggable="false">` : '<span></span>'}${chevron}
    </button>`;
  }).join('');

  let sheet;
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-recap-index]');
    if (!button) return;
    const {day, items} = groups[Number(button.dataset.recapIndex)];
    if (items.length === 1) return openRecord(items[0]);
    button.focus({preventScroll: true});
    const rows = items.map((item, index) =>
      `<button type="button" class="phone-recap-choice" data-recap-choice="${index}">
        ${kind(item, label(item))}<strong>${esc(item.type === 'decision' && item.title || excerpt(item))}</strong>${chevron}
      </button>`
    ).join('');
    openModal(`<div class="modal-head"><h2>${overviewDateParts(day).full}</h2>
      <button type="button" class="modal-close" data-close>×</button></div>
      <div class="phone-recap-options">${rows}</div>`, 'phone-day-sheet');
    sheet = document.querySelector('#modal-root .phone-day-sheet');
    sheet.addEventListener('click', e => {
      const choice = e.target.closest('[data-recap-choice]');
      if (!choice?.isConnected || !root.isConnected) return;
      closeModal();
      openRecord(items[Number(choice.dataset.recapChoice)]);
    });
  });
  return {
    root,
    focusRecord(id) {
      const index = groups.findIndex(group => group.items.some(item => item.id === id));
      root.querySelector(`[data-recap-index="${index}"]`)?.focus({preventScroll: true});
    },
    dispose() { if (sheet?.isConnected) closeModal(); }
  };
}
