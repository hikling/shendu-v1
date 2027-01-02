import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

// jsdom parses media queries but does not switch them on for innerWidth.
// Exercise the rules inside the app screen media in their cascade order.
async function phoneDocument(t) {
  const {window} = new JSDOM('<div id="app"></div><div id="modal-root"></div>', {url: 'http://localhost/'});
  t.after(() => window.close());
  const doc = window.document;
  for (const file of ['mobile-ui.css', 'phone-palettes.css']) {
    const style = doc.createElement('style');
    style.textContent = await readFile(new URL('../../shendu/iphone/web/' + file, import.meta.url), 'utf8');
    doc.head.append(style);
    style.textContent = [...style.sheet.cssRules]
      .filter(rule => rule.conditionText === 'screen')
      .flatMap(rule => [...rule.cssRules].map(child => child.cssText)).join('\n');
  }
  return doc;
}

function luminance(hex, opacity = 1) {
  const rgb = hex.slice(1, 7).match(/../g).map(pair => {
    const value = 1 - opacity + opacity * parseInt(pair, 16) / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  });
  return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
}

function palette(doc, name, owner = doc.documentElement) {
  const style = doc.defaultView.getComputedStyle(owner);
  const token = key => {
    const value = style.getPropertyValue(key).trim();
    assert.ok(value, name + ' missing ' + key);
    return value;
  };
  const field = token('--m-field').replace(/var\((--[\w-]+)\)/g, (_, key) => token(key));
  const stops = field.match(/#[\da-f]{6}/gi);
  assert.ok(stops?.length, name + ' gradient colours');
  const darkest = Math.min(...stops.map(hex => luminance(hex, .2)));
  for (const key of ['--m-ink', '--m-main', '--m-sub']) {
    assert.ok((darkest + .05) / (luminance(token(key)) + .05) >= 4.5, name + ' ' + key);
  }
  for (const key of ['--m-edge', '--m-deep']) {
    assert.ok(1.05 / (luminance(token(key)) + .05) >= 4.5, name + ' button ' + key);
  }
  return field;
}

test('phone pages have distinct backgrounds and readable text when switching views in place', async t => {
  const doc = await phoneDocument(t);
  const app = doc.querySelector('#app');
  const fields = new Set();
  function check(name, owner) {
    const field = palette(doc, name, owner);
    assert.ok(!fields.has(field), name + ' repeated a previous background');
    fields.add(field);
    return field;
  }
  for (const name of ['overview-page', 'auth-paper-shell', 'finance-page', 'finance-page finance-annual-page',
    'history-page', 'workspace-page date-marks-page', 'workspace-page workspace-settings', 'workspace-page workspace-stage',
    'workspace-page workspace-guide', 'workspace-page workspace-activity', 'workspace-page workspace-users',
    'workspace-page workspace-backup', 'actions-page']) {
    app.className = name;
    check(name);
  }
  app.dataset.mobileActionsView = 'verified';
  const verified = check('verified');
  const modal = doc.querySelector('#modal-root');
  modal.innerHTML = '<div class="opening-reminder"></div>';
  check('reminder', modal);
  assert.equal(palette(doc, 'underlying actions'), verified);
  modal.replaceChildren();

  app.className = 'daily-art-flow';
  app.innerHTML = '<section class="daily-editor" hidden></section>';
  const editor = app.firstElementChild;
  let readonly;
  for (const type of ['daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'decision']) {
    if (type !== 'daily') app.dataset.reviewType = type;
    editor.dataset.dailyLocked = 'false';
    check(type);
    editor.dataset.dailyLocked = 'true';
    if (!readonly) readonly = check('read-only');
    assert.equal(palette(doc, 'locked ' + type), readonly);
  }
});
