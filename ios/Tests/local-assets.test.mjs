import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from './dom.mjs';
import {initLocalAssets, hasLocalAsset, resolveLocalAsset} from '../../shendu/iphone/web/local-assets.js';
import {cacheIllustrations} from '../../shendu/iphone/web/client-ui.js';
import {createPhoneRecaps} from '../../shendu/iphone/web/phone-overview.js';
import {createCache, MiB} from '../../shendu/iphone/web/cache.js';

const types = {
  daily: {label: '每日复盘'}, decision: {label: '重大决策'}, weekly: {label: '每周复盘'},
  monthly: {label: '每月复盘'}, quarterly: {label: '90 天复盘'}, yearly: {label: '年度复盘'}
};

test('offline asset bridge hydrates same-origin Blob URLs and rewrites built-in illustrations with zero network paths', async () => {
  const sampleBytes = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 \x04\x00\x00\x00\x01\x02\x03\x04', 'binary');
  const bridge = {
    async postMessage(payload) {
      assert.deepEqual(payload, {op: 'all'});
      return {
        '/assets/daily/journal.webp': {
          mime: 'image/webp',
          base64: sampleBytes.toString('base64')
        },
        '/assets/date-marks/avatars/daily.webp': {
          mime: 'image/webp',
          base64: sampleBytes.toString('base64')
        }
      };
    }
  };

  await initLocalAssets(bridge);
  assert.equal(hasLocalAsset('/assets/daily/journal.webp'), true);
  assert.equal(hasLocalAsset('/assets/daily/journal.webp?v=old'), true);
  const blobUrl = resolveLocalAsset('/assets/daily/journal.webp?v=1.0');
  assert.match(blobUrl, /^blob:/);

  const html = '<img src="/assets/daily/journal.webp" alt="">' +
    '<img src="/assets/date-marks/avatars/daily.webp?v=1.1.0" alt="">' +
    '<img src="/assets/unknown/other.webp" alt="">' +
    '<p>/assets/daily/journal.webp</p>';
  const rewritten = cacheIllustrations(html);
  assert.ok(rewritten.includes(`src="${blobUrl}"`));
  assert.ok(!rewritten.includes('src="/assets/daily/journal.webp'));
  assert.ok(rewritten.includes('src="/assets/unknown/other.webp?v=iphone-1.2.1"'));
  assert.ok(rewritten.includes('<p>/assets/daily/journal.webp</p>'));
});

test('progressive phone recaps mount 16 initial cards immediately and stream remaining batches to 75 without losing palette uniqueness', async t => {
  const {window} = new JSDOM('<main></main>');
  globalThis.document = window.document;
  t.after(() => { delete globalThis.document; window.close(); });

  const records = Array.from({length: 75}, (_, i) => {
    const month = String(12 - Math.floor(i / 28)).padStart(2, '0');
    const day = String(28 - (i % 28)).padStart(2, '0');
    return {
      id: `rec-${i}`,
      type: 'daily',
      period: `2026-${month}-${day}`,
      status: 'verified',
      verification: {result: `验证记录 ${i}`}
    };
  });
  const artwork = new Map(records.map(r => [r.id, {src: '/assets/records/daily-01-morning-window.webp'}]));
  const recaps = createPhoneRecaps({
    records,
    types,
    artwork,
    formatDate: String,
    esc: String,
    summary: () => '摘要'
  });
  window.document.querySelector('main').append(recaps.root);

  // First synchronous paint mounts only the initial 16-card batch.
  assert.equal(recaps.root.querySelectorAll('.phone-recap').length, 16);

  // Wait for progressive animation-frame batches to complete even under heavy parallel test CPU load.
  for (let attempt = 0; attempt < 40 && recaps.root.querySelectorAll('.phone-recap').length < 75; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const allCards = [...recaps.root.querySelectorAll('.phone-recap')];
  assert.equal(allCards.length, 75);
  const pairs = new Set(allCards.map(node =>
    node.style.getPropertyValue('--card-start') + node.style.getPropertyValue('--card-end')
  ));
  assert.equal(pairs.size, 75);
  recaps.dispose();
});

test('focusRecord flushes unrendered progressive batches on demand', t => {
  const {window} = new JSDOM('<main></main>');
  globalThis.document = window.document;
  t.after(() => { delete globalThis.document; window.close(); });

  const records = Array.from({length: 40}, (_, i) => ({
    id: `item-${i}`,
    type: 'daily',
    period: `2026-${String(12 - Math.floor(i / 20)).padStart(2, '0')}-${String(20 - (i % 20)).padStart(2, '0')}`,
    status: 'verified',
    verification: {result: '结果'}
  }));
  const recaps = createPhoneRecaps({
    records,
    types,
    artwork: new Map(),
    formatDate: String,
    esc: String,
    summary: () => ''
  });
  window.document.querySelector('main').append(recaps.root);
  assert.equal(recaps.root.querySelectorAll('.phone-recap').length, 16);

  recaps.focusRecord('item-38');
  assert.equal(recaps.root.querySelectorAll('.phone-recap').length, 40);
  assert.equal(window.document.activeElement?.dataset.recapIndex, '38');
  recaps.dispose();
});

test('delayed warm waits past login render and cancels cleanly if user logs out first', async () => {
  let requests = 0;
  const account = '00000000-0000-4000-8000-000000000999';
  const bridge = {
    postMessage({op, account: owner}) {
      if (op === 'open') return owner === account;
      if (op === 'stats') return {wifi: true, bytes: 0, limit: 500 * MiB, images: 0};
      return true;
    }
  };
  const cache = createCache({bridge, warmDelayMs: 60});
  cache.setRequest(async () => {
    requests++;
    return {receipts: []};
  });
  await cache.open(account);
  const pendingWarm = cache.warm({receiptIndex: true});
  assert.equal(requests, 0, 'warm must not hit network synchronously at login');
  await cache.logout();
  await pendingWarm;
  assert.equal(requests, 0, 'cancelled warm must not fire after logout');
});
