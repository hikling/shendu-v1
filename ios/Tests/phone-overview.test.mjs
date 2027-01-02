import test from 'node:test';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {JSDOM} from './dom.mjs';
import {overviewVerifiedRecords} from '../../shendu/public/overview-reel.js';
import {phoneRecapGroups, createPhoneRecaps} from '../../shendu/iphone/web/phone-overview.js';

const types = {
  daily: {label: '每日复盘'}, decision: {label: '重大决策'}, weekly: {label: '每周复盘'},
  monthly: {label: '每月复盘'}, quarterly: {label: '90 天复盘'}, yearly: {label: '年度复盘'}
};
const make = (id, type, period, fields) => ({id, type, period, status: 'verified', ...fields});

test('verified days sort newest first, retaining distinct decision records and the selected revision', () => {
  const records = [
    make('m', 'monthly', '2026-11', {verified_at: '2026-12-12T15:59:00Z'}),
    make('w', 'weekly', '2026-W49', {verification: {actualAt: '2026-12-12T16:00:00Z'}}),
    make('c', 'decision', '2026-12-12'), make('b', 'decision', '2026-12-12'),
    make('d', 'daily', '2026-12-12', {verified_at: '2026-12-13T09:00:00Z'}),
    make('old', 'daily', '2026-12-12', {verified_at: '2026-12-12T13:00:00Z'}),
    make('q', 'quarterly', '2026-11-23', {verified_at: '2026-12-12T12:00:00Z'}),
    make('y', 'yearly', '2025', {updated_at: '2026-01-01T02:00:00Z'}),
    make('pending', 'daily', '2026-12-13', {status: 'completed'})
  ];
  const original = structuredClone(records);
  const chosen = overviewVerifiedRecords(records, types);
  const groups = phoneRecapGroups(chosen);
  assert.deepEqual(groups.map(g => [g.day, g.items.map(r => r.id)]), [
    ['2026-12-13', ['w']], ['2026-12-12', ['d', 'm', 'b', 'c']],
    ['2026-11-23', ['q']], ['2026-01-01', ['y']]
  ]);
  assert.deepEqual(phoneRecapGroups([...chosen].reverse()), groups);
  assert.deepEqual(records, original);
});

test('missing or malformed dates never combine unrelated records or turn into today', () => {
  const groups = phoneRecapGroups([
    make('1', 'daily', '2026-02-30'), make('2', 'monthly', '2026-02', {verified_at: 'unknown'}),
    make('3', 'yearly', '2025', {created_at: '2025-12-31T18:23:00Z'}),
    make('4', 'daily', '2026-02-03', {status: 'draft'})
  ]);
  assert.deepEqual(groups.map(g => [g.day, g.items.length]), [['2026-01-01', 1], ['', 1], ['', 1]]);
});

