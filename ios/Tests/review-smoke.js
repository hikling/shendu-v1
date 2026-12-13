// Only the disposable simulator serves this synthetic account and script.
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const select = selector => document.querySelector(selector);
const settle = async () => {await frame();await frame();};
async function waitFor(check, description) {
  const start = performance.now();
  while (!check()) {
    if (performance.now() - start > 12000) throw Error('Missing ' + description);
    await frame();
  }
}
function check(test, message) {
  if (!test) throw Error(message);
}
function reachable(selector) {
  const button = select(selector);
  check(button && !button.disabled && !button.closest('[inert]'), 'Inactive ' + selector);
  const {x, y, width, height} = button.getBoundingClientRect();
  check(width && height && button.contains(document.elementFromPoint(x + width / 2, y + height / 2)), 'Covered ' + selector);
}
function blur(node) {
  const style = getComputedStyle(node);
  return style.backdropFilter || style.webkitBackdropFilter;
}
async function dialog() {
  await document.fonts.ready;
  await settle();
  const node = select('#modal-root .sd-dialog.modal');
  const rect = node.getBoundingClientRect();
  const viewport = visualViewport;
  check(Math.abs(rect.left + rect.width / 2 - viewport.width / 2) < 3, 'Dialog off horizontal center');
  check(Math.abs(rect.top + rect.height / 2 - viewport.height / 2 - viewport.offsetTop) < 40, 'Dialog off vertical center');
  check(rect.top >= -1 && rect.bottom <= viewport.height + 1, 'Dialog extends out of view');
  check(/blur\(/.test(blur(select('#modal-root .modal-backdrop'))), 'Backdrop missing blur');
  check(select('#app').inert, 'Dialog backdrop allows clicks');
  reachable('#modal-root .modal-close');
}
async function ready() {
  await document.fonts.ready;
  await Promise.all([...document.images].filter(i => i.loading !== 'lazy').map(i => i.decode().catch(() => {})));
  await settle();
}

async function exercise() {
  const persisted = document.cookie.includes('test_session=local');
  document.cookie = 'test_session=local; Path=/; Max-Age=600; Secure; SameSite=Strict';
  await waitFor(() => select('.opening-close') && select('.phone-recap'), 'opening reminder and recaps');
  const active = !!select('#shendu-fluid');
  check(document.documentElement.dataset.shenduClient === 'iphone', 'Did not start the bundled client');
  check(!select('.phone-nav-handle'), 'Stale gesture control');
  check(visualViewport.scale === 1 && innerWidth < 760, 'Incorrect viewport');
  await ready();
  await dialog();
  // Constrain the visible area as on a short landscape screen. The header
  // and footer stay reachable while the task list scrolls independently.
  const sheet = select('.opening-sheet');
  const modal = sheet.closest('.modal');
  modal.style.setProperty('--m-dialog-height', '390px');
  await settle();
  reachable('.opening-close');
  reachable('.opening-footer .btn');
  const list = select('.opening-content');
  check(list.scrollHeight > list.clientHeight && modal.scrollHeight <= modal.clientHeight + 2,
        'The entire reminder scrolls instead of the task list');
  modal.style.removeProperty('--m-dialog-height');
  await settle();
  if (active) await fetch('/capture-reminder');
  select('.opening-close').click();
  await waitFor(() => !select('#app[inert]') && !select('#modal-root .modal'), 'interactive overview');
  await settle();
  const filter = blur(select('.phone-recap'));
  check(filter && active === (filter === 'none'), 'Wrong card background filter');
  check(active || persisted, 'Missing persistent session');
  for (const top of [document.documentElement.scrollHeight, 0]) {
    scrollTo({top, behavior:'instant'});
    await settle();
    reachable('[data-mobile-tab="history"]');
  }
  select('.phone-recap').click();
  await waitFor(() => select('.phone-review-meta'), 'chapter editor');
  await ready();
  reachable('.phone-chapter-picker');
  reachable('[data-daily-next]');
  if (active) await fetch('/capture-review');
  select('.phone-chapter-picker').click();
  await waitFor(() => select('.phone-chapter-sheet'), 'chapter menu');
  await dialog();
  if (active) await fetch('/capture-chapters');
  select('.modal-close').click();
  await waitFor(() => !select('#app[inert]') && !select('#modal-root .modal'), 'interactive editor');
  const root = select('.daily-flow');
  const copy = select('.daily-editor-content');
  const times = [];
  for (const name of ['next', 'back', 'next', 'back']) {
    const previous = root.dataset.dailyCurrentPrompt;
    const selector = '[data-daily-' + name + ']';
    reachable(selector);
    const start = performance.now();
    select(selector).click();
    await waitFor(() => previous !== root.dataset.dailyCurrentPrompt && !root.dataset.reviewTransition, name);
    check(!copy.inert && !root.reviewTransition?.busy, 'Transition still blocking input');
    await frame();
    times.push(Math.round(performance.now() - start));
  }
  select('[data-daily-back]').click();
  await waitFor(() => select('.phone-recap') && select('.mobile-ios-tabbar'), 'overview return');
  await ready();
  scrollTo({top: 0, behavior: 'instant'});
  await settle();
  reachable('[data-mobile-tab="history"]');
  await fetch('/' + (active ? 'smooth' : 'original') + '?turns=' + times.join(','));
}

window.addEventListener('load', () => exercise().catch(error => {
  fetch('/failed?reason=' + encodeURIComponent(error.message.slice(0, 140)));
}), {once: true});
