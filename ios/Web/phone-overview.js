import {overviewDateParts, overviewRecordExcerpt} from '../../shendu/public/overview-reel.js';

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

// Assign from the oldest end so a new day at the top doesn't restyle every
// illustration. Each silhouette supplies its own palette and image placement.
const scenes = ['wave', 'petal', 'ridge', 'leaf', 'cloud', 'dune'];
const arrows = `<svg class="phone-recap-arrows" aria-hidden="true" width="29" height="11" viewBox="0 0 29 11"
  fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M2 2l4 3.5L2 9"/><path d="M12 2l4 3.5L12 9"/><path d="M22 2l4 3.5L22 9"/>
</svg>`;

export function createPhoneRecaps({records, types, artwork, formatDate, summary, esc, openModal, closeModal, openRecord}) {
  const groups = phoneRecapGroups(records);
  const root = document.createElement('div');
  root.className = 'phone-recaps mobile-only-chrome';
  const shortType = type => types[type].label.replace(/复盘$/, '').replace(/^重大决策$/, '决策');
  const label = (item, day) => day && item.period === day ? types[item.type].label : shortType(item.type) + ' · ' + formatDate(item.period);
  const excerpt = item => {
    // The fallback flattens all answers. Most verified records have their own excerpt.
    const text = overviewRecordExcerpt(item) || summary(item);
    return typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : '';
  };
  const kind = (item, text) => `<span data-recap-kind="${esc(item.type)}">${esc(text)}</span>`;
  let lastMonth;
  root.innerHTML = groups.map(({day, items}, index) => {
    const first = items[0], date = overviewDateParts(day), month = day.slice(0, 7);
    const header = month === lastMonth ? '' : `<h3 class="phone-recap-month">${date ? day.slice(0, 4)+' 年 '+Number(day.slice(5, 7))+' 月' : '其他周期'}</h3>`;
    lastMonth = month;
    let tags;
    if (items.length === 1) tags = kind(first, label(first, day));
    else {
      const kinds = [...new Set(items.map(item => item.type))];
      tags = kinds.slice(0, 2).map(type => kind({type}, shortType(type))).join(' · ') +
        `<small>${kinds.length > 2 ? '等 ' : ''}${items.length} 篇</small>`;
    }
    const when = date ? `<time datetime="${day}" aria-label="${date.full}">${Number(day.slice(5, 7))}月${Number(day.slice(8))}日<span> · ${date.weekday.replace('星期', '周')}</span></time>` : '';
    const pic = artwork.get(first.id);
    const scene = scenes[(groups.length - 1 - index) % scenes.length];
    return header + `<button type="button" class="phone-recap" data-recap-index="${index}" data-recap-kind="${esc(first.type)}"${items.length > 1 ? ' aria-haspopup="dialog"' : ''}>
      ${when}
      <span class="phone-recap-kinds">
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="8"/><path d="m6.5 10 2.3 2.4 4.9-5"/></svg>
        <span>${tags}</span>
      </span>
      <strong class="phone-recap-copy">${esc(excerpt(first))}</strong>
      ${arrows}
      ${pic ? `<span class="phone-recap-scene" data-scene="${scene}" aria-hidden="true">
        <img src="${esc(pic.src)}" alt="" width="96" height="96" loading="lazy" decoding="async" draggable="false">
      </span>` : ''}
    </button>`;
  }).join('');

  let sheet;
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-recap-index]');
    if (!button || !root.isConnected || root.closest('[inert]') || sheet?.isConnected) return;
    const {day, items} = groups[Number(button.dataset.recapIndex)];
    if (items.length === 1) return openRecord(items[0]);
    button.focus({preventScroll: true});
    const rows = items.map((item, index) =>
      `<button type="button" class="phone-recap-choice" data-recap-choice="${index}">
        ${kind(item, label(item, day))}<strong>${esc(item.type === 'decision' && item.title || excerpt(item))}</strong>${chevron}
      </button>`
    ).join('');
    openModal(`<div class="modal-head"><h2>${overviewDateParts(day).full}</h2>
      <button type="button" class="modal-close" data-close>×</button></div>
      <div class="phone-recap-options">${rows}</div>`, 'custom-dialog phone-day-sheet');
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

