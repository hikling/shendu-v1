import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

const source = await readFile(new URL('../Shendu/Viewport.js', import.meta.url), 'utf8');

function page(t, content) {
  const {window} = new JSDOM(`<head>${content}</head><body class="sd-surface"><div id="app"></div></body>`,
    {runScripts: 'outside-only', pretendToBeVisual: true});
  t.after(() => window.close());
  const viewport = Object.assign(new window.EventTarget(), {height: 844, offsetTop: 0});
  window.visualViewport = viewport;
  window.innerHeight = 844;
  const frames = [];
  window.requestAnimationFrame = callback => frames.push(callback);
  window.eval(source);
  const ready = () => window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  return {window, viewport, frames, ready, style: window.document.documentElement.style};
}

test('the iPhone locks the existing desktop viewport and tracks the keyboard without remounting', t => {
  const {window, viewport, frames, ready, style} = page(t, '<meta name="viewport" content="width=1200">');
  const meta = window.document.querySelector('meta[name="viewport"]');
  for (const rule of ['width=device-width', 'initial-scale=1', 'minimum-scale=1', 'maximum-scale=1',
    'user-scalable=no', 'viewport-fit=cover']) assert.ok(meta.content.includes(rule));
  ready();
  const values = () => ['height', 'top', 'keyboard'].map(name => style.getPropertyValue('--ios-' + name));
  assert.deepEqual(values(), ['844px', '0px', '0px']);
  viewport.height = 500;
  viewport.dispatchEvent(new window.Event('resize'));
  viewport.offsetTop = 29;
  viewport.dispatchEvent(new window.Event('scroll'));
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(values(), ['500px', '29px', '315px']);
  viewport.offsetTop = -5;
  viewport.height = 838;
  window.dispatchEvent(new window.Event('pageshow'));
  frames.shift()();
  assert.deepEqual(values(), ['838px', '0px', '0px']);
  assert.equal(window.document.querySelector('meta[name="viewport"]'), meta);
});

test('bounce and a lingering keyboard offset never displace the resting page', t => {
  const {window, viewport, frames, ready, style} = page(t, '');
  ready();
  for (const [height, offset, expected] of [
    [844, 103, 0], [844, -32, 0], [471, 155, 155], [471, 401, 373],
    [844, 155, 0], [844, 0, 0]
  ]) {
    viewport.height = height;
    viewport.offsetTop = offset;
    viewport.dispatchEvent(new window.Event('resize'));
    viewport.dispatchEvent(new window.Event('scroll'));
    drain(frames);
    assert.equal(style.getPropertyValue('--ios-top'), expected + 'px');
  }
});

test('a late keyboard pan on the review window repositions the back control without a second scroll', t => {
  const {window, viewport, frames, ready, style} = page(t, '');
  const {document, Event, DOMRect} = window;
  document.getElementById('app').innerHTML = '<div id="daily-editor"><textarea></textarea></div>';
  const field = document.querySelector('textarea');
  field.getBoundingClientRect = () => new DOMRect(30, 163, 315, 144);
  let scrolls = 0;
  window.scrollBy = () => { scrolls++; };
  ready();
  field.focus();
  viewport.height = 471;
  viewport.dispatchEvent(new Event('resize'));
  frames.shift()();
  viewport.offsetTop = 80;
  drain(frames);
  assert.equal(style.getPropertyValue('--ios-top'), '80px');
  viewport.offsetTop = 155;
  window.dispatchEvent(new Event('scroll'));
  drain(frames);
  assert.equal(style.getPropertyValue('--ios-top'), '155px');
  assert.equal(scrolls, 0);
  window.dispatchEvent(new Event('scroll'));
  assert.equal(frames.length, 0);
});

test('a portrait keyboard cannot shrink the background canvas or pull a visible field upwards', t => {
  const {window, viewport, frames, ready, style} = page(t, '');
  const {document, Event, DOMRect} = window;
  window.innerWidth = 393;
  Object.defineProperties(window.screen, {width: {value: 393}, height: {value: 852, writable: true}});
  window.innerHeight = viewport.height = 852;
  document.getElementById('app').innerHTML = '<div id="daily-editor"><input type="number"></div>';
  const field = document.querySelector('input');
  field.getBoundingClientRect = () => new DOMRect(20, 286, 255, 44);
  window.scrollBy = () => assert.fail('a fully visible field should stay put');
  ready();
  field.focus();
  for (const height of [624, 510, 456, 852]) {
    window.screen.height = window.innerHeight = viewport.height = height;
    viewport.dispatchEvent(new Event('resize'));
    drain(frames);
    assert.equal(style.getPropertyValue('--ios-page-height'), '852px');
    assert.equal(style.getPropertyValue('--ios-covered'), 852 - height + 'px');
  }
});

