// Phone-only additions to the mounted archive. The native filters, record
// buttons and eligibility checks keep their original owners.
const glyphs = {
  daily: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.3 1.3M17.7 17.7 19 19M5 19l1.3-1.3M17.7 6.3 19 5',
  weekly: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4M17 3v4M3 10h18M7 15h2m4 0h3',
  monthly: 'M20.4 14A8.7 8.7 0 0 1 10 3.6 8.7 8.7 0 1 0 20.4 14Z',
  quarterly: 'M5 21V4c4-3 10 3 14 0v10c-4 3-10-3-14 0',
  yearly: 'M12 2.5l2.8 6 6.7.9-4.9 4.7 1.2 6.6-5.8-3.2-5.8 3.2 1.2-6.6-4.9-4.7 6.7-.9Z',
  decision: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-12.4 3.5 2-5 4.9-2-2 5Z',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3.2 2',
  checked: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-13 0 2.7 2.8 5.6-5.9',
  overdue: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7.7v5.2m0 3h.01',
  search: 'M17.8 10.4a7.4 7.4 0 1 1-14.8 0 7.4 7.4 0 0 1 14.8 0ZM16 16l5 5',
  filter: 'M3.5 7.5h8m4 0h5m-7.7 0a2.2 2.2 0 1 1 4.4 0 2.2 2.2 0 0 1-4.4 0ZM3.5 16.5h3m6 0h8m-14 0a2.2 2.2 0 1 1 4.4 0 2.2 2.2 0 0 1-4.4 0Z'
};

function icon(target, name) {
  if (!target || !Object.hasOwn(glyphs, name)) return;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = target.ownerDocument.createElementNS(ns, 'svg');
  const path = target.ownerDocument.createElementNS(ns, 'path');
  svg.setAttribute('class', 'phone-archive-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', glyphs[name]);
  svg.append(path);
  target.prepend(svg);
}

function disclosure(page, className, controls) {
  const button = page.ownerDocument.createElement('button');
  button.type = 'button';
  button.className = className;
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', controls);
  button.addEventListener('click', () => {
    button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
  });
  return button;
}

function syncFilters(page) {
  const filters = page.querySelector('.history-filters');
  if (!filters) return;
  let button = filters.querySelector('.phone-history-filter');
  if (!button) {
    button = disclosure(page, 'phone-history-filter', 'history-type history-year history-month');
    button.textContent = '筛选';
    icon(button, 'filter');
    icon(filters.querySelector('.history-search-input-wrap'), 'search');
    filters.insertBefore(button, filters.children[1] || null);
  }
  const filtered = [...filters.querySelectorAll('select')].some(select => select.value !== 'all');
  button.classList.toggle('is-set', filtered);
}

// Only shorten the shipped defaults. Custom template text and the original
// button nodes, listeners and disabled states survive every resize.
function compactLabel(target, original, compact) {
  const text = target?.firstChild;
  if (text?.nodeType !== 3 || text.data.trim() !== original) return;
  target.dataset.phoneOriginalLabel = text.data;
  text.data = text.data.replace(original, compact);
}

function actionDetails(card, record) {
  const category = card.querySelector('.history-category');
  const copy = card.querySelector('.action-archive-copy');
  const heading = copy?.querySelector('h3');
  const period = copy?.querySelector('.action-record-period') || heading;
  if (category && period) {
    const origin = card.ownerDocument.createElement('span');
    origin.className = 'phone-action-period';
    origin.textContent = period.textContent.replace(/^(\d{4}年\d+月\d+日) 星期[日一二三四五六]$/, '$1');
    category.after(origin);
  }
  if (heading && heading.textContent.trim() === card.querySelector('.action-reading-plan p')?.textContent.trim()) {
    copy.classList.add('phone-duplicate-title');
  }
  compactLabel(card.querySelector('[data-open-record]'), '查看原复盘与验证结果', '原复盘');
  compactLabel(card.querySelector('[data-open-action]:enabled'), '提交验证结果', '提交验证');
  compactLabel(card.querySelector('.verification-times > div:first-child small'), '预期验证日期', '预期');
  compactLabel(card.querySelector('.verification-times > div:nth-child(2) small'), '实际验证时间', '实际');
  icon(card.querySelector('.verification-times > div:first-child'), 'weekly');
  icon(card.querySelector('.verification-times > div:nth-child(2)'), 'clock');

  const outcome = card.querySelector('.action-reading-outcome');
  if (record.status !== 'verified' || !outcome) return;
  const button = disclosure(card, 'phone-action-result', outcome.id || 'phone-outcome-' + record.id);
  if (!outcome.id) {
    outcome.id = button.getAttribute('aria-controls');
    outcome.setAttribute('data-phone-outcome', '');
  }
  const label = card.ownerDocument.createElement('b');
  const preview = card.ownerDocument.createElement('span');
  const title = outcome.querySelector('h4')?.textContent || '结果';
  label.textContent = title;
  preview.textContent = outcome.querySelector('p')?.textContent || '';
  button.append(label, preview);
  button.addEventListener('click', () => {
    label.textContent = button.getAttribute('aria-expanded') === 'true' ? '收起详情' : title;
  });
  card.querySelector('.action-reading').before(button);
}

function restoreArchive(page) {
  for (const button of page.querySelectorAll('.phone-history-filter,.phone-action-result')) {
    const card = button.closest('.action-archive-card');
    if (button === page.ownerDocument.activeElement) {
      (card?.querySelector('[data-open-record]') || page.querySelector('.history-year-filter [role="combobox"], #history-search'))?.focus({preventScroll: true});
    }
    button.remove();
  }
  for (const outcome of page.querySelectorAll('[data-phone-outcome]')) {
    outcome.removeAttribute('id');
    outcome.removeAttribute('data-phone-outcome');
  }
  for (const copy of page.querySelectorAll('.phone-duplicate-title')) copy.classList.remove('phone-duplicate-title');
  for (const node of page.querySelectorAll('[data-phone-original-label]')) {
    node.firstChild.data = node.dataset.phoneOriginalLabel;
    delete node.dataset.phoneOriginalLabel;
  }
  for (const extra of page.querySelectorAll('.phone-archive-icon,.phone-action-period')) extra.remove();
}

export function syncPhoneArchives({records, root = document}) {
  const page = root.querySelector('.history-page,.actions-page');
  if (!page) return;
  if (!page.ownerDocument.defaultView.matchMedia?.('(max-width: 760px)').matches) {
    restoreArchive(page);
    return;
  }
  syncFilters(page);
  const byId = new Map(records.map(record => [record.id, record]));
  for (const link of page.querySelectorAll('[data-open-record]')) {
    const card = link.closest('.history-record,.action-archive-card');
    const record = byId.get(link.dataset.openRecord);
    if (!card || !record || card.querySelector('.phone-archive-icon')) continue;
    icon(card.querySelector('.history-category'), record.type);
    const status = card.querySelector('.history-status,.action-state');
    icon(status, status?.matches('.verified,.completed') ? 'checked' : status?.matches('.overdue') ? 'overdue' : 'clock');
    if (card.matches('.action-archive-card')) actionDetails(card, record);
  }
}
