import assert from 'node:assert/strict';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {mountDateMarksPage} from '../public/date-marks-ui.js';
import {dateMarkLunar} from '../ui/lunar-calendar.js';
import {dateMarkDetails,dateMarksToday} from '../public/date-marks-domain.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const existing = {
  id: 'a5e416b1-bd99-4e71-82a2-eba16a9f6495',
  kind: 'countdown',
  title: '假期出发',
  date: '2099-06-10',
  note: '',
};
const another = {
  id: 'f126f088-83f8-4056-84ec-5d19362bbc69',
  kind: 'anniversary',
  title: '首次旅行',
  date: '2000-02-29',
  note: '另一页新增',
};

function fixture(testContext, respond, showCalendar, reviewRecords) {
  const dom = new JSDOM('<main id="workspace"></main><div id="modal-root"></div>', {url: 'https://example.test'});
  const {document, Event} = dom.window;
  const $ = selector => document.querySelector(selector);
  const workspace = $('#workspace');
  const modal = $('#modal-root');
  const calls = [];
  const notices = [];
  let busy = null;
  const closeModal = force => {
    if (!busy || force === true) modal.replaceChildren();
  };
  const controller = mountDateMarksPage(workspace, {
    lunarDates: dateMarkLunar,
    showCalendar,
    reviewRecords,
    render: (target, content) => { target.innerHTML = content; },
    request: (path, options, isCurrent) => {
      assert.equal(path, '/api/date-marks');
      calls.push({...options, isCurrent});
      return respond(options, calls);
    },
    openModal(content) {
      modal.innerHTML = content;
      modal.querySelector('[data-close]').addEventListener('click', closeModal);
    },
    closeModal,
    toast: message => notices.push(message),
    writeTask(form) {
      const current = () => modal.contains(form);
      let controls;
      return {
        current,
        begin() {
          if (busy || !current()) return false;
          busy = form;
          controls = [...form.elements].map(control => [control, control.disabled]);
          controls.forEach(([control]) => { control.disabled = true; });
          return true;
        },
        finish() {
          if (busy !== form) return;
          busy = null;
          if (current()) controls.forEach(([control, disabled]) => { control.disabled = disabled; });
        },
      };
    },
  });
  testContext.after(() => {
    controller.dispose();
    dom.window.close();
  });
  return {
    $, calls, notices, closeModal, controller, document,
    expireSession() { modal.innerHTML = '<form id="reauth-form"></form>'; },
    click: selector => $(selector).click(),
    change(selector,value,event='change') {
      $(selector).value=value;
      $(selector).dispatchEvent(new Event(event,{bubbles:true}));
    },
    submit: selector => $(selector).dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})),
  };
}

test('foreground sync leaves an unchanged calendar mounted and ignores reads overtaken by a date form', async t => {
  let respond = async () => ({revision:'r1', entries:[existing]});
  const renders = [];
  const f = fixture(t, () => respond(), (_, props) => { renders.push(props); });
  await settle();
  const sync = () => f.controller.refresh(() => true, []);
  await sync();
  assert.equal(renders.length, 1);
  respond = async () => ({revision:'r2', entries:[another]});
  await sync();
  assert.equal(renders.length, 2);
  assert.equal(renders.at(-1).entries[0].title, another.title);
  let release;
  respond = () => new Promise(resolve => { release = resolve; });
  const reading = sync();
  f.click('.date-marks-create');
  release({revision:'r3', entries:[]});
  await reading;
  assert.equal(renders.length, 2);
  assert.ok(f.$('#modal-root form'));
});

