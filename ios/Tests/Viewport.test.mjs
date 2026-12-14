import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

const source = await readFile(new URL('../Shendu/Viewport.js', import.meta.url), 'utf8');

function page(t, content) {
  const {window} = new JSDOM(`<head>${content}</head><body class="sd-surface"><div id="app"></div></body>`,
    {runScripts: 'outside-only'});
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
