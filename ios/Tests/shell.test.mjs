import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {installShell} from '../../shendu/iphone/web/shell.js';

const {JSDOM} = createRequire(new URL('../../shendu/package.json', import.meta.url))('jsdom');
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, navigate) {
  const {window} = new JSDOM('<div id="app"></div><div id="modal-root"></div>');
  t.after(() => window.close());
  const doc = window.document;
  const find = selector => doc.querySelector(selector);
  const all = selector => [...doc.querySelectorAll(selector)];
  const app = find('#app');
  const visits = [], mounts = [];
  let route;
  installShell({
    navigate: navigate || (value => visits.push(value)),
    getRoute() { mounts.push(route); return route; }
  }, doc);
  async function render(next, markup, className = '') {
    route = next;
    app.innerHTML = `<div class="app-shell ${className}">
      <header id="site-header">
        <nav class="header-nav"><button data-nav="finance">收支</button>
          <span data-header-action-count><span class="header-count">3</span></span></nav>
        <div class="header-actions"><span class="header-avatar">小</span></div>
      </header><main id="main-content">${markup}</main></div>`;
    await settle();
  }
  return {window, doc, find, all, app, visits, mounts, render};
}

test('one native activation per tap, including nested icons, without header proxies', async t => {
  const {window, find, all, app, visits, render} = fixture(t);
  assert.equal(find('.mobile-ios-tabbar'), null);
  await render('overview', '<section class="overview-page"></section>');
  const bar = find('#app > .mobile-ios-tabbar');
  assert.equal(bar.previousElementSibling, find('.app-shell'));
  assert.equal(bar.hidden, false);
  assert.equal(find('[aria-current="page"]').dataset.mobileTab, 'overview');
  assert.deepEqual(all('[data-mobile-tab]').map(node => node.dataset.mobileTab),
    ['overview', 'finance', 'actions', 'history', 'date-marks']);
  const target = find('[data-mobile-tab="finance"] svg path');
  const clicks = [];
  app.addEventListener('click', event => clicks.push(event.target));
  for (const type of ['pointerdown', 'touchstart', 'touchend', 'pointerup']) {
    target.dispatchEvent(new window.Event(type, {bubbles: true}));
  }
  assert.deepEqual(visits, []);
  target.dispatchEvent(new window.MouseEvent('click', {bubbles: true, detail: 1}));
  assert.deepEqual(visits, ['finance']);
  assert.deepEqual(clicks, [target]);
  find('[data-mobile-tab="history"]').click();
  find('.mobile-top-space-btn').click();
  assert.deepEqual(visits, ['finance', 'history', 'settings']);
  assert.equal(find('.mobile-top-space-avatar').textContent, '小');
  app.inert = true;
  find('[data-mobile-tab="actions"]').click();
  assert.equal(visits.length, 3);
  app.inert = false;
  find('[data-mobile-tab="actions"]').click();
  assert.equal(visits.at(-1), 'actions');
});

test('scroll, focus, badge refresh and ordinary DOM updates leave the dock mounted', async t => {
  const {window, find, all, app, mounts, render} = fixture(t);
  await render('finance-annual', '<section class="finance-page finance-annual-page"><input></section>');
  const bar = find('.mobile-ios-tabbar');
  const badge = find('[data-mobile-tab-badge]');
  assert.equal(find('[aria-current="page"]').dataset.mobileTab, 'finance');
  assert.equal(find('.mobile-fin-seg'), null);
  assert.equal(badge.textContent, '3');
  find('input').focus();
  const main = find('main');
  for (const type of ['scroll', 'touchstart', 'touchmove', 'touchend', 'wheel']) {
    const event = new window.Event(type, {bubbles: true, cancelable: true});
    event.touches = [{clientX: 20, clientY: type === 'touchmove' ? 120 : 30}];
    assert.equal(main.dispatchEvent(event), true);
  }
  find('[data-header-action-count]').textContent = '';
  main.append(window.document.createElement('section'));
  app.append(window.document.createElement('aside'));
  await settle();
  assert.equal(badge.hidden, true);
  find('[data-header-action-count]').innerHTML = '<span class="header-count">12</span>';
  await settle();
  assert.equal(badge.textContent, '12');
  assert.equal(badge.hidden, false);
  assert.equal(find('.mobile-ios-tabbar'), bar);
  assert.equal(bar.hidden, false);
  assert.ok(!bar.inert);
  assert.equal(find('.phone-nav-handle'), null);
  assert.equal(all('.mobile-top-space-btn').length, 1);
  assert.deepEqual(mounts, ['finance-annual']);
});

