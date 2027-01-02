import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from './dom.mjs';
import {syncPhoneArchives, restoreArchivePosition} from '../../shendu/iphone/web/phone-archive.js';

const records = [
  {id: 'pending', type: 'daily', status: 'completed', period: '2026-12-13'},
  {id: 'waiting', type: 'weekly', status: 'completed', period: '2026-W50'},
  {id: 'first', type: 'daily', status: 'verified', period: '2026-12-13'},
  {id: 'second', type: 'decision', status: 'verified', period: '2026-12-13'}
];

function fixture(t, markup) {
  const {window} = new JSDOM('<main id="app">' + markup + '</main>');
  t.after(() => window.close());
  const root = window.document.querySelector('#app');
  return {
    root, find: selector => root.querySelector(selector),
    sync(width = 390) {
      window.innerWidth = width;
      syncPhoneArchives({root, records});
    }
  };
}

test('history keeps status text and one noninteractive horizon per record, with only three shared symbols', t => {
  const states = [['draft', '草稿'], ['completed', '已完成'], ['verified', '已验证']];
  const rows = Array.from({length: 75}, (_, i) => ({id: String(i), type: 'daily', status: states[i % 3][0]}));
  const html = row => `<button class="history-record" data-open-record="${row.id}">
    <span class="history-category">每日复盘</span><span class="history-status ${row.status}">
    <i aria-hidden="true"></i>${states[Number(row.id) % 3][1]}</span></button>`;
  const {root, find} = fixture(t, `<section class="history-page"><div id="history-record-grid">${rows.map(html).join('')}</div></section>`);
  const sync = () => syncPhoneArchives({root, records: rows});
  sync();
  sync();
  const styles = [...root.querySelectorAll('.history-record')].map(card => card.style.cssText);
  assert.equal(new Set(styles).size, 75);
  for (const [state, text] of states) {
    const badge = find('.history-status.' + state + ' .phone-recap-kinds');
    assert.equal(badge.textContent.trim(), text);
    const ref = badge.querySelector('svg[aria-hidden="true"][focusable="false"] use').getAttribute('href');
    assert.ok(find(ref + ' .recap-sun') && find(ref + ' .recap-night'));
    assert.equal(badge.querySelector('button,a,[tabindex],i'), null);
  }
  assert.equal(root.querySelectorAll('.phone-recap-kinds').length, 75);
  find('#history-record-grid').innerHTML = html(rows[34]);
  sync();
  assert.equal(find('.history-record').style.cssText, styles[34]);
  assert.equal(root.querySelectorAll('[id^="horizon-"]').length, 3);
  assert.equal(root.querySelectorAll('filter').length, 0);
});

function action({id, status}) {
  const verified = status === 'verified';
  return `<article class="action-archive-card">
    <div class="action-archive-top"><span class="history-category">复盘</span>
      <span class="sd-ui-host"><span class="action-state ${verified ? 'verified' : ''}">状态</span></span></div>
    <div class="action-archive-body"><div class="action-archive-copy">
      <p class="action-record-period">2026年12月13日 星期日</p><h3>原定行动</h3></div>
      <div class="verification-times"><div><small>预期验证日期</small><strong>12月13日</strong></div>
        <div><small>实际验证时间</small><strong>12月14日</strong></div></div></div>
    <div class="action-reading"><section class="action-reading-plan"><p>原定行动</p></section>
      ${verified ? `<div class="action-reading-outcome"><section><h4>验证结果</h4><p>${id} &lt;img src=x&gt;</p></section>
        <section><h4>后续调整</h4><p>下一次 ${id}</p></section></div>` : ''}</div>
    <div class="action-archive-footer">
      <span class="sd-ui-host"><button data-open-record="${id}">查看原复盘与验证结果 <span>↗</span></button></span>
      ${verified ? '' : `<button data-open-action="${id}" ${id === 'waiting' ? 'disabled' : ''}>${id === 'waiting' ? '最早 12月20日 验证' : '提交验证结果'}</button>`}
    </div></article>`;
}

