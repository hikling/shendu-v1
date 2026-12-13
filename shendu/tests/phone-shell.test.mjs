import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const asset = name => readFile(new URL('../public/' + name, import.meta.url), 'utf8');
const motion = await asset('glass-motion.js');
const app = await asset('app.js');
const settle = () => new Promise(resolve => setImmediate(resolve));

// Exercise the app's phone handlers with the same window and controls as the shell.
function phoneHandler(root, name, context) {
  const start = app.indexOf(`function ${name}(`);
  const end = app.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start);
  const factory = root.ownerDocument.defaultView.Function(...Object.keys(context),
    app.slice(start, end + 2) + ';return ' + name);
  return factory(...Object.values(context));
}

async function shell(t, markup, route, width) {
  const {window} = new JSDOM(`<div id="app"><div class="app-shell">
    <header id="site-header"><nav class="header-nav">
      <button class="header-link active" data-nav="${route}"></button>
    </nav><div class="header-actions"></div></header>
    <main>${markup}</main></div></div><div id="modal-root"></div>`, {
    pretendToBeVisual: true, runScripts: 'outside-only', url: 'http://localhost/' + route
  });
  t.after(() => window.close());
  window.innerWidth = width;
  window.matchMedia = query => ({
    matches: query === '(prefers-reduced-motion: reduce)' ||
      (query === '(max-width: 760px)' && window.innerWidth <= 760)
  });
  window.eval(motion);
  await settle();
  return {
    find: selector => window.document.querySelector(selector),
    all: selector => [...window.document.querySelectorAll(selector)],
    resize(next) {
      window.innerWidth = next;
      window.dispatchEvent(new window.Event('resize'));
    }
  };
}

test('phone stylesheets only apply within the phone breakpoint', async t => {
  const {window} = new JSDOM(await asset('index.html'));
  t.after(() => window.close());
  const links = [...window.document.querySelectorAll('link[href^="/phone-"]')];
  assert.deepEqual(links.map(link => link.pathname || link.getAttribute('href').split('?')[0]), [
    '/phone-reviews.css', '/phone-pages.css', '/phone-finance.css', '/phone-palettes.css'
  ]);
  for (const link of links) {
    assert.equal(link.media, '(max-width: 760px)');
    const style = window.document.createElement('style');
    style.textContent = await asset(link.getAttribute('href').slice(1).split('?')[0]);
    window.document.head.append(style);
    const rules = [...style.sheet.cssRules];
    assert.ok(rules.length > 0);
    for (const rule of rules) assert.equal(rule.conditionText, '(max-width: 760px)');
  }
});

test('a guarded phone workspace selection keeps its destination until confirmation', async t => {
  const {find} = await shell(t, '<section class="workspace-page workspace-settings"><header class="workspace-hero"></header></section>', 'settings', 390);
  const root = find('#app');
  const visits = [];
  let confirm;
  root.addEventListener('phone-workspace-nav', phoneHandler(root, 'openPhoneWorkspace', {
    closeHeaderMenus() {},
    attemptNavigate(next) { confirm = next; },
    navigate(route) { visits.push(route); }
  }));
  find('[data-mobile-ws-nav="backup"]').click();
  assert.deepEqual(visits, []);
  confirm();
  assert.deepEqual(visits, ['backup']);
});

test('the manual reminder belongs to the overview even when resizing removes its bell', async t => {
  const {find, resize} = await shell(t, '<div class="overview-page"><button data-overview-type="daily"></button></div>', 'overview', 390);
  const root = find('#app');
  let current;
  const sync = phoneHandler(root, 'syncPhoneOverview', {
    $: (selector, parent = root) => parent.querySelector(selector),
    $$: (selector, parent = root) => [...parent.querySelectorAll(selector)],
    state: {bootOwner: Symbol(), records: [], stats: {pending: 0}},
    today: () => '2026-12-12',
    openAccountReminder(check, manual) { if (manual) current = check; }
  });
  sync();
  find('.mobile-reminder-btn').click();
  resize(761);
  sync();
  assert.equal(find('.mobile-reminder-btn'), null);
  assert.equal(current(), true);
  find('.overview-page').remove();
  assert.equal(current(), false);
});