test('review owns its footer through scrolling, locking and sign-out', async t => {
  const {window, find, app, visits, render} = fixture(t);
  await render('overview', '<section class="overview-page"></section>');
  const previous = find('[data-mobile-tab="history"]');
  await render('daily', `<div class="daily-flow" data-mobile-chapters="true">
    <div id="daily-editor"><textarea readonly>历史记录</textarea>
      <footer class="daily-flow-footer"><button data-daily-back>返回</button>
      <button data-daily-next disabled>下一章</button></footer>
    </div></div>`, 'daily-immersive');
  previous.click();
  assert.deepEqual(visits, []);
  assert.equal(find('.mobile-ios-tabbar, .phone-nav-handle, #save-draft, .mobile-review-top-save'), null);
  const footer = find('.daily-flow-footer');
  const input = find('textarea');
  input.focus();
  input.dispatchEvent(new window.WheelEvent('wheel', {deltaY: 90, bubbles: true}));
  input.dispatchEvent(new window.Event('scroll', {bubbles: true}));
  await settle();
  assert.equal(find('.daily-flow-footer'), footer);
  assert.ok(!footer.inert && !footer.hidden);
  assert.equal(find('[data-daily-next]').disabled, true);
  assert.equal(input.readOnly, true);
  await render('history', '<section class="history-page"></section>');
  const current = find('[data-mobile-tab="date-marks"]');
  current.click();
  app.innerHTML = '<form class="auth-book"></form>';
  await settle();
  current.click();
  assert.equal(find('.mobile-only-chrome'), null);
  assert.deepEqual(visits, ['date-marks']);
});

test('server settings have a single explicit iPhone entry inside the preferences menu', async t => {
  const {render, find, all} = fixture(t);
  const workspace = '<section class="workspace-page workspace-settings"><div class="workspace-settings-menu"><button data-settings-target="guide">指南</button></div></section>';
  await render('settings', workspace);
  const entry = find('.workspace-settings-menu > a:first-child');
  assert.equal(entry.getAttribute('href'), '/.shendu/iphone-settings');
  assert.equal(entry.querySelector('strong').textContent, '服务器与显示设置');
  assert.ok(entry.nextElementSibling.matches('[data-settings-target="guide"]'));
  await render('settings', workspace);
  assert.equal(all('.iphone-settings').length, 1);
  await render('backup', workspace);
  assert.equal(find('.iphone-settings'), null);
});

test('workspace choice waits for the guarded destination, including async backup and user content', async t => {
  let pending;
  const {find, all, render} = fixture(t, value => { pending = () => render(value, page); });
  const page = '<section class="workspace-page"><header class="workspace-hero"></header><div id="content"></div></section>';
  await render('settings', page);
  const current = () => find('[data-mobile-ws-nav][aria-pressed="true"]').dataset.mobileWsNav;
  for (const route of ['backup', 'users', 'settings']) {
    const original = current();
    find(`[data-mobile-ws-nav="${route}"]`).click();
    assert.equal(current(), original);
    await pending();
    find('#content').innerHTML = '<input value="草稿">';
    await settle();
    assert.equal(current(), route);
    assert.equal(all('.mobile-workspace-tabs').length, 1);
    assert.equal(all('.mobile-ios-tabbar').length, 1);
  }
  find('.mobile-workspace-close').click();
  await pending();
  assert.equal(find('[aria-current="page"]').dataset.mobileTab, 'overview');
});

