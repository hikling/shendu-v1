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
async function material(selector) {
  const bar = select(selector);
  check(bar, 'Missing bar ' + selector);
  const holder = bar.closest('#daily-editor') || select('#app > .app-shell');
  const bottom = getComputedStyle(holder, '::after');
  check(bottom.content === 'none' || bottom.position !== 'fixed', 'Unexpected full-width strip behind ' + selector);
  await waitFor(() => bar.dataset.iosMaterial === 'liquid', 'UIKit glass on ' + selector);
  check(blur(bar) === 'none', 'Two simultaneous glass effects on ' + selector);
  await settle();
}
async function reviewGlass(exit) {
  await material('.daily-flow-footer');
  await material('[data-daily-exit]');
  reachable('[data-daily-exit]');
  clearGlass('#daily-editor .daily-prompt:not([hidden])');
  const rect = exit.getBoundingClientRect();
  const safeTop = parseFloat(getComputedStyle(select('#app > .app-shell')).paddingTop);
  const shade = getComputedStyle(select('#daily-editor'), '::before');
  check(shade.content === 'none' || shade.position !== 'fixed', 'Fixed review shade covers the answers');
  check(getComputedStyle(select('#app'), '::before').content === 'none',
        'Duplicate web shade below native clock fade');
  check(exit.parentElement === select('#main-content'), 'Back must be outside the scrolling review but inside main');
  for (let layer = exit.parentElement; layer && layer !== document.documentElement; layer = layer.parentElement) {
    check(getComputedStyle(layer).overflowY === 'visible', 'Unexpected nested scroller at ' + layer.tagName);
  }
  check(exit.isConnected && document.querySelectorAll('[data-daily-exit]').length === 1 &&
        exit.getAttribute('aria-label') === '返回', 'Expected one original review exit');
  const style = getComputedStyle(exit);
  check(style.transitionDuration === '0s', 'Keyboard pan must not animate the glass hit target');
  check(exit.querySelector('svg')?.getClientRects().length === 0, 'Duplicate arrow below the system material');
  check(style.position === 'fixed' && rect.width >= 44 && rect.height >= 44 &&
        Math.abs(rect.width - rect.height) < 1 && rect.left >= 0 && rect.left < innerWidth / 4 &&
        rect.top >= safeTop - 1 && rect.top < innerHeight / 4, 'Misplaced glass review exit');
  return rect;
}
async function scrollReview(exit, anchor) {
  const root = document.documentElement;
  const range = root.scrollHeight - root.clientHeight;
  if (range <= 0) return;
  // Sample in both directions. An end-only comparison misses a drifting
  // control that returns to its original position when scrolling stops.
  for (const part of [.25, .65, 1, .5, .15, 0]) {
    scrollTo({top: range * part, behavior: 'instant'});
    await settle();
    const rect = exit.getBoundingClientRect();
    check(exit.isConnected && exit.dataset.iosMaterial === 'liquid' &&
          Math.abs(rect.top - anchor.top) < 1 && Math.abs(rect.left - anchor.left) < 1,
          'Glass exit moved at scroll ' + scrollY);
    reachable('[data-daily-exit]');
  }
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
  check(!select('#app [data-ios-material]'), 'Native glass covers the dialog');
  reachable('#modal-root .modal-close');
}
async function ready() {
  await document.fonts.ready;
  await Promise.all([...document.images].filter(i => i.loading !== 'lazy').map(i => i.decode().catch(() => {})));
  await settle();
}

async function appearance(dark) {
  await waitFor(() => matchMedia('(prefers-color-scheme: dark)').matches === dark &&
    !!getComputedStyle(document.documentElement).getPropertyValue('--night-paper').trim() === dark,
    dark ? 'system dark palette' : 'system light palette');
  await settle();
}

function readingSize(node) {
  const size = parseFloat(getComputedStyle(node).fontSize);
  check(size >= 15 && size <= 16.1, 'Reading text size ' + size);
}

function clearGlass(selector) {
  const cards = document.querySelectorAll(selector);
  check(cards.length, 'Missing glass on ' + selector);
  for (const card of cards) {
    const style = getComputedStyle(card);
    check(style.backgroundImage === 'none' && !style.getPropertyValue('--card-glass') &&
          !card.style.getPropertyValue('--card-start') && !card.style.getPropertyValue('--card-end') &&
          style.backgroundColor !== 'rgba(0, 0, 0, 0)', 'Expected neutral glass on ' + card.className);
  }
}

