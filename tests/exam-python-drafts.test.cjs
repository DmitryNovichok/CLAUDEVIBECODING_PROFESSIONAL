const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const source = readFileSync('src/app/05-exam.js', 'utf8');

function harness(server) {
  const noop = () => {};
  const element = { addEventListener: noop };
  const byId = new Map([['same', { id: 'same', n: 24 }]]);
  let sequence = 0;
  const context = vm.createContext({
    SERVER: server, RULES: { exam_sec: 3600 }, byId, cur: null, window: {},
    $: () => element, trainerEl: element, document: element, openForecast: noop,
    abandonCurrent: noop, leaveCourse: noop, closeForecast: noop, renderSidebar: noop,
    exStrictEnter: noop, setInterval: noop, clearInterval: noop, setTimeout: noop, clearTimeout: noop,
    writeJSON: noop, examKey: () => 'exam', netError: error => { throw error; },
    api: async () => ({
      exam_id: 'run-' + ++sequence, items: [{ id: 'gone' }, { id: 'same' }, { id: 'same' }],
    }),
    needHtml: () => true, htmlWait: noop,
    Date: { now: () => 1700000000000 },
  });
  vm.runInContext(source, context);
  context.pickVariant = () => [{ id: 'same', n: 24 }];
  return context;
}

test('exam drafts preserve server slots, isolate repeated tasks and retain the first legacy key', async () => {
  const app = harness(true);
  await app.beginExam();
  const exam = JSON.parse(vm.runInContext('JSON.stringify(EX)', app));
  assert.deepEqual(exam.items.map(item => item.slot), [1, 2]);
  const first = app.examPythonDraft(exam, 'same');
  assert.equal(first, 'exam:run-1:same');
  assert.equal(app.examPythonDraft(exam, 'another-task'), null);
  exam.cur = 1;
  const second = app.examPythonDraft(exam, 'same');
  assert.notEqual(second, first);
  assert.equal(app.examPythonDraft(JSON.parse(JSON.stringify(exam)), 'same'), second);
  await app.beginExam();
  assert.notEqual(vm.runInContext("examPythonDraft(EX, 'same')", app), first);
});

test('offline variants starting in the same millisecond get separate drafts', async () => {
  const app = harness(false);
  await app.beginExam();
  const first = vm.runInContext("examPythonDraft(EX, 'same')", app);
  await app.beginExam();
  assert.notEqual(vm.runInContext("examPythonDraft(EX, 'same')", app), first);
});

test('an exam condition that arrives after leaving cannot reopen the old editor', async () => {
  const app = harness(true);
  let loaded;
  app.htmlWait = (_tasks, callback) => { loaded = callback; };
  await app.beginExam();
  app.renderExam = () => assert.fail('old exam redrawn');
  vm.runInContext('examShown = false', app);
  loaded();
  vm.runInContext('EX = null', app);
  loaded();
});

test('exam submission flushes drafts under the same exam identity', async () => {
  for (const leaveDuringFlush of [false, true]) {
    const app = harness(true);
    await app.beginExam();
    const events = [];
    let finishFlush;
    Object.assign(app, {
      confirm: () => true,
      $$: () => [],
      pyFlushBeforeFinish(deadline) {
        assert.equal(deadline, 1700000000000 + 3600000);
        events.push('flush');
        return new Promise(resolve => { finishFlush = resolve; });
      },
      api: async (path, payload) => { events.push(path); assert.equal(payload.exam_id, 'run-1'); return {}; },
      document: { body: { classList: { remove() {} } } },
      storage: null, exStrictLeave() {}, recordExam() {}, renderExamResult() {},
    });
    const pending = app.finishExam(false);
    assert.deepEqual(events, ['flush']);
    if (leaveDuringFlush) vm.runInContext('EX = null', app);
    finishFlush();
    await pending;
    assert.deepEqual(events, leaveDuringFlush ? ['flush'] : ['flush', 'exam/finish']);
  }
});
