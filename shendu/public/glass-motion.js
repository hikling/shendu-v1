// Self-contained optical glass pointer physics, liquid nav FLIP, staggered
// route entrance choreography, and interactive desktop overview arc scrubbing.
(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const isReduced = () =>
    document.body?.classList.contains('reduce-motion') ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

  const INTERACTIVE_GLASS_SELECTOR = [
    '.card:not(.folio-card):not(.skeleton)',
    '.auth-card',
    '.overview-record-surface',
    '.overview-type-front',
    '.history-page .history-record',
    '.history-page .history-filters',
    '.action-archive-card',
    '.actions-pending-surface',
    '.finance-page .finance-summary',
    '.finance-page .finance-writing',
    '.finance-page .finance-insight',
    '.finance-page .finance-filters',
    '.finance-day-card',
    '.finance-annual-card',
    '.date-marks-dashboard',
    '.date-mark-card',
    '.workspace-page .workspace-panel',
    '.workspace-settings-menu .settings-menu-item',
    '.workspace-motion-form'
  ].join(',');

  const TILT_CARD_SELECTOR = [
    '.history-page .history-record',
    '.action-archive-card',
    '.date-mark-card',
    '.finance-day-card',
    '.finance-annual-card',
    '.workspace-settings-menu .settings-menu-item'
  ].join(',');

  const BUTTON_GLINT_SELECTOR = [
    '.btn-primary',
    '.btn-red',
    '.history-write',
    '.action-verify-button',
    '.finance-hero-cta',
    '.date-marks-create'
  ].join(',');

  // 1. Capture active nav pill geometry before navigation for FLIP liquid glide
  let lastNavSnap = null;
  const snapshotActiveNav = () => {
    const nav = document.querySelector('.header-nav');
    const active = nav?.querySelector('.header-link.active');
    if (!nav || !active) return;
    const navRect = nav.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    if (rect.width > 0 && navRect.width > 0) {
      lastNavSnap = {
        route: active.dataset.nav || '',
        left: rect.left - navRect.left,
        width: rect.width,
        at: performance.now()
      };
    }
  };

  document.addEventListener('pointerdown', snapshotActiveNav, { passive: true, capture: true });
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') snapshotActiveNav();
  }, { passive: true, capture: true });
  window.addEventListener('popstate', snapshotActiveNav, { passive: true });

  const animateNavFlip = () => {
    if (!lastNavSnap || isReduced()) return;
    if (performance.now() - lastNavSnap.at > 1500) {
      lastNavSnap = null;
      return;
    }
    const nav = document.querySelector('.header-nav');
    const active = nav?.querySelector('.header-link.active');
    if (!nav || !active || active.dataset.nav === lastNavSnap.route) return;
    const navRect = nav.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    if (rect.width <= 0) return;
    const dx = lastNavSnap.left - (rect.left - navRect.left);
    lastNavSnap = {
      route: active.dataset.nav || '',
      left: rect.left - navRect.left,
      width: rect.width,
      at: performance.now()
    };
    if (Math.abs(dx) < 2 || typeof active.animate !== 'function') return;
    try {
      active.animate(
        [
          { transform: `translateX(${dx.toFixed(1)}px)` },
          { transform: 'translateX(0px)' }
        ],
        { duration: 340, easing: 'cubic-bezier(0.22, 1.14, 0.36, 1)' }
      );
    } catch {}
  };

  // 2. Tag interactive glass surfaces & staggered route entrance items
  let lastMainSignature = '';
  const enhanceSurface = () => {
    for (const el of document.querySelectorAll(INTERACTIVE_GLASS_SELECTOR)) {
      if (!el.hasAttribute('data-glass-interactive')) {
        el.setAttribute('data-glass-interactive', '');
      }
    }

    if (isReduced()) return;

    const main = document.getElementById('main-content');
    if (!main) return;
    const firstChild = main.firstElementChild;
    const sig = `${firstChild?.className || ''}:${firstChild?.id || ''}:${main.childElementCount}`;
    if (sig === lastMainSignature && main.dataset.sdHydrated === '1') return;
    lastMainSignature = sig;
    main.dataset.sdHydrated = '1';

    const candidates = main.querySelectorAll([
      '.overview-hero',
      '.overview-types',
      '.overview-reel',
      '.overview-empty',
      '.history-hero-copy',
      '.history-filters',
      '.archive-section-head',
      '.history-record',
      '.actions-pending-surface',
      '.action-archive-card',
      '.finance-hero-copy',
      '.finance-summary',
      '.finance-writing',
      '.finance-insight',
      '.finance-filters',
      '.finance-day-card',
      '.finance-annual-card',
      '.date-marks-hero-copy',
      '.date-marks-dashboard',
      '.date-mark-section',
      '.workspace-hero-copy',
      '.workspace-settings-menu .settings-menu-item',
      '.workspace-panel'
    ].join(','));

    let index = 0;
    for (const node of candidates) {
      if (index > 10) break;
      if (node.closest('.overview-reel-track')) continue;
      node.style.setProperty('--stagger', String(index));
      node.setAttribute('data-sd-reveal', '');
      index++;
    }
  };

  // 3. Pointer-driven optical spotlight, 3D magnetic card tilt & ambient caustic parallax
  let hoveredGlass = null;
  let hoveredTilt = null;
  let hoveredBtn = null;
  let pointerFrame = 0;
  let latestEvent = null;

  const clearHover = () => {
    if (hoveredGlass) {
      hoveredGlass.style.setProperty('--spot-alpha', '0');
      hoveredGlass = null;
    }
    if (hoveredTilt) {
      hoveredTilt.removeAttribute('data-glass-tilt');
      hoveredTilt.style.setProperty('--rx', '0deg');
      hoveredTilt.style.setProperty('--ry', '0deg');
      hoveredTilt.style.setProperty('--px', '0px');
      hoveredTilt.style.setProperty('--py', '0px');
      hoveredTilt = null;
    }
    hoveredBtn = null;
  };

  const applyPointerFrame = () => {
    pointerFrame = 0;
    const e = latestEvent;
    if (!e || isReduced()) return;

    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const ax = ((e.clientX / vw - 0.5) * -22).toFixed(1);
    const ay = ((e.clientY / vh - 0.5) * -18).toFixed(1);
    document.documentElement.style.setProperty('--amb-x', `${ax}px`);
    document.documentElement.style.setProperty('--amb-y', `${ay}px`);

    const target = e.target?.nodeType === 1 ? e.target : null;
    if (!target) {
      clearHover();
      return;
    }

    const btn = target.closest(BUTTON_GLINT_SELECTOR);
    if (btn) {
      const r = btn.getBoundingClientRect();
      btn.style.setProperty('--mx', `${(e.clientX - r.left).toFixed(0)}px`);
      btn.style.setProperty('--my', `${(e.clientY - r.top).toFixed(0)}px`);
      hoveredBtn = btn;
    } else if (hoveredBtn) {
      hoveredBtn = null;
    }

    const glass = target.closest('[data-glass-interactive]');
    if (glass !== hoveredGlass) {
      if (hoveredGlass) hoveredGlass.style.setProperty('--spot-alpha', '0');
      hoveredGlass = glass;
    }
    if (glass) {
      const r = glass.getBoundingClientRect();
      glass.style.setProperty('--mx', `${(e.clientX - r.left).toFixed(0)}px`);
      glass.style.setProperty('--my', `${(e.clientY - r.top).toFixed(0)}px`);
      glass.style.setProperty('--spot-alpha', '1');
    }

    if (e.pointerType === 'mouse') {
      const tilt = target.closest(TILT_CARD_SELECTOR);
      if (tilt !== hoveredTilt) {
        if (hoveredTilt) {
          hoveredTilt.removeAttribute('data-glass-tilt');
          hoveredTilt.style.setProperty('--rx', '0deg');
          hoveredTilt.style.setProperty('--ry', '0deg');
          hoveredTilt.style.setProperty('--px', '0px');
          hoveredTilt.style.setProperty('--py', '0px');
        }
        hoveredTilt = tilt;
      }
      if (tilt) {
        const r = tilt.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
          const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
          tilt.setAttribute('data-glass-tilt', 'active');
          tilt.style.setProperty('--rx', `${((0.5 - ny) * 4.2).toFixed(2)}deg`);
          tilt.style.setProperty('--ry', `${((nx - 0.5) * 4.2).toFixed(2)}deg`);
          tilt.style.setProperty('--px', `${((nx - 0.5) * 8).toFixed(1)}px`);
          tilt.style.setProperty('--py', `${((ny - 0.5) * 8).toFixed(1)}px`);
        }
      }
    }
  };

  document.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return;
    latestEvent = e;
    if (!pointerFrame) pointerFrame = requestAnimationFrame(applyPointerFrame);
  }, { passive: true });

  window.addEventListener('blur', clearHover, { passive: true });
  document.addEventListener('pointerleave', clearHover, { passive: true });

  // 4. Interactive Overview Arc Reel: Smooth Speed Easing + Drag/Wheel Scrubbing (Desktop >760px)
  let boundReelWindow = null;
  const bindInteractiveReel = () => {
    const win = document.querySelector('.overview-reel-window');
    if (!win || win === boundReelWindow) return;
    boundReelWindow = win;

    let targetRate = 1;
    let currentRate = 1;
    let rateRaf = 0;
    let dragging = false;
    let moved = false;
    let lastX = 0;
    let velocity = 0;
    let inertiaRaf = 0;

    const isDesktopArc = () =>
      win.isConnected &&
      window.innerWidth > 760 &&
      !isReduced();

    const getFlowAnimations = () => {
      const list = [];
      for (const card of win.querySelectorAll('.overview-record-card')) {
        if (typeof card.getAnimations !== 'function') continue;
        for (const anim of card.getAnimations()) {
          if (anim.animationName === 'overview-flow') list.push(anim);
        }
      }
      return list;
    };

    const scrubByPixels = dx => {
      const anims = getFlowAnimations();
      if (!anims.length) return;
      const track = win.querySelector('.overview-reel-track');
      const durSec = parseFloat(track?.style.getPropertyValue('--reel-duration') || '80') || 80;
      const totalMs = durSec * 1000;
      const msPerPx = 1000 / 42;
      const deltaMs = dx * msPerPx;
      for (const anim of anims) {
        const cur = Number(anim.currentTime) || 0;
        let next = (cur + deltaMs) % totalMs;
        if (next < 0) next += totalMs;
        anim.currentTime = next;
      }
    };

    const tickRate = () => {
      rateRaf = 0;
      if (!win.isConnected) return;
      const diff = targetRate - currentRate;
      currentRate = Math.abs(diff) < 0.015 ? targetRate : currentRate + diff * 0.14;
      for (const anim of getFlowAnimations()) {
        try { anim.playbackRate = currentRate; } catch {}
      }
      if (Math.abs(targetRate - currentRate) >= 0.015) {
        rateRaf = requestAnimationFrame(tickRate);
      }
    };

    const setRate = next => {
      targetRate = next;
      if (!rateRaf) rateRaf = requestAnimationFrame(tickRate);
    };

    win.addEventListener('pointerenter', () => {
      if (isDesktopArc() && !dragging) setRate(0.16);
    }, { passive: true });

    win.addEventListener('pointermove', e => {
      if (!isDesktopArc()) return;
      if (dragging) {
        const dx = e.clientX - lastX;
        lastX = e.clientX;
        if (Math.abs(dx) > 1.5) moved = true;
        if (moved) win.classList.add('is-dragging');
        velocity = velocity * 0.45 + dx * 0.55;
        scrubByPixels(dx);
        return;
      }
      const onCard = Boolean(e.target?.closest?.('.overview-record-card'));
      setRate(onCard ? 0.02 : 0.22);
    }, { passive: true });

    win.addEventListener('pointerleave', () => {
      if (!dragging && isDesktopArc()) setRate(1);
    }, { passive: true });

    win.addEventListener('pointerdown', e => {
      if (!isDesktopArc() || e.button !== 0 || e.pointerType === 'touch') return;
      if (inertiaRaf) { cancelAnimationFrame(inertiaRaf); inertiaRaf = 0; }
      dragging = true;
      moved = false;
      lastX = e.clientX;
      velocity = 0;
      setRate(0);
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      win.classList.remove('is-dragging');
      if (moved && Math.abs(velocity) > 0.8 && isDesktopArc()) {
        const coast = () => {
          if (!win.isConnected || dragging) { inertiaRaf = 0; return; }
          velocity *= 0.92;
          scrubByPixels(velocity);
          if (Math.abs(velocity) > 0.35) {
            inertiaRaf = requestAnimationFrame(coast);
          } else {
            inertiaRaf = 0;
            setRate(win.matches(':hover') ? 0.18 : 1);
          }
        };
        inertiaRaf = requestAnimationFrame(coast);
      } else {
        setRate(win.matches(':hover') ? 0.18 : 1);
      }
      if (moved) {
        const suppressClick = ev => {
          ev.stopPropagation();
          ev.preventDefault();
        };
        win.addEventListener('click', suppressClick, { capture: true, once: true });
        setTimeout(() => win.removeEventListener('click', suppressClick, { capture: true }), 80);
      }
    };

    window.addEventListener('pointerup', endDrag, { passive: true });
    window.addEventListener('pointercancel', endDrag, { passive: true });

    win.addEventListener('wheel', e => {
      if (!isDesktopArc()) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 1) {
        e.preventDefault();
        scrubByPixels(-e.deltaX * 0.85);
      }
    }, { passive: false });
  };

  // 5. Observe #app & #modal-root renders to keep enhancements synchronized
  let syncing = false;
  const syncAll = () => {
    if (syncing) return;
    syncing = true;
    try {
      enhanceSurface();
      animateNavFlip();
      bindInteractiveReel();
    } finally {
      syncing = false;
    }
  };

  const init = () => {
    syncAll();
    const observer = new MutationObserver(() => {
      syncAll();
    });
    const app = document.getElementById('app');
    const modalRoot = document.getElementById('modal-root');
    if (app) observer.observe(app, { childList: true, subtree: true });
    if (modalRoot) observer.observe(modalRoot, { childList: true, subtree: true });
    window.addEventListener('resize', syncAll, { passive: true });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
