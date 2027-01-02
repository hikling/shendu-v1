import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cardColors, periodIndex} from '../../shendu/iphone/web/card-palettes.js';
import {recapPalette} from '../../shendu/iphone/web/recap-scenes.js';

test('card colours cover 144 distinct pairs, with different corners on adjacent cards', () => {
  for (const surface of ['daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'decision', 'history', 'recap']) {
    const paint = i => surface === 'recap' ? recapPalette(i).glass : cardColors(surface, i);
    const pairs = Array.from({length: 144}, (_, i) => paint(i));
    assert.equal(new Set(pairs.map(pair => pair.join('/'))).size, 144, surface);
    for (const side of [0, 1]) {
      assert.equal(new Set(pairs.map(pair => pair[side])).size, 12);
      for (const [i, pair] of pairs.entries()) {
        assert.match(pair[side], /^#[\da-f]{6}$/i);
        assert.notEqual(pair[side], pairs[(i + 1) % pairs.length][side], surface + ' at ' + i);
      }
    }
    assert.deepEqual(paint(144), pairs[0]);
  }
});

test('date indices are time-zone independent and other periods always yield usable colours', () => {
  for (const [one, two] of [['2026-12-31', '2027-01-01'], ['2024-02-29', '2024-03-01']]) {
    assert.equal(periodIndex(two), periodIndex(one) + 1);
  }
  for (const key of [undefined, '', '2026', '2026-W50', '2026-12', '2026-Q4', '2026-13-42']) {
    assert.ok(cardColors('weekly', periodIndex(key)).every(Boolean));
  }
});