test('same-day actions keep distinct results, adjustment targets and original guarded buttons', t => {
  const {root, find, sync} = fixture(t, '<section class="actions-page">' + records.map(action).join('') + '</section>');
  const open = find('[data-open-record="second"]');
  const ready = find('[data-open-action="pending"]');
  const waiting = find('[data-open-action="waiting"]');
  const calls = [];
  for (const control of [open, ready, waiting]) control.addEventListener('click', () => calls.push(control));
  sync(761);
  sync(760);
  sync(320);
  assert.equal(root.querySelectorAll('.phone-action-period').length, 4);
  assert.equal(root.querySelectorAll('.phone-duplicate-title').length, 4);
  const results = [...root.querySelectorAll('.phone-action-result')];
  assert.equal(results.length, 2);
  assert.equal(results[1].querySelector('span').textContent, 'second <img src=x>');
  assert.equal(root.querySelector('img'), null);
  results[1].click();
  sync();
  assert.equal(results[0].getAttribute('aria-expanded'), 'false');
  assert.equal(results[1].getAttribute('aria-expanded'), 'true');
  const outcome = root.ownerDocument.getElementById(results[1].getAttribute('aria-controls'));
  assert.equal(outcome.querySelector(':scope > section:last-child p').textContent, '下一次 second');
  assert.equal(outcome.closest('article'), open.closest('article'));
  assert.equal(waiting.disabled, true);
  assert.equal(waiting.textContent, '最早 12月20日 验证');
  ready.click();
  waiting.click();
  open.click();
  assert.deepEqual(calls, [ready, open]);
  results[1].focus();
  sync(761);
  assert.equal(root.ownerDocument.activeElement, results[1]);
  assert.equal(results[1].getAttribute('aria-expanded'), 'true');
  assert.equal(find('[data-open-action="pending"]'), ready);
});

test('phone filters keep search focus, native select values and record IDs across grid updates', t => {
  const item = id => `<button class="history-record" data-open-record="${id}">
    <span class="history-category">复盘</span><span class="history-status verified">已验证</span></button>`;
  const {root, find, sync} = fixture(t, `<section class="history-page">
    <div class="history-filters"><label><span class="history-search-input-wrap"><input id="history-search" value="散步"></span></label>
      <select id="history-type"><option value="all">全部</option><option value="decision">决策</option></select>
      <select id="history-year"><option value="all">全部年份</option></select>
      <select id="history-month" disabled><option value="all">先选年份</option></select></div>
    <div id="history-record-grid">${item('first')}${item('second')}</div></section>`);
  const search = find('#history-search'), type = find('#history-type');
  search.focus();
  search.setSelectionRange(1, 1);
  sync();
  const toggle = find('.phone-history-filter');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(root.querySelectorAll('.history-record').length, 2);
  toggle.click();
  type.value = 'decision';
  find('#history-record-grid').innerHTML = item('second');
  sync();
  sync(760);
  assert.equal(root.querySelectorAll('.phone-history-filter').length, 1);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert(toggle.classList.contains('is-set'));
  assert.equal(root.querySelectorAll('.history-record .history-category .phone-archive-icon').length, 1);
  assert.equal(root.querySelectorAll('.history-record .phone-recap-kinds use').length, 1);
  assert.equal(root.querySelectorAll('.phone-recap-paints').length, 1);
  assert.equal(find('[data-open-record]').dataset.openRecord, 'second');
  assert.equal(root.ownerDocument.activeElement, search);
  assert.equal(search.selectionStart, 1);
  assert.equal(find('#history-month').disabled, true);
  sync(761);
  assert.equal(find('.phone-history-filter'), toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(find('#history-type'), type);
  assert.equal(type.value, 'decision');
  assert.equal(search.value, '散步');
});

test('return to a deferred archive adjusts only the focused record on the live page', async t => {
  const item = '<button class="history-record" data-open-record="first"><span>查看</span></button>';
  const {root, find, sync} = fixture(t, '<section class="history-page">' + item + '</section>');
  const doc = root.ownerDocument;
  const frames = [], moves = [];
  doc.defaultView.requestAnimationFrame = callback => frames.push(callback);
  doc.defaultView.scrollBy = options => moves.push(options);
  const context = {route: 'history', recordId: 'first'};
  for (const mode of ['restore', 'navigated', 'refocused']) {
    sync();
    const old = find('button');
    old.getBoundingClientRect = () => ({top: 160});
    old.firstElementChild.click();
    root.innerHTML = '<section class="history-page">' + item + '</section>';
    sync();
    const link = find('button');
    link.getBoundingClientRect = () => ({top: 410});
    restoreArchivePosition(context, doc);
    await Promise.resolve();
    if (mode !== 'refocused') link.focus();
    if (mode === 'navigated') root.innerHTML = '<section class="history-page">' + item + '</section>';
    assert.equal(frames.length, 1);
    frames.shift()();
  }
  assert.deepEqual(moves, [{top: 250, behavior: 'instant'}]);
});
