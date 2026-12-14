// Only the loopback fixture serves this observer. It never dispatches clicks,
// modifies the controls, or cancels a gesture. XCTest supplies the actual input.
const steps = [
  ['.opening-close', '.phone-recap'],
  ['[data-mobile-tab="history"]', '.phone-recap'],
  ['[data-mobile-tab="actions"]', '.history-page'],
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
  ['[data-daily-back]', '[data-daily-pane="evidence"]:not([hidden])'],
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
function center() {
  const [selector, page] = steps[index];
  if (!document.querySelector(page)) return;
  const node = document.querySelector(selector);
  if (!node || node.disabled || node.closest('[inert]')) return;
  const rect = node.getBoundingClientRect();
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  if (!rect.width || !rect.height || !node.contains(document.elementFromPoint(x, y))) return;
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
  }, {capture: true, passive: true});
}
window.addEventListener('click', event => {
  checkScale();
  if (!event.isTrusted || !target?.contains(event.target) || !document.querySelector(steps[index][1])) {
    return fail('Unexpected activation or page at step ' + index);
  }
  target = null;
  if (++index === steps.length) void fetch('/tap-passed');
  else reportTarget();
}, true);
window.addEventListener('load', () => {
  visualViewport.addEventListener('resize', checkScale);
  reportTarget();
}, {once: true});
