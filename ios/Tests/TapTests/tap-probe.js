// Only the loopback fixture serves this observer. It never dispatches clicks,
// sets field values, or cancels a gesture. XCTest supplies the actual input.
const reviewInput = '[data-daily-pane="reflection"]:not([hidden]) .daily-prompt textarea:not([readonly])';
const reviewExit = '[data-daily-exit]';
const keepEditing = '#modal-root .modal-actions [data-close]';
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
  [reviewExit, '[data-daily-pane="evidence"]:not([hidden])'],
  ['[data-overview-type="daily"]', '.overview-page'],
  ['[data-daily-next]', '[data-daily-pane="evidence"]:not([hidden])'],
  [reviewInput, '[data-daily-pane="reflection"]:not([hidden])'],
  [reviewInput, '[data-daily-pane="reflection"]:not([hidden])', 'resume'],
  [reviewExit, '[data-daily-pane="reflection"]:not([hidden])', 'typing'],
  [keepEditing, '#discard-change'],
  ['.daily-flow-footer > #save-draft', '[data-daily-pane="reflection"]:not([hidden])'],
  ['.phone-chapter-picker', '.phone-review-meta [data-state="saved"]'],
  ['.phone-chapter-sheet [data-mobile-chapter-prompt]', '.phone-chapter-sheet'],
  [reviewExit, '[data-daily-pane="evidence"]:not([hidden])'],
  ['.mobile-top-space-btn', '.phone-recap'],
  ['.iphone-settings', '.workspace-settings-menu']
];
let index = 0;
let failed = false;
let target;
let draftField;
let restingExit;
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
function hasWritingChrome(exit, footer) {
  return exit?.isConnected && !exit.disabled && exit.dataset.iosMaterial === 'liquid' &&
    exit.querySelector('svg')?.getClientRects().length === 0 &&
    getComputedStyle(document.getElementById('app'), '::before').content === 'none' &&
    footer?.isConnected && !footer.offsetHeight && !footer.hasAttribute('data-ios-material');
}
async function checkInput(field, [scene, text]) {
  const footer = document.querySelector('#daily-editor .daily-flow-footer');
  const exit = document.querySelector(reviewExit);
  const before = footer?.dataset.iosMaterial;
  // Scroll and keyboard pan may translate the page. They must not resize
  // the illustration or change the distance from the artwork to the field.
  const art = footer && document.querySelector('.mobile-chapter-art img');
  const geometry = () => {
    const picture = art.getBoundingClientRect();
    const input = field.getBoundingClientRect();
    return [picture.width, picture.height, input.top - picture.top, input.height];
  };
  const restingLayout = art && geometry();
  const metrics = () => new URLSearchParams({
    focused: field === document.activeElement, keyboard: hasKeyboard(), length: field.value.length,
    width: innerWidth, layout: innerHeight, resting: restingHeight, visual: Math.round(visualViewport.height),
    display: screen.width + 'x' + screen.height, covered: document.documentElement.style.getPropertyValue('--ios-covered')
  });
  await until(() => field === document.activeElement && hasKeyboard() &&
    restingHeight - visualViewport.height > 80 && (!text || field.value.trim() === text),
    () => 'Waiting for ' + scene + ' ' + metrics());
  // WKWebView can report the short height several frames before it pans
  // the document. A fixed sleep sampled an intermediate -79pt exit while
  // the viewport was moving 155pt. Require stable geometry before checking
  // every edge below, independently of the actual button's position.
  let previous, stable = 0;
  const started = performance.now();
  await until(() => {
    const pan = visualViewport.offsetTop;
    const applied = parseFloat(document.documentElement.style.getPropertyValue('--ios-top'));
    const frame = [pan, visualViewport.height, scrollY, field.getBoundingClientRect().top].map(Math.round).join('/');
    stable = frame === previous && Math.abs(pan - applied) <= 1 ? stable + 1 : 0;
    previous = frame;
    return stable >= 4 && performance.now() - started >= 550;
  }, () => 'Keyboard geometry did not settle ' + previous + ' ' + metrics());
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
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
  } else if (!hasWritingChrome(exit, footer)) {
    throw new Error('Expected one native exit and clock fade with no chapter bar while writing');
  } else {
    if (!art?.isConnected || geometry().some((n,i) => Math.abs(n - restingLayout[i]) > 1)) {
      throw new Error('Keyboard changed review layout ' + restingLayout + ' to ' + (art && geometry()));
    }
    const back = exit.getBoundingClientRect();
    const style = getComputedStyle(exit);
    const safeTop = parseFloat(getComputedStyle(document.querySelector('#app > .app-shell')).paddingTop);
    // Use a single coordinate space for both controls. WebKit may have
    // included the keyboard pan in its client rects already.
    const visible = [0, top].some(origin => fits(origin) && back.top >= origin + safeTop - 1 &&
      back.top < origin + height / 3 && back.bottom <= box.top + 1);
    if (!visible || style.position !== 'fixed' ||
        style.visibility !== 'visible' || Number(style.opacity) === 0 || style.pointerEvents === 'none' ||
        back.width < 44 || back.height < 44 || back.left < 0 || back.right > innerWidth / 3) {
      throw new Error('Missing or overlapping WebKit exit ' +
        [back.top, back.bottom, box.top, top, height].map(Math.round).join('/'));
    }
  }
  checkScale();
  const position = metrics();
  position.set('pan', Math.round(top));
  position.set('field', [box.top, box.bottom].map(Math.round).join('-'));
  if (area) position.set('dialog', [area.top, area.bottom].map(Math.round).join('-'));
  else position.set('back', Math.round(exit.getBoundingClientRect().top));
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
    info.set('back', exit.dataset.iosMaterial || 'web');
    info.set('bar', bar?.getBoundingClientRect().top + '/' + bar?.offsetHeight);
    return info;
  };
  await until(() => restored()?.offsetHeight && restored().hasAttribute('data-ios-material') &&
    exit.isConnected && exit.dataset.iosMaterial === restored().dataset.iosMaterial,
    () => 'Missing restored chapter controls ' + barState());
  const actions = [...restored().querySelectorAll('button')].filter(button => button.offsetWidth);
  if (actions.length !== 3 || actions[0].id !== 'save-draft' ||
      !actions[1].matches('.phone-chapter-picker') || !actions[2].matches('[data-daily-next]') ||
      document.querySelectorAll('#save-draft').length !== 1) {
    throw new Error('Expected save, chapters, next after editing');
  }
  await fetch('/capture-restored?' + barState());
  // Save the physical point before reopening the keyboard. Do not follow a
  // moving hit target by recalculating the tap from a panned client rect.
  const rect = exit.getBoundingClientRect();
  restingExit = {node: exit, rect, x: (rect.left + rect.width / 2) / innerWidth,
    y: (rect.top + rect.height / 2) / restingHeight};
}

