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
