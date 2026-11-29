const {test, expect} = require('@playwright/test');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const {startFixture, seedBrowser} = require('./fixture.cjs');

let fixture;
const title = 'Графы и измерения';
const tasks = ['b:sheet-roads', 'b:sheet-signal', 'b:sheet-schedule'];

test.beforeAll(async () => { fixture = await startFixture({handout:true}); });
test.afterAll(async () => { await fixture?.stop(); });

async function post(context, path, data) {
  const response = await context.request.post(fixture.origin + path, {headers:{Origin:fixture.origin}, data});
  expect(response.status(), path).toBe(200);
  return response.json();
}

async function downloadHandout(page, button, path, method) {
  const responseEvent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/admin/asg/pdf'
    && r.request().method() === method);
  const downloading = page.waitForEvent('download');
  await button.click();
  const [response, file] = await Promise.all([responseEvent, downloading]);
  expect(response.status()).toBe(200);
  const headers = response.headers();
  expect(headers['content-type']).toMatch(/^application\/pdf(?:;|$)/i);
  expect(headers['content-disposition']).toMatch(/^attachment;/i);
  expect(headers['cache-control']).toContain('no-store');
  expect(file.suggestedFilename()).toBe(title + '.pdf');
  await file.saveAs(path);
  expect((await fs.readFile(path)).subarray(0, 5).toString()).toBe('%PDF-');
}

function assertStudentCopy(path) {
  // Inspect the real PDF pages, including overflow pages, rather than the source HTML.
  const text = execFileSync('pdftotext', ['-enc', 'UTF-8', '-raw', path, '-'], {encoding:'utf8'});
  const pages = text.split('\f').filter(s => s.trim());
  expect(pages.length).toBeGreaterThan(1);
  for (const page of pages) expect(page.replace(/\s/g, '').toLowerCase()).toContain('егэшка');
  const contents = text.replace(/\s+/g, ' ');
  for (const visible of [title, 'пятью посёлками', 'объём пакета', 'Музей планирует расписание',
                         'Длина, км', 'Окончание', 'последняя экскурсия']) {
    expect(contents).toContain(visible);
  }
  for (const secret of ['71934208', '58260193', '58260194', 'Секретный разбор из банка', 'PrivateTeacherSolution',
                        'PrivateStudentCode', 'Персонов Закрытый', 'Закрытый класс', '@example.invalid']) {
    expect(contents).not.toContain(secret);
  }
  // Chromium normally embeds the graph at its intrinsic size. Requiring an image also catches missing whitelisted bank assets.
  expect(execFileSync('pdfimages', ['-list', path], {encoding:'utf8'})).toMatch(/\bimage\s+540\s+170\b/);
  expect(execFileSync('pdffonts', [path], {encoding:'utf8'})).toContain('KaTeX_Math');
}

test('teacher downloads answer-free PDFs before issue and from the class assignment', async ({page, context, browser}, info) => {
  const teacher = fixture.teachers.find(t => t.email_ok && t.moderation === 'approved');
  await seedBrowser(context, fixture, 'teacher', teacher);
  const school = await post(context, '/api/admin/class/save', {name:'Закрытый класс'});
  const student = await browser.newContext();
  try {
    const pupil = await post(student, '/api/login', {name:'Персонов Закрытый', mode:'register', consent:true,
      code:teacher.cookie, new_password:'synthetic-handout-password'});
    await seedBrowser(student, fixture, 'pupil', pupil);
    await post(context, '/api/admin/class/members', {class_id:school.id, students:[pupil.sid]});
    await post(context, '/api/admin/task-solution', {task:tasks[0], text:'PrivateTeacherSolution'});
    await page.goto(fixture.origin + '/admin');
    await page.locator('#tabs [data-tab="build"]').click();
    const draftButton = page.locator('[data-handout-draft="builder"]');
    await expect(draftButton).toBeDisabled();
    for (const task of tasks) await page.locator('#bldList [data-add="' + task + '"]').click();
    await page.locator('#bdTitle').fill(title);
    const draftFile = info.outputPath('teacher-draft.pdf');
    await downloadHandout(page, draftButton, draftFile, 'POST');
    assertStudentCopy(draftFile);
    const list = await context.request.get(fixture.origin + '/api/admin/assignments?class_id=' + school.id);
    expect((await list.json()).assignments).toHaveLength(0);

    const assignment = await post(context, '/api/admin/assignment/save', {title, kind:'practice', class_id:school.id, tasks});
    const workList = await student.request.get(fixture.origin + '/api/assignments');
    const issued = (await workList.json()).assignments.find(a => a.id === assignment.id);
    await post(student, '/api/solution', {task:issued.tasks[0], assignment:assignment.id, code:'print("PrivateStudentCode")'});
    await post(student, '/api/open', {task:issued.tasks[0], assignment:assignment.id});
    for (const answer of ['58260193', '58260194']) {
      const checked = await post(student, '/api/check', {task:issued.tasks[0], assignment:assignment.id, reason:'asg', answer});
      expect(checked.correct).toBe(false);
    }

    await page.locator('#tabs [data-tab="classes"]').click();
    await page.locator('[data-class="' + school.id + '"]').click();
    await page.locator('#clsTabs [data-pane="asg"]').click();
    const handout = page.getByRole('link', {name:'Скачать PDF без ответов', exact:true});
    const issuedFile = info.outputPath('issued-handout.pdf');
    await downloadHandout(page, handout, issuedFile, 'GET');
    assertStudentCopy(issuedFile);
    const forbidden = await student.request.get(fixture.origin + '/api/admin/asg/pdf?id=' + assignment.id);
    expect([401, 403]).toContain(forbidden.status());
  } finally { await student.close(); }
});