test('let WebKit settle first and correct only the remaining obscured edge once', t => {
  const {window, viewport, frames, ready} = page(t, '');
  const {document, Event, DOMRect} = window;
  document.getElementById('app').innerHTML = '<div id="daily-editor"><textarea></textarea></div>';
  const field = document.querySelector('textarea');
  let y = 610;
  const calls = [];
  field.getBoundingClientRect = () => new DOMRect(20, y, 320, 130);
  window.scrollBy = ({top}) => {calls.push(top); y -= top};
  ready();
  field.focus();
  viewport.height = 520;
  viewport.dispatchEvent(new Event('resize'));
  frames.shift()();
  frames.shift()();
  assert.deepEqual(calls, []);
  // Native keyboard avoidance has moved most of the field into view.
  viewport.height = 460;
  y = 335;
  viewport.dispatchEvent(new Event('resize'));
  drain(frames);
  assert.deepEqual(calls, [19]);
  for (let i = 0; i < 3; i++) {
    field.dispatchEvent(new Event('input', {bubbles: true}));
    drain(frames);
  }
  assert.deepEqual(calls, [19]);
  assert.equal(field.getBoundingClientRect().bottom, 446);
});

test('an older page with a late viewport or no viewport receives exactly one fixed-scale tag', async t => {
  for (const late of [true, false]) {
    const {window, ready} = page(t, '');
    if (late) {
      const meta = window.document.createElement('meta');
      meta.name = 'viewport';
      meta.content = 'width=device-width,initial-scale=1';
      window.document.head.append(meta);
      await Promise.resolve();
      assert.match(meta.content, /maximum-scale=1/);
    }
    ready();
    const tags = window.document.querySelectorAll('meta[name="viewport"]');
    assert.equal(tags.length, 1);
    assert.match(tags[0].content, /user-scalable=no/);
  }
});

test('pinch release cannot open a card and the very next tap works without a cooldown', t => {
  const {window, ready} = page(t, '');
  ready();
  const button = window.document.createElement('button');
  window.document.querySelector('#app').append(button);
  const activations = [];
  button.addEventListener('click', event => activations.push(event.detail));
  const send = (type, data) => button.dispatchEvent(Object.assign(new window.Event(type, {
    bubbles: true, cancelable: true
  }), data));
  const click = () => button.dispatchEvent(new window.MouseEvent('click', {
    bubbles: true, cancelable: true, detail: 1
  }));

  assert.ok(send('touchstart', {touches: [{}]}));
  assert.ok(send('touchstart', {touches: [{}, {}]}));
  assert.ok(send('touchmove', {touches: [{}, {}]}));
  assert.equal(send('touchend', {touches: [{}]}), false);
  assert.equal(send('touchend', {touches: []}), false);
  assert.equal(click(), false);
  assert.deepEqual(activations, []);
  button.click();
  assert.deepEqual(activations, [0]);

  assert.ok(send('touchstart', {touches: [{}]}));
  assert.ok(send('touchend', {touches: []}));
  assert.ok(click());
  assert.deepEqual(activations, [0, 1]);
  assert.ok(send('pointerdown', {pointerType: 'touch', isPrimary: false}));
  assert.equal(click(), false);
  assert.ok(send('pointerdown', {pointerType: 'mouse', isPrimary: true}));
  assert.ok(click());
  assert.deepEqual(activations, [0, 1, 1]);
});

test('only a pinch installs a blocking touch-end listener and cancellation removes it', t => {
  const {window, ready} = page(t, '');
  const handler = new Set();
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  window.addEventListener = (type, fn, opts) => {
    if (type === 'touchend' && opts?.passive === false) handler.add(fn);
    add(type, fn, opts);
  };
  window.removeEventListener = (type, fn, opts) => {
    if (type === 'touchend') handler.delete(fn);
    remove(type, fn, opts);
  };
  ready();
  const send = (type, count) => window.dispatchEvent(Object.assign(
    new window.Event(type, {cancelable: true}), {touches: Array(count)}
  ));
  assert.equal(handler.size, 0);
  for (const end of ['touchcancel', 'touchend']) {
    assert.ok(send('touchstart', 1));
    assert.equal(handler.size, 0);
    assert.ok(send('touchstart', 2));
    assert.equal(handler.size, 1);
    assert.equal(send(end, 0), end === 'touchcancel');
    assert.equal(handler.size, 0);
    assert.ok(send('touchstart', 1));
    assert.ok(send('touchend', 0));
  }
});