test('a single card opens directly, a shared date offers every record and returns focus to its day', t => {
  const {window} = new JSDOM('<main></main><div id="modal-root"></div>');
  const {document} = window;
  globalThis.document = document;
  t.after(() => { delete globalThis.document; window.close(); });
  const opened = [], modal = document.querySelector('#modal-root');
  const records = [
    make('a', 'daily', '2026-12-13', {verification: {result: '<img src=x onerror=alert(1)>'}}),
    make('b', 'decision', '2026-12-13', {title: '<script>danger</script>'}),
    make('c', 'weekly', '2026-W49', {verified_at: '2026-12-13T12:00:00Z'}),
    make('d', 'daily', '2026-12-12'), make('e', 'daily', '2026-11-29')
  ];
  const recaps = createPhoneRecaps({
    records, types, artwork: new Map(), formatDate: value => value, summary: () => '正文',
    esc: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    openModal(html, size) { modal.innerHTML = `<div class="${size}">${html}</div>`; },
    closeModal() { modal.replaceChildren(); }, openRecord: record => opened.push(record)
  });
  document.querySelector('main').append(recaps.root);
  const days = recaps.root.querySelectorAll('.phone-recap');
  assert.equal(days.length, 3);
  assert.equal(recaps.root.querySelectorAll('filter, .phone-recap-scene').length, 0);
  for (const card of days) {
    const icon = card.querySelector('.phone-recap-kinds use');
    assert.equal(icon.getAttribute('href'), '#horizon-' + card.dataset.recapScene);
    assert.ok(recaps.root.querySelector(icon.getAttribute('href')));
  }
  assert.equal(recaps.root.querySelectorAll('.phone-recap-month').length, 2);
  assert.equal(recaps.root.querySelector('[data-overview-type]'), null);
  assert.match(days[0].textContent, /3 篇/);
  assert.equal(days[0].dataset.recapKind, 'daily');
  assert.deepEqual([...days[0].querySelectorAll('.phone-recap-kinds [data-recap-kind]')].map(node => node.dataset.recapKind),
    ['daily', 'weekly']);
  assert.equal(days[0].querySelector('.phone-recap-kinds small').textContent, '等 3 篇');
  assert.equal(days[0].querySelector('time').dateTime, '2026-12-13');
  assert.equal(days[0].getAttribute('aria-haspopup'), 'dialog');
  recaps.root.setAttribute('inert', '');
  days[1].click();
  assert.equal(opened.length, 0);
  recaps.root.removeAttribute('inert');
  days[1].querySelector('.phone-recap-kinds svg').dispatchEvent(new window.MouseEvent('click', {bubbles: true}));
  assert.strictEqual(opened[0], records[3]);
  assert.equal(modal.children.length, 0);
  days[0].querySelector('strong').click();
  const choices = modal.querySelectorAll('.phone-recap-choice');
  assert.equal(choices.length, 3);
  assert.match(choices[1].textContent, /2026-W49/);
  assert.match(choices[2].textContent, /<script>/);
  assert.equal(document.querySelector('img, script'), null);
  choices[2].querySelector('strong').click();
  assert.strictEqual(opened[1], records[1]);
  assert.equal(modal.children.length, 0);
  recaps.focusRecord('b');
  assert.equal(document.activeElement, days[0]);
  days[0].click();
  recaps.dispose();
  assert.equal(modal.children.length, 0);
  recaps.root.remove();
  days[1].click();
  assert.equal(opened.length, 2);
});

test('twelve illustrated day cards keep their palette, scenery and action when a new day arrives', t => {
  const {window} = new JSDOM('<main></main>');
  globalThis.document = window.document;
  t.after(() => { delete globalThis.document; window.close(); });
  const records = Array.from({length: 13}, (_, i) => make('day-' + i, 'daily', '2026-12-' + (25 - i)));
  const artwork = new Map(records.map(({id}) => [id, {src: '/records/' + id + '.webp'}]));
  const cards = days => {
    const {root} = createPhoneRecaps({records: days, types, artwork, formatDate: String, esc: String, summary: () => '散步'});
    assert.equal(root.querySelectorAll('filter').length, Math.min(days.length, 12));
    const ids = [...root.querySelectorAll('[id]')].map(el => el.id);
    assert.equal(new Set(ids).size, ids.length, 'Repeated scenes must reuse one resource');
    assert.equal(root.querySelectorAll('clipPath').length, 1);
    assert.equal(root.querySelectorAll('[id^="horizon-"]').length, Math.min(days.length, 12));
    const pairs = new Set([...root.querySelectorAll('button.phone-recap')].map(card =>
      ['--card-start', '--card-end'].map(name => card.style.getPropertyValue(name)).join(' ')));
    assert.equal(pairs.size, days.length, 'Repeating a landscape must not repeat its glass');
    return [...root.querySelectorAll('button.phone-recap')].map(card => {
      const scene = card.querySelector('.phone-recap-scene[aria-hidden="true"]');
      const name = scene.dataset.scene;
      assert.equal(card.dataset.recapScene, name);
      assert.equal(card.querySelector('.phone-recap-kinds use').getAttribute('href'), '#horizon-' + name);
      const horizon = root.querySelector('#horizon-' + name);
      assert.equal(horizon.querySelector('.recap-disc').getAttribute('fill'), 'url(#sky-' + name + ')');
      assert.ok(horizon.querySelector('.recap-sun'));
      assert.ok(horizon.querySelector('.recap-night'));
      assert.ok(root.querySelector('#hill-' + name));
      assert.ok(root.querySelector('#sky-' + name));
      assert.notEqual(card.style.getPropertyValue('--badge-ink'), card.style.getPropertyValue('--badge-night'));
      assert.equal(scene.querySelector('use').getAttribute('href'), '#land-' + name);
      assert.equal(scene.querySelector('img').style.filter.replaceAll('"', ''), 'url(#ink-' + name + ')');
      assert.equal(root.querySelector('#land-' + name + ' path').getAttribute('fill'), 'url(#wash-' + name + ')');
      assert.equal(root.querySelectorAll('#ink-' + name + ' feComponentTransfer > *').length, 3);
      assert.equal(card.querySelectorAll('.phone-recap-arrows[aria-hidden="true"] path').length, 3);
      assert.equal(card.querySelector('.phone-recap-kinds').textContent.trim(), '每日复盘');
      assert.equal(scene.querySelector('img').getAttribute('src'), artwork.get(days[Number(card.dataset.recapIndex)].id).src);
      assert.equal(card.querySelector('a,button,[tabindex]'), null);
      return scene.dataset.scene;
    });
  };
  const existing = cards(records.slice(1));
  assert.equal(new Set(existing).size, 12);
  assert.deepEqual(cards(records).slice(1), existing);
  assert.deepEqual(cards(records.slice(-2)), existing.slice(-2));
  assert.deepEqual(cards(records.slice(-4)), ['fern', 'peaks', 'blossom', 'tide']);
});

