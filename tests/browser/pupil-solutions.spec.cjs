const {test, expect} = require('@playwright/test');
const {startFixture, seedBrowser} = require('./fixture.cjs');

let fixture;
test.beforeAll(async () => { fixture = await startFixture(); });
test.afterAll(async () => { await fixture?.stop(); });

async function post(context, path, data) {
  const response = await context.request.post(fixture.origin + path, {headers: {Origin: fixture.origin}, data});
  expect(response.status(), path).toBe(200);
  return response.json();
}

async function register(context, name) {
  const teacher = fixture.teachers.find(t => t.email_ok && t.moderation === 'approved');
  const pupil = await post(context, '/api/login', {
    name, mode:'register', code:teacher.cookie, consent:true, new_password:'synthetic-solution-password',
  });
  await seedBrowser(context, fixture, 'pupil', pupil);
  return pupil;
}

async function openOrdinary(page, number = 5) {
  await page.goto(fixture.origin);
  await page.locator('[data-hub-n="' + number + '"]').click();
  await page.locator('#pyBtn').click();
}

async function openAssignment(page, id, start = false) {
  await page.goto(fixture.origin);
  await page.locator('[data-step-key="asg"] button').click();
  await page.locator('[data-assignment="' + id + '"] [data-asg]').click();
  if (start) await page.locator('#wkStart').click();
  await expect(page.locator('#cond')).toContainText('Пять');
  const restoring = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === 'GET' && url.pathname === '/api/solution'
      && url.searchParams.get('assignment') === String(id) && url.searchParams.get('draft') === '1';
  });
  await page.locator('#pyBtn').click();
  const restored = await restoring;
  expect(restored.ok()).toBe(true);
  return restored.json();
}

function savedDraft(page, code) {
  return page.waitForResponse(response => {
    const request = response.request();
    if (new URL(response.url()).pathname !== '/api/solution' || request.method() !== 'POST') return false;
    const payload = request.postDataJSON();
    return payload.draft && payload.code === code && response.ok();
  }, {timeout:15000});
}

test('ordinary Python keeps unfinished code after reload and when the pupil changes device', async ({page, context, browser}) => {
  const pupil = await register(context, 'Ученик Черновика');
  const second = await browser.newContext();
  try {
    await openOrdinary(page);
    const early = 'values = [3, 4]\n';
    await page.locator('#pyCode').fill(early);
    // Reload immediately, without checking an answer or explicitly saving.
    await openOrdinary(page);
    await expect(page.locator('#pyCode')).toHaveValue(early);

    const updated = early + 'print(sum(values))';
    const save = savedDraft(page, updated);
    await page.locator('#pyCode').fill(updated);
    await save;
    const otherLogin = await post(second, '/api/login', {name:'Ученик Черновика', password:'synthetic-solution-password'});
    expect(otherLogin.sid).toBe(pupil.sid);
    expect(otherLogin.token).not.toBe(pupil.token);
    await seedBrowser(second, fixture, 'pupil', otherLogin);
    const other = await second.newPage();
    await openOrdinary(other);
    await expect(other.locator('#pyCode')).toHaveValue(updated);
    await openOrdinary(other, 6);
    await expect(other.locator('#pyCode')).toHaveValue('');
    await openOrdinary(other);
    await expect(other.locator('#pyCode')).toHaveValue(updated);
    const clearing = savedDraft(other, '');
    await other.locator('#pyCode').fill('');
    await clearing;
    // The first device still holds its previous copy. On return it must pick up the deletion.
    await openOrdinary(page);
    await expect(page.locator('#pyCode')).toHaveValue('');
  } finally { await second.close(); }
});

