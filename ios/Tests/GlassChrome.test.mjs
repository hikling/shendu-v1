import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

const source = readFileSync(new URL('../Shendu/GlassChrome.js', import.meta.url), 'utf8');
const tabs = ['overview', 'finance', 'actions', 'history', 'date-marks'];

function fixture(t, handler = async () => 'liquid', url = 'https://example.test/', started = false) {
  const {window} = new JSDOM(`<body class="sd-surface"><main id="app"><nav class="mobile-ios-tabbar">
    ${tabs.map((key, i) => `<button data-mobile-tab="${key}" ${i ? '' : 'aria-current="page"'}>
       ${key === 'actions' ? '<em data-mobile-tab-badge>4</em>' : 'private text'}
    </button>`).join('')}</nav></main><div id="modal-root"></div></body>`,
    {url, runScripts: 'outside-only', pretendToBeVisual: true});
  t.after(() => window.close());
  const {document, Event, DOMRect} = window;
  const app = document.getElementById('app');
  const bar = app.lastElementChild;
  const posts = [];
  const queue = [];
  window.webkit = {messageHandlers: {shenduGlass: {postMessage(info) {
    posts.push(JSON.parse(JSON.stringify(info)));
    return handler(info);
  }}}};
  const appearance = new window.EventTarget();
  window.matchMedia = query => {
    assert.equal(query, '(prefers-color-scheme: dark)');
    return appearance;
  };
  window.requestAnimationFrame = callback => queue.push(callback);
  window.ResizeObserver = class {observe() {} disconnect() {}};
  window.visualViewport = Object.assign(new window.EventTarget(), {height: window.innerHeight, scale: 1, offsetTop: 0});
  document.documentElement.style.setProperty('--m-main', '#123abc');
  function layout(node) {
    node.getBoundingClientRect = () => new DOMRect(20, 670, 350, 68);
    node.querySelectorAll('button').forEach((button, i) => {
      button.getBoundingClientRect = () => new DOMRect(25 + i * 68, 677, 68, 54);
    });
  }
  async function flush() {
    await Promise.resolve();
    queue.splice(0).forEach(run => run());
    await Promise.resolve();
    await Promise.resolve();
  }
  layout(bar);
  if (started) document.documentElement.dataset.shenduClient = 'iphone';
  window.eval(source);
  return {window, document, Event, app, bar, posts, flush, layout, appearance};
}

test('a single native surface keeps the original hit targets and sends no text or scroll events', async t => {
  const {window, Event, bar, posts, flush} = fixture(t);
  const button = bar.querySelector('button');
  let taps = 0;
  button.addEventListener('click', () => taps++);
  await flush();
  assert.equal(bar.dataset.iosMaterial, 'liquid');
  assert.deepEqual(posts[0].items.map(item => item.key), tabs);
  assert.equal(posts[0].items[0].selected, true);
  assert.equal(posts[0].items[2].count, 4);
  assert.equal(posts[0].tint, 0x123abc);
  assert.ok(!JSON.stringify(posts[0]).includes('private'));
  button.click();
  assert.equal(taps, 1);
  for (let i = 0; i < 150; i++) window.dispatchEvent(new Event('scroll'));
  window.dispatchEvent(new Event('resize'));
  await flush();
  assert.equal(posts.length, 1);
  button.removeAttribute('aria-current');
  button.nextElementSibling.setAttribute('aria-current', 'page');
  bar.querySelector('em').textContent = '7';
  await flush();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].items[1].selected, true);
  assert.equal(posts[1].items[2].count, 7);
});

function mountReview(h, locked = false) {
  h.app.innerHTML = '<section id="main-content">' +
    '<button data-daily-exit aria-label="返回" style="position:fixed;left:20px;top:73px;width:46px;height:46px">private label</button>' +
    '<article class="daily-flow"><header class="daily-flow-head"></header>' +
    '<div id="daily-editor"><textarea>private draft</textarea><footer class="daily-flow-footer">' +
    (locked ? '<button data-daily-back disabled>上一章</button>' : '<button id="save-draft">保存</button>') +
    '<button class="phone-chapter-picker">1 / 4</button><button data-daily-next>下一章</button></footer></div></article></section>';
  const back = h.app.querySelector('[data-daily-exit]');
  const bar = h.app.querySelector('footer');
  h.layout(bar);
  return {back, bar, editor: h.document.getElementById('daily-editor')};
}