test('phone finance controls keep the original form and reset the view on wide screens', async t => {
  const {find, all, resize} = await shell(t, `<div class="finance-page">
    <div class="finance-hero-actions"></div><div class="finance-studio">
    <div class="finance-summary"></div><form data-finance-create><textarea>午餐</textarea></form>
    <form class="finance-filters"><input name="kind" value="expense"></form>
    </div></div>`, 'finance', 761);
  const note = find('textarea');
  assert.equal(find('.mobile-only-chrome'), null);
  resize(760);
  assert.equal(find('.mobile-ios-tab[aria-current="page"]').dataset.mobileTab, 'finance');
  assert.equal(find('.mobile-fin-filter-toggle').getAttribute('aria-expanded'), 'true');
  const tools = find('.mobile-fin-tools-toggle');
  assert.equal(tools.getAttribute('aria-expanded'), 'false');
  tools.click();
  assert.equal(tools.getAttribute('aria-expanded'), 'true');
  find('[data-mobile-fin-tab="write"]').click();
  assert.equal(find('.finance-page').dataset.mobileFinView, 'write');
  assert.equal(find('[data-mobile-fin-tab][aria-pressed="true"]').dataset.mobileFinTab, 'write');
  assert.equal(note.ownerDocument.activeElement, note);
  note.value = '午餐和水果';
  resize(761);
  assert.equal(find('.mobile-ios-tabbar').hidden, true);
  assert.equal(find('[data-mobile-fin-view]'), null);
  assert.equal(find('textarea'), note);
  assert.equal(note.value, '午餐和水果');
  resize(390);
  await settle();
  assert.equal(all('.mobile-fin-seg').length, 1);
  assert.equal(all('.mobile-fin-tools-toggle').length, 1);
  assert.equal(find('.finance-page').dataset.mobileFinView, 'ledger');
  assert.equal(find('[data-mobile-fin-tab][aria-pressed="true"]').dataset.mobileFinTab, 'ledger');
});

test('phone history chips reflect and update the original filter without duplicate changes', async t => {
  const {find, all, resize} = await shell(t, `<div class="history-page">
    <form class="history-filters"><select id="history-type">
    <option value="all">全部</option><option selected value="weekly">每周</option>
    </select></form></div>`, 'history', 390);
  const select = find('#history-type');
  const events = [];
  for (const name of ['input', 'change']) select.addEventListener(name, () => events.push(name));
  assert.equal(find('[data-mobile-history-type="weekly"]').getAttribute('aria-pressed'), 'true');
  find('[data-mobile-history-type="all"]').click();
  find('[data-mobile-history-type="all"]').click();
  assert.deepEqual(events, ['input', 'change']);
  assert.equal(select.value, 'all');
  select.value = 'weekly';
  resize(320);
  await settle();
  assert.equal(all('.mobile-history-chips').length, 1);
  assert.equal(find('[data-mobile-history-type][aria-pressed="true"]').dataset.mobileHistoryType, 'weekly');
});

function swipe(target, ...points) {
  const {Event} = target.ownerDocument.defaultView;
  for (const [i, point] of [...points, null].entries()) {
    const event = new Event(!point ? 'touchend' : i === 0 ? 'touchstart' : 'touchmove', {bubbles: true});
    event.touches = point ? [{clientX: point[0], clientY: point[1]}] : [];
    target.dispatchEvent(event);
  }
}

