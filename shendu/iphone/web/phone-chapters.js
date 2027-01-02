import {resolveLocalAsset} from './local-assets.js';

// Phone-only presentation of the existing review flow. The app still decides which
// prompts exist, validates Next, guards exit and owns the review's mounted inputs.
const chapterNames = {
  daily: {evidence: '证据', reflection: '回看', action: '行动', journal: '日记'},
  weekly: {recap: '回看', pattern: '规律', next: '下周'},
  monthly: {result: '结果', bottleneck: '瓶颈', experiment: '实验'},
  quarterly: {evidence: '证据', direction: '方向', next: '下一阶段'},
  yearly: {coordinate: '坐标', release: '取舍', next: '明年'},
  decision: {question: '问题', evidence: '依据', choice: '选择', review: '回看'}
};

const dailyGuides = {
  evidence: '记录睡眠、精力与阶段线索，不想填的项可直接跳过。',
  reflection: '只写一件事，再想想它为什么发生。',
  action: '定下一件具体可开始的行动，并约定验证日期。',
  journal: '随手留下几句今日随笔，留空也可以直接完成。'
};

const icon = body => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const listIcon = icon('<path d="M4 5h1m-1 7h1m-1 7h1M9 5h11M9 12h11M9 19h11"/>');
const saveIcon = icon('<path d="M12 3v11m-4-4 4 4 4-4M7 9H5L3 15v5h18v-5l-2-6h-2M3 15h5l1.5 2h5l1.5-2h5"/>');
const trashIcon = icon('<path d="M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15M10 10v7m4-7v7"/>');
const lockIcon = icon('<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3m-5 4v3"/>');
const checkIcon = icon('<path d="m4 12 5 5L20 6"/>');
const rightIcon = icon('<path d="m9 5 7 7-7 7"/>');
// Keep the same optical inset and rounded ends as the 18pt system chevron.
const backIcon = icon('<path stroke-width="2.4" d="M14.25 5.25 7.5 12l6.75 6.75"/>');

function chapterSheet(type, chapters, index, prompts, esc) {
  const rows = chapters.map(({id, label}, i) => {
    const prompt = prompts.find(item => (item.step ?? item.stage) === id);
    const name = chapterNames[type][id] || label;
    return `<button type="button" class="mobile-chapter-tab" data-mobile-chapter-prompt="${esc(prompt.id)}" aria-current="${i === index ? 'step' : 'false'}">
      <span class="mobile-tab-idx">${String(i + 1).padStart(2, '0')}</span><strong>${esc(name)}</strong>
      ${name === label ? '' : `<small>${esc(label)}</small>`}${i === index ? checkIcon : rightIcon}
    </button>`;
  });
  return `<div class="modal-head"><h2>跳转章节</h2><p class="sr-only">选择要阅读或填写的章节。</p>
    <button type="button" class="modal-close" data-close>×</button></div>
    <nav class="mobile-chapter-tabs" aria-label="复盘章节">${rows.join('')}</nav>`;
}