function observeWritingSwipes() {
  const {node: exit, rect} = restingExit;
  const footer = document.querySelector('#daily-editor .daily-flow-footer');
  // The page and visual viewport can pan separately with a keyboard. Only
  // their combined position measures what was actually scrolled on screen.
  const start = visualViewport.pageTop;
  let previous = start, peak = start, towardBottom = 0, towardTop = 0, frame;
  function check() {
    const style = getComputedStyle(exit);
    // The margin compensates the underlying web button for keyboard pan.
    // Native paint uses the unchanged fixed insets, never the margin.
    if (!hasKeyboard() || restingHeight - visualViewport.height <= 80 ||
        draftField !== document.activeElement || draftField.value !== '42' ||
        !hasWritingChrome(exit, footer) || style.position !== 'fixed' ||
        !['top', 'left', 'width', 'height'].every(key => Math.abs(parseFloat(style[key]) - rect[key]) <= 1)) {
      fail('Lost typing chrome during drag ' + new URLSearchParams({
        offset: visualViewport.pageTop, pan: visualViewport.offsetTop, keyboard: hasKeyboard(),
        focused: draftField === document.activeElement, glass: exit.dataset.iosMaterial, top: style.top
      }));
    }
  }
  function observe() {
    check();
    if (failed) return;
    const offset = visualViewport.pageTop;
    peak = Math.max(peak, offset);
    if (offset > previous) {
      towardBottom++;
      if (towardBottom === 1) void fetch('/capture-drag-writing-up');
    } else if (offset < previous && peak - start >= 40) {
      towardTop++;
      if (towardTop === 1) void fetch('/capture-drag-writing-down');
    }
    previous = offset;
    frame = requestAnimationFrame(observe);
  }
  frame = requestAnimationFrame(observe);
  exit.addEventListener('pointerdown', () => {
    cancelAnimationFrame(frame);
    check();
    const offset = visualViewport.pageTop;
    const report = new URLSearchParams({index, event: 'writing-swipes', start, peak, offset, towardBottom, towardTop});
    if (towardBottom < 2 || towardTop < 2 || peak - start < 40 || peak - offset < 40) {
      return fail('Missing two-way motion while typing ' + report);
    }
    if (!failed) void fetch('/tap-contact?' + report);
  }, {once: true});
}

