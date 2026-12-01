  // ------------------------------------------------------------ курс «Программирование для ЕГЭ» (закрытый)
  // Вход — по паролю курса, как у раздела «Курс» (пароль задаёт учитель). Модуль = тема, внутри лестница уровней:
  // следующий уровень открывается, когда в текущем решено need задач. Ответы проверяет сервер.
  let PYC_FOCUS = null, PYC_HELP = Promise.resolve(), pycLevelRequest = 0;
  const PYC_PENDING_HELP = new Map();
  let PYC = null;                        // план курса и прогресс с сервера
  let PYC_L = null;                      // открытый уровень
  let pycTrack = '';
  const pycModules = track => PYC.modules.filter(m => track ? m.id === track : m.group !== 'olympiad');
  const PYC_STARS = n => '★'.repeat(n) + '☆'.repeat(Math.max(0, 3 - n));
  const pycDone = id => !!((PYC && PYC.progress[id]) || {}).ok;
  const pycModDone = m => m.levels.reduce((a, lv) => a + lv.tasks.filter(pycDone).length, 0);
  const pycModTotal = m => m.levels.reduce((a, lv) => a + lv.tasks.length, 0);
  const PYC_WORKSHOPS = {
    m24: ['m33', 'Открыть тренажёр регулярных выражений'],
    m25: ['m34', 'Открыть тренажёр поиска чисел'],
    m26: ['m35', 'Открыть тренажёр журнала событий'],
    m27: ['m36', 'Открыть тренажёр кластеризации по энергии'],
    m32: ['m36', 'Открыть тренажёр кластеризации по энергии'],
  };
  const pycLabel = m => (m.group === 'olympiad' || m.id === pycTrack ? 'ВсОШ' : m.archive || ARCHIVE[m.n] ? `Архив · ${numLabel(m.n)}` : m.n ? `№${m.n === 19 ? '19–21' : m.n}` : m.id === 'm12' ? 'Архивная тема' : 'Старт');

  async function pycLoad() {
    const current = learningSessionGuard(), result = await api('pyc');
    if (!current()) return false;
    PYC = result;
    if (!PYC.access) { pycSetAccess(false, PYC.pw); return false; }
    pycSetAccess(true);
    return true;
  }
  function pycLock(msg, onUnlocked = openPyc) {
    $('#scopeInfo').innerHTML = '<span class="scope-title">Программирование</span>';
    if (msg || !appState.PYC_PW) {
      trainerEl.innerHTML = `<div class="course"><div class="crs-lock"><div class="crs-lock-ic">🔒</div>
        <h2>${pycTrack ? 'Олимпиадный курс' : 'Курс «Программирование для ЕГЭ»'} — по паролю</h2>
        <p>${esc(msg || 'Учитель ещё не открыл курс. Как только откроет — здесь появится поле для пароля.')}</p></div></div>`;
      return;
    }
    trainerEl.innerHTML = `<div class="course"><div class="crs-lock">
      <div class="crs-lock-ic">🐍</div>
      <h2>${pycTrack ? 'Олимпиадный курс' : 'Курс «Программирование для ЕГЭ»'} — по паролю</h2>
      <p>Пароль выдаёт учитель. Ввести его нужно один раз — дальше курс будет открыт на любом устройстве.</p>
      <form class="login-form crs-lock-form" id="pycPwForm" autocomplete="off">
        <input class="inp" id="pycPw" type="password" maxlength="200" placeholder="Пароль курса" autocomplete="off" required>
        <button class="btn primary" type="submit">Открыть курс</button>
      </form>
      <div class="login-err" id="pycPwMsg"></div>
    </div></div>`;
    $('#pycPw').focus();
    $('#pycPwForm').addEventListener('submit', async e => {
      e.preventDefault();
      const current = learningSessionGuard(), m = $('#pycPwMsg');
      m.textContent = '';
      try {
        await api('pyc/unlock', { password: $('#pycPw').value });
        if (!current()) return;
        pycSetAccess(true);
        toast('Курс открыт 🐍', 2500);
        PYC = null;
        onUnlocked();
      } catch (err) { if (!current()) return; m.textContent = err.message || 'Не получилось — попробуйте ещё раз'; }
    });
  }
  function pycEnter() {
    if (!leaveExam()) return false;
    if (isNarrow()) setSideOpen(false);
    abandonCurrent();
    appState.courseShown = true;
    appState.pageKind = 'pyc';
    appState.cur = null;
    document.body.classList.add('asg-wide');
    return true;
  }

  /** План курса: модули по группам, у каждого — лестница уровней. */
  async function openPyc(track = '') {
    if (!pycEnter()) return;
    const request = ++pycLevelRequest, current = learningSessionGuard();
    pycTrack = track;
    navPush({ v: 'pyc', m: track });
    PYC_L = null; PYC_FOCUS = null; appState.DECK = null;
    try { await pycLoad(); } catch (e) { if (!current() || request !== pycLevelRequest) return; if (e.status !== 401) netError(e); return; }
    if (!current() || request !== pycLevelRequest || !appState.courseShown || appState.pageKind !== 'pyc') return;
    if (!PYC.access) { pycLock('', () => openPyc(track)); return; }
    const mods = pycModules(track), olympiad = track && mods[0];
    const all = mods.reduce((a, m) => a + pycModTotal(m), 0), done = mods.reduce((a, m) => a + pycModDone(m), 0);
    // «Продолжить»: первый модуль с нерешёнными задачами в открытом уровне (сначала тот, где уже начали)
    let cont = null;
    for (const m of [...mods].sort((a, b) => (pycModDone(b) > 0) - (pycModDone(a) > 0))) {
      const li = m.levels.findIndex((lv, i) => i < m.open && lv.tasks.some(t => !pycDone(t)));
      if (li >= 0 && (!cont || (pycModDone(m) > 0 && !pycModDone(cont.m)))) cont = { m, li };
      if (cont && pycModDone(cont.m) > 0) break;
    }
    const remembered = learningMemory()[track || 'pyc'];
    const rm = remembered && mods.find(m => m.id === remembered.m);
    if (rm) {
      const taskLevel = rm.levels.findIndex(lv => lv.tasks.includes(remembered.task));
      const li = taskLevel >= 0 ? taskLevel : remembered.l;
      if (li >= 0 && li < rm.open) cont = { m: rm, li };
    }
    const card = m => {
      const d = pycModDone(m), t = pycModTotal(m);
      return `<div class="pyc-mod${d === t && t ? ' done' : ''}">
        <div class="pyc-mod-h"><span class="pyc-mod-ic">${m.icon}</span><div><span class="pyc-num">${pycLabel(m)}</span><b>${esc(m.title)}</b>
          <small>${esc(m.sub)}</small></div></div>
        <div class="pyc-ladder">${m.levels.map((lv, i) => {
          const ld = lv.tasks.filter(pycDone).length, lock = i >= m.open, full = ld === lv.tasks.length;
          return `<button type="button" class="pyc-step${lock ? ' lock' : full ? ' done' : ld ? ' go' : ''}" data-pyc-lv="${m.id}:${i}"
              title="${esc(lv.goal)}"${lock ? ' disabled' : ''}><i>${lock ? '🔒' : full ? '✓' : i + 1}</i><span><b>${esc(lv.title)}</b>
              <small>${lock ? `откроется после ${m.levels[i - 1].need} задач уровня ${i}` : `${ld} из ${lv.tasks.length}`}</small></span></button>`;
        }).join('')}</div>
        <i class="xp-bar"><b style="width:${t ? pct(d / t) : 0}%"></b></i></div>`;
    };
    const groups = olympiad ? [['olympiad', 'Уроки курса', '']] : [['base', 'Старт: язык Python', 'Если программируете впервые — начните отсюда'],
      ['ege', 'Задания ЕГЭ', 'Короткие разборы и практика по темам утверждённой демоверсии ЕГЭ-2027'],
      ['extra', 'Дополнительная практика', 'Архивные форматы: полезны для программирования, но не заменяют актуальную тему экзамена']];
    $('#scopeInfo').innerHTML = `<span class="scope-title">Программирование</span><span class="scope-stats">${done} из ${all} задач</span>`;
    trainerEl.innerHTML = `<div class="course pyc">
      <div class="crs-hero pyc-hero"><div><h2>${esc(olympiad?.title || 'Программирование для ЕГЭ')}</h2>
        <p>${esc(olympiad?.sub || 'Python от первой строчки до сложных номеров: теория с примерами, которые можно запустить, и задачи с проверкой ответа.')}</p></div>
        <div class="crs-prog"><b>${done}</b><span>из ${all} задач решено</span><i class="xp-bar"><b style="width:${all ? pct(done / all) : 0}%"></b></i></div></div>
      ${learningFormat}
      ${cont ? `<button type="button" class="crs-continue" data-pyc-lv="${cont.m.id}:${cont.li}"><span>▶</span><span>
        <b>Продолжить: ${esc(pycLabel(cont.m))} · ${esc(cont.m.title)}</b><small>уровень ${cont.li + 1} · ${esc(cont.m.levels[cont.li].title)}</small></span></button>` : ''}
      ${groups.map(([g, h, sub]) => {
        const ms = mods.filter(m => (m.group || 'ege') === g);
        return ms.length ? `<div class="fm-h">${h}</div><p class="fm-note pyc-gsub">${sub}</p><div class="pyc-grid">${ms.map(card).join('')}</div>` : '';
      }).join('')}
    </div>`;
    window.scrollTo(0, 0);
  }

  function pycLevelAttrs(mid, li) {
    return `data-pyc-lv="${esc(mid)}:${li}"`;
  }

  async function openPycLevel(mid, li, keepScroll, task, edge) {
    if (!pycEnter()) return;
    const request = ++pycLevelRequest, current = learningSessionGuard();
    const gradedTask = keepScroll && task ? trainerEl.querySelector(`[data-pyc-task="${CSS.escape(task)}"]`) : null;
    const active = () => (!gradedTask || gradedTask.isConnected) && current() && request === pycLevelRequest && appState.courseShown && appState.pageKind === 'pyc';
    pycTrack = ['m40', 'm41'].includes(mid) ? mid : '';
    navPush({ v: 'pycl', m: mid, l: li });
    let d;
    try {
      if (!PYC || !PYC.access) await pycLoad();
      if (!active()) return;
      if (!PYC.access) return pycLock('', () => openPycLevel(mid, li, keepScroll, task, edge));
      d = await api(`pyc/level?m=${encodeURIComponent(mid)}&l=${li}`);
    } catch (e) {
      if (!active()) return;
      if (e.status === 403) {
        if (PYC && PYC.access) { toast(e.message, 4000); return openPyc(pycTrack); }
        pycLock('', () => openPycLevel(mid, li, keepScroll, task, edge));
        return;
      }
      netError(e); return;
    }
    if (!active()) return;
    PYC_L = d;
    const lv = d.level;
    const revised = mid === 'm33' || mid === 'm26' || (mid === 'm24' && li === 3);
    const key = `pyc:${mid}:${li}${revised ? ':v2' : ''}`;
    const saved = readJSON(codeKey('reader:' + key));
    const legacy = learningMemory()[pycTrack || 'pyc'], legacySlide = learningSlide(key);
    const oldTask = legacy?.m === mid && legacy.l === li && !legacySlide ? legacy.task : null;
    const selected = task || (saved ? saved.task : oldTask);
    const ti = lv.tasks.findIndex(t => t.id === selected);
    let index = ti >= 0 ? lv.slides.length + ti : (Number.isInteger(saved?.slide) ? saved.slide : legacySlide);
    if (edge === 'start') index = 0;
    if (edge === 'end') index = lv.slides.length + lv.tasks.length - 1;
    d.reader = {key, seen: new Set(Array.isArray(saved?.seen) ? saved.seen : [])};
    pycShowStep(index, keepScroll);
  }

  function pycShowStep(index, keepScroll) {
    const d = PYC_L, lv = d.level, mid = d.id, li = d.l;
    const slides = lv.slides, tasks = lv.tasks, total = slides.length + tasks.length;
    index = Math.max(0, Math.min(index, total - 1));
    const slide = slides[index], task = tasks[index - slides.length];
    const y = window.scrollY, reader = d.reader;
    const mods = pycModules(pycTrack), mi = mods.findIndex(m => m.id === mid), m = mods[mi];
    const done = tasks.filter(t => t.ok).length;
    PYC_FOCUS = task?.id || null;
    appState.DECK = slide ? { n: reader.key, label: `${pycLabel(d)} · уровень ${li + 1}`, pyc: true, slides } : null;
    if (slide) {
      appState.deckI = index;
      reader.seen.add(index);
    }
    const position = {slide: slide ? index : null, task: PYC_FOCUS};
    writeJSON(codeKey('reader:' + reader.key), {...position, seen: [...reader.seen]});
    learningMemory({[pycTrack || 'pyc']: {m: mid, l: li, ...position, readerTarget: `${d.title} · ${lv.title}`}});

    const groups = mods.map(mod => ({
      title: mod.title,
      items: mod.levels.map((level, i) => ({
        title: level.title, attrs: pycLevelAttrs(mod.id, i),
        active: mod.id === mid && i === li, disabled: i >= mod.open,
        done: level.tasks.length > 0 && level.tasks.every(pycDone),
      })),
    }));
    const steps = slides.map((sl, i) => ({
      title: sl.h, kind: 'theory', done: reader.seen.has(i), attrs: `data-pyc-reader="${i}"`,
    })).concat(tasks.map(t => ({
      title: t.h, kind: 'practice', done: t.ok,
      attrs: `data-pyc-focus="${esc(t.id)}" aria-pressed="${t.id === PYC_FOCUS}"`,
    })));
    const levelLink = (mod, l, edge, label) => ({label, attrs: pycLevelAttrs(mod.id, l) + ` data-pyc-edge="${edge}"`});
    let previous = index > 0 ? {label: 'Назад', attrs: `data-pyc-reader="${index - 1}"`} : null;
    let next = index + 1 < total ? {label: 'Далее', attrs: `data-pyc-reader="${index + 1}"`} : null;
    if (!previous) {
      const prev = li > 0 ? m : mods[mi - 1];
      if (prev?.open) previous = levelLink(prev, li > 0 ? li - 1 : prev.open - 1, 'end', 'Предыдущий урок');
    }
    if (!next) {
      if (li + 1 < m.open) next = levelLink(m, li + 1, 'start', 'Следующий урок');
      else if (li + 1 === m.levels.length) {
        next = mods[mi + 1] ? levelLink(mods[mi + 1], 0, 'start', 'Следующий модуль') : {label: 'К плану курса', attrs: 'data-pyc-home'};
      }
    }
    const solved = mods.reduce((a, mod) => a + pycModDone(mod), 0);
    const count = mods.reduce((a, mod) => a + pycModTotal(mod), 0);
    const workshop = PYC_WORKSHOPS[mid];
    const workshopLink = workshop ? `<button type="button" class="link-btn" ${pycLevelAttrs(workshop[0], 0)}>${esc(workshop[1])}</button>` : '';
    const unlocking = !next && li + 1 < m.levels.length ? `<p class="fm-note">Для перехода на следующий уровень реши ${lv.need} ${plural(lv.need, 'задачу', 'задачи', 'задач')}. Решено: ${done}.</p>` : '';
    const goal = index === 0 && lv.goal ? `<p class="pyc-goal">${esc(lv.goal)}</p>` : '';
    const material = slide ? courseSlidePanel(slides, index) : task ? pycTaskHtml(task, index - slides.length) : '';
    $('#scopeInfo').innerHTML = `<span class="scope-title">Программирование · ${esc(pycLabel(d))}</span><span class="scope-stats">уровень ${li + 1} из ${d.levels}</span>`;
    trainerEl.innerHTML = courseReader({
      courseTitle: pycTrack ? m.title : 'Программирование для ЕГЭ', progressLabel: `Решено ${solved} из ${count} задач`,
      progressPercent: count ? pct(solved / count) : 0, groups, lessonTitle: lv.title, lessonMeta: d.title,
      steps, index, body: goal + material + unlocking + workshopLink, previous, next, backAttrs: 'data-pyc-home',
    });
    if (slide) finishCourseSlide();
    else if (task) renderMath(trainerEl.querySelector('.pyc-cond'));
    window.scrollTo(0, keepScroll ? y : 0);
  }
  function pycFilesHtml(files) {
    return (files || []).length ? `<div class="files pyc-files"><span>Файлы:</span>${files.map(f =>
      `<a class="file" href="${esc(f.url)}" download="${esc(f.name)}">${esc(f.name)}<small>${f.size > 1024 ? Math.round(f.size / 1024) + ' КБ' : f.size + ' Б'}</small></a>`).join('')}</div>` : '';
  }
  function pycTaskHtml(t, i) {
    const st = t.ok ? 'ok' : t.tries ? 'bad' : '';
    const graded = t.practice?.graded;
    return `<div class="pyc-task ${st}" id="pt-${esc(t.id.replace('.', '-'))}" data-pyc-task="${esc(t.id)}">
      <div class="pyc-th"><span class="pyc-tn">${t.ok ? '✓' : i + 1}</span><b>${esc(t.h)}</b><span class="pyc-stars" title="сложность">${PYC_STARS(t.stars || 1)}</span>
        <span class="pyc-st">${t.ok ? (t.independent ? 'решено самостоятельно' : t.solution_seen ? 'решено после разбора' : t.hint_used ? 'решено с подсказкой' : 'решено') : t.tries ? `попыток: ${t.tries}` : ''}</span></div>
      <div class="cond pyc-cond">${safeHtml(t.cond)}</div>
      ${pycFilesHtml(t.files)}
      ${graded ? `<div class="learning-practice"><b>Пример ввода</b><pre>${esc(t.practice.stdin.trim())}</pre><b>Вывод</b><pre>${esc(t.practice.cases[0].output)}</pre>
        <p>Напиши программу в редакторе Python. Для зачёта она должна дать верный вывод на каждом наборе.</p></div>` :
        t.practice ? `<div class="learning-practice"><b>Программа должна работать на разных данных</b><p>Первый ввод: <code>${esc(t.practice.stdin.trim())}</code>. Напиши программу, открой Python и проверь тесты. В поле ответа отправь вывод для первого ввода.</p><pre>${esc(t.practice.cases.map((c, i) => `Пример ${i+1}: ввод ${JSON.stringify(c.input.trim())} → ${c.output}`).join('\n'))}</pre></div>` : ''}
      ${t.regex ? pycRegexHtml(t) : t.worksheet ? pycSheetHtml(t) : `<div class="pyc-act">
        <button type="button" class="btn" data-pyc-py="${esc(t.id)}">▶ Решать в Python</button>
        <button type="button" class="btn" data-learning-lab="task" data-task="${esc(t.id)}">По шагам в лаборатории</button>
        ${t.practice ? `<button type="button" class="btn" data-pyc-tests="${esc(t.id)}">Проверить код на ${t.practice.cases.length} примерах</button>` : ''}
        ${graded ? '' : `<form class="pyc-form" data-pyc-form="${esc(t.id)}" autocomplete="off">
          <input class="inp pyc-ans" maxlength="300" placeholder="${t.ok ? 'Решено ✓' : 'Ответ'}" value="${esc(t.ok ? t.ans || '' : readJSON(codeKey('pyc-answer:' + t.id)) ?? '')}"${t.ok ? ' readonly' : ''}>
          ${t.ok ? '' : '<button type="submit" class="btn primary">Проверить</button>'}
        </form>`}
        <span class="pyc-msg" aria-live="polite"></span>
      </div>`}
      ${t.hint && !t.ok ? `<details class="pyc-more" data-pyc-help="hint" data-task="${esc(t.id)}"><summary>💡 Подсказка</summary><div>${safeHtml(t.hint)}</div></details>` : ''}
      ${t.note && t.ok ? `<div class="sl-nuance nk-secret"><b class="nk">💡 Секрет.</b> ${safeHtml(t.note)}</div>` : ''}
      ${t.sol ? pycSolHtml(t) : ''}
    </div>`;
  }
  function pycSolHtml(t) {
    return `<details class="pyc-more pyc-sol" data-pyc-help="solution" data-task="${esc(t.id)}"${t.ok ? '' : ''}><summary>${t.ok ? '📖 Эталонное решение' : '📖 Разбор (после трёх попыток)'}</summary>
      <pre class="sl-code">${highlightPy(t.sol)}</pre>
      <div class="sl-btns"><button type="button" class="btn ghost" data-pyc-sol="${esc(t.id)}">▶ Открыть разбор в Python</button>
        ${t.ok && t.ans && !t.regex && !t.worksheet && !t.practice?.graded ? `<span class="sl-ok"><i aria-hidden="true">✓</i>Ответ: <b>${esc(t.ans)}</b></span>` : ''}</div></details>`;
  }
  const pycTask = id => PYC_L && PYC_L.level.tasks.find(t => t.id === id);
  function pycPyTask(t, label) {
    return { id: 'pyc:' + t.id, n: PYC_L.n || 0, pyc: true, label,
      starter: t.submitted_code ?? t.practice?.starter ?? '', stdin: t.practice?.stdin ?? '',
      att: (t.files || []).map(f => ({ name: f.name, href: f.url })) };
  }
  function pycOpenPy(id, solution) {
    const t = pycTask(id);
    if (!t) return;
    const k = PYC_L.level.tasks.indexOf(t) + 1;
    const program = pycPyTask(t, `${pycLabel(PYC_L)} · ур. ${PYC_L.l + 1} · задача ${k}`);
    if (solution != null) {
      program.id = 'pyc-solution:' + id;
      program.label += ' · разбор';
      program.starter = solution;
    }
    appState.PYC_PY = program;
    if (pyOpen()) pySync(); else togglePy(true);
  }
  async function pycCheck(id, form) {
    const inp = form.querySelector('.pyc-ans');
    const answer = inp.value.trim();
    if (!answer) { inp.focus(); return; }
    const pid = 'pyc:' + id;
    const code = PY.task && PY.task.id === pid ? $('#pyCode').value : readCode(pid);
    return pycSubmit(id, form, code == null ? {answer} : {answer, code});
  }
  async function pycSubmit(id, form, data) {
    const box = form.closest('.pyc-task'), msg = box.querySelector('.pyc-msg');
    const btn = form.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;
    const current = learningSessionGuard(), level = PYC_L, request = pycLevelRequest, t = pycTask(id);
    if (!t) return;
    const onTask = () => current() && appState.courseShown && appState.pageKind === 'pyc'
      && request === pycLevelRequest && PYC_L === level && box.isConnected;
    let r;
    try {
      await pycFlushHelp();
      if (!current()) return;
      r = await api('pyc/check', { task: id, ...data });
    } catch (e) {
      if (!onTask()) return;
      if (btn) btn.disabled = false;
      msg.textContent = e.message || 'Не удалось сохранить ответ. Повтори попытку.';
      if (data.outputs && PY.task?.id === 'pyc:' + id) $('#pycDockStatus').textContent = msg.textContent;
      netError(e); return;
    }
    if (!current()) return;
    if (btn) btn.disabled = false;
    if (r.verified_rows) {
      if (!onTask()) return;
      pycSheetResult(t, form, data.rows);
      msg.className = 'pyc-msg'; msg.textContent = `Шаг ${r.verified_rows} принят.`;
      return;
    }
    t.tries = r.tries;
    if (PYC?.progress) PYC.progress[id] = { ok: r.ok || t.ok, tries: r.tries };
    if (r.sol) t.sol = r.sol;
    if (r.ok) {
      t.ok = true;
      t.ans = r.ans;
      if (t.worksheet) writeJSON(pycSheetKey(t), null);
      if (data.answer) writeJSON(codeKey('pyc-answer:' + id), null);
      if (onTask() && t.practice?.graded && PY.task?.id === 'pyc:' + id) $('#pycDockStatus').textContent = 'Все наборы пройдены. Задача зачтена.';
      toast(r.opened ? 'Верно. Открыт следующий уровень' : '✅ Верно!', r.opened ? 4000 : 2000);
      if (r.opened) { await pycLoad().catch(() => {}); }
      if (onTask()) await openPycLevel(level.id, level.l, true, id);
      return;
    }
    if (!onTask()) return;
    if (!t.ok) {
      box.classList.add('bad');
      box.querySelector('.pyc-st').textContent = `попыток: ${r.tries}`;
    }
    if (r.cell && t.worksheet) {
      pycSheetResult(t, form, data.rows, r.cell);
      const field = t.worksheet.fields[r.cell.column];
      msg.textContent = `Шаг ${r.cell.row + 1}, поле «${field.label}». ${field.tip}`;
    } else if (r.case_error && t.practice?.graded) {
      const i = r.case_error.index;
      msg.textContent = `Набор ${i + 1}. Ввод:\n${t.practice.cases[i].input.trim()}\nОжидалось: ${r.case_error.expected}\nПолучено: ${data.outputs[i].trim() || '(пусто)'}`;
      if (PY.task?.id === 'pyc:' + id) $('#pycDockStatus').textContent = msg.textContent;
    } else if (r.mismatch && t.regex) msg.innerHTML = pycRegexMismatch(t, data.matches, r.mismatch);
    else msg.textContent = 'Неверно — проверьте программу и вопрос задачи';
    msg.className = 'pyc-msg bad';
    box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
    if (r.sol && !box.querySelector('.pyc-sol')) box.insertAdjacentHTML('beforeend', pycSolHtml(t));
  }

  trainerEl.addEventListener('click', e => {
    if (!appState.courseShown) return;
    const lv = e.target.closest('[data-pyc-lv]');
    if (lv && !lv.disabled) {
      const [m, l] = lv.dataset.pycLv.split(':');
      openPycLevel(m, +l, false, null, lv.dataset.pycEdge);
      return;
    }
    if (appState.pageKind !== 'pyc') return;
    const step = e.target.closest('[data-pyc-reader]');
    if (step && PYC_L) { pycShowStep(+step.dataset.pycReader); return; }
    const focus = e.target.closest('[data-pyc-focus]');
    if (focus && PYC_L) {
      const lv = PYC_L.level, i = lv.tasks.findIndex(t => t.id === focus.dataset.pycFocus);
      if (i >= 0 && focus.dataset.pycFocus !== PYC_FOCUS) pycShowStep(lv.slides.length + i);
      return;
    }
    const tests = e.target.closest('[data-pyc-tests]');
    if (tests) { pycTestCode(tests.dataset.pycTests, tests); return; }
    if (e.target.closest('[data-pyc-home]')) { openPyc(pycTrack); return; }
    const py = e.target.closest('[data-pyc-py]');
    if (py) { pycOpenPy(py.dataset.pycPy); return; }
    const sol = e.target.closest('[data-pyc-sol]');
    if (sol) { const t = pycTask(sol.dataset.pycSol); if (t) pycOpenPy(t.id, t.sol); }
  });
  trainerEl.addEventListener('submit', e => {
    const f = e.target.closest('[data-pyc-form]');
    if (!f) return;
    e.preventDefault();
    pycCheck(f.dataset.pycForm, f);
  });
  trainerEl.addEventListener('input', e => {
    if (e.target.matches('.pyc-ans')) {
      const box = e.target.closest('[data-pyc-task]'), msg = box.querySelector('.pyc-msg');
      writeJSON(codeKey('pyc-answer:' + box.dataset.pycTask), e.target.value);
      msg.textContent = ''; msg.className = 'pyc-msg';
    }
  });
  /** Учитель задал пароль, закрыл курс всем или выключил его — замок и экран курса обновляются сразу. */
  function refreshLearningAccess(changed, pythonSettings) {
    if (!appState.courseShown) return;
    if (appState.pageKind === null && changed.course) {
      if (appState.COURSE_OK) openCourse();
      else { ++courseLessonRequest; appState.DECK = null; courseLock(); }
    }
    if (appState.pageKind === 'lab' && changed.lab) openLab(LAB.view);
    if (appState.pageKind === 'ardgate' && changed.arduino) openArdGate();
    if (appState.pageKind === 'pyc' && (changed.python || pythonSettings)) {
      if (!appState.PYC_OK) {
        if (changed.python) { ++pycLevelRequest; PYC_L = null; pycStopTests(); pycLock('', () => openPyc(pycTrack)); }
      } else if (!PYC_L || changed.python) openPyc(pycTrack);
    }
  }

  trainerEl.addEventListener('toggle', e => {
    const el = e.target;
    if (!el.open || !el.dataset.pycHelp || !el.dataset.task) return;
    const task = pycTask(el.dataset.task); if (!task) return;
    const field = el.dataset.pycHelp === 'hint' ? 'hint_used' : 'solution_seen';
    if (task[field]) return;
    PYC_PENDING_HELP.set(task.id + ':' + field, { sid: appState.student?.sid, task, kind: el.dataset.pycHelp, field });
    pycFlushHelp().catch(() => toast('Не удалось сохранить использование подсказки. Проверь подключение.', 4000));
  }, true);
  function pycFlushHelp() {
    const current = learningSessionGuard();
    PYC_HELP = PYC_HELP.catch(() => {}).then(async () => {
      if (!current()) return;
      for (const [key, item] of PYC_PENDING_HELP) {
        if (item.sid !== appState.student?.sid) { PYC_PENDING_HELP.delete(key); continue; }
        await api('pyc/help', { task: item.task.id, kind: item.kind });
        if (!current()) return;
        if (item.sid !== appState.student?.sid || PYC_PENDING_HELP.get(key) !== item) continue;
        item.task[item.field] = true; PYC_PENDING_HELP.delete(key);
      }
    });
    return PYC_HELP;
  }
  let PYC_TEST = null;
  function pycStopTests() { if (PYC_TEST) PYC_TEST.cancel(); }
  async function pycTestCode(id, button) {
    if (PYC_TEST) { toast('Дождись завершения текущей проверки.', 2500); return; }
    const task = pycTask(id); if (!task?.practice) return;
    pycOpenPy(id);
    const code = $('#pyCode').value, box = button.closest('.pyc-task'), msg = box.querySelector('.pyc-msg');
    if (!code.trim()) { msg.textContent = 'Сначала напиши программу в редакторе Python.'; return; }
    const status = text => { msg.textContent = text; if (PY.task?.id === 'pyc:' + id) $('#pycDockStatus').textContent = text; };
    button.disabled = true; $('#pycDockTests').disabled = true; $('#pycDockStop').hidden = false; status('Загружаю Python для учебной проверки…');
    let worker;
    try { worker = new EgePythonWorker('py-worker.js' + (RULES.py_local ? '?local=1' : '')); }
    catch (err) { button.disabled = false; $('#pycDockTests').disabled = false; $('#pycDockStop').hidden = true; status('Браузер не смог запустить проверку Python.'); return; }
    let timer, index = 0, passed = 0, output = '', error = '', finished = false;
    const finish = text => {
      if (finished) return; finished = true; clearTimeout(timer); worker.terminate(); PYC_TEST = null;
      $('#pycDockTests').disabled = false; $('#pycDockStop').hidden = true;
      if (button.isConnected) { button.disabled = false; status(text); }
    };
    PYC_TEST = { button, cancel: () => finish('Проверка остановлена.') };
    const outputs = [];
    const norm = value => String(value).trim().replace(/\s+/g, ' ');
    const next = () => {
      if (!button.isConnected) { finish('Проверка остановлена.'); return; }
      const test = task.practice.cases[index]; output = ''; error = '';
      clearTimeout(timer); timer = setTimeout(() => finish(`Пример ${index+1}: остановлено через 5 секунд. Проверь цикл.`), 5000);
      worker.postMessage({ type: 'run', code, files: (task.files || []).map(f => ({ name: f.name, url: f.url })), stdin: test.input });
      status(`Проверяю пример ${index+1} из ${task.practice.cases.length}…`);
    };
    timer = setTimeout(() => finish('Не удалось загрузить Python. Проверь интернет и повтори.'), 90000);
    worker.onmessage = e => {
      const m = e.data; if (finished) return;
      if (m.type === 'ready') { next(); return; }
      if (m.type === 'out') output += m.text;
      if (m.type === 'err') error += m.text;
      if (output.length + error.length > 8000) { finish('Слишком много вывода. Проверь цикл и print().'); return; }
      if (m.type !== 'done') return;
      const test = task.practice.cases[index];
      if (!m.ok || error) { finish(`Пример ${index+1}: ошибка. ${error.slice(0, 700) || 'Python не загрузился или выполнение прервано.'}`); return; }
      if (task.practice.graded) outputs.push(output.trim());
      else if (norm(output) !== norm(test.output)) { finish(`Пример ${index+1}: ожидалось «${test.output}», получено «${output.trim()}». Исправь программу.`); return; }
      passed++; index++;
      if (index < task.practice.cases.length) { next(); return; }
      if (!task.practice.graded) { finish(`Учебная проверка: ${passed} из ${index} примеров пройдены. Для зачёта отправь ответ для первого ввода.`); return; }
      finish('Сверяю ответы…');
      button.disabled = true; $('#pycDockTests').disabled = true;
      pycSubmit(id, box, {outputs, code}).finally(() => { button.disabled = false; $('#pycDockTests').disabled = false; });
    };
    worker.onerror = () => finish('Не удалось запустить Python. Повтори проверку.');
  }
  new MutationObserver(() => { if (PYC_TEST && !PYC_TEST.button.isConnected) pycStopTests(); }).observe(trainerEl, { childList: true });
  window.addEventListener('pagehide', pycStopTests);

  function pycDockTools(t) {
    const task = t?.pyc && pycTask(t.id.slice(4)), tools = $('#pycDockTools');
    if (!tools) return;
    tools.hidden = !task;
    if (!task) return;
    $('#pycDockTests').hidden = !task.practice;
    $('#pycDockStatus').textContent = '';
  }
  $('#pycDockTests')?.addEventListener('click', () => { if (PY.task?.pyc) trainerEl.querySelector(`[data-pyc-tests="${CSS.escape(PY.task.id.slice(4))}"]`)?.click(); });
  $('#pycDockLab')?.addEventListener('click', () => { if (PY.task?.pyc) trainerEl.querySelector(`[data-learning-lab="task"][data-task="${CSS.escape(PY.task.id.slice(4))}"]`)?.click(); });
  $('#pycDockBack')?.addEventListener('click', () => togglePy(false));
  $('#pycDockStop')?.addEventListener('click', pycStopTests);
  $('#pyCode')?.addEventListener('input', () => {
    if (PYC_TEST) pycStopTests();
    if ($('#pycDockStatus')?.textContent) $('#pycDockStatus').textContent = 'Код изменён. Запусти проверку ещё раз.';
  });
