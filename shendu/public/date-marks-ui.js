import {DATE_MARK_AVATAR_GROUPS, DATE_MARK_AVATARS, dateMarkAvatar, dateMarksToday, dateMarkDetails, sortDateMarks, formatMarkDate, upcomingDateMarks} from './date-marks-domain.js?v=1.1.18-audit1';

const API = '/api/date-marks';
const UPCOMING_PREVIEW_LIMIT = 5;
const UPCOMING_WINDOW_DAYS = 30;
const KINDS = {
  anniversary: {label: '纪念日', dateLabel: '起始日期', placeholder: '例如 我们的相识日', empty: '留下相识、结婚或其他重要日子。'},
  birthday: {label: '生日', dateLabel: '出生日期', placeholder: '例如 妈妈的生日', empty: '记下家人、朋友或自己的生日。'},
  countdown: {label: '倒计时', dateLabel: '目标日期', placeholder: '例如 假期出发', empty: '查看距考试、旅行或交付还有几天。'},
};
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const number = new Intl.NumberFormat('zh-CN');
const dated = date => `<time datetime="${esc(date)}">${esc(formatMarkDate(date))}</time>`;
const calendarOf = entry => entry.calendar === 'lunar' ? 'lunar' : 'solar';
const marksMatch = (left, right) => !!left && !!right && calendarOf(left) === calendarOf(right) &&
  (left.relation || '') === (right.relation || '') &&
  dateMarkAvatar(left) === dateMarkAvatar(right) &&
  ['id', 'kind', 'title', 'date', 'note'].every(key => left[key] === right[key]);

function originalDate(entry, lunarDates) {
  if (entry.kind === 'countdown') {
    const lunar = lunarDates?.fromSolar?.(entry.date);
    const lunarText = lunar ? ` · 农历${lunarDates.format(lunar.month, lunar.day)}` : '';
    return `<span>目标日期</span> ${dated(entry.date)}${lunarText ? `<small class="date-mark-lunar-sub">${esc(lunarText)}</small>` : ''}`;
  }
  if (calendarOf(entry) === 'solar') {
    const lunar = lunarDates?.fromSolar?.(entry.date);
    const lunarText = lunar ? ` · 农历${lunarDates.format(lunar.month, lunar.day)}` : '';
    return `<span>公历</span> ${dated(entry.date)}${lunarText ? `<small class="date-mark-lunar-sub">${esc(lunarText)}</small>` : ''}`;
  }
  const {year, month, day} = lunarDates.fromSolar(entry.date);
  return `<span>农历</span> <time datetime="${esc(entry.date)}">${year}年${esc(lunarDates.format(month, day))}</time>`;
}

const PALETTE_COUNT = 10;
const avatarSrc = avatar => `/assets/date-marks/avatars/${avatar}.webp?v=1.0.0-date-art1`;

function bindAvatarPicker(form, draft, render) {
  const selected = form.elements.namedItem('avatar');
  selected.value = dateMarkAvatar(draft);
  let pinned = draft.avatarPinned ?? Boolean(draft.avatar);
  let group = draft.avatarGroup || Object.keys(DATE_MARK_AVATAR_GROUPS).find(key => Object.hasOwn(DATE_MARK_AVATAR_GROUPS[key], selected.value));
  const filters = form.querySelectorAll('[data-avatar-group]');
  const grid = form.querySelector('.date-mark-avatar-options');
  const summary = form.querySelector('[data-avatar-current]');
  function showGroup(nextGroup) {
    group = nextGroup;
    for (const button of filters) button.setAttribute('aria-pressed', String(button.dataset.avatarGroup === group));
    summary.textContent = `已选 · ${DATE_MARK_AVATARS[selected.value]}`;
    render(grid, Object.entries(DATE_MARK_AVATAR_GROUPS[group]).map(([id, label]) => `
      <label class="date-mark-avatar-option" title="${label}">
        <input type="radio" name="avatarChoice" value="${id}" aria-label="${label}"${id === selected.value ? ' checked' : ''}>
        <img src="${avatarSrc(id)}" alt="" width="48" height="48" draggable="false">
      </label>`).join(''));
  }
  for (const button of filters) button.addEventListener('click', () => {
    if (button.dataset.avatarGroup !== group) showGroup(button.dataset.avatarGroup);
  });
  function selectAvatar(event) {
    const input = event.target;
    if (!input.matches('input[name="avatarChoice"]:checked')) return;
    pinned = true;
    selected.value = input.value;
    summary.textContent = `已选 · ${DATE_MARK_AVATARS[selected.value]}`;
  }
  // A click on the suggested, already-checked radio also makes it an explicit choice.
  grid.addEventListener('click', selectAvatar);
  grid.addEventListener('change', selectAvatar);
  showGroup(group);
  return {
    setKind(kind) {
      if (!pinned) selected.value = dateMarkAvatar({kind, id: draft.id});
      showGroup(kind);
    },
    draftState: () => ({avatarGroup: group, avatarPinned: pinned}),
  };
}
const EDIT_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const DELETE_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>';