test('the fixed exit and the chapter bar share one receipt, no scroll work and one guarded target', async t => {
  const h = fixture(t);
  const {back, bar} = mountReview(h);
  let taps = 0;
  back.addEventListener('click', () => taps++);
  await h.flush();
  assert.deepEqual(h.posts[0].back, {x: 20, y: 73, size: 46, disabled: false});
  assert.equal(back.dataset.iosMaterial, 'liquid');
  assert.equal(bar.dataset.iosMaterial, 'liquid');
  assert.ok(!JSON.stringify(h.posts).includes('private'));
  for (let i = 0; i < 150; i++) {
    h.window.dispatchEvent(new h.Event('scroll'));
    h.window.visualViewport.dispatchEvent(new h.Event('scroll'));
  }
  await h.flush();
  assert.equal(h.posts.length, 1);
  back.click();
  assert.equal(taps, 1);
  back.disabled = true;
  await h.flush();
  assert.equal(h.posts.at(-1).back.disabled, true);
  back.click();
  assert.equal(taps, 1);
  h.app.replaceChildren(h.bar);
  await h.flush();
  assert.equal(back.hasAttribute('data-ios-material'), false);
  assert.equal(h.bar.dataset.iosMaterial, 'liquid');
  assert.ok(!Object.hasOwn(h.posts.at(-1), 'back'));
});

test('a moving viewport and a temporarily unavailable footer keep the same safe-area exit', async t => {
  const h = fixture(t);
  const {back, bar} = mountReview(h, true);
  await h.flush();
  const anchor = h.posts.at(-1).back;
  const box = bar.getBoundingClientRect;
  for (const y of [18, 0, 118, 32]) {
    back.getBoundingClientRect = () => new h.window.DOMRect(20, y, 46, 46);
    h.window.dispatchEvent(new h.Event('resize'));
    await h.flush();
  }
  assert.equal(h.posts.length, 1);
  bar.getBoundingClientRect = () => new h.window.DOMRect(20, 724, 350, 68);
  h.window.dispatchEvent(new h.Event('resize'));
  await h.flush();
  assert.deepEqual(h.posts.at(-1).items, []);
  assert.deepEqual(h.posts.at(-1).back, anchor);
  assert.equal(back.dataset.iosMaterial, 'liquid');
  assert.equal(bar.hasAttribute('data-ios-material'), false);
  bar.getBoundingClientRect = box;
  h.window.visualViewport.offsetTop = 6;
  h.window.visualViewport.dispatchEvent(new h.Event('resize'));
  await h.flush();
  assert.equal(h.posts.length, 2);
  h.window.visualViewport.offsetTop = 0;
  h.window.visualViewport.dispatchEvent(new h.Event('scroll'));
  await h.flush();
  assert.deepEqual(h.posts.at(-1).back, anchor);
  assert.equal(bar.dataset.iosMaterial, 'liquid');
  assert.equal(h.posts.length, 3);
  h.app.inert = true;
  h.app.setAttribute('aria-hidden', 'true');
  await h.flush();
  assert.deepEqual(h.posts.at(-1), {});
  assert.equal(back.hasAttribute('data-ios-material'), false);
});

test('a partial or empty chapter bar sends only the anchored circle until its buttons return', async t => {
  const h = fixture(t);
  const {back, bar} = mountReview(h);
  await h.flush();
  const initial = h.posts.at(-1);
  const buttons = [...bar.querySelectorAll('button')];
  for (const count of [1, 3]) {
    buttons.slice(0, count).forEach(button => { button.hidden = true; });
    await h.flush();
    // Native Layout.fits accepts a standalone circle only with a zero bar.
    assert.deepEqual(h.posts.at(-1), {...initial, x: 0, y: 0, width: 0, height: 0, items: []});
    assert.equal(back.dataset.iosMaterial, 'liquid');
    assert.equal(bar.hasAttribute('data-ios-material'), false);
  }
  buttons.forEach(button => { button.hidden = false; });
  await h.flush();
  assert.deepEqual(h.posts.at(-1), initial);
  assert.equal(bar.dataset.iosMaterial, 'liquid');
  assert.equal(h.posts.length, 3);
});