test('ledger hints disappear without suppressing sync, import, loading or error feedback', async t => {
  const {find, render} = fixture(t);
  const monthly = '共 6 天记录 · 点击日期卡牌展开明细；上方总计与月度图表按整月计算。';
  const html = text => `<section class="finance-page"><div class="finance-ledger">
    <p data-finance-status role="status">${text}</p></div></section>`;
  await render('finance', '<div id="finance-workspace">' + html(monthly) + '</div>');
  const status = find('[data-finance-status]');
  assert.equal(status.hidden, true);
  for (const [message, hidden] of [
    ['正在整理账目…', false],
    ['明细显示 2026-12 整月；上方总计与月度图表按整月计算。', true],
    ['已显示本机账目，正在同步…', false],
    [monthly.replace('共', '已加载'), true],
    ['正在本地识别截图…', false],
    ['截图已识别，未保存图片。请核对后确认入账。', false]
  ]) {
    status.textContent = message;
    await settle();
    assert.equal(status.hidden, hidden, message);
    assert.equal(status.textContent, message);
  }
  status.classList.add('is-error');
  status.textContent = monthly;
  await settle();
  assert.equal(status.hidden, false);
  find('#finance-workspace').innerHTML = html('2026 年共有 3 个月有记录 · 点击月份展开当月收支明细。');
  await settle();
  assert.equal(find('[data-finance-status]').hidden, true);
  status.classList.remove('is-error');
  status.textContent = monthly;
  await settle();
  assert.equal(status.hidden, false, 'detached pages must be released');
});

test('finance tools and all three views preserve the draft and focus on the first tap', async t => {
  const {doc, find, all, mounts, render} = fixture(t);
  await render('finance', '<div id="finance-workspace"></div>');
  const host = find('#finance-workspace');
  const page = `<section class="finance-page"><div class="finance-hero-actions"></div>
    <div class="finance-studio"><div class="finance-summary"></div>
      <form data-finance-create><textarea name="text">早餐</textarea></form></div>
    <form class="finance-filters"><input name="kind" value="expense"></form>
    <button data-focus-entry>记一笔</button><div data-finance-entries></div></section>`;
  host.innerHTML = page;
  await settle();
  const note = find('textarea');
  const tools = find('.mobile-fin-tools-toggle');
  const filter = find('.mobile-fin-filter-toggle');
  const selected = () => find('[data-mobile-fin-tab][aria-pressed="true"]').dataset.mobileFinTab;
  assert.equal(selected(), 'ledger');
  assert.equal(tools.getAttribute('aria-expanded'), 'false');
  assert.equal(filter.getAttribute('aria-expanded'), 'true');
  tools.click();
  filter.click();
  assert.equal(tools.getAttribute('aria-expanded'), 'true');
  assert.equal(filter.getAttribute('aria-expanded'), 'false');
  find('[data-mobile-fin-tab="write"]').click();
  assert.equal(doc.activeElement, note);
  note.value = '早餐和水果';
  find('[data-mobile-fin-tab="charts"]').click();
  find('[data-finance-entries]').innerHTML = '<div>已刷新</div>';
  host.append(doc.createElement('aside'));
  await settle();
  assert.equal(selected(), 'charts');
  assert.equal(find('textarea'), note);
  assert.equal(note.value, '早餐和水果');
  assert.equal(all('.mobile-fin-seg').length, 1);
  find('[data-mobile-fin-tab="ledger"]').click();
  const views = [];
  host.addEventListener('click', () => views.push(find('.finance-page').dataset.mobileFinView));
  find('[data-focus-entry]').click();
  assert.deepEqual(views, ['write']);
  assert.equal(selected(), 'write');
  host.innerHTML = page;
  await settle();
  assert.equal(selected(), 'ledger');
  assert.equal(all('.mobile-fin-tools-toggle').length, 1);
  assert.deepEqual(mounts, ['finance']);
});