function drain(frames) {
  for (let i = 0; frames.length && i < 6; i++) frames.splice(0).forEach(run => run());
  assert.equal(frames.length, 0, 'no self-scheduling scroll loop');
}

test('a panned keyboard hides chapters for editing and restores them even if focus lingers', t => {
  const {window, viewport, frames, ready, style} = page(t, '');
  const {document, Event, DOMRect} = window;
  const root = document.documentElement;
  document.getElementById('app').innerHTML = '<div id="daily-editor"><textarea></textarea>' +
    '<input type="number"><textarea readonly></textarea><button>choice</button></div>';
  const editor = document.getElementById('daily-editor');
  const [answer, number, locked, choice] = editor.children;
  const editing = () => editor.hasAttribute('data-ios-editing');
  let scroll = 0;
  window.scrollBy = ({top}) => { scroll += top; };
  answer.getBoundingClientRect = () => new DOMRect(10, 610 - scroll, 310, 132);
  ready();
  answer.focus();
  assert.ok(editing());
  viewport.height = 432;
  viewport.dispatchEvent(new Event('resize'));
  drain(frames);
  assert.ok(scroll > 0 && answer.getBoundingClientRect().bottom < viewport.height);
  const first = scroll;
  viewport.offsetTop = 412;
  viewport.dispatchEvent(new Event('scroll'));
  drain(frames);
  assert.equal(scroll, first, 'a manual pan does not pull the page back');
  assert.equal(style.getPropertyValue('--ios-keyboard'), '0px');
  assert.equal(style.getPropertyValue('--ios-covered'), '412px');
  assert.ok(root.hasAttribute('data-ios-keyboard'));
  number.focus();
  drain(frames);
  assert.ok(editing());
  viewport.height = window.innerHeight;
  viewport.offsetTop = 0;
  viewport.dispatchEvent(new Event('resize'));
  drain(frames);
  assert.ok(!editing() && !root.hasAttribute('data-ios-keyboard'));
  assert.equal(style.getPropertyValue('--ios-covered'), '0px');
  number.dispatchEvent(new Event('input', {bubbles: true}));
  assert.ok(editing(), 'hardware input while the field is still focused');
  for (const other of [locked, choice]) {
    answer.focus();
    other.focus();
    drain(frames);
    assert.ok(!editing());
  }
});

test('verification follows focus inside the dialog, preserving selection and a reachable final row', t => {
  const {window, viewport, frames, ready} = page(t, '');
  const {document, Event, DOMRect} = window;
  document.body.insertAdjacentHTML('beforeend', '<div id="modal-root"><section class="sd-dialog modal">' +
    '<form id="verify-form"><textarea id="verify-result"></textarea><textarea id="verify-adjustment"></textarea>' +
    '<div class="modal-actions"></div></form></section></div>');
  const dialog = document.querySelector('.modal');
  const [first, second, row] = dialog.querySelector('form').children;
  let pageScrolls = 0;
  window.scrollBy = () => pageScrolls++;
  dialog.getBoundingClientRect = () => new DOMRect(20, 60, 350, viewport.height - 70);
  for (const [el, y] of [[first, 470], [second, 588], [row, 684]]) {
    el.getBoundingClientRect = () => new DOMRect(36, y - dialog.scrollTop, 318, el === row ? 46 : 68);
  }
  ready();
  first.value = '已输入的内容';
  first.focus();
  first.setSelectionRange(2, 4);
  drain(frames);
  assert.equal(dialog.scrollTop, 0, 'opening focus leaves the heading alone');
  viewport.height = 400;
  viewport.dispatchEvent(new Event('resize'));
  drain(frames);
  assert.ok(first.getBoundingClientRect().top >= 74 && first.getBoundingClientRect().bottom <= 376);
  assert.deepEqual([first.selectionStart, first.selectionEnd], [2, 4]);
  assert.ok(row.getBoundingClientRect().bottom <= 376, 'show both fields and the row when they fit');
  viewport.height = 300;
  second.focus();
  viewport.dispatchEvent(new Event('resize'));
  drain(frames);
  assert.ok(second.getBoundingClientRect().top >= 74 && row.getBoundingClientRect().bottom <= 276);
  const saved = dialog.scrollTop;
  for (let i = 0; i < 50; i++) second.dispatchEvent(new Event('input', {bubbles: true}));
  assert.equal(frames.length, 1);
  drain(frames);
  assert.equal(dialog.scrollTop, saved, 'avoid scrolling while visible');
  viewport.height = 175;
  viewport.dispatchEvent(new Event('resize'));
  drain(frames);
  assert.ok(second.getBoundingClientRect().top >= 74 && second.getBoundingClientRect().bottom <= 151);
  assert.equal(pageScrolls, 0);
});

