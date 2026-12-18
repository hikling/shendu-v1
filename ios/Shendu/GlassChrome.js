// Runs only in the isolated WKContentWorld.defaultClient. UIKit receives
// geometry and a closed set of control IDs, never page text or a command.
(() => {
  const bridge = window.webkit?.messageHandlers?.shenduGlass;
  const app = document.querySelector('body.sd-surface > #app');
  if (!bridge || !app || window !== window.top || location.protocol !== 'https:') return;

  // The isolated script and the page script may run in either order.
  // Notify the shell once the bundled client has actually started, including
  // on login and dialog pages that do not have a visible bar.
  const root = document.documentElement;
  const startObserver = new MutationObserver(announce);
  function announce() {
    if (root.getAttribute('data-shendu-client') !== 'iphone') return;
    startObserver.disconnect();
    bridge.postMessage('ready').catch(() => {});
  }
  startObserver.observe(root, {attributes: true, attributeFilter: ['data-shendu-client']});
  announce();

  const tabs = ['overview', 'finance', 'actions', 'history', 'date-marks'];
  const marker = 'data-ios-material';
  let owner, exit, signature, frame, revision = 0;
  const barObserver = new MutationObserver(schedule);
  const resizeObserver = new ResizeObserver(schedule);
  const modalObserver = new MutationObserver(schedule);
  let modal, waitingForPan = false;

  function identify(button) {
    if (button.id === 'save-draft') return 'save';
    if (button.hasAttribute('data-daily-back')) return 'previous';
    if (button.hasAttribute('data-daily-next')) return 'next';
    if (button.classList.contains('phone-chapter-picker')) return 'chapters';
    if (button.id === 'complete-record') return 'complete';
    if (button.id === 'daily-finish') return 'finish';
    return tabs.includes(button.dataset.mobileTab) ? button.dataset.mobileTab : null;
  }

  // Read resolved fixed insets, not a content rect sampled during a fling.
  // UIKit checks them against its own safe area before taking over the paint.
  function backCircle(button, pageHeight) {
    if (!button || button.hidden || button.matches(':focus-visible')) return;
    const style = getComputedStyle(button);
    if (style.position !== 'fixed' || style.display === 'none' || style.visibility === 'hidden') return;
    const [x, y, size, height] = [style.left, style.top, style.width, style.height].map(parseFloat);
    if (![x, y, size, height].every(Number.isFinite) || (size !== 44 && size !== 46) || size !== height ||
        x < 0 || x > innerWidth / 4 || y < 0 || y > pageHeight / 3) return;
    return {x, y, size, disabled: button.disabled};
  }

  function measureBar(bar, height) {
    const box = bar.getBoundingClientRect();
    if (box.width < 200 || box.height < 44 || box.bottom > height + 1 || box.top < height / 2) return;
    const items = [];
    for (const button of bar.querySelectorAll('button:not([hidden])')) {
      const rect = button.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const key = identify(button);
      if (!key || (button === document.activeElement && button.matches(':focus-visible'))) return;
      const item = {key, x: rect.left - box.left, y: rect.top - box.top, w: rect.width,
        h: rect.height, disabled: button.disabled, selected: button.getAttribute('aria-current') === 'page'};
      if (key === 'actions') {
        const badge = button.querySelector('[data-mobile-tab-badge]:not([hidden])');
        item.count = Math.min(100, Math.max(0, parseInt(badge?.textContent, 10) || 0));
      }
      if (key === 'chapters') {
        const pair = button.textContent.trim().match(/^(\d{1,2})\s*\/\s*(\d{1,2})$/);
        if (!pair) return;
        item.index = Number(pair[1]);
        item.count = Number(pair[2]);
      }
      items.push(item);
    }
    // A mounted footer can temporarily lack an action during a chapter
    // change. Do not let an incomplete three-button layout reject Back too.
    if (bar.classList.contains('daily-flow-footer') && items.length !== 3) return;
    return {x: box.left, y: box.top, width: box.width, height: box.height, items};
  }

  // A keyboard can shrink both viewport heights and pan them independently.
  // Only the bottom bar belongs to the reduced viewport. The safe-area disc
  // and the clock fade stay with the full-size native view.
  function writing() {
    return root.hasAttribute('data-ios-keyboard') ||
      document.getElementById('daily-editor')?.hasAttribute('data-ios-editing') ||
      innerHeight - window.visualViewport?.height > 80;
  }

  function measure(bar) {
    const screen = window.visualViewport;
    waitingForPan = screen?.offsetTop > 1;
    if (screen && screen.scale !== 1) return;
    const typing = writing();
    if (typing && !exit) return;
    const visible = screen?.height || innerHeight;
    const height = typing ? parseFloat(root.style.getPropertyValue('--ios-page-height')) || innerHeight : visible;
    const footer = !typing && !waitingForPan && measureBar(bar, height);
    const back = backCircle(exit, height);
    if (!footer && !back) return;
    const tint = getComputedStyle(root).getPropertyValue('--m-main').trim();
    return {w: innerWidth, h: height,
      ...(footer || {x: 0, y: 0, width: 0, height: 0, items: []}),
      ...(back && {back}),
      reduceMotion: document.body.classList.contains('reduce-motion'),
      tint: /^#[0-9a-f]{6}$/i.test(tint) ? parseInt(tint.slice(1), 16) : 0x12615c};
  }

  function hide() {
    if (!signature) return;
    signature = undefined;
    revision++;
    owner?.removeAttribute(marker);
    exit?.removeAttribute(marker);
    bridge.postMessage({}).catch(() => {});
  }
  function blocked() {
    // prepareDialogContainer replaces the empty root on each new visit.
    if (!modal?.isConnected) {
      modalObserver.disconnect();
      modal = document.getElementById('modal-root');
      if (modal) modalObserver.observe(modal, {childList: true});
    }
    return app.inert || app.getAttribute('aria-hidden') === 'true' ||
      document.body.style.pointerEvents === 'none' || document.hidden ||
      modal?.querySelector('.modal') || document.body.querySelector(':scope > [data-radix-popper-content-wrapper]');
  }
  function draw() {
    frame = 0;
    if (blocked()) return hide();
    const last = app.lastElementChild;
    const bar = last?.classList.contains('mobile-ios-tabbar') ? last :
      document.getElementById('daily-editor')?.querySelector('.daily-flow-footer');
    const button = bar?.closest('#main-content')?.querySelector(':scope > [data-daily-exit]');
    const changed = owner !== bar || exit !== button;
    if (changed) {
      barObserver.disconnect();
      resizeObserver.disconnect();
      owner?.removeAttribute(marker);
      exit?.removeAttribute(marker);
      owner = bar;
      exit = button;
      const editor = bar?.closest('#daily-editor');
      if (editor) barObserver.observe(editor, {attributes: true, attributeFilter: ['data-ios-editing']});
      if (exit) {
        barObserver.observe(exit, {attributes: true, attributeFilter: ['disabled', 'hidden']});
        resizeObserver.observe(exit);
      }
      if (bar) barObserver.observe(bar, {subtree: true, childList: true, characterData: true,
        attributes: true, attributeFilter: ['hidden', 'disabled', 'aria-current', 'data-active-route']});
      if (bar) resizeObserver.observe(bar);
    }
    const info = bar && measure(bar);
    if (!info) return hide();
    const next = JSON.stringify(info);
    if (!changed && next === signature) return;
    if (!info.items.length) bar.removeAttribute(marker);
    if (!info.back) exit?.removeAttribute(marker);
    signature = next;
    const token = ++revision;
    bridge.postMessage(info).then(material => {
      if (revision !== token) return;
      if (!bar.isConnected || (info.back && !button.isConnected) || blocked() ||
          (material !== 'liquid' && material !== 'blur')) return hide();
      // Focus can change between dispatch and the next rendered frame.
      // Never reinstate stale chapter controls over an active keyboard.
      if (info.items.length && writing()) {
        signature = 'pending-focus';
        return schedule();
      }
      if (info.items.length) bar.setAttribute(marker, material);
      if (info.back) button.setAttribute(marker, material);
    }).catch(() => { if (revision === token) hide(); });
  }
  function schedule() {
    if (blocked()) hide();
    else if (writing()) {
      if (!exit) hide();
      else if (owner?.hasAttribute(marker)) {
        owner.removeAttribute(marker);
        signature = 'pending-focus';
      }
    }
    if (!frame) frame = requestAnimationFrame(draw);
  }
  const observer = new MutationObserver(schedule);
  observer.observe(root, {attributes: true, attributeFilter: ['data-ios-keyboard']});
  observer.observe(app, {childList: true, attributes: true, attributeFilter: ['inert', 'aria-hidden']});
  observer.observe(document.body, {childList: true, attributes: true, attributeFilter: ['style', 'class', 'data-scroll-locked']});
  // The geometry often stays identical across an appearance change.
  // Read the new CSS accent in the next frame without touching the page.
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', schedule);
  window.addEventListener('resize', schedule, {passive: true});
  window.visualViewport?.addEventListener('resize', schedule, {passive: true});
  // The final keyboard pan can finish after the last resize. Ignore
  // ordinary scrolling with a visible bar and all pans while typing.
  window.visualViewport?.addEventListener('scroll', () => {
    if (!waitingForPan || window.visualViewport.offsetTop > 1 || root.hasAttribute('data-ios-keyboard')) return;
    waitingForPan = false;
    schedule();
  }, {passive: true});
  document.addEventListener('visibilitychange', schedule);
  document.addEventListener('focusin', schedule);
  document.addEventListener('focusout', schedule);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', schedule);
  schedule();
})();
