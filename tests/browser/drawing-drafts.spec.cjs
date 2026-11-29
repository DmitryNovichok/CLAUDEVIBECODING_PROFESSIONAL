const {test, expect} = require('@playwright/test');
const {startFixture, seedBrowser} = require('./fixture.cjs');

test('drawings stay with the pupil and the work after reload', async ({browser, context, page}) => {
  const fixture = await startFixture();
  const teacher = await browser.newContext();
  const post = async (path, data) => {
    const response = await teacher.request.post(fixture.origin + path, {headers: {Origin: fixture.origin}, data});
    expect(response.status(), path).toBe(200);
    return response.json();
  };
  try {
    const [pupil, classmate] = fixture.participants;
    await seedBrowser(teacher, fixture, 'teacher');
    const group = await post('/api/admin/class/save', {name:'Доски'});
    await post('/api/admin/class/members', {class_id:group.id, students:[pupil.sid, classmate.sid]});
    const homework = await post('/api/admin/assignment/save', {
      class_id:group.id, kind:'home', title:'Новая доска', tasks:[fixture.teacherTask],
    });
    await seedBrowser(context, fixture, 'pupil', pupil);

    async function openTask(assignment) {
      await page.goto(fixture.origin);
      if (assignment) {
        await page.locator('[data-step-key="asg"] button').click();
        await page.locator('[data-assignment="' + assignment + '"] [data-asg]').click();
      } else await page.locator('[data-hub-n="5"]').click();
      await expect(page.locator('#cond')).toContainText('Пять');
    }

    async function draw(canvas) {
      await canvas.scrollIntoViewIfNeeded();
      const box = await canvas.boundingBox();
      const x = box.x + 25, y = box.y + 30;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 40, y + 5);
      await page.mouse.up();
    }
    const marker = page.locator('#cond .mark-canvas');
    const board = page.locator('#bdCanvas');
    const hasRed = canvas => canvas.evaluate(el => {
      const pixels = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 180 && pixels[i+1] < 120 && pixels[i+2] < 120 && pixels[i+3] > 100) return true;
      }
      return false;
    });
    async function checkDrawings(assignment, visible) {
      await openTask(assignment);
      await expect.poll(() => hasRed(marker)).toBe(visible);
      await page.locator('#bdBtn').click();
      await expect.poll(() => hasRed(board)).toBe(visible);
    }

    await openTask();
    await page.locator('#markBtn').click();
    await draw(marker);
    await expect.poll(() => hasRed(marker)).toBe(true);
    await page.locator('#bdBtn').click();
    await page.locator('[data-bd-color="#ef4444"]').click();
    await draw(board);
    await expect.poll(() => hasRed(board)).toBe(true);
    await checkDrawings(homework.id, false);
    await checkDrawings(null, true);

    // Same physical browser and origin, different authenticated pupil.
    await page.locator('#bdClose').click();
    await page.locator('#avaBtn').click();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#logoutBtn').click();
    await expect(page.locator('#loginModal')).toBeVisible();
    await seedBrowser(context, fixture, 'pupil', classmate);
    await checkDrawings(null, false);
  } finally {
    await teacher.close();
    await fixture.stop();
  }
});
