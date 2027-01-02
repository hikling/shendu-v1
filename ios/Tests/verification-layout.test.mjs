import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

// The production UI adapter puts each real control inside a display:contents
// host. Keep the hosts so selectors that assume direct button children fail.
function verification(t, type, width) {
  const {window} = new JSDOM(`<div id="modal-root"><div class="sd-dialog modal verification-dialog type-${type}">
    <div data-legacy-dialog-body><form id="verify-form">
      <div class="field"><textarea name="result" required></textarea></div>
      ${type === 'decision' ? '<div class="input-grid"></div><div id="decision-advice"></div>' : ''}
      <div class="field"><textarea name="adjustment" required></textarea></div>
      <div class="modal-actions">
        <span class="sd-ui-host" style="display:contents"><button class="btn btn-ghost" type="button" data-close>取消</button></span>
        <span class="sd-ui-host" style="display:contents"><button class="btn btn-primary" type="submit">提交并锁定结果</button></span>
      </div>
    </form></div></div></div>`);
  t.after(() => window.close());
  const doc = window.document;
  // jsdom has no screen size. Apply the relevant form rules in bundle order.
  function rulesForScreen(rules) {
    return [...rules].flatMap(rule => {
      if (rule.selectorText) return rule.selectorText.includes('.modal-actions') ? rule.cssText : [];
      const max = rule.conditionText?.match(/^\(max-width:\s*(\d+)px\)$/);
      return rule.conditionText === 'screen' || (max && width <= Number(max[1])) ? rulesForScreen(rule.cssRules) : [];
    });
  }
  for (const path of ['../../shendu/public/workspace-pages.css', '../../shendu/iphone/web/compact.css', '../../shendu/iphone/web/mobile-ui.css', '../../shendu/iphone/web/phone-pages.css']) {
    const tag = doc.createElement('style');
    tag.textContent = readFileSync(new URL(path, import.meta.url), 'utf8');
    doc.head.append(tag);
    tag.textContent = rulesForScreen(tag.sheet.cssRules).join('\n');
  }
  return selector => window.getComputedStyle(doc.querySelector(selector));
}

for (const [type, width] of [['daily', 320], ['decision', 393], ['weekly', 844]]) {
  test(`verification at ${width}px keeps one aligned row with a wider submit control`, t => {
    const style = verification(t, type, width);
    const row = style('.modal-actions');
    assert.equal(row.display, 'grid');
    assert.equal(row.gridTemplateColumns, 'minmax(0, 1fr) minmax(0, 2fr)');
    assert.equal(row.alignItems, 'stretch');
    for (const side of ['Left', 'Right']) {
      assert.equal(row['margin' + side], '0px');
      assert.equal(row['padding' + side], '0px');
    }
    for (const button of ['[data-close]', '[type="submit"]']) {
      const control = style(button);
      assert.ok(parseFloat(control.minHeight) >= 44);
      assert.equal(control.width, '100%');
      assert.equal(control.height, 'auto');
      assert.equal(control.whiteSpace, 'normal');
      assert.equal(control.overflowWrap, 'anywhere');
    }
  });
}
