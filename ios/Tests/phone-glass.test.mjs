import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

const css = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const web = css('../../shendu/public/date-marks.css');
const phone = [css('../../shendu/iphone/web/compact.css'), css('../../shendu/iphone/web/mobile-ui.css'), css('../../shendu/iphone/web/phone-pages.css')].join('\n');

function fixture(t, markup) {
  const {window} = new JSDOM('<body class="sd-surface">' + markup + '</body>');
  t.after(() => window.close());
  const doc = window.document;
  function add(source) {
    const tag = doc.createElement('style');
    tag.textContent = source;
    doc.head.append(tag);
    return tag;
  }
  // jsdom does not activate screen media queries.
  function applyPhone(source = phone, width = 393) {
    const tag = add(source);
    const rules = [...tag.sheet.cssRules].filter(rule => {
      const max = rule.conditionText?.match(/^\(max-width:\s*(\d+)px\)$/);
      return rule.conditionText === 'screen' || (max && width <= Number(max[1]));
    }).flatMap(rule => [...rule.cssRules]);
    const modern = rules.filter(rule => rule.conditionText?.includes('color-mix')).flatMap(rule => [...rule.cssRules]);
    tag.textContent = [...rules, ...modern].map(rule => rule.cssText).join('\n');
    return [...tag.sheet.cssRules].filter(rule => rule.selectorText);
  }
  return {doc, add, applyPhone, style: selector => window.getComputedStyle(doc.querySelector(selector))};
}

