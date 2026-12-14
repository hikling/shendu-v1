// Only the loopback fixture serves this observer. It never dispatches clicks,
// sets field values, or cancels a gesture. XCTest supplies the actual input.
const reviewInput = '[data-daily-pane="reflection"]:not([hidden]) .daily-prompt textarea:not([readonly])';
const keyboardCases = new Map([
  ['#verify-result', ['verify-input', '20']],
  ['#verify-adjustment', ['verify-next', '30']],
  [reviewInput, ['writing', '']]
]);
const steps = [
  ['.opening-close', '.phone-recap'],
  ['[data-mobile-tab="history"]', '.phone-recap'],
  ['[data-mobile-tab="actions"]', '.history-page'],
  ['[data-open-action]', '[data-mobile-actions-view="pending"]'],
  ['#verify-result', '#verify-form'],
  ['#verify-adjustment', '#verify-form'],
  ['#verify-form [data-close]', '#verify-form'],
  ['[data-mobile-actions-tab="verified"]', '.actions-page'],
  ['.phone-action-result', '[data-mobile-actions-view="verified"]'],
  ['[data-mobile-tab="finance"]', '.phone-action-result[aria-expanded="true"]'],
  ['[data-mobile-tab="date-marks"]', '.finance-page'],
  ['[data-mobile-marks-tab="calendar"]', '.date-marks-page'],
  ['[data-mobile-marks-tab="list"]', '[data-mobile-marks-view="calendar"]'],
  ['[data-mobile-tab="overview"]', '[data-mobile-marks-view="list"]'],
  ['.phone-recap', '.phone-recaps'],
  ['[data-daily-next]', '[data-daily-pane="evidence"]:not([hidden])'],
  ['[data-daily-back]', '[data-daily-pane="reflection"]:not([hidden])'],
  ['[data-daily-exit]', '[data-daily-pane="evidence"]:not([hidden])'],
  ['[data-overview-type="daily"]', '.overview-page'],
  ['[data-daily-next]', '[data-daily-pane="evidence"]:not([hidden])'],
  [reviewInput, '[data-daily-pane="reflection"]:not([hidden])'],
  ['.daily-flow-footer > #save-draft', '[data-daily-pane="reflection"]:not([hidden])'],
  ['.phone-chapter-picker', '.phone-review-meta [data-state="saved"]'],
  ['.phone-chapter-sheet [data-mobile-chapter-prompt]', '.phone-chapter-sheet'],
  ['[data-daily-exit]', '[data-daily-pane="evidence"]:not([hidden])'],
  ['.mobile-top-space-btn', '.phone-recap'],
  ['.iphone-settings', '.workspace-settings-menu']
];
let index = 0;
let failed = false;
let target;
function fail(reason) {
  if (!failed) void fetch('/failed?reason=' + encodeURIComponent(reason));
  failed = true;
}
function checkScale() {
  if (Math.abs(visualViewport.scale - 1) > 0.01) fail('Viewport zoomed at step ' + index);
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition, label) {
  for (let i = 0; i < 460 && !failed; i++) {
    if (condition()) return;
    await pause(90);
  }
  throw new Error((typeof label === 'function' ? label() : label) + ' at step ' + index);
}
// The simulator stays in portrait. Compare to its actual resting height
// independently of the application signal, even when innerHeight shrinks.
const restingHeight = innerHeight;
const hasKeyboard = () => document.documentElement.hasAttribute('data-ios-keyboard');
function finishInput(field) {
  // Move focus inside a trapped dialog. Background focus is deliberately
  // blocked and cannot be relied upon to dismiss the keyboard.
  const close = field.closest('.sd-dialog')?.querySelector('.modal-close');
  if (close) close.focus({preventScroll: true});
  else field.blur();
}
async function dismissed() {
  let stable = 0;
  await until(() => {
    const closed = !hasKeyboard() && Math.abs(restingHeight - visualViewport.height) < 8 &&
      visualViewport.offsetTop < 2 && document.activeElement?.localName !== 'textarea';
    stable = closed ? stable + 1 : 0;
    return stable >= 8;
  }, 'Keyboard still visible');
}
function checkActions() {
  const field = document.querySelector('#verify-adjustment').getBoundingClientRect();
  const cancel = document.querySelector('#verify-form [data-close]').getBoundingClientRect();
  const submit = document.querySelector('#verify-form [type=submit]').getBoundingClientRect();
  if (Math.abs(field.left - cancel.left) > 1 || Math.abs(field.right - submit.right) > 1 ||
      Math.abs(cancel.top - submit.top) > 1 || cancel.right >= submit.left ||
      submit.width < cancel.width * 1.8 || Math.min(cancel.height, submit.height) < 44) {
    throw new Error('Verification actions are offset, stacked or too small');
  }
}
async function checkInput(field, [scene, text]) {
  const footer = document.querySelector('#daily-editor .daily-flow-footer');
  const before = footer?.dataset.iosMaterial;
  const metrics = () => new URLSearchParams({
    focused: field === document.activeElement, keyboard: hasKeyboard(), length: field.value.length,
    width: innerWidth, layout: innerHeight, resting: restingHeight, visual: Math.round(visualViewport.height),
    display: screen.width + 'x' + screen.height, covered: document.documentElement.style.getPropertyValue('--ios-covered')
  });
  await until(() => field === document.activeElement && hasKeyboard() &&
    restingHeight - visualViewport.height > 80 && (!text || field.value.trim() === text),
    () => 'Waiting for ' + scene + ' ' + metrics());
  await pause(550);
  const area = field.closest('.sd-dialog')?.getBoundingClientRect();
  const box = field.getBoundingClientRect();
  const top = visualViewport.offsetTop;
  const height = visualViewport.height;
  // A fixed dialog can use visual coordinates, while layout coordinates
  // include the viewport pan. Check the complete outer surface and then
  // every child edge against that surface, in a single coordinate space.
  const surface = area || box;
  const fits = origin => surface.top >= origin - 1 && surface.bottom <= origin + height + 1;
  const clipped = area && (box.top < area.top - 1 || box.bottom > area.bottom + 1);
  if (field !== document.activeElement || !hasKeyboard() || box.height < 42 ||
      clipped || (!fits(0) && !fits(top))) {
    throw new Error('Hidden field in ' + scene + ' ' +
      [box.top, box.bottom, top, height, area?.top, area?.bottom].map(Math.round).join('/') + ' ' + metrics());
  }
  if (area) {
    checkActions();
    const row = document.querySelector('#verify-form .modal-actions').getBoundingClientRect();
    if (field.id === 'verify-adjustment' && row.bottom - box.top <= area.height - 28 &&
        row.bottom > area.bottom + 1) throw new Error('Clipped final verification actions');
  } else if (!footer || footer.offsetHeight || footer.hasAttribute('data-ios-material')) {
    throw new Error('Chapter bar still showing while writing');
  }
  const fade = parseFloat(getComputedStyle(document.getElementById('app'), '::before').top);
  if (!area && Math.abs(fade - top) > 1) throw new Error('Status fade did not follow keyboard pan');
  checkScale();
  const position = metrics();
  position.set('pan', Math.round(top));
  position.set('field', [box.top, box.bottom].map(Math.round).join('-'));
  if (area) position.set('dialog', [area.top, area.bottom].map(Math.round).join('-'));
  await fetch('/capture-' + scene + '?' + position);
  finishInput(field);
  await dismissed();
  if (!footer) return;
  const restored = () => document.querySelector('#daily-editor .daily-flow-footer');
  const barState = () => {
    const bar = restored();
    const info = metrics();
    info.set('pan', visualViewport.offsetTop);
    info.set('scale', visualViewport.scale);
    info.set('before', before || 'web');
    info.set('after', bar?.dataset.iosMaterial || 'web');
    info.set('bar', bar?.getBoundingClientRect().top + '/' + bar?.offsetHeight);
    return info;
  };
  await until(() => restored()?.offsetHeight && restored().hasAttribute('data-ios-material'),
    () => 'Missing restored chapter controls ' + barState());
  const actions = [...restored().querySelectorAll('button')].filter(button => button.offsetWidth);
  if (actions.length !== 3 || actions[0].id !== 'save-draft' ||
      !actions[1].matches('.phone-chapter-picker') || !actions[2].matches('[data-daily-next]') ||
      document.querySelectorAll('#save-draft').length !== 1) {
    throw new Error('Expected save, chapters, next after editing');
  }
  await fetch('/capture-restored?' + barState());
}

