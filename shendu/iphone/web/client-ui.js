// The iPhone bundle imports this entry in place of the desktop UI entry.
// Keep the shared controls for forms, dialogs, calendars, menus and charts.
import * as ui from '../../public/ui/shadcn.js';
import {periodIndex, tintCard} from './card-palettes.js';
import {hasLocalAsset, resolveLocalAsset} from './local-assets.js';
export * from '../../public/ui/shadcn.js';

function prepareShell(shell) {
  const header = shell.querySelector('#site-header');
  if (header) {
    // The iPhone has its own account button. Retain the avatar and the
    // pending count, without mounting the hidden desktop dropdown or links.
    header.setAttribute('data-ui-native', '');
    header.querySelector('#account-menu')?.remove();
  }
  // Keep movable chapter controls out of React roots. The shell owns Back
  // during a review and must be able to remove it with the whole route.
  for (const part of shell.querySelectorAll('.daily-flow :is(#daily-intro, .daily-flow-footer, [data-daily-exit])')) {
    part.setAttribute('data-ui-native', '');
  }
  // Archive buttons and status text already use authored iPhone markup.
  // Do not mount a React root per badge/button or rescan the entire list
  // for each one. The shared app binds navigation to the original nodes.
  for (const grid of shell.querySelectorAll('.history-record-grid, .action-archive-grid')) {
    if (grid.querySelector('[data-open-record]')) grid.setAttribute('data-ui-native', '');
  }
}

// Hydrate built-in illustrations directly from the local iPhone offline pack
// when available; otherwise fall back to immutable versioned site URLs.
export function cacheIllustrations(html) {
  if (typeof html!=='string' || !html.includes('/assets/')) return html;
  return html.replace(/(<img\b[^<>]*?\bsrc=["'])(\/assets\/[\w./-]+\.(?:webp|png|jpg|svg))(?:\?[^"'<>]*)?(["'])/gi,
    (_, prefix, assetPath, quote) => prefix + (hasLocalAsset(assetPath) ? resolveLocalAsset(assetPath) : assetPath + '?v=iphone-1.2.1') + quote);
}

// The shared date renderer owns the calendar and the formatted count.
// Give only the number in “下次周年 · 还有 93 天” the card's accent.
function accentDayCounts(list) {
  for (const line of list.querySelectorAll('.date-mark-subline')) {
    if (line.childElementCount) continue;
    const parts = line.textContent.split(/(\d[\d,]*)(?=\s*天\s*$)/);
    if (parts.length !== 3) continue;
    const count = line.ownerDocument.createElement('b');
    count.textContent = parts[1];
    line.replaceChildren(parts[0], count, parts[2]);
  }
}

export function renderMarkup(container, html) {
  if (!container) return;
  html=cacheIllustrations(html);
  if (container.id === 'history-record-grid') {
    ui.disposeUi(container);
    container.innerHTML = html;
    container.toggleAttribute('data-ui-native', !!container.querySelector('[data-open-record]'));
    if (!container.hasAttribute('data-ui-native')) ui.enhanceUi(container);
    return;
  }
  if (container.matches('[data-date-contents], [data-finance-entries]')) {
    ui.disposeUi(container);
    container.innerHTML = html;
    if (container.hasAttribute('data-finance-entries')) {
      for (const card of container.querySelectorAll('.finance-day-card[data-finance-day-card]')) {
        tintCard(card, 'daily', periodIndex(card.dataset.financeDayCard));
      }
      const spread = container.querySelector('[data-finance-month-detail]');
      if (spread) {
        const month = periodIndex(spread.dataset.financeMonthDetail);
        spread.querySelectorAll('.finance-spread-day').forEach((card, i) => {
          // The annual renderer currently supplies only the generated month/day
          // stamp. Filtering out an earlier date must not recolour the others.
          const stamp = card.querySelector('.finance-spread-day-stamp');
          const date = card.dataset.financeDayCard || stamp?.querySelector('time[datetime]')?.dateTime ||
            stamp?.querySelector('strong')?.textContent;
          const day = Number(date?.match(/\d+/g)?.at(-1));
          tintCard(card, 'history', month + (day >= 1 && day <= 31 ? day : i + 1));
        });
      }
    }
    // Leave creation, retry and form controls outside the read-only lists
    // with their normal adapters. Row actions use the page's event handler.
    for (const list of container.querySelectorAll('.date-mark-list, .finance-day-detail-list, .finance-day-group')) {
      list.setAttribute('data-ui-native', '');
      if (list.classList.contains('date-mark-list')) accentDayCounts(list);
    }
    ui.enhanceUi(container);
    return;
  }
  if (container.id !== 'app') return ui.renderMarkup(container, html);

  // Keep the dock's hit targets connected when swapping sibling screens.
  // A second touch can already be down while the first route is rendering.
  const template = container.ownerDocument.createElement('template');
  template.innerHTML = html;
  const shell = template.content.firstElementChild;
  const previous = container.querySelector(':scope > .app-shell');
  const isShell = shell?.classList.contains('app-shell');
  if (isShell) prepareShell(shell);
  ui.disposeUi(container);
  if (isShell && previous && !shell.querySelector('.daily-flow')) {
    previous.replaceWith(template.content);
  } else {
    container.replaceChildren(template.content);
  }
  ui.enhanceUi(isShell ? shell : container);
}
