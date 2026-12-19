import {DAILY_STEPS, dailyStepIssues} from '../../shendu/public/daily-flow.js';
import {EXTENDED_FLOW, extendedReviewIssues} from '../../shendu/public/extended-flow.js';
import {overviewDateParts} from '../../shendu/public/overview-reel.js';
import {reviewQuestions} from '../../shendu/public/review-schema.js';
import {verificationMinimum} from '../../shendu/public/verification-policy.js';
import {syncPhoneChapters} from './phone-chapters.js';
import {periodIndex, tintCard} from './card-palettes.js';

const group = prompt => prompt.step ?? prompt.stage;

function questionHeading(question, {title, description}, required, locked) {
  if (question.querySelector('.mobile-folio-prompt-head')) return;
  const make = (tag, className, text) => {
    const node = question.ownerDocument.createElement(tag);
    node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const head = make('header', 'mobile-folio-prompt-head');
  const line = make('div', 'mobile-folio-title-row');
  line.append(make('h3', 'mobile-prompt-title', title));
  if (!locked) line.append(make('span', 'mobile-folio-tag ' + (required ? 'is-required' : 'is-optional'), required ? '必填' : '选填'));
  head.append(line, make('p', 'mobile-prompt-desc', description));
  question.prepend(head);
}

export function syncChapterActions(flow, chapters, index, prompts, options) {
  const {state, locked, today, defaultPeriod, beijingTime, openModal, closeModal, moveReviewPrompt, esc} = options;
  const {type, period, updated_at} = state.current;
  const last = index === chapters.length - 1;
  const back = flow.querySelector('[data-daily-back]');
  const next = flow.querySelector('[data-daily-next]');
  back.hidden = !locked;
  back.disabled = !locked || index === 0;
  back.textContent = '上一章';
  next.hidden = last;
  if (next.firstChild?.nodeType === 3) next.firstChild.nodeValue = '下一章 ';
  flow.querySelector('#complete-record')?.toggleAttribute('hidden', locked || !last);
  flow.querySelector('#daily-finish')?.toggleAttribute('hidden', !locked || !last);
  flow.querySelector('#delete-draft')?.toggleAttribute('hidden', !last);
  return syncPhoneChapters(flow, {
    type, chapters, index, prompts, locked, dirty: state.dirty,
    savedAt: updated_at ? beijingTime(updated_at) : '',
    date: overviewDateParts(period), currentYear: today().slice(0, 4), historical: period !== defaultPeriod(type),
    openModal, closeModal, moveReviewPrompt, esc, isSaving: () => state.saving
  });
}

// One controller per mounted editor. A turn only changes visibility. Validation,
// saving, guarded exits and the real form values keep the shared app as owner.
export function createReviewLayout(flow, options) {
  const {state, locked, template, today, label, collectCurrent, moveReviewPrompt,
    cancelDailyTypewriter, setDailyImmersive, dailyPromptCopy, extendedPromptCopy, renderDailyCalendar,
    showDailyIssues, showExtendedIssues} = options;
  const type = state.current.type;
  const offset = periodIndex(state.current.period);
  flow.querySelectorAll('.daily-prompt').forEach((card, i) => tintCard(card, locked ? 'history' : type, offset + i));
  const daily = type === 'daily';
  const stages = daily ? DAILY_STEPS : EXTENDED_FLOW[type].stages;
  const get = selector => flow.querySelector(selector);
  const required = new Set(daily ? reviewQuestions(type, template).filter(item => item.required).map(item => item.id) : []);
  for (const field of ['action', 'ifCondition', 'ifThen', 'verifyDate']) required.add(field);
  let chapters, prompts, active, index;

  function show(promptId, list, focus) {
    prompts = list;
    const byId = new Map();
    const firstByChapter = new Map();
    for (const prompt of prompts) {
      byId.set(prompt.id, prompt);
      const chapter = group(prompt);
      if (!firstByChapter.has(chapter)) firstByChapter.set(chapter, prompt);
    }
    chapters = stages.filter(step => firstByChapter.has(step.id));
    active = group(byId.get(promptId) || prompts[0]);
    index = chapters.findIndex(chapter => chapter.id === active);
    const first = firstByChapter.get(active);
    const last = index === chapters.length - 1;
    flow.dataset.mobileChapters = 'true';
    flow.dataset.dailyCurrentPrompt = first.id;
    flow.dataset.dailySide = 'right';
    if (daily) {
      state.dailySection = active;
      state.dailyPrompt = first.id;
      flow.dataset.dailyScene = active === 'evidence' ? 'sleep' : active;
    } else {
      state.extendedPrompt = first.id;
      flow.dataset.dailyScene = 'extended';
      flow.dataset.reviewPhase = type + '-' + active;
    }
    cancelDailyTypewriter();
    setDailyImmersive(true);
    get('#daily-intro').hidden = true;
    get('#daily-editor').hidden = false;
    const chrome = syncChapterActions(flow, chapters, index, prompts, options);
    for (const pane of flow.querySelectorAll('[data-daily-pane]')) pane.hidden = pane.dataset.dailyPane !== active;
    for (const question of flow.querySelectorAll('[data-daily-prompt]')) {
      const prompt = byId.get(question.dataset.dailyPrompt);
      question.hidden = !prompt || group(prompt) !== active;
      if (question.hidden) continue;
      const copy = daily ? dailyPromptCopy(prompt) : extendedPromptCopy(prompt, template);
      questionHeading(question, copy, daily ? required.has(prompt.id) : prompt.required, locked);
    }
    get('#daily-current-group').hidden = false;
    get('#daily-current-group').textContent = label;
    get('[data-review-afterword], [data-extended-afterword]')?.toggleAttribute('hidden', !last);
    get('#daily-step-status').textContent = chapters[index].label;
    get('#daily-step-hint').textContent = !locked && last ? '核对无误后，可保存草稿或完成锁定。' : '轻点底部章数，跳转到指定章节。';
    if (byId.has('verifyDate') && group(byId.get('verifyDate')) === active) {
      renderDailyCalendar(get('#daily-verification-calendar').dataset.verifyMonthValue);
    }
    if (focus) chrome.querySelector('.mobile-chapter-title')?.focus({preventScroll: true});
    // Opening from a long archive must start at the chapter heading. A redraw
    // with an existing prompt keeps the reader's position and input focus.
    if (focus || !promptId) {
      get('.daily-flow-head').scrollIntoView({block: 'start', behavior: 'instant'});
    }
  }

  function step(direction) {
    if (!flow.isConnected || state.saving || flow.closest('[inert]')) return;
    if (direction > 0 && !locked) {
      collectCurrent();
      const {data, title} = state.current;
      const issues = daily
        ? dailyStepIssues(data, active, today(), template)
        : extendedReviewIssues(data, title, prompts.filter(p => group(p) === active), verificationMinimum(type, today()));
      if (issues.length) return daily ? showDailyIssues(issues) : showExtendedIssues(issues);
    }
    const target = chapters[index + direction];
    if (target) moveReviewPrompt(prompts.find(p => group(p) === target.id).id);
  }

  function visibleIssues(issues) {
    if (daily) return issues.filter(issue => issue.step === active);
    const fields = new Set(prompts.filter(p => group(p) === active).map(p => p.id));
    if (fields.has('ifThen')) fields.add('ifCondition');
    return issues.filter(issue => fields.has(issue.field));
  }

  return {show, step, visibleIssues, setStatus: (...args) => flow.phoneChapters?.setStatus(...args)};
}