// The archive is built once in its final form. The desktop reel and flip
// animation never mount in this client, even on touch or orientation changes.
export function renderOverview(options) {
  const {records, types, state, day, esc, shell, reminder, openActions} = options;
  const date = new Date(day + 'T00:00:00Z');
  const weekday = new Intl.DateTimeFormat('zh-CN', {weekday: 'long', timeZone: 'UTC'}).format(date);
  const record = state.records.find(item => item.type === 'daily' && item.period === day);
  const cta = !record ? '开始复盘' : record.status === 'draft' ? '继续填写' : '查看复盘';
  const entries={
    daily:['每日复盘','daily/journal'],weekly:['每周','extended/weekly-pattern'],
    monthly:['每月','extended/monthly-result'],quarterly:['90 天','extended/quarterly-direction'],
    yearly:['年度','extended/yearly-coordinate'],decision:['决策','extended/decision-evidence']
  };
  const categories = Object.entries(entries).map(([key, [label, art]]) => {
    const copy=key==='daily'
      ?`<span class="phone-daily-copy"><time datetime="${day}">${date.getUTCMonth()+1} 月 ${date.getUTCDate()} 日 · ${weekday}</time><strong>${label}</strong><span class="phone-daily-action">${cta} <span>→</span></span></span>`
      :`<span>${label}</span>`;
    return `<div class="overview-type-card type-${key}">
      <button class="overview-type-trigger" type="button" data-overview-type="${key}" data-nav="${key}" aria-label="进入${esc(types[key].label)}">
        <span class="phone-entry mobile-only-chrome" aria-hidden="true">
          <img src="/assets/${art}.webp" alt="" width="160" height="160" draggable="false">${copy}
        </span>
      </button></div>`;
  }).join('');
  const reelMarkup = records.length
    ? `<div class="overview-reel" id="overview-reel">
        <div class="overview-reel-head"><span class="overview-reel-kicker">已验证的回看</span>
          <button type="button" class="phone-view-all mobile-only-chrome">查看全部 ›</button>
        </div>
      </div>`
    : `<section class="overview-empty" aria-labelledby="overview-empty-title">
        <h2 id="overview-empty-title">还没有已验证的复盘</h2>
        <p>写下行动的实际结果后，这里会出现你的回看卡片。</p>
        <button type="button" data-nav="actions">去行动验证 <span class="action-arrow" aria-hidden="true">↗</span></button>
      </section>`;
  shell(`<div class="overview-page">
    <section class="overview-hero" aria-labelledby="overview-title"><h1 id="overview-title">言寡尤<span class="overview-comma" aria-hidden="true">，</span><span class="sr-only">，</span>行寡悔<br><em>慎独存诚</em></h1><p>把事实、调整与验证，留成一份不会被情绪改写的记录。</p></section>
    <section class="overview-types" aria-labelledby="overview-types-title"><div class="overview-types-heading"><h2 id="overview-types-title">从哪里开始复盘？</h2></div><div class="overview-type-grid">${categories}</div></section>
    ${reelMarkup}
  </div>`);
  const page = document.querySelector('.overview-page');
  const host = document.querySelector('#site-header .header-actions');
  if (host) {
    const bell=document.createElement('button');
    bell.type='button';
    bell.className='mobile-reminder-btn mobile-only-chrome';
    bell.classList.toggle('has-pending',state.stats.pending>0);
    bell.setAttribute('aria-label','今日提醒');
    bell.innerHTML='<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21a2.5 2.5 0 0 0 4 0"/></svg>';
    bell.addEventListener('click', () => {
      const owner = state.bootOwner;
      reminder(() => page.isConnected && owner === state.bootOwner, true);
    });
    host.prepend(bell);
  }
  if (!records.length) return;
  page.recaps = createPhoneRecaps(options);
  page.querySelector('#overview-reel').append(page.recaps.root);
  page.querySelector('.phone-view-all').addEventListener('click', () => openActions(() => {
    const actions = document.querySelector('.actions-page');
    if (actions) actions.dataset.mobileActionsView = 'verified';
  }));
}
