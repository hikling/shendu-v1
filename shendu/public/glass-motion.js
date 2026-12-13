// Self-contained optical glass pointer physics, liquid nav FLIP, staggered
// route entrance choreography, interactive desktop overview arc scrubbing,
// and reconstructed Native Mobile iOS App Shell (<= 760px).
(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const isReduced = () =>
    document.body?.classList.contains('reduce-motion') ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

  const isMobileViewport = () =>
    window.innerWidth > 0 &&
    window.innerWidth <= 760 &&
    window.matchMedia?.('(max-width: 760px)')?.matches === true;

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
    if (!lastNavSnap || isReduced() || isMobileViewport()) return;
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

  // 5. Reconstructed Native iOS Mobile App Architecture (<= 760px)
  // Completely replaces desktop page stacking with a floating bottom 5-tab dock,
  // top profile/space pill, and segmented view controllers on Finance, Actions,
  // History, Date-Marks, Workspace, and Review Sheets.
  const MOBILE_TABS = [
    {
      route: 'overview',
      label: '概览',
      svg: '<rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2.2"/><rect x="13" y="3.5" width="7.5" height="7.5" rx="2.2"/><rect x="3.5" y="13" width="7.5" height="7.5" rx="2.2"/><rect x="13" y="13" width="7.5" height="7.5" rx="2.2"/>'
    },
    {
      route: 'finance',
      label: '收支',
      svg: '<rect x="3" y="5.5" width="18" height="13.5" rx="3"/><path d="M3 10h18"/><circle cx="16.5" cy="14.5" r="1.25" fill="currentColor" stroke="none"/>'
    },
    {
      route: 'actions',
      label: '验证',
      badge: true,
      svg: '<path d="M12 3.2 4.5 6.6v4.9c0 4.8 3.2 8.1 7.5 9.3 4.3-1.2 7.5-4.5 7.5-9.3V6.6L12 3.2Z"/><path d="m8.8 12.1 2.2 2.2 4.3-4.4"/>'
    },
    {
      route: 'history',
      label: '历史',
      svg: '<path d="M5.5 4.2h11.2a2.3 2.3 0 0 1 2.3 2.3v13.3l-3.4-2-3.4 2-3.3-2-3.4 2V6.5a2.3 2.3 0 0 1 2.3-2.3Z"/><path d="M8.5 9h7M8.5 12.6h4.8"/>'
    },
    {
      route: 'date-marks',
      label: '纪念日',
      svg: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M8 3.2v3.3M16 3.2v3.3M3.5 9.6h17"/><path d="m12 12.3 1.1 2.2 2.4.35-1.75 1.7.42 2.4L12 17.8l-2.17 1.15.42-2.4-1.75-1.7 2.4-.35L12 12.3Z"/>'
    }
  ];

  const HISTORY_CHIPS = [
    ['all', '全部'],
    ['daily', '每日'],
    ['weekly', '每周'],
    ['monthly', '每月'],
    ['quarterly', '90 天'],
    ['yearly', '年度'],
    ['decision', '决策']
  ];

  const triggerHeaderNav = route => {
    const direct = document.querySelector(`#site-header .header-nav [data-nav="${route}"]`);
    if (direct) {
      direct.click();
      return;
    }
    // Keep the requested workspace route stable across the unsaved-changes dialog.
    document.getElementById('app')?.dispatchEvent(new CustomEvent('phone-workspace-nav', {detail: route}));
  };

  const detectActiveRoute = () => {
    const navActive = document.querySelector('#site-header .header-nav .header-link.active');
    if (navActive?.dataset.nav) return navActive.dataset.nav;
    const pathRoute = (window.location.pathname || '').replace(/^\/+|\/+$/g, '');
    if (['settings', 'backup', 'users', 'stage-settings', 'activity', 'guide', 'finance-annual'].includes(pathRoute)) {
      return pathRoute === 'finance-annual' ? 'finance' : pathRoute;
    }
    if (document.querySelector('.workspace-settings')) return 'settings';
    if (document.querySelector('.workspace-backup')) return 'backup';
    if (document.querySelector('#workspace-users-title')) return 'users';
    if (document.querySelector('.workspace-stage')) return 'stage-settings';
    if (document.querySelector('.workspace-activity')) return 'activity';
    if (document.querySelector('.workspace-guide')) return 'guide';
    return '';
  };

  let tabbarEl = null;
  const ensureMobileTabbar = () => {
    if (tabbarEl && tabbarEl.isConnected) return tabbarEl;
    tabbarEl = document.createElement('nav');
    tabbarEl.className = 'mobile-ios-tabbar mobile-only-chrome';
    tabbarEl.setAttribute('aria-label', '底部主导航');
    tabbarEl.hidden = true;
    tabbarEl.innerHTML = `<div class="mobile-ios-tabbar-track">${MOBILE_TABS.map(tab => `
      <button type="button" class="mobile-ios-tab" data-mobile-tab="${tab.route}">
        <span class="mobile-ios-tab-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${tab.svg}</svg>
          ${tab.badge ? '<em class="mobile-ios-tab-badge" data-mobile-tab-badge hidden></em>' : ''}
        </span>
        <span class="mobile-ios-tab-label">${tab.label}</span>
      </button>`).join('')}</div>`;
    tabbarEl.addEventListener('click', e => {
      const btn = e.target.closest('[data-mobile-tab]');
      if (!btn) return;
      triggerHeaderNav(btn.dataset.mobileTab);
    });
    document.body.appendChild(tabbarEl);
    return tabbarEl;
  };

  // These switch existing views in place. Native buttons keep their normal
  // keyboard behavior, unlike tabs with a roving tabindex.
  const selectMobileButton = (button, active) => {
    button.classList.toggle('is-active', active);
    if (button.getAttribute('aria-pressed') !== String(active)) {
      button.setAttribute('aria-pressed', String(active));
    }
  };

  const mobileIconButton = (name, label, icon) => {
    const button = document.createElement('button');
    button.className = name + ' mobile-only-chrome';
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.innerHTML = `<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>`;
    return button;
  };

  const installFinanceTools = page => {
    const toolbar = page.querySelector('.finance-hero-actions');
    const filters = page.querySelector('.finance-filters');
    const disclosure = (name, label, icon, open = false) => {
      const btn = mobileIconButton(name, label, icon);
      btn.setAttribute('aria-expanded', String(open));
      btn.addEventListener('click', () => {
        btn.setAttribute('aria-expanded', String(btn.getAttribute('aria-expanded') !== 'true'));
      });
      return btn;
    };
    if (toolbar && !page.querySelector('.mobile-fin-tools-toggle')) {
      toolbar.before(disclosure('mobile-fin-tools-toggle', '账本工具',
        '<path stroke-width="3.5" d="M5 12h.01M12 12h.01M19 12h.01"/>'));
    }
    if (filters && !filters.querySelector('.mobile-fin-filter-toggle')) {
      const kind = filters.querySelector('[name="kind"]');
      const deleted = filters.querySelector('[name="deleted"]');
      const toggle = disclosure('mobile-fin-filter-toggle', '筛选账目',
        '<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
        Boolean(kind?.value || deleted?.checked));
      filters.appendChild(toggle);
    }
  };

  // A short page cannot always scroll. Read the finger direction directly and
  // keep a keyboard/tap target independent of both the dock and the editor.
  let phoneNavigation;
  function createPhoneNavigation() {
    const root = document.documentElement;
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'phone-nav-handle mobile-only-chrome';
    handle.hidden = true;
    document.body.append(handle);
    const events = new AbortController();
    const on = (type, listener) => document.addEventListener(type, listener, {
      signal: events.signal, passive: true, capture: true
    });
    let owner, panel, start, wheelDelta = 0, wheelTime = 0;
    const editor = 'textarea:not([readonly]),input:not([readonly],[type="button"],[type="checkbox"],[type="radio"],[type="range"],[type="hidden"],[type="submit"]),select,[contenteditable="true"]';
    // Radix can portal a menu or select list directly to body without making
    // #app inert. Leave its own scrolling and Escape focus return untouched.
    const blocked = () => !panel?.isConnected || document.querySelector(
      '#app[inert], #modal-root .modal, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
    );
    function display(open) {
      if (!panel) return;
      const typing = document.activeElement?.matches(editor);
      open = open && !typing;
      const value = open ? 'open' : 'closed';
      if (root.dataset.phoneNav !== value) root.dataset.phoneNav = value;
      panel.inert = !open;
      handle.hidden = open || typing;
    }
    function reset() {
      if (panel) panel.inert = false;
      owner = panel = start = null;
      handle.hidden = true;
      wheelDelta = 0;
      delete root.dataset.phoneNav;
    }
    function sync(shell, bar) {
      const target = bar || shell?.querySelector('.daily-flow[data-mobile-chapters="true"] #daily-editor:not([hidden]) .daily-flow-footer');
      if (shell === owner && panel === target) return;
      reset();
      if (!target) return;
      owner = shell;
      panel = target;
      handle.setAttribute('aria-label', bar ? '展开底部导航' : '展开复盘章节导航');
      display(false);
    }
    handle.addEventListener('click', event => {
      if (blocked()) return;
      display(true);
      if (event.detail === 0) panel.querySelector('button:not([hidden],:disabled)')?.focus({preventScroll: true});
    });
    on('touchstart', event => {
      const touch = event.touches[0];
      start = event.touches.length === 1 && !blocked() && !event.target.closest?.(editor)
        ? { x: touch.clientX, y: touch.clientY } : null;
    });
    on('touchmove', event => {
      if (!start) return;
      if (event.touches.length !== 1) { start = null; return; }
      const { clientX: x, clientY: y } = event.touches[0];
      const dx = Math.abs(x - start.x), dy = y - start.y;
      if (dx > 12 && dx > Math.abs(dy)) { start = null; return; }
      if (Math.abs(dy) < 18 || Math.abs(dy) < dx * 1.2) return;
      if (!blocked()) display(dy < 0);
      start = { x, y };
    });
    on('touchcancel', () => { start = null; });
    on('touchend', () => { start = null; });
    on('wheel', event => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || blocked() || event.target.closest?.(editor)) return;
      if (event.timeStamp - wheelTime > 170 || Math.sign(wheelDelta) !== Math.sign(event.deltaY)) wheelDelta = 0;
      wheelTime = event.timeStamp;
      wheelDelta += event.deltaY * (event.deltaMode ? 16 : 1);
      if (Math.abs(wheelDelta) >= 18) { display(wheelDelta > 0); wheelDelta = 0; }
    });
    on('focusin', event => {
      if (event.target.matches(editor) && !blocked()) display(false);
    });
    on('focusout', event => {
      if (event.target.matches(editor)) queueMicrotask(() => display(root.dataset.phoneNav === 'open'));
    });
    on('keydown', event => {
      if (event.key !== 'Escape' || root.dataset.phoneNav !== 'open' || blocked()) return;
      display(false);
      handle.focus({preventScroll: true});
    });
    on('click', event => {
      if (root.dataset.phoneNav !== 'open' || blocked()) return;
      if (!event.target.closest('button, input, select, textarea, a, label, summary, [role="button"], [data-ui-component], .daily-flow-footer, .mobile-ios-tabbar') &&
          !window.getSelection()?.toString()) display(false);
    });
    return { sync, dispose() { events.abort(); reset(); handle.remove(); } };
  }

  const syncMobileAppShell = () => {
    const mobile = isMobileViewport();
    const shell = document.querySelector('#app > .app-shell');
    const header = document.getElementById('site-header');
    const immersive = Boolean(shell?.classList.contains('daily-immersive') || document.querySelector('.daily-flow'));

    if (!mobile) {
      phoneNavigation?.dispose();
      phoneNavigation = null;
      if (tabbarEl) tabbarEl.hidden = true;
      for (const el of document.querySelectorAll('[data-mobile-fin-view],[data-mobile-actions-view],[data-mobile-marks-view]')) {
        delete el.dataset.mobileFinView;
        delete el.dataset.mobileActionsView;
        delete el.dataset.mobileMarksView;
      }
      return;
    }

    // A. Bottom 5-Tab iOS Dock
    const bar = ensureMobileTabbar();
    const showBar = Boolean(shell && header && !immersive);
    if (bar.hidden !== !showBar) bar.hidden = !showBar;
    phoneNavigation ??= createPhoneNavigation();
    phoneNavigation.sync(shell, showBar ? bar : null);
    const activeRoute = detectActiveRoute();
    if (bar.dataset.activeRoute !== activeRoute) bar.dataset.activeRoute = activeRoute;
    const pendingText = header?.querySelector('[data-header-action-count] .header-count')?.textContent?.trim() || '';
    for (const btn of bar.querySelectorAll('[data-mobile-tab]')) {
      const isCurrent = btn.dataset.mobileTab === activeRoute;
      if (btn.classList.contains('is-active') !== isCurrent) {
        btn.classList.toggle('is-active', isCurrent);
      }
      if (isCurrent) {
        if (btn.getAttribute('aria-current') !== 'page') btn.setAttribute('aria-current', 'page');
      } else if (btn.hasAttribute('aria-current')) {
        btn.removeAttribute('aria-current');
      }
    }
    const badgeEl = bar.querySelector('[data-mobile-tab-badge]');
    if (badgeEl) {
      const showBadge = Boolean(pendingText && Number(pendingText) > 0);
      if (badgeEl.hidden !== !showBadge) badgeEl.hidden = !showBadge;
      if (showBadge && badgeEl.textContent !== pendingText) badgeEl.textContent = pendingText;
    }

    // B. Top Bar Native Space/Profile Capsule (replaces clumsy web hamburger menu)
    if (header) {
      const actionsHost = header.querySelector('.header-actions');
      const avatarChar = header.querySelector('.header-avatar')?.textContent?.trim() || '我';
      const inSpace = ['settings', 'backup', 'users', 'stage-settings', 'activity', 'guide'].includes(activeRoute);
      if (actionsHost) {
        let spaceBtn = actionsHost.querySelector('.mobile-top-space-btn');
        if (!spaceBtn) {
          spaceBtn = document.createElement('button');
          spaceBtn.type = 'button';
          spaceBtn.className = 'mobile-top-space-btn mobile-only-chrome';
          spaceBtn.setAttribute('aria-label', '我的空间与设置');
          spaceBtn.innerHTML = `<span class="mobile-top-space-avatar" aria-hidden="true"></span>`;
          spaceBtn.addEventListener('click', () => {
            triggerHeaderNav('settings');
          });
          actionsHost.appendChild(spaceBtn);
        }
        const av = spaceBtn.querySelector('.mobile-top-space-avatar');
        if (av && av.textContent !== avatarChar) av.textContent = avatarChar;
        if (spaceBtn.classList.contains('is-active') !== inSpace) {
          spaceBtn.classList.toggle('is-active', inSpace);
        }
      }
    }

    // C. Workspace Sub-Pages Segmented Bar (Settings / Backup / Users)
    const workspacePage = document.querySelector('.workspace-page:not(.date-marks-page)');
    if (workspacePage && ['settings', 'backup', 'users'].includes(activeRoute)) {
      const hero = workspacePage.querySelector('.workspace-hero');
      if (hero && !hero.querySelector('.mobile-workspace-close')) {
        const close = mobileIconButton('mobile-workspace-close', '返回概览', '<path d="m6 6 12 12M18 6 6 18"/>');
        close.addEventListener('click', () => triggerHeaderNav('overview'));
        hero.appendChild(close);
      }
      let wsTabs = workspacePage.querySelector('.mobile-workspace-tabs');
      if (!wsTabs) {
        wsTabs = document.createElement('div');
        wsTabs.className = 'mobile-ios-seg mobile-workspace-tabs mobile-only-chrome';
        wsTabs.setAttribute('role', 'group');
        wsTabs.setAttribute('aria-label', '我的空间');
        wsTabs.innerHTML = [
          ['settings', '偏好设置'],
          ['backup', '数据备份'],
          ['users', '账户安全']
        ].map(([key, label]) => `<button type="button" class="mobile-ios-seg-btn" data-mobile-ws-nav="${key}">${label}</button>`).join('');
        wsTabs.addEventListener('click', e => {
          const b = e.target.closest('[data-mobile-ws-nav]');
          if (b) triggerHeaderNav(b.dataset.mobileWsNav);
        });
        if (hero) hero.after(wsTabs);
        else workspacePage.prepend(wsTabs);
      }
      for (const b of wsTabs.querySelectorAll('[data-mobile-ws-nav]')) {
        const on = b.dataset.mobileWsNav === activeRoute;
        selectMobileButton(b, on);
      }
    }

    // D. Mobile Finance Wallet 3-Tab Segmented Controller (账目明细 / 记一笔 / 分类图表)
    const finPage = document.querySelector('.finance-page:not(.finance-annual-page)');
    if (finPage) {
      installFinanceTools(finPage);
      if (!finPage.dataset.mobileFinView) finPage.dataset.mobileFinView = 'ledger';
      const studio = finPage.querySelector('.finance-studio');
      if (studio && !finPage.querySelector('.mobile-fin-seg')) {
        const seg = document.createElement('div');
        seg.className = 'mobile-ios-seg mobile-fin-seg mobile-only-chrome';
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', '财务视图切换');
        seg.innerHTML = [
          ['ledger', '账目明细'],
          ['write', '记一笔'],
          ['charts', '分类图表']
        ].map(([k, label]) => `<button type="button" class="mobile-ios-seg-btn" data-mobile-fin-tab="${k}">${label}</button>`).join('');
        seg.addEventListener('click', e => {
          const btn = e.target.closest('[data-mobile-fin-tab]');
          if (!btn) return;
          const next = btn.dataset.mobileFinTab;
          finPage.dataset.mobileFinView = next;
          for (const b of seg.querySelectorAll('[data-mobile-fin-tab]')) {
            selectMobileButton(b, b.dataset.mobileFinTab === next);
          }
          if (next === 'write') {
            finPage.querySelector('[data-finance-create] textarea')?.focus();
          }
        });
        const summaryEl = studio.querySelector('.finance-summary');
        if (summaryEl) summaryEl.after(seg);
        else studio.after(seg);

        // If user clicks any "[data-focus-entry]" button inside empty ledger state, switch to 'write' tab
        finPage.addEventListener('click', e => {
          if (e.target.closest('[data-focus-entry]') && isMobileViewport()) {
            finPage.dataset.mobileFinView = 'write';
            for (const b of seg.querySelectorAll('[data-mobile-fin-tab]')) {
              selectMobileButton(b, b.dataset.mobileFinTab === 'write');
            }
          }
        });
      }
      const curFin = finPage.dataset.mobileFinView || 'ledger';
      for (const b of finPage.querySelectorAll('[data-mobile-fin-tab]')) {
        const on = b.dataset.mobileFinTab === curFin;
        selectMobileButton(b, on);
      }
    }

    // E. Mobile Actions 2-Tab Segmented Controller (等待验证 / 已经验证)
    const actionsPage = document.querySelector('.actions-page');
    if (actionsPage) {
      if (!actionsPage.dataset.mobileActionsView) actionsPage.dataset.mobileActionsView = 'pending';
      const hero = actionsPage.querySelector('.actions-hero');
      const counts = [...actionsPage.querySelectorAll('.archive-section-count strong')].map(n => n.textContent?.trim() || '0');
      const pCount = counts[0] || '0';
      const vCount = counts[1] || '0';
      let seg = actionsPage.querySelector('.mobile-actions-seg');
      if (hero && !seg) {
        seg = document.createElement('div');
        seg.className = 'mobile-ios-seg mobile-actions-seg mobile-only-chrome';
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', '行动状态');
        seg.innerHTML = `
          <button type="button" class="mobile-ios-seg-btn" data-mobile-actions-tab="pending"><span>等待验证</span><em data-p-count></em></button>
          <button type="button" class="mobile-ios-seg-btn" data-mobile-actions-tab="verified"><span>已经验证</span><em data-v-count></em></button>`;
        seg.addEventListener('click', e => {
          const btn = e.target.closest('[data-mobile-actions-tab]');
          if (!btn) return;
          actionsPage.dataset.mobileActionsView = btn.dataset.mobileActionsTab;
          for (const b of seg.querySelectorAll('[data-mobile-actions-tab]')) {
            selectMobileButton(b, b === btn);
          }
        });
        hero.after(seg);
      }
      if (seg) {
        const pe = seg.querySelector('[data-p-count]');
        const ve = seg.querySelector('[data-v-count]');
        if (pe && pe.textContent !== pCount) pe.textContent = pCount;
        if (ve && ve.textContent !== vCount) ve.textContent = vCount;
        const curAct = actionsPage.dataset.mobileActionsView || 'pending';
        for (const b of seg.querySelectorAll('[data-mobile-actions-tab]')) {
          const on = b.dataset.mobileActionsTab === curAct;
          selectMobileButton(b, on);
        }
      }
    }

    // F. Keep the history filter buttons in sync with the original type select.
    const historyPage = document.querySelector('.history-page');
    const typeSelect = historyPage?.querySelector('#history-type');
    if (historyPage && typeSelect) {
      const filters = historyPage.querySelector('.history-filters');
      let chipRail = historyPage.querySelector('.mobile-history-chips');
      if (filters && !chipRail) {
        chipRail = document.createElement('div');
        chipRail.className = 'mobile-history-chips mobile-only-chrome';
        chipRail.setAttribute('role', 'group');
        chipRail.setAttribute('aria-label', '按复盘类型筛选');
        chipRail.innerHTML = HISTORY_CHIPS.map(([val, label]) =>
          `<button type="button" class="mobile-history-chip" data-mobile-history-type="${val}">${label}</button>`
        ).join('');
        chipRail.addEventListener('click', e => {
          const btn = e.target.closest('[data-mobile-history-type]');
          if (!btn) return;
          const val = btn.dataset.mobileHistoryType;
          if (typeSelect.value !== val) {
            typeSelect.value = val;
            typeSelect.dispatchEvent(new Event('input', { bubbles: true }));
            typeSelect.dispatchEvent(new Event('change', { bubbles: true }));
          }
          for (const b of chipRail.querySelectorAll('[data-mobile-history-type]')) {
            selectMobileButton(b, b.dataset.mobileHistoryType === val);
          }
        });
        filters.after(chipRail);
      }
      if (chipRail) {
        const curType = typeSelect.value || 'all';
        for (const b of chipRail.querySelectorAll('[data-mobile-history-type]')) {
          const on = b.dataset.mobileHistoryType === curType;
          selectMobileButton(b, on);
        }
      }
    }

    // G. Mobile Date-Marks 2-Tab Segmented Controller (纪念日清单 / 月历视图)
    const marksPage = document.querySelector('.date-marks-page');
    if (marksPage) {
      if (!marksPage.dataset.mobileMarksView) marksPage.dataset.mobileMarksView = 'list';
      const hero = marksPage.querySelector('.date-marks-hero');
      let seg = marksPage.querySelector('.mobile-marks-seg');
      if (hero && !seg) {
        seg = document.createElement('div');
        seg.className = 'mobile-ios-seg mobile-marks-seg mobile-only-chrome';
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', '纪念日视图');
        seg.innerHTML = `
          <button type="button" class="mobile-ios-seg-btn" data-mobile-marks-tab="list">纪念日清单</button>
          <button type="button" class="mobile-ios-seg-btn" data-mobile-marks-tab="calendar">月历视图</button>`;
        seg.addEventListener('click', e => {
          const btn = e.target.closest('[data-mobile-marks-tab]');
          if (!btn) return;
          marksPage.dataset.mobileMarksView = btn.dataset.mobileMarksTab;
          for (const b of seg.querySelectorAll('[data-mobile-marks-tab]')) {
            selectMobileButton(b, b === btn);
          }
        });
        hero.after(seg);
      }
      if (seg) {
        const curMarks = marksPage.dataset.mobileMarksView || 'list';
        for (const b of seg.querySelectorAll('[data-mobile-marks-tab]')) {
          const on = b.dataset.mobileMarksTab === curMarks;
          selectMobileButton(b, on);
        }
      }
    }

    // H. Mobile Review Sheet Top Quick-Save Pill (synced with #save-draft)
    const reviewFlow = document.querySelector('.daily-flow[data-mobile-chapters="true"]');
    if (reviewFlow) {
      const topHead = reviewFlow.querySelector('.daily-flow-head');
      const saveDraftBtn = reviewFlow.querySelector('#save-draft');
      const exitBtn = topHead?.querySelector('.daily-exit');
      if (topHead && exitBtn) {
        let topSave = topHead.querySelector('.mobile-review-top-save');
        if (!topSave) {
          topSave = document.createElement('button');
          topSave.type = 'button';
          topSave.className = 'mobile-review-top-save mobile-only-chrome';
          topSave.textContent = '保存草稿';
          topSave.addEventListener('click', () => {
            reviewFlow.querySelector('#save-draft')?.click();
          });
          exitBtn.before(topSave);
        }
        const canSave = Boolean(saveDraftBtn && !saveDraftBtn.hidden);
        if (topSave.hidden !== !canSave) topSave.hidden = !canSave;
        if (canSave && topSave.disabled !== saveDraftBtn.disabled) {
          topSave.disabled = saveDraftBtn.disabled;
        }
      }
    }
  };

  // 6. Observe #app & #modal-root renders to keep enhancements synchronized
  let syncing = false;
  const syncAll = () => {
    if (syncing) return;
    syncing = true;
    try {
      enhanceSurface();
      animateNavFlip();
      bindInteractiveReel();
      syncMobileAppShell();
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
