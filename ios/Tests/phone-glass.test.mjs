import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from './dom.mjs';

function luminance(rgb) {
  const linear = rgb.map(channel => {
    const c = channel / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
}

test('iPhone anniversary covers have one shadowless gradient with readable titles for every palette', t => {
  const {window} = new JSDOM('<body class="sd-surface"><main id="app"><section class="date-marks-page">' +
    '<article class="date-mark-card"><header class="date-mark-cover"><span class="date-mark-pill"></span>' +
    '<h3>纪念日</h3></header><div class="date-mark-stamp"></div></article></section></main>');
  t.after(() => window.close());
  const doc = window.document;
  const addStyle = path => {
    const tag = doc.createElement('style');
    tag.textContent = readFileSync(new URL(path, import.meta.url), 'utf8');
    doc.head.append(tag);
    return tag;
  };
  addStyle('../../shendu/public/date-marks.css');
  const pages = addStyle('../Web/phone-pages.css');
  // jsdom does not evaluate device media or resolve custom properties in gradients.
  const rules = [...pages.sheet.cssRules].filter(rule => rule.conditionText === 'screen')
    .flatMap(rule => [...rule.cssRules]);
  const modern = rules.filter(rule => rule.conditionText?.includes('color-mix')).flatMap(rule => [...rule.cssRules]);
  pages.textContent = [...rules, ...modern].map(rule => rule.cssText).join('\n');
  const card = doc.querySelector('.date-mark-card');
  for (const element of [card, ...card.querySelectorAll('.date-mark-cover, .date-mark-pill, .date-mark-stamp')]) {
    assert.equal(window.getComputedStyle(element).boxShadow, 'none', element.className);
  }
  assert.equal(rules.find(rule => rule.selectorText?.endsWith('.date-mark-cover h3')).style.textShadow, 'none');
  const title = window.getComputedStyle(doc.querySelector('h3')).color.match(/\d+/g).map(Number);
  const covers = [...rules, ...modern].filter(rule => rule.selectorText?.endsWith(' .date-mark-cover'));
  assert.equal(covers.length, 2, 'cover gradient and pre-color-mix fallback');
  for (const {style} of covers) {
    const gradient = style.background;
    assert.equal(gradient.match(/gradient\(/g)?.length, 1);
    const stops = [...gradient.matchAll(/var\((--c-[\w-]+)\)(?:\s+(\d+)%,\s*white)?/g)];
    assert.equal(stops.length, 3);
    const palettes = new Set();
    for (let i = 0; i < 10; i++) {
      card.dataset.palette = String(i);
      const palette = window.getComputedStyle(card);
      const colors = stops.map(([, property, percent = 100]) => {
        const value = palette.getPropertyValue(property).trim();
        assert.match(value, /^#[a-f0-9]{6}$/i);
        return value.slice(1).match(/../g).map(pair => 255 + (parseInt(pair, 16) - 255) * percent / 100);
      });
      palettes.add(colors.join());
      // The minimum of each sRGB channel bounds the contrast between stops too.
      const darkest = [0, 1, 2].map(c => Math.min(...colors.map(rgb => rgb[c])));
      const contrast = (luminance(darkest) + .05) / (luminance(title) + .05);
      assert.ok(contrast >= 4.5, 'palette ' + i + ' contrast ' + contrast);
    }
    assert.equal(palettes.size, 10);
  }
});
