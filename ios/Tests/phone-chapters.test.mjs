import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from './dom.mjs';
import {DAILY_STEPS, dailyPrompts} from '../../shendu/public/daily-flow.js';
import {EXTENDED_FLOW, extendedPrompts} from '../../shendu/public/extended-flow.js';
import {overviewDateParts} from '../../shendu/public/overview-reel.js';
import {createReviewLayout, syncChapterActions} from '../Web/review.js';

const source = await readFile(new URL('../../shendu/public/app.js', import.meta.url), 'utf8');
const {window} = new JSDOM('<div id="app"></div><div id="modal-root"></div>', {
  url: 'http://localhost/', pretendToBeVisual: true
});
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'HTMLSelectElement', 'HTMLButtonElement', 'HTMLFormElement', 'Element', 'DocumentFragment', 'Node',
  'NodeFilter', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle']) {
  globalThis[key] = window[key];
}
Object.defineProperty(globalThis, 'navigator', {value: window.navigator, configurable: true});
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
const ui = await import('../../shendu/public/ui/shadcn.js');
const $ = (selector, node = document) => node.querySelector(selector);
const $$ = (selector, node = document) => [...node.querySelectorAll(selector)];

// Use the application's real chapter action and Radix dialog owners. Only the
// destination callback is replaced, so a chapter click must close before moving.
function owner(name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\nfunction ', start);
  assert.ok(start >= 0 && end > start, name);
  return source.slice(start, end);
}

function fixture(t, type, {template = {}, historical = false, completed = false} = {}) {
  const today = () => '2026-12-13';
  const period = historical ? '2025-12-12' : today();
  const state = {current: {type, period}};
  const locked = completed || historical;
  const prompts = type === 'daily' ? dailyPrompts(0, template) : extendedPrompts(type, [], template);
  const chapters = (type === 'daily' ? DAILY_STEPS : EXTENDED_FLOW[type].stages)
    .filter(ch => prompts.some(p => (p.step ?? p.stage) === ch.id));
  const moves = [];
  const context = {
    $, $$, state, today, defaultPeriod: today, locked, overviewDateParts,
    cancelDailyTypewriter() {}, esc: value => String(value),
    prepareDialogContainer: ui.prepareDialogContainer, showDialog: ui.showDialog, dismissDialog: ui.dismissDialog,
    moveReviewPrompt(id) {
      assert.equal($('#modal-root .modal'), null);
      assert.equal($('#app').inert, false);
      moves.push(id);
    }
  };
  const names = ['openModal', 'closeModal', 'syncOverlayBackground'];
  const modal = new Function(...Object.keys(context),
    `let modalReturnFocus=null;\n${names.map(owner).join('\n')}\nreturn {openModal, closeModal};`
  )(...Object.values(context));
  ui.renderMarkup($('#app'), `<div class="daily-flow">
    <header class="daily-flow-head"><span id="daily-current-group" hidden></span><time>${period}</time></header>
    <div id="daily-intro"></div><section id="daily-editor">
    <p id="daily-step-status"></p><p id="daily-step-hint"></p>
    <div class="daily-editor-content"><textarea>保留内容</textarea></div>
    <footer class="daily-flow-footer"><button data-daily-back></button><p class="save-state">桌面状态</p>
      ${!completed ? '<button id="delete-draft" hidden>删除草稿</button>' : ''}
      ${locked ? '<button id="daily-finish" hidden>回到历史记录</button>' : '<button id="complete-record" hidden>完成并锁定</button>'}
      <button data-daily-next>下一题 <span>→</span></button></footer></section></div>`);
  const flow = $('.daily-flow');
  const show = index => syncChapterActions(flow, chapters, index, prompts, {...context, ...modal});
  show(0);
  t.after(() => {
    flow.phoneChapters?.dispose();
    ui.renderMarkup($('#app'), '');
  });
  return {show, flow, moves, chapters, prompts, state, options: {...context, ...modal, template}};
}

for (const type of ['daily', ...Object.keys(EXTENDED_FLOW)]) {
  test(`${type} chapter picker jumps by real prompt and preserves the mounted form`, t => {
    const {show, moves, chapters, prompts} = fixture(t, type);
    const picker = $('.phone-chapter-picker');
    const field = $('textarea');
    assert.equal($('.mobile-chapter-tabs'), null);
    assert.equal($('[data-daily-back]').textContent, '返回');
    assert.equal($('#delete-draft').hidden, true);
    assert.equal(picker.getAttribute('aria-haspopup'), 'dialog');
    picker.click();
    const choices = $$('[data-mobile-chapter-prompt]');
    assert.equal(choices.length, chapters.length);
    assert.equal(choices[0].getAttribute('aria-current'), 'step');
    assert.equal($('#app').inert, true);
    assert.equal($('.legacy-dialog-art'), null);
    choices.at(-1).querySelector('strong').click();
    assert.deepEqual(moves, [prompts.find(p => (p.stage ?? p.step) === chapters.at(-1).id).id]);
    show(chapters.length - 1);
    assert.equal($('[data-daily-back]').textContent, '上一章');
    assert.equal($('[data-daily-next]').hidden, true);
    assert.equal($('#complete-record').hidden, false);
    assert.equal($('#delete-draft').hidden, false);
    assert.equal($('.phone-chapter-picker'), picker);
    assert.equal($('textarea'), field);
    assert.equal(field.value, '保留内容');
    picker.click();
    assert.equal($$('[aria-current="step"]').length, 1);
    assert.equal($('[aria-current="step"]'), $$('.mobile-chapter-tab').at(-1));
    $('.modal-close').click();
    assert.equal(document.activeElement, picker);
    assert.equal(moves.length, 1);
  });
}