test('a read-only review leaves Back to WebKit for focus or unsuitable geometry', async t => {
  const h = fixture(t, async () => 'blur');
  const {back, bar} = mountReview(h, true);
  await h.flush();
  assert.equal(back.dataset.iosMaterial, 'blur');
  assert.equal(h.posts.at(-1).items[0].key, 'previous');
  back.focus();
  await h.flush();
  assert.equal(back.hasAttribute('data-ios-material'), false);
  assert.equal(bar.dataset.iosMaterial, 'blur');
  assert.ok(!Object.hasOwn(h.posts.at(-1), 'back'));
  back.blur();
  await h.flush();
  assert.equal(back.dataset.iosMaterial, 'blur');
  for (const [x, y, w, height] of [[20, 73, 44, 50], [20, 73, 40, 40], [300, 73, 46, 46], [20, 520, 46, 46]]) {
    Object.assign(back.style, {left: x+'px', top: y+'px', width: w+'px', height: height+'px'});
    h.window.dispatchEvent(new h.Event('resize'));
    await h.flush();
    assert.equal(back.hasAttribute('data-ios-material'), false);
    assert.ok(!Object.hasOwn(h.posts.at(-1), 'back'));
  }
  assert.equal(bar.dataset.iosMaterial, 'blur');
});

test('an old full receipt cannot cover typing or a later dialog', async t => {
  let accept;
  const h = fixture(t, info => info.back ? new Promise(resolve => { accept = resolve; }) : Promise.resolve(false));
  const {back, bar, editor} = mountReview(h);
  await h.flush();
  const first = accept;
  h.document.documentElement.dataset.iosKeyboard = 'open';
  editor.dataset.iosEditing = '';
  await h.flush();
  first('liquid');
  await h.flush();
  assert.deepEqual(h.posts.at(-1).items, []);
  assert.deepEqual(h.posts.at(-1).back, h.posts[0].back);
  assert.equal(back.hasAttribute('data-ios-material'), false);
  assert.equal(bar.hasAttribute('data-ios-material'), false);
  accept('liquid');
  await h.flush();
  assert.equal(back.dataset.iosMaterial, 'liquid');
  assert.equal(bar.hasAttribute('data-ios-material'), false);
  delete editor.dataset.iosEditing;
  delete h.document.documentElement.dataset.iosKeyboard;
  await h.flush();
  accept('liquid');
  await h.flush();
  assert.equal(back.dataset.iosMaterial, 'liquid');
  const modal = h.document.getElementById('modal-root');
  modal.innerHTML = '<div class="modal"></div>';
  await h.flush();
  assert.deepEqual(h.posts.at(-1), {});
  assert.equal(back.hasAttribute('data-ios-material'), false);
  modal.replaceChildren();
  await h.flush();
  const closing = accept;
  h.app.replaceChildren(h.bar);
  await h.flush();
  closing('liquid');
  await h.flush();
  assert.equal(back.hasAttribute('data-ios-material'), false);
  assert.equal(bar.hasAttribute('data-ios-material'), false);
});