test('calendar and its adjacent agenda keep their hosts after adding the selected date', async t => {
  const renders = [];
  const reviewRecords = [{period:'2030-02-03',status:'verified'}];
  let disposed = false;
  const f = fixture(t, async options => ({revision:'r', entries:options.body?.entries || [existing]}), (host, props) => {
    renders.push({host, ...props});
    return {dispose() { disposed = true; }};
  }, reviewRecords);
  await settle();
  const initial = renders[0];
  const dashboard = f.$('.date-marks-dashboard');
  const sidebar = f.$('.date-marks-sidebar');
  const agendaHost = f.$('[data-date-agenda]');
  const upcomingHost = f.$('[data-date-upcoming]');
  assert.deepEqual([...dashboard.children], [initial.host, sidebar]);
  assert.deepEqual([...sidebar.children], [agendaHost, upcomingHost]);
  assert.equal(initial.host, f.$('[data-date-calendar]'));
  assert.equal(initial.agendaHost, agendaHost);
  assert.ok(upcomingHost.querySelector('.date-marks-upcoming'));
  assert.equal(dashboard.nextElementSibling, f.$('[data-date-contents]'));
  assert.equal(initial.today, dateMarksToday());
  assert.deepEqual(initial.entries,[existing]);
  assert.equal(initial.reviewRecords,reviewRecords);
  initial.onCreate('2030-02-03');
  assert.equal(f.$('#date-mark-date').value,'2030-02-03');
  f.$('#date-mark-title').value = '日历添加';
  f.submit('#date-mark-form');
  await settle();
  assert.equal(f.calls[1].body.entries.at(-1).date,'2030-02-03');
  assert.equal(renders.at(-1).host, initial.host);
  assert.equal(renders.at(-1).agendaHost, agendaHost);
  assert.equal(f.$('[data-date-agenda]'), agendaHost);
  assert.equal(f.$('[data-date-upcoming]'), upcomingHost);
  assert.equal(renders.at(-1).reviewRecords,reviewRecords);
  assert.equal(renders.at(-1).entries.at(-1).title,'日历添加');
  f.controller.dispose();
  assert.equal(disposed,true);
  initial.onCreate('2030-02-04');
  assert.equal(f.$('#date-mark-form'),null);
});

test('纪念日、生日与倒计时全部分类直接展开陈列，保存后保持可见并聚焦新记录', async t => {
  const f = fixture(t, async options => ({revision:'r', entries:options.body?.entries ?? [existing]}));
  await settle();
  const visiblePanels = () => [...f.document.querySelectorAll('[data-kind-panel]')].filter(panel => !panel.hidden).map(panel => panel.dataset.kindPanel);
  assert.deepEqual(visiblePanels(), ['anniversary', 'birthday', 'countdown']);
  assert.equal(f.$('#date-marks-kind'), null);
  assert.equal(f.$('.date-register-head h2').textContent, '光阴纪事');
  f.click('.is-birthday [data-date-action="create"]');
  f.$('#date-mark-title').value = '春游';
  f.change('#date-mark-kind', 'anniversary');
  f.submit('#date-mark-form');
  await settle();
  assert.deepEqual(visiblePanels(), ['anniversary', 'birthday', 'countdown']);
  assert.equal(f.document.activeElement.closest('[data-kind-panel]').dataset.kindPanel, 'anniversary');
  assert.equal(f.document.activeElement.closest('[data-kind-panel]').hidden, false);
});