async function advance(node, selector) {
  const writing = keyboardCases.get(selector);
  if (writing) await checkInput(node, writing);
  if (++index === steps.length) {
    await fetch('/tap-passed');
    return;
  }
  if (steps[index][0] === '#verify-result') {
    // The shared dialog focuses its first field asynchronously. On a cold
    // simulator the keyboard can arrive seconds after that focus. Settle
    // focus before measuring the first tap, even if no resize has fired.
    await until(() => document.activeElement?.id === 'verify-result', 'Opening verification');
    finishInput(document.activeElement);
    await dismissed();
    checkActions();
    await fetch('/capture-verification');
    await dismissed();
  }
  reportTarget();
}

function center() {
  const [selector, page] = steps[index];
  if (!document.querySelector(page)) return;
  const node = Array.from(document.querySelectorAll(selector)).find(el => el.getClientRects().length);
  if (!node || node.disabled || node.closest('[inert]')) return;
  const rect = node.getBoundingClientRect();
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  if (!rect.width || !rect.height) return;
  if (!node.contains(document.elementFromPoint(x, y))) {
    if (!hasKeyboard() && [reviewInput, '[data-open-action]', '.phone-recap', '[data-daily-exit]'].includes(selector)) {
      node.scrollIntoView({block: 'center', behavior: 'instant'});
    }
    return;
  }
  return {node, x: x / innerWidth, y: y / innerHeight};
}
function reportTarget() {
  const start = performance.now();
  let previous;
  function ready() {
    if (failed) return;
    const point = center();
    if (point && point.node === previous?.node && point.x === previous.x && point.y === previous.y) {
      checkScale();
      if (failed) return;
      target = point.node;
      const params = new URLSearchParams({index, x: point.x, y: point.y});
      void fetch('/tap-ready?' + params);
      return;
    }
    if (performance.now() - start > 20000) return fail('No reachable target at step ' + index);
    previous = point;
    requestAnimationFrame(ready);
  }
  requestAnimationFrame(ready);
}
// Distinguish an intercepted native gesture from an unresponsive web control.
for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
  window.addEventListener(type, event => {
    const hit = target?.contains(event.target) ? 'target' : 'other';
    void fetch('/tap-contact?index=' + index + '&event=' + type + '&hit=' + hit);
    // A text field can begin editing without a synthesized click. Require
    // both the real contact and the resulting focused software keyboard.
    if (type === 'pointerdown' && event.isTrusted && hit === 'target' && keyboardCases.has(steps[index][0])) {
      const field = target;
      target = null;
      advance(field, steps[index][0]).catch(error => fail(error.message));
    }
  }, {capture: true, passive: true});
}
window.addEventListener('click', event => {
  checkScale();
  if (event.isTrusted && !target && event.target.matches(steps[index]?.[0] || ':root') &&
      keyboardCases.has(steps[index]?.[0])) return;
  if (!event.isTrusted || !target?.contains(event.target) || !document.querySelector(steps[index][1])) {
    return fail('Unexpected activation or page at step ' + index);
  }
  const selected = target;
  target = null;
  advance(selected, steps[index][0]).catch(error => fail(error.message));
}, true);
window.addEventListener('load', () => {
  visualViewport.addEventListener('resize', checkScale);
  reportTarget();
}, {once: true});
