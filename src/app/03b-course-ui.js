  // Account changes invalidate in-flight loads and stop private workers without
  // fetching this chunk when it has never been opened.
  let learningSessionEpoch = 0;
  function learningSessionGuard() {
    const epoch = learningSessionEpoch, sid = appState.student?.sid;
    return () => epoch === learningSessionEpoch && sid === appState.student?.sid;
  }
  function resetLearningState() {
    ++learningSessionEpoch; ++courseLessonRequest; ++pycLevelRequest; ++labLoadId;
    confirmedSlides.clear(); egeReader = null;
    pycStopTests(); labStop(); resetBugLab();
    PYC = null; PYC_L = null; PYC_FOCUS = null; PYC_PENDING_HELP.clear(); PYC_HELP = Promise.resolve();
    Object.assign(LAB, { context: null, owner: null, result: null, mode: 'net', code: '', stdin: '', index: 0, seen: null });
    appState.DECK = null; appState.deckI = 0; appState.PYC_PY = null;
  }
  let courseCoverage = null, courseCoverageLoading = null;
  function loadCourseCoverage() {
    if (courseCoverage) return Promise.resolve(courseCoverage);
    if (!SERVER) return Promise.resolve(null);
    if (courseCoverageLoading) return courseCoverageLoading;
    courseCoverageLoading = api('course/coverage').then(d => {
      if (!Array.isArray(d.topics)) return;
      courseCoverage = d;
      d.topics.forEach(t => { if (Number.isInteger(t.n) && t.title) NUM_TOPIC[t.n] = t.title; });
      if (appState.courseShown && appState.pageKind === null && trainerEl.querySelector('.crs-hero')) openCourse();
      return d;
    }).catch(() => null).finally(() => { courseCoverageLoading = null; });
    return courseCoverageLoading;
  }
  const courseKind = n => {
    const row = courseCoverage?.topics.find(t => t.n === n);
    return row ? `${row.kind === 'lesson' ? 'подробный урок' : 'краткий разбор'} · ${row.slides} слайдов${row.model ? ' · есть лаборатория' : ''}` : 'формат указан в открытом уроке';
  };
  function courseLock() {
    $('#scopeInfo').innerHTML = '<span class="scope-title">Курс</span>';
    trainerEl.innerHTML = `<div class="course"><div class="crs-lock">
      <div class="crs-lock-ic">🔒</div>
      <h2>Курс доступен по паролю</h2>
      <p>Пароль выдаёт учитель. Ввести его нужно один раз — дальше курс будет открыт на любом устройстве.</p>
      <form class="login-form crs-lock-form" id="courseForm" autocomplete="off">
        <input class="inp" id="coursePw" type="password" maxlength="200" placeholder="Пароль курса" autocomplete="off" required>
        <button class="btn primary" type="submit">Открыть курс</button>
      </form>
      <div class="login-err" id="courseMsg"></div>
    </div></div>`;
    $('#coursePw').focus();
    $('#courseForm').addEventListener('submit', async e => {
      e.preventDefault();
      const current = learningSessionGuard(), msg = $('#courseMsg');
      msg.textContent = '';
      try {
        await api('course/unlock', { password: $('#coursePw').value });
        if (!current()) return;
        appState.COURSE_OK = true;
        await loadCourseSets();
        if (!current()) return;
        toast('Курс открыт 🎓', 2500);
        openCourse();
      } catch (err) { if (!current()) return; msg.textContent = err.message || 'Не получилось — попробуйте ещё раз'; }
    });
  }
  function lessonState(n) {
    const st = numStats(n);
    return st.lvl === 'good' ? 'done' : st.lvl === 'none' ? 'new' : 'go';
  }
  async function openCourse() {
    if (!leaveExam()) return;
    const request = ++courseLessonRequest, current = learningSessionGuard();
    if (isNarrow()) setSideOpen(false);
    abandonCurrent();
    appState.courseShown = true;
    appState.pageKind = null;
    appState.cur = null;
    navPush({ v: 'course' });
    if (!appState.COURSE_OK && SERVER && appState.student) {
      const active = () => current() && request === courseLessonRequest && appState.courseShown && appState.pageKind === null;
      $('#scopeInfo').innerHTML = '<span class="scope-title">Курс</span>';
      trainerEl.innerHTML = '<p class="fm-note" role="status">Проверяю доступ к курсу…</p>';
      try {
        const me = await api('me');
        if (!active()) return;
        if (me.sid !== appState.student.sid) throw Error('Изменился аккаунт. Обнови страницу.');
        appState.COURSE_OK = !!me.course;
        if (appState.COURSE_OK) await loadCourseSets();
        if (!active()) return;
      } catch (err) {
        if (!active()) return;
        trainerEl.innerHTML = '<section class="fm-note"><p role="alert">Не удалось проверить доступ к курсу.</p><button type="button" class="btn" data-course-retry>Повторить</button></section>';
        trainerEl.querySelector('[data-course-retry]').addEventListener('click', openCourse);
        return;
      }
    }
    if (!appState.COURSE_OK) { courseLock(); window.scrollTo(0, 0); return; }
    loadCourseCoverage();
    const all = COURSE.filter(m => !m.archive).flatMap(m => m.lessons), done = all.filter(n => lessonState(n) === 'done').length;
    const savedN = learningMemory().course;
    const nextN = all.includes(savedN) || ARCHIVE[savedN] ? savedN : all.find(n => lessonState(n) !== 'done');
    $('#scopeInfo').innerHTML = '<span class="scope-title">Курс</span><span class="scope-stats">Все задания ЕГЭ</span>';
    trainerEl.innerHTML = `<div class="course">
      <div class="crs-hero">
        <div><h2>ЕГЭ по информатике: от №1 до №27</h2>
          <p>В каждой теме — разбор метода, пример и практика по уровням. Темы — по демоверсии ФИПИ ЕГЭ-2027.</p></div>
        <div class="crs-prog"><b>${done}</b><span>из ${all.length} тем освоено</span><i class="xp-bar"><b style="width:${pct(done / all.length)}%"></b></i></div>
      </div>
      ${learningFormat}
      ${nextN ? `<button type="button" class="crs-continue" data-lesson="${nextN}"><span>▶</span><span><b>Продолжить: №${numLabel(nextN)} · ${esc(NUM_TOPIC[nextN])}</b><small>последняя открытая тема или следующий шаг по плану</small></span></button>` : ''}
      ${COURSE.map((m, i) => `<section class="crs-mod">
        <div class="crs-mod-h"><span class="crs-mod-ic">${m.icon}</span><div><b>${m.archive ? '' : `Модуль ${i + 1}. `}${esc(m.title)}</b><small>${esc(m.sub)}</small></div>
          <span class="crs-mod-n">${m.lessons.filter(n => lessonState(n) === 'done').length}/${m.lessons.length}</span></div>
        <div class="crs-path">${m.lessons.map(n => {
          const stt = lessonState(n), p = numStats(n).s && numStats(n).s.a ? pct(numStats(n).s.m) : 0;
          return `<button type="button" class="crs-lesson ${stt}" data-lesson="${n}">
            <span class="ring crs-ring${numLabel(n).length > 2 ? ' wide' : ''}" style="--p:${p}"><span class="n">${numLabel(n)}</span></span>
            <span class="crs-l-txt"><b>${esc(NUM_TOPIC[n])}</b><small title="${esc(courseKind(n))}">${stt === 'done' ? '✓ освоено' : stt === 'go' ? `в процессе · ${p}%` : 'не начато'}</small></span>
            <span class="crs-go">›</span></button>`;
        }).join('')}</div></section>`).join('')}
    </div>`;
    window.scrollTo(0, 0);
  }
  function slideHtml(sl, i) {
    const kick = sl.k ? `<div class="sl-k ${sl.kc || ''}">${esc(sl.k)}</div>` : '';
    const runBtn = (k, ans, out) => `<div class="sl-btns"><button type="button" class="btn primary" data-py-slide="${i}:${k}">▶ Открыть в Python</button><button type="button" class="btn" data-learning-slide="${i}:${k}">По шагам в лаборатории</button>
        ${ans ? `<details class="sl-ansbox"><summary>Показать ответ</summary><span class="sl-ok"><i aria-hidden="true">✓</i>Ответ: <b>${esc(ans)}</b></span></details>` : ''}
        ${out ? `<details class="sl-ansbox sl-outbox"><summary>Что выведет программа</summary><pre class="sl-out">${esc(out)}</pre></details>` : ''}</div>`;
    const codeBox = (code, k, ans, out) => `<div class="sl-codecol"><pre class="sl-code">${highlightPy(code)}</pre>${runBtn(k, ans, out)}</div>`;
    if (sl.t === 'title') {
      return `<div class="sl sl-title"><div class="sl-title-main"><div class="crs-kicker">${esc(sl.k || 'Egeshka · курс ЕГЭ')}</div><h3>${esc(sl.h)}</h3><p>${esc(sl.sub || '')}</p>
        ${(sl.chips || []).length ? `<div class="sl-chips">${sl.chips.map(c => `<span>${esc(c)}</span>`).join('')}</div>` : ''}</div>
        ${sl.aside ? `<div class="sl-title-aside">${safeHtml(sl.aside)}</div>` : ''}</div>`;
    }
    if (sl.t === 'section') {
      return `<div class="sl sl-section"><div class="sl-k ${sl.kc || ''}">${esc(sl.k)}</div><h3>${esc(sl.h)}</h3><p>${esc(sl.sub || '')}</p>
        ${sl.tag ? `<code class="sl-tag">${esc(sl.tag)}</code>` : ''}</div>`;
    }
    if (sl.t === 'code' && sl.cond != null) {
      return `<div class="sl">${kick}<h3 class="sl-h">${esc(sl.h)}</h3><div class="sl-split${sl.wide ? ' wide' : ''}${sl.stack ? ' stack' : ''}">
        <div class="sl-left"><div class="sl-cond"><div class="sl-cond-h">${esc(sl.ch || 'Условие')}</div>${safeHtml(sl.cond)}</div>
          ${sl.note ? `<div class="sl-nuance ${sl.kc || ''} ${sl.nk ? 'nk-' + sl.nk : ''}">${sl.nk === 'warn' ? '<b class="nk">⚠ Осторожно.</b> ' : sl.nk === 'secret' ? '<b class="nk">💡 Секрет.</b> ' : ''}${safeHtml(sl.note)}</div>` : ''}</div>
        ${codeBox(sl.code, 0, sl.ans, sl.out)}</div></div>`;
    }
    if (sl.t === 'solve') {
      // задача без программы: условие → «Показать решение» (шаги) → «Показать ответ»
      const ans = sl.ans ? `<details class="sl-ansbox"><summary>Показать ответ</summary><span class="sl-ok"><i aria-hidden="true">✓</i>Ответ: <b>${esc(sl.ans)}</b></span></details>` : '';
      return `<div class="sl">${kick}<h3 class="sl-h">${esc(sl.h)}</h3><div class="sl-split${sl.stack ? ' stack' : ''}">
        <div class="sl-left"><div class="sl-cond"><div class="sl-cond-h">${esc(sl.ch || 'Задание')}</div>${safeHtml(sl.cond)}</div>
          ${sl.note ? `<div class="sl-nuance ${sl.kc || ''} ${sl.nk ? 'nk-' + sl.nk : ''}">${sl.nk === 'warn' ? '<b class="nk">⚠ Осторожно.</b> ' : sl.nk === 'secret' ? '<b class="nk">💡 Секрет.</b> ' : ''}${safeHtml(sl.note)}</div>` : ''}</div>
        <div class="sl-solcol"><details class="sl-sol"${sl.open ? ' open' : ''}><summary>Показать решение</summary><div class="sl-sol-body">${safeHtml(sl.sol)}</div></details>${ans}</div></div></div>`;
    }
    if (sl.t === 'codes') {
      return `<div class="sl">${kick}<h3 class="sl-h">${esc(sl.h)}</h3><div class="sl-blocks n${sl.blocks.length}">${sl.blocks.map((b, k) =>
        `<div class="sl-block"><p>${safeHtml(b.cond)}</p>${codeBox(b.code, k, b.ans, b.out)}</div>`).join('')}</div></div>`;
    }
    const code = sl.t === 'code' ? `<pre class="sl-code">${highlightPy(sl.code)}</pre>${runBtn(0, sl.ans, sl.out)}` : '';
    return `<div class="sl${sl.dark ? ' sl-dark' : ''}">${kick}<h3 class="sl-h">${esc(sl.h)}</h3><div class="sl-body">${safeHtml(sl.html || '')}${code}</div></div>`;
  }
  // Keep the slide's drawing surface and example indices stable in either course reader.
  function courseSlidePanel(slides, index) {
    return `<div id="crsDeck"><div class="crs-stage">${slideHtml(slides[index], index)}</div>
      <div class="course-slide-tools crs-nav"><span class="course-slide-count">Теория · <span class="crs-count">${index + 1} / ${slides.length}</span></span>
        ${MARK_BTN}<span class="crs-zoom"><button type="button" class="icon-btn" data-deck-zoom="-1" aria-label="Уменьшить текст">−</button>
          <button type="button" class="link-btn" data-deck-zoom="0" id="deckZoomLbl" title="Обычный размер">${Math.round(DECK_SCALE * 100)}%</button>
          <button type="button" class="icon-btn" data-deck-zoom="1" aria-label="Увеличить текст">+</button></span>
        <button type="button" class="btn ghost crs-full" data-deck-full title="На весь экран" aria-label="Полноэкранный режим">⤢</button>
      </div></div>`;
  }
  function finishCourseSlide() {
    const stage = $('#crsDeck .crs-stage');
    if (!stage) return;
    renderMath(stage);
    markAttach();
    fitSlide();
  }
  // докуда долистал презентацию — учитель видит в прогрессе курса (отправляем только новый максимум)
  const confirmedSlides = new Map();
  function deckSeen(k, total) {
    if (!SERVER || !appState.student || !appState.DECK || appState.DECK.pyc) return;
    const n = appState.DECK.n, current = learningSessionGuard();
    if (k <= (confirmedSlides.get(n) || 0)) return;
    api('course/seen', { n, slide: k, total }).then(() => {
      if (current()) confirmedSlides.set(n, Math.max(k, confirmedSlides.get(n) || 0));
    }).catch(() => {});
  }
  let DECK_SCALE = 1;
  try { DECK_SCALE = +localStorage.getItem('egeTrainer.deckScale') || 1; } catch (e) { /* нет доступа */ }
  function fitSlide() {
    const stage = $('#crsDeck .crs-stage'), sl = stage?.querySelector('.sl');
    if (!sl) return;
    sl.style.zoom = DECK_SCALE === 1 ? '' : DECK_SCALE;
    const width = stage.clientWidth / DECK_SCALE;
    sl.dataset.w = width < 520 ? 'xs' : width < 840 ? 'sm' : width < 1180 ? 'md' : 'lg';
    const wide = el => el.scrollWidth > el.clientWidth + 3;
    sl.querySelectorAll('.sl-code').forEach(el => el.classList.remove('tight'));
    sl.querySelectorAll('.sl-split, .sl-blocks').forEach(group => {
      group.classList.remove('one');
      if ([...group.querySelectorAll('.sl-code')].some(wide)) group.classList.add('one');
    });
    sl.querySelectorAll('.sl-code').forEach(el => el.classList.toggle('tight', wide(el)));
  }
  function deckZoom(d) {
    DECK_SCALE = d ? Math.round(Math.min(1.8, Math.max(0.6, DECK_SCALE + d * 0.1)) * 10) / 10 : 1;
    try { localStorage.setItem('egeTrainer.deckScale', DECK_SCALE); } catch (e) { /* нет доступа */ }
    fitSlide();
    const lbl = $('#deckZoomLbl');
    if (lbl) lbl.textContent = Math.round(DECK_SCALE * 100) + '%';
  }
  document.addEventListener('fullscreenchange', () => setTimeout(fitSlide, 50));
  window.addEventListener('resize', () => { if ($('#crsDeck')) fitSlide(); });
  document.fonts?.ready.then(() => { if ($('#crsDeck')) fitSlide(); });   // моноширинный шрифт догрузился — ширина кода другая
  let courseLessonRequest = 0, egeReader = null;
  function courseResources(n) {
    const lab = {7:'image', 10:'net', 19:'game'}[n];
    const workshop = n === 24 ? ['m33', 'Практика Python · регулярные выражения'] :
      n === 26 ? ['m26', 'Практика Python · задачи №26'] : null;
    if (!lab && !workshop) return '';
    return `<div class="course-step-links">
      ${lab ? `<button type="button" class="btn" data-learning-lab="${lab}">Исследовать в лаборатории</button>` : ''}
      ${workshop ? `<button type="button" class="btn" data-pyc-lv="${workshop[0]}:0">${workshop[1]}</button>` : ''}
      ${n === 26 ? '<button type="button" class="btn ghost" data-pyc-lv="m35:0">Практикум · журнал событий</button>' : ''}
    </div>`;
  }
  function courseChapters(n, slides, index) {
    if (n !== 24 && n !== 26) return '';
    const chapters = slides.flatMap((s, i) => i === 0 || s.t === 'section' || s.chapter ? [{i, title: s.chapter || s.h}] : []);
    if (!chapters.length) return '';
    const selected = chapters.filter(c => c.i <= index).pop();
    const start = slides.findIndex(s => s.startHere);
    return `<div class="crs-chapters"><label>Раздел теории <select class="inp" data-course-chapter>${chapters.map(c =>
      `<option value="${c.i}"${c === selected ? ' selected' : ''}>${esc(c.title)}</option>`).join('')}</select></label>
      ${start < 0 ? '' : `<button type="button" class="btn" data-slide="${start}">${esc(slides[start].startLabel || slides[start].h)}</button>`}</div>`;
  }
  function coursePracticeStep(n, set) {
    const a = courseSet(`crs-${n}-${set.key}`), total = a?.tasks.length || 0;
    const remaining = total ? asgLeft(a) : [];
    const done = total - remaining.length;
    const target = remaining.find(id => byId.has(id)) || (done === total && a?.tasks.find(id => byId.has(id)));
    return {
      title: set.name, kind: 'practice', key: set.key, done: total > 0 && done === total, attrs: `data-ege-practice="${set.key}"`,
      body: `<section class="course-practice-step"><h3>${esc(set.name)}</h3><p>${esc((COURSE_SET_NOTES[n] || {})[set.key] || set.note)}</p>
        <p>${total ? `Решено ${done} из ${total}` : 'Для этого уровня пока нет заданий.'}</p>
        ${target ? `<button type="button" class="btn primary" data-set-task="${esc(target)}" data-set="${esc(a.id)}">${done === total ? 'Решить ещё раз' : done ? 'Продолжить решать' : 'Начать решать'}</button>` : ''}
        ${total ? `<button type="button" class="btn ghost" data-course-set="${esc(a.id)}">Список заданий</button>` : ''}
        <button type="button" class="link-btn" data-go-num="${n}">Все задания №${numLabel(n)}</button>
      </section>`
    };
  }
  function renderEgeStep(index) {
    const view = egeReader;
    if (!view || !Number.isInteger(index) || !view.steps[index]) return;
    const {n, slides, steps, groups} = view, step = steps[index];
    view.index = index;
    const memory = learningMemory(), theory = step.kind === 'theory', hasSlide = theory && slides.length > 0;
    if (hasSlide) {
      appState.deckI = index;
      view.seen.add(index);
      step.done = true;
      deckSeen(index + 1, slides.length);
    }
    if (!theory || hasSlide) {
      const cursor = { ...(memory.coursePractice || {}) };
      if (theory) delete cursor[n]; else cursor[n] = step.key;
      const patch = { course: n, coursePractice: cursor };
      if (hasSlide) {
        patch.slides = { ...memory.slides, [n]: index };
        patch.courseSeen = { ...memory.courseSeen, [n]: [...view.seen] };
      }
      learningMemory(patch);
    }
    const body = hasSlide ? courseChapters(n, slides, index) + courseSlidePanel(slides, index) :
      step.body || `<p role="alert">Не удалось загрузить теорию урока.</p><button type="button" class="btn" data-lesson="${n}">Повторить</button>`;
    const lessonIndex = view.siblings.indexOf(n);
    const prevLesson = view.siblings[lessonIndex - 1], nextLesson = view.siblings[lessonIndex + 1];
    const previous = index > 0 ? {label: 'Назад', attrs: 'data-deck="-1"'} :
      prevLesson ? {label: 'Предыдущий урок', attrs: `data-lesson="${prevLesson}" data-ege-edge="end"`} : null;
    const next = index < steps.length - 1 ? {label: 'Далее', attrs: 'data-deck="1"'} :
      nextLesson ? {label: 'Следующий урок', attrs: `data-lesson="${nextLesson}" data-ege-edge="start"`} : {label: 'К плану курса', attrs: 'data-course-back'};
    trainerEl.innerHTML = '<div class="course lesson course-reader-page">' + courseReader({
      courseTitle: 'ЕГЭ по информатике', progressLabel: `Освоено тем: ${view.done} из ${view.total}`,
      progressPercent: pct(view.done / view.total), groups, lessonTitle: `№${numLabel(n)}. ${NUM_TOPIC[n]}`,
      lessonMeta: view.module, steps, index, body: body + courseResources(n), previous, next, backAttrs: 'data-course-back'
    }) + '</div>';
    if (hasSlide) finishCourseSlide(); else markAttach();
    if (document.fullscreenElement === trainerEl) trainerEl.scrollTop = 0; else window.scrollTo(0, 0);
  }
  async function openLesson(n, slide, edge) {
    if (!appState.COURSE_OK) return openCourse();
    const mod = COURSE.find(m => m.lessons.includes(n));
    if (!mod) return openCourse();
    if (!leaveExam()) return;
    abandonCurrent();
    appState.courseShown = true; appState.pageKind = null; appState.cur = null;
    const request = ++courseLessonRequest, current = learningSessionGuard();
    learningMemory({ course: n });
    navPush({ v: 'lesson', n });
    appState.DECK = null; appState.deckI = 0; egeReader = null;
    $('#scopeInfo').innerHTML = `<span class="scope-title">Курс · №${numLabel(n)}</span>`;
    trainerEl.innerHTML = '<p class="fm-note" role="status">Загружаю урок…</p>';
    let lesson;
    try { lesson = await api('course/lesson?n=' + n); } catch (e) {
      if (!current() || request !== courseLessonRequest || !appState.courseShown || appState.pageKind !== null) return;
      if (e.status === 403) { appState.COURSE_OK = false; return openCourse(); }
    }
    if (!current() || !appState.courseShown || appState.pageKind !== null || request !== courseLessonRequest) return;
    const slides = lesson?.slides || [];
    appState.DECK = lesson || { n, slides };
    const memory = learningMemory(), seen = new Set(memory.courseSeen?.[n] || []);
    const steps = slides.map((sl, i) => ({title: sl.h || `Шаг ${i + 1}`, kind: 'theory', done: seen.has(i), attrs: `data-slide="${i}"`}));
    if (!steps.length) steps.push({title: 'Теория', kind: 'theory', attrs: 'data-slide="0"'});
    steps.push(...COURSE_SETS.map(st => coursePracticeStep(n, st)));
    const groups = COURSE.map(m => ({title: m.title, items: m.lessons.map(number => ({
      title: `№${numLabel(number)}. ${NUM_TOPIC[number]}`, attrs: `data-lesson="${number}"`,
      active: number === n, done: lessonState(number) === 'done'
    }))}));
    const activeItems = groups.flatMap((g, i) => COURSE[i].archive ? [] : g.items);
    const siblings = COURSE.filter(m => !!m.archive === !!mod.archive).flatMap(m => m.lessons);
    egeReader = { n, slides, steps, groups, module: mod.title, siblings, seen,
      done: activeItems.filter(item => item.done).length, total: activeItems.length };
    const savedSet = steps.findIndex(s => s.kind === 'practice' && s.key === memory.coursePractice?.[n]);
    const slideIndex = Number.isInteger(slide) ? slide : learningSlide(n);
    let start = Math.max(0, Math.min(slideIndex, slides.length - 1));
    if (!Number.isInteger(slide) && savedSet >= 0) start = savedSet;
    if (edge === 'start') start = 0;
    if (edge === 'end') start = steps.length - 1;
    renderEgeStep(start);
  }
  /** Страница подборки курса: все задания списком, видно решённые, любое можно открыть. */
  function openCourseSet(id) {
    const a = courseSet(id);
    if (!a) return;
    const objs = a.tasks.map(x => byId.get(x)).filter(Boolean);
    const request = ++courseLessonRequest, current = learningSessionGuard();
    appState.courseShown = true; appState.pageKind = null;
    navPush({ v: 'set', id });
    if (needHtml(objs)) { htmlWait(objs, () => { if (current() && request === courseLessonRequest && appState.courseShown && appState.pageKind === null) openCourseSet(id); }); return; }   // в списке подборки — начало условий
    const left = new Set(asgLeft(a)), total = a.tasks.length, done = total - left.size;
    const st = COURSE_SETS.find(x => id.endsWith('-' + x.key)) || {};
    // красным — задания, где была попытка, но верного ответа нет: их можно решить заново
    const tried = new Set(appState.P.log.filter(e => !e.b).map(e => e.id));
    const bad = tid => left.has(tid) && (tried.has(tid) || ((appState.P.tasks[tid] || {}).a > 0));
    const nBad = a.tasks.filter(bad).length;
    // начало у заданий одинаковое («На вход алгоритма подаётся…») — показываем само правило
    const snip = t => String(t.html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
      .replace(/^\([^)]{0,40}\)\s*/, '')
      .replace(/^(На вход алгоритма пода[её]тся|Алгоритм получает на вход|Автомат (получает на вход|обрабатывает)|На вход программ[еы] пода[её]тся)[\s\S]{0,200}?(следующим образом|по следующим правилам|по следующему алгоритму|следующему алгоритму|по следующему правилу)[.:]?\s*/i, '')
      .replace(/^1[.)]\s*Строится [^.]*?(запись|число)[^.]*\.\s*/i, '')
      .replace(/^2[.)]\s*Далее эта запись обрабатывается по следующему правилу:?\s*/i, '')
      .slice(0, 170);
    $('#scopeInfo').innerHTML = `<span class="scope-title">Курс · №${numLabel(a.course)}</span><span class="scope-stats">${esc(st.name || '')}</span>`;
    trainerEl.innerHTML = `<div class="course">
      <button type="button" class="link-btn crs-back" data-lesson="${a.course}">← К уроку №${numLabel(a.course)}</button>
      <div class="crs-set-head"><span class="crs-set-ic big">${st.icon || '📘'}</span><div>        <h2>${esc(a.title)}</h2><small>${esc((COURSE_SET_NOTES[a.course] || {})[st.key] || st.note || '')}</small></div>
        <div class="crs-set-prog"><b>${done}</b><span>из ${total}</span><i class="xp-bar"><b style="width:${total ? pct(done / total) : 0}%"></b></i></div></div>
      <div class="crs-legend"><span class="ok">✓ верно: ${done}</span><span class="bad">✗ с ошибкой: ${nBad}</span><span>не начато: ${total - done - nBad}</span></div>
      <button type="button" class="btn primary crs-set-start" data-set-start="${esc(id)}">${done === total ? 'Решать заново' : done ? 'Продолжить с нерешённого' : 'Начать подборку'}</button>
      <div class="crs-tasks">${a.tasks.map((tid, k) => { const t = byId.get(tid); if (!t) return '';
        const ok = !left.has(tid), no = bad(tid);
        return `<button type="button" class="crs-task${ok ? ' ok' : no ? ' bad' : ''}" data-set-task="${esc(tid)}" data-set="${esc(id)}">
          <span class="crs-task-n">${ok ? '✓' : no ? '✗' : k + 1}</span><span class="crs-task-txt">${esc(snip(t))}…</span>
          <span class="crs-task-st">${ok ? 'верно' : no ? 'исправить →' : 'решать →'}</span></button>`; }).join('')}</div>
    </div>`;
    window.scrollTo(0, 0);
  }
  function courseSlideProgram(ref) {
    const [i, k = 0] = String(ref).split(':').map(Number), deck = appState.DECK;
    const slide = deck?.slides[i], block = slide?.blocks ? slide.blocks[k] : slide;
    if (!block?.code) return null;
    const label = deck.pyc ? deck.label + ' · пример' : `курс · №${deck.n}`;
    return { id: `${deck.pyc ? 'pyc' : 'course'}:${deck.n}:${i}:${k}`, n: 0, pyc: true,
      label, starter: block.code, att: (block.files || slide.files || []).map(f => ({name: f.name, href: f.url})) };
  }
  function slideToPy(ref) {
    const program = courseSlideProgram(ref);
    if (!program) return;
    appState.PYC_PY = program;
    if (pyOpen()) pySync(); else togglePy(true);
  }
  document.addEventListener('keydown', e => {
    if (!trainerEl.querySelector('.course-reader') || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey ||
        e.target.closest('input,textarea,select,[contenteditable="true"],dialog,details,button,a') || !$('#forecastModal').hidden) return;
    const direction = { ArrowRight: 'next', ArrowLeft: 'prev' }[e.key];
    const btn = direction && trainerEl.querySelector(`[data-reader-${direction}]:not(:disabled)`);
    if (btn) { e.preventDefault(); btn.click(); }
  });
  trainerEl.addEventListener('change', e => {
    if (e.target.matches('[data-course-chapter]')) renderEgeStep(+e.target.value);
  });
  trainerEl.addEventListener('click', e => {
    if (!appState.courseShown) return;
    const l = e.target.closest('[data-lesson]');
    if (l) { openLesson(+l.dataset.lesson, undefined, l.dataset.egeEdge); return; }
    if (e.target.closest('[data-course-back]')) { openCourse(); return; }
    const dg = e.target.closest('[data-deck]');
    if (dg && egeReader) { renderEgeStep(egeReader.index + +dg.dataset.deck); return; }
    const th = e.target.closest('[data-slide]');
    if (th && appState.pageKind === null) { renderEgeStep(+th.dataset.slide); return; }
    const practice = e.target.closest('[data-ege-practice]');
    if (practice && egeReader) { renderEgeStep(egeReader.steps.findIndex(s => s.key === practice.dataset.egePractice)); return; }
    const py = e.target.closest('[data-py-slide]');
    if (py) { slideToPy(py.dataset.pySlide); return; }
    const dz = e.target.closest('[data-deck-zoom]');
    if (dz) { deckZoom(+dz.dataset.deckZoom); return; }
    if (e.target.closest('[data-deck-full]')) {
      if (document.fullscreenElement) document.exitFullscreen(); else trainerEl.requestFullscreen?.().catch(() => {});
      return;
    }
    const g = e.target.closest('[data-go-num]');
    if (g) setScope(+g.dataset.goNum);
    const cs = e.target.closest('[data-course-set]');
    if (cs && cs.dataset.courseSet && courseSet(cs.dataset.courseSet)) { openCourseSet(cs.dataset.courseSet); return; }
    const ss = e.target.closest('[data-set-start]');
    if (ss) {
      const a = courseSet(ss.dataset.setStart);
      setScope('asg', ss.dataset.setStart);
      if (a && appState.cur) navPush({ v: 'task', set: a.id, id: appState.cur.task.id });
      return;
    }
    const stk = e.target.closest('[data-set-task]');
    if (stk) {
      const a = courseSet(stk.dataset.set), t = byId.get(stk.dataset.setTask);
      if (a && t) openSetTask(a, t);
    }
  });
