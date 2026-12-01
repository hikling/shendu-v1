import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const css = readFileSync(new URL('../public/route-controls.css', import.meta.url), 'utf8');

test('workspace accents reach body-level portals and clear on review and account navigation', () => {
  const {window} = new JSDOM('<style></style><main id="app"></main><div id="modal-root"></div><div role="listbox"></div>');
  const {document} = window;
  document.querySelector('style').textContent = css;
  const main = document.querySelector('main');
  const portals = [document.querySelector('#modal-root'), document.querySelector('[role=listbox]')];
  const accent = node => window.getComputedStyle(node).getPropertyValue('--route-accent').trim();
  const accents = new Set();
  for (const content of [
    '<section class="history-page"></section>',
    '<section class="actions-page"></section>',
    '<div id="finance-workspace"><section class="workspace-page finance-page"></section></div>',
    '<div id="date-marks-workspace"><section class="workspace-page date-marks-page"></section></div>',
  ]) {
    main.innerHTML = content;
    const pageAccent = accent(main.firstChild);
    assert.match(pageAccent, /^#[\da-f]{6}$/i);
    accents.add(pageAccent);
    for (const portal of portals) assert.equal(accent(portal), pageAccent);
  }
  assert.equal(accents.size, 4);
  for (const other of ['<section class="workspace-page workspace-settings"></section>', '<div class="daily-art-flow"><div id="daily-finance" class="finance-daily"></div></div>', '<form id="login-form"></form>']) {
    main.innerHTML = other;
    for (const node of [main.firstChild, ...portals]) assert.equal(accent(node), '');
  }
  window.close();
});