test('上方按实际日期显示今天到第 30 天，删除和跨日后更新', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-29T09:00:00Z')});
  const entries=[
    {...existing,id:'tenth',title:'旅行出发',date:'2026-12-09'},
    {id:'lunar',kind:'birthday',calendar:'lunar',title:'农历生日',date:'1998-12-18',note:''},
    {...another,id:'today',title:'今天的周年',date:'2020-11-29'},
    {...existing,id:'past',title:'已过去的倒计时',date:'2026-11-28'},
    {...existing,id:'tomorrow',title:'明天交付',date:'2026-11-30'},
    {...existing,id:'third',title:'三天后开始',date:'2026-12-02'},
    {...existing,id:'fourth',title:'四天后开会',date:'2026-12-03'},
    {...existing,id:'day31',title:'跨日后进入近期范围',date:'2026-12-30'},
    {...existing,id:'day30',title:'第 30 天的安排',date:'2026-12-29'},
  ];
  const f=fixture(t,async options=>options.method==='PUT'
    ? {revision:'saved-1',entries:options.body.entries}
    : {revision:'test',entries});
  await settle();
  const titles=()=>[...f.document.querySelectorAll('.date-marks-upcoming-title')].map(node=>node.textContent);
  assert.equal(f.$('#date-marks-upcoming-title').textContent,'接下来 30 天');
  assert.deepEqual(titles(),['今天的周年','明天交付','三天后开始','四天后开会','农历生日','旅行出发','第 30 天的安排']);
  assert.equal(f.$('.date-marks-upcoming-row.is-nearest .date-marks-upcoming-days').textContent.trim(),'今天');
  assert.equal(f.$('.date-marks-upcoming-row.is-nearest time').dateTime,'2026-11-29');
  assert.match(f.$('.date-marks-upcoming-row.kind-birthday').textContent,/农历生日.*2026年12月8日/s);
  const expanded = [...f.document.querySelectorAll('.date-marks-upcoming-more li')];
  assert.equal(expanded.at(-1).querySelector('time').dateTime,'2026-12-29');
  assert.match(expanded.at(-1).textContent,/还有\s+30\s+天/);
  assert.ok(f.$('[data-mark-id="day31"]').closest('.date-mark-card'));
  assert.ok(f.$('[data-mark-id="past"]'));

  f.$('.date-marks-upcoming-more').open=true;
  f.click('[data-date-action="delete"][data-mark-id="today"]');
  f.submit('#date-mark-delete-form');
  await settle();
  assert.equal(f.$('.is-nearest .date-marks-upcoming-title').textContent,'明天交付');
  assert.equal(f.$('.is-nearest time').dateTime,'2026-11-30');
  assert.equal(f.$('.date-marks-upcoming-more').open,true);
  const summary = f.$('[data-date-upcoming] summary');
  summary.focus();
  assert.equal(f.document.activeElement, summary);
  t.mock.timers.setTime(Date.parse('2026-11-29T16:00:01Z'));
  f.document.dispatchEvent(new f.document.defaultView.Event('visibilitychange'));
  assert.equal(f.$('.is-nearest .date-marks-upcoming-days').textContent.trim(),'今天');
  assert.equal(titles().at(-1),'跨日后进入近期范围');
  assert.equal(f.$('.date-marks-upcoming-more').open,true);
  assert.equal(f.document.activeElement, f.$('[data-date-upcoming] summary'));
});

test('未来的公历纪念日和生日显示首次日期，过期倒计时仍标记为已过去', async t => {
  t.mock.timers.enable({apis:['Date'], now:new Date('2028-02-28T03:00:00Z')});
  const entries = [
    {...another, date:'2028-02-29'},
    {...another, id:'birthday', kind:'birthday', date:'2028-02-29'},
    {...existing, date:'2028-02-27'},
  ];
  const f = fixture(t, async () => ({revision:'initial', entries}));
  await settle();
  for (const kind of ['anniversary','birthday']) {
    const card = f.$('.is-' + kind + ' .date-mark-card');
    assert.doesNotMatch(card.textContent, /已越过目标日|原定于/);
    assert.equal(card.querySelector('.date-mark-next time').dateTime, '2028-02-29');
    assert.match(card.querySelector('.date-mark-metric').textContent, /还有1天/);
  }
  assert.match(f.$('.is-countdown .date-mark-card').textContent, /已越过目标日/);
});

test('农历生日可录入闰月，显示下次生日，编辑时转换到原公历日期', async t => {
  const f=fixture(t,async options=>options.method==='PUT'
    ? {revision:'saved-1',entries:options.body.entries}
    : {revision:'',entries:[]});
  await settle();
  f.click('[data-mark-kind="birthday"]');
  assert.equal(f.$('#date-mark-kind').value,'birthday');
  f.$('#date-mark-title').value='奶奶生日';
  f.change('#date-mark-calendar','lunar');
  f.change('#date-mark-lunar-year','2025','input');
  f.change('#date-mark-lunar-month','-6');
  f.change('#date-mark-lunar-day','5');
  assert.match(f.$('[data-date-conversion]').textContent,/2025年7月29日/);
  f.submit('#date-mark-form');
  await settle();
  const {entries:[entry]}=f.calls.at(-1).body;
  assert.equal(entry.date,'2025-07-29');
  assert.equal(entry.calendar,'lunar');
  const next=f.$('.is-birthday .date-mark-next time');
  assert.equal(next.dateTime,dateMarkDetails(entry,dateMarksToday(),dateMarkLunar).nextDate);
  assert.match(f.$('.is-birthday .date-mark-date').textContent,/农历 2025年闰六月初五/);

  f.click('.is-birthday [data-date-action="edit"]');
  assert.equal(f.$('#date-mark-lunar-month').value,'-6');
  f.change('#date-mark-calendar','solar');
  assert.equal(f.$('#date-mark-date').value,entry.date);
  f.change('#date-mark-calendar','lunar');
  assert.equal(f.$('#date-mark-lunar-day').value,'5');
  f.change('#date-mark-lunar-year','','input');
  f.change('#date-mark-lunar-year','202','input');
  f.change('#date-mark-lunar-year','2026','input');
  assert.equal(f.$('#date-mark-lunar-month').value,'6');
  assert.equal(f.$('#date-mark-lunar-day').value,'5');
  assert.match(f.$('[data-date-conversion]').textContent,/2026年7月18日/);
});