test('daily overview cards match history geometry and defer summary reads to missing verification copy', async t => {
  const {window} = new JSDOM(`<div id="app"><div class="overview-page"></div>
    <div class="history-page"><div class="history-record-grid"><button class="history-record"></button></div></div></div>`);
  const {document} = window;
  globalThis.document = document;
  t.after(() => { delete globalThis.document; window.close(); });
  // jsdom parses media conditions but needs screen rules explicitly enabled.
  for (const file of ['mobile-ui.css', 'phone-pages.css']) {
    const style = document.createElement('style');
    style.textContent = await readFile(new URL('../../shendu/iphone/web/' + file, import.meta.url), 'utf8');
    document.head.append(style);
    style.textContent = [...style.sheet.cssRules].filter(rule => rule.conditionText === 'screen')
      .flatMap(rule => [...rule.cssRules].map(child => child.cssText)).join('\n');
  }
  const records = [
    make('first', 'daily', '2026-12-13', {verification: {result: '散步  半小时'}}),
    make('second', 'daily', '2026-12-12', {verification: {result: ' ', adjustment: '明天早点出发'}}),
    make('third', 'daily', '2026-12-11')
  ];
  const reads = [], opened = [];
  const {root} = createPhoneRecaps({
    records, types, artwork: new Map([['first', {src: '/assets/records/daily.webp'}]]),
    formatDate: value => value, esc: String, openRecord: record => opened.push(record),
    summary(record) { reads.push(record.id); return '保留原摘要'; }
  });
  document.querySelector('.overview-page').append(root);
  const cards = [...root.querySelectorAll('button.phone-recap')];
  assert.deepEqual(reads, ['third']);
  assert.deepEqual(cards.map(card => card.querySelector('strong').textContent),
    ['散步 半小时', '明天早点出发', '保留原摘要']);
  const first = cards[0], image = first.querySelector('img');
  assert.equal(first.firstElementChild.tagName, 'TIME');
  assert.equal(first.querySelector('time span').textContent.trim(), '· 周日');
  assert.equal(cards[1].querySelector('img'), null);
  assert.equal(image.getAttribute('src'), '/assets/records/daily.webp');
  assert.equal(image.getAttribute('loading'), 'lazy');
  assert.equal(first.querySelector('time').textContent, '12月13日 · 周日');
  assert.equal(first.querySelector('time').getAttribute('aria-label'), '2026年12月13日星期日');
  const badge = first.querySelector('.phone-recap-kinds');
  const emblem = badge.querySelector('svg[aria-hidden="true"][focusable="false"]');
  const badgeStyle = window.getComputedStyle(badge);
  assert.equal(badge.querySelector('[data-recap-kind="daily"]').textContent, '每日复盘');
  assert.notEqual(window.getComputedStyle(emblem).display, 'none');
  assert.equal(badgeStyle.alignItems, 'center');
  assert.equal(badgeStyle.minHeight, '23px');
  assert.equal(window.getComputedStyle(emblem).borderRadius, '50%');
  assert.equal(emblem.getAttribute('width'), '20');
  assert.equal(window.getComputedStyle(root.querySelector('.recap-night')).display, 'none');
  image.click();
  assert.deepEqual(opened, [records[0]]);
  const history = document.querySelector('.history-record');
  const cardStyle = window.getComputedStyle(first);
  assert.ok(cardStyle.borderRadius);
  assert.equal(cardStyle.borderRadius, window.getComputedStyle(history).borderRadius);
  assert.equal(window.getComputedStyle(root).gap, window.getComputedStyle(history.parentElement).gap);
});
