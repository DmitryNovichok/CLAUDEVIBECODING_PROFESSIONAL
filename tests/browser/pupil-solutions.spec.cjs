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
  await page.locator('[data-tile-key="asg"]').click();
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
    const query = new URLSearchParams({task:fixture.task, exam:exam_id, slot:items.findIndex(x => x.id === fixture.task), draft:1});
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
