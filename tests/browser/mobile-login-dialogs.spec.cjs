const {test, expect} = require('@playwright/test');
const {startFixture} = require('./fixture.cjs');

let fixture;
test.beforeAll(async () => { fixture = await startFixture(); });
test.afterAll(async () => { await fixture?.stop(); });
test.use({viewport:{width:320, height:568}, hasTouch:true, isMobile:true, reducedMotion:'reduce'});

// Use a real tap on the currently visible screen. Locator.tap() would scroll the
// target into view and could hide the exact problem students encounter.
async function tapOnScreen(page, button) {
  const hit = await button.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    return {x, y, reachable: x >= 0 && x < innerWidth && y >= 0 && y < innerHeight
      && el.contains(document.elementFromPoint(x, y))};
  });
  expect(hit.reachable, 'Close button under the finger at ' + JSON.stringify(hit)).toBe(true);
  await page.touchscreen.tap(hit.x, hit.y);
}

test('pupil can dismiss the weekly summary and rewards announcement by touch and continue solving', async ({page, context}) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === fixture.origin
    ? route.continue() : route.abort());
  await context.addCookies([{name:'egest', value:fixture.student.token, url:fixture.origin, httpOnly:true, sameSite:'Lax'}]);
  await context.addInitScript(sid => {
    if (window === top) localStorage.setItem('egeshka.tour.v1.' + sid, '1');
  }, fixture.student.sid);
  // This announcement had an automatic campaign window; keep the normal login path testable after it expires.
  await page.clock.setFixedTime(new Date('2026-11-29T12:00:00Z'));
  await page.goto(fixture.origin);
  const weekly = page.locator('#forecastModal');
  await expect(weekly).toContainText('Вот что нового');
  await page.setViewportSize({width:568, height:320});
  await weekly.evaluate(el => { el.scrollTop = el.scrollHeight / 2; });
  await tapOnScreen(page, weekly.getByRole('button', {name:'Закрыть', exact:true}));
  await expect(weekly).toBeHidden();

  await page.setViewportSize({width:320, height:568});
  await page.reload();
  const pad = page.locator('#padOv');
  const close = pad.locator('[data-pad="close"]');
  await expect(close).toBeEnabled();
  await tapOnScreen(page, close);
  await expect(pad).toHaveCount(0);
  await page.locator('[data-pad-open]').first().tap();
  await page.setViewportSize({width:568, height:320});
  await expect(close).toBeEnabled();
  await tapOnScreen(page, close);
  await expect(pad).toHaveCount(0);
  await expect(weekly).toBeHidden();
  await page.locator('[data-hub-n="5"]').tap();
  await expect(page.locator('#cond')).toContainText('Пять');
});
