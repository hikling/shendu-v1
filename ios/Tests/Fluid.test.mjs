import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../Shendu/Fluid.js', import.meta.url), 'utf8');
const restoreEvent = 'shendu:restore-effects';

// Model document-start injection without loading a server or a user session.
// The style switch must work without observing or touching the live editor.
function page({ subframe = false, shendu = true, pending = false } = {}) {
  const styles = [], window = new EventTarget();
  window.top = subframe ? {} : window;
  const document = Object.assign(new EventTarget(), {
    readyState: 'loading',
    querySelector: selector => shendu && selector === 'body.sd-surface > #app' ? Object.freeze({}) : null,
    getElementById: id => styles.find(style => style.id === id),
    createElement(tag) {
      assert.equal(tag, 'style');
      return { remove() { styles.splice(styles.indexOf(this), 1); } };
    },
    head: { append: style => styles.push(style) }
  });
  const inject = () => runInNewContext(source, { window, document });
  const ready = () => {
    document.readyState = 'interactive';
    document.dispatchEvent(new Event('DOMContentLoaded'));
  };
  const restore = () => window.dispatchEvent(new Event(restoreEvent));
  const listeners = () => getEventListeners(window, restoreEvent).length +
    getEventListeners(document, 'DOMContentLoaded').length;
  inject();
  assert.equal(styles.length, 0);
  if (!pending) ready();
  return { styles, inject, ready, restore, listeners };
}

test('ignores subframes and unrelated pages without leaving listeners', () => {
  for (const options of [{ subframe: true }, { shendu: false }]) {
    const session = page(options);
    assert.equal(session.styles.length, 0);
    assert.equal(session.listeners(), 0);
  }
});

test('smooth mode reduces card blur without overriding the dialog backdrop or palette', () => {
  const { styles, inject, listeners } = page();
  inject();
  assert.equal(styles.length, 1);
  assert.equal(listeners(), 1);
  assert.equal(styles[0].media, 'screen');
  const css = styles[0].textContent;
  for (const token of ['--m-glass-blur', '--m-glass-blur-heavy', '--glass-blur']) {
    assert.ok(css.includes(token + ': none;'));
  }
  assert.doesNotMatch(css, /--m-overlay-|modal-backdrop|dialog-overlay|#modal-root/);
  assert.doesNotMatch(css, /--(?:m-field|m-fold|m-ink|m-sheen|m-glass-(?:surface|elevated|tray|well)|glass-bg):/);
});

test('restoring during load or after repeated switches clears styles and listeners', () => {
  const session = page({ pending: true });
  session.restore();
  session.ready();
  assert.equal(session.styles.length, 0);
  assert.equal(session.listeners(), 0);
  for (let i = 0; i < 2; i++) {
    session.inject();
    assert.equal(session.styles.length, 1);
    assert.equal(session.listeners(), 1);
    session.restore();
    assert.equal(session.styles.length, 0);
    assert.equal(session.listeners(), 0);
  }
});