function mountPhoneChapters(flow, {type, date, currentYear, historical, locked, dirty, savedAt, openModal, closeModal, moveReviewPrompt, esc, isSaving}) {
  const document = flow.ownerDocument;
  const banner = document.createElement('section');
  banner.className = 'mobile-chapter-chrome mobile-chapter-banner';
  banner.innerHTML = '<div class="mobile-chapter-copy"><h2 class="mobile-chapter-title" tabindex="-1"></h2><p class="mobile-chapter-quote"></p></div><div class="mobile-chapter-art" aria-hidden="true"><img alt="" width="160" height="160" draggable="false"></div>';
  flow.querySelector('.daily-editor-content').before(banner);

  // Move the original controls once so their existing click handlers,
  // save guards and delete confirmation remain in charge.
  const top = flow.querySelector('.daily-top-actions');
  const exit = top.querySelector('[data-daily-exit]');
  const footer = flow.querySelector('.daily-flow-footer');
  const actions = footer.querySelector('.daily-flow-actions');
  const save = actions.querySelector('#save-draft');
  const remove = actions.querySelector('#delete-draft');
  const exitLabel = [...exit.childNodes];
  // Pin the existing target outside the scrolling, clipped review canvas.
  // Keep it in main so the save lock and the modal inert guard still apply.
  flow.closest('#main-content').prepend(exit);
  exit.setAttribute('aria-label', '返回');
  exit.innerHTML = backIcon;
  if (save) {
    save.setAttribute('aria-label', '保存草稿');
    save.innerHTML = saveIcon + '保存';
    footer.prepend(save);
  }
  if (remove) {
    remove.setAttribute('aria-label', '删除草稿');
    remove.innerHTML = trashIcon;
    top.append(remove);
  }

  const time = flow.querySelector('.daily-flow-head time');
  const originalDate = time.textContent;
  const meta = document.createElement('div');
  meta.className = 'phone-review-meta';
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  time.before(meta);
  meta.append(time, status);
  if (date) {
    // Keep the year for older records, using compact spacing on the longer line.
    const day = date.calendarDate.startsWith(`${currentYear}年`)
      ? date.calendarDate.slice(5).replace(/(\d+)([月日])/g, '$1 $2 ').trim()
      : date.calendarDate;
    time.textContent = `${day} · ${date.weekday.replace('星期', '周')}`;
  }
  function setStatus(kind, stamp = '') {
    if (locked) kind = 'locked';
    if (status.dataset.state === kind && kind !== 'saved') return;
    status.dataset.state = kind;
    if (kind === 'locked') status.innerHTML = lockIcon + (historical ? '非当前日期，仅可查看' : '已锁定，仅可查看');
    else if (kind === 'saved') status.innerHTML = checkIcon + esc(stamp ? `${stamp} 已保存` : '已保存');
    else status.textContent = kind === 'error' ? '保存失败，请重试' : kind === 'saving' ? '正在保存…' : '未保存';
  }
  setStatus(dirty || !savedAt ? 'dirty' : 'saved', savedAt);

  const emptyFields = new Map();
  if (locked) {
    for (const field of flow.querySelectorAll('.daily-prompt:not(.daily-finance-prompt) textarea[readonly][placeholder]')) {
      if (field.value) continue;
      emptyFields.set(field, field.placeholder);
      field.placeholder = '未填写';
    }
  }

  const picker = document.createElement('button');
  picker.type = 'button';
  picker.className = 'phone-chapter-picker';
  picker.setAttribute('aria-haspopup', 'dialog');
  picker.innerHTML = listIcon + '<span></span>';
  const desktopStatus = footer.querySelector('.save-state');
  desktopStatus.hidden = true;
  desktopStatus.before(picker);
  let sheet;
  function show(chapters, index, prompts) {
    const {id, label} = chapters[index];
    const last = index === chapters.length - 1;
    const quote = flow.querySelector('#daily-intro-text .sr-only')?.textContent.trim();
    const guide = type === 'daily' ? dailyGuides[id] : last ? '定下具体行动与回看日期，让复盘形成闭环。' : '先写具体事实，再提炼自己的判断。';
    banner.querySelector('.mobile-chapter-title').textContent = label;
    banner.querySelector('.mobile-chapter-quote').textContent = index === 0 && quote ? quote : guide;
    const chapterArt = type === 'daily'
      ? `/assets/daily/${id === 'evidence' ? 'sleep' : id}.webp?v=1.0.0-overview26`
      : `/assets/extended/${type}-${id}.webp?v=1.0.0-palette2`;
    banner.querySelector('img').src = resolveLocalAsset(chapterArt);

    picker.querySelector('span').textContent = `${index + 1} / ${chapters.length}`;
    picker.setAttribute('aria-label', `章节目录，当前第 ${index + 1} 章，共 ${chapters.length} 章`);
    picker.onclick = () => {
      // A finance write locks navigation without disabling the review footer.
      if (!flow.isConnected || isSaving() || flow.reviewTransition?.busy || flow.closest('[inert]')) return;
      picker.focus({preventScroll: true});
      openModal(chapterSheet(type, chapters, index, prompts, esc), 'custom-dialog phone-chapter-sheet');
      sheet = document.querySelector('#modal-root .phone-chapter-sheet');
      sheet.addEventListener('click', event => {
        const button = event.target.closest('[data-mobile-chapter-prompt]');
        if (!button || button.disabled || !flow.isConnected || !button.isConnected || isSaving()) return;
        closeModal();
        moveReviewPrompt(button.dataset.mobileChapterPrompt);
      });
    };
  }

  function dispose() {
    if (sheet?.isConnected) closeModal();
    time.textContent = originalDate;
    meta.replaceWith(time);
    banner.remove();
    picker.remove();
    exit.replaceChildren(...exitLabel);
    exit.removeAttribute('aria-label');
    top.append(exit);
    for (const control of [save, remove]) {
      if (!control) continue;
      control.textContent = control.getAttribute('aria-label');
      control.removeAttribute('aria-label');
      actions.prepend(control);
    }
    for (const [field, placeholder] of emptyFields) field.placeholder = placeholder;
    desktopStatus.hidden = false;
    delete flow.phoneChapters;
  }

  return {banner, setStatus, show, dispose};
}

export function syncPhoneChapters(flow, options) {
  flow.phoneChapters ??= mountPhoneChapters(flow, options);
  flow.phoneChapters.show(options.chapters, options.index, options.prompts);
  return flow.phoneChapters.banner;
}
