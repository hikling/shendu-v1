import {dateMarksToday, dateMarkDetails, sortDateMarks, formatMarkDate} from './date-marks-domain.js?v=1.0.0-date-marks1';

const API = '/api/date-marks';
const KINDS = {
  countdown: {label: '倒计时', dateLabel: '目标日期', empty: '记下考试、旅行或交付日期，随时查看还剩几天。'},
  anniversary: {label: '纪念日', dateLabel: '起始日期', empty: '记下相识、生日或其他值得记住的日子。'},
};
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const number = new Intl.NumberFormat('zh-CN');
const dated = date => `<time datetime="${esc(date)}">${esc(formatMarkDate(date))}</time>`;
const marksMatch = (left, right) => !!left && !!right && ['id', 'kind', 'title', 'date', 'note'].every(key => left[key] === right[key]);

function markCard(entry, today) {
  const {days, nextDate, untilNext} = dateMarkDetails(entry, today);
  const anniversary = entry.kind === 'anniversary';
  const future = anniversary ? days < 0 : days > 0;
  const headline = future ? '还有' : anniversary ? '已经' : '已过去';
  const metric = days === 0
    ? '<strong class="date-mark-today-value">今天</strong>'
    : `<span class="date-mark-period">${headline}</span><strong>${number.format(Math.abs(days))}<small>天</small></strong>`;
  let next = '';
  if (anniversary && nextDate && days > 0) {
    next = untilNext === 0
      ? '<span class="date-mark-next">今天是周年</span>'
      : `<span class="date-mark-next">下次周年 ${dated(nextDate)}<span>还有 ${number.format(untilNext)} 天</span></span>`;
  }
  return `<li class="date-mark-item">
    <article class="date-mark-card">
      <div class="date-mark-content">
        <div class="date-mark-date">${dated(entry.date)}</div>
        <h3>${esc(entry.title)}</h3>
        ${entry.note ? `<p class="date-mark-note">${esc(entry.note)}</p>` : ''}
        ${next}
      </div>
      <div class="date-mark-metric${days === 0 ? ' is-today' : ''}${!anniversary && days < 0 ? ' is-past' : ''}">${metric}</div>
      <div class="date-mark-actions">
        <button class="btn btn-ghost" type="button" data-date-action="edit" data-mark-id="${esc(entry.id)}" aria-label="编辑「${esc(entry.title)}」">编辑</button>
        <button class="btn btn-ghost" type="button" data-date-action="delete" data-mark-id="${esc(entry.id)}" aria-label="删除「${esc(entry.title)}」">删除</button>
      </div>
    </article>
  </li>`;
}

function markSection(kind, entries, today) {
  const meta = KINDS[kind];
  return `<section class="date-mark-section is-${kind}" aria-labelledby="date-marks-${kind}">
    <header class="date-mark-section-head"><h2 id="date-marks-${kind}">${meta.label}</h2><span>${entries.length} 项</span></header>
    ${entries.length ? `<ol class="date-mark-list" role="list">${entries.map(entry => markCard(entry, today)).join('')}</ol>` : `
      <div class="date-mark-empty">
        <p>${meta.empty}</p>
        <button class="btn btn-ghost" type="button" data-date-action="create" data-mark-kind="${kind}">添加${meta.label}</button>
      </div>`}
  </section>`;
}

