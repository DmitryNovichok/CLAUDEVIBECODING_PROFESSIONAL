  // ------------------------------------------------------------ Python в браузере
  // Настоящий CPython (Pyodide) в отдельном потоке: math, itertools, functools, ipaddress, re, string, collections…
  // Файлы задания лежат рядом с кодом — open('17.txt') работает. Черепашка для №6 рисует на холсте.
  const PY_BTN = '<button type="button" class="icon-btn py-btn" id="pyBtn" title="Решить на Python прямо здесь">Python</button>';
  const PY = { worker: null, ready: false, running: false, task: null, draft: null, revision: 0, sent: {} };
  const pyAttachments = new Map();
  const pyOpen = () => !$('#pyDock').hidden;
  const pyTaskNow = () => (courseShown && (pageKind === 'pyc' || (DECK && pageKind === null)) ? PYC_PY
    : (examShown && EX ? byId.get((EX.items[EX.cur] || {}).id) : cur && cur.task)) || null;

  // ------------------------------------------------------------ маркер поверх условия
  // Рисунки — штрихи в долях ширины условия (при смене ширины окна не съезжают); у каждого задания свои,
  // сохраняются на устройстве для этого ученика и работы. Ластик стирает штрих целиком.
  const MARK_BTN = '<button type="button" class="icon-btn mark-btn" id="markBtn" title="Маркер — рисовать поверх условия" aria-pressed="false">'
    + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg><span>Маркер</span></button>';
  const MARK_COLORS = [['#ef4444', 'Красный'], ['#3b82f6', 'Синий'], ['#22c55e', 'Зелёный']];
  const MARK = { on: false, tool: 'pen', color: MARK_COLORS[0][0], strokes: new Map(), cv: null, cond: null, key: null, ro: null, drawing: null };
  const markStrokes = () => { if (!MARK.strokes.has(MARK.key)) MARK.strokes.set(MARK.key, []); return MARK.strokes.get(MARK.key); };
  function markSave(key) {
    const strokes = MARK.strokes.get(key);
    if (strokes) writeJSON('egeTrainer.mark.' + key, strokes);
  }
  window.addEventListener('pagehide', () => { if (MARK.drawing) markSave(MARK.key); });
  window.addEventListener('egeshka:session-ended', () => {
    if (bdOpen()) toggleBoard(false);
    BD.task = null; BD.drawing = null; BD.strokes = [];
    if (MARK.drawing) markSave(MARK.key);
    MARK.ro?.disconnect();
    MARK.cv?.remove();
    MARK.drawing = MARK.key = MARK.cv = MARK.cond = null;
    MARK.strokes.clear();
    markSetOn(false);
  });

  function markRedraw() {
    const cv = MARK.cv, cond = MARK.cond;
    if (!cv || !cond) return;
    const w = cond.clientWidth, h = cond.scrollHeight, dpr = window.devicePixelRatio || 1;
    if (!w || !h) return;
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    if (cv.width !== Math.round(w * dpr)) cv.width = Math.round(w * dpr);
    if (cv.height !== Math.round(h * dpr)) cv.height = Math.round(h * dpr);
    const g = cv.getContext('2d');
    g.setTransform(cv.width / w, 0, 0, cv.height / h, 0, 0);
    g.clearRect(0, 0, w, h);
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const s of MARK.strokes.get(MARK.key) || []) {
      g.strokeStyle = s.c; g.lineWidth = 3; g.globalAlpha = .9;
      g.beginPath();
      s.p.forEach(([x, y], i) => (i ? g.lineTo(x * w, y * w) : g.moveTo(x * w, y * w)));
      if (s.p.length === 1) g.lineTo(s.p[0][0] * w + .1, s.p[0][1] * w);
      g.stroke();
    }
  }
  /** Холст поверх условия текущего задания (после каждой перерисовки задания). */
  function markAttach() {
    // слайд курса или условие задания; у каждого слайда свой рисунок
    const stage = courseShown && DECK && $('#crsDeck .crs-stage');
    const cond = stage || $('#cond'), t = stage ? null : pyTaskNow();
    const key = stage ? drawingScope(null, `deck:${DECK.n}:${deckI}`) : t && drawingScope(t);
    if (!cond || !key) { MARK.cv = MARK.cond = null; return; }
    if (MARK.cond === cond && MARK.cv && MARK.cv.isConnected && MARK.key === key) return;
    if (MARK.drawing) markSave(MARK.key);
    if (MARK.cv && MARK.cv.isConnected) MARK.cv.remove();
    if (!MARK.strokes.has(key)) {
      const saved = readJSON('egeTrainer.mark.' + key);
      if (Array.isArray(saved)) MARK.strokes.set(key, saved);
    }
    MARK.drawing = null;
    MARK.key = key; MARK.cond = cond;
    cond.classList.add('mark-host');
    const cv = document.createElement('canvas');
    cv.className = 'mark-canvas';
    cond.appendChild(cv);
    MARK.cv = cv;
    if (MARK.ro) MARK.ro.disconnect();
    MARK.ro = new ResizeObserver(markRedraw);
    MARK.ro.observe(cond);
    cv.addEventListener('pointerdown', markDown);
    markRedraw();
    markSetOn(MARK.on);
  }
  function markPoint(e) {
    const cv = e.currentTarget, r = cv.getBoundingClientRect();
    // Курсор и видимые границы холста — в одной системе координат при любом масштабе.
    // Обе координаты штриха хранятся в долях ширины, в том числе вертикальная.
    return [(e.clientX - r.left) / r.width,
            (e.clientY - r.top) / r.height * (cv.clientHeight / cv.clientWidth)];
  }
  function markErase(pt) {
    const list = markStrokes(), w = MARK.cond.clientWidth, R = 14 / w;
    const keep = list.filter(s => !s.p.some(([x, y]) => Math.hypot(x - pt[0], y - pt[1]) < R));
    if (keep.length !== list.length) { MARK.strokes.set(MARK.key, keep); markRedraw(); }
  }
  function markDown(e) {
    if (!MARK.on) return;
    e.preventDefault();
    const canvas = MARK.cv, key = MARK.key;
    canvas.setPointerCapture(e.pointerId);
    const pt = markPoint(e);
    if (MARK.tool === 'eraser') { MARK.drawing = 'erase'; markErase(pt); }
    else { MARK.drawing = { c: MARK.color, p: [pt] }; markStrokes().push(MARK.drawing); markRedraw(); }
    const move = ev => {
      if (MARK.cv !== canvas) return;
      const p = markPoint(ev);
      if (MARK.drawing === 'erase') markErase(p);
      else if (MARK.drawing) { MARK.drawing.p.push(p); markRedraw(); }
    };
    const up = () => {
      if (MARK.cv === canvas) MARK.drawing = null;
      markSave(key);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    };
    MARK.cv.addEventListener('pointermove', move);
    MARK.cv.addEventListener('pointerup', up);
    MARK.cv.addEventListener('pointercancel', up);
  }
  function markBarHtml() {
    return MARK_COLORS.map(([c, n]) => `<button type="button" class="mark-swatch${MARK.tool === 'pen' && MARK.color === c ? ' on' : ''}" data-mcolor="${c}" style="--sw:${c}" title="${n}" aria-label="${n}"></button>`).join('')
      + `<button type="button" class="mark-tool${MARK.tool === 'eraser' ? ' on' : ''}" data-mtool="eraser" title="Ластик — стирает линию целиком" aria-label="Ластик"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L11 21"/><path d="M22 21H7M5 11l9 9"/></svg></button>`
      + '<button type="button" class="mark-tool" data-mtool="clear" title="Стереть всё на этом задании" aria-label="Стереть всё"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button>';
  }
  function markSetOn(on) {
    MARK.on = on;
    const btn = $('#markBtn');
    if (btn) { btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', String(on)); }
    if (MARK.cv) MARK.cv.classList.toggle('active', on);
    let bar = $('#markBar');
    if (on && btn && !bar) {
      bar = document.createElement('span');
      bar.className = 'mark-bar'; bar.id = 'markBar';
      btn.after(bar);
    }
    if (bar) { if (on) bar.innerHTML = markBarHtml(); else bar.remove(); }
  }
  document.addEventListener('click', e => {
    if (e.target.closest('#markBtn')) { markAttach(); markSetOn(!MARK.on); return; }
    const sw = e.target.closest('[data-mcolor]');
    if (sw) { MARK.color = sw.dataset.mcolor; MARK.tool = 'pen'; markSetOn(true); return; }
    const tl = e.target.closest('[data-mtool]');
    if (tl) {
      if (tl.dataset.mtool === 'clear') {
        MARK.strokes.set(MARK.key, []);
        markSave(MARK.key);
        markRedraw(); return;
      }
      MARK.tool = MARK.tool === 'eraser' ? 'pen' : 'eraser'; markSetOn(true);
    }
  });
  // задание перерисовалось (новое, проверка, вариант) — вернуть холст и рисунок
  new MutationObserver(() => { if ($('#cond') && (!MARK.cond || !MARK.cond.isConnected || MARK.cond !== $('#cond'))) markAttach(); })
    .observe(trainerEl, { childList: true });
  const codeKey = id => `egeshka.code.${student ? student.sid : 'local'}.${id}`;
  function trainingDraft(tid, scope) {
    if (scope) return `training-scope:${encodeURIComponent(scope)}:${tid}`;
    const key = `training:${tid}`;
    try {
      // The old tab kept one attempt-specific draft. It is unambiguously ordinary training.
      const old = sessionStorage.getItem(codeKey('training'));
      if (old?.startsWith(key + ':') && readCode(key) === null) {
        const code = sessionStorage.getItem(codeKey(old));
        if (code !== null) writeCode(key, code);
      }
    } catch (e) { /* the scoped server copy remains available */ }
    return key;
  }
  const codeStore = () => isTemp() ? sessionStorage : localStorage;
  function readCode(id) {
    if (!id) return null;
    try {
      const store = codeStore(), key = codeKey(id);
      let value = store.getItem(key);
      if (value === null && store === sessionStorage) {
        value = localStorage.getItem(key);     // drafts on shared computers from before session-scoped storage
        if (value !== null) store.setItem(key, value);
      }
      return value;
    } catch (e) { return null; }
  }
  function writeCode(id, code) {
    if (!id) return;
    try {
      codeStore().setItem(codeKey(id), code);
    } catch (e) { /* нет места */ }
  }
  function pyDraftFor(t) {
    if (!t) return null;
    if (t.pyc) return t.id;
    if (examShown && EX) return examPythonDraft(EX, t.id);
    return cur?.task.id === t.id ? cur.pyDraft : null;
  }
  const editorDraft = () => PY.task && (PY.task.pyc ? PY.task.id : PY.draft);
  // Virtual files and output belong to one signed-in pupil. Destroy all Python
  // contexts before switching accounts, including checks running in other views.
  function pyDisposeSession() {
    if (editorDraft() && $('#pyCode').value) writeCode(editorDraft(), $('#pyCode').value);
    pyResetDraftSync();
    ++PY.revision;
    if (PY.worker) PY.worker.terminate();
    for (const entry of pyAttachments.values()) { clearTimeout(entry.timer); pySendAttachment(entry); }
    pyAttachments.clear();
    Object.assign(PY, { worker: null, ready: false, running: false, task: null, draft: null, sent: {} });
    resetLearningSession();
    for (const id of ['pyCode', 'pyIn', 'labCode', 'labStdin']) if ($('#' + id)) $('#' + id).value = '';
    for (const id of ['pyOut', 'pyFiles', 'pyTask', 'labOutput', 'labVariables', 'labStack', 'labTraceCode', 'bugRoot'])
      if ($('#' + id)) $('#' + id).textContent = '';
    if ($('#pyTurtle')) $('#pyTurtle').hidden = true;
    if ($('#pyCanvas')) $('#pyCanvas').width = $('#pyCanvas').width;
    TT.ops = null; TT.drag = null;
    if ($('#pyDock')) $('#pyDock').hidden = true;
    if ($('#pyRun')) $('#pyRun').hidden = false;
    if ($('#pyStop')) $('#pyStop').hidden = true;
    document.body.classList.remove('py-open');
    $$('#pyBtn').forEach(b => b.classList.remove('on'));
    window.dispatchEvent(new Event('egeshka:session-ended'));
  }
  function pyFilesOf(t) {
    return (t && t.att || []).map(a => ({ name: a.name, url: new URL(a.href, location.href).href }))
      .filter(f => new URL(f.url).origin === location.origin);
  }
  /** Редактор открывается пустым: заготовки для черепахи (№6) и файлов (№17 и др.) убраны — пишем сами. */
  function pyStarter() { return ''; }
  function setPyStatus(text, cls) {
    const el = $('#pyStatus');
    el.textContent = text;
    el.className = 'py-status' + (cls ? ' ' + cls : '');
  }
  function ensureWorker() {
    if (PY.worker) return;
    PY.ready = false;
    if (typeof Worker === 'undefined') { setPyStatus('Этот браузер не умеет запускать Python', 'bad'); return; }
    PY.worker = new EgePythonWorker('py-worker.js' + (RULES.py_local ? '?local=1' : ''));
    setPyStatus('Загружаю Python… (в первый раз около 10 МБ, потом из кеша)');
    PY.worker.onmessage = ev => {
      const m = ev.data;
      if (m.type === 'status') setPyStatus(m.text);
      else if (m.type === 'ready') { PY.ready = true; if (!PY.running) setPyStatus(`Python ${m.version ? '(Pyodide ' + m.version + ') ' : ''}готов. Ctrl+Enter — запустить.`); }
      else if (m.type === 'out' || m.type === 'err') pyPrint(m.text, m.type === 'err');
      else if (m.type === 'turtle') drawTurtle(m.ops);
      else if (m.type === 'done') {
        PY.running = false;
        $('#pyRun').hidden = false;
        $('#pyStop').hidden = true;
        setPyStatus(m.ok ? `Готово за ${(m.ms / 1000).toFixed(m.ms < 10000 ? 2 : 1)} с` : 'Ошибка — смотрите сообщение ниже', m.ok ? 'ok' : 'bad');
        if (m.fatal) { PY.worker.terminate(); PY.worker = null; ensureWorker(); }   // интерпретатор сломан — запускаем новый
      }
    };
    PY.worker.onerror = () => {
      if (PY.worker) PY.worker.terminate();
      PY.worker = null; PY.ready = false; PY.running = false;
      $('#pyRun').hidden = false; $('#pyStop').hidden = true;
      setPyStatus('Python не загрузился. Проверьте интернет и повторите запуск.', 'bad');
    };
  }
  function pyPrint(text, isErr) {
    const out = $('#pyOut');
    if (isErr) {
      const span = document.createElement('span');
      span.className = 'py-err';
      span.textContent = text;
      out.appendChild(span);
    } else {
      out.appendChild(document.createTextNode(text));
    }
    out.scrollTop = out.scrollHeight;
  }
  function pyRun() {
    if (PY.running) return;
    const t = PY.task;
    const code = $('#pyCode').value;
    writeCode(editorDraft(), code);
    if (!code.trim()) { setPyStatus('Напишите код', 'bad'); return; }
    ensureWorker();
    $('#pyOut').textContent = '';
    pyStale(false); PY.ran = code;
    $('#pyTurtle').hidden = true;
    PY.running = true;
    $('#pyRun').hidden = true;
    $('#pyStop').hidden = false;
    setPyStatus(PY.ready ? 'Выполняется…' : 'Загружаю Python… код запустится сразу после загрузки');
    PY.worker.postMessage({ type: 'run', code, files: pyFilesOf(t), stdin: $('#pyIn').value });
  }
  function pyStop() {
    if (PY.worker) PY.worker.terminate();
    PY.worker = null;
    PY.running = false;
    $('#pyRun').hidden = false;
    $('#pyStop').hidden = true;
    pyPrint('\n■ Остановлено\n', true);
    ensureWorker();                         // сразу готовим новый — следующий запуск будет быстрым
    setPyStatus('Остановлено. Python перезапускается…');
  }
  function togglePy(force) {
    const open = force != null ? force : !pyOpen();
    if (open && bdOpen()) toggleBoard(false);
    $('#pyDock').hidden = !open;
    document.body.classList.toggle('py-open', open);
    $$('#pyBtn').forEach(b => b.classList.toggle('on', open));
    if (!open) { pyFlushDrafts(); return; }
    ensureWorker();
    pySync();
    $('#pyCode').focus();
  }
  async function pySync() {
    if (!pyOpen()) return;
    $$('#pyBtn').forEach(b => b.classList.add('on'));
    const t = pyTaskNow();
    const draft = pyDraftFor(t);
    if (PY.task?.id === t?.id && editorDraft() === draft) return;
    pyFlushDrafts();
    if (PY.running) pyStop();
    PY.task = t;
    PY.draft = draft;
    ++PY.revision;
    $('#pyIn').value = t?.pyc ? readJSON(codeKey('stdin:' + t.id)) ?? t.stdin ?? '' : '';
    $('#pyCode').value = readCode(draft) ?? (t?.pyc ? t.starter ?? '' : pyStarter(t));
    pyDraftStatus(null);
    updateGutter();
    $('#pyOut').textContent = '';
    pyStale(false); PY.ran = null;
    if (PY.ready) setPyStatus('Python готов. Ctrl+Enter — запустить.');
    $('#pyTurtle').hidden = true;
    if (!t) {
      $('#pyTask').textContent = $('#pyFiles').textContent = '';
      $('#pyAttach').hidden = true;
      return;
    }
    pycDockTools(t);
    const files = pyFilesOf(t);
    $('#pyTask').textContent = t.pyc ? t.label : `задание ${numLabel(t.n)}`;
    $('#pyFiles').innerHTML = files.length
      ? 'Файлы рядом с кодом: ' + files.map(f => `<code>open('${esc(f.name)}')</code>`).join(' ')
      : (t.att || []).length ? 'Файлы этого задания лежат на другом сайте — скачайте их кнопкой под условием.' : '';
    pyAttState(PY.sent[draft] === $('#pyCode').value ? 'ok' : 'wait');
    $('#pyAttach').hidden = !SERVER || !student || !!t.pyc || examShown || !!draft?.startsWith('training-scope:');
    const doc = pyDraftDocument(t, draft);
    if (doc) await pyRestoreDraft(doc);
  }
  /** Код поменяли после запуска — вывод ниже ещё от старого кода: приглушаем его и подсказываем перезапустить. */
  function pyStale(on) {
    const out = $('#pyOut'), was = out.classList.contains('stale');
    out.classList.toggle('stale', on);
    if (on && !was) setPyStatus('Код изменён — вывод ниже от прошлого запуска. Нажми «Запустить» (Ctrl+Enter)', 'stale');
  }
  function updateGutter() {
    const ta = $('#pyCode');
    const n = ta.value.split('\n').length;
    const g = $('#pyGutter');
    if (+g.dataset.n !== n) { g.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); g.dataset.n = n; }
    pyPaint(true);
  }
  /** Раскраска под полем ввода; парная скобка у курсора подсвечивается рамкой (как в PyCharm). */
  let pyMarks = '';
  function pyPaint(force) {
    const ta = $('#pyCode');
    const marks = bracketMarks(ta.value, ta.selectionStart, ta.selectionEnd, document.activeElement === ta);
    const key = marks.map(m => m.join(':')).join(',');
    if (!force && key === pyMarks) return;
    pyMarks = key;
    $('#pyHl').innerHTML = '<div class="py-hl-in">' + highlightPy(ta.value, marks) + '\n</div>';
    syncScroll();
  }
  // раскрашенная копия сдвигается сдвигом, а не прокруткой: у прокрутки свой предел, и в конце длинной строки
  // копия «отставала» от поля ввода — часть кода становилась невидимой
  function syncScroll() {
    const ta = $('#pyCode'), inner = $('#pyHl').firstElementChild;
    $('#pyGutter').scrollTop = ta.scrollTop;
    if (inner) inner.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
  }
  /** Скобка рядом с курсором (или выделенная) и её пара: [[позиция, 'ok'|'bad'], ...]. Скобки в строках и комментариях не в счёт. */
  const BR_OPEN = '([{', BR_CLOSE = ')]}';
  function bracketMarks(code, a, b, focused) {
    if (!focused || code.length > 200000) return [];
    let i = -1;
    if (b - a === 1 && (BR_OPEN + BR_CLOSE).includes(code[a])) i = a;
    else if (a === b) {
      if (a > 0 && (BR_OPEN + BR_CLOSE).includes(code[a - 1])) i = a - 1;
      else if ((BR_OPEN + BR_CLOSE).includes(code[a])) i = a;
    }
    if (i < 0) return [];
    // где строки и комментарии — там скобки не считаем
    const skip = new Uint8Array(code.length);
    PY_TOK.lastIndex = 0;
    for (let m; (m = PY_TOK.exec(code));) if (m[1] || m[2]) skip.fill(1, m.index, PY_TOK.lastIndex);
    if (skip[i]) return [];
    const ch = code[i], open = BR_OPEN.includes(ch);
    const pair = open ? BR_CLOSE[BR_OPEN.indexOf(ch)] : BR_OPEN[BR_CLOSE.indexOf(ch)];
    const step = open ? 1 : -1;
    let depth = 0;
    for (let j = i; j >= 0 && j < code.length; j += step) {
      if (skip[j]) continue;
      if (code[j] === ch) depth++;
      else if (code[j] === pair && --depth === 0) return [[Math.min(i, j), 'ok'], [Math.max(i, j), 'ok']];
    }
    return [[i, 'bad']];
  }

  // подсветка синтаксиса в цветах PyCharm: под прозрачным полем ввода лежит раскрашенная копия текста
  const PY_KW = new Set(('False None True and as assert async await break class continue def del elif else except finally for '
    + 'from global if import in is lambda nonlocal not or pass raise return try while with yield match case').split(' '));
  const PY_BI = new Set(('abs all any ascii bin bool bytes callable chr complex dict dir divmod enumerate eval exec filter float '
    + 'format frozenset getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max '
    + 'min next object oct open ord pow print range repr reversed round set setattr slice sorted str sum super tuple type vars zip '
    + 'Exception ValueError KeyError IndexError TypeError ZeroDivisionError RecursionError StopIteration NameError').split(' '));
  const PY_TOK = /(#[^\n]*)|((?:[rRbBuUfF]{1,2})?(?:'''[\s\S]*?(?:'''|$)|"""[\s\S]*?(?:"""|$)|'(?:\\.|[^'\\\n])*'?|"(?:\\.|[^"\\\n])*"?))|(@[A-Za-z_][\w.]*)|(\b(?:0[xXoObB][\da-fA-F_]+|\d[\d_]*\.?\d*(?:[eE][+-]?\d+)?j?)\b|\.\d+\b)|([A-Za-z_\u0400-\u04FF][\w\u0400-\u04FF]*)/g;
  function highlightPy(code, marks) {
    let out = '', last = 0, prevWord = '';
    const mk = new Map((marks || []).map(([p, k]) => [p, k]));
    // обычный текст между словами и строками; в нём же стоят скобки — их и обводим
    const plain = (from, to) => {
      if (!mk.size) return esc(code.slice(from, to));
      let o = '';
      for (let k = from; k < to; k++) o += mk.has(k) ? `<span class="hl-br ${mk.get(k)}">${esc(code[k])}</span>` : esc(code[k]);
      return o;
    };
    PY_TOK.lastIndex = 0;
    for (let m; (m = PY_TOK.exec(code));) {
      out += plain(last, m.index);
      last = PY_TOK.lastIndex;
      const [tok, com, str, dec, num, word] = m;
      let cls = '';
      if (com) cls = 'com';
      else if (str) cls = 'str';
      else if (dec) cls = 'dec';
      else if (num) cls = 'num';
      else if (word) {
        cls = PY_KW.has(word) ? 'kw' : (prevWord === 'def' || prevWord === 'class') ? 'def' : word === 'self' ? 'self' : PY_BI.has(word) ? 'bi' : '';
        prevWord = word;
      }
      if (!word) prevWord = '';
      out += cls ? `<span class="hl-${cls}">${esc(tok)}</span>` : esc(tok);
    }
    return out + plain(last, code.length);
  }
  const FONT_KEY = 'egeshka.pyFont';
  function setPyFont(px) {
    px = Math.min(28, Math.max(10, px));
    $('#pyDock').style.setProperty('--py-fs', px + 'px');
    try { localStorage.setItem(FONT_KEY, String(px)); } catch (e) { /* нет места */ }
    syncScroll();
  }
  const pyFont = () => parseInt(getComputedStyle($('#pyDock')).getPropertyValue('--py-fs'), 10) || 14;
  try { const f = +localStorage.getItem(FONT_KEY); if (f) setPyFont(f); } catch (e) { /* нет доступа */ }
  // Клавиши Emacs в редакторе (кнопка «Emacs» включает и выключает, запоминается в браузере). Клавиши — по физическому месту:
  // работают и в русской раскладке. Ctrl+C/V/X/Z, Ctrl+Enter, Ctrl+/ — как раньше. Ctrl+N и Ctrl+W браузер странице не отдаёт
  // (новое окно, закрыть вкладку) — вместо них стрелка вниз и Ctrl+X. Выделить всё — Ctrl+X H (Ctrl+A — начало строки).
  const EMACS_KEY = 'egeshka.pyEmacs';
  const EM = { on: true, kill: '', last: '', col: null, mark: null, cx: false };
  try { EM.on = localStorage.getItem(EMACS_KEY) !== '0'; } catch (e) { /* по умолчанию — включены */ }
  function setEmacs(on) {
    EM.on = on;
    EM.mark = null;
    try { localStorage.setItem(EMACS_KEY, on ? '1' : '0'); } catch (e) { /* только на этот раз */ }
    const b = $('#pyEmacs');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  /** Курсор p виден: строка — по вертикали, столбец — по горизонтали (строки не переносятся). */
  function emShow(ta, p, center) {
    const v = ta.value, cs = getComputedStyle(ta), lh = parseFloat(cs.lineHeight) || 20, pt = parseFloat(cs.paddingTop) || 0;
    const row = v.slice(0, p).split('\n').length - 1, top = pt + row * lh;
    if (center) ta.scrollTop = Math.max(0, top - (ta.clientHeight - lh) / 2);
    else if (top < ta.scrollTop) ta.scrollTop = top - pt;
    else if (top + lh > ta.scrollTop + ta.clientHeight) ta.scrollTop = top + lh + pt - ta.clientHeight;
    const cw = (EM.cw = EM.cw || (() => { const c = document.createElement('canvas').getContext('2d'); c.font = cs.font; return c.measureText('0').width; })());
    const x = (parseFloat(cs.paddingLeft) || 0) + (p - v.lastIndexOf('\n', p - 1) - 1) * cw;
    if (x < ta.scrollLeft + cw) ta.scrollLeft = Math.max(0, x - 4 * cw);
    else if (x > ta.scrollLeft + ta.clientWidth - 2 * cw) ta.scrollLeft = x - ta.clientWidth + 4 * cw;
  }
  /** Клавиша Emacs: обработана — true. */
  function emacsKey(e) {
    if (!EM.on || e.isComposing) return false;
    const ta = e.target, v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    const modOnly = /^(Shift|Control|Alt|Meta|OS)$/.test(e.key);
    const ctrl = e.ctrlKey && !e.altKey && !e.metaKey, meta = e.altKey && !e.ctrlKey && !e.metaKey;
    const done = (cmd = '') => { e.preventDefault(); EM.last = cmd; EM.cx = false; return true; };
    if (EM.cx && !modOnly) {                                   // Ctrl+X, затем H — выделить всё
      EM.cx = false;
      if (e.code === 'KeyH' && !e.ctrlKey && !e.altKey && !e.metaKey) { EM.mark = null; ta.setSelectionRange(0, v.length); return done(); }
    }
    if (!ctrl && !meta) { if (!modOnly) { EM.last = ''; EM.mark = null; } return false; }
    const p = ta.selectionDirection === 'backward' ? a : b;    // где курсор (у выделения — подвижный край)
    const ls = q => v.lastIndexOf('\n', q - 1) + 1;
    const le = q => { const i = v.indexOf('\n', q); return i < 0 ? v.length : i; };
    const W = /[\p{L}\p{N}_]/u;
    const wordF = q => { while (q < v.length && !W.test(v[q])) q++; while (q < v.length && W.test(v[q])) q++; return q; };
    const wordB = q => { while (q > 0 && !W.test(v[q - 1])) q--; while (q > 0 && W.test(v[q - 1])) q--; return q; };
    const go = (q, cmd, shift = e.shiftKey) => {              // курсор в q; с меткой (Ctrl+Пробел) или с Shift — выделение
      q = Math.max(0, Math.min(v.length, q));
      const m = EM.mark != null ? EM.mark : shift ? (p === a ? b : a) : null;
      if (m == null) ta.setSelectionRange(q, q);
      else ta.setSelectionRange(Math.min(m, q), Math.max(m, q), q < m ? 'backward' : 'forward');
      emShow(ta, q);
      return done(cmd);
    };
    const edit = (from, to, text, caret) => {
      EM.mark = null;
      ta.setRangeText(text, from, to, 'end');
      ta.setSelectionRange(caret, caret);
      ta.dispatchEvent(new Event('input'));
      emShow(ta, caret);
    };
    const kill = (from, to, back) => {                         // вырезать в свой буфер; Ctrl+K подряд — дописывать
      if (from < to) {
        const s = v.slice(from, to);
        EM.kill = EM.last === 'kill' ? (back ? s + EM.kill : EM.kill + s) : s;
        edit(from, to, '', from);
      }
      return done('kill');
    };
    if (ctrl) {
      switch (e.code) {
        case 'KeyA': return go(ls(p));
        case 'KeyE': return go(le(p));
        case 'KeyF': return go(p + 1);
        case 'KeyB': return go(p - 1);
        case 'KeyN': case 'KeyP': {                            // строка вниз / вверх — в тот же столбец
          const s0 = ls(p), col = EM.last === 'line' && EM.col != null ? EM.col : p - s0;
          let q;
          if (e.code === 'KeyN') q = le(p) >= v.length ? v.length : Math.min(le(p) + 1 + col, le(le(p) + 1));
          else q = s0 === 0 ? 0 : Math.min(ls(s0 - 1) + col, s0 - 1);
          EM.col = col;
          return go(q, 'line');
        }
        case 'KeyD': if (a !== b) edit(a, b, '', a); else if (p < v.length) edit(p, p + 1, '', p); return done();
        case 'KeyH': if (a !== b) edit(a, b, '', a); else if (p > 0) edit(p - 1, p, '', p - 1); return done();
        case 'KeyK': return kill(p, p === le(p) && p < v.length ? p + 1 : le(p));
        case 'KeyY': if (!EM.kill) return false; edit(a, b, EM.kill, a + EM.kill.length); return done();
        case 'KeyO': edit(a, b, '\n', a); return done();
        case 'KeyG': EM.mark = null; ta.setSelectionRange(p, p); return done();
        case 'Space': EM.mark = p; ta.setSelectionRange(p, p); return done('mark');
        case 'KeyL': emShow(ta, p, true); return done();
        case 'KeyX': if (a !== b) return false; EM.cx = true; e.preventDefault(); return true;     // с выделением — вырезать, как обычно
        default: return false;
      }
    }
    switch (e.code) {
      case 'KeyF': return go(wordF(p));
      case 'KeyB': return go(wordB(p));
      case 'KeyD': return kill(p, wordF(p));
      case 'Backspace': return kill(wordB(p), p, true);
      case 'Comma': return e.shiftKey ? go(0, '', false) : false;               // Alt+< (Shift — часть знака, не выделение)
      case 'Period': return e.shiftKey ? go(v.length, '', false) : false;       // Alt+>
      case 'KeyW':                                             // копировать выделенное в свой буфер и в буфер обмена
        if (a === b) return done();
        EM.kill = v.slice(a, b);
        try { navigator.clipboard.writeText(EM.kill).catch(() => {}); } catch (err) { /* нет доступа — только свой буфер */ }
        EM.mark = null;
        ta.setSelectionRange(p, p);
        return done();
      default: return false;
    }
  }
  // Общая для обоих редакторов команда. Не затрагиваем следующую строку,
  // если выделение заканчивается сразу за переводом строки.
  function indentCode(e) {
    if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
    e.preventDefault();
    const ta = e.target, value = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    const direction = ta.selectionDirection;
    let from = a, to = b, text = '    ', start = a + 4, end = a + 4;
    if (a !== b || e.shiftKey) {
      from = value.slice(0, a).lastIndexOf('\n') + 1;
      const last = b > a && value[b - 1] === '\n' ? b - 1 : b;
      const newline = value.indexOf('\n', last);
      to = newline < 0 ? value.length : newline;
      let offset = from;
      start = a; end = b;
      text = value.slice(from, to).split('\n').map(line => {
        const removed = e.shiftKey ? (line.match(/^(?: {1,4}|\t)/)?.[0].length || 0) : 0;
        const shift = pos => e.shiftKey ? -Math.min(removed, Math.max(0, pos - offset)) : (pos > offset ? 4 : 0);
        start += shift(a); end += shift(b);
        offset += line.length + 1;
        return e.shiftKey ? line.slice(removed) : '    ' + line;
      }).join('\n');
    }
    if (ta.maxLength >= 0 && value.length + text.length - (to - from) > ta.maxLength) return true;
    if (text !== value.slice(from, to)) {
      ta.setRangeText(text, from, to, 'end');
      ta.setSelectionRange(start, end, direction);
      ta.dispatchEvent(new Event('input', {bubbles: true}));
    }
    return true;
  }

  // редактор: Tab — 4 пробела, Shift+Tab — убрать отступ, Enter — отступ как у строки выше (+4 после «:»)
  function editKey(e) {
    if (emacsKey(e) || indentCode(e)) return;
    const ta = e.target;
    const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    const put = (text, from, to, caretA, caretB) => {
      ta.setRangeText(text, from, to, 'end');
      if (caretA != null) ta.setSelectionRange(caretA, caretB == null ? caretA : caretB);
      ta.dispatchEvent(new Event('input'));
    };
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); pyRun(); return; }
    if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); setPyFont(pyFont() + 1); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); setPyFont(pyFont() - 1); return; }
    // Ctrl+/ — закомментировать строку или выделенные строки (повторно — снять), как в PyCharm.
    // По физической клавише: в русской раскладке на ней точка
    if ((e.ctrlKey || e.metaKey) && (e.code === 'Slash' || e.key === '/')) {
      e.preventDefault();
      const ls = v.lastIndexOf('\n', a - 1) + 1;
      let le = v.indexOf('\n', b > a && v[b - 1] === '\n' ? b - 1 : b);
      if (le < 0) le = v.length;
      const lines = v.slice(ls, le).split('\n');
      const code = lines.filter(l => l.trim());
      const off = code.length && code.every(l => /^\s*#/.test(l));
      const ind = Math.min(...code.map(l => l.match(/^ */)[0].length), Infinity);
      const out = lines.map(l => {
        if (!l.trim()) return l;
        return off ? l.replace(/^(\s*)# ?/, '$1') : l.slice(0, ind) + '# ' + l.slice(ind);
      }).join('\n');
      const d = out.length - (le - ls);
      if (a === b) {                              // без выделения — курсор остаётся на своём месте в строке
        const k = off ? Math.max(ls, a + d) : a + d;
        put(out, ls, le, k);
      } else put(out, ls, le, ls, ls + out.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const ls = v.lastIndexOf('\n', a - 1) + 1;
      const line = v.slice(ls, a);
      let ind = (line.match(/^\s*/) || [''])[0];
      if (/:\s*(#.*)?$/.test(line)) ind += '    ';
      put('\n' + ind, a, b);
      return;
    }
    // парные скобки и кавычки: открыл — сразу закрылась, курсор внутри; закрывающую поверх такой же — просто перешагнуть
    const PAIR = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'" };
    if (!(e.ctrlKey && !e.altKey) && !e.metaKey && !e.isComposing && e.key && e.key.length === 1) {   // AltGr = Ctrl+Alt — тоже ввод символа
      const k = e.key, nx = v[b] || '', pv = v[a - 1] || '';
      const isQ = k === '"' || k === "'";
      if (a === b && (')]}'.includes(k) || isQ) && nx === k) { e.preventDefault(); ta.setSelectionRange(a + 1, a + 1); pyPaint(); return; }
      if (PAIR[k]) {
        if (a !== b) { e.preventDefault(); put(k + v.slice(a, b) + PAIR[k], a, b, a + 1, b + 1); return; }   // обернуть выделение
        const free = !nx || /[\s)\]},:;=]/.test(nx);
        if (free && !(isQ && (/\w/.test(pv) || pv === k))) { e.preventDefault(); put(k + PAIR[k], a, b, a + 1); return; }
      }
    }
    if (e.key === 'Backspace' && a === b && a > 0 && PAIR[v[a - 1]] && PAIR[v[a - 1]] === v[a]) {
      e.preventDefault(); put('', a - 1, a + 1, a - 1); return;          // пустая пара () — удалить обе
    }
    if (e.key === 'Backspace' && a === b && a > 0) {
      const ls = v.lastIndexOf('\n', a - 1) + 1;
      const before = v.slice(ls, a);
      if (before.length && /^ +$/.test(before)) { e.preventDefault(); const k = (before.length - 1) % 4 + 1; put('', a - k, a); }
    }
  }

  // черепашка: рисунок на холсте. Сразу подгоняется под фигуру (а не под сетку точек), линии толще и ярче,
  // масштаб — колесом, щипком тачпада или кнопками, сдвиг — перетаскиванием или двумя пальцами
  const TT = { ops: null, s: 1, ox: 0, oy: 0, drag: null, step: 1 };
  function drawTurtle(ops) {
    TT.ops = ops;
    TT.step = gridStep(ops);
    $('#pyTurtle').hidden = false;
    fitTurtle(false);
  }
  /** Шаг сетки — масштаб k из кода (forward(10*k)): общий делитель координат линий. */
  function gridStep(ops) {
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    let g = 0, n = 0;
    for (const o of ops) {
      if (o[0] !== 'l') continue;
      for (const v of [o[1], o[2], o[3], o[4]]) {
        const r = Math.round(Math.abs(v));
        if (Math.abs(Math.abs(v) - r) > 1e-6) return 1;          // дробные координаты — сетка по единице
        if (r) { g = gcd(g, r); n++; }
      }
    }
    return n && g ? g : 1;
  }
  function ttCanvas() {
    const c = $('#pyCanvas');
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    return { c, ctx: c.getContext('2d'), w, h, dpr };
  }
  function fitTurtle(all) {
    if (!TT.ops) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const take = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    const shape = TT.ops.some(o => o[0] === 'l' || o[0] === 'f');
    for (const o of TT.ops) {
      if (o[0] === 'l') { take(o[1], o[2]); take(o[3], o[4]); } else if (o[0] === 'f') o[1].forEach(p => take(p[0], p[1]));
      else if (all || !shape) take(o[1], o[2]);
    }
    if (!isFinite(x0)) { x0 = y0 = -100; x1 = y1 = 100; }
    const { w, h } = ttCanvas();
    const pad = 36;
    TT.s = Math.min((w - 2 * pad) / Math.max(x1 - x0, 1e-9), (h - 2 * pad) / Math.max(y1 - y0, 1e-9));
    if (!isFinite(TT.s) || TT.s <= 0) TT.s = 1;
    TT.ox = w / 2 - TT.s * (x0 + x1) / 2;
    TT.oy = h / 2 + TT.s * (y0 + y1) / 2;
    renderTurtle();
  }
  function zoomAt(f, mx, my) {
    TT.ox = mx - (mx - TT.ox) * f; TT.oy = my - (my - TT.oy) * f; TT.s *= f;
    renderTurtle();
  }
  function renderTurtle() {
    if (!TT.ops) return;
    const { ctx, w, h, dpr } = ttCanvas();
    const css = getComputedStyle(document.documentElement);
    const v = name => css.getPropertyValue(name).trim();
    const light = v('color-scheme') === 'light';
    const LINE = light ? '#1c1a36' : '#ffcc00', DOT = light ? '#e8334f' : '#7fdbff';
    const col = (c, def) => (!c || c === 'default' ? def : (!light || !/^(white|#fff(fff)?)$/i.test(c)) && (light || !/^(black|#000(000)?)$/i.test(c)) ? c : def);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = light ? '#ffffff' : '#141229';
    ctx.fillRect(0, 0, w, h);
    const X = x => x * TT.s + TT.ox, Y = y => TT.oy - y * TT.s;
    // сетка: точки с целыми координатами в шагах k — по ним удобно считать точки внутри фигуры
    const px = TT.step * TT.s;
    if ($('#pyGrid').checked && px >= 6) {
      const ix0 = Math.ceil((0 - TT.ox) / px), ix1 = Math.floor((w - TT.ox) / px);
      const iy0 = Math.ceil((TT.oy - h) / px), iy1 = Math.floor(TT.oy / px);
      if ((ix1 - ix0 + 1) * (iy1 - iy0 + 1) < 60000) {
        ctx.fillStyle = light ? 'rgba(28,26,54,.28)' : 'rgba(255,255,255,.22)';
        const r = Math.min(2.2, Math.max(1, px / 10));
        for (let i = ix0; i <= ix1; i++) for (let j = iy0; j <= iy1; j++) ctx.fillRect(X(i * TT.step) - r / 2, Y(j * TT.step) - r / 2, r, r);
      }
    }
    ctx.strokeStyle = light ? 'rgba(28,26,54,.35)' : 'rgba(255,255,255,.3)';            // оси
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, Y(0)); ctx.lineTo(w, Y(0)); ctx.moveTo(X(0), 0); ctx.lineTo(X(0), h); ctx.stroke();
    for (const o of TT.ops) {
      if (o[0] !== 'f') continue;
      ctx.fillStyle = col(o[2], LINE); ctx.globalAlpha = 0.3;
      ctx.beginPath(); o[1].forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Y(p[1])) : ctx.moveTo(X(p[0]), Y(p[1])))); ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const o of TT.ops) {
      if (o[0] === 'l') {
        ctx.strokeStyle = col(o[5], LINE); ctx.lineWidth = Math.max(2.5, o[6]);
        ctx.beginPath(); ctx.moveTo(X(o[1]), Y(o[2])); ctx.lineTo(X(o[3]), Y(o[4])); ctx.stroke();
      }
    }
    for (const o of TT.ops) {
      if (o[0] === 'd') {
        ctx.fillStyle = col(o[4], DOT);
        ctx.beginPath(); ctx.arc(X(o[1]), Y(o[2]), Math.max(2, o[3] / 2), 0, 2 * Math.PI); ctx.fill();
      } else if (o[0] === 't') {
        ctx.fillStyle = col(o[4], LINE); ctx.font = '13px sans-serif'; ctx.fillText(o[3], X(o[1]), Y(o[2]));
      }
    }
  }
  const pyCanvas = $('#pyCanvas');
  pyCanvas.addEventListener('wheel', e => {
    if (!TT.ops) return;
    e.preventDefault();
    const r = pyCanvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    const dy = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
    // щипок тачпада (ctrlKey) и колесо мыши — масштаб; прокрутка двумя пальцами — сдвиг
    if (e.ctrlKey || (e.deltaX === 0 && Math.abs(dy) >= 40 && Number.isInteger(dy))) {
      zoomAt(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0025)), mx, my);
    } else {
      TT.ox -= e.deltaX; TT.oy -= dy;
      renderTurtle();
    }
  }, { passive: false });
  pyCanvas.addEventListener('pointerdown', e => { TT.drag = { x: e.clientX, y: e.clientY, ox: TT.ox, oy: TT.oy }; pyCanvas.setPointerCapture(e.pointerId); });
  pyCanvas.addEventListener('pointermove', e => {
    const r = pyCanvas.getBoundingClientRect();
    const x = (e.clientX - r.left - TT.ox) / TT.s, y = (TT.oy - (e.clientY - r.top)) / TT.s;
    const k = TT.step;
    $('#pyXY').textContent = k > 1 ? `x = ${(x / k).toFixed(1)}, y = ${(y / k).toFixed(1)} (в шагах k = ${k})` : `x = ${x.toFixed(1)}, y = ${y.toFixed(1)}`;
    if (!TT.drag) return;
    TT.ox = TT.drag.ox + e.clientX - TT.drag.x; TT.oy = TT.drag.oy + e.clientY - TT.drag.y;
    renderTurtle();
  });
  pyCanvas.addEventListener('pointerup', () => { TT.drag = null; });
  pyCanvas.addEventListener('dblclick', () => fitTurtle(false));
  const zoomCenter = f => { const { w, h } = ttCanvas(); zoomAt(f, w / 2, h / 2); };
  $('#pyZoomIn').addEventListener('click', () => zoomCenter(1.5));
  $('#pyZoomOut').addEventListener('click', () => zoomCenter(1 / 1.5));
  $('#pyFit').addEventListener('click', () => fitTurtle(false));
  $('#pyFitAll').addEventListener('click', () => fitTurtle(true));
  $('#pyGrid').addEventListener('change', renderTurtle);
  $('#pyTtClose').addEventListener('click', () => {
    if ($('#pyTurtle').classList.contains('big')) $('#pyBig').click();
    $('#pyTurtle').hidden = true;
  });
  $('#pyBig').addEventListener('click', () => {
    const box = $('#pyTurtle');
    box.classList.toggle('big');
    document.body.classList.toggle('tt-big', box.classList.contains('big'));
    $('#pyBig').textContent = box.classList.contains('big') ? '× свернуть' : '⤢ крупно';
    requestAnimationFrame(() => fitTurtle(false));
  });
  window.addEventListener('resize', () => { if (TT.ops && !$('#pyTurtle').hidden) renderTurtle(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#pyTurtle').classList.contains('big')) $('#pyBig').click(); });

  $('#pyRun').addEventListener('click', pyRun);
  $('#pyStop').addEventListener('click', pyStop);
  $('#pyClose').addEventListener('click', () => togglePy(false));
  $('#pyToBd').addEventListener('click', () => toggleBoard(true));
  $('#pyCode').addEventListener('keydown', editKey);
  $('#pyIn').addEventListener('input', e => {
    if (PY.task?.pyc) writeJSON(codeKey('stdin:' + PY.task.id), e.target.value);
  });
  $('#pyCode').addEventListener('input', () => {
    updateGutter();
    if (!PY.running && PY.ran != null && $('#pyOut').textContent) pyStale($('#pyCode').value !== PY.ran);
    const draft = editorDraft(), code = $('#pyCode').value;
    ++PY.revision;
    writeCode(draft, code);
    const doc = pyDocuments.get(draft);
    if (doc) pyEditDraft(doc, code);
    if (pyAttachments.has(draft) || PY.sent[draft] != null) {
      const entry = pyAttachmentEntry(PY.task.id, draft);
      if (entry) {
        entry.code = code;
        clearTimeout(entry.timer);
        pyAttState(PY.sent[draft] === code ? 'ok' : 'edit');
        if (code.trim()) entry.timer = setTimeout(() => pySendAttachment(entry), 6000);
      }
    }
  });
  $('#pyCode').addEventListener('scroll', syncScroll);
  // курсор переехал — пересчитать подсветку парной скобки
  document.addEventListener('selectionchange', () => { if (document.activeElement === $('#pyCode')) pyPaint(); });
  $('#pyCode').addEventListener('blur', () => pyPaint());
  $('#pyEmacs').addEventListener('click', () => { setEmacs(!EM.on); $('#pyCode').focus(); });
  setEmacs(EM.on);
  $('#pyFontUp').addEventListener('click', () => setPyFont(pyFont() + 1));
  $('#pyFontDown').addEventListener('click', () => setPyFont(pyFont() - 1));
  $('#pyLoad').addEventListener('click', () => $('#pyFile').click());
  $('#pyFile').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 200000) { toast('Файл слишком большой'); return; }
    const revision = PY.revision, code = await f.text();
    if (revision !== PY.revision) return;
    $('#pyCode').value = code;
    $('#pyCode').dispatchEvent(new Event('input'));
  });
  /** Подпись вместо кнопки «Прикрепить решение»: решение прикрепляется само при проверке ответа. */
  function pyAttState(st) {
    const el = $('#pyAttach');
    if (!el) return;
    el.className = 'py-att ' + st;
    el.textContent = st === 'ok' ? '📎 Решение прикреплено ✓' : st === 'edit' ? '📎 Изменения прикрепятся сами…' : '📎 прикрепится при проверке';
  }

  function pyAttachmentEntry(tid, draft) {
    const previous = pyAttachments.get(draft);
    if (previous) return previous;
    if (!SERVER || !student || !draft || draft.startsWith('training-scope:') || examShown || pyTaskNow()?.pyc || pyDraftFor(pyTaskNow()) !== draft) return null;
    const target = { task: tid, assignment: cur?.pyAssignment || 0 };
    const work = cur?.why?.a;
    if (target.assignment && (work?.started || work?.created)) target.generation = work.started || work.created;
    const entry = { draft, sid: student.sid, target };
    pyAttachments.set(draft, entry);
    return entry;
  }

  async function pySendAttachment(entry) {
    clearTimeout(entry.timer);
    if (entry.sending) return entry.sending;
    const valid = () => student?.sid === entry.sid && pyAttachments.get(entry.draft) === entry;
    entry.sending = (async () => {
      while (valid() && entry.code?.trim()) {
        const code = entry.code;
        if (PY.sent[entry.draft] === code) return true;
        try {
          const result = await api('solution', { ...entry.target, code });
          if (!result.ok || !valid()) return false;
          PY.sent[entry.draft] = code;
          if (editorDraft() === entry.draft && $('#pyCode').value === code) pyAttState('ok');
        } catch (_) { return false; }
      }
      return false;
    })();
    try { return await entry.sending; } finally { entry.sending = null; }
  }

  /** Only checking an answer attaches a private draft to the teacher's journal. */
  async function autoAttach(tid) {
    const task = pyTaskNow(), draft = pyDraftFor(task);
    if (task?.id !== tid) return false;
    const code = editorDraft() === draft ? $('#pyCode').value : readCode(draft);
    if (!code?.trim()) return false;
    const entry = pyAttachmentEntry(tid, draft);
    if (!entry) return false;
    entry.code = code;
    return pySendAttachment(entry);
  }

