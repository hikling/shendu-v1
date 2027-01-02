import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

// Include desktop sheet defaults so a removed phone override cannot silently
// restore a second frosted panel or a white surface in a dark dialog.
function sheet(t, dark) {
  const {window} = new JSDOM(`<body class="sd-surface"><div id="modal-root">
    <div class="sd-dialog modal legacy-dialog"><div data-legacy-dialog-body>
      <div class="modal-head"><button class="modal-close"></button></div>
      <div class="lock-summary"></div>
      <div class="modal-actions">
        <button class="btn btn-ghost"></button>
        <button id="delete-draft-confirm" class="btn btn-red"></button>
      </div>
    </div></div>
  </div></body>`);
  t.after(() => window.close());
  const doc = window.document;
  for (const path of ['../../shendu/public/workspace-pages.css', '../../shendu/iphone/web/mobile-ui.css', '../../shendu/iphone/web/appearance.css']) {
    const tag = doc.createElement('style');
    tag.textContent = readFileSync(new URL(path, import.meta.url), 'utf8');
    doc.head.append(tag);
    // jsdom does not switch on screen media queries.
    tag.textContent = [...tag.sheet.cssRules].flatMap(rule => {
      if (rule.selectorText) return rule.cssText;
      if (rule.conditionText === 'screen' || (dark && rule.conditionText === 'screen and (prefers-color-scheme: dark)')) {
        return [...rule.cssRules].map(item => item.cssText);
      }
      return [];
    }).join('\n');
  }
  return selector => window.getComputedStyle(doc.querySelector(selector));
}

for (const dark of [false, true]) {
  test(`review confirmation keeps a single glass surface in ${dark ? 'dark' : 'light'} mode`, t => {
    const style = sheet(t, dark);
    const close = style('.modal-close');
    assert.ok(parseFloat(close.minWidth) >= 44 && parseFloat(close.minHeight) >= 44);
    assert.equal(style('.modal-head').boxShadow, 'none');
    assert.equal(style('.lock-summary').color, 'var(--m-ink)');
    assert.equal(style('.lock-summary').boxShadow, 'none');
    assert.equal(style('.btn-ghost').backdropFilter, 'none');
    if (dark) assert.equal(style('#delete-draft-confirm').color, 'var(--night-alert)');
  });
}