function markCard(entry, today, lunarDates, cardIndex = 0) {
  const {days, nextDate, untilNext} = dateMarkDetails(entry, today, lunarDates);
  const recurring = entry.kind !== 'countdown';
  const birthday = entry.kind === 'birthday';
  const value = birthday ? untilNext : days;
  const upcoming = birthday || (recurring ? days < 0 : days > 0);
  const headline = value === 0 ? '日程状态' : upcoming ? '还有' : recurring ? '已经' : '已过去';
  const metric = value === null ? '' : value === 0
    ? `<span class="date-mark-period">${headline}</span><span class="date-mark-metric-pill"><strong class="date-mark-today-value">今天</strong></span>`
    : `<span class="date-mark-period">${headline}</span><span class="date-mark-metric-pill"><strong>${number.format(Math.abs(value))}<small>天</small></strong></span>`;
  const isToday = recurring ? untilNext === 0 : days === 0;
  const meta = KINDS[entry.kind];
  const showNext = recurring && nextDate && (days < 0 || calendarOf(entry) === 'lunar' || nextDate !== entry.date);
  const nextLabel = birthday ? '生日' : days <= 0 ? '纪念日' : '周年';
  const index = Math.max(0, Number(cardIndex) || 0);
  const palette = index % PALETTE_COUNT;
  const avatar = dateMarkAvatar(entry);
  const relation = (entry.relation || '').trim();
  const focusPrimary = showNext
    ? `<span class="date-mark-next">${dated(nextDate)}</span>`
    : `<span>${days === 0 ? '就是今天' : days > 0 ? '正在倒数中' : '已越过目标日'}</span>`;
  const focusSub = showNext
    ? `${untilNext === 0 ? '今日' : '下次'}${nextLabel}${untilNext > 0 && !birthday && days > 0 ? ` · 还有 ${number.format(untilNext)} 天` : ''}`
    : days >= 0 ? '按公历按日追踪提醒' : `原定于 ${esc(formatMarkDate(entry.date))}`;
  return `<li class="date-mark-item">
    <article class="card date-mark-card${isToday ? ' is-today' : ''}" data-palette="${palette}">
      <header class="date-mark-hero-wrap">
        <div class="date-mark-cover">
          <div class="date-mark-cover-bar">
            ${relation ? `<span class="date-mark-pill"><i aria-hidden="true"></i>${esc(relation)}</span>` : ''}
          </div>
          <h3>${esc(entry.title)}</h3>
        </div>
        <div class="date-mark-subbar">
          <div class="date-mark-stamp"><img src="${avatarSrc(avatar)}" alt="${DATE_MARK_AVATARS[avatar]}" width="256" height="256" draggable="false"></div>
          <p class="date-mark-date">${originalDate(entry, lunarDates)}</p>
        </div>
      </header>
      <div class="date-mark-body">
        <div class="date-mark-summary">
          <div class="date-mark-focus-col">
            <div class="date-mark-focus"><span class="date-mark-dot" aria-hidden="true"></span>${focusPrimary}</div>
            <p class="date-mark-subline">${focusSub}</p>
          </div>
          ${metric ? `<div class="date-mark-metric">${metric}</div>` : ''}
        </div>
        ${entry.note ? `<p class="date-mark-note">${esc(entry.note)}</p>` : ''}
      </div>
      <footer class="date-mark-actions">
        <button class="date-card-action is-edit" type="button" data-date-action="edit" data-mark-id="${esc(entry.id)}" aria-label="编辑「${esc(entry.title)}」">${EDIT_ICON}<span>编辑</span></button>
        <button class="date-card-action is-delete" type="button" data-date-action="delete" data-mark-id="${esc(entry.id)}" aria-label="删除「${esc(entry.title)}」">${DELETE_ICON}<span>删除</span></button>
      </footer>
    </article>
  </li>`;
}