// A chapter change scrolls to its heading. WebKit can report the new scrollY
// before it has painted the fixed layer. Compare two rendered states, just
// like the screenshot probe, without waiting for a particular button position.
const painted = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
async function scrollBeforeExit(page) {
  await until(() => document.querySelector(page) && !document.querySelector('.daily-flow[data-review-transition]') &&
    !document.querySelector('#app[inert]') && document.querySelector(reviewExit)?.dataset.iosMaterial,
    'Waiting for native review exit');
  await painted();
  const exit = document.querySelector(reviewExit);
  const start = exit.getBoundingClientRect();
  // Request the actual last offset. The full document height is a screen
  // past it and WebKit can report that unreachable offset during a turn.
  const root = document.documentElement;
  const bottom = root.scrollHeight - root.clientHeight;
  scrollTo({top: bottom, behavior: 'instant'});
  await until(() => scrollY > 0 && scrollY >= bottom - 1, 'Review did not scroll to the bottom');
  await painted();
  const end = exit.getBoundingClientRect();
  if (scrollY <= 0 || Math.abs(scrollY - bottom) > 1 || !exit.isConnected || !exit.dataset.iosMaterial ||
      end.width < 44 || end.height < 44 || Math.abs(start.left - end.left) > 1 || Math.abs(start.top - end.top) > 1) {
    throw new Error('Review exit after scroll at step ' + index + ': ' +
      [start.left, start.top, end.left, end.top, scrollY, bottom, exit.dataset.iosMaterial].join('/'));
  }

  // Observe the actual XCTest drags through deceleration. An end-only
  // comparison misses an arrow that moves and snaps back on release.
  const x = start.left + start.width / 2, y = start.top + start.height / 2;
  function checkExit() {
    const rect = exit.getBoundingClientRect();
    const hit = exit.contains(document.elementFromPoint(x, y));
    if (!hit || !exit.isConnected || exit.disabled || hasKeyboard() || exit.dataset.iosMaterial !== 'liquid' ||
        ['left', 'top', 'width', 'height'].some(key => Math.abs(rect[key] - start[key]) > 1)) {
      fail('Back drift during drag at step ' + index + ': ' +
        [scrollY, start.left, start.top, rect.left, rect.top, rect.width, rect.height].join('/') +
        ' ' + new URLSearchParams({hit, disabled: exit.disabled, keyboard: hasKeyboard(), glass: exit.dataset.iosMaterial}));
    }
  }
  let frame, previous = scrollY, lowest = scrollY, towardTop = 0, towardBottom = 0;
  function observe() {
    checkExit();
    if (failed) return;
    const offset = scrollY;
    // Require intermediate offsets in both directions, independent of refresh rate.
    if (offset > 1 && offset < bottom - 1) {
      if (offset < previous) {
        towardTop++;
        // Signal the host on the first moving frame without delaying the gesture.
        if (towardTop === 1 && !towardBottom) {
          void fetch(index === 17 ? '/capture-drag-locked' : '/capture-drag-editable');
        }
      }
      if (offset > previous) towardBottom++;
    }
    previous = offset;
    lowest = Math.min(lowest, offset);
    frame = requestAnimationFrame(observe);
  }
  frame = requestAnimationFrame(observe);
  exit.addEventListener('pointerdown', () => {
    cancelAnimationFrame(frame);
    checkExit();
    const report = new URLSearchParams({index, event: 'swipes', bottom, lowest, offset: scrollY, towardTop, towardBottom});
    if (!towardTop || !towardBottom || bottom - lowest < 40 || scrollY - lowest < 40) {
      return fail('Missing two-way chapter movement ' + report);
    }
    if (!failed) void fetch('/tap-contact?' + report);
  }, {once: true});
}