export function mountDateMarksPage(container, {request, render, openModal, closeModal, toast, writeTask, isCurrent = () => true}) {
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  let active = true;
  let today = dateMarksToday();
  let snapshot = null;
  let resume = null;
  let loading = false;
  let midnight;
  let dialog = null;
  const current = () => active && container.isConnected && isCurrent();

  render(container, `<section class="workspace-page date-marks-page" aria-labelledby="date-marks-title">
    <header class="date-marks-hero">
      <div class="date-marks-intro">
        <div class="date-marks-today"><span>今天</span><time datetime="${esc(today)}">${esc(formatMarkDate(today))}</time></div>
        <h1 id="date-marks-title"><span>倒计时与</span><span>纪念日</span></h1>
        <p>查看目标还有几天，记住重要的日子。</p>
        <button class="btn btn-primary date-marks-create" type="button" data-date-action="create" data-mark-kind="countdown" disabled><span aria-hidden="true">+</span> 新建日期</button>
      </div>
      <div class="date-marks-art" aria-hidden="true"><img src="/assets/date-marks/calendar.webp?v=1.0.0-date-marks1" width="760" height="570" alt="" draggable="false"></div>
    </header>
    <div class="date-marks-resume" data-date-resume></div>
    <div data-date-contents></div>
  </section>`);

  const contents = container.querySelector('[data-date-contents]');
  const create = container.querySelector('.date-marks-create');
  const headerDate = container.querySelector('.date-marks-today time');

  function showEntries() {
    if (!snapshot || !current()) return;
    const entries = sortDateMarks(snapshot.entries, today);
    create.disabled = false;
    render(contents, `<div class="date-marks-columns">${Object.keys(KINDS).map(kind => markSection(kind, entries.filter(entry => entry.kind === kind), today)).join('')}</div>`);
  }

  function showResume(action = null) {
    resume = action;
    render(container.querySelector('[data-date-resume]'), action ? '<p>还有一项日期操作待完成。</p><button class="btn btn-ghost" type="button" data-date-action="resume">继续填写</button>' : '');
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
        const replacement = [...contents.querySelectorAll('[data-date-action]')].find(button =>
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

  function bindOperation(form, {submitted, latest, reauth}) {
    const task = writeTask(form);
    dialog = {form, task};
    const ownsDialog = () => current() && task.current();
    const error = form.querySelector('[data-date-error]');
    const refresh = form.querySelector('[data-date-refresh]');
    const save = form.querySelector('button[type="submit"]');
    let revision = snapshot.revision;
    let conflict = false;
    function warn(message, stale = false) {
      conflict = stale;
      error.textContent = message;
      refresh.hidden = !stale;
      save.disabled = stale;
    }
    function preserveAfterReauth(failure) {
      if (current() && dialog.form === form && failure.status === 401 && doc.querySelector('#modal-root #reauth-form')) {
        showResume(reauth());
      }
    }
    refresh.addEventListener('click', async () => {
      if (!ownsDialog() || !task.begin()) return;
      try {
        const data = await request(API, {}, ownsDialog);
        if (!ownsDialog()) return;
        snapshot = data;
        revision = data.revision;
        showEntries();
        task.finish();
        warn(latest(data.entries));
        (save.hidden ? form.querySelector('[data-close]') : save).focus({preventScroll: true});
      } catch (failure) {
        preserveAfterReauth(failure);
        if (!ownsDialog()) return;
        task.finish();
        warn(failure.message || '暂时无法读取最新日期，请重试。', true);
      } finally {
        task.finish();
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!ownsDialog() || conflict) return;
      const operation = submitted();
      if (!operation || !task.begin()) return;
      error.textContent = '';
      try {
        const data = await request(API, {method: 'PUT', body: {revision, entries: operation.entries}}, ownsDialog);
        if (!ownsDialog()) return;
        task.finish();
        finishSave(data, operation.message, operation.id);
      } catch (failure) {
        preserveAfterReauth(failure);
        if (!ownsDialog()) return;
        task.finish();
        if (failure.status === 409) {
          warn('日期列表已在其他页面更新。载入最新列表后，可以继续核对并提交。', true);
          refresh.focus({preventScroll: true});
        } else {
          warn(failure.message || '暂时无法保存，请重试。');
        }
      } finally {
        task.finish();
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

  function edit(entry, draft = entry || {kind: 'countdown', date: today}) {
    const initialKind = KINDS[draft.kind];
    const placeholder = kind => kind === 'anniversary' ? '例如 我们的相识日' : '例如 假期出发';
    let id = draft.id || entry?.id;
    openModal(`<div class="modal-head"><div><h2>${entry ? '编辑日期' : '新建日期'}</h2></div></div>
      <form id="date-mark-form" novalidate>
        <div class="date-marks-fields">
          <div class="field date-mark-kind-field">
            <label for="date-mark-kind">类型</label>
            <select id="date-mark-kind" name="kind"><option value="countdown"${draft.kind === 'countdown' ? ' selected' : ''}>倒计时</option><option value="anniversary"${draft.kind === 'anniversary' ? ' selected' : ''}>纪念日</option></select>
          </div>
          <div class="field">
            <label for="date-mark-title">名称</label>
            <input id="date-mark-title" name="title" maxlength="60" value="${esc(draft.title)}" placeholder="${placeholder(draft.kind)}" aria-describedby="date-mark-title-error" required>
            <small class="date-mark-field-error" id="date-mark-title-error" role="status"></small>
          </div>
          <div class="field">
            <label for="date-mark-date" data-date-field-label>${initialKind.dateLabel}</label>
            <input id="date-mark-date" name="date" type="date" min="1900-01-01" max="9999-12-31" value="${esc(draft.date)}" aria-describedby="date-mark-date-error" required>
            <small class="date-mark-field-error" id="date-mark-date-error" role="status"></small>
          </div>
          <div class="field">
            <label for="date-mark-note">备注 <span>（选填）</span></label>
            <textarea id="date-mark-note" name="note" maxlength="240" rows="3" placeholder="留下一点补充">${esc(draft.note)}</textarea>
          </div>
        </div>
        ${operationActions(entry ? '保存修改' : '添加日期')}
      </form>`, 'workspace-dialog date-marks-dialog');
    const form = doc.querySelector('#modal-root #date-mark-form');
    if (!form) return;
    const field = name => form.elements.namedItem(name);
    const title = field('title');
    const date = field('date');
    const kind = field('kind');
    const note = field('note');
    const save = form.querySelector('button[type="submit"]');
    function fieldError(input, message) {
      form.querySelector(`#${input.id}-error`).textContent = message;
      input.setAttribute('aria-invalid', String(Boolean(message)));
    }
    function draftValue() {
      return {id, kind: kind.value, title: title.value.trim(), date: date.value, note: note.value.trim()};
    }
    kind.addEventListener('change', () => {
      form.querySelector('[data-date-field-label]').textContent = KINDS[kind.value].dateLabel;
      title.placeholder = placeholder(kind.value);
    });
    [title, date].forEach(input => input.addEventListener('input', () => fieldError(input, '')));
    bindOperation(form, {
      submitted() {
        const value = draftValue();
        fieldError(title, value.title ? '' : '请填写日期名称。');
        fieldError(date, date.checkValidity() ? '' : '请选择 1900 年至 9999 年之间的有效日期。');
        const invalid = form.querySelector('input[aria-invalid="true"]');
        if (invalid) {
          invalid.focus();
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
          : `最新记录为「${updated.title}」，${formatMarkDate(updated.date)}${updated.note ? `，备注「${updated.note}」` : ''}。保存将使用本次填写的内容。`;
      },
      reauth() {
        const value = draftValue();
        return () => edit(entry, value);
      },
    });
  }

  function remove(entry) {
    openModal(`<div class="modal-head"><div><h2>删除${KINDS[entry.kind].label}？</h2><p>「${esc(entry.title)}」将从日期列表中移除。</p></div></div>
      <form id="date-mark-delete-form"><p class="date-marks-delete-latest" data-date-delete-latest></p>${operationActions('确认删除', true)}</form>`, 'workspace-dialog date-marks-dialog');
    const form = doc.querySelector('#modal-root #date-mark-delete-form');
    if (!form) return;
    bindOperation(form, {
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
      reauth: () => () => remove(entry),
    });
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
      const action = resume;
      showResume();
      action();
      return;
    }
    if (!snapshot) return;
    if (operation === 'create') {
      if (snapshot.entries.length >= 100) {
        toast('日期列表已满，删除一条后可以继续添加。', 'info');
        return;
      }
      edit(null, {kind: button.dataset.markKind, date: today});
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
    dispose() {
      active = false;
      resume = null;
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