test('公历日期清空后切换农历，继续要求填写有效日期', async t => {
  const f = fixture(t,async () => ({revision: '', entries: []}));
  await settle();
  f.click('[data-mark-kind="birthday"]');
  assert.equal(f.controller.hasUnsavedDateForm(), false);
  f.$('#date-mark-title').value = '农历生日';
  f.change('#date-mark-date', '');
  f.change('#date-mark-calendar', 'lunar');
  assert.equal(f.$('#date-mark-lunar-year').value, '');
  assert.match(f.$('[data-date-conversion]').textContent, /请选择有效的农历日期/);
  f.submit('#date-mark-form');
  assert.equal(f.calls.length, 1);
  assert.equal(f.$('#date-mark-lunar-year').getAttribute('aria-invalid'), 'true');
  assert.equal(f.controller.hasUnsavedDateForm(), true);
  f.change('#date-mark-calendar', 'solar');
  assert.equal(f.$('#date-mark-date').value, '');
});

test('冲突后的重新登录继续保留尚未补齐的农历日期', async t => {
  const lunar = {...another, date: '2025-07-29', calendar: 'lunar'};
  const f = fixture(t, async (options, calls) => {
    if (calls.length === 1) return {revision: 'initial', entries: [lunar]};
    if (options.method === 'PUT') throw Object.assign(new Error('版本冲突'), {status: 409});
    f.expireSession();
    throw Object.assign(new Error('请重新登录'), {status: 401});
  });
  await settle();
  f.click('[data-date-action="edit"]');
  assert.equal(f.controller.hasUnsavedDateForm(), false);
  f.click('[data-avatar-group="birthday"]');
  f.click('input[name="avatarChoice"][value="avatar-05"]');
  f.$('#date-mark-note').value = '  需要保留这段编辑  ';
  f.submit('#date-mark-form');
  await settle();
  f.change('#date-mark-lunar-year', '', 'input');
  f.click('[data-date-refresh]');
  await settle();
  assert.equal(f.controller.hasUnsavedDateForm(), false);
  f.closeModal(true);
  assert.equal(f.controller.hasUnsavedDateForm(), true, '重新登录后待继续的草稿仍需离开提示');
  f.click('[data-date-action="resume"]');
  assert.equal(f.$('#date-mark-calendar').value, 'lunar');
  assert.equal(f.$('#date-mark-lunar-year').value, '');
  assert.equal(f.$('#date-mark-lunar-month').value, '-6');
  assert.equal(f.$('#date-mark-lunar-day').value, '5');
  assert.equal(f.$('input[name="avatarChoice"]:checked').value, 'avatar-05');
  assert.equal(f.$('#date-mark-note').value, '  需要保留这段编辑  ');
  assert.equal(f.controller.hasUnsavedDateForm(), true);
  assert.equal(f.$('[data-date-refresh]').hidden, false, '失败的冲突处理仍需读取最新列表');
});

test('重新登录后在本页删除原日期，再继续旧编辑不能直接还原已删除的条目', async t => {
  let data = {revision:'initial', entries:[existing]};
  const f = fixture(t, async (options, calls) => {
    if (calls.length === 2) {
      f.expireSession();
      throw Object.assign(new Error('请重新登录'), {status:401});
    }
    if (options.method === 'PUT') data = {revision:'deleted', entries:options.body.entries};
    return data;
  });
  await settle();
  f.click('[data-date-action="edit"]');
  f.$('#date-mark-note').value = '保留的备注';
  f.submit('#date-mark-form');
  await settle();
  f.closeModal(true);
  f.click('[data-date-action="delete"]');
  f.submit('#date-mark-delete-form');
  await settle();
  assert.equal(data.entries.length, 0);
  f.click('[data-date-action="resume"]');
  assert.equal(f.$('#date-mark-note').value, '保留的备注');
  f.submit('#date-mark-form');
  await settle();
  assert.equal(data.entries.length, 0, '恢复的编辑不能借用新版本直接覆盖');
  f.click('[data-date-refresh]');
  await settle();
  assert.equal(f.$('#date-mark-form button[type="submit"]').textContent, '另存为新日期');
  f.submit('#date-mark-form');
  await settle();
  assert.equal(data.entries.length, 1);
  assert.notEqual(data.entries[0].id, existing.id);
  assert.equal(f.controller.hasUnsavedDateForm(), false);
});