test('editing keeps only the native review header through pan, a shorter viewport, dialog and dismissal', async t => {
  const h = fixture(t);
  const {back, bar, editor} = mountReview(h);
  const root = h.document.documentElement;
  const viewport = h.window.visualViewport;
  const height = h.window.innerHeight;
  root.style.setProperty('--ios-page-height', height + 'px');
  await h.flush();
  const initial = h.posts[0];
  editor.dataset.iosEditing = '';
  editor.querySelector('textarea').focus();
  assert.equal(back.dataset.iosMaterial, 'liquid');
  assert.equal(bar.hasAttribute('data-ios-material'), false);
  await h.flush();
  const header = {...initial, x: 0, y: 0, width: 0, height: 0, items: []};
  assert.deepEqual(h.posts, [initial, header]);
  root.dataset.iosKeyboard = 'open';
  for (const size of [467, 390, 194, 422]) {
    viewport.height = h.window.innerHeight = size;
    root.dataset.iosKeyboard = size < 300 ? 'compact' : 'open';
    viewport.dispatchEvent(new h.Event('resize'));
    for (const pan of [0, 116, 233, 261, 47, 0]) {
      viewport.offsetTop = pan;
      root.style.setProperty('--ios-top', pan + 'px');
      back.style.marginTop = pan + 'px';
      back.getBoundingClientRect = () => new h.window.DOMRect(20, 73 + pan, 46, 46);
      viewport.dispatchEvent(new h.Event('scroll'));
      h.window.dispatchEvent(new h.Event('scroll'));
      await h.flush();
      assert.equal(back.dataset.iosMaterial, 'liquid');
      assert.equal(bar.hasAttribute('data-ios-material'), false);
    }
  }
  assert.deepEqual(h.posts, [initial, header], 'no keyboard height or scroll traffic');
  const modal = h.document.getElementById('modal-root');
  modal.innerHTML = '<section class="modal"></section>';
  await h.flush();
  assert.deepEqual(h.posts.at(-1), {});
  assert.ok(!back.hasAttribute('data-ios-material'));
  modal.replaceChildren();
  await h.flush();
  assert.deepEqual(h.posts.at(-1), header);
  assert.equal(back.dataset.iosMaterial, 'liquid');
  delete editor.dataset.iosEditing;
  await h.flush();
  assert.equal(h.posts.length, 4);
  viewport.height = h.window.innerHeight = height;
  delete root.dataset.iosKeyboard;
  viewport.dispatchEvent(new h.Event('resize'));
  await h.flush();
  assert.deepEqual(h.posts.at(-1), initial);
  assert.equal(bar.dataset.iosMaterial, 'liquid');
  assert.equal(back.dataset.iosMaterial, 'liquid');
  assert.ok(!JSON.stringify(h.posts).includes('private'));
});

test('a live system appearance change sends the new native tint just once with unchanged hit targets', async t => {
  const {document, Event, bar, posts, flush, appearance} = fixture(t);
  await flush();
  document.documentElement.style.setProperty('--m-main', '#88dfd1');
  appearance.dispatchEvent(new Event('change'));
  await flush();
  assert.equal(posts[1].tint, 0x88dfd1);
  assert.deepEqual(posts[1].items, posts[0].items);
  assert.equal(bar.dataset.iosMaterial, 'liquid');
  appearance.dispatchEvent(new Event('change'));
  await flush();
  assert.equal(posts.length, 2);
  document.documentElement.style.setProperty('--m-main', '#123abc');
  appearance.dispatchEvent(new Event('change'));
  await flush();
  assert.equal(posts[2].tint, posts[0].tint);
});

test('modal, keyboard and popover suppression keeps the underlying controls available afterwards', async t => {
  const {window, document, Event, app, bar, posts, flush} = fixture(t, async () => 'blur');
  await flush();
  assert.equal(bar.dataset.iosMaterial, 'blur');
  app.setAttribute('aria-hidden', 'true');
  await flush();
  assert.equal(bar.dataset.iosMaterial, undefined);
  assert.deepEqual(posts.at(-1), {});
  app.removeAttribute('aria-hidden');
  await flush();
  assert.equal(bar.dataset.iosMaterial, 'blur');
  window.visualViewport.height = 400;
  window.visualViewport.dispatchEvent(new Event('resize'));
  await flush();
  assert.equal(bar.dataset.iosMaterial, undefined);
  window.visualViewport.height = window.innerHeight;
  window.visualViewport.dispatchEvent(new Event('resize'));
  await flush();
  assert.equal(bar.dataset.iosMaterial, 'blur');
  const popover = document.createElement('aside');
  popover.setAttribute('data-radix-popper-content-wrapper', '');
  document.body.append(popover);
  await flush();
  assert.equal(bar.dataset.iosMaterial, undefined);
  popover.remove();
  await flush();
  assert.equal(bar.dataset.iosMaterial, 'blur');
});

