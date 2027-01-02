import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

const styles = ['mobile-ui', 'phone-reviews', 'phone-finance', 'appearance', 'card-glass']
  .map(name => readFileSync(new URL('../../shendu/iphone/web/' + name + '.css', import.meta.url), 'utf8')).join('\n');

test('summaries and review questions use neutral glass while list cards retain their washes', t => {
  const {window} = new JSDOM(`<body class="sd-surface"><div id="app"><main id="main-content">
    <div class="overview-page"><div class="overview-type-card type-daily">
      <button class="overview-type-trigger"><span class="phone-entry"></span></button>
    </div><button class="phone-recap"></button></div>
    <section id="daily-editor">
      <div class="daily-prompt"></div><div class="daily-prompt daily-finance-prompt"></div>
      <div class="daily-prompt extended-answer-prompt"></div>
    </section>
    <div class="history-record"></div><div class="action-archive-card"></div>
    <div class="finance-page"><div class="finance-summary"></div>
      <div class="finance-summary finance-annual-summary"></div>
      <button class="finance-day-card"></button><div class="finance-spread-day"></div>
    </div></main></div></body>`);
  t.after(() => window.close());
  const doc = window.document;
  const sheet = doc.createElement('style');
  sheet.textContent = styles;
  doc.head.append(sheet);
  // jsdom skips screen media queries and leaves variables unresolved. Check
  // selector coverage directly, including the later night and tint overrides.
  const declarations = group => [...group.cssRules].flatMap(rule =>
    rule.selectorText ? [rule] : rule.cssRules ? declarations(rule) : []);
  const rules = declarations(sheet.sheet);
  const backgrounds = rules.filter(rule => rule.style.background);
  const fills = node => backgrounds.filter(rule => node.matches(rule.selectorText)).map(rule => rule.style.background);
  for (const node of doc.querySelectorAll('.overview-type-trigger, .finance-summary')) {
    assert.equal(fills(node).at(-1), 'var(--m-glass-clear)', node.className);
  }
  const editor = doc.querySelector('#daily-editor');
  for (const locked of ['false', 'true']) {
    editor.dataset.dailyLocked = locked;
    for (const node of editor.querySelectorAll('.daily-prompt')) {
      assert.deepEqual(fills(node), ['var(--m-glass-clear)'], node.className + ' locked=' + locked);
    }
  }
  for (const node of doc.querySelectorAll('.phone-recap, .history-record, .action-archive-card, .finance-day-card, .finance-spread-day')) {
    assert.match(fills(node).at(-1), /var\(--card-glass\)/, node.className);
  }
  const clear = rules.filter(rule => rule.style.getPropertyValue('--m-glass-clear') && doc.body.matches(rule.selectorText));
  assert.deepEqual(clear.map(rule => rule.style.getPropertyValue('--m-glass-clear')),
    ['var(--glass-bg-strong)', 'var(--m-glass-surface)']);
  assert.match(clear[1].parentRule.conditionText, /prefers-reduced-transparency: reduce/);
  assert.match(clear[1].parentRule.conditionText, /forced-colors: active/);
});