test('anniversary covers use the original desktop highlights, rings and palette without shadows', t => {
  const {doc, add, applyPhone, style} = fixture(t, '<main id="app"><section class="date-marks-page">' +
    '<article class="date-mark-card"><div class="date-mark-cover"><span class="date-mark-pill"></span>' +
    '<h3>纪念日</h3></div><div class="date-mark-stamp"></div></article></section></main>');
  const desktop = add(web);
  const card = doc.querySelector('.date-mark-card');
  const colors = () => Array.from({length: 10}, (_, index) => {
    card.dataset.palette = String(index);
    const palette = style('.date-mark-card');
    return ['--c-a', '--c-b', '--c-c'].map(name => palette.getPropertyValue(name).trim());
  });
  const expected = colors();
  assert.equal(new Set(expected.map(row => row.join())).size, 10);
  // jsdom drops multilayer gradients containing var(). Resolve the stops
  // from a real card before comparing the two cascades.
  const palette = style('.date-mark-card');
  const resolveStops = source => source.replace(/var\((--c-[\w-]+)\)/g, (_, name) =>
    palette.getPropertyValue(name).trim());
  desktop.textContent = resolveStops(web);
  const gradient = style('.date-mark-cover').backgroundImage;
  assert.match(gradient, /^radial-gradient\(.+linear-gradient\(/);
  const title = style('h3').color;
  const rules = applyPhone(resolveStops(phone));
  assert.deepEqual(colors(), expected);
  assert.equal(style('.date-mark-cover').backgroundImage, gradient);
  assert.equal(style('h3').color, title);
  assert.equal(rules.some(rule => /\.date-mark-cover::(before|after)/.test(rule.selectorText)), false);
  for (const selector of ['.date-mark-card', '.date-mark-cover', '.date-mark-pill', '.date-mark-stamp']) {
    assert.equal(style(selector).boxShadow, 'none', selector);
  }
  assert.equal(rules.find(rule => rule.selectorText?.endsWith('.date-mark-cover h3')).style.textShadow, 'none');
});

test('the screen palette works even if WebKit does not recognize a transparency or forced-colors query', t => {
  const {doc, add} = fixture(t, '<div id="app"><main id="main-content"><button class="phone-recap"></button></main></div>');
  const sheet = add(css('../../shendu/iphone/web/card-glass.css')).sheet;
  const modern = [...sheet.cssRules].find(rule => rule.conditionText?.includes('color-mix'));
  // A browser that only matches "screen" still needs the complete tint.
  const screen = [...modern.cssRules].find(rule => rule.conditionText === 'screen');
  assert.ok(screen, 'An unknown media feature must not suppress all card backgrounds');
  const rules = [...screen.cssRules];
  const card = doc.querySelector('.phone-recap');
  const fill = rules.find(rule => rule.selectorText && card.matches(rule.selectorText) &&
    rule.style.getPropertyValue('--card-glass'));
  const value = name => fill.style.getPropertyValue(name).replace(/,\s*/g, ', ');
  assert.equal(value('--card-mix'), 'color-mix(in srgb, var(--card-end) 81%, var(--card-start))');
  assert.equal(value('--card-wash'), 'color-mix(in srgb, var(--card-mix) var(--card-strength), transparent)');
  assert.equal(value('--card-glass'), 'linear-gradient(118deg, var(--card-wash), transparent 94%), var(--card-base)');
  assert.equal(fill.style.background, 'var(--card-opaque, var(--card-glass))');
  const solid = rules.find(rule => rule.conditionText?.includes('prefers-reduced-transparency: reduce'));
  assert.ok(solid.conditionText.includes('forced-colors: active'));
  const override = [...solid.cssRules].find(rule => doc.body.matches(rule.selectorText));
  assert.equal(override.style.getPropertyValue('--card-opaque'), 'var(--m-glass-surface)');
});

test('the single card wash and recap scenery soften together in dark mode', t => {
  const {add} = fixture(t, '');
  const sheet = add([css('../../shendu/iphone/web/card-glass.css'), phone, css('../../shendu/iphone/web/appearance.css')].join('\n')).sheet;
  function values(group, night = false) {
    return [...group.cssRules].flatMap(rule => {
      const dark = night || Boolean(rule.conditionText?.includes('prefers-color-scheme: dark'));
      if (rule.cssRules?.length) return values(rule, dark);
      const strength = rule.style?.getPropertyValue('--card-strength');
      if (strength) return [{dark, strength}];
      if (rule.selectorText === '.phone-recap-scene > svg') return [{dark, opacity: Number(rule.style.opacity)}];
      return [];
    });
  }
  const layers = values(sheet);
  assert.deepEqual(layers.filter(item => item.strength), [{dark: false, strength: '14%'}, {dark: true, strength: '7%'}]);
  assert.deepEqual(layers.filter(item => 'opacity' in item), [{dark: false, opacity: .365}, {dark: true, opacity: .29}]);
});

test('iPhone date totals share a baseline and reserve the accent for digits at 320pt', t => {
  const {add, applyPhone, style} = fixture(t, '<main id="app"><div class="date-marks-page">' +
    '<article class="date-mark-card" data-palette="1"><div class="date-mark-metric">' +
    '<span class="date-mark-period">已经</span><span class="date-mark-metric-pill">' +
    '<strong>2,463<small>天</small></strong></span></div></article></div></main>');
  add(web);
  applyPhone(phone, 320);
  assert.equal(style('.date-mark-metric').alignItems, 'baseline');
  const pill = style('.date-mark-metric-pill');
  assert.equal(pill.padding, '0px');
  assert.equal(pill.boxShadow, 'none');
  assert.equal(pill.borderTopWidth, '0px');
  assert.equal(style('small').color, style('.date-mark-period').color);
  assert.notEqual(pill.color, style('small').color);
});

test('new and edited date illustrations have square hit targets independent of image loading', t => {
  const {add, applyPhone, style} = fixture(t, '<div id="modal-root"><div class="sd-dialog modal date-marks-dialog">' +
    '<div class="date-mark-avatar-options"><span class="sd-ui-host" style="display:contents">' +
    '<label class="date-mark-avatar-option" data-slot="label"><input type="radio" name="avatarChoice" checked>' +
    '<img width="48" height="48" alt=""></label></span></div></div></div>');
  add(web);
  // A narrow landscape dialog can lose 124pt to the two safe-area insets.
  applyPhone(phone, 568);
  assert.match(style('.date-mark-avatar-options').gridTemplateColumns, /^repeat\(4,/);
  const option = style('.date-mark-avatar-option');
  assert.equal(option.boxSizing, 'border-box');
  assert.equal(option.width, option.height);
  assert.ok(parseFloat(option.width) - 2 * parseFloat(option.borderLeftWidth) >= 44);
  assert.equal(option.borderRadius, '50%');
  const avatar = style('img');
  assert.equal(avatar.width, avatar.height);
  assert.equal(avatar.borderRadius, '50%');
  assert.equal(avatar.objectFit, 'cover');
});

test('recaps, saved titles and untitled history excerpts share compact reading type', t => {
  const {doc, applyPhone, style} = fixture(t, '<main id="app"><strong class="phone-recap-copy"></strong>' +
    '<article class="history-record"><strong class="history-record-title"></strong>' +
    '<span class="is-period-title"></span><span class="history-record-excerpt"></span></article></main>');
  const rules = applyPhone();
  // jsdom leaves custom properties in font shorthands unresolved.
  const type = style('body').getPropertyValue('--m-archive-copy');
  assert.match(type, /clamp\(15px,\s*[\d.]+vw,\s*16px\)/);
  const previews = rules.filter(rule => rule.style.font === 'var(--m-archive-copy)');
  for (const selector of ['.phone-recap-copy', '.history-record-title', '.history-record-excerpt']) {
    assert.ok(previews.some(rule => doc.querySelector(selector).matches(rule.selectorText)), selector);
  }
});