test('composition and detached or inert fields never trigger a stray page jump', t => {
  const {window, frames, ready} = page(t, '');
  const app = window.document.getElementById('app');
  app.innerHTML = '<div id="daily-editor"><textarea></textarea></div>';
  const field = app.querySelector('textarea');
  let calls = 0;
  window.scrollBy = () => calls++;
  field.getBoundingClientRect = () => new window.DOMRect(20, 780, 300, 110);
  ready();
  field.focus();
  field.dispatchEvent(new window.InputEvent('input', {bubbles: true, isComposing: true}));
  assert.equal(frames.length, 0);
  field.dispatchEvent(new window.Event('compositionend', {bubbles: true}));
  drain(frames);
  assert.equal(calls, 1);
  field.dispatchEvent(new window.Event('input', {bubbles: true}));
  app.setAttribute('inert', '');
  drain(frames);
  app.removeAttribute('inert');
  field.dispatchEvent(new window.Event('input', {bubbles: true}));
  app.replaceChildren();
  drain(frames);
  assert.equal(calls, 1);
});

test('only a short software keyboard viewport reclaims the primary dock', async t => {
  const {window, viewport, frames, ready} = page(t, '');
  const doc = window.document;
  doc.getElementById('app').innerHTML = '<div class="app-shell"></div><nav class="mobile-ios-tabbar"></nav>';
  const style = doc.createElement('style');
  style.textContent = await readFile(new URL('../../shendu/iphone/web/mobile-ui.css', import.meta.url), 'utf8');
  doc.head.append(style);
  style.textContent = [...style.sheet.cssRules].filter(rule => rule.conditionText === 'screen')
    .flatMap(rule => [...rule.cssRules].filter(child => child.selectorText?.includes('mobile-ios-tabbar:'))
      .map(child => child.cssText)).join('\n');
  const dock = doc.querySelector('nav');
  ready();
  for (const [layout, height, display] of [[844, 410, 'block'], [390, 142, 'none'],
    [568, 217, 'none'], [390, 390, 'block'], [844, 844, 'block']]) {
    window.innerWidth = layout === 390 ? 844 : layout === 568 ? 320 : 390;
    window.innerHeight = layout;
    viewport.height = height;
    viewport.dispatchEvent(new window.Event('resize'));
    drain(frames);
    assert.equal(window.getComputedStyle(dock).display, display);
  }
});

test('a keyboard pan beyond the first line lets WebKit reveal it without negative document scroll', t => {
  const {window, viewport, frames, ready} = page(t, '');
  const app = window.document.getElementById('app');
  app.innerHTML = '<div id="daily-editor"><textarea></textarea></div>';
  const field = app.querySelector('textarea');
  const calls = [];
  field.getBoundingClientRect = () => new window.DOMRect(20, 310, 320, 120);
  window.scrollBy = () => assert.fail('no upward document scroll remains');
  field.scrollIntoView = options => {
    calls.push(options.block);
    viewport.offsetTop = 170;
    viewport.dispatchEvent(new window.Event('scroll'));
  };
  ready();
  field.focus();
  viewport.height = 410;
  viewport.offsetTop = 434;
  viewport.dispatchEvent(new window.Event('resize'));
  drain(frames);
  assert.deepEqual(calls, ['nearest']);
  assert.equal(window.document.activeElement, field);
  field.dispatchEvent(new window.Event('input', {bubbles: true}));
  drain(frames);
  assert.equal(calls.length, 1);
});