test('opening from a long archive scrolls to the chapter header without stealing focus on redraw', t => {
  const {flow, prompts, options} = fixture(t, 'daily');
  const layout = createReviewLayout(flow, {...options, label: '每日复盘', setDailyImmersive() {}});
  const scrolls = [];
  $('.daily-flow-head').scrollIntoView = options => scrolls.push(options);
  layout.show(null, prompts, false);
  assert.deepEqual(scrolls, [{block: 'start', behavior: 'instant'}]);
  const field = $('textarea');
  field.focus();
  layout.show(prompts[0].id, prompts, false);
  assert.equal(scrolls.length, 1);
  assert.equal(document.activeElement, field);
  layout.show('today', prompts, true);
  assert.equal(scrolls.length, 2);
  assert.equal(document.activeElement, $('.mobile-chapter-title'));
});

test('daily finance writes block chapter selection until the mounted form is available again', t => {
  const {moves, state} = fixture(t, 'daily');
  const picker = $('.phone-chapter-picker');
  state.saving = true;
  picker.click();
  assert.equal($('.phone-chapter-sheet'), null);
  assert.ok(!$('#app').inert);
  state.saving = false;
  picker.click();
  const destination = $$('[data-mobile-chapter-prompt]').at(-1);
  state.saving = true;
  destination.click();
  assert.equal(moves.length, 0);
  assert.ok(destination.isConnected);
  state.saving = false;
  destination.click();
  assert.deepEqual(moves, [destination.dataset.mobileChapterPrompt]);
  assert.equal($('#app').inert, false);
});

test('removed sections, live save states and disposing chapter controls without replacing inputs', t => {
  const {flow, show} = fixture(t, 'daily', {template: {
    disabledFields: ['sleep', 'energy', 'risk', 'journal'], questions: []
  }});
  const field = $('textarea');
  const status = $('.phone-review-meta [role="status"]');
  assert.equal(status.textContent, '未保存');
  assert.equal($('.save-state').hidden, true);
  assert.equal($('.phone-chapter-picker').textContent, '1 / 1');
  assert.equal($('#complete-record').hidden, false);
  for (const [state, label] of [['saving', '正在保存…'], ['error', '保存失败，请重试'], ['saved', '18:03 已保存'], ['dirty', '未保存']]) {
    flow.phoneChapters.setStatus(state, '18:03');
    assert.equal(status.textContent, label);
  }
  $('.phone-chapter-picker').click();
  assert.equal($$('.mobile-chapter-tab').length, 1);
  assert.equal($('.mobile-chapter-tab').dataset.mobileChapterPrompt, 'action');
  flow.phoneChapters.dispose();
  assert.equal($('.phone-review-meta,.phone-chapter-picker,.phone-chapter-sheet,.mobile-chapter-chrome'), null);
  assert.equal($('.daily-flow-head > time').textContent, '2026-12-13');
  assert.equal($('.save-state').hidden, false);
  assert.equal($('#app').inert, false);
  show(0);
  assert.equal($('textarea'), field);
  assert.equal($$('.phone-chapter-picker').length, 1);
});

test('historical drafts retain deletion only at the end and use the original year', t => {
  const {show, chapters} = fixture(t, 'weekly', {historical: true});
  assert.match($('.phone-review-meta time').textContent, /2025/);
  assert.equal($('.phone-review-meta [role="status"]').textContent, '非当前日期，仅可查看');
  assert.equal($('#delete-draft').hidden, true);
  show(chapters.length - 1);
  assert.equal($('#daily-finish').hidden, false);
  assert.equal($('#delete-draft').hidden, false);
  assert.equal($('#complete-record'), null);
});

test('a locked current record never reports an unsaved draft', t => {
  const {flow, show, chapters} = fixture(t, 'decision', {completed: true});
  flow.phoneChapters.setStatus('dirty');
  assert.equal($('.phone-review-meta [role="status"]').textContent, '已锁定，仅可查看');
  show(chapters.length - 1);
  assert.equal($('#daily-finish').hidden, false);
  assert.equal($('#delete-draft,#complete-record'), null);
});
