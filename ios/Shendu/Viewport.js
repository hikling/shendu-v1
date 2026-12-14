// Runs before the remote document parser, only in the main WKWebView frame.
(() => {
  if (window !== window.top) return;
  const viewport = 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
  // A previous deployment may already have its own viewport tag. Correct it
  // before layout, then disconnect as soon as that one element exists.
  function configure() {
    const meta = document.querySelector('meta[name="viewport"]');
    if (!meta) return false;
    meta.content = viewport;
    return true;
  }
  const parser = new MutationObserver(() => {
    if (configure()) parser.disconnect();
  });
  if (!configure()) parser.observe(document, {childList: true, subtree: true});

  // With page zoom locked, WebKit can turn the end of a pinch into a
  // synthetic tap on the card under the first finger. Guard that touch
  // sequence only. A new contact clears the guard immediately, and keyboard
  // and assistive activations (detail === 0) always pass through.
  let multiple = false;
  window.addEventListener('click', event => {
    if (!multiple || !event.detail) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  function start() {
    parser.disconnect();
    if (!document.querySelector('body.sd-surface > #app')) return;
    if (!configure()) {
      const meta = document.createElement('meta');
      meta.name = 'viewport';
      meta.content = viewport;
      document.head.append(meta);
    }
    const passive = {capture: true, passive: true};
    // A routine tap or scroll never needs a blocking touch listener.
    // Keep the click guard through the synthetic click after the last lift.
    let watchingPinch = false;
    function endPinch(event) {
      if (event.type === 'touchend' && multiple && event.cancelable) event.preventDefault();
      if (!event.touches.length) stopWatchingPinch();
    }
    function stopWatchingPinch() {
      if (!watchingPinch) return;
      watchingPinch = false;
      window.removeEventListener('touchend', endPinch, true);
      window.removeEventListener('touchcancel', endPinch, true);
    }
    window.addEventListener('pointerdown', event => {
      multiple = event.pointerType === 'touch' && !event.isPrimary;
    }, passive);
    window.addEventListener('touchstart', event => {
      multiple = event.touches.length > 1;
      if (!multiple) return stopWatchingPinch();
      if (watchingPinch) return;
      watchingPinch = true;
      window.addEventListener('touchend', endPinch, {capture: true, passive: false});
      window.addEventListener('touchcancel', endPinch, passive);
    }, passive);

    const root = document.documentElement;
    const screen = window.visualViewport;
    let frame;
    function layout() {
      frame = 0;
      const height = Math.round(screen?.height || window.innerHeight);
      const top = Math.max(0, Math.round(screen?.offsetTop || 0));
      const gap = window.innerHeight - height - top;
      const set = (name, value) => {
        const px = value + 'px';
        if (root.style.getPropertyValue(name) !== px) root.style.setProperty(name, px);
      };
      set('--ios-height', height);
      set('--ios-top', top);
      set('--ios-keyboard', gap > 80 ? gap : 0);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(layout);
    }
    screen?.addEventListener('resize', schedule, {passive: true});
    screen?.addEventListener('scroll', schedule, {passive: true});
    window.addEventListener('resize', schedule, {passive: true});
    window.addEventListener('pageshow', schedule);
    layout();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once: true});
  else start();
})();