test('日期读取失败可重试，创建时验证字段且只提交一次，成功后聚焦新卡片', async t => {
  let finish;
  const f = fixture(t, async (options, calls) => {
    if (options.method === 'PUT') return new Promise(resolve => { finish = resolve; });
    if (calls.length === 1) throw new Error('暂时断开');
    return {revision: '', entries: []};
  });
  assert.equal(f.$('.date-marks-create').disabled, true);
  const dashboard = f.$('.date-marks-dashboard');
  assert.equal(dashboard.hidden, true);
  await settle();
  assert.match(f.$('[data-date-contents]').textContent, /暂时无法读取日期/);
  assert.equal(dashboard.hidden, true);
  f.click('[data-date-action="retry"]');
  await settle();
  assert.equal(f.$('.date-marks-create').disabled, false);
  assert.equal(dashboard.hidden, false);
  f.click('[data-date-action="create"][data-mark-kind="anniversary"]');
  const form = f.$('#date-mark-form');
  assert.equal(form.elements.kind.value, 'anniversary');
  assert.equal(f.controller.hasUnsavedDateForm(), false);
  f.submit('#date-mark-form');
  assert.equal(f.document.activeElement, form.elements.title);
  assert.equal(form.elements.title.getAttribute('aria-invalid'), 'true');
  assert.equal(f.calls.length, 2);

  form.elements.title.value = '  首次旅行  ';
  form.elements.date.value = '2000-02-29';
  form.elements.note.value = '留下一张纪念卡';
  assert.equal(f.controller.hasUnsavedDateForm(), true);
  f.submit('#date-mark-form');
  assert.equal(f.controller.hasUnsavedDateForm(), false);
  f.submit('#date-mark-form');
  const [write] = f.calls.filter(call => call.method === 'PUT');
  assert.equal(f.calls.filter(call => call.method === 'PUT').length, 1);
  assert.equal(write.body.revision, '');
  assert.equal(write.body.entries.length, 1);
  const [created] = write.body.entries;
  assert.match(created.id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(created, {id: created.id, avatar: 'anniversary-01', kind: 'anniversary', title: '首次旅行', date: '2000-02-29', note: '留下一张纪念卡'});
  assert.equal(form.elements.title.disabled, true);
  finish({revision: 'saved', entries: [created]});
  await settle();
  assert.equal(f.$('#date-mark-form'), null);
  assert.equal(f.$('.date-mark-section.is-anniversary h3').textContent, '首次旅行');
  assert.equal(f.$('.date-mark-section.is-anniversary .date-mark-date time').dateTime, '2000-02-29');
  assert.equal(f.document.activeElement, f.$('[data-date-action="edit"]'));
  assert.deepEqual(f.notices, ['已添加日期']);
});

test('冲突后保留填写，手动载入并保存时合并其他日期，删除需要二次确认', async t => {
  let writes = 0;
  const current = {...existing, avatar: 'avatar-06'};
  const f = fixture(t, async (options, calls) => {
    if (options.method !== 'PUT') return calls.length === 1
      ? {revision: 'initial', entries: [existing]}
      : {revision: 'concurrent', entries: [current, another]};
    if (++writes === 1) throw Object.assign(new Error('版本冲突'), {status: 409});
    return {revision: `saved-${writes}`, entries: options.body.entries};
  });
  await settle();
  f.click('[data-date-action="edit"]');
  const form = f.$('#date-mark-form');
  f.click('[data-avatar-group="birthday"]');
  f.click('input[name="avatarChoice"][value="avatar-08"]');
  form.elements.title.value = '本页填写的名称';
  form.elements.note.value = '修改后的备注';
  f.submit('#date-mark-form');
  await settle();
  assert.equal(form.elements.title.value, '本页填写的名称');
  assert.equal(form.elements.note.value, '修改后的备注');
  assert.equal(f.$('[data-date-refresh]').hidden, false);
  assert.equal(form.querySelector('button[type="submit"]').disabled, true);
  assert.equal(f.document.activeElement, f.$('[data-date-refresh]'));

  f.click('[data-date-refresh]');
  await settle();
  assert.match(f.$('[data-date-error]').textContent, /插画为棒球帽青年/);
  assert.equal(form.elements.title.value, '本页填写的名称');
  assert.equal(writes, 1);
  f.submit('#date-mark-form');
  await settle();
  assert.deepEqual(f.calls.filter(call => call.method === 'PUT')[1].body, {
    revision: 'concurrent',
    entries: [{...existing, avatar: 'avatar-08', title: '本页填写的名称', note: '修改后的备注'}, another],
  });
  assert.equal(f.$('.date-mark-section.is-countdown h3').textContent, '本页填写的名称');
  assert.equal(f.$('.date-mark-section.is-anniversary h3').textContent, another.title);

  const remove = `[data-date-action="delete"][data-mark-id="${existing.id}"]`;
  f.click(remove);
  assert.equal(f.controller.hasUnsavedDateForm(), false);
  assert.match(f.$('#modal-root h2').textContent, /删除倒计时/);
  f.click('[data-close]');
  assert.equal(writes, 2, '关闭确认框后保持已有日期');
  f.click(remove);
  f.submit('#date-mark-delete-form');
  await settle();
  assert.deepEqual(f.calls.filter(call => call.method === 'PUT')[2].body, {revision: 'saved-2', entries: [another]});
  assert.equal(f.$('.date-mark-section.is-countdown h3'), null);
  assert.equal(f.$('.date-mark-section.is-anniversary h3').textContent, another.title);
  assert.deepEqual(f.notices, ['已保存修改', '已删除日期']);
});

test('较早的保存请求不会覆盖已经更换的弹窗或列表', async t => {
  let finish;
  const f = fixture(t, async options => options.method === 'PUT'
    ? new Promise(resolve => { finish = resolve; })
    : {revision: 'initial', entries: [existing]});
  await settle();
  f.click('[data-date-action="edit"]');
  f.$('#date-mark-title').value = '较早的修改';
  f.submit('#date-mark-form');
  const write = f.calls.at(-1);
  assert.equal(write.isCurrent(), true);
  f.closeModal(true);
  f.click('[data-date-action="edit"]');
  f.$('#date-mark-title').value = '新弹窗内的内容';
  assert.equal(write.isCurrent(), false);
  finish({revision: 'later', entries: write.body.entries});
  await settle();
  assert.equal(f.$('#date-mark-title').value, '新弹窗内的内容');
  assert.equal(f.$('.date-mark-card h3').textContent, existing.title);
  assert.deepEqual(f.notices, []);
});

test('卡片右上角只显示填写的关系标签，圆形区域渲染卡通头像且编辑回填关系', async t => {
  const f = fixture(t, async options => options.method === 'PUT'
    ? {revision: 'saved-rel', entries: options.body.entries}
    : {revision: 'init', entries: [existing]});
  await settle();
  assert.equal(f.$('.date-mark-card .date-mark-pill'), null, '未填关系时不显示类型或今天标签');
  const existingAvatar = f.$('.date-mark-card .date-mark-stamp img');
  assert.ok(existingAvatar, '圆形区域应渲染卡通头像图片');
  assert.match(existingAvatar.getAttribute('src'), /^\/assets\/date-marks\/avatars\/countdown-\d{2}\.webp/);
  const legacySrc = existingAvatar.src;
  assert.equal(f.$('.date-mark-card .date-mark-stamp span'), null, '圆形区域不渲染公历月日文本');

  f.click('[data-date-action="create"][data-mark-kind="birthday"]');
  assert.deepEqual([...f.document.querySelectorAll('input[name="avatarChoice"]')].map(input => input.getAttribute('aria-label')),
    ['红发箍女孩','圆眼镜青年','双丸子头小朋友','银发奶奶','贝雷帽女孩','棒球帽青年','卷发小朋友','白胡子爷爷']);
  f.click('input[name="avatarChoice"][value="avatar-08"]');
  assert.equal(f.controller.hasUnsavedDateForm(), true);
  f.$('#date-mark-title').value = '父亲';
  f.$('#date-mark-relation').value = '  家人  ';
  f.$('#date-mark-date').value = dateMarksToday();
  f.submit('#date-mark-form');
  await settle();
  const birthdayCard = f.$('.is-birthday .date-mark-card');
  assert.equal(birthdayCard.querySelector('.date-mark-pill')?.textContent, '家人');
  assert.equal(birthdayCard.querySelector('.date-mark-stamp img').alt, '白胡子爷爷');
  assert.equal(f.$('.is-countdown .date-mark-stamp img').src, legacySrc);
  f.click('.is-birthday [data-date-action="edit"]');
  assert.equal(f.$('#date-mark-relation').value, '家人');
  assert.equal(f.$('input[name="avatarChoice"]:checked').value, 'avatar-08');
  assert.equal(f.controller.hasUnsavedDateForm(), false);
  f.click('input[name="avatarChoice"][value="avatar-04"]');
  f.submit('#date-mark-form');
  await settle();
  assert.equal(f.$('.is-birthday .date-mark-stamp img').alt, '银发奶奶');
  f.click('.is-countdown [data-date-action="edit"]');
  assert.equal(f.$('input[name="avatarChoice"]:checked').parentElement.querySelector('img').src, legacySrc);
});

test('新日期按类型建议插画，浏览分类不修改记录，跨类选图可保存并回填', async t => {
  const f = fixture(t, async options => ({revision:'r', entries:options.body?.entries ?? []}));
  await settle();
  f.click('.date-marks-create');
  const pickGroup = kind => f.click(`[data-avatar-group="${kind}"]`);
  const activeGroup = () => f.$('[data-avatar-group][aria-pressed="true"]').dataset.avatarGroup;
  const savedValue = () => new f.document.defaultView.FormData(f.$('#date-mark-form')).get('avatar');
  assert.equal(activeGroup(), 'countdown');
  assert.equal(savedValue(), 'countdown-01');
  assert.equal(f.document.querySelectorAll('[name="avatarChoice"]').length, 8);
  pickGroup('birthday');
  assert.equal(f.document.querySelectorAll('[name="avatarChoice"]').length, 8);
  assert.equal(f.$('[name="avatarChoice"]:checked'), null);
  assert.equal(f.controller.hasUnsavedDateForm(), false);
  assert.equal(savedValue(), 'countdown-01');
  f.change('#date-mark-kind','anniversary');
  assert.equal(activeGroup(), 'anniversary');
  assert.equal(savedValue(), 'anniversary-01');
  assert.equal(f.$('[name="avatarChoice"]:checked').value, 'anniversary-01');
  f.click('[value="anniversary-05"]');
  f.change('#date-mark-kind','countdown');
  assert.equal(activeGroup(), 'countdown');
  assert.equal(savedValue(), 'anniversary-05');
  assert.match(f.$('[data-avatar-current]').textContent, /花束/);
  f.$('#date-mark-title').value = '花艺展';
  f.submit('#date-mark-form');
  await settle();
  assert.equal(f.calls.at(-1).body.entries[0].avatar, 'anniversary-05');
  assert.equal(f.$('.is-countdown .date-mark-stamp img').alt, '花束');
  f.click('.is-countdown [data-date-action="edit"]');
  assert.equal(activeGroup(), 'anniversary');
  assert.equal(f.$('[name="avatarChoice"]:checked').value, 'anniversary-05');
  pickGroup('countdown');
  assert.equal(f.controller.hasUnsavedDateForm(), false);
  f.change('#date-mark-kind','birthday');
  assert.equal(savedValue(), 'anniversary-05');
});

test('新建日期点选默认插画后，切换日期类型保留该选择', async t => {
  const f = fixture(t, async () => ({revision:'r', entries:[]}));
  await settle();
  f.click('.date-marks-create');
  f.click('[name="avatarChoice"][value="countdown-01"]');
  f.change('#date-mark-kind','anniversary');
  assert.equal(f.$('[name="avatar"]').value, 'countdown-01');
});