function markSection(kind, entries, today, lunarDates, offset = 0) {
  const meta = KINDS[kind];
  return `<section class="date-mark-section is-${kind}" id="date-section-${kind}" data-kind-panel="${kind}" aria-labelledby="date-section-title-${kind}">
    <header class="date-section-head">
      <div class="date-section-title-row">
        <h2 class="date-section-title" id="date-section-title-${kind}">${esc(meta.label)}</h2>
        <span class="date-section-count">${entries.length} 项</span>
      </div>
      <button class="btn btn-ghost date-section-add" type="button" data-date-action="create" data-mark-kind="${kind}"><span aria-hidden="true">＋</span>添加${esc(meta.label)}</button>
    </header>
    ${entries.length ? `<ol class="date-mark-list" role="list">${entries.map((entry, idx) => markCard(entry, today, lunarDates, offset + idx)).join('')}</ol>` : `<p class="date-mark-empty">${meta.empty}</p>`}
  </section>`;
}

function upcomingSection(entries, expanded) {
  const row = ({entry, date, days}, index) => `
    <li class="date-marks-upcoming-row kind-${esc(entry.kind)}${days === 0 ? ' is-today-row' : ''}${index === 0 ? ' is-nearest' : ''}">
      <time class="date-upcoming-stamp" datetime="${esc(date)}" aria-hidden="true"><span>${Number(date.slice(5, 7))}月</span><b>${esc(date.slice(8, 10))}</b></time>
      <div class="date-marks-upcoming-copy">
        <strong class="date-marks-upcoming-title">${esc(entry.title)}</strong>
        <span class="date-marks-upcoming-meta"><span class="date-marks-upcoming-kind">${calendarOf(entry) === 'lunar' ? '农历' : ''}${KINDS[entry.kind].label}</span><span class="date-marks-upcoming-sep" aria-hidden="true">·</span>${dated(date)}</span>
      </div>
      <span class="date-marks-upcoming-days${days === 0 ? ' is-today' : ''}">${days === 0 ? '今天' : `还有 <strong>${number.format(days)}</strong> 天`}</span>
    </li>`;
  const preview = entries.slice(0, UPCOMING_PREVIEW_LIMIT);
  const remaining = entries.slice(UPCOMING_PREVIEW_LIMIT);
  return `<section class="date-marks-upcoming" aria-labelledby="date-marks-upcoming-title">
    <header class="date-mark-section-head"><h2 id="date-marks-upcoming-title">接下来 ${UPCOMING_WINDOW_DAYS} 天</h2></header>
    ${preview.length ? `<ol class="date-marks-upcoming-list" role="list">${preview.map(row).join('')}</ol>` :
      `<p class="date-marks-upcoming-empty">${UPCOMING_WINDOW_DAYS} 天内暂无安排。</p>`}
    ${remaining.length ? `<details class="date-marks-upcoming-more"${expanded ? ' open' : ''}>
      <summary data-date-action="toggle-upcoming">查看其余 ${remaining.length} 项</summary>
      <ol class="date-marks-upcoming-list" role="list" start="${UPCOMING_PREVIEW_LIMIT + 1}">${remaining.map((item, index) => row(item, UPCOMING_PREVIEW_LIMIT + index)).join('')}</ol>
    </details>` : ''}
  </section>`;
}

