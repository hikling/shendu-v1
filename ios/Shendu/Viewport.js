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
    const visual = window.visualViewport;
    let frame, revealFrame, editor, checkFocus, previousViewport;
    const writingTypes = new Set(['text', 'number', 'email', 'url', 'tel', 'password', 'search']);
    function activeField() {
      const field = document.activeElement;
      if (!field || field.disabled || field.readOnly ||
          !(field.localName === 'textarea' || (field.localName === 'input' && writingTypes.has(field.type)))) return;
      if (!field.closest('#app, #modal-root') || field.closest('[inert], [hidden], [aria-hidden="true"]')) return;
      return field;
    }

    // Mark the mounted editor rather than the document so a replaced page
    // cannot leave the next review in typing mode.
    function syncEditor(field) {
      const next = field?.closest('#daily-editor');
      if (editor === next) return;
      editor?.removeAttribute('data-ios-editing');
      editor = next;
      editor?.setAttribute('data-ios-editing', '');
    }

    function reveal() {
      revealFrame = 0;
      const field = activeField();
      if (!field || document.hidden) {
        previousViewport = null;
        return;
      }
      // A keyboard resize can arrive before WebKit publishes the pan. Catch
      // the new offset when measuring the field even without a viewport event.
      syncEditorPan();
      // The keyboard can resize and pan in separate frames. Let WebKit make
      // its own correction first. Do not chase the viewport while it moves.
      if (root.hasAttribute('data-ios-keyboard')) {
        const height = Math.round(visual?.height || window.innerHeight);
        const pan = Math.round(visual?.offsetTop || 0);
        const y = Math.round(window.scrollY);
        if (previousViewport?.field !== field || previousViewport.height !== height ||
            previousViewport.pan !== pan || previousViewport.y !== y) {
          previousViewport = {field, height, pan, y};
          requestReveal();
          return;
        }
      }
      previousViewport = null;
      const box = field.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const modal = field.closest('#modal-root .sd-dialog.modal');
      if (!modal && field.closest('#modal-root')) return;
      let start, end, top = 0;
      if (modal) {
        // CSS already positions and sizes the dialog inside the keyboard
        // viewport. Its rect and the field's rect have the same origin.
        // Mixing offsetTop into this comparison can count the pan twice.
        const area = modal.getBoundingClientRect();
        start = area.top + 14;
        end = area.bottom - 14;
      } else {
        // Map the visible page origin to the coordinate system used by
        // client rects. WebKit can already include the keyboard's pan.
        top = Math.max(0, visual?.offsetTop || 0);
        if (top && Number.isFinite(visual.pageTop)) {
          const origin = visual.pageTop + root.getBoundingClientRect().top;
          top = Math.max(0, Math.min(top, origin));
        }
        start = top + (parseFloat(getComputedStyle(root).scrollPaddingTop) || 16) + 6;
        end = top + (visual?.height || window.innerHeight) - 14;
        const dock = document.getElementById('app').lastElementChild;
        if (dock?.classList.contains('mobile-ios-tabbar') && dock.offsetHeight) {
          end = Math.min(end, dock.getBoundingClientRect().top - 10);
        }
      }
      const space = end - start;
      if (space <= 0) return;
      // Show the rest of a short verification form when there is room,
      // giving the active field and its label priority on a smaller screen.
      let bottom = box.bottom;
      if (modal && (field.id === 'verify-result' || field.id === 'verify-adjustment')) {
        const row = modal.querySelector('#verify-form > .modal-actions');
        const edge = row?.getBoundingClientRect().bottom;
        const labelSpace = field.id === 'verify-result' ? 36 : 0;
        if (edge > bottom && edge - box.top + labelSpace <= space) bottom = edge;
      }
      if (box.top >= start - 1 && bottom <= end + 1) return;

      // Respect an already visible field. Move only the clipped edge instead
      // of lifting the entire chapter (including the illustration) to the top.
      // For an oversized textarea, allow native caret scrolling inside it.
      const above = box.top - start;
      const below = bottom - end;
      let delta = 0;
      if (above > 0 && below > 0) delta = Math.round(Math.min(above, below));
      if (above < 0 && below < 0) delta = Math.round(Math.max(above, below));
      if (modal) {
        // A short dialog can show the prompt and action row together.
        const inset = Math.max(0, Math.min(60, (space - (bottom - box.top)) * 0.42));
        delta = Math.round(above - inset);
      }
      if (Math.abs(delta) <= 1) return;
      // Never ask scrollIntoView to scroll an inert page behind a dialog.
      if (modal) modal.scrollTop += delta;
      else if (top > 0 && box.top + Math.max(0, window.scrollY) < top) {
        // There is no document scroll left above the field. Ask WebKit to
        // pan its visual viewport instead of requesting a negative offset.
        field.scrollIntoView({block: 'nearest', inline: 'nearest', behavior: 'instant'});
      } else window.scrollBy({top: delta, behavior: 'instant'});
    }
    function requestReveal() {
      if (!revealFrame) revealFrame = requestAnimationFrame(reveal);
    }

    // The native browser fills the iPhone at scale 1. On a later keyboard
    // opening WebKit can shrink innerHeight to visualViewport.height. Use
    // the matching display axis, including when the phone rotates mid-edit.
    let previousWidth, restingHeight = 0;
    function fullHeight() {
      const width = Math.round(window.innerWidth);
      const display = window.screen;
      if (previousWidth !== width) restingHeight = 0;
      previousWidth = width;
      // Some keyboard transitions also shrink screen.height. The app is
      // full-screen at fixed scale, so only a new width can reset this axis.
      let reported = window.innerHeight;
      if (display?.width === width && display.height) reported = display.height;
      else if (display?.height === width && display.width) reported = display.width;
      restingHeight = Math.max(restingHeight, reported);
      return restingHeight;
    }
    // WebKit can still report the last keyboard pan after the full height
    // returns. Rubber-banding must never translate the fixed page surfaces.
    const keyboardPan = covered => covered > 80
      ? Math.min(covered, Math.max(0, Math.round(visual?.offsetTop || 0))) : 0;
    let lastHeight, lastTop, lastCovered;
    function layout() {
      frame = 0;
      const height = Math.round(visual?.height || window.innerHeight);
      // A keyboard may pan the visual viewport as well as shrink it.
      // The remaining gap below the viewport can be zero while typing.
      const pageHeight = fullHeight();
      const covered = Math.max(0, Math.round(pageHeight - height));
      const keyboard = covered > 80;
      const top = keyboardPan(covered);
      const resized = height !== lastHeight || covered !== lastCovered;
      if (!checkFocus && !resized && top === lastTop) return;
      const set = (name, value) => {
        const px = value + 'px';
        if (root.style.getPropertyValue(name) !== px) root.style.setProperty(name, px);
      };
      set('--ios-page-height', pageHeight);
      set('--ios-height', height);
      set('--ios-top', top);
      set('--ios-keyboard', keyboard ? Math.max(0, covered - top) : 0);
      set('--ios-covered', keyboard ? covered : 0);
      // A short viewport cannot accommodate a multiline field and the
      // five tabs. Keep the normal dock on taller screens outside reviews.
      const mode = height < 300 ? 'compact' : 'open';
      if (!keyboard) root.removeAttribute('data-ios-keyboard');
      else if (root.dataset.iosKeyboard !== mode) root.dataset.iosKeyboard = mode;
      if (checkFocus || resized) {
        const field = activeField();
        // Some keyboards dismiss before WebKit relinquishes focus.
        syncEditor(!keyboard && lastCovered > 80 ? null : field);
        if (field && keyboard && resized) requestReveal();
        checkFocus = false;
      }
      lastHeight = height;
      lastTop = top;
      lastCovered = covered;
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(layout);
    }
    function syncEditorPan() {
      if (editor && root.hasAttribute('data-ios-keyboard') && keyboardPan(lastCovered) !== lastTop) schedule();
    }
    document.addEventListener('focusin', () => {
      const field = activeField();
      syncEditor(field);
      // Programmatic dialog focus can precede a real keyboard. Keep the
      // heading in view until typing begins or the visible height changes.
      if (field && root.hasAttribute('data-ios-keyboard')) requestReveal();
    });
    document.addEventListener('focusout', () => {
      checkFocus = true;
      schedule();
    });
    document.addEventListener('input', event => {
      if (event.isComposing || event.target !== document.activeElement) return;
      const field = activeField();
      if (!field) return;
      syncEditor(field);
      requestReveal();
    });
    document.addEventListener('compositionend', requestReveal);
    visual?.addEventListener('resize', schedule, {passive: true});
    visual?.addEventListener('scroll', schedule, {passive: true});
    // Some keyboard adjustments only scroll the window. Reposition the
    // fixed glass control, without scrolling the input again on a manual pan.
    window.addEventListener('scroll', syncEditorPan, {passive: true});
    window.addEventListener('resize', schedule, {passive: true});
    window.addEventListener('pageshow', schedule);
    layout();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once: true});
  else start();
})();
