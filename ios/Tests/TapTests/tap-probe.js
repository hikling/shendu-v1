// This loopback-only observer never activates controls or cancels gestures.
// Inspect the current page before each click, before its handler can replace it.
const steps = [
  ['[data-mobile-tab="history"]', '.phone-recap'],
  ['[data-mobile-tab="overview"]', '.history-page'],
  ['.phone-recap', '.phone-recaps'],
  ['[data-daily-next]', '[data-daily-pane="evidence"]:not([hidden])'],
  ['[data-daily-back]', '[data-daily-pane="reflection"]:not([hidden])'],
  ['[data-daily-back]', '[data-daily-pane="evidence"]:not([hidden])']
];
const controls = steps.map(([selector]) => selector).join(',');
let index = 0;
let failed = false;
function fail(reason) {
  if (!failed) void fetch('/failed?reason=' + encodeURIComponent(reason));
  failed = true;
}
function checkScale() {
  if (Math.abs(window.visualViewport.scale - 1) > 0.01) fail('Viewport zoomed during simulator pinch');
}
window.visualViewport.addEventListener('resize', checkScale);
window.addEventListener('click', event => {
  const button = event.target.closest(controls);
  if (!button || failed) return;
  checkScale();
  const step = steps[index];
  if (!event.isTrusted || !step || !button.matches(step[0]) || !document.querySelector(step[1])) {
    return fail('Unexpected activation or page at tap ' + (index + 1));
  }
  if (++index === steps.length) {
    requestAnimationFrame(() => {
      checkScale();
      if (!failed && document.querySelector('.phone-recap')) void fetch('/tap-passed');
    });
  }
}, true);
