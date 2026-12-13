// Served only by the temporary simulator fixture. Never a resource in the IPA.
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const select = selector => document.querySelector(selector);
async function waitFor(check) {
  const start = performance.now();
  while (!check()) {
    if (performance.now() - start > 10000) throw Error('Missing expected page state');
    await frame();
  }
}

async function exercise() {
  // The second launch should retain the first launch's WebKit session.
  const persisted = document.cookie.includes('test_session=local');
  document.cookie = 'test_session=local; Path=/; Max-Age=600; Secure; SameSite=Strict';
  await waitFor(() => select('.opening-close') && select('.phone-recap'));
  select('.opening-close').click();
  await waitFor(() => !select('#app[inert]') && !select('#modal-root .modal'));
  const active = !!select('#shendu-fluid');
  const style = getComputedStyle(select('.phone-recap'));
  const blur = style.backdropFilter || style.webkitBackdropFilter;
  if (!blur || active !== (blur === 'none')) throw Error('Wrong background filter');
  if (!active && !persisted) throw Error('Missing persistent WebKit cookie');

  select('.phone-recap').click();
  await waitFor(() => select('.phone-review-meta') && select('.phone-nav-handle:not([hidden])'));
  select('.phone-nav-handle').click();
  await waitFor(() => document.documentElement.dataset.phoneNav === 'open');
  const root = select('.daily-flow');
  const copy = select('.daily-editor-content');
  const times = [];
  for (const name of ['next', 'back', 'next', 'back']) {
    const previous = root.dataset.dailyCurrentPrompt;
    const start = performance.now();
    root.querySelector('[data-daily-' + name + ']').click();
    await waitFor(() => previous !== root.dataset.dailyCurrentPrompt && !root.dataset.reviewTransition);
    if (copy.inert || root.reviewTransition?.busy) throw Error('Transition still blocking input');
    await frame();
    times.push(Math.round(performance.now() - start));
  }
  root.querySelector('[data-daily-back]').click();
  await waitFor(() => select('.phone-recap') && select('.phone-nav-handle:not([hidden])'));
  await document.fonts.ready;
  await Promise.all([...document.images].filter(i => i.loading !== 'lazy').map(i => i.decode().catch(() => {})));
  scrollTo({top: 0, behavior: 'instant'});
  await frame();
  await fetch('/' + (active ? 'smooth' : 'original') + '?turns=' + times.join(','));
}

window.addEventListener('load', () => exercise().catch(error => {
  fetch('/failed?reason=' + encodeURIComponent(error.message.slice(0, 110)));
}), {once: true});