test('reopening the keyboard still covers the iPhone when WebKit shrinks both viewport heights', t => {
  const {window, viewport, frames, ready, style} = page(t, '');
  const {document, Event} = window;
  const root = document.documentElement;
  window.innerWidth = 402;
  window.innerHeight = viewport.height = 874;
  document.getElementById('app').innerHTML = '<div id="daily-editor"><textarea></textarea><textarea></textarea></div>';
  const editor = document.getElementById('daily-editor');
  const [first, second] = editor.children;
  function resize(inner, visible, expected) {
    window.innerHeight = inner;
    viewport.height = visible;
    viewport.dispatchEvent(new Event('resize'));
    drain(frames);
    assert.equal(style.getPropertyValue('--ios-covered'), expected + 'px');
    assert.equal(root.hasAttribute('data-ios-keyboard'), expected > 0);
    assert.equal(editor.hasAttribute('data-ios-editing'), expected > 0);
  }
  ready();
  first.focus();
  resize(874, 471, 403);
  first.blur();
  resize(874, 874, 0);
  second.focus();
  resize(471, 471, 403);
  resize(435, 435, 439);
  resize(874, 874, 0);
});

test('a screen rotation while composing uses the matching full-screen dimension', t => {
  const {window, viewport, frames, ready, style} = page(t, '');
  Object.defineProperties(window.screen, {width: {value: 402, writable: true}, height: {value: 874}});
  window.innerWidth = 402;
  window.innerHeight = viewport.height = 471;
  ready();
  assert.equal(style.getPropertyValue('--ios-covered'), '403px');
  window.screen.width = 0;
  window.innerHeight = viewport.height = 435;
  viewport.dispatchEvent(new window.Event('resize'));
  drain(frames);
  assert.equal(style.getPropertyValue('--ios-covered'), '439px', 'keep the matched height on a transient mismatch');
  window.screen.width = 402;
  for (const [width, height, expected] of [[874, 151, 251], [874, 402, 0], [402, 471, 403], [402, 874, 0]]) {
    window.innerWidth = width;
    window.innerHeight = viewport.height = height;
    window.dispatchEvent(new window.Event('resize'));
    drain(frames);
    assert.equal(style.getPropertyValue('--ios-covered'), expected + 'px');
  }
});

test('a fixed verification dialog compares its field and actions in the same coordinate space', t => {
  const {window, frames, viewport, ready} = page(t, '');
  const {document, DOMRect, Event} = window;
  window.innerWidth = 402;
  window.innerHeight = viewport.height = 874;
  document.body.insertAdjacentHTML('beforeend', '<div id="modal-root"><section class="sd-dialog modal">' +
    '<form id="verify-form"><textarea id="verify-adjustment"></textarea>' +
    '<div class="modal-actions"></div></form></section></div>');
  const dialog = document.querySelector('.modal');
  const [field, actions] = document.querySelector('form').children;
  window.scrollBy = () => assert.fail('the background must stay still');
  ready();
  field.focus();
  window.innerHeight = 477;
  viewport.height = 471;
  viewport.offsetTop = 397;
  for (const origin of [0, 397]) {
    dialog.scrollTop = 0;
    dialog.getBoundingClientRect = () => new DOMRect(20, origin + 62, 362, 399);
    field.getBoundingClientRect = () => new DOMRect(38, origin + 409 - dialog.scrollTop, 326, 68);
    actions.getBoundingClientRect = () => new DOMRect(38, origin + 493 - dialog.scrollTop, 326, 59);
    viewport.dispatchEvent(new Event('resize'));
    field.dispatchEvent(new Event('input', {bubbles: true}));
    drain(frames);
    const clip = dialog.getBoundingClientRect();
    assert.ok(field.getBoundingClientRect().top >= clip.top + 14);
    assert.ok(actions.getBoundingClientRect().bottom <= clip.bottom - 14);
    assert.equal(document.activeElement, field);
  }
});

test('a panned document with visual client rects never adds the keyboard displacement twice', t => {
  const {window, viewport, frames, ready} = page(t, '');
  const {document, DOMRect, Event} = window;
  document.getElementById('app').innerHTML = '<div id="daily-editor"><textarea></textarea></div>';
  const field = document.querySelector('textarea');
  field.getBoundingClientRect = () => new DOMRect(24, 110, 331, 150);
  document.documentElement.getBoundingClientRect = () => new DOMRect(0, -425, 390, 1580);
  ready();
  field.focus();
  window.scrollBy = () => assert.fail('the writing area is already visible');
  field.scrollIntoView = window.scrollBy;
  viewport.pageTop = 425;
  viewport.offsetTop = 390;
  viewport.height = 454;
  viewport.dispatchEvent(new Event('resize'));
  drain(frames);
});