test('history uses one native input/change pair per new filter and keeps the original select', async t => {
  const {window, find, all, render} = fixture(t);
  await render('history', `<section class="history-page">
    <div class="history-filters"><select id="history-type">
      <option value="all">全部</option><option selected value="weekly">每周</option>
    </select></div><div id="history-record-grid"></div></section>`);
  const type = find('#history-type');
  const events = [];
  const selected = () => find('[data-mobile-history-type][aria-pressed="true"]').dataset.mobileHistoryType;
  assert.equal(selected(), 'weekly');
  assert.equal(all('[data-mobile-history-type]').length, 7);
  for (const name of ['input', 'change']) type.addEventListener(name, () => events.push(name));
  find('[data-mobile-history-type="all"]').click();
  find('[data-mobile-history-type="all"]').click();
  assert.deepEqual(events, ['input', 'change']);
  assert.equal(type.value, 'all');
  assert.equal(selected(), 'all');
  type.value = 'weekly';
  type.dispatchEvent(new window.Event('change', {bubbles: true}));
  find('#history-record-grid').innerHTML = '<button>每周复盘</button>';
  await settle();
  assert.equal(find('#history-type'), type);
  assert.equal(selected(), 'weekly');
});

test('verified action return and date segments operate on the current mounted page', async t => {
  const {find, render} = fixture(t);
  await render('actions', `<section class="actions-page" data-mobile-actions-view="verified">
    <header class="actions-hero"></header><div class="archive-section-count"><strong>2</strong></div>
    <div class="archive-section-count"><strong>7</strong></div></section>`);
  assert.equal(find('[data-mobile-actions-tab="verified"]').getAttribute('aria-pressed'), 'true');
  assert.equal(find('[data-v-count]').textContent, '7');
  assert.equal(find('[data-p-count]').textContent, '2');
  find('[data-p-count]').click();
  assert.equal(find('.actions-page').dataset.mobileActionsView, 'pending');
  await render('date-marks', `<div id="date-marks-workspace"><section class="date-marks-page workspace-page">
    <header class="date-marks-hero"></header><div data-date-calendar></div></section></div>`);
  const calendar = find('[data-date-calendar]');
  assert.equal(find('.date-marks-page').dataset.mobileMarksView, 'list');
  find('[data-mobile-marks-tab="calendar"]').click();
  assert.equal(find('.date-marks-page').dataset.mobileMarksView, 'calendar');
  assert.equal(find('[data-date-calendar]'), calendar);
  assert.equal(find('.mobile-workspace-tabs'), null);
});

test('desktop motion enhances glass without installing phone controls at any width', async t => {
  const source = await readFile(new URL('../../shendu/public/glass-motion.js', import.meta.url), 'utf8');
  const {window} = new JSDOM(`<div id="app"><div class="app-shell">
    <header id="site-header"><div class="header-actions"></div></header>
    <main id="main-content"><section class="history-page"><div class="history-filters"></div></section></main>
    </div></div>`, {runScripts: 'outside-only'});
  t.after(() => window.close());
  window.innerWidth = 1440;
  window.matchMedia = query => ({matches: query === '(max-width: 760px)' && window.innerWidth <= 760});
  window.eval(source);
  await settle();
  const filters = window.document.querySelector('.history-filters');
  assert.ok(filters.hasAttribute('data-glass-interactive'));
  assert.ok(filters.hasAttribute('data-sd-reveal'));
  window.innerWidth = 390;
  window.dispatchEvent(new window.Event('resize'));
  await settle();
  assert.equal(window.document.querySelector('.mobile-only-chrome, .mobile-ios-tabbar, .phone-nav-handle'), null);
});