async function advance(node, selector) {
  const writing = keyboardCases.get(selector);
  if (steps[index][2] === 'resume') {
    // Reopen the real keyboard after testing ordinary dismissal. XCTest
    // types into the mounted field. Keep the keyboard up for the next tap.
    draftField = node;
    await until(() => hasKeyboard() && node === document.activeElement && node.value === '42',
      'Waiting for draft text');
    await pause(450);
  } else if (writing) {
    await checkInput(node, writing);
  } else if (selector === keepEditing) {
    await until(() => !document.querySelector('#discard-change') &&
      document.querySelector(reviewExit)?.dataset.iosMaterial, 'Restoring editor after cancel');
    if (!draftField.isConnected || draftField.value !== '42') throw new Error('Cancelled exit lost the draft');
  }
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
  if (steps[index][0] === keepEditing) {
    await until(() => document.querySelector('#discard-change'), 'Opening unsaved review confirmation');
    await dismissed();
    if (document.querySelectorAll('#discard-change').length !== 1 || document.querySelector('[data-ios-material]')) {
      throw new Error('Expected one unobstructed unsaved review confirmation');
    }
    await fetch('/capture-keep-editing');
  }
  if (steps[index][2] === 'typing') observeWritingSwipes();
  else if (steps[index][0] === reviewExit) await scrollBeforeExit(steps[index][1]);
  reportTarget();
}

function center() {
  const [selector, page] = steps[index];
  if (!document.querySelector(page)) return;
  const node = Array.from(document.querySelectorAll(selector)).find(el => el.getClientRects().length);
  if (!node || node.disabled || node.closest('[inert]')) return;
  if (steps[index][2] === 'typing') return restingExit;
  const rect = node.getBoundingClientRect();
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  if (!rect.width || !rect.height) return;
  if (!node.contains(document.elementFromPoint(x, y))) {
    if (!hasKeyboard() && [reviewInput, '[data-open-action]', '.phone-recap'].includes(selector)) {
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
    const returning = hit === 'target' && type === 'pointerdown' && steps[index]?.[0] === reviewExit;
    const offset = returning ? '&offset=' + Math.round(scrollY) + '&keyboard=' + hasKeyboard() : '';
    void fetch('/tap-contact?index=' + index + '&event=' + type + '&hit=' + hit + offset);
    if (returning) {
      const native = !!target?.dataset.iosMaterial;
      const valid = native && (steps[index][2] === 'typing' ? hasKeyboard() : scrollY > 0);
      if (!valid) return fail('Exit lost scroll, keyboard or glass at step ' + index);
    }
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