test('swapping pages hides stale glass and recognizes chapter counts without exporting form contents', async t => {
  const {app, bar, posts, flush, layout} = fixture(t);
  await flush();
  app.innerHTML = `<div id="daily-editor"><textarea>secret note</textarea><footer class="daily-flow-footer">
    <button id="save-draft">保存</button><button class="phone-chapter-picker">1 / 4</button>
    <button data-daily-next>下一章</button><button id="complete-record" hidden>完成并锁定</button>
    <button id="unknown">unexpected</button></footer></div>`;
  const footer = app.querySelector('footer');
  layout(footer);
  await flush();
  assert.equal(bar.dataset.iosMaterial, undefined);
  assert.deepEqual(posts.at(-1), {});
  footer.querySelector('#unknown').remove();
  await flush();
  assert.equal(footer.dataset.iosMaterial, 'liquid');
  assert.deepEqual(posts.at(-1).items.map(item => item.key), ['save', 'chapters', 'next']);
  assert.equal(posts.at(-1).items[1].index, 1);
  assert.equal(posts.at(-1).items[1].count, 4);
  assert.ok(!JSON.stringify(posts).includes('secret'));
  const save = footer.querySelector('#save-draft');
  save.disabled = true;
  save.textContent = '正在保存…';
  await flush();
  assert.equal(posts.at(-1).items[0].key, 'save');
  assert.equal(posts.at(-1).items[0].disabled, true);
  assert.ok(!JSON.stringify(posts).includes('正在保存'));
  save.disabled = false;
  save.textContent = '保存';
  footer.querySelector('.phone-chapter-picker').textContent = '4 / 4';
  footer.querySelector('[data-daily-next]').hidden = true;
  footer.querySelector('#complete-record').hidden = false;
  await flush();
  assert.deepEqual(posts.at(-1).items.map(item => item.key), ['save', 'chapters', 'complete']);
  assert.equal(posts.at(-1).items[1].index, 4);
});

test('a delayed reply cannot reshow the native surface above an open dialog', async t => {
  let resolve;
  const {document, bar, posts, flush} = fixture(t, info => info.items ?
    new Promise(done => { resolve = done; }) : Promise.resolve(false));
  await flush();
  assert.equal(bar.dataset.iosMaterial, undefined);
  document.getElementById('modal-root').innerHTML = '<div class="modal"></div>';
  await flush();
  resolve('liquid');
  await flush();
  assert.deepEqual(posts.at(-1), {});
  assert.equal(bar.dataset.iosMaterial, undefined);
});

test('a rejected layout leaves WebKit in charge and HTTP never registers a surface', async t => {
  const rejected = fixture(t, async () => false);
  await rejected.flush();
  assert.equal(rejected.bar.dataset.iosMaterial, undefined);
  assert.deepEqual(rejected.posts.at(-1), {});
  for (let i = 0; i < 20; i++) {
    rejected.window.visualViewport.dispatchEvent(new rejected.Event('scroll'));
    await rejected.flush();
  }
  assert.equal(rejected.posts.length, 2);
  const untrusted = fixture(t, undefined, 'http://example.test/');
  await untrusted.flush();
  assert.equal(untrusted.posts.length, 0);
});

test('the material follows the live dialog root after each Radix remount', async t => {
  const {document, bar, flush} = fixture(t);
  await flush();
  const root = document.getElementById('modal-root');
  const fresh = root.cloneNode(false);
  root.replaceWith(fresh);
  await flush();
  fresh.innerHTML = '<div class="modal"></div>';
  await flush();
  assert.equal(bar.dataset.iosMaterial, undefined);
  fresh.replaceChildren();
  await flush();
  assert.equal(bar.dataset.iosMaterial, 'liquid');
});

