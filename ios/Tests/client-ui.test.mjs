import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from './dom.mjs';
import {renderMarkup} from '../../shendu/iphone/web/client-ui.js';
import {installShell} from '../../shendu/iphone/web/shell.js';

const settle = () => new Promise(resolve => setImmediate(resolve));

test('daily ledger tints follow the date across filtering and expansion, including the last week of a long month', t => {
  const {doc} = page(t);
  const ledger = doc.createElement('section');
  ledger.setAttribute('data-finance-entries', '');
  doc.body.append(ledger);
  const month = Array.from({length: 31}, (_, i) => '2026-12-' + String(i + 1).padStart(2, '0'));
  const render = dates => {
    renderMarkup(ledger, '<div data-ui-native>' + dates.map(date =>
      `<button class="finance-day-card" data-finance-day-card="${date}"></button>`).join('') + '</div>');
    return [...ledger.querySelectorAll('button')].map(card =>
      ['--card-start', '--card-end'].map(name => card.style.getPropertyValue(name)).join(' '));
  };
  const colors = render(month);
  assert.equal(new Set(colors).size, month.length);
  assert.deepEqual(render([month[30], month[1]]), [colors[30], colors[1]]);
  const annual = dates => {
    renderMarkup(ledger, '<section data-finance-month-detail="2026-12" data-ui-native>' +
      dates.map(date => `<section class="finance-spread-day"><div class="finance-spread-day-stamp">
        <strong>12月${Number(date.slice(-2))}日</strong><small>3 笔流水</small></div>
        <strong>¥23.00</strong></section>`).join('') + '</section>');
    return [...ledger.querySelectorAll('.finance-spread-day')].map(card => card.style.cssText);
  };
  const spread = annual(month);
  assert.equal(new Set(spread).size, 31);
  assert.deepEqual(annual([month[30], month[1]]), [spread[30], spread[1]]);
});

test('date list refreshes keep formatted counts, ordinary dates and user text intact', t => {
  const {doc} = page(t);
  const dates = doc.createElement('section');
  dates.setAttribute('data-date-contents', '');
  doc.body.append(dates);
  for (const count of ['93', '1,234']) {
    const text = '下次周年 · 还有 ' + count + ' 天';
    renderMarkup(dates, '<ul class="date-mark-list"><li><p class="date-mark-subline">' + text + '</p>' +
      '<p class="date-mark-subline">原定于 2026年12月19日</p><p class="date-mark-subline">今日生日</p>' +
      '<p class="date-mark-note">&lt;家人&gt; 还有 15 天</p></li></ul>');
    assert.equal(dates.querySelector('.date-mark-subline').textContent, text);
    assert.equal(dates.querySelectorAll('b').length, 1);
    assert.equal(dates.querySelector('.date-mark-subline > b').textContent, count);
    assert.equal(dates.querySelector('.date-mark-note').textContent, '<家人> 还有 15 天');
    assert.equal(dates.querySelectorAll('[data-ui-mount]').length, 0);
  }
});

function page(t) {
  const {window} = new JSDOM('<div id="app"></div>');
  t.after(() => window.close());
  const doc = window.document;
  return {doc, app: doc.getElementById('app')};
}

const history = index => `<button class="history-record" data-open-record="${index}">
  <span class="history-status">已验证</span></button>`;
const action = index => `<article class="action-archive-card">
  <button data-open-record="${index}">原复盘</button><button disabled data-open-action="${index}">等待验证</button></article>`;
const list = render => Array.from({length: 150}, (_, i) => render(i)).join('');

test('sibling screens keep the same live dock, one listener and the current pending count', async t => {
  const {doc, app} = page(t);
  let route;
  const calls = [];
  installShell({getRoute: () => route, navigate: key => calls.push(key)}, doc);
  async function show(key, html, pending = 0) {
    route = key;
    renderMarkup(app, `<div class="app-shell">
      <header id="site-header">
        <div class="header-actions"><span class="header-avatar">小</span>
          <button data-menu-trigger>账号</button><div id="account-menu"></div></div>
        <span data-header-action-count>${pending}</span>
      </header><main>${html}</main></div>`);
    await settle();
  }

  await show('history', `<div class="history-page"><div class="history-record-grid">${list(history)}</div></div>`, 8);
  const original = app.querySelector('[data-mobile-tab="actions"]');
  const badge = original.querySelector('[data-mobile-tab-badge]');
  const oldCount = app.querySelector('[data-header-action-count]');
  assert.equal(badge.textContent, '8');
  assert.equal(app.querySelectorAll('[data-ui-mount], #account-menu').length, 0);
  assert.equal(app.querySelectorAll('[data-open-record]').length, 150);
  original.click();
  await show('actions', `<div class="actions-page"><div class="action-archive-grid">${list(action)}</div></div>`);
  assert.equal(app.querySelector('[data-mobile-tab="actions"]'), original);
  assert.equal(original.getAttribute('aria-current'), 'page');
  assert.equal(app.querySelectorAll('[data-ui-mount]').length, 0);
  assert.equal(app.querySelectorAll('[data-open-action]:disabled').length, 150);
  oldCount.textContent = '999';
  await settle();
  assert.ok(badge.hidden);
  app.querySelector('[data-header-action-count]').textContent = '2';
  await settle();
  assert.equal(badge.textContent, '2');
  assert.equal(app.querySelectorAll('.mobile-ios-tabbar').length, 1);
  original.click();
  app.inert = true;
  original.click();
  app.inert = false;
  await show('daily', '<div class="daily-flow"><footer class="daily-flow-footer"><button data-daily-back>返回</button></footer></div>');
  assert.ok(!original.isConnected);
  assert.equal(app.querySelector('.mobile-ios-tabbar'), null);
  original.click();
  await show('overview', '<div class="overview-page"></div>');
  const signedIn = app.querySelector('[data-mobile-tab="finance"]');
  renderMarkup(app, '<main class="auth-shell"></main>');
  await settle();
  assert.ok(!signedIn.isConnected);
  signedIn.click();
  assert.deepEqual(calls, ['actions', 'actions']);
});

test('filtered records and asynchronous lists retain their native actions with no per-row component roots', t => {
  const {app} = page(t);
  app.innerHTML = '<div id="history-record-grid"></div><div data-date-contents></div><div data-finance-entries></div>';
  const [grid, calendar, ledger] = app.children;
  const hits = [];
  app.addEventListener('click', event => hits.push(event.target.closest('button')?.textContent.trim()));
  renderMarkup(grid, list(history));
  assert.ok(grid.hasAttribute('data-ui-native'));
  renderMarkup(grid, '<p>无匹配结果</p>');
  assert.ok(!grid.hasAttribute('data-ui-native'));
  renderMarkup(grid, history(42));
  grid.querySelector('[data-open-record="42"] span').click();
  renderMarkup(calendar, '<ol class="date-mark-list"><li><article class="card date-mark-card">' +
    '<button data-date-action="edit">编辑</button></article></li></ol>');
  calendar.querySelector('button').click();
  renderMarkup(ledger, '<div class="finance-day-detail-list"><button data-entry-action="refund">登记退款</button></div>');
  ledger.querySelector('button').click();
  assert.deepEqual(hits, ['已验证', '编辑', '登记退款']);
  assert.equal(app.querySelectorAll('[data-ui-mount]').length, 0);
});
