import {resolveLocalAsset} from './local-assets.js';

const tabs = [
  ['overview', '概览', '<rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2.2"/><rect x="13" y="3.5" width="7.5" height="7.5" rx="2.2"/><rect x="3.5" y="13" width="7.5" height="7.5" rx="2.2"/><rect x="13" y="13" width="7.5" height="7.5" rx="2.2"/>'],
  ['finance', '收支', '<rect x="3" y="5.5" width="18" height="13.5" rx="3"/><path d="M3 10h18"/><circle cx="16.5" cy="14.5" r="1.25" fill="currentColor" stroke="none"/>'],
  ['actions', '验证', '<path d="M12 3.2 4.5 6.6v4.9c0 4.8 3.2 8.1 7.5 9.3 4.3-1.2 7.5-4.5 7.5-9.3V6.6L12 3.2Z"/><path d="m8.8 12.1 2.2 2.2 4.3-4.4"/>'],
  ['history', '历史', '<path d="M5.5 4.2h11.2a2.3 2.3 0 0 1 2.3 2.3v13.3l-3.4-2-3.4 2-3.3-2-3.4 2V6.5a2.3 2.3 0 0 1 2.3-2.3Z"/><path d="M8.5 9h7M8.5 12.6h4.8"/>'],
  ['date-marks', '纪念日', '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M8 3.2v3.3M16 3.2v3.3M3.5 9.6h17"/><path d="m12 12.3 1.1 2.2 2.4.35-1.75 1.7.42 2.4L12 17.8l-2.17 1.15.42-2.4-1.75-1.7 2.4-.35L12 12.3Z"/>']
];
const workspace = [['settings', '偏好设置'], ['backup', '数据备份'], ['users', '账户安全']];
const historyTypes = [
  ['all', '全部'], ['daily', '每日'], ['weekly', '每周'], ['monthly', '每月'],
  ['quarterly', '90 天'], ['yearly', '年度'], ['decision', '决策']
];

// Native click covers touch, keyboard and assistive activation. Keep the
// destination in the closure while the app's departure guard is pending.
function button(parent, className, action) {
  const node = parent.ownerDocument.createElement('button');
  node.type = 'button';
  node.className = className;
  node.addEventListener('click', () => {
    const app = node.closest('#app');
    if (app?.isConnected && !app.inert && !node.disabled && !node.closest('[inert]')) action();
  });
  return node;
}

function iconButton(parent, className, label, icon, action) {
  const node = button(parent, className + ' mobile-only-chrome', action);
  node.setAttribute('aria-label', label);
  node.innerHTML = `<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>`;
  return node;
}

function createDock(app, navigate) {
  const doc = app.ownerDocument;
  const bar = doc.createElement('nav');
  bar.className = 'mobile-ios-tabbar mobile-only-chrome';
  bar.setAttribute('aria-label', '底部主导航');
  const track = doc.createElement('div');
  track.className = 'mobile-ios-tabbar-track';
  for (const [key, label, icon] of tabs) {
    const tab = button(app, 'mobile-ios-tab', () => navigate(key));
    tab.dataset.mobileTab = key;
    tab.innerHTML = `<span class="mobile-ios-tab-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>
      ${key === 'actions' ? '<em class="mobile-ios-tab-badge" data-mobile-tab-badge hidden></em>' : ''}
      </span><span class="mobile-ios-tab-label">${label}</span>`;
    track.append(tab);
  }
  bar.append(track);
  // Keep the bar inside the application's existing modal and teardown boundary.
  app.append(bar);
  return bar;
}

