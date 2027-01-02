import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from './dom.mjs';
import {createBrowserNavigator} from '../../shendu/iphone/web/client-navigation.js';

function fixture(t) {
  const {window} = new JSDOM('', {url: 'https://example.test/'});
  t.after(() => window.close());
  const frames = [], renders = [], writes = [];
  const restored = Promise.withResolvers();
  window.requestAnimationFrame = callback => frames.push(callback);
  window.scrollTo = ({top}) => { window.scrollY = top; };
  let failure;
  const {history} = window;
  for (const method of ['replaceState', 'pushState']) {
    const write = history[method].bind(history);
    history[method] = (...args) => {
      if (failure) throw new window.DOMException('Test refusal', failure);
      writes.push([method, args[2]]);
      write(...args);
    };
  }
  const navigate = createBrowserNavigator({
    window, guard: yes => yes(), restore(target) {
      renders.push(target);
      if (renders.length > 1) restored.resolve(target);
      return target;
    }
  });
  const flush = () => { while (frames.length) frames.shift()(); };
  navigate.start();
  flush();
  t.after(() => navigate.dispose());
  return {window, history, navigate, writes, renders, flush, restored: restored.promise, refuse: name => { failure = name; }};
}

test('scrolling does not write browser history per frame, departure stores the final offset', {timeout: 5000}, async t => {
  const {window, history, navigate, writes, restored, flush} = fixture(t);
  const count = writes.length;
  for (let i = 1; i <= 180; i++) {
    window.scrollY = i * 10;
    window.dispatchEvent(new window.Event('scroll'));
    flush();
  }
  assert.equal(writes.length, count);
  navigate.commit({route: 'history'});
  assert.deepEqual(writes.slice(count), [['replaceState', '/overview'], ['pushState', '/history']]);
  assert.equal(history.state.shendu.index, 1);
  window.scrollY = 0;
  history.back();
  assert.equal((await restored).route, 'overview');
  flush();
  assert.equal(history.state.shendu.scrollY, 1800);
  assert.equal(window.location.pathname, '/overview');
  assert.equal(window.scrollY, 1800);
});

test('blocked History writes cannot abort navigation, duplicate a save or create phantom indexes', t => {
  const {window, history, navigate, renders, writes, refuse} = fixture(t);
  const id = '80000000-0000-4000-8000-000000000001';
  refuse('SecurityError');
  for (const route of ['actions', 'history', 'finance', 'date-marks']) navigate.commit({route});
  refuse('QuotaExceededError');
  navigate.commit({route: 'review', id}, {replace: true});
  assert.equal(history.length, 1);
  refuse();
  navigate.commit({route: 'overview'});
  assert.deepEqual(writes.slice(-2), [['pushState', '/review/' + id], ['pushState', '/overview']]);
  assert.equal(window.location.pathname, '/overview');
  assert.equal(history.state.shendu.index, 2);
  assert.equal(history.length, 3);
  navigate.commit({route: 'history'});
  assert.equal(window.location.pathname, '/history');
  assert.equal(history.state.shendu.index, 3);
  assert.equal(history.length, 4);
  assert.deepEqual(renders, [{route: 'overview'}]);
  refuse('DataCloneError');
  assert.throws(() => navigate.commit({route: 'actions'}), {name: 'DataCloneError'});
});

test('a suspended account cannot flush its refused navigation on a stale commit', t => {
  const {window, history, navigate, refuse} = fixture(t);
  refuse('SecurityError');
  navigate.commit({route: 'settings'});
  navigate.suspend();
  refuse();
  navigate.commit({route: 'history'});
  assert.equal(window.location.pathname, '/overview');
  assert.equal(history.length, 1);
});

test('signing out during a refused write cannot restore the previous account route', t => {
  const {window, history, navigate, renders, refuse, flush} = fixture(t);
  navigate.commit({route: 'settings'});
  refuse('SecurityError');
  navigate.commit({route: 'history'});
  navigate.reset();
  navigate.suspend();
  refuse();
  navigate.start();
  flush();
  assert.equal(window.location.pathname, '/overview');
  assert.equal(history.state.shendu.index, 1);
  assert.deepEqual(renders.at(-1), {route: 'overview'});
});

test('recovering a refused first-save replacement preserves the review when leaving it', {timeout: 5000}, async t => {
  const {window, history, navigate, writes, refuse, restored} = fixture(t);
  const id = '80000000-0000-4000-8000-000000000001';
  navigate.commit({route: 'review', type: 'daily', period: '2026-12-10'});
  refuse('SecurityError');
  navigate.commit({route: 'review', id}, {replace: true});
  assert.equal(history.length, 2);
  refuse();
  navigate.commit({route: 'history'});
  assert.deepEqual(writes.slice(-2), [['replaceState', '/review/' + id], ['pushState', '/history']]);
  assert.equal(window.location.pathname, '/history');
  assert.equal(history.state.shendu.index, 2);
  assert.equal(history.length, 3);
  history.back();
  assert.deepEqual(await restored, {route: 'review', id});
});
