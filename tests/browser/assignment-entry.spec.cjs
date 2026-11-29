// Open the same teacher work from the pupil's plan and notification feed on the real app.
const {test, expect} = require('@playwright/test');
const {startFixture, seedBrowser} = require('./fixture.cjs');

test.use({reducedMotion: 'reduce', viewport: {width: 390, height: 844}});

test('a pupil sees one class entry and each notification opens its own active or expired assignment', async ({page, context, browser}) => {
  const fixture = await startFixture();
  const teacher = await browser.newContext();
  async function post(path, data) {
    const r = await teacher.request.post(fixture.origin + '/api/admin/' + path, {headers: {Origin: fixture.origin}, data});
    expect(r.status(), path).toBe(200);
    return r.json();
  }
  const row = page.locator('[data-step-key="asg"]');
  const teacherNav = page.locator('[data-mobile="teacher"]');
  const notices = page.locator('#forecastBody .nt-page');
  const notice = id => notices.locator(`[data-nt-go="asg"][data-nt-id="${id}"]`).last();
  const card = id => page.locator(`#trainer [data-assignment="${id}"]`);
  try {
    const account = fixture.teachers.find(t => t.email_ok && t.moderation === 'approved');
    await seedBrowser(teacher, fixture, 'teacher', account);
    const registration = await context.request.post(fixture.origin + '/api/login', {
      headers: {Origin: fixture.origin},
      data: {name: 'Проверочный Ученик', code: account.cookie, mode: 'register', consent: true, new_password: 'synthetic-student-password'},
    });
    expect(registration.status()).toBe(200);
    const member = await registration.json();
    const {id: cid} = await post('class/save', {name: 'Проверка подборок'});
    const work = {class_id: cid, tasks: [fixture.teacherTask]};
    const {id: home} = await post('assignment/save', {...work, title: 'Домашняя по графам', kind: 'home'});
    const strict = {...work, title: 'Вариант ЕГЭ', kind: 'self'};
    const {id: expired} = await post('assignment/save', strict);
    await post('assignment/save', {...strict, id: expired, due: Math.floor(Date.now() / 1000) - 3600});
    await seedBrowser(context, fixture, 'pupil', member);
    const live = page.waitForResponse(r => new URL(r.url()).pathname === '/api/live');
    await page.goto(fixture.origin);
    await expect(page.locator('.hub-plan')).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(teacherNav).toBeHidden();
    await live;

    await post('class/members', {class_id: cid, students: [member.sid]});
    await expect(row).toContainText('Новое');
    await expect(row).toContainText('осталось 1 задание');
    await expect(page.locator('[data-tile-key="asg"]')).toHaveCount(0);
    await expect(teacherNav).toBeVisible();
    await row.getByRole('button', {name: 'Открыть'}).click();
    await expect(card(home)).toContainText('Домашняя по графам');
    await expect(card(expired)).toHaveCount(0);
    await page.locator('[data-mobile="home"]').click();
    await expect(row).toBeVisible();
    await expect(row).not.toContainText('Новое');

    // Reproduce a notification present even though the initial assignments request failed.
    await page.route('**/api/assignments', route => route.fulfill({status: 503, json: {error: 'test offline'}}));
    await page.reload();
    await expect(row).toContainText('Не удалось обновить задания');
    await page.unroute('**/api/assignments');

    await page.locator('#bellBtn').click();
    await notice(expired).click();
    await expect(card(expired)).toContainText('Вариант ЕГЭ');
    await expect(card(expired)).toContainText('срок прошёл');
    await expect(card(expired).getByRole('button', {name: 'Начать'})).toHaveCount(0);
    await expect(card(home)).toHaveCount(0);
    await page.getByRole('button', {name: 'Все задания от учителя'}).click();
    await expect(page.locator('[data-asg-tab="done"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(card(expired)).toBeVisible();

    await page.locator('#bellBtn').click();
    await expect(notice(home)).toBeVisible();
    await page.route('**/api/assignments', route => route.fulfill({status: 503, json: {error: 'test offline'}}));
    await notice(home).click();
    await expect(page.locator('#trainer [role="alert"]')).toContainText('Не удалось загрузить подборку');
    await expect(page.locator('#trainer')).not.toContainText('больше недоступна');
    await page.unroute('**/api/assignments');
    await page.getByRole('button', {name: 'Повторить загрузку'}).click();
    await expect(card(home)).toContainText('Домашняя по графам');
    await card(home).getByRole('button', {name: 'Начать'}).click();
    await expect(page.locator('#cond')).toContainText('Пять');

    await page.locator('[data-mobile="home"]').click();
    await page.locator('#bellBtn').click();
    await expect(notice(expired)).toBeVisible();
    // Withdrawal after the feed was loaded must not open a different work from this class.
    let resumeRead, signalRead;
    const hold = new Promise(resolve => { resumeRead = resolve; });
    const requested = new Promise(resolve => { signalRead = resolve; });
    await page.route('**/api/assignments', async route => { signalRead(); await hold; await route.continue(); });
    try {
      await notice(expired).click();
      await requested;
      await expect(page.locator('#trainer')).toContainText('Загружаем подборку');
      await post('assignment/delete', {id: expired});
    } finally {
      resumeRead();
    }
    await expect(page.locator('#trainer')).toContainText('подборка больше недоступна');
    await expect(card(home)).toHaveCount(0);
    await page.unroute('**/api/assignments');
    await page.locator('[data-mobile="home"]').click();
    await post('class/members', {class_id: null, students: [member.sid]});
    await expect(row).toHaveCount(0);
    await expect(teacherNav).toBeHidden();
  } finally {
    await teacher.close();
    await fixture.stop();
  }
});