test('the dock follows vertical finger travel and leaves horizontal drags, typing and dialogs alone', async t => {
  const {find, resize} = await shell(t, '<div class="overview-page"><input></div>', 'overview', 390);
  const content = find('main'), root = find('html'), dock = find('.mobile-ios-tabbar');
  const handle = find('.phone-nav-handle');
  const {KeyboardEvent, WheelEvent} = root.ownerDocument.defaultView;
  assert.equal(root.dataset.phoneNav, 'closed');
  assert.equal(dock.inert, true);
  assert.equal(handle.hidden, false);
  swipe(content, [30, 80], [33, 70]);
  swipe(content, [30, 80], [90, 68], [91, 25]);
  assert.equal(root.dataset.phoneNav, 'closed');
  swipe(content, [30, 80], [31, 48]);
  assert.equal(root.dataset.phoneNav, 'open');
  assert.equal(dock.inert, false);
  assert.equal(handle.hidden, true);
  swipe(content, [30, 80], [31, 125]);
  assert.equal(root.dataset.phoneNav, 'closed');
  handle.click();
  assert.equal(root.dataset.phoneNav, 'open');
  find('input').focus();
  assert.equal(root.dataset.phoneNav, 'closed');
  assert.equal(handle.hidden, true);
  swipe(content, [30, 80], [31, 30]);
  assert.equal(root.dataset.phoneNav, 'closed');
  find('input').blur();
  await settle();
  assert.equal(handle.hidden, false);
  find('#modal-root').innerHTML = '<div class="modal"></div>';
  swipe(find('.modal'), [100, 90], [102, 40]);
  assert.equal(root.dataset.phoneNav, 'closed');
  find('.modal').remove();
  content.dispatchEvent(new WheelEvent('wheel', {bubbles: true, deltaY: 26}));
  assert.equal(root.dataset.phoneNav, 'open');
  content.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
  assert.equal(root.dataset.phoneNav, 'closed');
  assert.equal(root.ownerDocument.activeElement, handle);
  resize(761);
  await settle();
  assert.equal(dock.inert, false);
  assert.equal(find('.phone-nav-handle'), null);
  assert.equal(root.dataset.phoneNav, undefined);
  swipe(content, [30, 80], [31, 30]);
  assert.equal(root.dataset.phoneNav, undefined);
  resize(760);
  await settle();
  assert.equal(root.dataset.phoneNav, 'closed');
  find('.phone-nav-handle').click();
  assert.equal(root.dataset.phoneNav, 'open');
});

test('a new page closes the dock and review gestures target only the chapter footer', async t => {
  const {find, all} = await shell(t, '<div class="overview-page"></div>', 'overview', 390);
  const handle = find('.phone-nav-handle'), root = find('html');
  handle.click();
  assert.equal(root.dataset.phoneNav, 'open');
  find('#app').innerHTML = `<div class="app-shell daily-immersive"><div class="daily-flow" data-mobile-chapters="true">
    <div id="daily-editor"><textarea readonly></textarea><textarea></textarea>
      <footer class="daily-flow-footer"><button>返回</button></footer>
    </div></div></div>`;
  await settle();
  const footer = find('.daily-flow-footer');
  assert.equal(root.dataset.phoneNav, 'closed');
  assert.equal(footer.inert, true);
  assert.equal(find('.mobile-ios-tabbar').hidden, true);
  assert.equal(all('.phone-nav-handle').length, 1);
  assert.match(handle.getAttribute('aria-label'), /章节/);
  swipe(find('textarea:not([readonly])'), [10, 130], [10, 88]);
  assert.equal(root.dataset.phoneNav, 'closed');
  swipe(find('textarea[readonly]'), [10, 130], [10, 88]);
  assert.equal(footer.inert, false);
  assert.equal(root.dataset.phoneNav, 'open');
  find('.daily-flow').click();
  assert.equal(root.dataset.phoneNav, 'closed');
  handle.click();
  assert.equal(root.ownerDocument.activeElement, find('footer button'));
});

test('finance menus, select lists and popovers keep gestures and Escape while open', async t => {
  const {find} = await shell(t, '<div class="finance-page"></div>', 'finance', 390);
  const root = find('html'), doc = root.ownerDocument;
  const {KeyboardEvent, WheelEvent} = doc.defaultView;
  for (const role of ['menu', 'listbox', 'dialog']) {
    const surface = doc.createElement('div');
    surface.setAttribute('role', role);
    surface.dataset.state = 'open';
    surface.tabIndex = -1;
    doc.body.append(surface);
    surface.focus();
    swipe(surface, [70, 130], [68, 58]);
    surface.dispatchEvent(new WheelEvent('wheel', {bubbles: true, deltaY: 90}));
    assert.equal(root.dataset.phoneNav, 'closed', role);
    surface.remove();
    find('.phone-nav-handle').click();
    assert.equal(root.dataset.phoneNav, 'open');
    doc.body.append(surface);
    surface.focus();
    surface.dispatchEvent(new KeyboardEvent('keydown', {bubbles: true, key: 'Escape'}));
    assert.equal(doc.activeElement, surface, role);
    assert.equal(root.dataset.phoneNav, 'open', role);
    surface.remove();
    swipe(find('main'), [38, 45], [39, 90]);
    assert.equal(root.dataset.phoneNav, 'closed');
  }
});