test('homework, practice and independent work preserve their own drafts and attach only the submitted code', async ({page, context, browser}) => {
  const pupil = await register(context, 'Ученик Трёх Работ');
  const teacher = await browser.newContext();
  const second = await browser.newContext();
  try {
    await seedBrowser(teacher, fixture, 'teacher', fixture.teachers.find(t => t.email_ok && t.moderation === 'approved'));
    const {id: classId} = await post(teacher, '/api/admin/class/save', {name:'Класс решений'});
    await post(teacher, '/api/admin/class/members', {class_id:classId, students:[pupil.sid]});
    const issue = (kind, title) => post(teacher, '/api/admin/assignment/save', {
      class_id:classId, kind, title, tasks:[fixture.teacherTask],
    });
    // Both open assignments already contain the ordinary exercise. Neither is solved by that lesson.
    const home = await issue('home', 'Домашняя');
    const practice = await issue('practice', 'Практическая');
    await seedBrowser(second, fixture, 'pupil', pupil);
    const other = await second.newPage();
    const ordinary = 'print("обычный урок")';
    await openOrdinary(page);
    await page.locator('#pyCode').fill(ordinary);
    await page.locator('#answerInputs input').fill('12');
    await page.locator('#checkBtn').click();
    await expect(page.locator('#feedback')).toContainText('Верно!');

    for (const [kind, title, work] of [['home', 'Домашняя', home], ['practice', 'Практическая', practice], ['self', 'Самостоятельная']]) {
      // Strict work blocks ordinary checks for the same task from the moment it is issued.
      const {id} = work || await issue(kind, title);
      expect(await openAssignment(page, id, kind === 'self')).toMatchObject({code:''});
      await expect(page.locator('#pyCode')).toHaveValue('');
      const source = 'print("' + title + '")';
      const save = savedDraft(page, source);
      await page.locator('#pyCode').fill(source);
      await save;
      expect(await openAssignment(other, id)).toMatchObject({code:source});
      await expect(other.locator('#pyCode')).toHaveValue(source);
      await other.locator('#answerInputs input').fill('12');
      await other.locator('#checkBtn').click();
      if (kind === 'self') {
        await expect(other.locator('#wkYes')).not.toHaveText('Сдать без решения');
        await other.locator('#wkYes').click();
        await expect(other.locator('#feedback')).toContainText('Ответ сдан');
        await other.locator('#wkFinishBtn').click();
        await other.locator('#wkYes').click();
        await expect(other.locator('#trainer')).toContainText('Результат: 100%');
        await post(teacher, '/api/admin/asg/close', {id});
        await other.locator('[data-review="' + id + '"]').click();
        await other.getByText('Твоё решение (код)', {exact:true}).click();
        await expect(other.locator('#forecastBody pre.tsol:visible')).toHaveText(source);
      } else {
        await expect(other.locator('#feedback')).toContainText('Верно!');
      }
    }
    await openOrdinary(other);
    await expect(other.locator('#pyCode')).toHaveValue(ordinary);
    // These history rows refer to the same bank task, but each submission has its own source.
    await other.goto(fixture.origin);
    await other.locator('[data-tile-key="history"]').click();
    await other.locator('[data-hf="asg"]').click();
    const history = other.locator('.hist-row .hist-open');
    await expect(history).toHaveCount(2);
    const expectSource = async title => {
      const editor = other.locator('#pyCode');
      if (!await editor.isVisible()) await other.locator('#pyBtn').click();
      await expect(editor).toBeVisible();
      await expect(editor).toHaveValue('print("' + title + '")');
    };
    for (const [index, title] of ['Практическая', 'Домашняя'].entries()) {
      await history.nth(index).click();
      await expectSource(title);
      await other.locator('#pyClose').click();
      await other.goBack();
      await expect(history).toHaveCount(2);
      if (index === 0) {
        await other.goForward();
        await expectSource(title);
        await other.locator('#pyClose').click();
        await other.goBack();
        await expect(history).toHaveCount(2);
      }
    }
  } finally {
    await Promise.all([second.close(), teacher.close()]);
  }
});

test('an exam saves its own unfinished Python for each slot and resumes after reload', async ({page, context, browser}) => {
  const pupil = await register(context, 'Ученик Варианта');
  const second = await browser.newContext();
  try {
    await openOrdinary(page);
    await page.locator('#pyCode').fill('print("тренировка")');
    await page.locator('#answerInputs input').fill('12');
    await page.locator('#checkBtn').click();
    await expect(page.locator('#feedback')).toContainText('Верно!');

    await page.goto(fixture.origin);
    await page.locator('[data-tile-key="exam"]').click();
    await page.locator('#exhNew').click();
    const starting = page.waitForResponse(r => new URL(r.url()).pathname === '/api/exam/start');
    await page.locator('#exStart').click();
    const {exam_id, items} = await (await starting).json();
    const item = '.ex-nav-btn[title^="Задание 5"]';
    await page.locator(item).click();
    await expect(page.locator('#cond')).toContainText('Пять');
    await page.locator('#pyBtn').click();
    await expect(page.locator('#pyCode')).toHaveValue('');
    const source = 'subtotal = 12  # вариант';
    const save = savedDraft(page, source);
    await page.locator('#pyCode').fill(source);
    await save;

    await seedBrowser(second, fixture, 'pupil', pupil);
    const slot = items.findIndex(x => Number(x.n) === 5);
    expect(slot).toBeGreaterThanOrEqual(0);
    const query = new URLSearchParams({task:items[slot].id, exam:exam_id, slot, draft:1});
    const persisted = await second.request.get(fixture.origin + '/api/solution?' + query);
    expect(await persisted.json()).toMatchObject({code:source});
    await page.reload();
    await page.locator(item).click();
    await page.locator('#pyBtn').click();
    await expect(page.locator('#pyCode')).toHaveValue(source);
    await page.locator('.ex-nav-btn[title^="Задание 6"]').click();
    await expect(page.locator('#pyCode')).toHaveValue('');
    await page.locator(item).click();
    await expect(page.locator('#pyCode')).toHaveValue(source);
  } finally { await second.close(); }
});

