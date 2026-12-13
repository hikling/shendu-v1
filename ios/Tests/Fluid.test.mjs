import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createReviewTransition } from '../../shendu/public/review-transition.js';

const source = readFileSync(new URL('../Shendu/Fluid.js', import.meta.url), 'utf8');

// Model document-start injection without loading a server or a user session.
function page({ subframe = false, shendu = true, reduced = false, pending = false } = {}) {
  const styles = [], app = {}, window = new EventTarget();
  window.matchMedia = () => ({ matches: reduced });
  window.top = subframe ? {} : window;
  let onChange;
  const document = Object.assign(new EventTarget(), {
    readyState: 'loading',
    querySelector: selector => shendu && selector === 'body.sd-surface > #app' ? app : null,
    getElementById: id => styles.find(style => style.id === id),
    createElement(tag) {
      assert.equal(tag, 'style');
      return { remove() { styles.splice(styles.indexOf(this), 1); } };
    },
    head: { append: style => styles.push(style) }
  });
  class MutationObserver {
    constructor(fn) { onChange = fn; }
    disconnect() { onChange = undefined; }
    observe(node, options) {
      assert.equal(node, app);
      assert.equal(options.subtree, true);
      assert.deepEqual([...options.attributeFilter], ['data-review-transition']);
      assert.ok(!options.childList && !options.characterData);
    }
  }
  const inject = () => runInNewContext(source, { window, document, MutationObserver });
  const ready = () => {
    document.readyState = 'interactive';
    document.dispatchEvent(new Event('DOMContentLoaded'));
  };
  const restore = () => window.dispatchEvent(new Event('shendu:restore-effects'));
  inject();
  assert.equal(styles.length, 0);
  if (!pending) ready();
  return { styles, window, inject, ready, restore, get onChange() { return onChange; } };
}

test('installs once on Shendu, retaining the authored gradient, text and motion preferences', () => {
  assert.equal(page({ subframe: true }).styles.length, 0);
  assert.equal(page({ shendu: false }).onChange, undefined);
  const { styles, inject } = page();
  inject();
  assert.equal(styles.length, 1);
  const css = styles[0].textContent;
  for (const token of ['--m-glass-blur', '--m-glass-blur-heavy', '--m-overlay-blur', '--glass-blur']) {
    assert.ok(css.includes(token + ': none;'));
  }
  assert.doesNotMatch(css, /--(?:m-field|m-fold|m-ink|glass-bg):/);
});

test('restoring during load cancels installation and later toggles clean up both resources', () => {
  const session = page({ pending: true });
  session.restore();
  session.ready();
  assert.equal(session.styles.length, 0);
  assert.equal(session.onChange, undefined);
  for (let i = 0; i < 2; i++) {
    session.inject();
    assert.equal(session.styles.length, 1);
    assert.equal(typeof session.onChange, 'function');
    session.restore();
    assert.equal(session.styles.length, 0);
    assert.equal(session.onChange, undefined);
  }
});

// The website owns both phases and the inert lock. Only finish() settles the
// mock animation successfully, so cancelling or ignoring either target fails.
function review({ window, onChange }) {
  const animations = [], attrs = new Map();
  function surface(name) {
    const active = new Set();
    return {
      classList: { contains: token => token === name },
      getAttribute: key => attrs.get(key) ?? null,
      setAttribute: (key, value) => attrs.set(key, value),
      removeAttribute: key => attrs.delete(key),
      getAnimations: () => [...active],
      animate(frames, options) {
        const animation = {
          playbackRate: 1,
          effect: { getTiming: () => ({ ...options, iterations: 1 }), getKeyframes: () => frames },
          cancel: () => active.delete(animation)
        };
        animation.finished = new Promise(resolve => { animation.finish = resolve; });
        active.add(animation);
        animations.push(animation);
        return animation;
      }
    };
  }
  const copy = surface('daily-editor-content'), art = surface('daily-scene-art');
  const root = {
    ownerDocument: { defaultView: window }, isConnected: true,
    querySelector: selector => selector === '.daily-scene-art' ? art : copy,
    querySelectorAll: selector => [copy, art].filter(node =>
      selector.split(',').some(token => node.classList.contains(token.trim().slice(1)))),
    matches: selector => selector === '.daily-flow[data-review-transition]' && !!root.dataset.reviewTransition,
    dataset: new Proxy({}, {
      set(data, key, value) {
        data[key] = value;
        if (key === 'reviewTransition') queueMicrotask(() => onChange([{ target: root }]));
        return true;
      }
    })
  };
  return { turn: createReviewTransition(root), root, copy, animations };
}

test('successive SPA reviews settle both phases and honor loss of ownership', async () => {
  const session = page();
  for (const current of [true, false, true]) {
    const { turn, root, copy, animations } = review(session);
    let updates = 0;
    const result = turn.run(() => updates++);
    root.isConnected = current;
    await result;
    assert.equal(updates, Number(current));
    assert.equal(animations.length, current ? 4 : 2);
    assert.equal(turn.busy, false);
    assert.equal(copy.getAttribute('inert'), null);
    assert.equal(root.dataset.reviewTransition, undefined);
  }
});

test('unrelated animations on the same editor remain under site control', async () => {
  const { turn, copy } = review(page());
  const other = copy.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250 });
  other.finish = () => assert.fail('unexpected change to an unrelated animation');
  await turn.run(() => {});
  assert.deepEqual(copy.getAnimations(), [other]);
});

test('the site still skips both phases for either reduced motion preference', () => {
  for (const reduced of [true, false]) {
    const { turn, animations } = review(page({ reduced }));
    let updates = 0;
    turn.run(() => updates++, { reduceMotion: () => !reduced });
    assert.equal(updates, 1);
    assert.equal(animations.length, 0);
  }
});