export function mountDateMarksPage(container, {request, render, openModal, closeModal, toast, writeTask, lunarDates, showCalendar, showSolarPicker, reviewRecords = [], isCurrent = () => true}) {
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  let active = true;
  let today = dateMarksToday();
  let snapshot = null;
  let resume = null;
  let loading = false;
  let midnight;
  let dialog = null;
  let calendar = null;
  const current = () => active && container.isConnected && isCurrent();

  render(container, `<section class="workspace-page date-marks-page" aria-labelledby="date-marks-title">
    <header class="history-hero date-marks-hero">
      <div class="history-hero-copy date-marks-hero-copy">
        <p class="date-marks-today"><span>今天</span> <time datetime="${esc(today)}">${esc(formatMarkDate(today))}</time></p>
        <h1 id="date-marks-title">纪念日</h1>
        <p class="history-hero-note">把纪念日、生日与目标倒计时一并展开陈列，支持公历与农历按年循环提醒。</p>
      </div>
      <div class="date-marks-hero-actions">
        <button class="btn btn-primary date-marks-create" type="button" data-date-action="create" data-mark-kind="countdown" disabled><span aria-hidden="true">＋</span>新建日期</button>
      </div>
      <div class="history-hero-art date-marks-hero-art" aria-hidden="true">
        <span class="history-hero-orbit"></span>
        <img src="/assets/date-marks/calendar.webp?v=1.0.0-morandi2" alt="" width="760" height="570" draggable="false">
      </div>
    </header>
    <div class="date-marks-resume" data-date-resume></div>
    <div class="date-marks-dashboard" hidden>
      <div data-date-calendar></div>
      <div class="date-marks-sidebar">
        <div data-date-agenda></div>
        <div data-date-upcoming></div>
      </div>
    </div>
    <div data-date-contents></div>
  </section>`);

  const contents = container.querySelector('[data-date-contents]');
  const dashboard = container.querySelector('.date-marks-dashboard');
  const calendarHost = container.querySelector('[data-date-calendar]');
  const agendaHost = container.querySelector('[data-date-agenda]');
  const upcomingHost = container.querySelector('[data-date-upcoming]');
  const create = container.querySelector('.date-marks-create');
  const headerDate = container.querySelector('.date-marks-today time');

  function showEntries() {
    if (!snapshot || !current()) return;
    const entries = sortDateMarks(snapshot.entries, today, lunarDates);
    const upcoming = upcomingDateMarks(snapshot.entries, today, lunarDates)
      .filter(({days}) => days <= UPCOMING_WINDOW_DAYS);
    const expanded = upcomingHost.querySelector('.date-marks-upcoming-more')?.open;
    create.disabled = false;
    calendar = showCalendar?.(calendarHost, {agendaHost, today, entries: snapshot.entries, reviewRecords, lunarDates, isCurrent: current, onCreate: date => createDate('countdown', date)});
    render(upcomingHost, upcomingSection(upcoming, expanded));
    const groups = Object.keys(KINDS).map(kind => [kind, entries.filter(entry => entry.kind === kind)]);
    let cardOffset = 0;
    const sectionsHtml = groups.map(([kind, items]) => {
      const html = markSection(kind, items, today, lunarDates, cardOffset);
      cardOffset += items.length;
      return html;
    }).join('');
    render(contents, `<section class="date-marks-register" aria-labelledby="date-register-title">
      <header class="date-register-head">
        <h2 id="date-register-title">光阴纪事</h2>
        <p class="date-register-tags" aria-label="全部日期统计">共 ${entries.length} 项 · 纪念日 ${groups[0][1].length} · 生日 ${groups[1][1].length} · 倒计时 ${groups[2][1].length}</p>
      </header>
      <div class="date-marks-showcase-groups">
        ${sectionsHtml}
      </div>
    </section>`);
    dashboard.hidden = false;
  }

  function showResume(operation = null) {
    resume = operation;
    render(container.querySelector('[data-date-resume]'), operation ? '<p>还有一项日期操作待完成。</p><button class="btn btn-ghost" type="button" data-date-action="resume">继续填写</button>' : '');
  }

  async function load() {
    if (loading || !current()) return;
    loading = true;
    render(contents, '<div class="date-marks-state" role="status"><span class="skeleton date-marks-skeleton" aria-hidden="true"></span>正在读取日期…</div>');
    try {
      const data = await request(API, {}, current);
      if (!current()) return;
      snapshot = data;
      showEntries();
    } catch {
      if (!current()) return;
      render(contents, '<div class="date-marks-state"><p role="status">暂时无法读取日期。</p><button class="btn btn-ghost" type="button" data-date-action="retry">重试</button></div>');
    } finally {
      loading = false;
    }
  }

  function syncToday() {
    if (!current()) return;
    win.clearTimeout(midnight);
    const next = dateMarksToday();
    if (next !== today) {
      today = next;
      headerDate.dateTime = today;
      headerDate.textContent = formatMarkDate(today);
      const focused = doc.activeElement;
      showEntries();
      if (focused?.matches('[data-date-action]') && !focused.isConnected) {
        const replacement = [...container.querySelectorAll('[data-date-action]')].find(button =>
          ['dateAction', 'markId', 'markKind'].every(key => button.dataset[key] === focused.dataset[key]));
        (replacement || create).focus({preventScroll: true});
      }
    }
    const nextTick = Date.parse(`${today}T00:00:00+08:00`) + 86400000;
    midnight = win.setTimeout(syncToday, Math.max(100, nextTick - Date.now() + 100));
  }

  function finishSave(data, message, id) {
    snapshot = data;
    closeModal();
    showEntries();
    toast(message);
    const edit = [...container.querySelectorAll('[data-date-action="edit"]')].find(button => button.dataset.markId === id);
    (edit || create).focus({preventScroll: true});
  }

  function bindOperation(form, {submitted, latest, reauth, needsRefresh, hasUnsavedChanges = () => false}) {
    const task = writeTask(form);
    let pending = false;
    dialog = {form, task, hasUnsavedChanges: () => !pending && hasUnsavedChanges()};
    const ownsDialog = () => current() && task.current();
    const error = form.querySelector('[data-date-error]');
    const refresh = form.querySelector('[data-date-refresh]');
    const save = form.querySelector('button[type="submit"]');
    let revision = snapshot.revision;
    let conflict = false;
    function begin() {
      if (!task.begin()) return false;
      pending = true;
      return true;
    }
    function finish() {
      task.finish();
      pending = false;
    }
    function warn(message, stale = false) {
      conflict = stale;
      error.textContent = message;
      refresh.hidden = !stale;
      save.disabled = stale;
    }
    function showConflict() {
      warn('日期列表已经更新。载入最新列表后，可以继续核对并提交。', true);
    }
    if (needsRefresh) showConflict();
    function preserveAfterReauth(failure) {
      if (current() && dialog.form === form && failure.status === 401 && doc.querySelector('#modal-root #reauth-form')) {
        showResume({action: reauth(), dirty: hasUnsavedChanges(), revision, conflict});
      }
    }
    refresh.addEventListener('click', async () => {
      if (!ownsDialog() || !begin()) return;
      try {
        const data = await request(API, {}, ownsDialog);
        if (!ownsDialog()) return;
        snapshot = data;
        revision = data.revision;
        showEntries();
        finish();
        warn(latest(data.entries));
        (save.hidden ? form.querySelector('[data-close]') : save).focus({preventScroll: true});
      } catch (failure) {
        preserveAfterReauth(failure);
        if (!ownsDialog()) return;
        finish();
        warn(failure.message || '暂时无法读取最新日期，请重试。', true);
      } finally {
        finish();
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!ownsDialog() || conflict) return;
      const operation = submitted();
      if (!operation || !begin()) return;
      error.textContent = '';
      try {
        const data = await request(API, {method: 'PUT', body: {revision, entries: operation.entries}}, ownsDialog);
        if (!ownsDialog()) return;
        finish();
        finishSave(data, operation.message, operation.id);
      } catch (failure) {
        preserveAfterReauth(failure);
        if (!ownsDialog()) return;
        finish();
        if (failure.status === 409) {
          showConflict();
          refresh.focus({preventScroll: true});
        } else {
          warn(failure.message || '暂时无法保存，请重试。');
        }
      } finally {
        finish();
      }
    });
  }

  const operationActions = (label, danger = false) => `
    <p class="error-text" data-date-error role="status"></p>
    <div class="modal-actions">
      <button class="btn btn-ghost" type="button" data-close>取消</button>
      <button class="btn btn-ghost" type="button" data-date-refresh hidden>载入最新列表</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="submit">${label}</button>
    </div>`;

  function edit(entry, draft = entry || {kind: 'countdown', date: today}, needsRefresh = false) {
    const initialKind = KINDS[draft.kind];
    let id = draft.id || entry?.id;
    openModal(`<div class="modal-head"><div><h2>${entry ? '编辑日期' : '新建日期'}</h2><p>${entry ? '修改名称、关系、日期或备注，保存后同步更新。' : '写下重要日程与人物关系；纪念日与生日将按年循环提醒。'}</p></div><button class="modal-close" type="button" data-close aria-label="关闭弹窗">×</button></div>
      <form id="date-mark-form" novalidate>
        <div class="date-marks-fields">
          <div class="date-mark-panel is-selectors">
            <div class="field date-mark-kind-field">
              <label for="date-mark-kind">类型</label>
              <select id="date-mark-kind" name="kind">${Object.entries(KINDS).map(([key, meta]) => `<option value="${key}"${draft.kind === key ? ' selected' : ''}>${meta.label}</option>`).join('')}</select>
            </div>
            <div class="field date-mark-calendar-field" data-date-calendar-field${draft.kind === 'countdown' ? ' hidden' : ''}>
              <label for="date-mark-calendar">历法</label>
              <select id="date-mark-calendar" name="calendar"><option value="solar"${calendarOf(draft) === 'solar' ? ' selected' : ''}>公历</option><option value="lunar"${calendarOf(draft) === 'lunar' ? ' selected' : ''}>农历</option></select>
            </div>
          </div>
          <div class="date-mark-panel is-identity">
            <div class="field date-mark-title-field">
              <label for="date-mark-title">名称</label>
              <input id="date-mark-title" name="title" maxlength="60" value="${esc(draft.title)}" placeholder="${initialKind.placeholder}" aria-describedby="date-mark-title-error" required>
              <small class="date-mark-field-error" id="date-mark-title-error" role="status"></small>
            </div>
            <div class="field date-mark-relation-field">
              <label for="date-mark-relation">关系 <span>（选填）</span></label>
              <input id="date-mark-relation" name="relation" maxlength="20" value="${esc(draft.relation || '')}" placeholder="例如 父亲、伴侣、挚友">
            </div>
          </div>
          <div class="date-mark-panel date-mark-avatars" role="group" aria-labelledby="date-mark-avatars-label">
            <input type="hidden" name="avatar">
            <div class="date-mark-avatar-head">
              <span class="date-mark-avatar-title" id="date-mark-avatars-label">日期插画</span>
              <span data-avatar-current></span>
            </div>
            <div class="date-mark-avatar-toolbar">
              <div class="date-mark-avatar-groups" role="group" aria-label="插画分类">
                ${Object.keys(DATE_MARK_AVATAR_GROUPS).map(kind => `<button type="button" data-avatar-group="${kind}" aria-controls="date-mark-avatar-options">${KINDS[kind].label}</button>`).join('')}
              </div>
            </div>
            <div class="date-mark-avatar-options" id="date-mark-avatar-options"></div>
          </div>
          <div class="date-mark-panel is-schedule">
            <div class="field date-mark-date-field" data-date-solar>
              <label for="date-mark-date" data-date-field-label>${initialKind.dateLabel}</label>
              <input id="date-mark-date" name="date" type="date" min="1900-01-01" max="9999-12-31" value="${esc(draft.date)}" aria-describedby="date-mark-date-error" required>
              <div class="date-mark-solar-picker" data-date-solar-picker data-ui-skip></div>
              <small class="date-mark-field-error" id="date-mark-date-error" role="status"></small>
            </div>
            <fieldset class="date-mark-lunar-field" data-date-lunar hidden>
              <legend data-date-lunar-legend>农历${initialKind.dateLabel}</legend>
              <div class="date-mark-lunar-fields">
                <div class="field"><label for="date-mark-lunar-year">年</label><input id="date-mark-lunar-year" name="lunarYear" type="number" inputmode="numeric" min="1899" max="9999" step="1" required aria-describedby="date-mark-lunar-year-error"></div>
                <div class="field"><label for="date-mark-lunar-month">月</label><select id="date-mark-lunar-month" name="lunarMonth" data-date-native></select></div>
                <div class="field"><label for="date-mark-lunar-day">日</label><select id="date-mark-lunar-day" name="lunarDay" data-date-native></select></div>
              </div>
              <p class="date-mark-conversion" data-date-conversion aria-live="polite"></p>
              <small class="date-mark-field-error" id="date-mark-lunar-year-error" role="status"></small>
            </fieldset>
          </div>
          <div class="date-mark-panel is-note">
            <div class="field date-mark-note-field">
              <label for="date-mark-note">备注 <span>（选填）</span></label>
              <textarea id="date-mark-note" name="note" maxlength="240" rows="2" placeholder="留下一点补充">${esc(draft.note)}</textarea>
            </div>
          </div>
        </div>
        ${operationActions(entry ? '保存修改' : '添加日期')}
      </form>`, 'workspace-dialog date-marks-dialog');
    const form = doc.querySelector('#modal-root #date-mark-form');
    if (!form) return;
    const field = name => form.elements.namedItem(name);
    const avatarPicker = bindAvatarPicker(form, draft, render);
    const title = field('title');
    const relation = field('relation');
    const date = field('date');
    const kind = field('kind');
    const calendar = field('calendar');
    const year = field('lunarYear');
    const month = field('lunarMonth');
    const day = field('lunarDay');
    const lunarSurface = form.querySelector('[data-date-lunar]');
    const solarSurface = form.querySelector('[data-date-solar]');
    const solarPickerHost = form.querySelector('[data-date-solar-picker]');
    const calendarSurface = form.querySelector('[data-date-calendar-field]');
    const conversion = form.querySelector('[data-date-conversion]');
    const note = field('note');
    const save = form.querySelector('button[type="submit"]');
    let solarPickerControl = null;
    let isLunar = false;
    let availableMonths = [];
    let monthListYear;
    if (showSolarPicker && solarPickerHost) {
      date.classList.add('date-mark-date-native-sync');
      date.tabIndex = -1;
      date.setAttribute('aria-hidden', 'true');
    }
    function syncSolarPicker() {
      if (!showSolarPicker || !solarPickerHost) return;
      solarPickerControl = showSolarPicker(solarPickerHost, {
        value: date.value,
        today,
        kind: kind.value,
        disabled: date.disabled,
        ariaInvalid: date.getAttribute('aria-invalid') === 'true',
        onSelect(nextDate) {
          if (date.disabled) return;
          date.value = nextDate;
          fieldError(date, '');
          date.dispatchEvent(new Event('input', {bubbles: true}));
          date.dispatchEvent(new Event('change', {bubbles: true}));
          syncSolarPicker();
        },
      });
    }
    function fieldError(input, message) {
      form.querySelector(`#${input.id}-error`).textContent = message;
      input.setAttribute('aria-invalid', String(Boolean(message)));
      if (input === date) syncSolarPicker();
    }
    function formValues() {
      return {kind: kind.value, title: title.value, relation: relation.value, avatar: field('avatar').value, note: note.value, ...(isLunar ? {
        calendar: 'lunar',
        lunar: {year: year.value, month: Number(month.value), day: Number(day.value), monthListYear},
      } : {date: date.value})};
    }
    function lunarDate() {
      return lunarDates?.toSolar(Number(year.value), Number(month.value), Number(day.value)) || '';
    }
    function showConversion() {
      const value = lunarDate();
      conversion.textContent = value ? `对应公历 ${formatMarkDate(value)}` : '请选择有效的农历日期。';
      fieldError(year, '');
    }
    function updateDays(preferredDay) {
      const limit = availableMonths.find(value => value.month === Number(month.value))?.days || 0;
      day.innerHTML = Array.from({length: limit}, (_, index) => {
        const value = index + 1;
        return `<option value="${value}">${value}日</option>`;
      }).join('');
      day.value = limit ? String(Math.min(preferredDay || 1, limit)) : '';
      showConversion();
    }
    function updateMonths(preferredMonth, preferredDay, sourceYear = Number(year.value)) {
      monthListYear = sourceYear;
      availableMonths = lunarDates?.months(sourceYear) || [];
      month.innerHTML = availableMonths.map(value => `<option value="${value.month}">${esc(value.label)}</option>`).join('');
      const selected = availableMonths.find(value => value.month === preferredMonth) ||
        availableMonths.find(value => value.month === Math.abs(preferredMonth)) || availableMonths[0];
      month.value = selected ? String(selected.month) : '';
      updateDays(preferredDay);
    }
    function updateMode(savedLunar) {
      const meta = KINDS[kind.value];
      const recurring = kind.value !== 'countdown';
      const nextLunar = recurring && calendar.value === 'lunar';
      if (nextLunar && !isLunar) {
        const parts = savedLunar || lunarDates?.fromSolar(date.value);
        year.value = parts?.year ?? '';
        updateMonths(parts?.month, parts?.day, savedLunar?.monthListYear);
      } else if (!nextLunar && isLunar) {
        date.value = lunarDate();
      }
      isLunar = nextLunar;
      calendarSurface.hidden = !recurring;
      calendar.disabled = !recurring;
      lunarSurface.hidden = !isLunar;
      lunarSurface.disabled = !isLunar;
      solarSurface.hidden = isLunar;
      date.disabled = isLunar;
      fieldError(date, '');
      fieldError(year, '');
      syncSolarPicker();
      form.querySelector('[data-date-field-label]').textContent = meta.dateLabel;
      form.querySelector('[data-date-lunar-legend]').textContent = `农历${meta.dateLabel}`;
      title.placeholder = meta.placeholder;
    }
    kind.addEventListener('change', () => {
      avatarPicker.setKind(kind.value);
      updateMode();
    });
    calendar.addEventListener('change', () => updateMode());
    year.addEventListener('input', () => {
      if (year.checkValidity()) updateMonths(Number(month.value), Number(day.value));
      else showConversion();
    });
    month.addEventListener('change', () => updateDays(Number(day.value)));
    day.addEventListener('change', showConversion);
    [title, date].forEach(input => input.addEventListener('input', () => { fieldError(input, ''); if (input === date) syncSolarPicker(); }));
    date.addEventListener('change', syncSolarPicker);
    updateMode(draft.lunar);
    const initialValues = draft.initialValues ?? JSON.stringify(formValues());
    bindOperation(form, {
      needsRefresh,
      hasUnsavedChanges: () => JSON.stringify(formValues()) !== initialValues,
      submitted() {
        const {lunar, relation: rawRelation, ...fields} = formValues();
        const cleanRelation = (rawRelation || '').trim();
        const value = {
          ...fields,
          id,
          title: fields.title.trim(),
          note: fields.note.trim(),
          ...(cleanRelation ? {relation: cleanRelation} : {}),
          date: lunar ? lunarDate() : fields.date,
        };
        fieldError(title, value.title ? '' : '请填写日期名称。');
        if (isLunar) fieldError(year, value.date ? '' : '请选择能换算为有效公历日期的农历年月日。');
        else fieldError(date, date.checkValidity() ? '' : '请选择 1900 年至 9999 年之间的有效日期。');
        const invalid = form.querySelector('input[aria-invalid="true"]');
        if (invalid) {
          if (invalid === date && solarPickerControl) solarPickerHost?.querySelector('[data-solar-manual-input]')?.focus();
          else invalid.focus();
          return null;
        }
        id ||= win.crypto.randomUUID();
        value.id = id;
        const exists = snapshot.entries.some(mark => mark.id === id);
        const entries = exists ? snapshot.entries.map(mark => mark.id === id ? value : mark) : [...snapshot.entries, value];
        return {entries, id, message: entry ? '已保存修改' : '已添加日期'};
      },
      latest(entries) {
        if (!entry) return '已载入最新列表，可以继续添加。';
        const updated = entries.find(mark => mark.id === id);
        if (!updated) {
          entry = null;
          id = null;
          save.textContent = '另存为新日期';
          return '原记录已删除。可以将填写内容另存为新日期。';
        }
        return marksMatch(entry, updated)
          ? '已载入最新列表，可以继续保存。'
          : `最新记录为「${updated.title}」${updated.relation ? `（${updated.relation}）` : ''}，插画为${DATE_MARK_AVATARS[dateMarkAvatar(updated)]}，${calendarOf(updated) === 'lunar' ? '按农历重复，' : ''}${formatMarkDate(updated.date)}${updated.note ? `，备注「${updated.note}」` : ''}。保存将使用本次填写的内容。`;
      },
      reauth() {
        const value = {...formValues(), ...avatarPicker.draftState(), id, initialValues};
        return stale => edit(entry, value, stale);
      },
    });
  }

  function remove(entry, needsRefresh = false) {
    openModal(`<div class="modal-head"><div><h2>删除${KINDS[entry.kind].label}？</h2><p>「${esc(entry.title)}」将从日期列表中移除。</p></div><button class="modal-close" type="button" data-close aria-label="关闭弹窗">×</button></div>
      <form id="date-mark-delete-form"><p class="date-marks-delete-latest" data-date-delete-latest></p>${operationActions('确认删除', true)}</form>`, 'workspace-dialog date-marks-dialog');
    const form = doc.querySelector('#modal-root #date-mark-delete-form');
    if (!form) return;
    bindOperation(form, {
      needsRefresh,
      submitted() {
        return {entries: snapshot.entries.filter(mark => mark.id !== entry.id), message: '已删除日期'};
      },
      latest(entries) {
        const updated = entries.find(mark => mark.id === entry.id);
        const details = form.querySelector('[data-date-delete-latest]');
        details.textContent = updated ? `当前记录「${updated.title}」 · ${formatMarkDate(updated.date)}` : '这条记录已被移除，可关闭弹窗。';
        form.querySelector('button[type="submit"]').hidden = !updated;
        return '';
      },
      reauth: () => stale => remove(entry, stale),
    });
  }

  function createDate(kind, date) {
    if (!snapshot || !current()) return;
    if (snapshot.entries.length >= 100) {
      toast('日期列表已满，删除一条后可以继续添加。', 'info');
      return;
    }
    edit(null, {kind, date});
  }

  function onClick(event) {
    const button = event.target.closest('button[data-date-action]');
    if (!button || button.disabled || !current()) return;
    const operation = button.dataset.dateAction;
    if (operation === 'retry') {
      load();
      return;
    }
    if (operation === 'resume' && resume) {
      const {action, conflict, revision} = resume;
      showResume();
      // A second edit may have changed this list while the first was suspended.
      action(conflict || snapshot.revision !== revision);
      return;
    }
    if (!snapshot) return;
    if (operation === 'create') {
      createDate(button.dataset.markKind, today);
      return;
    }
    const entry = snapshot.entries.find(mark => mark.id === button.dataset.markId);
    if (!entry) return;
    if (operation === 'edit') edit(entry);
    if (operation === 'delete') remove(entry);
  }

  container.addEventListener('click', onClick);
  doc.addEventListener('visibilitychange', syncToday);
  syncToday();
  load();
  return {
    async refresh(visible, nextReviews) {
      const prior = snapshot;
      const safe = () => current() && visible() && snapshot === prior && !loading && !resume && !dialog?.task.current();
      if (!prior || !safe()) return;
      const latest = await request(API, {}, safe);
      if (!safe()) return;
      if (prior.revision === latest.revision && JSON.stringify(reviewRecords) === JSON.stringify(nextReviews)) return;
      snapshot = latest;
      reviewRecords = nextReviews;
      showEntries();
    },
    hasUnsavedDateForm() {
      return Boolean(current() && ((resume?.dirty && !doc.querySelector('#modal-root #reauth-form')) ||
        (dialog?.task.current() && dialog.hasUnsavedChanges())));
    },
    dispose() {
      active = false;
      resume = null;
      calendar?.dispose();
      if (dialog?.form.closest('#modal-root')?.isConnected) {
        dialog.task.finish();
        closeModal(true);
      }
      win.clearTimeout(midnight);
      container.removeEventListener('click', onClick);
      doc.removeEventListener('visibilitychange', syncToday);
    },
  };
}
