// Installed by the iPhone client only for main-frame loads in smooth mode.
(() => {
  if (window !== window.top) return;
  const restore = 'shendu:restore-effects';
  const cancelInstall = () => document.removeEventListener('DOMContentLoaded', install);

  function install() {
    window.removeEventListener(restore, cancelInstall);
    const app = document.querySelector('body.sd-surface > #app');
    if (!app || document.getElementById('shendu-fluid')) return;

    // Keep the site's palette, gradient fields, rims and opacity setting.
    // A denser white tint keeps the floating controls readable without blur.
    const style = document.createElement('style');
    style.id = 'shendu-fluid';
    style.media = 'screen';
    style.textContent = `
      :root {
        --glass-noise: none;
        --glass-blur: none;
        --glass-blur-soft: none;
        --glass-blur-heavy: none;
      }
      body.sd-surface::before {
        filter: none;
        animation: none;
        will-change: auto;
      }
      #app [data-sd-reveal], #app .history-archive-visual,
      #app :is(.history-hero-art, .finance-hero-art, .date-marks-hero-art, .workspace-hero-art) {
        animation: none !important;
      }
      #app [data-glass-interactive]::after { display: none !important; }
      #app .daily-flow[data-review-transition] :is(.daily-editor-content, .daily-intro-copy) {
        filter: none !important;
        will-change: auto;
      }
      #site-header, #app :is(.overview-type-mark, .finance-day-card, .finance-day-detail),
      #modal-root .sd-dialog-overlay.modal-backdrop, #modal-root .sd-dialog.modal:not(.opening-reminder),
      #modal-root :is(#discard-change, .modal-close) {
        -webkit-backdrop-filter: none !important;
        backdrop-filter: none !important;
      }
      #modal-root .sd-dialog.modal { transition-property: opacity, transform, translate; }
      @media (max-width: 760px) {
        :root {
          --m-glass-blur: none;
          --m-glass-blur-well: none;
          --m-glass-blur-heavy: none;
          --m-overlay-blur: none;
          --m-glass-elevated: linear-gradient(#ffffffef, #ffffffdf), var(--m-sheen), var(--glass-bg-strong);
        }
      }
      @media (min-width: 761px) {
        #site-header { background: linear-gradient(#fffffffa, #f6fafeeb) !important; }
        #modal-root .sd-dialog.modal:not(.opening-reminder), .sd-menu {
          background-color: #fbfdfff5 !important;
        }
      }
    `;
    document.head.append(style);

    // A chapter change awaits both Web Animations, including the hidden art.
    // Finish them instead of cancelling so the site still validates ownership,
    // restores inert state, changes the chapter and moves focus itself.
    const observer = new MutationObserver(records => {
      for (const { target } of records) {
        if (!target.matches('.daily-flow[data-review-transition]')) continue;
        for (const node of target.querySelectorAll('.daily-editor-content, .daily-intro-copy, .daily-scene-art')) {
          for (const animation of node.getAnimations()) {
            if (animation.animationName || animation.transitionProperty || !animation.playbackRate) continue;
            const effect = animation.effect;
            if (effect?.getTiming().iterations !== 1) continue;
            const frames = effect.getKeyframes();
            if (frames.length === 2 && frames.every(f => 'opacity' in f && 'translate' in f && 'scale' in f)) {
              animation.finish();
            }
          }
        }
      }
    });
    observer.observe(app, { subtree: true, attributeFilter: ['data-review-transition'] });
    window.addEventListener(restore, () => {
      observer.disconnect();
      style.remove();
    }, { once: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', install, { once: true });
    window.addEventListener(restore, cancelInstall, { once: true });
  } else {
    install();
  }
})();