test('practice navigation keeps first-try, second-try, pending and incorrect answers inside their own assignment', async ({page, context, browser}) => {
  const pupil = await register(context, 'Ученик Проверки Номеров');
  const teacher = await browser.newContext();
  const second = await browser.newContext();
  try {
    await seedBrowser(teacher, fixture, 'teacher');
    await seedBrowser(second, fixture, 'pupil', pupil);
    const {id: classId} = await post(teacher, '/api/admin/class/save', {name:'Навигация по заданиям'});
    await post(teacher, '/api/admin/class/members', {class_id:classId, students:[pupil.sid]});
    const issue = (kind, title) => post(teacher, '/api/admin/assignment/save', {
      class_id:classId, kind, title, tasks:['b:5', 'b:6', 'fip:02143E', 'b:g'],
    });
    const practice = await issue('practice', 'Практика с попытками');
    const home = await issue('home', 'Новая домашняя с теми же задачами');
    async function open(target, id, closed = false) {
      await target.goto(fixture.origin);
      await target.locator('[data-step-key="asg"] button').click();
      if (closed) await target.locator('[data-asg-tab="done"]').click();
      await target.locator('[data-assignment="' + id + '"] [data-asg]').click();
      await expect(target.locator('#pkNav [data-pk-go]')).toHaveCount(4);
    }
    const buttons = target => target.locator('#pkNav [data-pk-go]');
    async function submit(answer) {
      await page.locator('#answerInputs input').fill(answer);
      const checked = page.waitForResponse(r => new URL(r.url()).pathname === '/api/check' && r.request().method() === 'POST');
      await page.locator('#checkBtn').click();
      expect((await checked).status()).toBe(200);
    }
    async function states(target, expected) {
      for (const [i, status] of expected.entries()) {
        const chip = buttons(target).nth(i);
        if (status) await expect(chip).toHaveClass(new RegExp('(?:^|\\s)' + status + '(?:\\s|$)'));
        else await expect(chip).not.toHaveClass(/\b(ok|half|bad|pend)\b/);
      }
    }
    await open(page, practice.id);
    await expect(page.locator('#cond')).toContainText('Пять');
    await submit('12');
    await states(page, ['ok', null, null, null]);
    await buttons(page).nth(1).click();
    await submit('99');
    await states(page, ['ok', 'pend', null, null]);
    await buttons(page).nth(2).click();
    await states(page, ['ok', 'pend', null, null]);
    await buttons(page).nth(1).click();
    await page.reload();  // Closing the page on a first miss must leave the second attempt available.
    const other = await second.newPage();
    await open(other, practice.id);
    await states(other, ['ok', 'pend', null, null]);

    await open(page, practice.id);
    await buttons(page).nth(1).click();
    await submit('7');
    await states(page, ['ok', 'half', null, null]);
    await buttons(page).nth(2).click();
    await submit('98');
    await submit('99');
    await states(page, ['ok', 'half', 'bad', null]);
    await open(other, practice.id);
    await states(other, ['ok', 'half', 'bad', null]);
    for (const [i, label] of ['с первой попытки', 'со второй попытки', 'неверно', 'ещё не решено'].entries()) {
      await expect(buttons(other).nth(i)).toHaveAttribute('title', new RegExp(label));
    }
    const colours = await buttons(other).evaluateAll(chips =>
      chips.slice(0, 3).map(el => getComputedStyle(el).backgroundColor));
    expect(new Set(colours).size).toBe(3);
    await open(page, home.id);
    await states(page, [null, null, null, null]);

    // A pupil can still train on a closed assignment. Its navigation shows
    // the new practice, while the result used by the teacher stays frozen.
    await post(teacher, '/api/admin/asg/close', {id:home.id});
    await open(page, home.id, true);
    await buttons(page).nth(0).click();
    await submit('12');
    await states(page, ['ok', null, null, null]);
    await open(other, home.id, true);
    await states(other, ['ok', null, null, null]);
    const assignments = await (await context.request.get(fixture.origin + '/api/assignments')).json();
    expect(assignments.assignments.find(a => a.id === home.id).score.tried).toBe(0);
  } finally {
    await teacher.close();
    await second.close();
  }
});
