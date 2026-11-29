  // ------------------------------------------------------------ сервер: вход и синхронизация
  let localWriteAt = 0;                 // когда эта вкладка сама отправила ответ или сдала работу — для живых обновлений
  let answerWriteSequence = 0;
  let answerWriteSession = 0;
  if (typeof window !== 'undefined') window.addEventListener?.('egeshka:session-ended', () => { answerWriteSession++; });
  async function api(path, body, method, keepalive = false) {
    if (body && /^(check|reveal|asg\/(answer|finish|lab13\/answer)|exam|duel\/(finish|surrender)|tour\/(finish|surrender))/.test(path)) localWriteAt = Date.now();
    const headers = { 'Content-Type': 'application/json' };
    if (student) headers['X-Token'] = student.token;
    if (path === 'me' && typeof BANK !== 'undefined' && BANK.owner && !readJSON('egeshka.taskCodes.' + BANK.owner))
      headers['X-Task-Code-Migration'] = '1';
    if (isTemp()) headers['X-Temp'] = '1';
    const writeId = body && /^(check|asg\/(answer|finish|lab13\/answer)|exam\/(save|finish)|mcko\/(save|finish)|im\/(check|trial\/(save|finish)))$/.test(path) ? ++answerWriteSequence : 0;
    const sessionAtStart = answerWriteSession;
    const notify = state => { if (writeId && sessionAtStart === answerWriteSession && typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') window.dispatchEvent(new CustomEvent('egeshka:answer-save', { detail: { id: writeId, state } })); };
    notify('pending');
    let r;
    try { r = await fetch('api/' + path, {
      method: method || (body ? 'POST' : 'GET'), headers, keepalive, body: body ? JSON.stringify(body) : undefined,
    }); } catch (error) { notify('error'); throw error; }
    let data = {};
    try { data = await r.json(); } catch (e) {
      if (writeId) { notify('error'); throw new Error('Сервер не подтвердил сохранение ответа'); }
    }
    if (!r.ok) {
      notify('error');
      const err = new Error(data.error || r.statusText);
      err.status = r.status;
      if (path === 'solution' && body?.draft && r.status === 409) err.draft = data;
      throw err;
    }
    notify((path === 'check' && data.final === false) || data.expired ? 'accepted' : 'saved');
    return data;
  }

  let syncTimer = null;
  function scheduleSync() {
    if (!SERVER || !student) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => flushSync(false), 3000);
  }
  function currentForecast() {
    try { return forecastEvidence().count >= CFG.forecast.minAnswers ? forecast().score : null; } catch (e) { return null; }
  }
  /** На сервер уходят только прогноз (для учителя) и настройки. Сам прогресс сервер знает
      из журнала попыток — его больше не нужно пересылать целиком. */
  function flushSync(useBeacon) {
    if (!SERVER || !student) return;
    clearTimeout(syncTimer);
    const body = { token: student.token };
    const fc = currentForecast();
    if (fc != null && fc !== sentForecast) body.forecast = fc;
    if (prefsDirty) body.prefs = prefs;
    if (body.forecast == null && !body.prefs) return;
    const done = () => {
      if (body.forecast != null) sentForecast = body.forecast;
      if (body.prefs) prefsDirty = false;
    };
    const json = JSON.stringify(body);
    if (useBeacon && navigator.sendBeacon && json.length < 60000) {
      if (navigator.sendBeacon('api/progress', new Blob([json], { type: 'text/plain' }))) done();
      return;
    }
    api('progress', body).then(done).catch(() => { /* повторим при следующем ответе */ });
  }

  function upgradeTaskCodes(sid, refs) {
    const flag = 'egeshka.taskCodes.' + sid;
    if (readJSON(flag) || !refs) return;
    const rename = value => typeof value === 'string' ? value.replace(/t[0-9a-f]{14}(?![0-9a-f])/g, old => refs[old] || old) : value;
    const rekey = map => Object.fromEntries(Object.entries(map || {}).map(([key, value]) => [rename(key), value]));
    const owned = [`egeshka.code.${sid}.`, `egeTrainer.board.${sid}:`, `egeTrainer.mark.${sid}:`];
    try {
      for (const store of [localStorage, sessionStorage]) {
        for (const key of Object.keys(store)) {
          if (!owned.some(prefix => key.startsWith(prefix))) continue;
          const next = rename(key);
          if (key !== next && store.getItem(next) === null) store.setItem(next, store.getItem(key));
        }
        const indexKey = 'egeTrainer.boards.' + sid;
        const index = store.getItem(indexKey);
        if (index) {
          const entries = JSON.parse(index);
          if (Array.isArray(entries)) store.setItem(indexKey, JSON.stringify(entries.map(id =>
            typeof id === 'string' && id.startsWith(sid + ':') ? rename(id) : id)));
        }
      }
      const exam = readJSON(examKey());
      if (exam && Array.isArray(exam.items)) {
        exam.items.forEach(item => { item.id = rename(item.id); });
        exam.ans = rekey(exam.ans);
        writeJSON(examKey(), exam);
      }
      const saved = readJSON(prefsKey());
      if (saved) {
        if (Array.isArray(saved.fav)) saved.fav = saved.fav.map(rename);
        if (saved.skip) saved.skip = rekey(saved.skip);
        if (saved.notes) saved.notes = rekey(saved.notes);
        writeJSON(prefsKey(), saved);
      }
      const current = rename(ui.currentId);
      if (current !== ui.currentId) {
        ui.currentId = current;
        writeJSON(UI_STORE, ui);
      }
      writeJSON(flag, true);
    } catch (_) { /* Оригиналы остаются до следующего входа, если хранилище переполнено. */ }
  }

  /** Данные ученика с сервера: правила показа ответа, избранное и заметки. */
  function applyMe(me) {
    if (student?.sid !== me.sid) { resetAssignments(); resetDaily(); pyDisposeSession(); }
    student = { sid: me.sid, name: me.name, token: me.token || (student && student.token) };
    if (me.shared && !isTemp()) {                // компьютер в классе: вход — только до закрытия браузера
      try { localStorage.removeItem(STUDENT_STORE); sessionStorage.setItem(TEMP_KEY, '1'); } catch (e) { /* нет доступа */ }
    }
    writeStudent(student);
    if (typeof BANK !== 'undefined' && BANK.owner && BANK.owner !== me.sid) { location.reload(); return false; }
    if (me.old_task_refs && typeof BANK !== 'undefined' && BANK.owner) upgradeTaskCodes(me.sid, me.old_task_refs);
    schoolWatch(!!me.shared);
    if (me.rules) { Object.assign(RULES, me.rules); sndRules(false); }
    ADMINS = new Set(me.admins || []);
    CONSENT_NEEDED = !!me.consent_needed;
    EMAIL_NEED = me.email_need ? me.email : '';     // почта указана, но не подтверждена — напоминание на главной
    if (me.game) GAME = me.game;
    if (GAME && GAME.froze) setTimeout(() => toast(`❄️ Ты пропустил ${GAME.froze === 1 ? 'день' : `${GAME.froze} ${plural(GAME.froze, 'день', 'дня', 'дней')}`} — заморозка спасла огонёк`, 6000), 1500);
    ASG_IN_CLASS = !!me.class_id;
    applyLearningAccess(me);
    TEACHER = !!me.teacher;                  // учитель решает как ученик: рейтинг видит, но сам в нём не участвует
    document.body.classList.toggle('teacher-mode', TEACHER);
    ['#teacherBack', '#teacherBackMenu'].forEach(sel => { const el = $(sel); if (el) el.hidden = !TEACHER; });   // учитель решает как ученик — путь назад
    giftNotify(me.gifts_new);
    coinNotify(me.coin_news);
    noticesLoad();
    promoUpdate(me.promo);
    const local = readJSON(prefsKey());
    prefs = normPrefs(me.prefs || local);
    writeJSON(prefsKey(), prefs);
    prefsDirty = !me.prefs && !!local;       // настройки были только в браузере — отправим на сервер
    sentForecast = me.fc && me.fc.length ? me.fc[me.fc.length - 1].s : null;
  }

  /** Прогресс — из журнала попыток на сервере: одинаковый на всех устройствах. */
  async function loadHistory() {
    try {
      const d = await api('history');
      rebuildFromHistory(d.h || []);
      writeJSON(storeKey(), P);
    } catch (e) {
      if (e.status === 401) throw e;
      const localP = readJSON(storeKey());   // нет связи — работаем с копией из браузера
      P = validProgress(localP) ? Object.assign(freshProgress(), localP) : freshProgress();
      toast('Нет связи с сервером — показан прогресс, сохранённый в этом браузере.', 4000);
    }
  }

  function renderWho() {
    const w = $('#who');
    if (!w) return;
    w.hidden = !(SERVER && student);
    if (!student) return;
    $('#whoName').textContent = student.name;
    const lbl = $('#who .who-label');
    if (lbl) lbl.textContent = TEACHER ? 'Учитель · решает как ученик' : 'Ученик';
    const ini = student.name.trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase();
    if ($('#avaTxt')) $('#avaTxt').textContent = ini || '?';
  }
  // меню профиля под кружком с инициалами
  function setWhoMenu(open) {
    const m = $('#whoMenu');
    if (!m) return;
    m.hidden = !open;
    $('#avaBtn').setAttribute('aria-expanded', String(open));
  }
  $('#avaBtn')?.addEventListener('click', () => setWhoMenu($('#whoMenu').hidden));
  $('#whoLvl')?.addEventListener('click', () => { setWhoMenu(false); openGame(); });
  $('#whoTheme')?.addEventListener('click', () => { setWhoMenu(false); openThemes(); });
  document.addEventListener('click', e => { if (!e.target.closest('#who')) setWhoMenu(false); });

  async function askName() {
    const r = await loginDialog();
    if (applyMe(r) === false) return false;
    await askConsent();
    await Promise.all([loadHistory(), loadAssignments(), loadCourseSets()]);
  }
  // ---- согласие на обработку персональных данных: уже зарегистрированные подтверждают при входе
  let CONSENT_NEEDED = false;
  let EMAIL_NEED = '';                    // неподтверждённая почта ученика ('' — напоминать не о чем)
  function askConsent() {
    if (!CONSENT_NEEDED) return Promise.resolve();
    return new Promise(resolve => {
      const m = $('#consentModal'), ok = $('#consentOk'), err = $('#consentErr');
      const upd = () => { ok.disabled = !($('#cnTerms').checked && $('#cnConsent').checked); };
      $('#cnTerms').onchange = upd;
      $('#cnConsent').onchange = upd;
      upd();
      m.hidden = false;
      $('#consentForm').onsubmit = async e => {
        e.preventDefault();
        ok.disabled = true;
        err.textContent = '';
        try { await api('consent', { accept: true }); } catch (x) { err.textContent = x.message || 'Нет связи с сервером — попробуйте ещё раз'; upd(); return; }
        CONSENT_NEEDED = false;
        m.hidden = true;
        resolve();
      };
      $('#consentOut').onclick = () => logout();
    });
  }

  // ---- компьютер в классе: 40 минут без действий — выход сам (кроме идущего варианта ЕГЭ), за 5 минут — предупреждение
  const SCHOOL_IDLE = 40 * 60000;
  let schoolTimer = null, schoolLast = Date.now(), schoolWarned = false;
  function schoolWatch(on) {
    clearInterval(schoolTimer);
    schoolTimer = null;
    if (!on) return;
    schoolLast = Date.now();
    let told = false;
    try { told = sessionStorage.getItem('egeTrainer.schoolTold') === '1'; sessionStorage.setItem('egeTrainer.schoolTold', '1'); } catch (e) { /* нет доступа */ }
    if (!told) setTimeout(() => toast('Компьютер в классе: вход до закрытия браузера. Уходя, нажми «Выйти» в меню с именем', 7000), 1500);
    schoolTimer = setInterval(() => {
      if (!student || EX) { schoolLast = Date.now(); return; }
      const idle = Date.now() - schoolLast;
      if (idle >= SCHOOL_IDLE) {
        clearInterval(schoolTimer);
        schoolTimer = null;
        toast('Долго не было действий — вышли из аккаунта', 9000);
        logout();
      } else if (idle >= SCHOOL_IDLE - 5 * 60000 && !schoolWarned) {
        schoolWarned = true;
        toast('Через 5 минут без действий выйдем из аккаунта', 8000);
      }
    }, 20000);
  }
  ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach(t => document.addEventListener(t, () => {
    schoolLast = Date.now();
    schoolWarned = false;
  }, { passive: true, capture: true }));

  // ---- где выполнен вход: свои устройства, «Выйти на всех других устройствах»
  async function loadSessions() {
    const box = $('#sessBox');
    if (!box) return;
    let d;
    try { d = await api('sessions'); } catch (e) { box.innerHTML = ''; return; }
    const S = d.sessions, when = ts => { const t = new Date(ts * 1000); return `${ago(ts * 1000)} в ${pad2(t.getHours())}:${pad2(t.getMinutes())}`; };
    box.innerHTML = `<h3 class="fm-sub">Где ты вошёл · ${S.length}</h3>
      <ul class="sess-list">${S.map(x => `<li class="${x.current ? 'cur' : ''}"><b>${esc(x.device)}</b>${x.shared ? ' · 🏫 компьютер в классе' : ''}${x.current ? ' · <em>это устройство</em>' : ''}
        <small>был(а) ${esc(when(x.last_seen))} · вошёл ${esc(when(x.created))}</small></li>`).join('')}</ul>
      ${S.length > 1 ? '<button type="button" class="btn ghost btn-block" id="sessEnd">Выйти на всех других устройствах</button>' : ''}
      <p class="fm-note">Видишь компьютер, где ты не входил, или забыл выйти в классе — нажми «Выйти на всех других устройствах», а лучше ещё и смени пароль.</p>`;
    const btn = $('#sessEnd');
    if (btn) btn.onclick = async () => {
      btn.disabled = true;
      try { const r = await api('sessions/end', {}); toast(r.ended ? `Вышли на других устройствах: ${r.ended}` : 'Других входов нет', 4000); } catch (e) { toast(e.message || 'Не получилось'); }
      loadSessions();
    };
  }

  // ---- пароль ученика: смена, а у старых учеников без пароля — задать его
  /** Почта для восстановления пароля, логин и переход к учителю по коду (если зарегистрировался без кода). */
  let ACCT = { login: '', email: '', self_reg: false, teacher_name: '' };
  async function openAccount() {
    try { const me = await api('me'); ACCT = { login: me.login, email: me.email, self_reg: me.self_reg, teacher_name: me.teacher_name }; } catch (e) { /* покажем, что знаем */ }
    const body = $('#forecastBody');
    body.innerHTML = `<h2 class="fm-title">Почта, логин и учитель</h2>
      <div class="login-form login-stack">
        <label class="login-field">Логин${ACCT.login ? '' : ' <span class="login-sub">придумайте — латиницей, для входа</span>'}
          <input class="inp" id="acLogin" maxlength="32" autocapitalize="off" spellcheck="false" value="${esc(ACCT.login)}"${ACCT.login ? ' disabled' : ''}></label>
        <label class="login-field">Почта <span class="login-sub">для восстановления пароля</span>
          <input class="inp" id="acEmail" type="email" maxlength="120" autocapitalize="off" spellcheck="false" value="${esc(ACCT.email)}"></label>
        ${ACCT.self_reg ? `<label class="login-field">Код учителя <span class="login-sub">учитель дал код — введите, и вы попадёте к нему в список</span>
          <input class="inp" id="acCode" maxlength="40" autocapitalize="characters"></label>`
          : `<p class="fm-note">Ваш учитель: <b>${esc(ACCT.teacher_name || '—')}</b></p>`}
        <button type="button" class="btn primary btn-block" id="acSave">Сохранить</button>
        <button type="button" class="btn ghost btn-block" id="acClose">Закрыть</button>
        <div class="login-err" id="acMsg" role="alert"></div>
      </div>`;
    $('#forecastModal').hidden = false;
    $('#acClose').onclick = closeForecast;
    $('#acSave').onclick = async () => {
      const msg = $('#acMsg');
      msg.className = 'login-err';
      msg.textContent = '';
      const body2 = { email: $('#acEmail').value.trim() };
      if (!ACCT.login && $('#acLogin').value.trim()) body2.login = $('#acLogin').value.trim();
      if ($('#acCode') && $('#acCode').value.trim()) body2.code = $('#acCode').value.trim();
      const save = $('#acSave'), loginInput = $('#acLogin'), emailInput = $('#acEmail');
      save.disabled = true;
      try {
        const r = await api('account', body2);
        const mailChanged = r.email !== ACCT.email;
        ACCT = { login: r.login, email: r.email, self_reg: r.self_reg, teacher_name: r.teacher };
        EMAIL_NEED = r.email_need ? r.email : '';
        if (typeof renderHub === 'function') renderHub();
        loginInput.value = r.login;
        loginInput.disabled = !!r.login;
        emailInput.value = r.email;
        msg.className = 'login-err ok';
        msg.textContent = body2.code ? `Готово: теперь вы ученик учителя «${r.teacher}»`
          : mailChanged && r.email_need ? `Сохранено. На ${r.email} отправлено письмо — откройте ссылку в нём, чтобы подтвердить почту` : 'Сохранено';
        if (body2.code) setTimeout(() => location.reload(), 1200);
      } catch (e) { msg.textContent = e.message || 'Нет связи с сервером'; }
      finally { save.disabled = false; }
    };
  }
  function openPasswordDialog(mustSet) {
    const m = $('#pwModal'), errEl = $('#pwErr');
    $('#pwTitle').textContent = mustSet ? 'Задайте пароль' : 'Сменить пароль';
    $('#pwNote').textContent = mustSet
      ? 'Теперь вход в тренажёр — по ФИО и паролю. Придумайте пароль: с ним вы войдёте с любого устройства, а браузер сможет его запомнить.'
      : 'После смены пароля вход на других устройствах сбросится — там нужно будет войти заново.';
    $('#pwOldField').hidden = !!mustSet;
    ['#pwOld', '#pwNew', '#pwNew2'].forEach(sel => { $(sel).value = ''; });
    pwNoSave(isTemp());                          // на компьютере в классе браузер новый пароль не запомнит
    errEl.textContent = '';
    $('#sessBox').innerHTML = '';
    if (!mustSet) loadSessions();
    m.hidden = false;
    setTimeout(() => $(mustSet ? '#pwNew' : '#pwOld').focus(), 30);
    $('#pwForm').onsubmit = async e => {
      e.preventDefault();
      const nw = $('#pwNew').value;
      if (nw.length < 6) { errEl.textContent = 'Пароль — не короче 6 символов.'; return; }
      if (nw !== $('#pwNew2').value) { errEl.textContent = 'Пароли не совпадают.'; $('#pwNew2').select(); return; }
      const btn = $('#pwForm button[type="submit"]');
      btn.disabled = true;
      try {
        const r = await api('password', { old: $('#pwOld').value, new: nw });
        student.token = r.token;
        writeStudent(student);
        m.hidden = true;
        toast('Пароль сохранён — на других устройствах нужно войти заново', 3500);
      } catch (err) {
        errEl.textContent = err.status ? err.message : 'Нет связи с сервером.';
      } finally {
        btn.disabled = false;
      }
    };
  }
  $('#pwModal').addEventListener('click', e => {
    if (e.target.id === 'pwModal' || e.target.closest('.fm-close')) $('#pwModal').hidden = true;
  });

  async function logout() {
    pyDisposeSession();
    schoolWatch(false);
    if (examShown) saveExamInputs();
    abandonCurrent();
    flushSync(false);
    try { await api('logout', {}); } catch (e) { /* cookie сотрётся при следующем входе */ }
    liveStop();
    forgetStudent();
    clearInterval(exTimer);
    EX = null;
    examShown = false;
    student = null;
    P = freshProgress();
    prefs = freshPrefs();
    cur = null;
    ui.currentId = null;
    writeJSON(UI_STORE, ui);
    renderWho();
    trainerEl.innerHTML = '';
    await askName();
    ui.currentId = null;
    start();
  }