test('the native tab animation respects the saved reduced motion preference', async t => {
  const {document, posts, flush} = fixture(t);
  await flush();
  assert.equal(posts.at(-1).reduceMotion, false);
  document.body.classList.add('reduce-motion');
  await flush();
  assert.equal(posts.at(-1).reduceMotion, true);
  document.body.classList.remove('reduce-motion');
  await flush();
  assert.equal(posts.at(-1).reduceMotion, false);
});

test('startup is acknowledged once when the initial dialog keeps the dock hidden', async t => {
  const {document, app, posts, flush} = fixture(t);
  app.setAttribute('aria-hidden', 'true');
  await flush();
  assert.deepEqual(posts, []);
  document.documentElement.dataset.shenduClient = 'iphone';
  await flush();
  document.documentElement.dataset.shenduClient = 'iphone';
  await flush();
  assert.deepEqual(posts, ['ready']);
});

test('an edit removes native chapters once before the keyboard pans and restores them on dismissal', async t => {
  const {app, document, window, Event, posts, flush, layout} = fixture(t);
  app.innerHTML = '<section id="daily-editor"><textarea></textarea><footer class="daily-flow-footer">' +
    '<button id="save-draft">保存</button><button class="phone-chapter-picker">1 / 4</button>' +
    '<button data-daily-next>下一章</button></footer></section>';
  const editor = app.firstElementChild;
  const footer = editor.querySelector('footer');
  layout(footer);
  await flush();
  assert.equal(footer.dataset.iosMaterial, 'liquid');
  editor.setAttribute('data-ios-editing', '');
  editor.querySelector('textarea').focus();
  assert.equal(footer.dataset.iosMaterial, undefined);
  document.documentElement.setAttribute('data-ios-keyboard', '');
  editor.removeAttribute('data-ios-editing');
  await flush();
  for (let i = 0; i < 20; i++) window.visualViewport.dispatchEvent(new Event('resize'));
  await flush();
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], {});
  document.documentElement.removeAttribute('data-ios-keyboard');
  await flush();
  assert.equal(footer.dataset.iosMaterial, 'liquid');
  assert.equal(posts.length, 3);
});

test('restore chapters when WebKit ends its keyboard pan after the final resize', async t => {
  const {app, document, window, Event, posts, flush, layout} = fixture(t);
  app.innerHTML = '<section id="daily-editor"><textarea></textarea><footer class="daily-flow-footer">' +
    '<button data-daily-back>上一章</button><button class="phone-chapter-picker">2 / 4</button>' +
    '<button data-daily-next>下一章</button></footer></section>';
  const footer = app.querySelector('footer');
  layout(footer);
  const viewport = window.visualViewport;
  await flush();
  assert.equal(footer.dataset.iosMaterial, 'liquid');
  document.documentElement.dataset.iosKeyboard = 'open';
  viewport.offsetTop = 167;
  viewport.height -= 340;
  viewport.dispatchEvent(new Event('resize'));
  await flush();
  assert.equal(footer.dataset.iosMaterial, undefined);
  document.documentElement.removeAttribute('data-ios-keyboard');
  viewport.height = window.innerHeight;
  viewport.dispatchEvent(new Event('resize'));
  await flush();
  assert.equal(footer.dataset.iosMaterial, undefined);
  window.innerHeight -= 167;
  viewport.offsetTop = 0;
  viewport.dispatchEvent(new Event('scroll'));
  await flush();
  assert.equal(footer.dataset.iosMaterial, 'liquid');
  assert.equal(posts.at(-1).h, viewport.height);
  window.innerHeight = viewport.height;
  for (let i = 0; i < 50; i++) viewport.dispatchEvent(new Event('scroll'));
  await flush();
  assert.equal(posts.length, 3);
});

test('startup can precede the isolated observer on an already mounted login page', async t => {
  const {app, posts, flush} = fixture(t, undefined, undefined, true);
  app.innerHTML = '<form><input type="password"></form>';
  await flush();
  assert.deepEqual(posts, ['ready']);
});
