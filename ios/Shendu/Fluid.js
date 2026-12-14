// Installed by the iPhone client only for main-frame loads in smooth mode.
(() => {
  if (window !== window.top) return;
  const restore = 'shendu:restore-effects';
  const cancelInstall = () => document.removeEventListener('DOMContentLoaded', install);

  function install() {
    window.removeEventListener(restore, cancelInstall);
    if (!document.querySelector('body.sd-surface > #app') || document.getElementById('shendu-fluid')) return;

    // Disable repeated blur on cards and controls. Both modes use the same
    // translucent fills, independent modal backdrop and accessibility fallbacks.
    const style = document.createElement('style');
    style.id = 'shendu-fluid';
    style.media = 'screen';
    style.textContent = `
      html:root {
        --glass-noise: none;
        --glass-blur: none;
        --glass-blur-soft: none;
        --glass-blur-heavy: none;
        /* Match the page's 20% field under the status icons without a live filter. */
        --m-status-surface: linear-gradient(var(--m-status-base, #fffc), var(--m-status-base, #fffc)), var(--m-field);
        --m-glass-blur: none;
        --m-glass-blur-well: none;
        --m-glass-blur-heavy: none;
      }
      body.sd-surface::before {
        filter: none;
        animation: none;
        will-change: auto;
      }
      #app .history-archive-visual,
      #app :is(.history-hero-art, .finance-hero-art, .date-marks-hero-art, .workspace-hero-art) {
        animation: none !important;
      }
      #app :is(.finance-day-card, .finance-day-detail) {
        -webkit-backdrop-filter: none !important;
        backdrop-filter: none !important;
      }
    `;
    document.head.append(style);

    window.addEventListener(restore, () => style.remove(), { once: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', install, { once: true });
    window.addEventListener(restore, cancelInstall, { once: true });
  } else {
    install();
  }
})();
