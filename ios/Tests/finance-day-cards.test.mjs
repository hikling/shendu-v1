import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from './dom.mjs';
import {mountFinanceAnnualPage, mountFinancePage} from '../../shendu/public/finance-ui.js';

const css = readFileSync(new URL('../../shendu/iphone/web/phone-finance.css', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const entry = (id, date, amountCents) => ({
  id, date, amountCents, kind: 'expense', purpose: '午餐', version: 1, receiptIds: []
});
const totals = {count: 3, expenseCents: 4500, netExpenseCents: 4500, incomeCents: 0, refundCents: 0};
const data = {
  entries: [entry('a', '2026-12-17', 1000), entry('b', '2026-12-17', 1500), entry('c', '2026-12-16', 2000)],
  categories: [], summary: totals, expenseCategoryTotals: [], trend: [],
  monthSummaries: [{...totals, month: '2026-12', dayCount: 2, topCategories: []}]
};

async function fixture(t, mount) {
  const {window} = new JSDOM('<main></main>');
  const {document} = window;
  const container = document.querySelector('main');
  const controller = mount(container, {
    today: () => '2026-12-17',
    renderMarkup: (node, html) => { node.innerHTML = html; },
    request: async path => path.startsWith('/api/finance?') ? data : {}
  });
  t.after(() => { controller.dispose(); window.close(); });
  await flush();
  // jsdom skips @media screen. Apply the actual phone declarations in order
  // with concrete colors so the computed styles distinguish a card from a list.
  const sheet = document.createElement('style');
  document.head.append(sheet);
  sheet.textContent = css.replaceAll('var(--m-radius)', '22px')
    .replaceAll('var(--m-glass-surface)', '#fafafa').replaceAll('var(--m-glass-elevated)', '#edf6ff')
    .replaceAll('var(--m-rim)', '#fff').replaceAll('var(--m-pad)', '16px');
  sheet.textContent = [...sheet.sheet.cssRules].filter(rule => rule.conditionText === 'screen')
    .flatMap(group => [...group.cssRules]).map(rule => rule.cssText).join('\n');
  return {container, style: node => window.getComputedStyle(node)};
}

function checkDays({container, style}, selector) {
  const days = [...container.querySelectorAll(selector)];
  assert.equal(days.length, 2);
  const list = days[0].parentElement;
  assert.ok(parseFloat(style(list).gap) > 0);
  assert.equal(style(list).backgroundColor, 'rgba(0, 0, 0, 0)');
  for (const day of days) {
    assert.equal(style(day).backgroundColor, 'rgb(250, 250, 250)');
    assert.ok(parseFloat(style(day).borderRadius) > 0);
    assert.ok(parseFloat(style(day).paddingLeft) > 0);
  }
  return days;
}

test('the phone ledger keeps each date independently framed and opens only that day', async t => {
  const page = await fixture(t, mountFinancePage);
  const cards = checkDays(page, '[data-finance-day-card]');
  assert.deepEqual(cards.map(card => card.dataset.financeDayCard), ['2026-12-17', '2026-12-16']);
  assert.match(cards[0].textContent, /25\.00/);
  cards[0].click();
  const selected = page.container.querySelector('[data-finance-day-card][aria-expanded="true"]');
  assert.equal(page.style(selected).backgroundColor, 'rgb(237, 246, 255)');
  assert.equal(page.container.querySelectorAll('[data-finance-day-detail] .finance-entry').length, 2);
  selected.click();
  assert.equal(page.container.querySelector('[data-finance-day-detail]'), null);
  checkDays(page, '[data-finance-day-card]');
});

test('opening a month in the annual ledger also groups its rows by date on separate surfaces', async t => {
  const page = await fixture(t, mountFinanceAnnualPage);
  page.container.querySelector('[data-finance-month-card="2026-12"]').click();
  await flush();
  const days = checkDays(page, '.finance-spread-day');
  assert.deepEqual(days.map(day => day.querySelectorAll('.finance-spread-row').length), [2, 1]);
  assert.equal(page.style(page.container.querySelector('[data-finance-month-detail]')).backgroundColor,
    'rgba(0, 0, 0, 0)');
});
