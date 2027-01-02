import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

const read = file => readFileSync(new URL(file.startsWith('Web/') ? '../../shendu/iphone/web/' + file.slice(4) : '../' + file, import.meta.url), 'utf8');
const appearance = read('Web/appearance.css');
const paper = JSON.parse(read('Shendu/Assets.xcassets/Paper.colorset/Contents.json')).colors;

function nightRules(t) {
  const {window} = new JSDOM('<style>' + appearance + '</style>');
  t.after(() => window.close());
  const groups = [...window.document.styleSheets[0].cssRules];
  const dark = groups.find(rule => rule.conditionText === 'screen and (prefers-color-scheme: dark)');
  const reduced = groups.find(rule => rule.conditionText?.includes('prefers-reduced-transparency'));
  assert.ok(reduced.conditionText.includes('prefers-color-scheme: dark'));
  const rules = [...dark.cssRules];
  return {rules, root: rules.find(rule => rule.selectorText === 'html:root').style,
    solid: [...reduced.cssRules].find(rule => rule.selectorText?.includes('html:root')).style};
}

function luminance(hex) {
  assert.match(hex, /^#[a-f0-9]{6}$/i);
  return hex.slice(1).match(/../g).reduce((total, pair, i) => {
    const v = parseInt(pair, 16) / 255;
    return total + [0.2126, 0.7152, 0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  }, 0);
}

test('the launch asset, native connection view and page follow the same system appearance', t => {
  for (const name of ['BrowserController', 'ConnectionController', 'AppDelegate']) {
    assert.doesNotMatch(read('Shendu/' + name + '.swift'), /overrideUserInterfaceStyle\s*=\s*\.(light|dark)/);
  }
  assert.doesNotMatch(read('Shendu/Info.plist'), /<key>UIUserInterfaceStyle<\/key>\s*<string>(Light|Dark)<\/string>/);
  assert.ok(paper.some(color => !color.appearances));
  const night = paper.find(color => color.appearances?.some(a => a.appearance === 'luminosity' && a.value === 'dark'));
  const {root, solid} = nightRules(t);
  const hex = ['red', 'green', 'blue'].map(key =>
    Math.round(Number(night.color.components[key]) * 255).toString(16).padStart(2, '0')).join('');
  assert.equal(root.getPropertyValue('--night-paper'), '#' + hex);
  for (const property of ['--m-glass-surface', '--m-dock-surface', '--m-dialog-surface']) {
    assert.ok(luminance(solid.getPropertyValue(property)) < 0.1);
  }
  assert.equal(solid.getPropertyValue('--m-overlay-blur'), 'none');
});

test('reduced transparency keeps dialogs and cards dark below the body as well as on the root', t => {
  const {window} = new JSDOM('<body class="sd-surface"><div id="modal-root"></div></body>');
  t.after(() => window.close());
  const {document} = window;
  // jsdom does not activate media queries. Replay both sets of matching
  // declarations in bundle order, including the body's opaque day defaults.
  for (const path of ['Web/mobile-ui.css', 'Web/appearance.css']) {
    const sheet = document.createElement('style');
    sheet.textContent = read(path);
    document.head.append(sheet);
    const active = [...sheet.sheet.cssRules].filter(rule =>
      rule.conditionText?.includes('prefers-reduced-transparency: reduce'));
    assert.ok(active.length);
    sheet.textContent = active.flatMap(rule => [...rule.cssRules]).map(rule => rule.cssText).join('\n');
  }
  const body = window.getComputedStyle(document.body);
  const root = window.getComputedStyle(document.documentElement);
  for (const name of ['--m-glass-surface', '--m-glass-elevated', '--m-glass-well', '--m-glass-tray',
    '--m-dialog-surface', '--m-dock-surface', '--m-overlay-bg']) {
    assert.equal(body.getPropertyValue(name), root.getPropertyValue(name), name);
    assert.ok(luminance(body.getPropertyValue(name)) < 0.1, name);
  }
  assert.equal(body.getPropertyValue('--m-glass-blur-heavy'), 'none');
});

test('all night accents are bridge-safe and legible on glass and primary controls', t => {
  const {root, rules} = nightRules(t);
  assert.equal(root.getPropertyValue('--m-main'), 'var(--night-accent)');
  const accents = rules.filter(rule => rule.style?.getPropertyValue('--night-accent'));
  assert.ok(accents.length >= 12);
  const onAccent = root.getPropertyValue('--night-on-accent');
  const nativeInk = read('Shendu/ConnectionController.swift').match(/let onAccent = pair\(0x[\da-f]+, 0x([\da-f]+)\)/)[1];
  for (const rule of accents) {
    const color = rule.style.getPropertyValue('--night-accent');
    for (const background of [onAccent, '#' + nativeInk, root.getPropertyValue('--night-sheet')]) {
      const ratio = (luminance(color) + .05) / (luminance(background) + .05);
      assert.ok(ratio >= 4.5, rule.selectorText + ' has low contrast ' + ratio);
    }
  }
  assert.doesNotMatch(appearance, /\.date-mark-cover|--c-[ab]\s*:/);
});

test('night colors cover populated finance rows, refund choices and stage templates', t => {
  const {rules} = nightRules(t);
  const {window} = new JSDOM(`<main id="app">
    <section class="finance-page"><article class="finance-day-card is-expense">
      <span class="finance-day-card-amount"><strong></strong></span>
      <span class="finance-day-card-share"><em></em></span>
    </article></section>
    <section class="workspace-stage"><summary class="template-summary-copy"><b>每日复盘</b></summary>
      <div data-ui-choice-for="name"><button role="radio" aria-checked="true"></button></div>
    </section>
    </main><div id="modal-root"><div class="finance-dialog">
    <button data-slot="select-trigger"><span>书籍</span></button><span class="help">自动分类</span>
    </div></div>`);
  t.after(() => window.close());
  const {document} = window;
  const sheet = document.createElement('style');
  sheet.textContent = rules.map(rule => rule.cssText).join('\n');
  document.head.append(sheet);
  const style = selector => window.getComputedStyle(document.querySelector(selector));
  assert.equal(style('.is-expense').getPropertyValue('--amount-ink'), 'var(--night-alert)');
  for (const selector of ['strong', 'em']) assert.match(style(selector).color, /--amount-ink/);
  assert.equal(style('[data-slot="select-trigger"] span').color, 'var(--m-ink)');
  assert.equal(style('.help').color, 'var(--m-sub)');
  assert.equal(style('.template-summary-copy b').color, 'var(--m-ink)');
  assert.equal(style('[role="radio"]').color, 'var(--m-main)');
});