function checkCardWash(card, dark) {
  const style = getComputedStyle(card);
  const image = style.backgroundImage;
  check(image.startsWith('linear-gradient(') && image.match(/gradient\(/g).length === 1 &&
        style.getPropertyValue('--card-strength').trim() === (dark ? '7%' : '14%') &&
        style.boxShadow.includes('inset'), 'Expected one soft wash and a raised edge on ' + card.className);
}

function checkHistoryBadges(dark) {
  const states = {draft: '草稿', completed: '已完成', verified: '已验证'};
  for (const [status, label] of Object.entries(states)) {
    const node = select('.history-status.' + status + ' .phone-recap-kinds');
    check(node && node.textContent.trim() === label, 'Missing history label ' + status);
    const record = node.closest('.history-record');
    checkCardWash(record, dark);
    const card = record.getBoundingClientRect();
    const icon = node.querySelector('svg').getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const sky = document.querySelector(node.querySelector('use').getAttribute('href'));
    check(icon.width >= 18 && icon.width === icon.height && box.right < card.right && box.left > card.left &&
          box.top >= card.top && box.bottom <= card.bottom && box.left > card.left + card.width / 2 &&
          getComputedStyle(node, '::before').backgroundImage.includes('gradient') &&
          (getComputedStyle(sky.querySelector('.recap-sun')).display === 'none') === dark &&
          (getComputedStyle(sky.querySelector('.recap-night')).display !== 'none') === dark,
          'Clipped or incorrectly themed history badge ' + status);
  }
  check(document.querySelectorAll('.history-page .phone-recap-paints').length === 1,
        'Repeated history artwork definitions');
}

function checkRecap(card) {
  reachable('.phone-recap');
  check(card.matches('button[data-recap-index]') && !card.querySelector('button, a[href], [role="button"]'),
        'Expected one action per recap');
  const date = card.querySelector('time');
  for (const label of [date, select('.phone-recap-month')]) {
    check(label && parseFloat(getComputedStyle(label).fontWeight) >= 600, 'Missing or thin recap date/month');
  }
  const box = card.getBoundingClientRect();
  check(box.left >= -1 && box.right <= innerWidth + 1 && card.scrollWidth <= card.clientWidth + 1,
        'Recap extends past the viewport or overflows horizontally');
  const kinds = card.querySelector('.phone-recap-kinds');
  const copy = card.querySelector('.phone-recap-copy');
  const arrows = card.querySelector('.phone-recap-arrows');
  const art = card.querySelector('.phone-recap-scene img');
  for (const node of [date, copy, kinds, arrows, art]) {
    const rect = node.getBoundingClientRect();
    check(rect.width && rect.height && rect.left >= box.left - 1 && rect.right <= box.right + 1 &&
          rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1, 'Clipped recap ' + node.tagName);
  }
  const when = date.getBoundingClientRect(), label = kinds.getBoundingClientRect();
  const icon = kinds.querySelector('svg');
  const disc = icon.getBoundingClientRect();
  const ribbon = getComputedStyle(kinds, '::before');
  const scene = document.getElementById('horizon-' + card.dataset.recapScene);
  const night = matchMedia('(prefers-color-scheme: dark)').matches;
  check(disc.width >= 18 && disc.width === disc.height && disc.left >= label.left - 1 &&
        disc.right <= kinds.querySelector('span').getBoundingClientRect().left &&
        disc.top >= label.top && disc.bottom <= label.bottom &&
        parseFloat(getComputedStyle(icon).borderRadius) > 0 && ribbon.backgroundImage.includes('gradient') &&
        scene && icon.querySelector('use').getAttribute('href') === '#' + scene.id &&
        (getComputedStyle(scene.querySelector('.recap-sun')).display === 'none') === night &&
        (getComputedStyle(scene.querySelector('.recap-night')).display !== 'none') === night,
        'Missing or clipped horizon label or wrong sun/moon');
  checkCardWash(card, night);
  const scenery = getComputedStyle(card.querySelector('.phone-recap-scene > svg'));
  check(Math.abs(parseFloat(scenery.opacity) - (night ? .29 : .365)) < .001, 'Wrong recap scenery opacity');
  const next = arrows.getBoundingClientRect(), picture = art.getBoundingClientRect();
  const excerpt = copy.getBoundingClientRect();
  const dateType = getComputedStyle(date);
  check(dateType.fontFamily.includes('Shendu Songti') && parseFloat(dateType.fontSize) <= 16 &&
        dateType.fontSize === getComputedStyle(date.querySelector('span')).fontSize &&
        when.right < label.left && label.bottom < excerpt.top, 'Recap date and type layout');
  const strokes = [...arrows.querySelectorAll('path')].map(path => getComputedStyle(path).stroke);
  check(strokes.length === 3 && new Set(strokes).size === 3 &&
        next.height <= 12 && next.top > excerpt.bottom && Math.abs(next.left - when.left) < 1,
        'Expected three small differently colored arrows at lower left');
  check(picture.left > excerpt.right && picture.top >= label.bottom && picture.bottom > next.top,
        'Illustration overlaps the recap text or misses the bottom corner');
  const scenes = [...document.querySelectorAll('.phone-recap-scene')].slice(0, 12);
  const outlines = new Set(), filters = new Set(), colors = new Set(), surfaces = new Set();
  for (const scene of scenes) {
    const name = scene.dataset.scene;
    const owner = scene.closest('.phone-recap');
    check(owner.dataset.recapScene === name && owner.querySelector('.phone-recap-kinds use')
      .getAttribute('href') === '#horizon-' + name, 'Mismatched horizon and illustration');
    surfaces.add(getComputedStyle(owner).backgroundImage);
    const filter = getComputedStyle(scene.querySelector('img')).filter;
    check(filter.includes('#ink-' + name) && scene.querySelector('use').getAttribute('href') === '#land-' + name,
          'Illustration and landscape no longer share a palette');
    filters.add(document.getElementById('ink-' + name).innerHTML);
    outlines.add(document.getElementById('land-' + name).querySelector('path').getAttribute('d'));
    colors.add(document.getElementById('wash-' + name).innerHTML);
  }
  check(outlines.size === 12 && filters.size === 12 && colors.size === 12,
        'Missing distinct scenery or inks for illustrated days');
  check(surfaces.size === 12, 'Expected 12 recap backgrounds, got ' + surfaces.size);
}

async function checkNativeCache(firstLaunch) {
  const bridge = window.webkit?.messageHandlers?.shenduCache;
  check(bridge && !document.cookie.includes('shendu_session='), 'Cache bridge or HttpOnly isolation missing');
  const {user} = await (await fetch('/api/auth/state?sync=1')).json();
  const key = 'image:simulator-probe';
  const value = 'synthetic UTF-8 round trip 示例';
  const call = (op, fields = {}) => bridge.postMessage({op, account: user.id, key, ...fields});
  // The bundled client must have opened the cache on this older server even
  // though /api/auth/state and /api/me have no optional synchronization fields.
  const stats = await call('stats');
  check(stats?.limit === 500 * 1024 * 1024 && typeof stats.wifi === 'boolean', 'Cache did not bind at login');
  if (firstLaunch) {
    check(stats.images === 0 && await call('put', {value}), 'Could not write encrypted simulator image');
  }
  check(await call('has') && await call('get') === value, 'Cache read failed across app launch');
  check((await call('stats')).images === 1, 'Incorrect image count');
  check(await call('get', {account: 'another-account'}) === null, 'Cache returned a different account');
  if (!firstLaunch) {
    await fetch('/expire-cache-session');
    check(await call('get') === null && await call('open') === false, 'Cache accepted an expired cookie');
  }
}

async function exercise() {
  const persisted = document.cookie.includes('test_session=local');
  document.cookie = 'test_session=local; Path=/; Max-Age=600; Secure; SameSite=Strict';
  await waitFor(() => select('.opening-close') && select('.phone-recap'), 'opening reminder and recaps');
  const active = !!select('#shendu-fluid');
  await appearance(!active);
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
  check(!window.webkit?.messageHandlers?.shenduGlass, 'Material handler is available in the page world');
  await material('.mobile-ios-tabbar');
  const status = getComputedStyle(select('#app'), '::before');
  const topInset = parseFloat(getComputedStyle(select('#app > .app-shell')).paddingTop);
  check(topInset > 0 && parseFloat(status.height) >= topInset && status.position === 'fixed' &&
        status.pointerEvents === 'none' && (status.maskImage || status.webkitMaskImage).includes('gradient'),
        'Missing status bar fade above scrolling text');
  check(active === ((status.backdropFilter || status.webkitBackdropFilter) === 'none'),
        'Status bar ignores smooth mode');
  const filter = blur(select('.phone-recap'));
  check(filter && active === (filter === 'none'), 'Wrong card background filter');
  clearGlass('.type-daily .overview-type-trigger');
  if (active) await fetch('/capture-overview');
  check(active || persisted, 'Missing persistent session');
  // A long scroll used to spend WebKit's History budget on offsets. The
  // very next tab activation must still work without waiting for a cooldown.
  const initialOffset = history.state.shendu.scrollY;
  for (let tick = 1; tick <= 132; tick++) {
    scrollTo({top: tick * 16, behavior: 'instant'});
    await frame();
  }
  check(scrollY > 1000 && history.state.shendu.scrollY === initialOffset, 'Scroll wrote per-frame history');
  for (const top of [document.documentElement.scrollHeight, 0]) {
    scrollTo({top, behavior:'instant'});
    await settle();
    reachable('[data-mobile-tab="history"]');
  }
  // A rapid series of tab activations must retain the physical buttons
  // and never mount a separate component for every record in the archive.
  const dock = select('.mobile-ios-tabbar');
  const recap = select('.phone-recap');
  scrollTo({top: scrollY + select('.phone-recaps').getBoundingClientRect().top - topInset - 78, behavior: 'instant'});
  await ready();
  checkRecap(recap);
  readingSize(recap.querySelector('.phone-recap-copy'));
  const radius = parseFloat(getComputedStyle(recap).borderTopLeftRadius);
  check(radius > 0 && radius < 30 && radius < recap.offsetHeight / 3, 'Capsule-shaped recap');
  check(document.querySelectorAll('.phone-recap').length === 75, 'Missing verified days');
  const pairs = [...document.querySelectorAll('.phone-recap')].map(node =>
    node.style.getPropertyValue('--card-start') + node.style.getPropertyValue('--card-end'));
  check(new Set(pairs).size === 75, 'Repeated recap glass on the 75-day archive');
  if (active) {
    // ready() intentionally skips lazy images, including the recap artwork.
    await waitFor(() => recap.querySelector('img')?.naturalWidth > 0, 'visible recap artwork');
    await fetch('/capture-recaps');
    await appearance(true);
    await material('.mobile-ios-tabbar');
    checkRecap(recap);
    await fetch('/capture-recaps-dark');
    check(recap.isConnected && dock.isConnected, 'Appearance replaced the overview');
  }
  scrollTo({top: 0, behavior: 'instant'});
  await settle();
  if (active) {
    clearGlass('.type-daily .overview-type-trigger');
    await fetch('/capture-overview-dark');
  }
  for (const route of ['history', 'actions', 'history', 'overview']) {
    const button = dock.querySelector('[data-mobile-tab="' + route + '"]');
    button.click();
    await frame();
    check(select('.' + route + '-page') && button.isConnected &&
          button.getAttribute('aria-current') === 'page', 'Lost tab activation ' + route);
    check(!select('.history-record-grid [data-ui-mount], .action-archive-grid [data-ui-mount]'),
          'Each record still mounts its own components');
    if (route === 'history') {
      const style = getComputedStyle(select('.history-record'));
      check(Math.abs(parseFloat(style.borderTopLeftRadius) - radius) < 1, 'History and recap corners differ');
    }
  }
  await settle();
  if (active) {
    dock.querySelector('[data-mobile-tab="finance"]').click();
    await waitFor(() => select('.finance-page .finance-summary .finance-stat') &&
      select('.finance-day-card.is-income'), 'loaded finance summary and days');
    for (const dark of [true, false]) {
      await appearance(dark);
      await ready();
      await material('.mobile-ios-tabbar');
      const totals = getComputedStyle(select('.finance-page .finance-summary'));
      clearGlass('.finance-page .finance-summary');
      check(parseFloat(totals.borderTopWidth) === 0 && parseFloat(totals.borderLeftWidth) === 0,
            'Desktop highlight on the finance summary');
      const inset = getComputedStyle(select('#app'), '::before');
      check(inset.backgroundImage.includes('radial-gradient') && inset.backgroundSize !== 'auto',
            'Finance background stops before the clock');
      const status = select('.finance-ledger [data-finance-status]');
      check(!status?.textContent.trim() || !status.getClientRects().length, 'Desktop instructions in the ledger');
      const gradients = new Set();
      for (const [day, share] of [['12', 72], ['11', 60], ['10', 28], ['09', 40]]) {
        const card = select('[data-finance-day-card$="-' + day + '"]');
        checkCardWash(card, dark);
        const track = card.querySelector('.finance-day-card-bar');
        const fill = track.querySelector('i');
        const gradient = getComputedStyle(fill).backgroundImage;
        check(getComputedStyle(card.querySelector('.finance-day-card-title')).color ===
              getComputedStyle(card.querySelector('.finance-day-card-date-meta > span')).color,
              'Day and month use different ink on day ' + day);
        check(track.offsetHeight === 6 && fill.offsetHeight === 6 && fill.offsetWidth > 0 &&
              gradient.includes('linear-gradient'), 'Missing website share bar for day ' + day);
        check(Math.abs(fill.offsetWidth - track.offsetWidth * share / 100) <= 1 &&
              card.querySelector('.finance-day-card-share em').textContent === share.toFixed(1) + '%',
              'Incorrect share for day ' + day);
        gradients.add(gradient);
      }
      check(gradients.size === 2, 'Expense and income share bars need different gradients');
      await fetch(dark ? '/capture-finance-dark' : '/capture-finance');
    }
    dock.querySelector('[data-mobile-tab="history"]').click();
    await waitFor(() => select('.history-record'), 'reading history');
    await ready();
    const title = select('.history-record-title');
    readingSize(title.classList.contains('is-period-title') ? select('.history-record-excerpt') : title);
    checkHistoryBadges(false);
    await fetch('/capture-history');
    await appearance(true);
    checkHistoryBadges(true);
    await fetch('/capture-history-dark');
  }
  dock.querySelector('[data-mobile-tab="date-marks"]').click();
  await waitFor(() => select('.date-mark-card .date-mark-cover h3'), 'anniversary cover');
  await ready();
  await material('.mobile-ios-tabbar');
  const card = select('.date-mark-card');
  const cover = card.querySelector('.date-mark-cover');
  check(getComputedStyle(card).boxShadow === 'none' && getComputedStyle(cover).boxShadow === 'none' &&
        getComputedStyle(cover.querySelector('h3')).textShadow === 'none', 'Anniversary shadow');
  const gradient = getComputedStyle(cover).backgroundImage;
  check(gradient.includes('radial-gradient(') && gradient.includes('linear-gradient(') &&
        ['::before', '::after'].every(p => !['none', 'normal'].includes(getComputedStyle(cover, p).content)) &&
        getComputedStyle(cover.querySelector('h3')).color === 'rgb(255, 255, 255)', 'Missing website cover');
  const cards = [...document.querySelectorAll('.date-mark-card')];
  const washes = () => new Set(cards.map(item => getComputedStyle(item).backgroundImage));
  const wash = getComputedStyle(card).backgroundImage;
  const metric = card.querySelector('.date-mark-metric');
  const number = metric.querySelector('strong');
  const pill = getComputedStyle(metric.querySelector('.date-mark-metric-pill'));
  check(cards.length >= 2 && washes().size === cards.length && wash.includes('linear-gradient'),
        'Date cards lost their individual washes');
  check(getComputedStyle(metric).alignItems === 'baseline' && pill.boxShadow === 'none' &&
        pill.backgroundImage === 'none' && parseFloat(pill.borderTopWidth) === 0 &&
        getComputedStyle(number).color !== getComputedStyle(number.querySelector('small')).color &&
        getComputedStyle(metric.querySelector('.date-mark-period')).color === getComputedStyle(number.querySelector('small')).color,
        'Date metrics should be baseline-aligned with only the digits accented');
  if (active) {
    card.scrollIntoView({block: 'center', behavior: 'instant'});
    await ready();
    await fetch('/capture-anniversaries-dark');
    await appearance(false);
    await material('.mobile-ios-tabbar');
    await fetch('/capture-anniversaries');
    check(card.isConnected && getComputedStyle(cover).backgroundImage === gradient, 'System recolored the cover');
    check(washes().size === cards.length && getComputedStyle(card).backgroundImage !== wash,
          'Date card glass did not follow the system appearance');
    select('[data-date-action="create"][data-mark-kind="anniversary"]').click();
    await waitFor(() => select('.date-mark-avatar-option img'), 'illustration form');
    const group = select('.date-mark-avatar-options');
    group.scrollIntoView({block: 'center', behavior: 'instant'});
    await ready();
    await fetch('/capture-avatars');
    await appearance(true);
    await fetch('/capture-avatars-dark');
    check(group.isConnected, 'Appearance reset the form');
    for (const node of group.querySelectorAll('.date-mark-avatar-option, img')) {
      const box = node.getBoundingClientRect();
      check(box.width >= 36 && Math.abs(box.width - box.height) < 1, 'Stretched illustration');
    }
    select('.modal-close').click();
    await waitFor(() => !select('#app[inert]') && !select('#modal-root .modal'), 'dismiss illustrations');
  }
  dock.querySelector('[data-mobile-tab="overview"]').click();
  await waitFor(() => select('.phone-recap'), 'return to recaps');
  await settle();
  if (active) {
    // Exercise the editable layout at the top of the first chapter. After
    // keyboard dismissal the same controls may be visible farther down.
    select('[data-overview-type="daily"]').click();
    await waitFor(() => select('.daily-flow-footer > #save-draft'), 'editable chapter');
    await ready();
    const save = select('#save-draft');
    const picker = select('.phone-chapter-picker');
    const exit = select('[data-daily-exit]');
    const next = select('[data-daily-next]');
    function checkEditableControls() {
      for (const control of ['#save-draft', '.phone-chapter-picker', '[data-daily-next]']) {
        reachable(control);
      }
      check(save.getBoundingClientRect().right <= picker.getBoundingClientRect().left + 1 &&
            picker.getBoundingClientRect().right <= next.getBoundingClientRect().left + 1,
            'Incorrect editable action order');
    }
    await appearance(true);
    const start = await reviewGlass(exit);
    checkEditableControls();
    await fetch('/capture-editor-dark');
    await appearance(false);
    await reviewGlass(exit);
    check([save, picker, next, exit].every(node => node.isConnected), 'System replaced editable controls');
    checkEditableControls();
    await fetch('/capture-editor');
    await appearance(true);
    await scrollReview(exit, start);
    const documentRoot = document.documentElement;
    scrollTo({top: documentRoot.scrollHeight - documentRoot.clientHeight, behavior: 'instant'});
    await settle();
    const scrolled = await reviewGlass(exit);
    check(scrollY > 0 && select('#daily-current-group').getBoundingClientRect().bottom < scrolled.top &&
          Math.abs(start.left - scrolled.left) < 1 && Math.abs(start.top - scrolled.top) < 1,
          'Review exit scrolled with the header');
    await fetch('/capture-back-scrolled');
    exit.click();
    await waitFor(() => select('.phone-recap'), 'exit editable chapter');
    await settle();
  }
  select('.phone-recap').click();
  await waitFor(() => select('.phone-review-meta'), 'chapter editor');
  await ready();
  const exit = select('[data-daily-exit]');
  await scrollReview(exit, await reviewGlass(exit));
  reachable('.phone-chapter-picker');
  reachable('[data-daily-next]');
  check(!select('#save-draft') && select('[data-daily-back]').disabled, 'Incorrect read-only actions');
  if (active) {
    await fetch('/capture-review-dark');
    await appearance(false);
    await reviewGlass(exit);
    await fetch('/capture-review');
  }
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
    if (name === 'next') readingSize(select('.daily-pane:not([hidden]) .daily-prompt textarea[readonly]'));
    check(!copy.inert && !root.reviewTransition?.busy, 'Transition still blocking input');
    await frame();
    times.push(Math.round(performance.now() - start));
  }
  await reviewGlass(exit);
  exit.click();
  await waitFor(() => select('.phone-recap') && select('.mobile-ios-tabbar'), 'overview return');
  await ready();
  scrollTo({top: 0, behavior: 'instant'});
  await settle();
  await material('.mobile-ios-tabbar');
  reachable('[data-mobile-tab="history"]');
  await checkNativeCache(active);
  await fetch('/' + (active ? 'smooth' : 'original') + '?turns=' + times.join(','));
}

window.addEventListener('load', () => exercise().catch(error => {
  fetch('/failed?reason=' + encodeURIComponent(error.message.slice(0, 140)));
}), {once: true});
