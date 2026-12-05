const {test, expect} = require('@playwright/test');
const {startFixture, seedBrowser} = require('./fixture.cjs');

test.use({timezoneId:'America/Los_Angeles'});
let fixture;
const periods = [
  ['day', 'дня', [1000, 500, 250]],
  ['week', 'недели', [5000, 2500, 1000]],
  ['month', 'месяца', [30000, 20000, 10000]],
];
const leagues = [
  [3000, 1500, 750],
  [5000, 2500, 1250],
  [10000, 5000, 2500],
  [15000, 7500, 3750],
];

test.beforeAll(async () => { fixture = await startFixture(); });
test.afterAll(async () => { await fixture?.stop(); });

// Amounts shown now: a share of the full prize by pupils with points, out of a class of 30.
const scaled = (awards, people, full) => awards.map(n => Math.floor(n * Math.min(Math.max(people, 1), full) / full));

async function checkPrizes(panel, heading, awards, board) {
  expect(board.prizes_full).toEqual(awards);
  expect(board.prize_full_people).toBe(30);
  expect(board.prizes).toEqual(scaled(awards, board.prize_people, 30));
  if (board.prize_people < 30) await expect(panel.locator('p')).toContainText('полные — от 30');
  expect(board.metric).toBe('score');
  await expect(panel).toContainText('0 очков');
  // A remote pupil sees the payout deadline in school time, regardless of device timezone.
  await expect(panel.locator('p')).toContainText(/00:00\s*МСК/);
  await expect(panel.getByRole('heading', {name:heading, exact:true})).toBeVisible();
  await expect(panel.locator('dt')).toHaveText(['1-е место', '2-е место', '3-е место']);
  const amounts = panel.locator('dd');
  await expect(amounts).toHaveCount(3);
  const shown = (await amounts.allTextContents()).map(s => s.replace(/\s/g, ''));
  expect(shown).toEqual(board.prizes.map(n => n + '₿'));
  // Every amount must be readable without horizontal scrolling at phone width.
  expect(await amounts.evaluateAll(nodes => nodes.every(el => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  }))).toBe(true);
}

test('pupil sees the advertised calendar and league prizes, separately from streaks and class rewards', async ({browser, context, page}, testInfo) => {
  const teacher = await browser.newContext();
  try {
    await seedBrowser(teacher, fixture, 'teacher', fixture.principal);
    async function post(path, data) {
      const response = await teacher.request.post(fixture.origin + '/api/admin/' + path, {headers:{Origin:fixture.origin}, data});
      expect(response.status(), path).toBe(200);
      return response.json();
    }
    const school = await post('class/save', {name:'Призовой класс'});
    await post('class/members', {class_id:school.id, students:[fixture.student.sid]});
    await post('class/goal', {id:school.id, battle:true});
  } finally { await teacher.close(); }

  await seedBrowser(context, fixture);
  const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/leaderboard' && r.ok());
  await page.goto(fixture.origin);
  const {boards} = await (await response).json();
  await page.locator('[data-hub-go="league"]').click();
  const wrap = page.locator('#forecastBody .lb-wrap');
  const prizes = wrap.locator('.lb-body .lb-prizes');

  for (const width of [1280, 320]) {
    await page.setViewportSize({width, height:780});
    for (const [tab, period, awards] of periods) {
      await wrap.locator('[data-lbtab="' + tab + '"]').click();
      await checkPrizes(prizes, 'Награды по итогам ' + period, awards, boards[tab]);
      await expect(wrap.locator('.lb-body .lb-legend')).toContainText('(XP + заработанные за учёбу ₿) / 2 × доля заданий без ошибок');
      await expect(page.locator('#forecastBody')).not.toContainText(/определяется по XP|определяется опытом/i);
      if (tab === 'month') {
        await prizes.scrollIntoViewIfNeeded();
        await page.screenshot({path:testInfo.outputPath('monthly-prizes-' + width + '.png')});
      }
    }
    await wrap.locator('[data-lbtab="league"]').click();
    for (const [idx, awards] of leagues.entries()) {
      await wrap.locator('[data-lgview="' + idx + '"]').click();
      await expect(wrap.locator('.lg-head')).toContainText(boards.leagues[idx].name);
      await checkPrizes(prizes, 'Награды по итогам недели в лиге', awards, boards.leagues[idx]);
      await expect(prizes).not.toContainText('Если сохранишь');
    }
    await wrap.locator('[data-lbtab="fire"]').click();
    await expect(prizes).toHaveCount(0);
    await expect(wrap.locator('.lb-body')).not.toContainText('₿');
    await wrap.locator('[data-lbtab="classes"]').click();
    await expect(prizes).toHaveCount(0);
    await expect(wrap.locator('.lb-body')).toContainText('Призовой класс');
    await expect(wrap.locator('.lb-body')).toContainText('Приз делится поровну');
  }

  // A ranked pupil sees a conditional projection matching their real place on the board.
  const check = await context.request.post(fixture.origin + '/api/check', {
    headers:{Origin:fixture.origin}, data:{task:fixture.task, answer:'12'},
  });
  expect((await check.json()).correct).toBe(true);
  const updated = page.waitForResponse(r => new URL(r.url()).pathname === '/api/leaderboard' && r.ok());
  await page.reload();
  const earned = (await (await updated).json()).boards;
  for (const [key] of periods) {
    const me = earned[key].me;
    expect(me.acc).toBe(100);
    expect(me.value).toBeGreaterThan(0);
    // The one correctly solved fixture task earns different XP and ranking points.
    expect(Math.abs(me.value - (me.xp + me.btc) / 2)).toBeLessThanOrEqual(0.5);
    expect(me.value).not.toBe(me.xp);
  }
  const monthly = earned.month;
  await page.locator('[data-hub-go="league"]').click();
  await wrap.locator('[data-lbtab="month"]').click();
  const projection = (await prizes.locator('p').innerText()).replace(/\s/g, '');
  expect(monthly.prize_place).toBe(monthly.me.place);  // the only pupil, who solved a task
  expect(projection).toContain('Еслисохранишь' + monthly.prize_place + '-епризовоеместо,получишь' + monthly.prizes[monthly.prize_place - 1] + '₿');
});