function syncDock(bar, shell, route, navigate) {
  bar.dataset.activeRoute = route === 'finance-annual' ? 'finance' : route;
  for (const tab of bar.querySelectorAll('[data-mobile-tab]')) {
    const active = tab.dataset.mobileTab === bar.dataset.activeRoute;
    tab.classList.toggle('is-active', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  const header = shell.querySelector('#site-header');
  const host = header?.querySelector('.header-actions');
  if (host) {
    const profile = button(host, 'mobile-top-space-btn mobile-only-chrome', () => navigate('settings'));
    profile.setAttribute('aria-label', '我的空间与设置');
    profile.innerHTML = '<span class="mobile-top-space-avatar" aria-hidden="true"></span>';
    profile.firstElementChild.textContent = header.querySelector('.header-avatar')?.textContent.trim() || '我';
    if (workspace.some(([key]) => key === route) || ['stage-settings', 'activity', 'guide'].includes(route)) {
      profile.classList.add('is-active');
    }
    host.append(profile);
  }
}

// Segments switch already mounted views. Only the owner of the selected
// value updates the pressed state, so a cancelled departure keeps its tab.
function group(page, className, label, field, options, choose) {
  const el = page.ownerDocument.createElement('div');
  const chips = className === 'mobile-history-chips';
  el.className = className + ' mobile-only-chrome' + (chips ? '' : ' mobile-ios-seg');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', label);
  for (const [key, text] of options) {
    const item = button(el, chips ? 'mobile-history-chip' : 'mobile-ios-seg-btn', () => choose(key));
    item.dataset[field] = key;
    item.textContent = text;
    el.append(item);
  }
  function select(value) {
    for (const item of el.children) {
      const active = item.dataset[field] === value;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', String(active));
    }
  }
  return {el, select};
}

function mountWorkspace(page, route, navigate, mountCache) {
  if (!workspace.some(([key]) => route === key)) return;
  const hero = page.querySelector('.workspace-hero');
  const menu = page.querySelector('.workspace-settings-menu');
  if (route === 'settings' && menu) {
    const link = page.ownerDocument.createElement('a');
    link.className = 'settings-menu-item iphone-settings';
    link.href = '/.shendu/iphone-settings';
    link.innerHTML = `<span class="workspace-setting-copy"><strong>服务器与显示设置</strong>
      <small>连接地址、离线资源包与流畅模式</small><span class="workspace-setting-enter" aria-hidden="true"></span></span>
      <span class="workspace-art workspace-setting-art" aria-hidden="true"><span class="workspace-art-paper"></span>
        <img src="${resolveLocalAsset('/assets/workspace/settings.webp')}" alt="" width="800" height="800" draggable="false"></span>`;
    menu.prepend(link);
    mountCache?.(link);
  }
  const tabs = group(page, 'mobile-workspace-tabs', '我的空间', 'mobileWsNav', workspace, navigate);
  tabs.select(route);
  if (hero) {
    hero.append(iconButton(page, 'mobile-workspace-close', '返回概览',
      '<path d="m6 6 12 12M18 6 6 18"/>', () => navigate('overview')));
    hero.after(tabs.el);
  } else page.prepend(tabs.el);
}

function mountFinance(page) {
  const disclosure = (name, label, icon, open = false) => {
    const toggle = iconButton(page, name, label, icon, () => {
      toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
    });
    toggle.setAttribute('aria-expanded', String(open));
    return toggle;
  };
  page.querySelector('.finance-hero-actions')?.before(disclosure('mobile-fin-tools-toggle', '账本工具',
    '<path stroke-width="3.5" d="M5 12h.01M12 12h.01M19 12h.01"/>'));
  const filters = page.querySelector('.finance-filters');
  if (filters) {
    const active = filters.querySelector('[name="kind"]')?.value || filters.querySelector('[name="deleted"]')?.checked;
    filters.append(disclosure('mobile-fin-filter-toggle', '筛选账目',
      '<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
      Boolean(active)));
  }
  const studio = page.querySelector('.finance-studio');
  if (!studio) return;
  const segments = group(page, 'mobile-fin-seg', '财务视图切换', 'mobileFinTab',
    [['ledger', '账目明细'], ['write', '记一笔'], ['charts', '分类图表']], key => {
      show(key);
      if (key === 'write') page.querySelector('[data-finance-create] textarea')?.focus();
    });
  function show(key) {
    page.dataset.mobileFinView = key;
    segments.select(key);
  }
  (studio.querySelector('.finance-summary') || studio).after(segments.el);
  show(page.dataset.mobileFinView || 'ledger');
  // Reveal the entry before the enclosing finance controller focuses it.
  page.addEventListener('click', event => {
    if (event.target.closest('[data-focus-entry]')) show('write');
  });
}

function mountActions(page) {
  const hero = page.querySelector('.actions-hero');
  if (!hero) return;
  const segments = group(page, 'mobile-actions-seg', '行动状态', 'mobileActionsTab',
    [['pending', '等待验证'], ['verified', '已经验证']], show);
  function show(key) {
    page.dataset.mobileActionsView = key;
    segments.select(key);
  }
  const counts = page.querySelectorAll('.archive-section-count strong');
  for (const [index, name] of ['pCount', 'vCount'].entries()) {
    const count = page.ownerDocument.createElement('em');
    count.dataset[name] = '';
    count.textContent = counts[index]?.textContent.trim() || '0';
    segments.el.children[index].append(count);
  }
  hero.after(segments.el);
  show(page.dataset.mobileActionsView || 'pending');
}

function mountHistory(page) {
  const filters = page.querySelector('.history-filters');
  const type = filters?.querySelector('#history-type');
  if (!type) return;
  const {Event} = page.ownerDocument.defaultView;
  const chips = group(page, 'mobile-history-chips', '按复盘类型筛选', 'mobileHistoryType', historyTypes, value => {
    if (type.disabled || type.value === value) return;
    type.value = value;
    type.dispatchEvent(new Event('input', {bubbles: true}));
    type.dispatchEvent(new Event('change', {bubbles: true}));
  });
  const sync = () => chips.select(type.value || 'all');
  type.addEventListener('change', sync);
  filters.after(chips.el);
  sync();
}

function mountDateMarks(page) {
  const hero = page.querySelector('.date-marks-hero');
  if (!hero) return;
  const segments = group(page, 'mobile-marks-seg', '纪念日视图', 'mobileMarksTab',
    [['list', '纪念日清单'], ['calendar', '月历视图']], show);
  function show(key) {
    page.dataset.mobileMarksView = key;
    segments.select(key);
  }
  hero.after(segments.el);
  show(page.dataset.mobileMarksView || 'list');
}

function observeBadge(shell, bar) {
  const count = shell.querySelector('[data-header-action-count]');
  const badge = bar.querySelector('[data-mobile-tab-badge]');
  if (!count) {
    badge.hidden = true;
    badge.textContent = '';
    return;
  }
  function update() {
    const pending = count.textContent.trim();
    badge.hidden = !(Number(pending) > 0);
    badge.textContent = badge.hidden ? '' : pending;
  }
  update();
  const observer = new shell.ownerDocument.defaultView.MutationObserver(update);
  observer.observe(count, {childList: true, characterData: true, subtree: true});
  return observer;
}

function observePage(shell, route, navigate, mountCache) {
  // The finance and date workspaces can receive their page after the shell.
  const host = shell.querySelector('#finance-workspace, #date-marks-workspace');
  const observer = host && new shell.ownerDocument.defaultView.MutationObserver(update);
  let mounted, status;
  function updateStatus() {
    // The shared ledger reuses this live region for progress, sync, errors
    // and the static desktop instructions. Leave all operational messages intact.
    status.hidden = !status.classList.contains('is-error') &&
      /(?:上方总计与月度图表按整月计算|点击月份展开当月收支明细)。$/.test(status.textContent);
  }
  function update(changes) {
    if (status && changes?.every(change => change.target === status)) return updateStatus();
    const page = (host || shell).querySelector('.workspace-page, .finance-page, .actions-page, .history-page, .date-marks-page');
    if (page && page === mounted) return;
    mounted = page;
    // Only watch direct replacements and the one paragraph written by status().
    // Never observe the transaction list, form fields or calendar subtree.
    if (observer) {
      observer.disconnect();
      observer.observe(host, {childList: true});
      status = page?.querySelector('.finance-ledger [data-finance-status]');
      if (status) {
        updateStatus();
        observer.observe(status, {childList: true});
      }
    }
    if (!page) return;
    if (page.matches('.date-marks-page')) mountDateMarks(page);
    else if (page.matches('.finance-page:not(.finance-annual-page)')) mountFinance(page);
    else if (page.matches('.actions-page')) mountActions(page);
    else if (page.matches('.history-page')) mountHistory(page);
    else if (page.matches('.workspace-page')) mountWorkspace(page, route, navigate, mountCache);
  }
  update();
  return observer;
}

export function installShell({navigate, getRoute, mountCache}, doc = document) {
  const app = doc.getElementById('app');
  const root = new doc.defaultView.MutationObserver(mount);
  let owner, bar, pageObserver, badgeObserver, previousRoute;
  function mount() {
    const shell = app.querySelector(':scope > .app-shell');
    if (shell === owner) return;
    owner = shell;
    // Disconnect while inserting/removing the dock beside the page shell.
    root.disconnect();
    pageObserver?.disconnect();
    badgeObserver?.disconnect();
    pageObserver = badgeObserver = null;
    if (shell && !shell.classList.contains('daily-immersive') && !shell.querySelector('.daily-flow')) {
      const route = getRoute();
      // A different page starts at the top. The review navigator restores
      // the exact saved list position on its own next animation frame.
      if (previousRoute !== route) doc.scrollingElement?.scrollTo({top: 0, behavior: 'instant'});
      previousRoute = route;
      if (bar?.parentNode !== app) bar = createDock(app, navigate);
      syncDock(bar, shell, route, navigate);
      badgeObserver = observeBadge(shell, bar);
      pageObserver = observePage(shell, route, navigate, mountCache);
    } else {
      bar?.remove();
      bar = previousRoute = undefined;
    }
    root.observe(app, {childList: true});
  }
  mount();
}
