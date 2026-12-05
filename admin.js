/* Панель учителя: ученики, журнал попыток, лента, настройки. Работает только через server.py. */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pct = x => Math.round(x * 100);
  const DAY = 864e5;
  // номера КИМ ЕГЭ-2027 (20, 21 — части игры 19–21) и в конце архив: 28 — «23_old» (пути в графе из файла, как в kim.py)
  const numName = n => (+n === 19 ? '19–21' : +n === 28 ? '23_old' : String(n));
  const PICK_NUMS = [...Array.from({ length: 27 }, (_, i) => i + 1).filter(n => n !== 20 && n !== 21), 28];
  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }
  const pad = n => String(n).padStart(2, '0');
  // срок работы — конец выбранного дня (23:59 по часам учителя), как в конструкторе
  const dueIso = ts => { if (!ts) return ''; const d = new Date(ts * 1000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const dueTs = v => (v ? new Date(v + 'T23:59:00').getTime() / 1000 : null);
  const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  // дата: ДД.ММ, а если год не текущий — ДД.ММ.ГГ (иначе срок «05.04» не отличить от прошлогоднего)
  const fmtDate = ts => { const d = new Date(ts * 1000); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}${d.getFullYear() !== new Date().getFullYear() ? '.' + String(d.getFullYear()).slice(2) : ''}`; };
  // время обращений в техподдержку — московское
  const MSK_FMT = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const mskTime = ts => MSK_FMT.format(new Date(ts * 1000)).replace(',', '') + ' МСК';
  const fmtTime = ts => { const d = new Date(ts * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fmtWhen = ts => {
    if (!ts) return '—';
    const d = new Date(ts * 1000), now = new Date();
    const days = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / DAY);
    const mins = (Date.now() - ts * 1000) / 60000;
    if (mins < 2) return 'только что';
    if (mins < 60) return `${Math.round(mins)} мин назад`;
    if (days === 0) return `сегодня в ${fmtTime(ts)}`;
    if (days === 1) return `вчера в ${fmtTime(ts)}`;
    return `${fmtDate(ts)} в ${fmtTime(ts)}`;
  };
  const fmtSpent = ms => {
    if (!ms) return '';
    const s = Math.round(ms / 1000);
    return s < 60 ? `${s} с` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
  };
  const fmtMinutes = ms => (ms < 60000 ? 'меньше минуты' : ms < 3600000 ? `${Math.round(ms / 60000)} мин`
    : `${Math.floor(ms / 3600000)} ч ${Math.round((ms % 3600000) / 60000)} мин`);
  const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];

  function toast(msg, ms = 2600) {
    let box = document.getElementById('toasts');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toasts';
      box.className = 'toasts';
      box.setAttribute('role', 'status');
      document.body.appendChild(box);
    }
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, ms || 2600);
  }

  /** Текст задания из чужих банков: без скриптов и обработчиков событий. */
  // SVG-анимации (animate, set…) умеют подменить href на javascript: уже после очистки — их убираем целиком.
  const BAD_TAGS = 'script,iframe,object,embed,frame,frameset,link,meta,base,form,template,animate,set,animatemotion,animatetransform,discard';
  function cleanHtmlOnce(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    tpl.content.querySelectorAll(BAD_TAGS).forEach(n => n.remove());
    tpl.content.querySelectorAll('*').forEach(el => {
      for (const a of Array.from(el.attributes)) {
        const name = a.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') { el.removeAttribute(a.name); continue; }
        if (['href', 'src', 'xlink:href', 'action', 'poster', 'background', 'formaction'].includes(name)
            && /^\s*(javascript|vbscript|data:text\/html)/i.test(a.value.replace(/[\u0000-\u001f\s]+/g, ''))) {
          el.removeAttribute(a.name);
        }
      }
    });
    return tpl.innerHTML;
  }
  function safeHtml(html) {
    // Разметка может «мутировать» при повторном разборе (mXSS: math/svg + style/table): очищаем, пока результат
    // не перестанет меняться. Не устоялась за несколько проходов — показываем как текст.
    let s = String(html || '');
    for (let i = 0; i < 4; i++) {
      const out = cleanHtmlOnce(s);
      if (out === s) return out;
      s = out;
    }
    return esc(s);
  }

  // тема — общая с тренажёром
  (() => {
    const btn = document.getElementById('themeBtn');
    if (!btn) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    btn.addEventListener('click', () => {
      const curTheme = document.documentElement.dataset.theme || (mq.matches ? 'dark' : 'light');
      const next = curTheme === 'light' ? 'dark' : 'light';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('egeTrainer.theme', next); } catch (e) { /* не сохранится */ }
    });
  })();

  async function api(path, body, responseType) {
    const r = await fetch('api/admin/' + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    if (r.ok && responseType === 'pdf') {
      if (r.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/pdf')
        throw new Error('Не удалось получить PDF подборки');
      return r;
    }
    let data = {};
    try { data = await r.json(); } catch (e) { /* пусто */ }
    if (r.status === 401) { showLogin(); throw Object.assign(new Error('auth'), { status: 401 }); }
    if (r.status === 402) {                 // пробный период (или гостевой час) закончился — только чтение
      if (ME.access) ME.access.expired = true;
      renderAccess();
      openRenew();
      throw Object.assign(new Error(data.error || 'Доступ закончился'), { status: 402 });
    }
    if (r.status === 403 && (data.need_onboarding || data.need_email)) { showMailGate(); throw Object.assign(new Error(data.error), { status: 401 }); }
    if (!r.ok) throw Object.assign(new Error(data.error || r.statusText), { status: r.status });
    return data;
  }

  // ------------------------------------------------------------ результат попытки
  function resultOf(a) {
    const exam = a.reason === 'exam';
    const half = a.score === 0 && a.part === 0.5 ? ' · ½' : '';
    if (a.score === 1) return { cls: 'res-ok', text: exam ? 'вариант: верно' : 'верно', bad: false };
    if (a.score === 0.5) return { cls: 'res-half', text: 'со 2-й попытки', bad: false };
    if (exam) return { cls: 'res-bad', text: (a.answers && a.answers.length ? 'вариант: неверно' : 'вариант: нет ответа') + half, bad: true };
    if (a.gave_up) return { cls: 'res-gave', text: (a.revealed ? 'показал ответ' : 'сдался, ответ скрыт') + half, bad: true };
    if (a.abandoned) return { cls: 'res-bad', text: 'ушёл после ошибки' + half, bad: true };
    return { cls: 'res-bad', text: 'неверно' + half, bad: true };
  }
  /** Отметки попытки: ⚠ — ушёл со страницы на 30+ с и сразу ответил верно; 📋 — ответ вставлен из буфера;
      🤖 — ответ «верный + K»: так отвечает нейросеть, которой дали условие со скрытой строкой-ловушкой. */
  const flagsOf = a => String(a.flags || '').split(',').filter(Boolean);
  function flagsHtml(a) {
    const f = flagsOf(a);
    return (f.includes('sus') ? ' <span class="flag sus" title="Ушёл со страницы на 30 секунд или дольше и сразу после возвращения ответил верно">⚠ ушёл и сразу верно</span>' : '')
      + (f.includes('paste') ? ' <span class="flag paste" title="Ответ не набран, а вставлен из буфера обмена (не из окна Python тренажёра)">📋 вставлен</span>' : '')
      + (f.includes('ai') ? ' <span class="flag ai" title="Ответ — верный, увеличенный на число из скрытой строки-ловушки в условии. Ученик её не видит, а нейросеть, которой дали условие, читает и выполняет">🤖 ответ нейросети</span>' : '')
      + (f.includes('hint') ? ' <span class="flag hint" title="Ученик взял подсказку по шагам — засчитано как со второй попытки">💡 с подсказкой</span>' : '')
      + (a.reason === 'tog' ? ' <span class="flag tog" title="Ответ сдан самим учеником на совместном занятии «Вместе»">👥 решено с учителем</span>' : '');
  }
  /** Подозрительно много показанных ответов: так выкачивают ответы, а не решают. */
  function suspicion(s) {
    const why = [];
    if (s.blocked_week) why.push(`упирался в лимит показа ответов ${s.blocked_week} ${plural(s.blocked_week, 'раз', 'раза', 'раз')}`);
    if (s.rev_week >= 30) why.push(`открыл ${s.rev_week} ответов за неделю`);
    else if (s.week >= 10 && s.rev_week / s.week >= 0.5) why.push(`ответ открыт в ${pct(s.rev_week / s.week)}% заданий`);
    return why;
  }
  function answersCell(a) {
    const arr = a.answers || [];
    if (!arr.length) return '<span class="muted">—</span>';
    return arr.map((x, i) => {
      const wrong = i < arr.length - 1 || a.score === 0;
      return wrong ? `<s>${esc(x)}</s>` : esc(x);
    }).join(' → ');
  }
  function provenanceHtml(a) {
    return a.provenance_label ? `<small class="attempt-provenance" title="Отмечены действия внутри сайта. Сайт не может установить, использовалась ли помощь вне него.">${esc(a.provenance_label)}</small>` : '';
  }
  const idOf = taskId => String(taskId || '').split(':').slice(1).join(':').replace(/:trio$/, '') || taskId;
  const BANK_NAMES = { ege_bank: 'Банк ЕГЭ', kompege_bank: 'КомпЕГЭ', openfipi_bank: 'ФИПИ', egeshka_bank: 'Egeshka' };

  // ------------------------------------------------------------ вход
  function showLogin() {
    $('#appView').hidden = true;
    $('#loginView').hidden = false;
    setTimeout(() => ($('#admLogin').value.trim() ? $('#admPassword') : $('#admLogin')).focus(), 30);
  }
  // Закрытый аккаунт видит отдельную страницу двух проверок.
  function showMailGate() { location.replace('/admin'); }

  // кто вошёл: главный учитель видит всех учеников и управляет учителями
  let ME = { is_main: 1 };
  let teachers = [];
  async function loadMe() {
    const previous = bldKey();
    const previousTeacher = ME.id;
    ME = await api('me');
    if (ME.id !== previousTeacher) resetLearningReports();
    if (ME.onboarding && !ME.onboarding.ready) { showMailGate(); throw Object.assign(new Error('Дождитесь обеих проверок'), { status: 401 }); }
    if (previous !== bldKey()) bldLoad();
    document.body.classList.toggle('is-main', !!ME.is_main);
    $('#admWho').textContent = ME.name + (ME.is_main ? ' · главный' : '');
    errBadge(ME.jserr_new || 0);
    sndSwitch();
    if (ME.is_main) { try { teachers = (await api('teachers')).teachers; } catch (e) { teachers = []; } }
    renderAccess();
    renderSteps();
    applyUiTheme(ME.ui_theme);
    await askConsent();
  }

  // ------------------------------------------------------------ доступ: пробный период, гость, только чтение
  const inviteLink = () => `${location.origin}/?invite=${encodeURIComponent(ME.invite || '')}`;
  const daysWord = n => plural(n, 'день', 'дня', 'дней');
  let accessTimer = 0;
  function renderAccess() {
    const a = ME.access || { state: 'full' }, bar = $('#accessBar');
    document.body.classList.toggle('ro', !!a.expired);
    clearTimeout(accessTimer);
    if (a.state === 'full' || (a.state === 'paid' && !a.expired && a.left > 7 * 86400)) { bar.hidden = true; return; }
    const left = Math.max(0, (a.until || 0) - Date.now() / 1000), till = fmtDate(a.until);
    const signup = '<a class="btn primary" href="/welcome#signup">Зарегистрироваться</a>';
    const other = '<button type="button" class="btn ghost" data-switch title="Выйти и войти по своей почте или логину">Войти в другой аккаунт</button>';
    const renew = '<button type="button" class="btn primary" data-renew>Продлить</button>' + other;
    let cls = 'info', txt = '', act = renew;
    if (a.state === 'guest') {
      act = signup + '<button type="button" class="btn ghost" data-guest-end title="Демо-класс удалится, откроется вход">Завершить гостевой доступ</button>' + other;
      if (left <= 0) { cls = 'bad'; txt = '<b>Гостевой час закончился.</b> Панель открыта только для просмотра. Зарегистрируйтесь — классы и подборки, которые вы создали, останутся, а пробный период начнётся заново.'; }
      else {
        txt = `<b>Гостевой доступ: осталось ${Math.ceil(left / 60)} мин.</b> «${esc(DEMO_CLASS)}» — демо-класс с вымышленными учениками: откройте сводку, журнал и архив работ. Регистрация сохранит всё, что вы создали.`;
        accessTimer = setTimeout(renderAccess, 30000);
      }
    } else if (a.expired) {
      cls = 'bad';
      txt = `<b>${a.state === 'paid' ? 'Оплаченный доступ' : 'Пробный период'} закончился ${till}.</b> Панель открыта только для чтения: ученики, журнал и работы на месте, ученики занимаются как обычно. Чтобы снова выдавать подборки и менять настройки — продлите доступ.`;
      if (ME.renew_ts) txt += ` <span class="muted">Заявка отправлена ${fmtWhen(ME.renew_ts)}.</span>`;
    } else {
      const d = Math.ceil(left / 86400);
      cls = d <= 2 ? 'warn' : 'info';
      if (a.state === 'trial') { bar.hidden = true; return; }
      txt = `<b>Доступ оплачен до ${till}</b> — осталось ${d} ${daysWord(d)}.`;
    }
    bar.className = 'adm-access ' + cls;
    bar.innerHTML = `<span>${txt}</span><span class="adm-access-act">${act}</span>`;
    bar.hidden = false;
  }
  const DEMO_CLASS = '11 «Демо»';
  // ------------------------------------------------------------ знакомство с панелью (onboard.js)
  const adminTourKey = () => `egeshka.atour.v1.${ME.guest ? 'guest' : ME.id || 'x'}`;
  /** Первый вход: после регистрации, в гостевом доступе или пока у учителя нет ни одного класса — один раз. */
  async function maybeAdminTour() {
    let fresh = null, seen = true;
    try { fresh = localStorage.getItem('egeshka.trialHello'); localStorage.removeItem('egeshka.trialHello'); seen = !!localStorage.getItem(adminTourKey()); } catch (e) { /* без знакомства */ }
    if (!fresh && seen) return;
    if (!fresh && !ME.guest) {
      try { if ((await api('classes')).classes?.length) { try { localStorage.setItem(adminTourKey(), '1'); } catch (e) { /* не страшно */ } return; } } catch (e) { return; }
    }
    openAdminTour();
  }
  function openAdminTour() {
    try { localStorage.setItem(adminTourKey(), '1'); } catch (e) { /* не страшно */ }
    if (!window.EgOnboard) return;
    const a = ME.access || {}, li = (ic, t, d) => `<li><i>${ic}</i><span>${t}${d ? `<small>${d}</small>` : ''}</span></li>`;
    const note = ME.guest ? `<p class="ob-note">Гостевой доступ: «${esc(DEMO_CLASS)}» — демо-класс с вымышленными учениками. Регистрация сохранит всё, что вы создадите.</p>`
      : '';
    window.EgOnboard.slides([
      { color: 'g', kicker: 'Добро пожаловать', title: 'Панель учителя Egeshka',
        emoji: [['🏫', 'Создайте класс'], ['🔗', 'Позовите учеников'], ['⚡', 'Выдайте подборку'], ['📊', 'Смотрите результаты']],
        html: `<p>Здесь вы ведёте классы: выдаёте подборки и контрольные, видите каждый ответ и прогноз балла учеников.</p>${note}` },
      { color: 'b', title: 'Класс и ученики', img: 'promo/panel_digest.jpg', imgAlt: 'Класс: сводка недели',
        html: `<p>Создайте класс во вкладке «Классы» — и позовите учеников.</p>
          <ul>${li('🔗', 'Ссылка-приглашение или QR-код', 'ученик регистрируется и сразу попадает в ваш класс')}${li('📄', 'Список из Excel', 'и карточки входа с QR — распечатать и раздать')}</ul>` },
      { color: 'v', title: 'Подборка за минуту', img: 'promo/panel_build.jpg', imgAlt: 'Создать подборку',
        html: `<p>Во вкладке «Создать подборку»: выберите задания слева, класс и срок — справа.</p>
          <ul>${li('⚡', 'Шаблоны', '«Вариант ЕГЭ», «10 заданий на номер», «Работа над ошибками класса»')}${li('🔎', 'Фильтры', 'номер, сложность, тип задания, банк, годы')}</ul>` },
      { color: 'o', title: 'Журнал и сводка', img: 'promo/panel_journal.jpg', imgAlt: 'Журнал класса',
        html: `<p>У каждого класса — «Сводка недели» и «Журнал».</p>
          <ul>${li('📊', 'Сводка', 'средний прогноз, кто отстаёт, слабые номера — и подборка по ним')}${li('📒', 'Журнал', 'оценки за работы и прогноз; по клику — ответы, время и код')}${li('📬', 'Итоги недели на почту', 'и ссылка для родителей — только просмотр')}</ul>` },
      { color: 'n', title: 'Контрольные и архив', img: 'promo/panel_archive.jpg', imgAlt: 'Архив работы в PDF',
        html: `<ul>${li('🖥️', 'Контрольная', 'на весь экран, одна попытка, уходы со вкладки видны учителю')}${li('🗂️', '«Мои работы»', 'копия подборки, PDF-архив, разбор на занятии во «Вместе»')}${ME.is_main ? li('🔐', 'Курсы и лаборатории', 'открываются по паролю — вкладка «Пароли и доступы»') : ''}</ul>
          <p class="ob-note">Покажем в панели, где что находится, — это займёт полминуты.</p>` },
    ], { label: 'Знакомство с панелью', buttons: [
      { label: 'Создать класс', onClick: () => go('classes') },
      { label: 'Показать в панели', primary: true, onClick: coachAdmin },
    ] });
  }
  /** Обучение на месте: подсветка разделов меню панели. */
  function coachAdmin() {
    if (!window.EgOnboard) return;
    window.EgOnboard.coach([
      { sel: '#tabs [data-tab="classes"]', title: 'Классы', text: 'Создайте класс и пригласите учеников. Внутри класса — сводка недели, журнал и список учеников.' },
      { sel: '#tabs [data-tab="build"]', title: 'Создать подборку', text: 'Задания по номерам или шаблон «Вариант ЕГЭ» — и выдача классу со сроком.' },
      { sel: '#tabs [data-tab="archive"]', title: 'Мои работы', text: 'Все выданные подборки: копия, архив в PDF, разбор на занятии.' },
      { sel: '#tabs [data-tab="feed"]', title: 'Лента', text: 'Что ученики решают прямо сейчас.' },
      { sel: '#tabs [data-tab="tog"]', title: 'Вместе', text: 'Занятие с учеником в одном окне: общий код и доска.' },
      { sel: '#asStudentBtn', title: 'Решать как ученик', text: 'Тренажёр вашим аккаунтом — в рейтингах и списках учеников вас не будет.' },
      { sel: '#tabs [data-tab="access"]', title: 'Пароли и доступы', text: 'Курс ЕГЭ, курс Python и лаборатории открываются у учеников по паролю — он задаётся здесь.' },
      { sel: '#tabs [data-tab="settings"]', title: 'Настройки', text: 'Код приглашения, подсказки ученикам, авторские задания, отчёт на почту.' },
      { sel: '#adminTourBtn', title: 'Повторить знакомство', text: 'Это обучение можно открыть снова здесь.' },
    ]);
  }
  $('#adminTourBtn').addEventListener('click', openAdminTour);
  function openRenew() {
    if (ME.guest) { if (confirm('Гостевой доступ только для просмотра. Зарегистрироваться? Всё, что вы создали, сохранится.')) location.href = '/welcome#signup'; return; }
    const o = ME.offer || { tariffs: [], contacts: {} }, a = ME.access || {};
    $('#renewNote').textContent = a.expired ? 'Пока доступ не продлён, панель открыта только для чтения. Выберите тариф и отправьте заявку — мы свяжемся с вами.'
      : `Доступ действует до ${fmtDate(a.until)}. Продлить можно заранее — дни добавятся к сроку.`;
    $('#renewPrices').innerHTML = (o.tariffs || []).filter((t, i) => i > 0 || o.tariffs.length === 1).map(t => `<div class="renew-price">
      <b>${esc(t.name)}</b><span class="rp">${esc(t.price)}${t.per ? ` <small>/ ${esc(t.per)}</small>` : ''}</span>
      <small>${String(t.items || '').split('\n').filter(Boolean).map(esc).join(' · ')}</small></div>`).join('');
    const c = o.contacts || {}, l = [];
    if (c.email) l.push(`<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`);
    if (c.telegram) { const tg = c.telegram.replace(/^@/, '').replace(/^https?:\/\/t\.me\//, ''); l.push(`<a href="https://t.me/${esc(tg)}" target="_blank" rel="noopener">@${esc(tg)}</a>`); }
    if (c.phone) l.push(`<a href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">${esc(c.phone)}</a>`);
    $('#renewContacts').innerHTML = l.join('');
    $('#renewMsg').textContent = '';
    $('#renewModal').hidden = false;
  }
  $('#renewForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#renewMsg');
    msg.className = 'login-err';
    try {
      await api('renew', { note: $('#renewText').value });
      ME.renew_ts = Date.now() / 1000;
      msg.className = 'login-err ok';
      msg.textContent = 'Заявка отправлена — мы свяжемся с вами. Можно также написать по контактам выше.';
      renderAccess();
    } catch (err) { if (err.status !== 401) msg.textContent = err.message; }
  });
  document.addEventListener('click', e => {
    if (e.target.closest('[data-renew]')) { openRenew(); return; }
    if (e.target.closest('[data-guest-end]')) {
      if (!confirm('Завершить гостевой доступ? Демо-класс и всё, что вы создали в гостевом режиме, удалятся.')) return;
      api('logout', { end: true }).catch(() => {}).finally(() => { location.href = '/admin'; });
      return;
    }
    if (e.target.closest('[data-switch]')) {
      api('logout', {}).catch(() => {}).finally(() => { location.href = '/admin'; });
      return;
    }
    if (e.target.closest('[data-close-modal]') || (e.target.classList && e.target.classList.contains('modal') && ['renewModal', 'qrModal', 'parentModal'].includes(e.target.id))) {
      $('#renewModal').hidden = true; $('#qrModal').hidden = true; $('#parentModal').hidden = true; return;
    }
    if (e.target.closest('[data-inv-copy]')) {
      const link = inviteLink();
      try { navigator.clipboard.writeText(link).then(() => toast('Ссылка скопирована: отправьте её ученикам в чат класса'), () => prompt('Скопируйте ссылку:', link)); }
      catch (x) { prompt('Скопируйте ссылку:', link); }
      return;
    }
    if (e.target.closest('[data-inv-qr]')) { openQR(); return; }
    if (e.target.closest('[data-step-go]')) { go(e.target.closest('[data-step-go]').dataset.stepGo); return; }
    if (e.target.closest('[data-steps-off]')) {
      ME.steps_off = true; renderSteps();
      api('steps-off', {}).catch(() => {});
      toast('Карточка скрыта. Ссылка-приглашение и QR всегда есть в «Настройках»', 4000);
    }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { $('#renewModal').hidden = true; $('#qrModal').hidden = true; $('#parentModal').hidden = true; } });
  function openQR() {
    const link = inviteLink();
    $('#qrBox').innerHTML = window.egeQRsvg ? window.egeQRsvg(link, 420) : '';
    $('#qrLink').textContent = link.replace(/^https?:\/\//, '');
    $('#qrCode').textContent = ME.invite || '';
    $('#qrModal').hidden = false;
  }

  // ------------------------------------------------------------ первый результат: класс → приглашение → работа → журнал
  function renderSteps() {
    const box = $('#stepsCard'), st = ME.steps, j = ME.journey || {};
    if (!st || ME.steps_off || j.finished_students >= 5 || !['overview', 'students', 'settings'].includes(tab)) { box.hidden = true; return; }
    const done = [st.class, st.students > 0, st.asg, !!j.first_result_at];
    const current = done.findIndex(ok => !ok);
    const step = (k, ok, title, body) => `<li class="${ok ? 'ok' : current === k - 1 ? 'current' : ''}"${current === k - 1 ? ' aria-current="step"' : ''}><span class="st-mark">${ok ? '✓' : k}</span><div><b>${title}</b>${body}</div></li>`;
    const progress = j.first_assignment_at ? `Завершили работу: ${Number(j.finished_students || 0)} учеников.` : 'Четыре шага до первого результата ученика. Статус обновляется по данным сервера.';
    box.innerHTML = `<div class="steps-head"><h3>Первый результат класса</h3><span class="muted">${done.filter(Boolean).length} из 4</span>
        <button type="button" class="link-btn" data-steps-off>скрыть</button></div>
      <p class="steps-progress">${progress}</p>
      <ol class="steps-list">
        ${step(1, st.class, 'Создайте класс', st.class ? '<p class="muted">Готово.</p>' : '<p class="muted">Например, «11 А». Класс — это журнал, сводка и подборки на всех учеников сразу.</p><button type="button" class="btn" data-step-go="classes">Создать класс</button>')}
        ${step(2, st.students > 0, 'Отправьте ученикам ссылку-приглашение', `<p class="muted">${st.students ? `Зарегистрировались: ${st.students}.` : 'Ученик открывает ссылку, придумывает пароль — и попадает в ваш список. Новых учеников перенесите в класс на вкладке «Ученики».'}</p>
          <div class="inv-row"><code>${esc(inviteLink().replace(/^https?:\/\//, ''))}</code><button type="button" class="btn sm" data-inv-copy>Скопировать</button><button type="button" class="btn sm" data-inv-qr>QR для доски</button></div>`)}
        ${step(3, st.asg, 'Выдайте первую подборку', st.asg ? '<p class="muted">Готово.</p>' : '<p class="muted">Шаблоны в один клик: «Вариант ЕГЭ», «10 заданий на номер» или «Работа над ошибками класса».</p><button type="button" class="btn" data-step-go="build">Собрать подборку</button>')}
        ${step(4, !!j.first_result_at, 'Откройте первый результат', `<p class="muted">${j.first_result_at ? 'Первый ученик уже завершил работу. Посмотрите ответы и выберите, что разобрать на занятии.' : 'Когда ученик сдаст подборку, результат появится в «Моих работах» и журнале класса. До этого шага результаты не считаются полученными.'}</p><button type="button" class="btn" data-step-go="archive">Открыть работы</button>`)}
      </ol><button type="button" class="link-btn" data-lesson-readiness>Проверить компьютер и связь перед уроком</button>`;
    box.hidden = false;
  }
  async function refreshSteps() {
    renderSteps();
    if (!ME.steps || ME.steps_off || $('#stepsCard').hidden) return;
    try { const m = await api('me'); ME.steps = m.steps; ME.journey = m.journey; ME.invite = m.invite; renderSteps(); } catch (e) { /* не страшно */ }
  }
  /** Рубильник звуков у учеников (фон 🎧 и звуки кейса): на уроке — выключить, замолкнут сразу. */
  function sndSwitch() {
    const b = $('#sndSwitch');
    b.hidden = false;
    b.classList.toggle('off', !ME.sounds);
    // короткая подпись помещается в боковой панели; полное назначение — в подсказке и для экранного диктора
    b.textContent = ME.sounds ? '🔊 Звуки' : '🔇 Без звука';
    b.setAttribute('aria-label', ME.sounds ? 'Звуки учеников включены' : 'Звуки учеников выключены');
    b.setAttribute('aria-pressed', String(!ME.sounds));
  }
  $('#sndSwitch').addEventListener('click', async () => {
    try { ME.sounds = (await api('sounds', { on: !ME.sounds })).on; } catch (e) { toast(e.message || 'Не получилось'); return; }
    sndSwitch();
    toast(ME.sounds ? 'Звуки у учеников включены' : 'Звуки у учеников выключены', 3500);
  });
  // новая редакция документов: учитель тоже подтверждает согласие, иначе панель не открывается
  function askConsent() {
    if (!ME.consent_needed) return Promise.resolve();
    return new Promise(resolve => {
      const m = $('#admConsentModal'), ok = $('#acOk'), err = $('#acErr');
      const upd = () => { ok.disabled = !($('#acTerms').checked && $('#acConsent').checked); };
      $('#acTerms').onchange = upd;
      $('#acConsent').onchange = upd;
      upd();
      m.hidden = false;
      $('#admConsentForm').onsubmit = async e => {
        e.preventDefault();
        ok.disabled = true;
        err.textContent = '';
        try { await api('consent', { accept: true }); } catch (x) { err.textContent = x.message || 'Нет связи с сервером'; upd(); return; }
        ME.consent_needed = false;
        m.hidden = true;
        resolve();
      };
      $('#acOut').onclick = async () => {
        try { await api('logout', {}); } catch (x) { /* всё равно выходим */ }
        location.reload();
      };
    });
  }
  function showApp() {
    $('#loginView').hidden = true;
    $('#appView').hidden = false;
  }

  // вход учителя в два шага: пароль верный → код из письма на его почту
  let codeTicket = null;
  function loginErrorFields(invalid = false) {
    for (const id of ['admLogin', 'admPassword', 'admCode']) {
      const field = $('#' + id);
      if (invalid && !field.hidden) field.setAttribute('aria-invalid', 'true');
      else field.removeAttribute('aria-invalid');
    }
  }
  for (const id of ['admLogin', 'admPassword', 'admCode']) $('#' + id).addEventListener('input', () => {
    loginErrorFields();
    $('#admLoginErr').textContent = '';
  });
  function codeStep(d) {
    loginErrorFields();
    codeTicket = d ? d.ticket : null;
    $('#admLogin').hidden = !!d; $('#admPassword').hidden = !!d; $('#admPassword').required = !d;
    document.querySelectorAll('label[for="admLogin"], label[for="admPassword"]').forEach(label => { label.hidden = !!d; });
    $('#admCode').hidden = !d; $('#admCode').required = !!d; $('#admCodeBack').hidden = !d;
    $('#admCodeNote').hidden = !d;
    if (d) {
      $('#admCodeNote').textContent = d.backup_only
        ? 'Пароль верный, но отправка письма сейчас недоступна. Введите один из сохранённых резервных кодов. Каждый код работает один раз.'
        : `Пароль верный. Почтовый сервер принял письмо с кодом для ${d.to || 'вашей почты'}. Код действует ${d.minutes || 10} минут. Проверьте «Спам»${d.backup ? ' или используйте сохранённый резервный код' : ''}. Для повтора отправки вернитесь к входу через минуту.`;
      $('#admCode').value = '';
      setTimeout(() => $('#admCode').focus(), 30);
    } else { $('#admPassword').value = ''; setTimeout(() => $('#admPassword').focus(), 30); }
  }
  $('#admCodeBack').addEventListener('click', () => { codeStep(null); $('#admLoginErr').textContent = ''; });
  const loginBody = () => (codeTicket ? { ticket: codeTicket, code: $('#admCode').value }
    : { login: $('#admLogin').value, password: $('#admPassword').value });
  $('#admLoginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    loginErrorFields();
    $('#admLoginErr').textContent = '';
    try {
      const r = await fetch('api/admin/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(loginBody()), credentials: 'same-origin',
      });
      const d = await r.json().catch(() => ({}));
      if (r.status === 410) codeStep(null);
      if (!r.ok) {
        loginErrorFields(r.status === 401 || r.status === 403);
        throw new Error(d.error || 'Ошибка входа');
      }
      if (d.need_code) { codeStep(d); return; }
      codeStep(null);
      $('#admPassword').value = '';
      await loadMe();
      showApp();
      openAdminStart();
      startFeed();
      api('info').then(showMediaWarning).catch(() => {});
    } catch (err) {
      $('#admLoginErr').textContent = err.message === 'Failed to fetch' ? 'Нет связи с сервером' : err.message;
    } finally {
      btn.disabled = false;
    }
  });
  $('#admForgot').addEventListener('click', async () => {
    const who = ($('#admLogin').value.trim() || prompt('Почта или логин, с которыми вы входите:') || '').trim();
    const err = $('#admLoginErr');
    if (!who) return;
    try {
      const r = await fetch('api/pw/forgot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ who, kind: 't' }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Не получилось');
      err.className = 'login-err ok';
      err.textContent = 'Если у этого аккаунта есть почта — письмо со ссылкой уже в пути (проверьте «Спам»). Ссылка действует 1 час.';
    } catch (x) { err.className = 'login-err'; err.textContent = x.message; }
  });
  $('#logoutBtn').addEventListener('click', async () => {
    try { await api('logout', {}); } catch (e) { /* всё равно выходим */ }
    location.reload();                 // с нуля: остановить опрос ленты и живое соединение прежнего учителя
  });

  // ------------------------------------------------------------ учитель решает как ученик
  // Сервер выдаёт учительский аккаунт ученика (без кода и пароля) и ставит его cookie — тренажёр открывается уже с входом
  async function openAsStudent(target = './') {
    const w = window.open('', '_blank');
    try {
      const d = await api('as-student', {});
      try { localStorage.setItem('egeTrainer.student.v1', JSON.stringify({ sid: d.sid, name: d.name, token: d.token, at: Date.now() })); } catch (e) { /* нет доступа */ }
      if (w) w.location.href = target; else location.href = target;
    } catch (err) { if (w) w.close(); if (err.status !== 401) toast(err.message); }
  }
  $('#asStudentBtn').addEventListener('click', () => openAsStudent());
  $('#adminLabBtn')?.addEventListener('click', () => openAsStudent('./#lab'));

  // ------------------------------------------------------------ статистика всего сайта (главный учитель)
  // ------------------------------------------------------------ ошибки JavaScript у учеников и учителей (главному учителю)
  function errBadge(n) {
    const b = $('#errN');
    if (!b) return;
    b.hidden = !n;
    b.textContent = n > 99 ? '99+' : n;
  }
  async function loadBankAudit() {
    const box = $('#bankAuditBody');
    if (!box || !ME?.is_main) return;
    try {
      const d = await api('bank-audit');
      const reasons = {new_conditions: 'Большой объём новых заданий', request_rate: 'Частые запросы',
        batch_size: 'Большая порция заданий', invalid_page: 'Некорректный запрос',
        file_request_rate: 'Частые запросы файлов', new_files: 'Большой объём новых файлов', file_volume: 'Большой объём скачивания'};
      box.innerHTML = d.events.length ? d.events.map(e => `<div class="adm-box">
        <b>${esc(e.name || 'Удалённый аккаунт')}</b> · ${esc(reasons[e.reason] || 'Ограниченный запрос')}
        <div class="muted">${esc(new Date(e.last_ts * 1000).toLocaleString('ru-RU'))} · запросов: ${esc(String(e.n))}
          · ${e.unit === 'bytes' ? 'запрошено МБ: ' + esc((e.requested / 1048576).toFixed(1)) : 'запрошено условий: ' + esc(String(e.requested))}${e.teacher_name ? ' · учитель: ' + esc(e.teacher_name) : ''}</div>
      </div>`).join('') : '<p class="adm-empty">Ограниченных запросов нет.</p>';
    } catch (err) {
      if (err.status !== 401) box.innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`;
    }
  }
  async function loadErrors(seen) {
    loadBankAudit();
    let d;
    try { d = await api('jserr', seen ? { seen: true } : null); } catch (err) { if (err.status !== 401) $('#errBody').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    errBadge(0);
    if (!d.errors.length) { $('#errBody').innerHTML = '<p class="adm-empty">Ошибок нет — у всех всё работает 🎉</p>'; return; }
    const when = ts => new Date(ts * 1000).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const list = d.errors.slice().sort((a, b) => (a.fixed - b.fixed) || (b.last - a.last));
    $('#errBody').innerHTML = list.map(e => `<div class="adm-box err-box${e.fixed ? ' fixed' : ''}">
      <div class="err-head"><span class="err-n" title="сколько раз">${e.n}×</span>
        <div class="err-main"><b class="err-msg">${esc(e.msg)}</b>
          <div class="muted">${e.app === 'admin' ? 'панель учителя' : 'сайт'} · <code>${esc(e.src || 'место неизвестно')}</code> · версия ${esc(e.ver || '?')}</div>
          <div class="err-tags">${e.again ? '<span class="hot">снова после «исправлено»</span>' : ''}${e.last > d.seen && !e.fixed ? '<span class="new">новая</span>' : ''}
            <span>👤 ${e.people ? `${e.people} ${pluralRu(e.people, 'человек', 'человека', 'человек')}` : 'без входа'}</span>
            ${e.devices.slice(0, 4).map(([k, c]) => `<span>${esc(k)} · ${c}×</span>`).join('')}</div>
          <div class="muted">впервые ${when(e.first)} · последний раз ${when(e.last)}</div></div>
        <button type="button" class="btn ${e.fixed ? 'ghost' : ''}" data-err-fix="${e.id}" data-fixed="${e.fixed ? 0 : 1}">${e.fixed ? '↺ Вернуть' : '✓ Исправлено'}</button></div>
      <details><summary>Подробнее: последние случаи${e.stack ? ' и стек' : ''}</summary>
        <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Когда</th><th>Кто</th><th>Устройство</th><th>Версия</th><th>Страница</th></tr></thead>
          <tbody>${e.hits.map(h => `<tr><td class="muted">${when(h.ts)}</td><td>${esc(h.who)}${h.teacher ? ' <span class="muted">· учитель</span>' : ''}</td>
            <td>${esc(h.device || '')}</td><td>${esc(h.ver || '')}</td><td class="muted">${esc(h.page || '')}</td></tr>`).join('')}</tbody></table></div>
        ${e.stack ? `<pre class="err-stack">${esc(e.stack)}</pre>` : ''}</details></div>`).join('');
  }
  $('#errReload')?.addEventListener('click', () => loadErrors(true));

  /** Входы учителей (только главный): действующие входы, журнал с IP-адресами и действиями, классы за 90 дней. */
  let SEC = null;
  async function loadSecurity() {
    const tid = $('#secTeacher').value;
    try { SEC = await api('security' + (tid ? '?teacher_id=' + encodeURIComponent(tid) : '')); }
    catch (err) { if (err.status !== 401) $('#secBody').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    const sel = $('#secTeacher');
    if (sel.options.length <= 1) sel.insertAdjacentHTML('beforeend', SEC.teachers.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join(''));
    renderSecurity();
  }
  function renderSecurity() {
    if (!SEC) return;
    const D = SEC, q = ($('#secQ').value || '').trim().toLowerCase();
    const when = ts => ts ? new Date(ts * 1000).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
    const tid = $('#secTeacher').value;
    const hit = (...xs) => !q || xs.some(x => String(x || '').toLowerCase().includes(q));
    const ip = x => x ? `<button type="button" class="link-btn sec-ip" data-sec-ip="${esc(x)}" title="Показать всё с этого адреса"><code>${esc(x)}</code></button>` : '<span class="muted">не записан</span>';
    const sum = D.summary.length ? `<div class="sec-sum">${D.summary.map(r => `<div class="adm-box sec-card${r.fails ? ' warn' : ''}">
        <b>${esc(r.teacher || 'удалённый учитель')}</b>
        <div class="muted">за 30 дней: входов ${r.logins || 0} · адресов ${r.ips || 0} · действий ${r.actions || 0}</div>
        ${r.fails ? `<div class="sec-bad">неудачных попыток входа: ${r.fails}</div>` : ''}</div>`).join('')}
        ${D.unknown_fails ? `<div class="adm-box sec-card warn"><b>Попытки с несуществующим логином</b><div class="sec-bad">${D.unknown_fails} за 30 дней</div></div>` : ''}</div>` : '';
    const sess = D.sessions.filter(r => hit(r.teacher, r.ip, r.last_ip, r.device));
    const sessHtml = `<h3 class="adm-h3">Сейчас вошли (${sess.length})</h3>
      ${tid && sess.length ? `<p><button type="button" class="btn" data-sec-end-all="${esc(tid)}">Завершить все входы этого учителя</button></p>` : ''}
      ${sess.length ? `<div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Учитель</th><th>Вошёл</th><th>IP входа</th><th>Устройство</th><th>Последняя активность</th><th>Отметка</th><th></th></tr></thead>
      <tbody>${sess.map(r => `<tr><td>${esc(r.teacher)}</td><td>${r.exact ? when(r.created) : `≈ ${when(r.created)} <span class="muted">(до журнала)</span>`}</td>
        <td>${ip(r.ip)}</td><td>${esc(r.device || '—')}</td>
        <td>${r.last_seen ? `${when(r.last_seen)}${r.last_ip && r.last_ip !== r.ip ? ` · ${ip(r.last_ip)}` : ''}` : '—'}</td>
        <td><code class="muted">${esc(r.sess)}</code></td>
        <td>${r.current ? '<span class="muted">это вы</span>' : `<button type="button" class="btn ghost" data-sec-end="${esc(r.sess)}">Завершить</button>`}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="adm-empty">Действующих входов нет.</p>'}`;
    const log = D.log.filter(r => hit(r.teacher, r.ip, r.what, r.detail, r.login, r.device, r.sess));
    const logHtml = `<h3 class="adm-h3">Журнал (${log.length}${D.log.length >= 400 ? ' последних' : ''})</h3>
      ${log.length ? `<div class="adm-table-wrap"><table class="adm-table sec-log"><thead><tr><th>Когда</th><th>Учитель</th><th>Что</th><th>IP</th><th>Устройство</th><th>Подробности</th><th>Вход</th></tr></thead>
      <tbody>${log.map(r => `<tr class="${r.ok ? '' : 'sec-fail'}${r.event === 'action' ? '' : ' sec-ev'}"><td class="muted">${when(r.ts)}</td>
        <td>${esc(r.teacher || (r.login ? `логин «${r.login}»` : '—'))}</td>
        <td>${r.ok ? '' : '⛔ '}${esc(r.what)}${r.ok ? '' : ' — не удалось'}${r.new_ip ? ' <span class="sec-new">новый адрес</span>' : ''}</td>
        <td>${ip(r.ip)}</td><td>${esc(r.device || '')}</td><td class="muted">${esc(r.detail)}</td>
        <td>${r.sess ? `<button type="button" class="link-btn" data-sec-q="${esc(r.sess)}" title="Все действия после этого входа"><code class="muted">${esc(r.sess)}</code></button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
      : `<p class="adm-empty">${q ? 'Ничего не найдено.' : 'Записей пока нет — журнал ведётся с этого обновления.'}</p>`}`;
    const cls = D.classes.filter(r => hit(r.teacher, r.name));
    const clsHtml = `<h3 class="adm-h3">Классы, созданные за 90 дней</h3>
      <p class="adm-hint">До этого обновления входы не записывались. Время создания класса поможет сопоставить его с подозрительным входом.</p>
      ${cls.length ? `<div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Создан</th><th>Учитель</th><th>Класс</th><th>Учеников</th></tr></thead>
      <tbody>${cls.map(r => `<tr><td>${when(r.created)}</td><td>${esc(r.teacher)}</td><td>${esc(r.name)}</td><td>${r.students}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="adm-empty">Нет.</p>'}`;
    const C = D.code_login || {};
    const codeHtml = `<div class="adm-box sec-code${C.on ? '' : ' off'}">${C.on
      ? `🔐 <b>Вход главного учителя требует пароль и второй код.</b> ${C.ready ? `Письмо направляется на ${esc(C.to)}.` : C.recovery_left ? 'Почта недоступна — войти можно с сохранённым резервным кодом.' : 'Отправка сейчас не настроена. Новые входы закрыты до восстановления почты или доступа администратором сервера.'}`
      : `⚠️ <b>Вход главного учителя — только по паролю.</b> ${!C.email ? 'Укажите почту главного учителя в «Настройках».' : !C.smtp ? 'Настройте отправку писем на сервере.' : 'Второй фактор явно отключён администратором сервера; включите его после восстановления почты.'}`}
      <p>Резервных кодов осталось: ${C.recovery_left || 0}. Сохраните их отдельно от пароля: они помогают войти при недоступной почте.</p>
      <button type="button" class="btn" data-sec-recovery>Создать новый набор резервных кодов</button></div>`;
    $('#secBody').innerHTML = codeHtml + sum + sessHtml + logHtml + clsHtml;
  }
  $('#secReload')?.addEventListener('click', loadSecurity);
  $('#secTeacher')?.addEventListener('change', loadSecurity);
  $('#secQ')?.addEventListener('input', renderSecurity);
  $('#secBody')?.addEventListener('click', async e => {
    const recovery = e.target.closest('[data-sec-recovery]');
    if (recovery) {
      const password = await new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.className = 'adm-box';
        dialog.setAttribute('aria-labelledby', 'recoveryPasswordTitle');
        dialog.innerHTML = '<form method="dialog"><h2 id="recoveryPasswordTitle">Новый набор резервных кодов</h2><p>Прежние резервные коды перестанут действовать. Подтвердите пароль главного учителя.</p><label for="recoveryCurrentPassword">Текущий пароль</label><input class="inp" id="recoveryCurrentPassword" type="password" autocomplete="current-password" required autofocus><p><button type="submit" class="btn" value="create">Создать коды</button> <button type="submit" class="btn" value="cancel" formnovalidate>Отмена</button></p></form>';
        dialog.addEventListener('close', () => {
          const value = dialog.returnValue === 'create' ? dialog.querySelector('input').value : '';
          dialog.querySelector('input').value = '';
          dialog.remove(); resolve(value);
        });
        document.body.appendChild(dialog); dialog.showModal();
      });
      if (!password) return;
      recovery.disabled = true;
      try {
        const r = await api('security/recovery', { password });
        const dialog = document.createElement('dialog');
        dialog.className = 'adm-box';
        dialog.setAttribute('aria-labelledby', 'recoveryCodeTitle');
        dialog.innerHTML = '<h2 id="recoveryCodeTitle">Сохраните резервные коды</h2><p>Они показываются только сейчас. Каждый работает один раз вместе с паролем. Смена пароля, почты или отзыв доступа отменит этот набор.</p><textarea aria-label="Резервные коды" readonly rows="10" spellcheck="false"></textarea><p><button type="button" class="btn" data-download>Скачать коды</button> <button type="button" class="btn" data-close>Я сохранил — закрыть</button></p>';
        dialog.querySelector('textarea').value = r.codes.join('\n');
        dialog.querySelector('[data-download]').addEventListener('click', () => {
          const blob = new Blob(['Egeshka — резервные коды главного учителя\nКаждый код используется один раз вместе с паролем.\nХраните отдельно от пароля.\n\n' + r.codes.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
          const url = URL.createObjectURL(blob), link = document.createElement('a');
          link.href = url; link.download = 'egeshka-recovery-codes.txt'; link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
        dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => { r.codes.fill(''); dialog.remove(); });
        document.body.appendChild(dialog);
        dialog.showModal();
        loadSecurity();
      } catch (err) { toast(err.message); }
      finally { recovery.disabled = false; }
      return;
    }
    const f = e.target.closest('[data-sec-ip], [data-sec-q]');
    if (f) { $('#secQ').value = f.dataset.secIp || f.dataset.secQ; renderSecurity(); return; }
    const b = e.target.closest('[data-sec-end], [data-sec-end-all]');
    if (!b) return;
    const all = b.dataset.secEndAll;
    if (!confirm(all ? 'Завершить все входы этого учителя? Ему нужно будет войти заново.' : 'Завершить этот вход? На том устройстве панель закроется.')) return;
    try {
      const r = await api('security/end', all ? { teacher_id: +all } : { sess: b.dataset.secEnd });
      toast(r.ended ? `Завершено входов: ${r.ended}` : 'Этот вход уже закрыт (свой текущий вход здесь не завершается)');
    } catch (err) { toast(err.message); return; }
    loadSecurity();
  });
  $('#errBody')?.addEventListener('click', async e => {
    const b = e.target.closest('[data-err-fix]');
    if (!b) return;
    try { await api('jserr', { id: +b.dataset.errFix, fixed: b.dataset.fixed === '1' }); } catch (err) { toast(err.message); return; }
    loadErrors(false);
  });

  /** Воронка главной для учителей: где теряются те, кто пришёл на /welcome. */
  let funnelDays = 7;
  function funnelHtml(F) {
    if (!F) return '';
    const f = F[funnelDays] || F[7], n = v => Number(v || 0).toLocaleString('ru-RU');
    const steps = [
      ['Открыли главную', f.welcome, 'посетителей /welcome (уникальных за день)'],
      ['Нажали «Я учитель»', f.teacher, 'открыли окно регистрации'],
      ['Зарегистрировались', f.signup, 'создали аккаунт учителя'],
      ['Подтвердили почту', f.confirmed, 'открыли ссылку из письма'],
      ['Создали класс', f.classes, 'начали работать'],
    ];
    const top = Math.max(1, ...steps.map(x => x[1]));
    const rows = steps.map(([t, v, sub], i) => {
      const prev = i ? steps[i - 1][1] : 0, conv = i && prev && v <= prev ? Math.round(v / prev * 100) : null;   // >100 % бывает, пока воронка копит данные
      return `<div class="fn-row"><div class="fn-l"><b>${t}</b><small>${sub}</small></div>
        <div class="fn-bar"><i style="width:${Math.max(v ? 2 : 0, v / top * 100)}%"></i></div>
        <div class="fn-v"><b>${n(v)}</b>${conv != null ? `<small class="${conv < 30 ? 'low' : ''}">${conv}% от шага выше</small>` : '<small>&nbsp;</small>'}</div></div>`;
    }).join('');
    const activation = f.activation || {};
    const activationRate = activation.matured_windows ? `${Math.round(100 * activation.matured_activated / activation.matured_windows)}%` : 'Пока нет полных недель';
    const registrationRate = activation.registration_matured ? `${Math.round(100 * activation.registration_activated / activation.registration_matured)}%` : 'Пока нет полных недель';
    const activationTime = activation.median_first_result_seconds == null ? 'Пока нет результатов' : `${Math.max(1, Math.round(activation.median_first_result_seconds / 60))} мин`;
    const activationHtml = `<h4>От регистрации к учебному результату</h4><div class="adm-table-wrap"><table class="adm-table"><tbody>
      <tr><th scope="row">Зарегистрировались в выбранный период</th><td>${n(activation.registered)}</td></tr>
      <tr><th scope="row">Подтверждены почта и модерация</th><td>${n(activation.approved)}</td></tr>
      <tr><th scope="row">Есть реальный класс у допущенных учителей</th><td>${n(activation.classes_after_admission)}</td></tr>
      <tr><th scope="row">Выдали первую подборку после допуска</th><td>${n(activation.first_assignments)}</td></tr>
      <tr><th scope="row">Получили первый результат ученика</th><td>${n(activation.first_results)}</td></tr>
      <tr><th scope="row">Класс, подборка и 5 результатов за неделю после допуска</th><td>${n(activation.activated_in_week)}</td></tr>
      <tr><th scope="row">Активация за 7 дней среди всех допущенных</th><td>${activationRate} <span class="muted">(${n(activation.matured_activated)} из ${n(activation.matured_windows)} полных недель)</span></td></tr>
      <tr><th scope="row">Активация за 7 дней среди всех зарегистрированных</th><td>${registrationRate} <span class="muted">(${n(activation.registration_activated)} из ${n(activation.registration_matured)} полных недель)</span></td></tr>
      <tr><th scope="row">Медиана от допуска до первого результата</th><td>${activationTime}</td></tr>
      </tbody></table></div><p class="adm-hint">Допуск — момент, когда выполнены обе проверки: почта и одобрение. Учитель без класса или подборки тоже входит в знаменатель. Ещё идут ${n(activation.pending_windows)} недель после допуска и ${n(activation.registration_pending)} недель после регистрации; они пока не оцениваются. Медиана считается только по получившим результат.</p>
      <p class="adm-hint">Для ${n(activation.unknown_admission)} допущенных учителей дата первоначального допуска неизвестна. У ${n(activation.unknown_registration_windows)} старых регистраций нет полной истории этапов: они показаны в общей воронке, но исключены из недельных долей. Новая регистрация гостя считается с момента регистрации. Учитываются разные ученики, завершившие работу; демо, учителя и удалённые работы исключены.</p>`;
    return `<h3 class="adm-h3">Воронка учителей <span class="adm-hint">где теряются те, кто пришёл на главную</span>
        <span class="fn-sw">${[7, 30].map(k => `<button type="button" class="fn-chip${k === funnelDays ? ' on' : ''}" data-fn-days="${k}">${k} дней</button>`).join('')}</span></h3>
      <div class="fn">${rows}
        <p class="adm-hint fn-side">Ещё на главной: «Посмотреть без регистрации» — <b>${n(f.guest)}</b>, «Я ученик» — <b>${n(f.student)}</b>.
        Период — с ${f.since.split('-').reverse().join('.')}. Посещения и нажатия начали считаться с версии 2.51.0, а регистрации видны и раньше, —
        поэтому первое время нижние шаги могут быть больше верхних.</p>${activationHtml}</div>`;
  }
  $('#siteBody').addEventListener('click', e => {
    const b = e.target.closest('[data-fn-days]');
    if (!b || !SITE_LAST) return;
    funnelDays = +b.dataset.fnDays;
    $('#fnWrap').innerHTML = funnelHtml(SITE_LAST.funnel);
  });
  let SITE_LAST = null, spRequest = 0, spOlderLoaded = false;
  function spBusy() {
    return spOlderLoaded || !!$('#siteSupport [inert]') ||
      [...$$('#siteSupport [data-sp]')].some(box => box.spImg || box.querySelector('textarea')?.value.trim());
  }
  async function loadSite(background) {
    const request = ++spRequest;
    let d;
    try { d = await api('site-stats?section=' + spF); } catch (err) {
      if (request === spRequest && err.status !== 401) toast(err.message);
      return;
    }
    if (request !== spRequest || (background === true && spBusy())) return;
    SITE_LAST = d;
    spOlderLoaded = false;
    const n = v => Number(v || 0).toLocaleString('ru-RU');
    const card = (k, v, sub, color) => `<div class="adm-card"><div class="k">${k}</div><div class="v"${color ? ` style="color:${color}"` : ''}>${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
    const maxS = Math.max(1, ...d.series.map(x => Math.max(x.solved, x.visitors, x.active)));
    const bars = d.series.map(x => {
      const [y, m, dd] = x.day.split('-');
      return `<div class="st-col" title="${dd}.${m}: решено ${x.solved}, занимались ${x.active}, посетителей ${x.visitors}">
        <div class="st-bars"><i class="b-solved" style="height:${x.solved / maxS * 100}%"></i><i class="b-active" style="height:${x.active / maxS * 100}%"></i><i class="b-vis" style="height:${x.visitors / maxS * 100}%"></i></div>
        <span>${dd}.${m}</span></div>`;
    }).join('');
    const maxN = Math.max(1, ...d.nums.map(x => x.answers));
    const nums = d.nums.map(x => `<div class="st-num" title="№${numName(x.n)}: ответов ${x.answers}, верных ${x.solved}">
        <b>${numName(x.n)}</b><i><s style="width:${x.answers / maxN * 100}%"></s><u style="width:${x.solved / maxN * 100}%"></u></i>
        <small>${n(x.answers)} · ${x.answers ? Math.round(x.solved / x.answers * 100) : 0}%</small></div>`).join('');
    $('#siteBody').innerHTML = `
      <div class="adm-cards">
        ${card('Онлайн сейчас', n(d.online), 'за последние 5 минут', d.online ? 'var(--good)' : '')}
        ${card('Пользователей', n(d.users), `+${n(d.new_today)} сегодня · +${n(d.new_week)} за неделю`)}
        ${card('Посетителей сегодня', n(d.visitors_today), `за 7 дней — ${n(d.visitors_week)} разных`)}
        ${card('Занимались', n(d.active_today), `сегодня · за неделю ${n(d.active_week)} · за месяц ${n(d.active_month)}`)}
        ${card('Решено заданий', n(d.solved), `за всё время · из ${n(d.answers)} ответов`)}
        ${card('Решено сегодня', n(d.solved_today), `за неделю — ${n(d.solved_week)}`)}
        ${card('С первой попытки', d.answers ? Math.round(d.first / d.answers * 100) + '%' : '—', `разных заданий решали: ${n(d.tasks)} из ${n(d.bank)}`)}
        ${card('Время на задания', n(d.hours) + ' ч', 'всего у всех учеников')}
        ${card('Варианты ЕГЭ', n(d.exams), d.exam_avg != null ? `средний балл ${d.exam_avg}` : 'ещё не решали')}
        ${card('Учителей', n(d.teachers), `курс открыт у ${n(d.course)} учеников · дуэлей ${n(d.duels)}`)}
      </div>
      <div id="fnWrap">${funnelHtml(d.funnel)}</div>
      <h3 class="adm-h3">По дням <span class="adm-hint"><i class="lg b-solved"></i> решено <i class="lg b-active"></i> занимались <i class="lg b-vis"></i> посетители</span></h3>
      <div class="st-chart">${bars}</div>
      <h3 class="adm-h3">По номерам ЕГЭ <span class="adm-hint">ответов за всё время · доля верных</span></h3>
      <div class="st-nums">${nums || '<p class="adm-empty">Ещё нет ответов.</p>'}</div>
      <h3 class="adm-h3">По учителям</h3>
      <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Учитель</th><th class="num">Учеников</th><th class="num">Занимались за неделю</th><th class="num">Решено за неделю</th></tr></thead>
        <tbody>${d.by_teacher.map(t => `<tr><td class="name">${esc(t.name)}${t.is_main ? ' <span class="muted">· главный</span>' : ''}</td><td class="num">${n(t.students)}</td><td class="num">${n(t.active_week)}</td><td class="num">${n(t.solved_week)}</td></tr>`).join('')}</tbody></table></div>
      ${supportHtml(d)}`;
  }
  // картинки в техподдержке: показываются по ссылке (только главному учителю); свою — кнопкой 📎 или Ctrl+V
  const spImg = name => (name ? `<a class="sp-a-img" href="api/admin/support/img?f=${encodeURIComponent(name)}" target="_blank" rel="noopener" title="Открыть картинку"><img src="api/admin/support/img?f=${encodeURIComponent(name)}" alt="картинка" loading="lazy"></a>` : '');
  /** Картинка → JPEG не больше 1600 точек и ~1,4 МБ (без данных о месте съёмки). */
  function spShrink(file) {
    return new Promise((res, rej) => {
      if (!file || !/^image\//.test(file.type)) { rej(new Error('Это не картинка')); return; }
      const img = new Image(), u = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(u);
        let q = 0.85, side = 1600, out = '';
        for (let i = 0; i < 5; i++) {
          const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
          const g = c.getContext('2d');
          g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
          g.drawImage(img, 0, 0, c.width, c.height);
          out = c.toDataURL('image/jpeg', q);
          if (out.length * 0.75 < 1.4e6) break;
          q = Math.max(0.5, q - 0.1); side = Math.round(side * 0.8);
        }
        res(out);
      };
      img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('Не получилось открыть картинку')); };
      img.src = u;
    });
  }
  async function spSetImg(box, file) {
    try { box.spImg = await spShrink(file); } catch (e) { toast(e.message); return; }
    const prev = box.querySelector('.sp-prev');
    prev.innerHTML = `<img src="${box.spImg}" alt="прикреплённая картинка"><button type="button" class="sp-prev-x" title="Убрать картинку">×</button>`;
    prev.hidden = false;
  }
  $('#siteBody').addEventListener('paste', e => {
    const box = e.target.closest('[data-sp]');
    const f = box && [...((e.clipboardData && e.clipboardData.files) || [])].find(x => /^image\//.test(x.type));
    if (!f) return;
    if (!e.clipboardData.getData('text')) e.preventDefault();
    spSetImg(box, f);
  });
  /** Обращения идут по дате создания. Ответ, награда и закрытие сохраняют место темы. */
  const SP_ST = { new: ['new', 'новое'], answered: ['ans', 'отвечено'], closed: ['closed', 'закрыто'] };
  let spF = 'all';                      // фильтр: all — всё, help — обращения, idea — 💡 пожелания учеников
  /** Монеты за помощь сайту: кнопки наград (каждая — один раз на обращение) и своя сумма. */
  function spRewardHtml(x, d) {
    const R = d.support_rewards || {}, given = (d.support_given || {})[x.id] || [];
    const got = new Map(given.map(g => [g.kind, g.amount])), total = given.reduce((a, g) => a + g.amount, 0);
    return `<details class="sp-rw"${given.length ? ' open' : ''}><summary>Наградить монетами${total ? ` <b class="sp-rw-sum">начислено ${total} ₿</b>` : ''}</summary>
      <div class="sp-rw-list">${Object.entries(R).map(([k, [ic, t, a]]) => `<button type="button" class="btn ghost sp-rw-b${got.has(k) ? ' done' : ''}" data-sp-rw="${k}" ${got.has(k) ? 'disabled' : ''} title="${esc(t)}">${ic} ${esc(t)} <b>${got.has(k) ? '✓ ' + got.get(k) : '+' + a} ₿</b></button>`).join('')}</div>
      <div class="sp-rw-own"><input class="inp" type="number" min="1" max="500" placeholder="₿" aria-label="Своя сумма" data-sp-rw-amount>
        <input class="inp" maxlength="80" placeholder="За что (ученик увидит)" aria-label="За что" data-sp-rw-note><button type="button" class="btn ghost" data-sp-rw="custom">Начислить</button></div></details>`;
  }
  function spCard(x, d) {
    const dt = mskTime;
    return `<div class="sp-a ${SP_ST[x.status] ? SP_ST[x.status][0] : ''}" data-sp="${x.id}" data-kind="${esc(x.kind || '')}">
      <div class="sp-a-head"><span class="sp-st">${(SP_ST[x.status] || SP_ST.new)[1]}</span><b>${esc(x.name)}</b>
        <span class="muted">${esc(x.teacher ? 'учитель: ' + x.teacher : '')}</span><span class="muted">${esc((d.support_kinds || {})[x.kind] || '')}</span>
        <span class="muted">${dt(x.ts)}</span>${x.task ? `<span class="muted">задание <button type="button" class="task-link" data-task="${esc(x.task)}"><code>${esc(x.task)}</code></button></span>` : ''}${x.page ? `<span class="muted">раздел: ${esc(x.page)}</span>` : ''}</div>
      ${(x.thread || [{ who: 'student', ts: x.ts, text: x.text }]).map(m => m.who === 'teacher'
        ? `<div class="sp-a-ans"><b>Ответ учителя · ${dt(m.ts)}</b>${esc(m.text)}${spImg(m.img)}</div>`
        : `<div class="sp-a-text"><b class="sp-a-who">${esc(x.name)} · ${dt(m.ts)}</b>${esc(m.text)}${spImg(m.img)}</div>`).join('')}
      ${spRewardHtml(x, d)}
      ${x.status === 'closed' ? `<div class="sp-a-btns"><span class="muted">Тема закрыта — ученик может только создать новое обращение.</span>
          <button type="button" class="btn ghost" data-sp-reopen>Открыть снова</button><button type="button" class="btn ghost danger" data-sp-del>Удалить</button></div>`
        : `<div class="sp-a-form"><textarea class="inp" rows="2" maxlength="2000" placeholder="Ответ ученику (увидит в «Техподдержке» и сможет ответить в этой теме). Скриншот — Ctrl+V или 📎"></textarea>
        <div class="sp-a-btns"><button type="button" class="btn" data-sp-send>Ответить</button><button type="button" class="btn ghost" data-sp-pick title="Приложить картинку — или вставьте скриншот в поле через Ctrl+V">Картинка</button><span class="sp-prev" hidden></span><button type="button" class="btn ghost" data-sp-close title="Ученик больше не сможет писать в эту тему">Закрыть тему</button>
          <button type="button" class="btn ghost danger" data-sp-del>Удалить</button></div></div>`}
    </div>`;
  }
  function spHeading(d) {
    const {fresh, ideas: nIdea, new_ideas: newIdea, closed} = d.support_counts;
    const seg = (k, t, n) => `<button type="button" class="${spF === k ? 'on' : ''}" data-sp-f="${k}">${t}${n ? ` <b>${n}</b>` : ''}</button>`;
    return `<h3 class="adm-h3">Обращения в техподдержку ${fresh ? `<span class="sp-badge">${fresh} ${fresh === 1 ? 'новое' : 'новых'}</span>` : ''}
        <span class="adm-hint">от учеников: кнопка «🛟 Техподдержка» на сайте</span>
        ${closed ? `<button type="button" class="btn ghost danger sp-clear" data-sp-clear>Удалить закрытые (${closed})</button>` : ''}</h3>
      ${(nIdea || spF !== 'all') ? `<div class="cs-seg sp-f">${seg('all', 'Все', 0)}${seg('help', '🛟 Обращения', 0)}${seg('idea', '💡 Пожелания', newIdea || nIdea)}</div>` : ''}`;
  }
  function spMore(d) {
    return d.support_next ? '<button type="button" class="btn ghost" data-sp-more>Показать более ранние обращения</button>' : '';
  }
  function supportHtml(d) {
    return `<section id="siteSupport"><div data-sp-heading>${spHeading(d)}</div>
      <div class="sp-admin">${d.support.map(x => spCard(x, d)).join('') || '<p class="adm-empty">Обращений пока нет.</p>'}</div>
      <div data-sp-paging>${spMore(d)}</div></section>`;
  }
  async function spLoadPage(section, before) {
    const current = SITE_LAST, request = ++spRequest;
    let page;
    try { page = await api('support?section=' + section + (before ? '&before=' + before : '')); }
    catch (err) { if (request === spRequest && err.status !== 401) toast(err.message); return; }
    if (current !== SITE_LAST || request !== spRequest) return;
    spF = section;
    current.support_counts = page.support_counts;
    current.support_next = page.support_next;
    if (before) {
      spOlderLoaded = true;
      Object.assign(current.support_given, page.support_given);
      current.support.push(...page.support);
      $('#siteSupport .sp-admin').insertAdjacentHTML('beforeend', page.support.map(x => spCard(x, current)).join(''));
      $('#siteSupport [data-sp-paging]').innerHTML = spMore(current);
      $('#siteSupport [data-sp-heading]').innerHTML = spHeading(current);
    } else {
      spOlderLoaded = false;
      current.support = page.support;
      current.support_given = page.support_given;
      $('#siteSupport').outerHTML = supportHtml(current);
    }
  }
  function spUpdateCard(box, data, keepForm) {
    const x = data.support[0], d = SITE_LAST;
    if (!x || !d || !box.isConnected) return;
    const index = d.support.findIndex(row => row.id === x.id);
    if (index < 0) return;
    d.support[index] = x;
    d.support_counts = data.support_counts;
    Object.assign(d.support_given, data.support_given);
    const template = document.createElement('template');
    template.innerHTML = spCard(x, d);
    const card = template.content.firstElementChild;
    if (keepForm && box.querySelector('.sp-a-form') && card.querySelector('.sp-a-form')) {
      card.querySelector('.sp-a-form').replaceWith(box.querySelector('.sp-a-form'));
      card.spImg = box.spImg;
    }
    box.replaceWith(card);
    $('#siteSupport [data-sp-heading]').innerHTML = spHeading(d);
  }
  $('#siteBody').addEventListener('click', e => {
    const filter = e.target.closest('[data-sp-f]'), more = e.target.closest('[data-sp-more]');
    if (filter && filter.dataset.spF !== spF) spLoadPage(filter.dataset.spF);
    if (more && SITE_LAST?.support_next) spLoadPage(spF, SITE_LAST.support_next);
  });
  $('#siteBody').addEventListener('click', async e => {
    const del = e.target.closest('[data-sp-del]'), clear = e.target.closest('[data-sp-clear]');
    if (del || clear) {
      const box = del && e.target.closest('[data-sp]');
      if (!confirm(clear ? 'Удалить все закрытые обращения? Это нельзя отменить.' : 'Удалить это обращение? Ученик его тоже больше не увидит.')) return;
      try { const r = await api('support/delete', clear ? { closed: true } : { id: +box.dataset.sp }); toast(clear ? `Удалено: ${r.deleted}` : 'Обращение удалено'); }
      catch (err) { toast(err.message); return; }
      loadSite();
      return;
    }
    const rw = e.target.closest('[data-sp-rw]');
    if (rw) {
      const box = e.target.closest('[data-sp]'), kind = rw.dataset.spRw;
      const amount = kind === 'custom' ? +box.querySelector('[data-sp-rw-amount]').value : 0, note = kind === 'custom' ? box.querySelector('[data-sp-rw-note]').value.trim() : '';
      if (kind === 'custom' && !(amount >= 1 && amount <= 500)) { toast('Сумма — от 1 до 500 ₿'); return; }
      if (!confirm(`Начислить ${kind === 'custom' ? amount + ' ₿' : rw.textContent.trim()} ученику? Он получит уведомление и сообщение в этой теме.`)) return;
      box.inert = true;
      try {
        const r = await api('support/reward', { id: +box.dataset.sp, kind, amount, note });
        spUpdateCard(box, r, true);
        toast(`Начислено +${r.amount} ₿`);
      } catch (err) { toast(err.message); } finally { box.inert = false; }
      return;
    }
    const pick = e.target.closest('[data-sp-pick]'), unpick = e.target.closest('.sp-prev-x');
    if (pick) {
      const box = e.target.closest('[data-sp]'), inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/*';
      inp.addEventListener('change', () => { if (inp.files[0]) spSetImg(box, inp.files[0]); });
      inp.click();
      return;
    }
    if (unpick) { const box = e.target.closest('[data-sp]'); box.spImg = null; const p = box.querySelector('.sp-prev'); p.innerHTML = ''; p.hidden = true; return; }
    const send = e.target.closest('[data-sp-send]'), close = e.target.closest('[data-sp-close]'), reopen = e.target.closest('[data-sp-reopen]');
    if (!send && !close && !reopen) return;
    const box = e.target.closest('[data-sp]');
    const ta = box.querySelector('textarea'), answer = ta ? ta.value.trim() : '';
    if (send && !answer && !box.spImg) { toast('Напишите ответ'); return; }
    if (close && !confirm(answer ? 'Отправить ответ и закрыть тему? Ученик больше не сможет писать в неё.' : 'Закрыть тему? Ученик больше не сможет писать в неё.')) return;
    box.inert = true;
    try {
      const r = await api('support/answer', { id: +box.dataset.sp, answer, img: box.spImg || null, close: !!close, reopen: !!reopen });
      spUpdateCard(box, r, false);
      toast(reopen ? 'Тема снова открыта' : close ? 'Тема закрыта' : 'Ответ отправлен');
    } catch (err) { toast(err.message); } finally { box.inert = false; }
  });
  $('#siteReload').addEventListener('click', loadSite);


  // ------------------------------------------------------------ конструктор подборки
  // Слева — широкий фильтр по банку (номер, тип задания, сложность, банк, годы, решаемость, текст), справа — черновик.
  // Черновик живёт в браузере, пока его не отправят классу.
  const bldKey = () => ME.id ? `egeAdmin.bldDraft.${ME.id}.${ME.created || ME.login}` : null;
  const RANK_SHORT = ['', 'очень лёгкое', 'лёгкое', 'среднее', 'сложное', 'очень сложное'];
  const BLD = { cat: null, page: 0, res: null, timer: 0, asg: [], open: new Set(), full: {},
    f: { n: [], c: [], r: [], bank: [], y0: '', y1: '', fmt: 'actual', rate: '', notsolved: '', q: '', sort: 'rank' },
    d: { class_id: '', id: null, title: '', due: '', tasks: [] } };
  function bldLoad() {
    BLD.d = { class_id: '', id: null, title: '', due: '', tasks: [] };
    BLD.cat = null; BLD.res = null; BLD.asg = []; BLD.members = []; BLD.full = {}; BLD.open.clear();
    try {
      localStorage.removeItem('egeAdmin.bldDraft');
      const v = JSON.parse(localStorage.getItem(bldKey()));
      if (v && Array.isArray(v.tasks)) BLD.d = Object.assign(BLD.d, v);
    } catch (e) { /* пусто */ }
  }
  const bldSave = () => { try { if (bldKey()) localStorage.setItem(bldKey(), JSON.stringify(BLD.d)); } catch (e) { /* нет доступа */ } };
  const rankDots = r => r ? `<span class="rk rk${r}" title="Сложность ${r} из 5 — ${RANK_SHORT[r]}">${'●'.repeat(r)}${'○'.repeat(5 - r)}</span>` : '';
  const rateHtml = x => x.rate == null ? `<span class="muted" title="Ответов у учеников: ${x.tries || 0}">решают: мало данных</span>`
    : `<span class="bld-rate ${x.rate < 0.4 ? 'lo' : x.rate < 0.75 ? 'mid' : 'hi'}" title="${x.tries} ответов">решают ${Math.round(x.rate * 100)}%</span>`;

  async function openBuilder() {
    if (!BLD.cat) {
      try { BLD.cat = await api('bank/catalog'); } catch (err) { if (err.status !== 401) $('#bldFilters').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    }
    renderTpl();
    renderBldFilters();
    renderBldDraft();
    if (BLD.d.class_id) loadBldAsg();
    bldSearch();
  }
  // ---- архив выданных подборок: отправить снова, PDF, во «Вместе»
  const ARC_KIND = { self: 'самостоятельная', practice: 'практическая', home: 'домашняя', lab13: 'лаборатория № 13' };
  let arcT = 0, arcVersion = 0;
  function handoutLink(ids, style = 'ghost') {
    if (!ids.length) return '';
    const query = ids.length === 1 ? 'id=' + ids[0] : 'ids=' + ids.join(',');
    return `<a class="btn ${style}" href="/api/admin/asg/pdf?${esc(query)}" download data-handout-file>Скачать PDF без ответов</a>`;
  }
  function handoutDraftButton(source, count) {
    return `<button type="button" class="btn ghost" data-handout-draft="${source}"${count ? '' : ' disabled'}>Скачать PDF без ответов</button>`;
  }
  function handoutFilename(disposition, title) {
    const encoded = disposition?.match(/filename\*=UTF-8''([^;\s]+)/i);
    let name = disposition?.match(/filename="([^"]+)"/i)?.[1] || title + '.pdf';
    if (encoded) {
      try { name = decodeURIComponent(encoded[1]); } catch (_) { /* keep the fallback filename */ }
    }
    return name.replace(/[\\/:*?"<>|]/g, '-');
  }
  const handoutRequests = new Set();
  async function downloadHandout(e) {
    const button = e.target.closest('[data-handout-file], [data-handout-draft]');
    if (!button || button.disabled) return;
    if (button.href && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return;
    e.preventDefault();
    let path = 'asg/pdf', body, title = 'Подборка заданий';
    if (button.href) path += new URL(button.href).search;
    else {
      const builder = button.dataset.handoutDraft === 'builder';
      const tasks = (builder ? BLD.d : draft)?.tasks.map(t => t.id);
      if (!tasks?.length) return;
      title = $(builder ? '#bdTitle' : '#dTitle').value.trim() || title;
      body = { title, tasks };
    }
    const key = body ? JSON.stringify(body) : path;
    if (handoutRequests.has(key)) return;
    handoutRequests.add(key);
    if (!button.href) button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = 'Готовлю PDF…';
    try {
      const response = await api(path, body, 'pdf');
      const file = await response.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = handoutFilename(response.headers.get('Content-Disposition'), title);
      document.body.appendChild(link);
      link.click();
      setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 1500);
    } catch (err) {
      if (err.status !== 401) toast(err.message);
    } finally {
      handoutRequests.delete(key);
      if (!button.href) button.disabled = false;
      button.removeAttribute('aria-busy');
      button.textContent = 'Скачать PDF без ответов';
    }
  }
  document.addEventListener('click', downloadHandout);
  async function loadArchive() {
    const sel = $('#arcClass'), cur = sel.value, q = $('#arcQ').value.trim(), request = ++arcVersion;
    try {
      if (!classes.length) await fetchClasses();
      if (request !== arcVersion || cur !== sel.value || q !== $('#arcQ').value.trim()) return;
      sel.innerHTML = '<option value="">Все классы</option>' + classes.map(c => `<option value="${c.id}"${String(c.id) === cur ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
      const cid = sel.value;
      const d = await api(`asg/all?q=${encodeURIComponent(q)}&class_id=${cid || ''}`);
      if (request !== arcVersion || cid !== sel.value || q !== $('#arcQ').value.trim()) return;
      const box = $('#arcBody');
      if (!d.items.length) { box.innerHTML = `<p class="adm-empty">${q || cid ? 'По выбранным условиям подборки не найдены.' : 'Подборок пока нет — создайте первую во вкладке «Создать подборку».'}</p>`; return; }
      box.innerHTML = `<div class="adm-table-wrap"><table class="adm-table arc-table"><thead><tr><th>Подборка</th><th>Кому</th><th>Тип</th><th>Выдана</th><th>Срок</th>
        <th class="num">Заданий</th><th></th></tr></thead><tbody>${d.items.map(x => `<tr>
          <td class="name">${esc(x.title)}</td>
          <td>${esc(x.class_name)}${x.personal ? ` <span class="chip">лично · ${x.students}</span>` : ''}</td>
          <td class="muted">${esc(ARC_KIND[x.kind] || x.kind)}${x.closed ? ' · завершена' : ''}</td>
          <td class="muted">${fmtDate(x.created)}</td><td class="muted">${x.due ? fmtDate(x.due) : '—'}</td>
          <td class="num">${x.tasks}</td>
          <td class="arc-act">${x.kind === 'lab13' ? '' : `<button type="button" class="btn sm primary" data-arc-send="${x.id}">Создать копию</button>`}
            ${x.kind === 'lab13' ? '' : handoutLink(x.ids, 'sm')}
            <a class="btn sm" href="/api/admin/asg/archive?ids=${x.ids.join(',')}" target="_blank" rel="noopener" title="Сводная таблица, КИМ и работы учеников — для печати или PDF">Архив с ответами</a>
            ${x.kind === 'lab13' ? '' : `<button type="button" class="btn sm" data-arc-tog="${x.id}" title="Открыть совместное занятие с заданиями этой подборки">Во «Вместе»</button>`}</td></tr>`).join('')}</tbody></table></div>`;
    } catch (e) { if (request === arcVersion && e.status !== 401) toast(e.message); }
  }
  $('#arcQ').addEventListener('input', () => { clearTimeout(arcT); arcT = setTimeout(loadArchive, 300); });
  $('#arcClass').addEventListener('change', loadArchive);
  $('#arcBody').addEventListener('click', async e => {
    const send = e.target.closest('[data-arc-send]');
    if (send) {
      let d;
      try { d = await api('asg/tasks?id=' + send.dataset.arcSend); } catch (err) { if (err.status !== 401) toast(err.message); return; }
      if (BLD.d.tasks.length && !BLD.d.id && !confirm('В черновике конструктора уже есть задания. Заменить их заданиями этой подборки?')) return;
      Object.assign(BLD.d, { id: null, class_id: '', title: d.title, kind: d.kind, due: '', to: 'class', students: [],
        tasks: d.tasks.map(t => ({ id: t.id, n: t.n, c: t.c, cname: t.cname, r: t.r, snip: t.snip })) });
      bldSave();
      go('build');
      toast(`«${d.title}» в конструкторе: выберите класс или учеников и отправьте${d.missing ? `. Заданий нет в банке: ${d.missing}` : ''}`, 6000);
      return;
    }
    const tog = e.target.closest('[data-arc-tog]');
    if (tog) {
      const win = window.open('', '_blank');
      try {
        const d = await api('asg/tasks?id=' + tog.dataset.arcTog);
        const first = d.tasks[0];
        const s = await api('together/new', { students: [], mode: 'both', task: first ? first.id : null, title: d.title });
        togOpen(s.id, win);
        toast('Сеанс открыт с первым заданием подборки. Остальные — в сеансе: «Задание» → «Подборки»', 6000);
      } catch (err) { if (win) win.close(); if (err.status !== 401) toast(err.message); }
    }
  });

  // ---- шаблоны: «Вариант ЕГЭ», «10 заданий на №…», «Работа над ошибками класса»
  function renderTpl() {
    const C = BLD.cat, nSel = $('#tplN'), cSel = $('#tplClass');
    if (!nSel.options.length) {
      for (const n of PICK_NUMS) nSel.insertAdjacentHTML('beforeend', `<option value="${n}">${n === 28 ? 'Архив · ' : ''}${numName(n)}</option>`);
    }
    const cur = cSel.value || BLD.d.class_id;
    cSel.innerHTML = C.classes.length ? C.classes.map(c => `<option value="${c.id}"${String(c.id) === String(cur) ? ' selected' : ''}>${esc(c.name)}</option>`).join('')
      : '<option value="">нет классов</option>';
  }
  function bldSetClass(cid) {
    if (cid && String(BLD.d.class_id) !== String(cid)) { BLD.d.class_id = String(cid); BLD.d.id = null; bldSave(); loadBldAsg(); }
  }
  $('#bldTpl').addEventListener('click', async e => {
    const b = e.target.closest('[data-tpl]');
    if (!b) return;
    const kind = b.dataset.tpl;
    b.disabled = true;
    try {
      if (kind === 'ten') {
        const n = $('#tplN').value, saved = BLD.f;
        BLD.f = Object.assign({}, saved, { n: [n], c: [], q: '', sort: 'random' });
        const pool = await bldSearch(true, true);
        BLD.f = Object.assign({}, saved, { n: [n], c: [], q: '' });
        if (!pool) return;
        const have = new Set(BLD.d.tasks.map(t => t.id)), free = pool.filter(x => x.n === +n && !have.has(x.id));
        for (let i = free.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [free[i], free[j]] = [free[j], free[i]]; }
        const got = bldAdd(free.slice(0, 10));
        if (!BLD.d.title) { BLD.d.title = `№${n === '19' ? '19–21' : n}: 10 заданий`; bldSave(); renderBldDraft(); }
        await bldSearch();
        toast(got ? `Добавлено: ${got} на №${n === '19' ? '19–21' : n}` : 'Все подходящие задания уже в подборке');
        return;
      }
      if (kind === 'fix') {
        const cid = $('#tplClass').value;
        if (!cid) { toast('Сначала создайте класс на вкладке «Классы»'); return; }
        const r = await api('bank/fix?class_id=' + cid + '&k=10');
        if (!r.tasks.length) { toast('За две недели класс не ошибался — или новых заданий тех же типов нет', 4500); return; }
        bldSetClass(cid);
        const got = bldAdd(r.tasks);
        if (!BLD.d.title) BLD.d.title = 'Работа над ошибками класса';
        BLD.d.kind = BLD.d.kind || 'practice';
        bldSave(); renderBldDraft();
        toast(`Добавлено: ${got}. Типы с ошибками: ${r.why.map(w => `№${w.n === 19 ? '19–21' : w.n} «${w.cname}» (${w.errors})`).join(', ')}`, 7000);
      }
    } catch (err) { if (err.status !== 401) toast(err.message); }
    finally { b.disabled = false; }
  });
  function chip(group, val, label, on, count) {
    return `<button type="button" class="bld-chip${on ? ' on' : ''}" data-f="${group}" data-v="${esc(String(val))}">${label}${count != null ? ` <small>${count}</small>` : ''}</button>`;
  }
  function renderBldFilters() {
    const C = BLD.cat, f = BLD.f, fc = (BLD.res && BLD.res.facets) || { c: {}, r: {} };
    const focused = document.activeElement?.id === 'bldQ' ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    const nums = [];
    for (const n of PICK_NUMS) nums.push(chip('n', n, numName(n), f.n.includes(String(n))));
    const types = f.n.length ? f.n.map(n => `<div class="bld-types"><b>№${numName(n)}</b>${(C.clusters[n] || []).map(([k, lbl]) => {
      const key = `${n}:${k}`;
      return chip('c', key, esc(lbl), f.c.includes(key), fc.c[key] || 0);
    }).join('')}</div>`).join('') : '<span class="adm-hint">Выберите номер — появятся типы заданий внутри него.</span>';
    const sel = (id, opts, val, label) => `<select class="adm-select" id="${id}"${label ? ` aria-label="${esc(label)}"` : ''}>${opts.map(([v, t]) => `<option value="${esc(String(v))}"${String(v) === String(val) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
    const years = [['', 'любой']].concat(C.years.map(y => [y, y]));
    const group = (key, title, body) => `<section class="bld-filter-group" data-filter="${key}" aria-labelledby="bldFilter-${key}"><h3 id="bldFilter-${key}">${title}</h3><div class="bld-filter-body">${body}</div></section>`;
    const advanced = f.c.length + f.bank.length + Number(!!f.y0) + Number(!!f.y1) + Number(f.fmt !== 'actual') + Number(!!f.rate) + Number(!!f.notsolved);
    $('#bldFilters').innerHTML = `
      <label class="bld-search"><span class="sr-only">Поиск заданий</span><input class="inp" type="search" id="bldQ" placeholder="Поиск по тексту или номеру задания" value="${esc(f.q)}" autocomplete="off"></label>
      <div class="bld-filter-row">
        ${group('number', `Номер ЕГЭ: ${f.n.length ? f.n.map(n => n === '19' ? '19–21' : n).join(', ') : 'любой'}`, `<div class="bld-chips">${nums.join('')}</div>`)}
        ${group('rank', `Сложность: ${f.r.length ? f.r.map(r => RANK_SHORT[r]).join(', ') : 'любая'}`, `<div class="bld-chips">${[1, 2, 3, 4, 5].map(r => chip('r', r, `${rankDots(r)} ${RANK_SHORT[r]}`, f.r.includes(String(r)), fc.r[r] || 0)).join('')}</div>`)}
        ${group('advanced', `Другие фильтры${advanced ? ' · ' + advanced : ''}`, `
          <div class="bld-row"><span class="bld-lbl">Тип</span><div class="bld-chips col">${types}</div></div>
          <div class="bld-row"><span class="bld-lbl">Банк</span><div class="bld-chips">${C.banks.map(b => chip('bank', b.id, esc(b.title), f.bank.includes(b.id), b.count)).join('')}</div></div>
          <div class="bld-sel">
            <div class="bld-year-field"><span id="bldYearsLabel">Годы</span><div class="bld-year-range" role="group" aria-labelledby="bldYearsLabel">${sel('bldY0', years, f.y0, 'Год от')}<span aria-hidden="true">—</span>${sel('bldY1', years, f.y1, 'Год до')}</div></div>
            <label>Формат ${sel('bldFmt', [['actual', 'актуальный'], ['old', 'только старый'], ['all', 'любой']], f.fmt)}</label>
            <label>Решают ${sel('bldRate', [['', 'любые'], ['lo', 'трудные: < 40%'], ['mid', 'средние: 40–75%'], ['hi', 'простые: ≥ 75%'], ['none', 'ещё никто не решал']], f.rate)}</label>
            <label>Класс ещё не решал ${sel('bldNot', [['', '—']].concat(C.classes.map(c => [c.id, c.name])), f.notsolved)}</label>
          </div><p class="adm-hint">«Решают» — доля верных ответов с первой попытки у учеников тренажёра.</p>`)}
      </div>`;
    if (focused) { const q = $('#bldQ'); q.focus({ preventScroll: true }); q.setSelectionRange(...focused); }
  }
  let bldSearchVersion = 0;

  async function bldSearch(keepPage, pool) {
    const f = BLD.f, request = pool ? 0 : ++bldSearchVersion;
    if (!keepPage) BLD.page = 0;
    const p = new URLSearchParams({ n: f.n.join(','), c: f.c.join(','), r: f.r.join(','), bank: f.bank.join(','), y0: f.y0, y1: f.y1,
      fmt: f.fmt, rate: f.rate, notsolved: f.notsolved, q: f.q, sort: f.sort, page: BLD.page });
    if (pool) p.set('pool', '1');
    let d;
    try { d = await api('bank/search?' + p.toString()); } catch (err) { if (err.status !== 401) toast(err.message); return null; }
    if (pool) return d.pool || [];
    if (request !== bldSearchVersion) return null;
    BLD.res = d;
    renderBldFilters();
    renderBldList();
    return d;
  }
  function renderBldList() {
    const d = BLD.res, inDraft = new Set(BLD.d.tasks.map(t => t.id));
    $('#bldRand').disabled = $('#bldPerN').disabled = !d.total;
    $('#bldAddPage').disabled = !d.tasks.length;
    $('#bldVariant').disabled = false;
    $('#bldBar').innerHTML = `<b>Найдено: ${d.total}</b>
      <label class="adm-hint">порядок <select class="adm-select" id="bldSort">${[['rank', 'по номеру и сложности ↑'], ['hard', 'по номеру, сначала сложные'], ['rate', 'сначала трудные для учеников'], ['new', 'сначала новые'], ['random', 'случайно']]
        .map(([v, t]) => `<option value="${v}"${BLD.f.sort === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
    $('#bldList').hidden = false;                 // лента заданий открыта сразу, без выбора номера
    $('#bldPages').hidden = false;
    $('#bldList').innerHTML = d.tasks.length ? d.tasks.map(x => `<div class="bld-item${inDraft.has(x.id) ? ' in' : ''}">
        ${bankTaskBadge(x, true)}
        <div class="bld-item-main"><div class="bld-meta"><button type="button" class="bld-id" data-copy="${esc(idOf(x.id))}" title="Номер задания — нажмите, чтобы скопировать">№ ${esc(idOf(x.id))}</button>
          <b>${esc(x.cname)}</b> ${rankDots(x.r)} ${rateHtml(x)}
          <span class="muted">${esc(x.bank || '')}${x.y ? ' · ' + x.y : ''}${x.old ? ' · старый формат' : ''}</span></div>
          ${BLD.open.has(x.id) ? `<div class="bld-full">${BLD.full[x.id] || '<span class="muted">Загружаю…</span>'}</div>`
            : `<div class="bld-snip" data-more="${esc(x.id)}" title="Показать условие целиком">${esc(x.snip)}</div>`}
          <button type="button" class="link-btn bld-more" data-more="${esc(x.id)}">${BLD.open.has(x.id) ? '▴ свернуть' : '▾ условие целиком'}</button></div>
        <span class="bld-item-act"><button type="button" class="link-btn" data-task="${esc(x.id)}" title="Условие, ответ, решение — в отдельном окне">открыть</button>
          <button type="button" class="btn ${inDraft.has(x.id) ? 'ghost' : 'primary'} bld-add" data-add="${esc(x.id)}">${inDraft.has(x.id) ? '✓ в подборке' : '+ добавить'}</button></span>
      </div>`).join('') : '<p class="adm-empty">Ничего не найдено — ослабьте фильтры.</p>';
    const pages = Math.ceil(d.total / d.per);
    $('#bldPages').innerHTML = pages > 1 ? `<button type="button" class="btn ghost" data-page="${d.page - 1}"${d.page ? '' : ' disabled'}>← назад</button>
      <span class="adm-hint">страница ${d.page + 1} из ${pages}</span>
      <button type="button" class="btn ghost" data-page="${d.page + 1}"${d.page + 1 < pages ? '' : ' disabled'}>дальше →</button>` : '';
  }
  /** «+ по стольку на каждый номер» и «Вариант ЕГЭ» (по одному на номер 1–27 с выбранными сложностью, банком и годами). */
  async function bldPerNum(variant) {
      const k = variant ? 1 : Math.max(1, Math.min(20, +(($('#bldK') || {}).value) || 1));
      let pool, filled = [];
      if (variant) {
        // вариант — по выбранным сложности, банку, годам, формату и решаемости (номера, типы и текст не важны: нужны все 1–27);
        // номер, где с такими фильтрами пусто, добирается из всего актуального банка
        const saved = BLD.f;
        BLD.f = Object.assign({}, saved, { n: [], c: [], q: '', sort: 'random' });
        pool = await bldSearch(true, true);
        const got = new Set((pool || []).map(x => x.n));
        const miss = [];
        for (let n = 1; n <= 27; n++) if (!(n >= 20 && n <= 21) && !got.has(n)) miss.push(n);
        if (pool && miss.length && (saved.r.length || saved.bank.length || saved.y0 || saved.y1 || saved.rate || saved.fmt !== 'actual')) {
          BLD.f = { n: miss.map(String), c: [], r: [], bank: [], y0: '', y1: '', fmt: 'actual', rate: '', notsolved: saved.notsolved, q: '', sort: 'random' };
          const more = await bldSearch(true, true);
          if (more) { pool = pool.concat(more); filled = [...new Set(more.map(x => x.n))].sort((a, b) => a - b); }
        }
        BLD.f = saved;
      } else pool = await bldSearch(true, true);
      if (!pool) return;
      const have = new Set(BLD.d.tasks.map(t => t.id)), byN = {};
      for (const x of pool) if (!have.has(x.id)) (byN[x.n] = byN[x.n] || []).push(x);
      const add = [];
      for (const n of Object.keys(byN).sort((a, b) => a - b)) {
        const l = byN[n];
        for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
        add.push(...l.slice(0, k));
      }
      const n = bldAdd(add);
      if (variant && !BLD.d.title) {
        const f = BLD.f, bits = [];
        if (f.r.length) bits.push('сложность ' + f.r.slice().sort().join(', '));
        if (f.bank.length) bits.push(f.bank.map(b => (BLD.cat.banks.find(x => x.id === b) || {}).title || b).join(', '));
        BLD.d.title = 'Вариант ЕГЭ' + (bits.length ? ` (${bits.join('; ')})` : '');
        bldSave(); renderBldDraft();
      }
      toast(n ? `Добавлено: ${n}${variant ? ' — по одному на номер' : ` — по ${k} на номер`}`
        + (filled.length ? `. С выбранными фильтрами нет заданий №${filled.join(', ')} — они взяты из всего банка` : '')
        : 'Все подходящие задания уже в подборке', filled.length ? 7000 : undefined);
  }
  const slim = x => ({ id: x.id, n: x.n, c: x.c, cname: x.cname, r: x.r, snip: x.snip, rate: x.rate });
  function bldAdd(list) {
    const have = new Set(BLD.d.tasks.map(t => t.id));
    let k = 0;
    for (const x of list) {
      if (have.has(x.id) || BLD.d.tasks.length >= 100) continue;
      BLD.d.tasks.push(slim(x)); have.add(x.id); k++;
    }
    bldSave(); renderBldDraft(); if (BLD.res) renderBldList();
    return k;
  }
  let bldLoadVersion = 0, bldSending = false;
  async function loadBldAsg() {
    const request = ++bldLoadVersion, cid = BLD.d.class_id;
    BLD.asg = [];
    BLD.members = [];
    if (!cid) return;
    try {
      const [a, m] = await Promise.all([api('assignments?class_id=' + cid), api('students?class_id=' + cid)]);
      if (request !== bldLoadVersion || cid !== BLD.d.class_id) return;
      BLD.asg = (a.assignments || []).filter(item => item.kind !== 'lab13');
      BLD.members = (m.students || []).map(x => ({ id: x.id, name: x.name })).sort((x, y) => x.name.localeCompare(y.name, 'ru'));
    } catch (e) { if (request !== bldLoadVersion || cid !== BLD.d.class_id) return; BLD.asg = []; }
    renderBldDraft();
  }
  function renderBldDraft() {
    const D = BLD.d, C = BLD.cat;
    if (!C) return;
    const byN = {}, byR = [0, 0, 0, 0, 0, 0];
    D.tasks.forEach(t => { byN[t.n] = (byN[t.n] || 0) + 1; if (t.r) byR[t.r]++; });
    const total = D.tasks.length;
    $('#bldMobileSummary').textContent = `Выбрано ${total} ${plural(total, 'задание', 'задания', 'заданий')} · К выдаче →`;
    $('#bldDraft').innerHTML = `<h3 class="adm-h3" style="margin:0">${D.id ? 'Изменить подборку' : 'Ваша подборка'}</h3>
      <label class="bld-f">Название<input class="inp" id="bdTitle" maxlength="80" placeholder="Например, «Алгоритмы и программирование»" value="${esc(D.title)}"></label>
      <label class="bld-f">Класс <select class="adm-select" id="bdClass"><option value="">— выберите —</option>${C.classes.map(c => `<option value="${c.id}"${String(c.id) === String(D.class_id) ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      ${D.class_id && BLD.asg.length ? `<label class="bld-f">Изменить готовую <select class="adm-select" id="bdLoad"><option value="">— новая подборка —</option>${BLD.asg.map(a => `<option value="${a.id}"${a.id === D.id ? ' selected' : ''}>${esc(a.title)} (${a.tasks.length})</option>`).join('')}</select></label>` : ''}
      <label class="bld-f">Срок <input class="inp" type="date" id="bdDue" value="${esc(D.due || '')}"${D.id ? '' : ` min="${todayIso()}"`}></label>
      ${D.class_id && !D.id ? `<div class="bld-to"><span class="bld-f">Кому</span>
        <label><input type="radio" name="bdTo" value="class"${D.to !== 'some' ? ' checked' : ''}> всему классу</label>
        <label><input type="radio" name="bdTo" value="some"${D.to === 'some' ? ' checked' : ''}> <b class="pers-tag">персонально</b> — выбранным ученикам</label>
        ${D.to === 'some' ? `<div class="bld-who">${(BLD.members || []).map(m => `<label><input type="checkbox" data-who="${m.id}"${(D.students || []).includes(m.id) ? ' checked' : ''}> ${esc(m.name)}</label>`).join('') || '<span class="adm-hint">В классе нет учеников</span>'}</div>
          <p class="adm-hint">Подборку увидят только выбранные — у них она отмечена зелёной надписью «Персональная подборка». В журнале класса — отдельная колонка.</p>` : ''}</div>` : ''}
<label class="adm-hint">Тип работы <select class="adm-select" id="bdKind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}"${(D.kind || 'self') === k ? ' selected' : ''}>${v.name}</option>`).join('')}</select></label>
      <details class="bld-rules"><summary>Как проверяется работа</summary><p class="adm-hint" id="bdKindHint">${KINDS[D.kind || 'self'].hint}</p></details>
      <div class="bld-sum"><b>Выбрано ${total} ${plural(total, 'задание', 'задания', 'заданий')}</b>
        ${Object.keys(byN).sort((a, b) => a - b).map(n => `<span class="chip">№${numName(n)}${byN[n] > 1 ? ' ×' + byN[n] : ''}</span>`).join('')}</div>
      ${total ? `<div class="bld-rbar" title="Распределение по сложности">${byR.map((c, r) => r && c ? `<i class="rk${r}" style="flex:${c}" title="${RANK_SHORT[r]}: ${c}"></i>` : '').join('')}</div>` : ''}
      <button type="button" class="btn primary bld-send" id="bdSend"${!bldSending && total && D.class_id && (D.to !== 'some' || D.id || (D.students || []).length) ? '' : ' disabled'}>${bldSending ? 'Отправляю…' : D.id ? 'Сохранить изменения' : D.to === 'some' ? `Отправить персонально (${(D.students || []).length})` : BLD.members?.length ? `Выдать ${BLD.members.length} ученикам` : 'Выдать классу'}</button>
      ${handoutDraftButton('builder', total)}
      ${D.class_id ? '' : '<p class="adm-hint">Выберите класс, которому отправить подборку.</p>'}
      ${total > 1 ? `<div class="bld-tools"><button type="button" class="link-btn" data-sortd="rank">по сложности ↑</button>
        <button type="button" class="link-btn" data-sortd="num">по номерам</button><button type="button" class="link-btn" data-sortd="shuffle">перемешать</button>
        <button type="button" class="link-btn danger" data-sortd="clear">очистить</button></div>` : ''}
      <ol class="bld-dlist">${D.tasks.map((t, i) => `<li>${bankTaskBadge(t, true)}
        <button type="button" class="task-link" data-task="${esc(t.id)}" title="${esc(t.snip || '')}">${esc(t.cname || '')} ${rankDots(t.r)}<small>${esc((t.snip || '').slice(0, 70))}…</small></button>
        <span class="bld-dtools"><button type="button" class="link-btn" data-mv="${i}:-1" title="Выше">↑</button><button type="button" class="link-btn" data-mv="${i}:1" title="Ниже">↓</button>
        <button type="button" class="link-btn danger" data-del="${i}" title="Убрать">×</button></span></li>`).join('')}</ol>
      ${total ? '' : '<p class="adm-hint">Добавляйте задания слева: по одному, все со страницы или случайные из найденного.</p>'}`;
  }
  $('#bldMobileSummary').addEventListener('click', () => {
    const draft = $('#bldDraft'), side = $('#admSide');
    const top = innerWidth <= 860 && getComputedStyle(side).position === 'sticky' ? side.offsetHeight + 12 : 16;
    draft.style.scrollMarginTop = top + 'px';
    draft.scrollIntoView({ block: 'start' });
    draft.focus({ preventScroll: true });
  });
  $('#bldFilters').addEventListener('click', e => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    const arr = BLD.f[b.dataset.f], v = b.dataset.v, i = arr.indexOf(v);
    if (i >= 0) arr.splice(i, 1); else arr.push(v);
    if (b.dataset.f === 'n') BLD.f.c = BLD.f.c.filter(k => BLD.f.n.includes(k.split(':')[0]));   // типы — только выбранных номеров
    bldSearch();
  });
  $('#bldFilters').addEventListener('change', e => {
    const m = { bldY0: 'y0', bldY1: 'y1', bldFmt: 'fmt', bldRate: 'rate', bldNot: 'notsolved' }[e.target.id];
    if (m) { BLD.f[m] = e.target.value; bldSearch(); }
  });
  $('#bldFilters').addEventListener('input', e => {
    if (e.target.id !== 'bldQ') return;
    BLD.f.q = e.target.value;
    bldSearchVersion++;
    clearTimeout(BLD.timer);
    BLD.timer = setTimeout(() => bldSearch(), 400);
  });
  $('#bldReset').addEventListener('click', () => {
    BLD.f = { n: [], c: [], r: [], bank: [], y0: '', y1: '', fmt: 'actual', rate: '', notsolved: '', q: '', sort: BLD.f.sort };
    bldSearch();
  });
  $('#bldBar').addEventListener('change', e => { if (e.target.id === 'bldSort') { BLD.f.sort = e.target.value; bldSearch(); } });
  $('#bldBulk').addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (e.target.closest('#bldAddPage')) { toast(`Добавлено: ${bldAdd(BLD.res.tasks)}`); return; }
    if (e.target.closest('#bldPerN') || e.target.closest('#bldVariant')) {
      await bldPerNum(!!e.target.closest('#bldVariant'));
      return;
    }
    if (e.target.closest('#bldRand')) {
      const k = Math.max(1, Math.min(50, +$('#bldK').value || 5));
      const pool = await bldSearch(true, true);
      if (!pool) return;
      const have = new Set(BLD.d.tasks.map(t => t.id));
      const free = pool.filter(x => !have.has(x.id));
      for (let i = free.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [free[i], free[j]] = [free[j], free[i]]; }
      const n = bldAdd(free.slice(0, k));
      toast(n ? `Добавлено случайных: ${n}` : 'Все найденные задания уже в подборке');
    }
  });
  function bankTaskBadge(t, small = false) {
    // В старых выданных работах могут встречаться неполные игры.
    const label = t.parts?.length && t.parts.length < 3
      ? t.parts.map(p => p.n).join(', ') : numName(t.n || '?');
    return `<span class="num-badge${small ? ' sm' : ''}${label.length > 2 ? ' long' : ''}">${esc(label)}</span>`;
  }
  /** Строки ответа: у игры 19–21 ответы лежат в частях — «№19: 31», «№20: 32 37» … */
  const ansRows = t => (t.parts || []).length
    ? t.parts.map(p => `№${p.n}: ${String(p.ans || '').split('\n').filter(Boolean).join(' ') || '—'}`)
    : String(t.ans || '').split('\n').filter(Boolean);
  /** Условие целиком прямо в карточке (с ответом) — без отдельного окна. */
  async function bldMore(id) {
    if (BLD.open.has(id)) { BLD.open.delete(id); renderBldList(); return; }
    BLD.open.add(id);
    renderBldList();
    if (BLD.full[id]) return;
    try {
      const t = await api('task?id=' + encodeURIComponent(id));
      BLD.full[id] = `<article class="cond">${safeHtml(t.html)}</article>
        ${(t.att || []).length ? `<div class="files"><span>Файлы:</span>${t.att.map(a => `<a class="file" href="${esc(a.href)}" target="_blank" rel="noopener">${esc(a.name)}</a>`).join('')}</div>` : ''}
        <div class="bld-ans">Ответ: <b>${ansRows(t).map(esc).join(' · ') || '—'}</b></div>`;
    } catch (err) { BLD.full[id] = `<span class="muted">${esc(err.message)}</span>`; }
    if (BLD.open.has(id) && BLD.res) {
      renderBldList();
      const el = $('#bldList .bld-full');
      if (el && window.renderMathInElement) {
        try { window.renderMathInElement($('#bldList'), { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '\\[', right: '\\]', display: true }, { left: '\\(', right: '\\)', display: false }], throwOnError: false }); } catch (x) { /* текстом */ }
      }
    }
  }
  $('#bldList').addEventListener('click', e => {
    const c = e.target.closest('[data-copy]');
    if (c) {
      try { navigator.clipboard.writeText(c.dataset.copy).then(() => toast('Номер ' + c.dataset.copy + ' скопирован')).catch(() => {}); } catch (x) { /* без буфера */ }
      return;
    }
    const m = e.target.closest('[data-more]');
    if (m) { bldMore(m.dataset.more); return; }
    const b = e.target.closest('[data-add]');
    if (!b) return;
    const id = b.dataset.add;
    const i = BLD.d.tasks.findIndex(t => t.id === id);
    if (i >= 0) { BLD.d.tasks.splice(i, 1); bldSave(); renderBldDraft(); renderBldList(); return; }
    bldAdd([BLD.res.tasks.find(x => x.id === id)]);
  });
  $('#bldPages').addEventListener('click', e => {
    const b = e.target.closest('[data-page]');
    if (b && !b.disabled) { BLD.page = +b.dataset.page; bldSearch(true); window.scrollTo({ top: 0 }); }
  });
  $('#bldDraft').addEventListener('input', e => {
    if (e.target.id === 'bdTitle') { BLD.d.title = e.target.value; bldSave(); }
    if (e.target.id === 'bdDue') { BLD.d.due = e.target.value; bldSave(); }
  });
  $('#bldDraft').addEventListener('change', e => {
    if (e.target.id === 'bdClass') { BLD.d.class_id = e.target.value; BLD.d.id = null; BLD.d.students = []; bldSave(); renderBldDraft(); loadBldAsg(); }
    if (e.target.name === 'bdTo') { BLD.d.to = e.target.value; bldSave(); renderBldDraft(); }
    if (e.target.dataset.who) {
      const id = +e.target.dataset.who, l = BLD.d.students = (BLD.d.students || []).filter(x => x !== id);
      if (e.target.checked) l.push(id);
      bldSave(); renderBldDraft();
    }
    if (e.target.id === 'bdLoad') {
      const a = BLD.asg.find(x => String(x.id) === e.target.value);
      if (!a) { Object.assign(BLD.d, { id: null, title: '', due: '', tasks: [] }); }
      else {
        Object.assign(BLD.d, { id: a.id, title: a.title, kind: a.kind || 'self', due: a.due ? new Date(a.due * 1000).toISOString().slice(0, 10) : '',
          tasks: a.tasks.filter(t => !t.missing).map(t => ({ id: t.id, n: t.n, c: t.c, cname: t.cname || '', r: t.r, snip: t.snip })) });
      }
      bldSave(); renderBldDraft(); if (BLD.res) renderBldList();
    }
  });
  $('#bldDraft').addEventListener('click', async e => {
    const D = BLD.d;
    const mv = e.target.closest('[data-mv]');
    if (mv) {
      const [i, dir] = mv.dataset.mv.split(':').map(Number), j = i + dir;
      if (j >= 0 && j < D.tasks.length) { [D.tasks[i], D.tasks[j]] = [D.tasks[j], D.tasks[i]]; bldSave(); renderBldDraft(); }
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) { D.tasks.splice(+del.dataset.del, 1); bldSave(); renderBldDraft(); if (BLD.res) renderBldList(); return; }
    const so = e.target.closest('[data-sortd]');
    if (so) {
      const k = so.dataset.sortd;
      if (k === 'rank') D.tasks.sort((a, b) => (a.r || 3) - (b.r || 3) || a.n - b.n);
      if (k === 'num') D.tasks.sort((a, b) => a.n - b.n || (a.r || 3) - (b.r || 3));
      if (k === 'shuffle') for (let i = D.tasks.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [D.tasks[i], D.tasks[j]] = [D.tasks[j], D.tasks[i]]; }
      if (k === 'clear' && confirm('Убрать все задания из черновика?')) D.tasks = [];
      bldSave(); renderBldDraft(); if (BLD.res) renderBldList();
      return;
    }
    if (e.target.closest('#bdSend')) {
      if (bldSending) return;
      if (!D.title.trim()) { toast('Введите название подборки'); $('#bdTitle').focus(); return; }
      const prevKind = D.id && ((BLD.asg || []).find(x => x.id === D.id) || {}).kind;
      if (!kindChangeOk(prevKind, D.kind || 'self')) return;
      const sent = JSON.stringify(D), snapshot = JSON.parse(sent);
      bldSending = true;
      renderBldDraft();
      try {
        const pers = !D.id && D.to === 'some';
        const r = await api('assignment/save', { id: D.id, class_id: +D.class_id, title: D.title, kind: D.kind || 'self', grading: grades(),
          due: D.due ? new Date(D.due + 'T23:59:00').getTime() / 1000 : null, tasks: D.tasks.map(t => t.id),
          students: pers ? D.students : null });
        const cls = (BLD.cat.classes.find(c => String(c.id) === String(snapshot.class_id)) || {}).name || '';
        toast(snapshot.id ? 'Подборка сохранена' + keptNote(r) : pers ? `Персональная подборка отправлена: ${snapshot.students.length} ${plural(snapshot.students.length, 'ученику', 'ученикам', 'ученикам')}` : `Подборка отправлена классу ${cls}`);
        if (BLD.d === D && JSON.stringify(D) === sent)
          BLD.d = { class_id: snapshot.class_id, id: null, title: '', due: '', tasks: [], to: snapshot.to, kind: snapshot.kind, students: [] };
        bldSave(); renderBldDraft(); loadBldAsg(); if (BLD.res) renderBldList();
      } catch (err) { if (err.status !== 401) toast(err.message); }
      finally { bldSending = false; renderBldDraft(); }
    }
  });


  // ------------------------------------------------------------ прогресс курса ЕГЭ
  const CP = { d: null, open: null, detail: {} };
  const CP_SETS = ['warm', 'base', 'exam', 'hard', 'test'];
  const pctColor = p => p >= 75 ? 'var(--good)' : p >= 40 ? 'var(--mid)' : p > 0 ? 'var(--weak)' : 'var(--muted)';
  async function learningApi(path, body) {
    const teacher = ME.id;
    const result = await api(path, body);
    if (teacher !== ME.id) throw Object.assign(new Error('Аккаунт изменился'), { status: 401 });
    return result;
  }
  async function loadCourseProgress() {
    try { CP.d = await learningApi('course/progress'); } catch (err) { if (err.status !== 401) $('#cpBody').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    CP.detail = {};
    renderCourseProgress();
  }
  function cpBar(done, total, bad) {
    const w = total ? done / total * 100 : 0, wb = total ? (bad || 0) / total * 100 : 0;
    return `<span class="cp-bar" title="решено ${done} из ${total}${bad ? `, с ошибкой ${bad}` : ''}"><i style="width:${w}%"></i><u style="left:${w}%;width:${wb}%"></u></span>`;
  }
  function renderCourseProgress() {
    const d = CP.d, q = ($('#cpFind').value || '').trim().toLowerCase();
    if (!d.lessons.length) { $('#cpBody').innerHTML = '<p class="adm-empty">В курсе пока нет уроков с презентацией (папка course/).</p>'; return; }
    const S = d.students.filter(s => !q || s.name.toLowerCase().includes(q));
    const week = Date.now() / 1000 - 7 * 86400;
    const avg = d.students.length ? Math.round(d.students.reduce((a, s) => a + s.pct, 0) / d.students.length) : 0;
    const finished = d.students.filter(s => d.lessons.every(L => { const t = s.lessons[L.n].sets.test; return t && t.total && t.done === t.total; })).length;
    const card = (k, v, sub, color) => `<div class="adm-card"><div class="k">${k}</div><div class="v"${color ? ` style="color:${color}"` : ''}>${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
    const heads = d.lessons.map(L => `<th class="cp-l">№${L.n}: презентация</th>${CP_SETS.map(k => `<th class="num">${esc(d.set_names[k])}</th>`).join('')}`).join('');
    const rows = S.map(s => {
      const cells = d.lessons.map(L => {
        const x = s.lessons[L.n];
        return `<td class="cp-l">${cpBar(x.seen, x.slides)} <small>${x.seen}/${x.slides}</small></td>` + CP_SETS.map(k => {
          const v = x.sets[k] || { done: 0, bad: 0, total: 0 };
          return `<td class="num"><b style="color:${pctColor(v.total ? v.done / v.total * 100 : 0)}">${v.done}</b><small>/${v.total}</small>${v.bad ? `<em class="cp-bad" title="с ошибкой">${v.bad}</em>` : ''}</td>`;
        }).join('');
      }).join('');
      const last = Math.max(s.last_task || 0, 0);
      return `<tr class="cp-row${CP.open === s.id ? ' on' : ''}" data-cp="${s.id}"><td class="name">${esc(s.name)}<small>${esc(s.class || 'без класса')} · ${esc(s.teacher)}</small></td>
        <td class="muted">${s.opened ? fmtDate(s.opened) : ''}</td>${cells}
        <td class="num"><b class="cp-pct" style="color:${pctColor(s.pct)}">${s.pct}%</b></td>
        <td class="muted">${last ? fmtWhen(last) : '—'}</td></tr>
        ${CP.open === s.id ? `<tr class="cp-detail"><td colspan="${4 + d.lessons.length * 6}">${cpDetailHtml(s.id)}</td></tr>` : ''}`;
    }).join('');
    $('#cpBody').innerHTML = `<div class="adm-cards">
        ${card('В курсе', d.students.length, 'учеников открыли курс паролем')}
        ${card('Средний прогресс', avg + '%', 'презентации + подборки', pctColor(avg))}
        ${card('Прошли контрольную', finished, 'решили все 20 заданий контрольной')}
        ${card('Занимались за неделю', d.students.filter(s => (s.last_task || 0) >= week).length, 'решали задания из подборок курса')}
      </div>
      <div class="adm-table-wrap" style="margin-top:12px"><table class="adm-table cp-table"><thead><tr><th>Ученик</th><th>Открыл курс</th>${heads}<th class="num">Итог</th><th>Последнее решение</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="${4 + d.lessons.length * 6}" class="adm-empty">${d.students.length ? 'Никого не найдено' : 'Курс пока никто не открыл.'}</td></tr>`}</tbody></table></div>`;
  }
  function cpDetailHtml(sid) {
    const x = CP.detail[sid];
    if (!x) return '<p class="adm-hint">Загружаю…</p>';
    return CP.d.lessons.map(L => {
      const l = x.lessons[L.n];
      return `<div class="cp-lesson"><b>Урок №${L.n}</b> <span class="adm-hint">презентация: ${l.seen} из ${l.slides} слайдов</span>
        <div class="cp-sets">${CP_SETS.map(k => {
          const v = l.sets[k];
          if (!v) return '';
          return `<div class="cp-set"><div class="cp-set-h"><b>${esc(CP.d.set_names[k])}</b> <span>${v.done}/${v.total}${v.bad ? ` · <em class="cp-bad">${v.bad} с ошибкой</em>` : ''}</span></div>
            <div class="cp-sqs">${(v.tasks || []).map((t, i) => `<button type="button" class="cp-sq ${t.st}" data-task="${esc(t.id)}" title="${i + 1}. ${esc(t.snip)}">${i + 1}</button>`).join('')}</div></div>`;
        }).join('')}</div></div>`;
    }).join('');
  }
  $('#cpBody').addEventListener('click', async e => {
    if (e.target.closest('[data-task]')) return;            // клик по квадратику открывает задание
    const r = e.target.closest('[data-cp]');
    if (!r) return;
    const id = +r.dataset.cp;
    CP.open = CP.open === id ? null : id;
    renderCourseProgress();
    if (CP.open && !CP.detail[id]) {
      try { CP.detail[id] = (await learningApi('course/progress?id=' + id)).students[0]; } catch (err) { if (err.status !== 401) toast(err.message); return; }
      if (CP.open === id) renderCourseProgress();
    }
  });
  $('#cpFind').addEventListener('input', () => { if (CP.d) renderCourseProgress(); });
  $('#cpReload').addEventListener('click', loadCourseProgress);

  // ------------------------------------------------------------ подарки и монеты: подарить ученику, классу или всем
  let GFA = null;
  let giftPick = null;                    // ученик, открытый из «Экономики»: показать его кошелёк, подарки и историю
  async function loadGifts() {
    try { GFA = await api('gifts'); } catch (err) { if (err.status !== 401) $('#giftRecent').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    const to = $('#giftTo').value, kind = $('#giftKind').value;
    $('#giftTo').innerHTML = `<option value="all">Все мои ученики (${GFA.students.length})</option>`
      + (GFA.classes.length ? `<optgroup label="Класс">${GFA.classes.map(c => `<option value="c:${c.id}">${esc(c.name)}</option>`).join('')}</optgroup>` : '')
      + `<optgroup label="Ученик">${GFA.students.map(s => `<option value="s:${s.id}">${esc(s.name)}${s.class ? ' · ' + esc(s.class) : ''}</option>`).join('')}</optgroup>`;
    $('#giftKind').innerHTML = '<option value="">— без подарка —</option><option value="random">🎲 Случайный — каждому свой</option>'
      + GFA.catalog.map(g => `<option value="${g.id}">${g.i} ${esc(g.t)} · ${g.price} ₿ · уникальных ${g.issued}/${GFA.cap}</option>`).join('');
    if (to) $('#giftTo').value = to;
    if (kind) $('#giftKind').value = kind;
    const picked = giftPick, owner = picked || $('#giftOwner').value;
    giftPick = null;
    $('#giftOwner').innerHTML = '<option value="">— выберите ученика —</option>'
      + GFA.students.map(s => `<option value="${s.id}">${esc(s.name)}${s.class ? ' · ' + esc(s.class) : ''}</option>`).join('');
    if (owner) {
      $('#giftOwner').value = owner;
      await loadOwnedGifts();
      if (picked) $('#giftOwner').closest('.adm-box').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    const E = GFA.econ, card = (k, v, sub, color) => `<div class="adm-card"><div class="k">${k}</div><div class="v"${color ? ` style="color:${color}"` : ''}>${v}</div><div class="s">${sub}</div></div>`;
    $('#giftEcon').innerHTML = card('Цены и заработок', `×${String(E.idx).replace('.', ',')} · ×${String(E.earn).replace('.', ',')}`,
        `термостат: среднее состояние (кошелёк + подарки) ${E.avg} ₿ при норме ${E.target} ₿ — подробно во вкладке «Экономика»`)
      + card('Банк рынка', E.bank + ' ₿', 'ваши начисления — из банка, снятое — в банк')
      + card('Монет у учеников', E.total, `у ${E.active} ${pluralRu(E.active, 'активного', 'активных', 'активных')} за 30 дней`)
      + card('Уникальных выпущено', GFA.uniq_total, `тираж — ${GFA.cap} на каждый вид подарка`)
      + card('За труд', '1 ₿ / ' + GFA.coin_xp + ' XP', `и подарок за каждые ${GFA.work_every} решённых`)
      + card('Случайный подарок', GFA.box.now + ' ₿', GFA.box.set ? 'цену задал главный учитель' : `${GFA.box.default} ₿ × индекс цен`);
    renderGiftBox();
    $('#giftRecent').innerHTML = GFA.recent.length
      ? `<div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Когда</th><th>Кому</th><th>Подарок</th><th>Подпись</th></tr></thead><tbody>${GFA.recent.map(r =>
          `<tr><td class="muted">${fmtWhen(r.ts)}</td><td>${esc(r.name)}</td><td>${r.i} ${esc(r.t)}${r.uniq ? ` <b>#${r.uniq.n}</b> <span class="muted">✨ ${esc(r.uniq.rar.t)} · ${esc(r.uniq.props.map(p => p.t).join(', '))}</span>` : ''}</td>
            <td class="muted">${esc(r.note || '—')}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="adm-empty">Вы ещё ничего не дарили.</p>';
  }
  /** Цена «🎲 Случайного подарка» на весь сайт — только главному учителю. */
  function renderGiftBox() {
    const B = GFA.box, f = $('#giftBoxForm');
    f.hidden = !GFA.is_main;
    if (!GFA.is_main) return;
    $('#giftBoxNote').innerHTML = `Сейчас ученики платят <b>${B.now} ₿</b> — ${B.set ? 'эту цену задали вы, индекс цен на неё не влияет'
      : `стандартная цена ${B.default} ₿ × индекс цен термостата`}. Выпадающий подарок в среднем стоит около ${String(B.value).replace('.', ',')} ₿
      (дорогие выпадают реже): цена ниже — «🎲» выгоднее покупки, выше — дороже. От ${B.min} до ${B.max} ₿.`;
    if (document.activeElement !== $('#giftBoxPrice')) $('#giftBoxPrice').value = B.set || B.now;
    $('#giftBoxReset').disabled = !B.set;
    $('#giftBoxMsg').textContent = '';
    const H = B.hw, pc = v => String(v).replace('.', ',');
    $('#hwBoxNote').innerHTML = `🎃 Лимитки Хеллоуина (${H.names.map(esc).join(', ')}) ${H.on ? 'сейчас продаются' : 'сейчас не продаются'} по ${H.price} ₿.
      Пока идёт ивент, каждая выпадает в «🎲» с шансом <b>${pc(H.chance)} %</b>${H.set ? ' (задали вы)' : ' (по умолчанию)'} — это в среднем
      Модельная прибавка к ценности содержимого — ${pc(H.ev)} ₿ на коробку. Сумму быстрой продажи определяет рынок. По умолчанию ${pc(H.default)} %: лимитка из «🎲» обходится примерно как в магазине.
      При 1 % «🎲» выгоднее магазина в разы и тираж уйдёт через него. В ленте «🎲» лимитки пролетают часто при любом шансе; ученикам шанс не показывается.`;
    if (document.activeElement !== $('#hwBoxChance')) $('#hwBoxChance').value = H.chance;
    $('#hwBoxReset').disabled = !H.set;
  }
  async function saveGiftBox(body) {
    $('#giftBoxMsg').textContent = '';
    try {
      const r = await api('gifts/box', body);
      toast(r.set ? `Случайный подарок теперь стоит ${r.now} ₿` : `Цена снова стандартная: ${r.now} ₿`);
      loadGifts();
    } catch (err) { if (err.status !== 401) $('#giftBoxMsg').textContent = err.message; }
  }
  $('#giftBoxForm').addEventListener('submit', e => {
    e.preventDefault();
    if (document.activeElement === $('#hwBoxChance')) { $('#hwBoxSave').click(); return; }   // Enter в поле шанса — шанс, не цена
    saveGiftBox({ price: Number($('#giftBoxPrice').value) });
  });
  $('#giftBoxReset').addEventListener('click', () => saveGiftBox({ reset: true }));
  async function saveHwChance(body) {
    $('#giftBoxMsg').textContent = '';
    try {
      const r = await api('gifts/box', body);
      toast(`🎃 Шанс каждой лимитки в «🎲» — ${String(r.hw_chance).replace('.', ',')} %`);
      loadGifts();
    } catch (err) { if (err.status !== 401) $('#giftBoxMsg').textContent = err.message; }
  }
  $('#hwBoxSave').addEventListener('click', () => saveHwChance({ hw_chance: Number(String($('#hwBoxChance').value).replace(',', '.')) }));
  $('#hwBoxReset').addEventListener('click', () => saveHwChance({ hw_chance: 0, reset: true }));
  // ------------------------------------------------------------ экономика: обзор, журнал изменений, кошелёк ученика
  const ECO_KIND = { mcko: '📋 Награда за МЦКО', gift: '🎁 Покупка', upgrade: '✨ Улучшение', sell: '💰 Продажа', grant: '➕ Начислил учитель', take: '➖ Снял учитель',
    teacher_gift: '🎁 Подарок от учителя', work: '🏅 Подарок за труд', removed: '🗑 Удалён учителем',
    mbuy: '🏪 Купил на рынке', msell: '🏪 Продал на рынке', bid: '🔨 Ставка на торгах', bidback: '↩ Ставку вернули', stipend: '🎓 Стипендия из банка', storage: '📦 Плата за хранение', class: '🏆 Битва классов', rating_prize: '🏆 Приз за место в рейтинге' };
  const ecoGift = g => g ? `${g.i} ${esc(g.t)}${g.uniq ? ` <b>#${g.uniq.n}</b> <span class="eco-rar r-${g.uniq.rar.k}">${esc(g.uniq.rar.t)}</span>` : ''}` : '';
  /** Что произошло — одной строкой: событие, подарок, кому, причина. */
  function ecoWhat(e) {
    const g = ecoGift(e.gift);
    const tail = e.kind === 'gift' ? (e.to ? ` → в подарок: ${esc(e.to)}` : ' — себе')
      : e.kind === 'mbuy' ? ` у ${esc(e.to || '')}` : e.kind === 'msell' ? ` → ${esc(e.to || '')}` : '';
    return `<span class="eco-kind">${ECO_KIND[e.kind] || esc(e.kind)}</span> ${g}${tail}${e.note ? ` <span class="muted">«${esc(e.note)}»</span>` : ''}`;
  }
  const ecoDelta = d => d ? `<b class="${d > 0 ? 'eco-plus' : 'eco-minus'}">${d > 0 ? '+' : '−'}${Math.abs(d)} ₿</b>` : '<span class="muted">—</span>';
  function ecoFeedHtml(list, withName) {
    if (!list.length) return '<p class="adm-empty">Пока ничего не происходило.</p>';
    return `<div class="adm-table-wrap"><table class="adm-table eco-feed"><thead><tr><th>Когда</th>${withName ? '<th>Ученик</th>' : ''}<th>Что произошло</th><th class="num">₿</th></tr></thead>
      <tbody>${list.map(e => `<tr data-kind="${e.kind}"><td class="muted">${fmtWhen(e.ts)}</td>
        ${withName ? `<td><button type="button" class="link-btn eco-name" data-eco-sid="${e.sid}">${esc(e.name)}</button></td>` : ''}
        <td>${ecoWhat(e)}</td><td class="num">${ecoDelta(e.delta)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  /** Откуда пришли и куда ушли монеты: строки со значением и долей (полоска одного цвета). */
  function ecoFlowHtml(title, rows, week) {
    const sum = rows.reduce((a, r) => a + r[1], 0) || 1;
    return `<div class="adm-box eco-flow"><h3 class="adm-h3">${title}</h3><table class="eco-flow-t">${rows.map(([lbl, v, wk, hint]) => `<tr title="${esc(hint || '')}">
        <td>${lbl}</td><td class="num"><b>${v}</b> ₿</td>
        <td class="eco-bar"><i style="width:${Math.round(v / sum * 100)}%"></i></td><td class="num muted">${Math.round(v / sum * 100)}%</td>
        <td class="num muted">${wk == null ? '' : `${wk ? (wk > 0 ? '+' : '') + wk : 0} за 7 дн.`}</td></tr>`).join('')}</table></div>`;
  }
  // ------------------------------------------------------------ графики экономики: SVG по дням, подсказка при наведении, таблица
  const CH = { W: 560, H: 190, l: 40, r: 10, t: 10, b: 24 };
  const CHARTS = {};                                  // id графика → { n, tip(i) → [[ключ, подпись, значение]], line? }
  const ddmm = d => d.slice(8, 10) + '.' + d.slice(5, 7);
  const kfmt = v => (v < 0 ? '−' : '') + (Math.abs(v) >= 1000 ? String(Math.round(Math.abs(v) / 100) / 10).replace('.', ',') + 'к' : String(Math.round(Math.abs(v))));
  const niceMax = v => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)), m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };
  /** Столбик: основание — квадратное, конец закруглён на 4px (вверх или вниз от нуля). */
  function barPath(x, y0, y1, w, round = true) {
    const h = Math.abs(y1 - y0), r = round ? Math.min(4, h, w / 2) : 0;
    if (h < 0.5) return '';
    const up = y1 < y0, k = up ? 1 : -1;
    return `M${x},${y0}V${y1 + k * r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + k * r}V${y0}Z`;
  }
  const xAxis = (n, band, days) => days.map((d, i) => (i % 5 === (n - 1) % 5 ? `<text class="ch-ax" x="${CH.l + band * (i + 0.5)}" y="${CH.H - 6}" text-anchor="middle">${ddmm(d)}</text>` : '')).join('');
  const yTick = (y, v) => `<line class="ch-gl" x1="${CH.l}" x2="${CH.W - CH.r}" y1="${y}" y2="${y}"/><text class="ch-ax" x="${CH.l - 6}" y="${y + 4}" text-anchor="end">${kfmt(v)}</text>`;
  function chartBox(id, title, sub, body, legend) {
    return `<div class="adm-box ch-box"><h3 class="adm-h3">${title}</h3>${sub ? `<p class="ch-sub">${sub}</p>` : ''}
      ${legend ? `<div class="ch-legend">${legend}</div>` : ''}<div class="ch-wrap" data-ch="${id}">${body}<div class="ch-tip" hidden></div></div></div>`;
  }
  const keyHtml = (cls, t, kind = 'rect') => `<span><i class="ch-key ${kind} ${cls}"></i>${t}</span>`;
  /** Столбики по дням: series — [{key, cls, label, sign}] (sign −1 — вниз от нуля), stack — друг на друге. */
  function colsChart(id, rows, series, tipRows) {
    const n = rows.length, band = (CH.W - CH.l - CH.r) / n, bw = Math.min(24, band - 3);
    const up = niceMax(Math.max(0, ...rows.map(r => series.filter(s => s.sign > 0).reduce((a, s) => a + r[s.key], 0))));
    const dn = series.some(s => s.sign < 0) ? niceMax(Math.max(0, ...rows.map(r => series.filter(s => s.sign < 0).reduce((a, s) => a + r[s.key], 0)))) : 0;
    const ph = CH.H - CH.t - CH.b, y0 = CH.t + ph * up / (up + dn), py = v => y0 - v * ph / (up + dn);
    let marks = '';
    rows.forEach((r, i) => {
      const x = CH.l + band * i + (band - bw) / 2;
      for (const sign of [1, -1]) {
        const ss = series.filter(s => s.sign === sign && r[s.key] > 0);
        let acc = 0;
        ss.forEach((s, j) => {                         // друг на друге; между сегментами — 2px фона, закруглён только конец
          const a = py(sign * acc), b = py(sign * (acc + r[s.key])), last = j === ss.length - 1;
          const gap = j ? 2 * -sign : 0;
          marks += `<path class="ch-bar ${s.cls}" data-i="${i}" d="${barPath(x, a - gap, b, bw, last)}"/>`;
          acc += r[s.key];
        });
      }
    });
    const hits = rows.map((r, i) => `<rect class="ch-hit" data-i="${i}" x="${CH.l + band * i}" y="${CH.t}" width="${band}" height="${ph}"/>`).join('');
    CHARTS[id] = { n, tip: tipRows };
    return `<svg class="ch" viewBox="0 0 ${CH.W} ${CH.H}" role="img" aria-label="график">${yTick(py(up), up)}${dn ? yTick(py(-dn), -dn) : ''}
      <line class="ch-base" x1="${CH.l}" x2="${CH.W - CH.r}" y1="${y0}" y2="${y0}"/>${marks}${xAxis(n, band, rows.map(r => r.d))}${hits}</svg>`;
  }
  /** Линия по дням (одна величина): заливка 10%, точка и подпись на конце, перекрестие при наведении. */
  function lineChart(id, rows, key, cls, tipRows, opt = {}) {
    const n = rows.length, band = (CH.W - CH.l - CH.r) / n;
    const vals = rows.map(r => r[key]), lo = opt.min != null ? opt.min : 0;
    const hi = Math.max(opt.max || lo + 1, niceMax(Math.max(...vals) - lo) + lo);
    const ph = CH.H - CH.t - CH.b, px = i => CH.l + band * (i + 0.5), py = v => CH.t + ph * (1 - (v - lo) / (hi - lo));
    const pts = vals.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`);
    const path = opt.step ? vals.map((v, i) => `${i ? 'H' + px(i).toFixed(1) + 'V' : 'M' + px(i).toFixed(1) + ','}${py(v).toFixed(1)}`).join('') : 'M' + pts.join('L');
    const area = `${path}V${py(lo)}H${px(0)}Z`;
    const last = vals.length - 1;
    const hits = rows.map((r, i) => `<rect class="ch-hit" data-i="${i}" x="${CH.l + band * i}" y="${CH.t}" width="${band}" height="${ph}"/>`).join('');
    CHARTS[id] = { n, tip: tipRows, line: true };
    return `<svg class="ch" viewBox="0 0 ${CH.W} ${CH.H}" role="img" aria-label="график">${yTick(py(hi), hi)}${yTick(py(lo), lo)}
      <path class="ch-area ${cls}" d="${area}"/><path class="ch-line ${cls}" d="${path}"/>
      <circle class="ch-dot ${cls}" cx="${px(last)}" cy="${py(vals[last])}" r="4"/>
      <text class="ch-end" x="${px(last) - 8}" y="${py(vals[last]) - 9}" text-anchor="end">${opt.fmt ? opt.fmt(vals[last]) : kfmt(vals[last])}</text>
      <line class="ch-x off" x1="0" x2="0" y1="${CH.t}" y2="${CH.t + ph}"/>${xAxis(n, band, rows.map(r => r.d))}${hits}</svg>`;
  }
  /** Подсказка: значение — крупно, подпись — вторым; ключ — короткая черта цвета ряда. */
  function chartHover(e) {
    const wrap = e.target.closest('[data-ch]');
    const spec = wrap && CHARTS[wrap.dataset.ch];
    if (!spec) return;
    const svg = wrap.querySelector('svg'), tip = wrap.querySelector('.ch-tip'), D = spec.dims || CH;
    const box = svg.getBoundingClientRect();
    const xs = (e.clientX - box.left) / box.width * D.W;
    const band = (D.W - D.l - D.r) / spec.n, i = Math.floor((xs - D.l) / band);
    if (e.type === 'pointerleave' || i < 0 || i >= spec.n) {
      tip.hidden = true;
      wrap.querySelectorAll('.hot').forEach(x => x.classList.remove('hot'));
      const cx = wrap.querySelector('.ch-x');
      if (cx) cx.classList.add('off');
      return;
    }
    wrap.querySelectorAll('.hot').forEach(x => x.classList.remove('hot'));
    wrap.querySelectorAll(`.ch-bar[data-i="${i}"]`).forEach(x => x.classList.add('hot'));
    const cx = wrap.querySelector('.ch-x');
    if (cx) { const x = D.l + band * (i + 0.5); cx.setAttribute('x1', x); cx.setAttribute('x2', x); cx.classList.remove('off'); }
    const [head, rows] = spec.tip(i);
    tip.replaceChildren();
    const h = document.createElement('div'); h.className = 'ch-tip-h'; h.textContent = head; tip.append(h);
    for (const [cls, label, val] of rows) {
      const r = document.createElement('div'); r.className = 'ch-tip-r';
      const k = document.createElement('i'); k.className = 'ch-key line ' + (cls || 'none');
      const b = document.createElement('b'); b.textContent = val;
      const t = document.createElement('span'); t.textContent = label;
      r.append(k, b, t); tip.append(r);
    }
    tip.hidden = false;
    const wb = wrap.getBoundingClientRect(), left = e.clientX - wb.left;
    tip.style.left = Math.min(Math.max(0, left + 14), wb.width - tip.offsetWidth) + 'px';
    tip.style.top = '6px';
    if (left + 14 + tip.offsetWidth > wb.width) tip.style.left = Math.max(0, left - tip.offsetWidth - 14) + 'px';
  }
  /** Все графики «Экономики»: приход и расход, на руках, подарки, курс и индекс цен — и таблица по дням. */
  function econChartsHtml(C) {
    const D = C.days, day = i => { const d = D[i].d; return `${ddmm(d)}.${d.slice(0, 4)}`; };
    const sgn = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v);
    const flow = colsChart('flow', D, [{ key: 'in', cls: 'c1', sign: 1 }, { key: 'out', cls: 'c2', sign: -1 }],
      i => [day(i), [['c1', 'пришло', '+' + D[i].in + ' ₿'], ['c2', 'ушло', '−' + D[i].out + ' ₿'], ['', 'за день', sgn(D[i].in - D[i].out) + ' ₿']]]);
    const bal = lineChart('bal', D, 'balance', 'c1', i => [day(i), [['c1', 'на руках к концу дня', D[i].balance + ' ₿']]]);
    const gifts = colsChart('gifts', D, [{ key: 'n_gift', cls: 'c1', sign: 1 }, { key: 'n_upgrade', cls: 'c2', sign: 1 }, { key: 'n_market', cls: 'c3', sign: 1 }],
      i => [day(i), [['c1', 'куплено', D[i].n_gift], ['c2', 'улучшено', D[i].n_upgrade], ['c3', 'сделок на рынке', D[i].n_market]]]);
    const rate = lineChart('rate', D, 'rate', 'c1', i => [day(i), [['c1', 'XP за 1 ₿ (самый дорогой за день)', D[i].rate]]], { min: 10, max: 20, step: true, fmt: v => v + ' XP' });
    const table = `<details class="ch-table"><summary>Таблица по дням</summary><div class="adm-table-wrap"><table class="adm-table">
      <thead><tr><th>День</th><th class="num">Пришло</th><th class="num">Ушло</th><th class="num">На руках</th><th class="num">Куплено</th><th class="num">Улучшено</th><th class="num">Рынок</th><th class="num">Курс</th></tr></thead>
      <tbody>${D.slice().reverse().map(x => `<tr><td>${ddmm(x.d)}</td><td class="num">+${x.in}</td><td class="num">−${x.out}</td><td class="num">${x.balance}</td>
        <td class="num">${x.n_gift}</td><td class="num">${x.n_upgrade}</td><td class="num">${x.n_market}</td><td class="num">${x.rate}</td></tr>`).join('')}</tbody></table></div></details>`;
    return `<div class="ch-grid">
      ${chartBox('flow', 'Пришло и ушло по дням', 'Пришло — за опыт, бонусы за задания и варианты, начисления, призы за рейтинги, стипендии и продажи; ушло — покупки, улучшения, снятия, плата за хранение и штрафы', flow,
        keyHtml('c1', 'пришло') + keyHtml('c2', 'ушло'))}
      ${chartBox('bal', 'Монет на руках', 'Сумма кошельков ваших учеников к концу каждого дня', bal)}
      ${chartBox('gifts', 'Подарки по дням', 'Сколько куплено в магазине, улучшено до уникальных и продано на рынке', gifts,
        keyHtml('c1', 'куплено') + keyHtml('c2', 'улучшено') + keyHtml('c3', 'рынок'))}
      ${chartBox('rate', 'Курс монеты', 'Сколько XP стоил 1 ₿: 10 — обычно, дороже — когда одновременно решает много учеников', rate)}
    </div>${table}`;
  }
  // ------------------------------------------------------------ рынок всего сайта: графики как в модели экономики
  const TR = { W: 560, H: 236, l: 44, r: 56, t: 22, b: 24 };
  let mktView = 'week';                               // по неделям (26) или по дням (30)
  const xfmt = v => String(Math.round(v * 100) / 100).replace('.', ',');
  const pctFmt = v => String(Math.round(v * 1000) / 10).replace('.', ',') + '%';
  const numFmt = v => (v == null ? '—' : Math.round(v).toLocaleString('ru-RU'));
  /** Линии по периодам (величины одной единицы): пропуск — разрыв линии; полоса нормы, события — пунктир с подписью
   *  (подписи не налезают друг на друга), лимитки — заливка; точка и подпись на конце каждой линии; перекрестие и подсказка. */
  function trendChart(id, rows, series, tip, opt = {}) {
    const n = rows.length, band = (TR.W - TR.l - TR.r) / n, ph = TR.H - TR.t - TR.b;
    const vals = series.flatMap(s => rows.map(r => r[s.key]).filter(v => v != null));
    let lo = opt.min != null ? Math.min(opt.min, ...vals.map(v => Math.floor(v * 10) / 10)) : 0;
    const top = Math.max(lo + (opt.span || 1), ...vals, opt.band ? opt.band[1] * 1.1 : 0);
    const hi = opt.hi && top <= opt.hi ? opt.hi : lo + niceMax(top - lo);
    const fmt = opt.fmt || kfmt;
    const px = i => TR.l + band * (i + 0.5), py = v => TR.t + ph * (1 - (v - lo) / (hi - lo));
    const at = d => { let k = -1; rows.forEach((r, i) => { if (r.d <= d) k = i; }); return k; };
    let g = '';
    for (const s of opt.spans || []) {                 // лимитки недели — заливкой
      const a = Math.max(0, at(s.a)), b = at(s.b);
      if (b < 0 || a >= n) continue;
      g += `<rect class="tr-span" x="${px(a) - band / 2}" y="${TR.t}" width="${band * (b - a + 1)}" height="${ph}"/>`;
      if (band * (b - a + 1) >= 64) g += `<text class="tr-evt" x="${px(a) - band / 2 + 3}" y="${TR.t + ph - 4}">${esc(s.t)}</text>`;  // узкая — только в подсказке
    }
    if (opt.band) g += `<rect class="tr-band" x="${TR.l}" y="${py(opt.band[1])}" width="${TR.W - TR.l - TR.r}" height="${py(opt.band[0]) - py(opt.band[1])}"/>
      <text class="tr-bandt" x="${TR.l + 6}" y="${py(opt.band[1]) - 4}">норма ${opt.band[0]}–${opt.band[1]}</text>`;
    for (const v of [lo, (lo + hi) / 2, hi]) g += `<line class="ch-gl" x1="${TR.l}" x2="${TR.W - TR.r}" y1="${py(v)}" y2="${py(v)}"/><text class="ch-ax" x="${TR.l - 6}" y="${py(v) + 4}" text-anchor="end">${fmt(v)}</text>`;
    let lastLbl = -1e9;                                // события: пунктир; подпись — если есть место после прошлой
    rows.forEach((r, i) => {
      if (!r.ev || !r.ev.length) return;
      g += `<line class="tr-ev" x1="${px(i)}" x2="${px(i)}" y1="${TR.t}" y2="${TR.t + ph}"/>`;
      if (px(i) - lastLbl >= 130 && px(i) < TR.W - TR.r - 40) {
        g += `<text class="tr-evt" x="${px(i) + 4}" y="${TR.t - 6}">${esc(r.ev[0].replace(/ \(.*\)$/, ''))}${r.ev.length > 1 ? ` +${r.ev.length - 1}` : ''}</text>`;
        lastLbl = px(i);
      }
    });
    const ends = [];
    for (const s of series) {
      let d = '', pen = false, last = -1;
      rows.forEach((r, i) => {
        const v = r[s.key];
        if (v == null) { pen = false; return; }
        const x = px(i).toFixed(1), y = py(v).toFixed(1);
        d += opt.step && pen ? `H${x}V${y}` : `${pen ? 'L' : 'M'}${x},${y}`;
        pen = true;
        last = i;
      });
      if (last < 0) continue;
      g += `<path class="ch-line ${s.cls}" d="${d}"/>`;
      ends.push({ s, i: last, y: py(rows[last][s.key]), v: rows[last][s.key] });
    }
    ends.sort((a, b) => a.y - b.y).forEach((e, k, arr) => { e.ly = k && e.y - arr[k - 1].ly < 13 ? arr[k - 1].ly + 13 : e.y; });
    const over = ends.length ? ends[ends.length - 1].ly - (TR.t + ph) : 0;   // подписи концов не уходят ниже графика
    if (over > 0) ends.forEach(e => { e.ly -= over; });
    for (const e of ends) g += `<circle class="ch-dot ${e.s.cls}" cx="${px(e.i)}" cy="${e.y}" r="4"/><text class="ch-end" x="${px(e.i) + 8}" y="${e.ly + 4}">${fmt(e.v)}</text>`;
    const step = Math.ceil(n / 6);
    g += rows.map((r, i) => ((n - 1 - i) % step === 0 ? `<text class="ch-ax" x="${px(i)}" y="${TR.H - 6}" text-anchor="middle">${ddmm(r.d)}</text>` : '')).join('');
    g += `<line class="ch-x off" x1="0" x2="0" y1="${TR.t}" y2="${TR.t + ph}"/>`;
    g += rows.map((r, i) => `<rect class="ch-hit" data-i="${i}" x="${TR.l + band * i}" y="${TR.t}" width="${band}" height="${ph}"/>`).join('');
    CHARTS[id] = { n, tip, line: true, dims: TR };
    return `<svg class="ch" viewBox="0 0 ${TR.W} ${TR.H}" role="img" aria-label="график">${g}</svg>`;
  }
  /** Рынок всего сайта — шесть графиков как в модели экономики и таблица по периодам. */
  function marketChartsHtml(M) {
    const R = M[mktView], wk = mktView === 'week', per = wk ? 'в неделю' : 'в день';
    const head = i => (wk ? `неделя ${ddmm(R[i].d)}–${ddmm(R[i].to)}` : `${ddmm(R[i].d)}.${R[i].d.slice(0, 4)}`);
    const inSpan = i => M.spans.filter(s => s.a <= (R[i].to || R[i].d) && s.b >= R[i].d).map(s => ['', s.t + ' недели', '▒']);
    const evRows = i => [...R[i].ev.map(t => ['', t, '⚑']), ...inSpan(i)];
    const x = v => '×' + xfmt(v);
    const charts = [
      ['m-wal', 'Кошелёк и состояние, ₿', `Сколько монет у активного ученика (решал что-то за 30 дней) и его состояние — кошелёк + подарки по цене продажи (с 2.7.1): его термостат сравнивает с нормой, полоса — норма ${M.band[0]}–${M.band[1]} ₿.`,
        [{ key: 'savg', cls: 'c2', t: 'состояние' }, { key: 'avg', cls: 'c1', t: 'кошелёк средний' }, { key: 'med', cls: 'c3', t: 'кошелёк медиана' }], numFmt, { band: M.band }],
      ['m-idx', 'Цены и заработок', 'Индекс цен — во сколько раз подарки дороже каталога; заработок — множитель монет за труд.',
        [{ key: 'idx', cls: 'c1', t: 'цены' }, { key: 'earn', cls: 'c2', t: 'заработок' }], x, { min: 0.5, span: 1 }],
      ['m-aff', 'Заданий на средний подарок', `Сколько заданий решить, чтобы купить подарок средней цены (${M.avg_gift} ₿ по каталогу) — то, что чувствует ученик.`,
        [{ key: 'afford', cls: 'c1', t: 'заданий' }], numFmt, {}],
      ['m-buy', `Покупок ${per}`, 'Подарки из магазина, сделки между учениками и улучшения — живость рынка.',
        [{ key: 'buys', cls: 'c1', t: 'в магазине' }, { key: 'deals', cls: 'c2', t: 'на рынке' }, { key: 'ups', cls: 'c3', t: 'улучшений' }], numFmt, {}],
      ['m-bank', 'Банк рынка, ₿', 'Приходят половина заработка учеников, комиссии рынка и с подарков, плата за хранение и снятое учителями; уходят доплаты при выкупе подарков, начисления учителей и стипендии.',
        [{ key: 'bank', cls: 'c1', t: 'в банке' }], numFmt, {}],
      ['m-fee', 'Комиссия рынка', 'Сколько процентов от цены сделки уходит в банк — растёт, когда у учеников много денег.',
        [{ key: 'fee', cls: 'c2', t: 'комиссия' }], pctFmt, { step: true, span: 0.2, hi: 0.25 }],
    ];
    const boxes = charts.map(([id, title, sub, series, fmt, opt]) => chartBox(id, title, sub,
      trendChart(id, R, series, i => [head(i), [...series.map(s => [s.cls, s.t, R[i][s.key] == null ? '—' : fmt(R[i][s.key])]), ...evRows(i)]],
        Object.assign({ fmt, spans: M.spans }, opt)),
      series.length > 1 ? series.map(s => keyHtml(s.cls, s.t, 'line')).join('') : '')).join('');
    const table = `<details class="ch-table"><summary>Таблица ${wk ? 'по неделям' : 'по дням'}</summary><div class="adm-table-wrap"><table class="adm-table">
      <thead><tr><th>${wk ? 'Неделя' : 'День'}</th><th class="num">Состояние: среднее · медиана</th><th class="num">Кошелёк: средний · медиана</th><th class="num">Цены</th><th class="num">Заработок</th>
        <th class="num">Заданий на подарок</th><th class="num">Покупок</th><th class="num">Сделок</th><th class="num">Комиссия</th><th class="num">Банк</th><th>События</th></tr></thead>
      <tbody>${R.slice().reverse().map(r => `<tr><td>${ddmm(r.d)}${wk ? '–' + ddmm(r.to) : ''}</td><td class="num">${r.savg == null ? '—' : `${numFmt(r.savg)} · ${numFmt(r.smed)}`}</td><td class="num">${numFmt(r.avg)} · ${numFmt(r.med)}</td>
        <td class="num">${r.idx == null ? '—' : x(r.idx)}</td><td class="num">${x(r.earn)}</td><td class="num">${numFmt(r.afford)}</td>
        <td class="num">${r.buys}</td><td class="num">${r.deals}</td><td class="num">${pctFmt(r.fee)}</td><td class="num">${numFmt(r.bank)}</td>
        <td class="muted">${esc(r.ev.join('; '))}</td></tr>`).join('')}</tbody></table></div></details>`;
    return `<div class="tr-view"><span class="cs-seg"><button type="button" class="${wk ? 'on' : ''}" data-mkview="week">По неделям · ${M.week.length}</button>
        <button type="button" class="${wk ? '' : 'on'}" data-mkview="day">По дням · ${M.day.length}</button></span>
        <span class="muted">Пунктир — события: раздачи учителей, плата за хранение, стипендии, пополнения банка, ручная настройка; заливка — лимитка недели.</span></div>
      <div class="ch-grid">${boxes}</div>${table}`;
  }
  /** Термостат экономики и банк рынка: рычаги сейчас и куда их тянет, лимитка; главному учителю — ручной режим и банк. */
  function thermoHtml(T) {
    const E = T.econ, G = T.goal, R = T.rules, L = T.limited, auto = E.mode === 'auto';
    const card = (k, v, sub) => `<div class="adm-card"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
    const toGoal = (now, goal, f) => (!auto || goal == null ? '' : Math.abs(goal - now) < 0.005 ? ' · у цели' : ` · тянет к ${f(goal)} ${goal > now ? '↗' : '↘'}`);
    const state = E.r > R.limited_r ? 'денег у учеников много' : E.r < R.stipend_r ? 'денег у учеников мало' : 'в норме';
    const S = T.bank.sums, inSum = (S.labor || 0) + (S.fee || 0) + (S.ops || 0) + (S.box || 0) + (S.storage || 0) + (S.take || 0), outSum = Math.abs((S.grant || 0) + (S.stipend || 0) + (S.class || 0) + (S.redeem || 0));
    const day = ts => new Date(ts * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
    const cards = card('Среднее состояние', `${E.avg} ₿`, `кошелёк + подарки; медиана ${E.med} ₿ при норме ${E.target} ₿ — ${state}. `
        + `Кошельки: средний ${E.w_avg} ₿, медиана ${E.w_med} ₿; подарков на ${numFmt(E.worth)} ₿; активных ${E.active}`)
      + card('Цены', '×' + xfmt(E.idx), `подарки, «🎲» и улучшение${toGoal(E.idx, G && G.idx, v => '×' + xfmt(Math.round(v * 100) / 100))}`)
      + card('Заработок', '×' + xfmt(E.earn), `монеты за опыт, задания и варианты${toGoal(E.earn, G && G.earn, v => '×' + xfmt(Math.round(v * 100) / 100))}`)
      + card('Комиссия рынка', pctFmt(E.fee), `с каждой сделки — в банк${toGoal(E.fee, G && G.fee, pctFmt)}; с покупок и улучшений — ${pctFmt(E.op_fee)}, с продаж сразу — 10%`)
      + card('Плата за хранение', E.tax ? pctFmt(E.tax) + ' в неделю' : 'нет', `с суммы больше ${E.tax_from} ₿ — в банк, по понедельникам`)
      + card('Банк рынка', `${numFmt(E.bank)} ₿`, `пришло ${numFmt(inSum)} ₿ (от заработка ${numFmt(S.labor || 0)}, рынок ${numFmt(S.fee || 0)}, с подарков ${numFmt(S.ops || 0)}, 🎲 ${numFmt(S.box || 0)}, хранение ${numFmt(S.storage || 0)}), ушло ${numFmt(outSum)} ₿`)
      + card('Лимитка недели', L ? `${L.i} ${esc(L.t)}` : '—', L ? `${L.price} ₿ · осталось ${L.left} из ${L.cap} · до ${day(L.stop)}`
        : `выйдет, когда среднее состояние больше ${xfmt(R.limited_r)} нормы, или запустите сами`);
    const how = `<p class="fm-note">${auto ? '🌡 <b>Авто.</b>' : '✋ <b>Ручной режим</b> — рычаги стоят, как вы их поставили. В авто:'}
      раз в сутки термостат сравнивает среднее состояние активных учеников (кошелёк + подарки по цене продажи: подарок продаётся
      почти за цену — почти деньги; медиана тоже в счёт) с нормой и сдвигает рычаги на ${Math.round(R.step * 100)}% пути к цели
      (за неделю — примерно наполовину): копят — цены (×${xfmt(R.idx[0])}…${xfmt(R.idx[1])}) и комиссия (${pctFmt(R.fee[0])}…${pctFmt(R.fee[1])}) растут,
      заработок (×${xfmt(R.earn[0])}…${xfmt(R.earn[1])}) падает; тратят — наоборот. С покупок, лимиток и улучшений — четверть
      комиссии рынка, не больше 5% (с дешёвых — 0): цены от этого не выше, часть потраченного уходит в банк, а не сгорает; для «🎲» в банк также идёт комиссия; с продажи
      сразу — 10% (ученику — 90% цены, за которую подарок достался, но не дороже нынешней). Раз в неделю: плата за хранение ${pctFmt(R.tax)} с суммы больше
      ${xfmt(R.tax_from)} нормы — в банк; когда денег мало (меньше ${xfmt(R.stipend_r)} нормы) — стипендия из банка, до ${R.stipend_max} ₿ решившим
      ${R.stipend_tasks}+ заданий за неделю; когда много — лимитированный подарок недели (${R.limited_cap} штук). Банк получает ${Math.round(R.labor * 100)}%
      от заработка учеников трудом (у учеников ничего не списывается). Ваши начисления ученикам — из банка, снятое — в банк.
      Прошлые начисления смена рычагов не трогает. Ученики комиссий и процентов не видят — только итоговые суммы.</p>`;
    const ctl = !T.is_main ? '<p class="fm-note">Рычаги, норму и банк меняет главный учитель.</p>' : `
      <form class="th-form" id="thermoForm">
        <label>Режим<select class="inp" id="thMode"><option value="auto"${auto ? ' selected' : ''}>Авто — термостат</option>
          <option value="manual"${auto ? '' : ' selected'}>Ручной — ставлю сам</option></select></label>
        <label>Норма состояния, ₿<input class="inp" id="thTarget" type="number" min="${T.set.target[0]}" max="${T.set.target[1]}" value="${E.target}"></label>
        <label>Цены ×<input class="inp th-lv"${auto ? ' disabled' : ''} id="thIdx" type="number" step="0.05" min="${T.set.idx[0]}" max="${T.set.idx[1]}" value="${E.idx}"></label>
        <label>Заработок ×<input class="inp th-lv"${auto ? ' disabled' : ''} id="thEarn" type="number" step="0.05" min="${T.set.earn[0]}" max="${T.set.earn[1]}" value="${E.earn}"></label>
        <label>Комиссия, %<input class="inp th-lv"${auto ? ' disabled' : ''} id="thFee" type="number" step="1" min="0" max="${T.set.fee[1] * 100}" value="${Math.round(E.fee * 1000) / 10}"></label>
        <label>Хранение, % в неделю<input class="inp th-lv"${auto ? ' disabled' : ''} id="thTax" type="number" step="0.5" min="0" max="${T.set.tax[1] * 100}" value="${Math.round(E.tax * 1000) / 10}"></label>
        <button class="btn primary" type="submit">Сохранить</button>
      </form>
      <div class="th-form th-acts">
        <button type="button" class="btn" id="thLimited" data-lim="${L ? 'stop' : 'start'}">${L ? 'Остановить лимитку' : 'Запустить лимитку недели'}</button>
        <label>Банк, ₿<input class="inp" id="bankSum" type="number" min="1" max="100000" placeholder="1000"></label>
        <label class="th-note">Причина<input class="inp" id="bankNote" maxlength="80" placeholder="Например: призовой фонд турнира"></label>
        <button type="button" class="btn" data-bank="1">Пополнить банк</button>
        <button type="button" class="btn ghost" data-bank="-1">Изъять</button>
      </div>
      <div class="login-err" id="thMsg"></div>`;
    const levers = `<details class="ch-table"><summary>История рычагов</summary><div class="adm-table-wrap"><table class="adm-table">
      <thead><tr><th>С какого момента</th><th>Кто</th><th class="num">Цены</th><th class="num">Заработок</th><th class="num">Комиссия</th><th class="num">Хранение</th><th class="num">Кошелёк / норма</th></tr></thead>
      <tbody>${T.levers.map(l => `<tr><td class="muted">${fmtWhen(l.ts)}</td><td>${esc(l.who)}</td><td class="num">×${xfmt(l.idx)}</td><td class="num">×${xfmt(l.earn)}</td>
        <td class="num">${pctFmt(l.fee)}</td><td class="num">${pctFmt(l.tax)}</td><td class="num">${l.r == null ? '—' : xfmt(l.r)}</td></tr>`).join('')}</tbody></table></div></details>`;
    const bank = `<details class="ch-table" open><summary>Журнал банка</summary><div class="adm-table-wrap"><table class="adm-table">
      <thead><tr><th>Когда</th><th>Что</th><th>Подробно</th><th class="num">₿</th></tr></thead>
      <tbody>${T.bank.log.map(b => `<tr><td class="muted">${fmtWhen(b.ts)}</td><td>${esc(b.t)}</td>
        <td class="muted">${esc([b.student, b.note, b.who].filter(Boolean).join(' · '))}</td><td class="num">${ecoDelta(b.delta)}</td></tr>`).join('')}</tbody></table></div></details>`;
    const PN = T.promo_now, PS = T.promo || PN;
    const pday = ts => new Date(ts * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
    const iso = ts => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const promo = `<div class="adm-box th-promo"><h3 class="adm-h3">Акция ${PN ? `идёт: «${esc(PN.title)}»` : '— сейчас нет'}</h3>
      <p class="fm-note">${PN ? `Монеты за задания ×${xfmt(PN.task)}, за вариант ЕГЭ ×${xfmt(PN.exam)} — до ${pday(PN.to)} включительно. `
        + 'Ученик видит объявление при входе (раз в день) и значок ⚡ вверху; бонус — только за заработанное во время акции.'
        : 'Во время акции монеты за задания (опыт за решение, бонус за задание, самостоятельные) и за вариант ЕГЭ — в N раз больше.'}</p>
      ${T.is_main ? `<form class="th-form" id="promoForm">
        <label class="th-note">Название<input class="inp" id="prTitle" maxlength="60" value="${esc(PS ? PS.title : 'Бонус перед пробником')}"></label>
        <label>Задания ×<input class="inp" id="prTask" type="number" step="0.1" min="1" max="${T.promo_max}" value="${PS ? PS.task : 1.5}"></label>
        <label>Варианты ×<input class="inp" id="prExam" type="number" step="0.1" min="1" max="${T.promo_max}" value="${PS ? PS.exam : 2}"></label>
        <label>До (включительно)<input class="inp" id="prTo" type="date" value="${PS ? iso(PS.to) : ''}"></label>
        <button class="btn primary" type="submit">${PN ? 'Сохранить' : 'Запустить'}</button>
        ${PN ? '<button class="btn ghost" type="button" id="promoStop">⏹ Закончить сейчас</button>' : ''}</form>`
        : '<p class="fm-note">Акции запускает главный учитель.</p>'}</div>`;
    return `${promo}<div class="adm-box th-box"><h3 class="adm-h3">Термостат экономики и банк рынка</h3>
      <div class="adm-cards">${cards}</div>${how}${ctl}${levers}${bank}</div>`;
  }
  async function thermoSend(path, body, ok) {
    const msg = $('#thMsg');
    if (msg) msg.textContent = '';
    try { await api(path, body); toast(ok); loadEcon(); } catch (err) { if (err.status !== 401) { if (msg) msg.textContent = err.message; else toast(err.message); } }
  }
  ['pointermove', 'pointerleave'].forEach(t => document.addEventListener(t, e => { if (e.target.closest && e.target.closest('[data-ch]')) chartHover(e); }, true));
  // ---- тиражи: по видам и по дням (весь сайт)
  async function loadSupply() {
    const sel = $('#supGift'), one = sel.value;
    let d;
    try { d = await api('supply' + (one ? '?gift=' + encodeURIComponent(one) : '')); }
    catch (err) { if (err.status !== 401) $('#supplyBody').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    if (sel.options.length < 2) sel.insertAdjacentHTML('beforeend', d.rows.filter(r => !r.limited || r.id.startsWith('hw_')).map(r => `<option value="${r.id}">${r.i} ${esc(r.t)}</option>`).join(''));
    const T = d.total, n = v => numFmt(v);
    const card = (k, v, sub) => `<div class="adm-card"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
    const R = d.daily, g = one ? d.rows.find(r => r.id === one) : null;
    const series = [{ key: 'issue', cls: 'c1', label: 'выпущено', sign: 1 }, { key: 'upgrade', cls: 'c2', label: 'улучшено', sign: -1 },
      { key: 'burn', cls: 'c3', label: 'сгорело', sign: -1 }];
    const tip = i => [`${ddmm(R[i].d)}.${R[i].d.slice(0, 4)}`, [...series.map(s => [s.cls, s.label, n(R[i][s.key])]), ['', 'сделок на рынке', n(R[i].trade)],
      ...(R[i].price != null ? [['', 'цена в магазине', n(R[i].price) + ' ₿']] : [])]];
    const chart = chartBox('sup-d', `${g ? g.i + ' ' + esc(g.t) + ': ' : ''}выпуск и выбытие по дням`,
      'Вверх — выпущено (магазин, 🎲, за труд, от учителя); вниз — улучшено и сгорело (продано сразу или удалено). Наведите — ещё сделки на рынке.',
      colsChart('sup-d', R, series, tip), series.map(s => keyHtml(s.cls, s.label)).join(''));
    const price = g && R.some(r => r.price != null) ? chartBox('sup-p', `${g.i} ${esc(g.t)}: цена в магазине, ₿`, 'На конец дня — по тиражу на тот день и индексу цен.',
      lineChart('sup-p', R.map(r => ({ ...r, price: r.price == null ? 0 : r.price })), 'price', 'c1', i => [`${ddmm(R[i].d)}.${R[i].d.slice(0, 4)}`, [['c1', 'цена', n(R[i].price) + ' ₿']]], { fmt: v => n(v) + ' ₿' }), '') : '';
    const src = r => [['🛍', r.src.shop], ['🎲', r.src.box], ['⚒', r.src.work], ['👩‍🏫', r.src.teacher], ['⭐', r.src.limited]].filter(x => x[1]).map(x => `${x[0]} ${x[1]}`).join(' · ');
    const rows = d.rows.map(r => `<tr${one === r.id ? ' class="on"' : ''}><td>${r.i} ${esc(r.t)}</td>
      <td class="num"><b>${n(r.cap)}</b></td><td class="num">${n(r.issued)}<div class="muted sup-src">${src(r) || '—'}</div></td>
      <td class="num">${r.left ? n(r.left) : '<b class="sup-out">распродан</b>'}</td>
      <td class="num">${n(r.regular)} · ${n(r.uniq)}</td>
      <td class="num">${n(r.burned)}${r.burned ? `<div class="muted sup-src">продано ${r.sold} · удалено ${r.removed}</div>` : ''}</td>
      <td class="num">${n(r.up)}</td><td class="num">${n(r.live)}</td>
      <td class="num">${r.deals ? `${n(r.deals)} · ${n(r.volume)} ₿` : '—'}</td>
      <td class="num">${n(r.owners)}${r.top ? `<div class="muted sup-src">макс. ${r.top.c} из ${r.own_max}${r.top.name ? ' — ' + esc(r.top.name) : ''}</div>` : ''}</td>
      <td class="num"><b>${n(r.price)} ₿</b>${r.mult >= 1.005 ? `<div class="muted sup-src">×${xfmt(r.mult)} к каталогу</div>` : ''}</td>
      <td>${r.rar ? `<span class="eco-rar r-${r.rar.k}">${esc(r.rar.t)}</span>` : ''}</td></tr>`).join('');
    $('#supplyBody').innerHTML = `<div class="adm-cards">
        ${card('Видов подарков', d.rows.filter(r => !r.limited).length, d.sold_out ? `распродано ${d.sold_out}` : 'ни один не распродан')}
        ${card('Тираж всего', n(T.cap), `выпущено ${n(T.issued)}, в магазине осталось ${n(T.left)}`)}
        ${card('В обороте', n(T.regular + T.uniq), `обычных ${n(T.regular)}, уникальных ${n(T.uniq)}`)}
        ${card('Сгорело · улучшено', `${n(T.burned)} · ${n(T.up)}`, 'в тираж не возвращаются — оставшиеся реже и дороже')}
        ${card('Рынок учеников', `${n(T.deals)} ${pluralRu(T.deals, 'сделка', 'сделки', 'сделок')}`, `на ${n(T.volume)} ₿`)}
      </div>${chart}${price}
      <div class="adm-box"><h3 class="adm-h3">По видам</h3><div class="adm-table-wrap"><table class="adm-table sup-table">
        <thead><tr><th>Подарок</th><th class="num">Тираж</th><th class="num">Выпущено</th><th class="num">В магазине</th><th class="num">В обороте: обычн. · уник.</th>
          <th class="num">Сгорело</th><th class="num">Улучшено</th><th class="num">Живой тираж</th><th class="num">Рынок: сделок · ₿</th>
          <th class="num">Владельцев</th><th class="num">Цена</th><th>Редкость</th></tr></thead><tbody>${rows}</tbody></table></div>
        <p class="adm-hint">Редкость по живому тиражу: ${d.tiers.map(([low, , t]) => `${esc(t)} — от ${n(low)}`).join(', ')}. Источники выпуска: 🛍 магазин, 🎲 случайный,
          ⚒ за труд, 👩‍🏫 от учителя, ⭐ лимитка. Имя самого крупного владельца видно, если это ваш ученик.</p></div>`;
  }
  $('#supGift').addEventListener('change', loadSupply);
  $('#supReload').addEventListener('click', loadSupply);
  let ECO = null;
  async function loadEcon() {
    try { ECO = await api('econ'); } catch (err) { if (err.status !== 401) $('#econBody').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    const d = ECO, T = d.total, E = d.econ, W = d.week;
    const card = (k, v, sub, color) => `<div class="adm-card"><div class="k">${k}</div><div class="v"${color ? ` style="color:${color}"` : ''}>${v}</div><div class="s">${sub}</div></div>`;
    const tierChips = (list, pre) => list.map(([k, t]) => `<span class="eco-chip"><span class="eco-rar r-${k}">${esc(t)}</span> <b>${d.tiers[pre + k] || 0}</b></span>`).join('');
    const kind = $('#econKind') ? $('#econKind').value : '';
    const S = d.site;
    // весь сайт — главному учителю: подарки, монеты, курс, популярное и самое редкое
    const site = !S ? '' : `<div class="adm-box eco-site"><h3 class="adm-h3">Весь сайт</h3>
      <div class="adm-cards">
        ${card('Подарков на сайте', S.gifts.on_hand, `уникальных ${S.gifts.uniq_on_hand}, у ${S.gifts.owners} ${pluralRu(S.gifts.owners, 'ученика', 'учеников', 'учеников')} · в каталоге ${S.catalog}`)}
        ${card('Куплено подарков', S.gifts.bought, `за 7 дней ${S.gifts.bought_week}, в подарок одноклассникам ${S.gifts.to_mates}`)}
        ${card('Монет на руках', S.coins.balance, `у ${S.coins.with_coins} из ${S.students} учеников`)}
        ${card('Потрачено монет', S.spent, 'на подарки и улучшения')}
        ${card('Призы за рейтинги', S.ledger.rating_prize || 0, 'выплачено ученикам за личные рейтинги и лиги')}
        ${card('Заработано трудом', S.coins.mined + S.coins.task + S.coins.exam + (S.ledger.mcko || 0), `за опыт ${S.coins.mined}, бонусы за задания ${S.coins.task}, за варианты и самостоятельные ${S.coins.exam}, за МЦКО ${S.ledger.mcko || 0}`)}
        ${card('Курс сейчас', `1 ₿ = ${S.rate} XP`, `верно решают ${S.active}; обычно ${S.rate_base}, не дороже ${S.rate_max}`, S.rate > S.rate_base ? '#f57c00' : '')}
        ${card('Продано · сгорело', `${S.gifts.sold} · ${S.gifts.burned}`, `получено за продажи ${S.ledger.sell || 0} ₿`)}
        ${card('Учитель: начислил · снял', `${S.ledger.grant || 0} · ${-(S.ledger.take || 0)}`, `штрафы за спешку ${S.coins.fines} ₿ · операций ${S.deals}`)}
        ${card('Выпущено уникальных', S.gifts.uniq_issued, `подарков за труд ${S.gifts.work}, от учителей ${S.gifts.from_teacher}`)}
        ${card('Рынок учеников', `${S.market.deals} ${pluralRu(S.market.deals, 'сделка', 'сделки', 'сделок')}`, `оборот ${S.market.volume} ₿, комиссия ${S.market.burned} ₿ (в банк рынка), сейчас выставлено ${S.market.listed}`)}
      </div>
      <div class="eco-grid">
        <div><h4 class="eco-h4">Самые популярные подарки</h4>${S.popular.length ? `<table class="adm-table">${S.popular.map((g, i) => `<tr><td class="muted">${i + 1}</td><td>${g.i} ${esc(g.t)}</td><td class="num"><b>${g.n}</b> ${pluralRu(g.n, 'покупка', 'покупки', 'покупок')}</td></tr>`).join('')}</table>` : '<p class="adm-empty">Пока ничего не покупали.</p>'}</div>
        <div><h4 class="eco-h4">Самые редкие уникальные</h4>${S.rarest.length ? `<table class="adm-table">${S.rarest.map(g => `<tr><td>${g.i} ${esc(g.t)} <b>#${g.n}</b></td>
          <td><span class="eco-rar r-${g.rar.k}">${esc(g.rar.t)}</span> <span class="muted">1 из ${g.rar.one_in.toLocaleString('ru-RU')}</span></td><td class="muted">${esc(g.who)}</td></tr>`).join('')}</table>` : '<p class="adm-empty">Уникальных пока нет.</p>'}</div>
      </div></div>`;
    $('#econBody').innerHTML = `<div id="thermoBox">${thermoHtml(d.thermo)}</div>
      <h3 class="adm-h3" style="margin:14px 0 4px">Рынок всего сайта</h3><div id="mktCharts">${marketChartsHtml(d.market)}</div>
      ${site}<h3 class="adm-h3" style="margin:6px 0 8px">Ваши ученики</h3><div class="adm-cards">
        ${card('Цены и заработок', `×${xfmt(E.idx)} · ×${xfmt(E.earn)}`, `термостат: среднее состояние (кошелёк + подарки) активных учеников сайта — ${E.avg} ₿ при норме ${E.target} ₿`)}
        ${card('Монет на руках', T.balance, `у ${d.with_coins} из ${d.students} ваших учеников`)}
        ${card('Заработано трудом', T.mined + T.task + T.exam + T.mcko, `за опыт, задания, варианты и МЦКО · курс сейчас 1 ₿ = ${d.rate} XP`)}
        ${card('Штрафы за спешку', T.fines, 'решено слишком быстро (быстрее 30 секунд, №24–27 — быстрее 10/5/20/25 минут) — по −1 ₿')}
      </div>
      ${d.charts ? econChartsHtml(d.charts) : ''}
      <div class="eco-grid">
        ${ecoFlowHtml('Откуда пришли монеты', [['⚒ За опыт (труд)', T.mined, null, 'Решённые задания: по курсу на момент заработка (обычно 1 ₿ за 10 XP)'],
          ['🧩 Бонусы за задания', T.task, null, 'За каждое впервые решённое задание — сверх опыта, чем сложнее, тем больше'],
          ['🎓 За варианты и самостоятельные', T.exam, null, 'Бонус по тестовому баллу: 40+ — 15 ₿, 60+ — 30, 80+ — 50, 90+ — 100; самостоятельная — так же, короткая — пропорционально'],
          ['🏆 Призы за рейтинги', T.rating_prize || 0, W.rating_prize || 0],
          ['➕ Начислил учитель', T.grant, W.grant || 0], ['💰 Продажи подарков', T.sell, W.sell || 0],
          ['🏪 Продажи на рынке', T.mkt_in, W.msell || 0, `Одноклассник купил подарок: продавцу — цена минус комиссия рынка (сейчас ${pctFmt(E.fee)}, у выпавшего в 🎲 — 50%; уходит в банк)`],
          ['🎓 Стипендии из банка', T.stipend, W.stipend || 0, 'Когда денег у учеников мало, банк раз в неделю платит решившим 10+ заданий']])}
        ${ecoFlowHtml('Куда ушли монеты', [['🎁 Покупки подарков', T.gift, W.gift || 0], ['✨ Улучшения', T.upgrade, W.upgrade || 0],
          ['🏪 Покупки на рынке', T.mkt_out, W.mbuy || 0, 'Купил подарок у одноклассника; комиссия с цены уходит в банк рынка'],
          ['➖ Снял учитель', T.take, W.take || 0], ['📦 Плата за хранение', T.storage, -(W.storage || 0), 'Раз в неделю — процент с суммы больше нормы, в банк рынка'],
          ['⏱ Штрафы за спешку', T.fines, null]])}
      </div>
      <div class="adm-box"><h3 class="adm-h3">Подарки на руках по редкости</h3>
        <div class="eco-tiers"><span class="muted">Обычные:</span> ${tierChips(d.rarity.plain, '')}</div>
        <div class="eco-tiers"><span class="muted">Уникальные:</span> ${tierChips(d.rarity.uniq, 'u:')}</div></div>
      ${d.rich.length ? `<div class="adm-box"><h3 class="adm-h3">Самые большие кошельки</h3><div class="adm-table-wrap"><table class="adm-table">
        <thead><tr><th>Ученик</th><th class="num">На счёте</th><th class="num">Заработано трудом</th><th class="num">Потрачено</th><th class="num">Штрафы</th></tr></thead>
        <tbody>${d.rich.map(w => `<tr><td><button type="button" class="link-btn eco-name" data-eco-sid="${w.id}">${esc(w.name)}</button><small class="muted"> ${esc(w.cls || '')}</small></td>
          <td class="num"><b>${w.balance}</b> ₿</td><td class="num">${w.mined + w.exam + w.task + w.mcko}</td><td class="num">${w.gift + w.upgrade}</td><td class="num">${w.fines || '—'}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
      <div class="adm-box"><div class="adm-toolbar" style="margin:0 0 8px"><h3 class="adm-h3" style="margin:0">Журнал изменений в профилях</h3>
        <select class="inp" id="econKind" style="max-width:260px"><option value="">Все события</option>${Object.entries(ECO_KIND).map(([k, t]) => `<option value="${k}"${k === kind ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
        <div id="econFeed">${ecoFeedHtml(d.feed.filter(e => !kind || e.kind === kind), true)}</div></div>`;
  }
  $('#econReload').addEventListener('click', loadEcon);
  $('#econBody').addEventListener('change', e => {
    if (e.target.id === 'econKind' && ECO) $('#econFeed').innerHTML = ecoFeedHtml(ECO.feed.filter(x => !e.target.value || x.kind === e.target.value), true);
    if (e.target.id === 'thMode') $$('#econBody .th-lv').forEach(x => { x.disabled = e.target.value === 'auto'; });
  });
  $('#econBody').addEventListener('click', e => {
    const v = e.target.closest('[data-mkview]');
    if (v && ECO) { mktView = v.dataset.mkview; $('#mktCharts').innerHTML = marketChartsHtml(ECO.market); return; }
    if (e.target.closest('#promoStop')) {
      if (confirm('Закончить акцию сейчас? Уже заработанное с бонусом останется.')) thermoSend('promo', { stop: true }, 'Акция закончена');
      return;
    }
    const lim = e.target.closest('#thLimited');
    if (lim) {
      if (lim.dataset.lim === 'stop' && !confirm('Остановить лимитку? Нераскупленные больше не продадутся.')) return;
      thermoSend('thermo', { limited: lim.dataset.lim }, lim.dataset.lim === 'stop' ? 'Лимитка остановлена' : 'Лимитка недели в магазине');
      return;
    }
    const b = e.target.closest('[data-bank]');
    if (b) {
      const sum = Math.round(+$('#bankSum').value || 0), sign = +b.dataset.bank;
      if (sum <= 0) { $('#thMsg').textContent = 'Сколько монет?'; return; }
      if (sign < 0 && !confirm(`Изъять ${sum} ₿ из банка? Они уйдут из экономики.`)) return;
      thermoSend('bank', { delta: sign * sum, note: $('#bankNote').value }, sign > 0 ? `Банк пополнен на ${sum} ₿` : `Из банка изъято ${sum} ₿`);
    }
  });
  $('#econBody').addEventListener('submit', e => {
    if (e.target.id === 'promoForm') {
      e.preventDefault();
      thermoSend('promo', { title: $('#prTitle').value, task: +$('#prTask').value, exam: +$('#prExam').value, to: $('#prTo').value }, 'Акция сохранена');
      return;
    }
    if (e.target.id !== 'thermoForm') return;
    e.preventDefault();
    const manual = $('#thMode').value === 'manual', body = { mode: $('#thMode').value, target: +$('#thTarget').value };
    if (manual) Object.assign(body, { idx: +$('#thIdx').value, earn: +$('#thEarn').value, fee: +$('#thFee').value / 100, tax: +$('#thTax').value / 100 });
    thermoSend('thermo', body, manual ? 'Рычаги сохранены — ручной режим' : 'Термостат работает сам');
  });
  /** Имя в экономике — кошелёк, подарки и история ученика (вкладка «Подарки»). */
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-eco-sid]');
    if (!b) return;
    giftPick = b.dataset.ecoSid;
    go('gifts');
  });

  /** Подарки выбранного ученика — с кнопкой «Удалить»; его кошелёк и история изменений. */
  async function loadOwnedGifts() {
    const id = $('#giftOwner').value, box = $('#giftOwned');
    $('#giftWallet').innerHTML = '';
    $('#giftHistory').innerHTML = '';
    if (!id) { box.innerHTML = ''; return; }
    box.innerHTML = '<p class="adm-hint">Загружаю…</p>';
    let d;
    try { d = await api('gifts/student?id=' + id); } catch (err) { if (err.status !== 401) box.innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    if ($('#giftOwner').value !== id) return;
    const w = d.wallet;
    const wl = (k, v, cls) => `<span class="eco-w"><small>${k}</small><b class="${cls || ''}">${v}</b></span>`;
    $('#giftWallet').innerHTML = `<div class="eco-wallet">${wl('На счёте', w.balance + ' ₿')}${wl('За опыт', '+' + w.mined, 'eco-plus')}
      ${wl('За задания', '+' + w.task, 'eco-plus')}${wl('За варианты', '+' + w.exam, 'eco-plus')}${w.mcko ? wl('За МЦКО', '+' + w.mcko, 'eco-plus') : ''}${w.rating_prize ? wl('Призы за рейтинги', '+' + w.rating_prize, 'eco-plus') : ''}${wl('Начислено', '+' + w.grant, 'eco-plus')}${wl('Продажи', '+' + w.sell, 'eco-plus')}
      ${wl('Рынок: продал', '+' + w.mkt_in, 'eco-plus')}${wl('Покупки', '−' + w.gift, 'eco-minus')}${wl('Рынок: купил', '−' + w.mkt_out, 'eco-minus')}
      ${wl('Улучшения', '−' + w.upgrade, 'eco-minus')}${wl('Снято', '−' + w.take, 'eco-minus')}${wl('Штрафы', '−' + w.fines, 'eco-minus')}</div>`;
    $('#giftHistory').innerHTML = `<h4 class="eco-h4">История изменений</h4>${ecoFeedHtml(d.feed, false)}`;
    const from = g => g.market ? 'куплен на рынке у ' + g.market : g.from === 'учитель' ? 'от учителя' : g.from === 'труд' ? 'за труд'
      : g.from === 'сам себе' ? 'купил себе' : g.from ? 'от ' + g.from : '';
    box.innerHTML = d.gifts.length ? `<div class="gift-owned">${d.gifts.map(g => `<div class="gift-own${g.uniq ? ' uniq' : ''}">
        <span class="gift-own-ic"${g.uniq ? ` style="background:radial-gradient(circle at 50% 38%, ${g.uniq.c1}, ${g.uniq.c2})"` : ''}>${g.i}</span>
        <span class="gift-own-t"><b>${esc(g.t)}${g.uniq ? ' #' + g.uniq.n : ''}</b><small>${esc(g.uniq ? g.uniq.rar.t : g.rar.t)} · ${esc(from(g))} · ${fmtWhen(g.ts)}</small>
          ${g.note ? `<small>«${esc(g.note)}»</small>` : ''}</span>
        <button type="button" class="btn ghost small" data-gift-del="${g.id}" title="Удалить из профиля">Удалить</button></div>`).join('')}</div>`
      : '<p class="adm-empty">У ученика пока нет подарков.</p>';
  }
  $('#giftOwner').addEventListener('change', loadOwnedGifts);
  /** «➖ снять» — без подарка: выбор подарка гаснет, кнопка называется по делу. */
  $('#giftCoinMode').addEventListener('change', () => {
    const take = $('#giftCoinMode').value === 'take';
    $('#giftKind').disabled = take;
    $('#giftUniq').disabled = take;
    $('#giftSubmit').textContent = take ? 'Снять монеты' : 'Подарить';
    $('#giftSubmit').classList.toggle('danger', take);
  });
  $('#giftOwned').addEventListener('click', async e => {
    const b = e.target.closest('[data-gift-del]');
    if (!b) return;
    const name = b.closest('.gift-own').querySelector('b').textContent;
    if (!confirm(`Удалить «${name}» из профиля ученика? Подарок сгорит, монеты не вернутся.`)) return;
    try { await api('gifts/remove', { id: +b.dataset.giftDel }); toast('Подарок удалён'); } catch (err) { if (err.status !== 401) toast(err.message); }
    loadOwnedGifts();
  });
  $('#giftForm').addEventListener('submit', async e => {
    e.preventDefault();
    const take = $('#giftCoinMode').value === 'take';
    const msg = $('#giftMsg'), to = $('#giftTo').value, gift = take ? '' : $('#giftKind').value, n = Math.max(0, Math.floor(+$('#giftCoins').value || 0));
    msg.className = 'login-err';
    msg.textContent = '';
    if (!gift && !n) { msg.textContent = take ? 'Сколько монет снять?' : 'Выберите подарок или сколько монет начислить'; return; }
    const body = { gift, coins: take ? -n : n, note: $('#giftNote').value, unique: $('#giftUniq').checked };
    if (to === 'all') body.all = true; else if (to.startsWith('c:')) body.class_id = +to.slice(2); else body.student_id = +to.slice(2);
    const label = $('#giftTo').selectedOptions[0].textContent;
    if (take) { if (!confirm(`Снять до ${n} ₿: ${label}? Больше, чем есть на счёте, не снимется. Ученик увидит уведомление${body.note ? ' с причиной' : ''}.`)) return; }
    else if (to === 'all' || to.startsWith('c:')) { if (!confirm(`Подарить: ${label}?`)) return; }
    try {
      const r = await api('gifts/give', body);
      msg.className = 'login-err ok';
      msg.textContent = take ? `Готово: снято ${r.taken} ₿${r.taken < n * r.count ? ' — у кого не хватало, сняли сколько было' : ''}`
        : `Готово: ${r.count} ${pluralRu(r.count, 'ученик получил', 'ученика получили', 'учеников получили')} ${[gift ? ($('#giftUniq').checked ? 'уникальный подарок' : 'подарок') : '', n ? n + ' ₿' : ''].filter(Boolean).join(' и ')}`;
      $('#giftNote').value = '';
      loadGifts();
    } catch (err) { if (err.status !== 401) msg.textContent = err.message; }
  });

  // ------------------------------------------------------------ лаборатория Arduino: прогресс уроков по ученикам
  const ARD = { d: null, open: null, detail: {} };
  // ------------------------------------------------------------ «Интеллектуальный мегаполис»: результаты учеников и материалы
  const IMT = { d: null, pane: 'st', open: null, bank: {} };
  const IM_SUBJ_T = { inf: 'Информатика', mat: 'Математика', phy: 'Физика' };
  async function loadIm() {
    try { IMT.d = await api('im'); } catch (err) { if (err.status !== 401) $('#imBody').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    renderIm();
  }
  function imCell(s) {
    if (!s || !s.tries) return '<td class="im-c none" title="не решал">·</td>';
    const p = s.ok / s.tries, lv = p >= 0.75 ? 'good' : p >= 0.4 ? 'mid' : 'weak';
    return `<td class="im-c ${lv}" title="верно ${s.ok} из ${s.tries}">${s.ok}/${s.tries}</td>`;
  }
  function renderIm() {
    const d = IMT.d;
    if (!d) return;
    $$('#imTabs [data-im-pane]').forEach(b => b.classList.toggle('on', b.dataset.imPane === IMT.pane));
    $('#imFind').hidden = IMT.pane !== 'st';
    const pw = d.pw_set ? '' : `<div class="adm-box im-t-warn">Раздел у учеников пока закрыт: ${d.is_main ? 'задайте пароль во вкладке «Пароли и доступы» → «Интеллектуальный мегаполис»' : 'пароль задаёт главный учитель'}.</div>`;
    if (IMT.pane === 'mat') {
      $('#imBody').innerHTML = pw + `<div class="im-t-plan">${d.slots.map(s => `<details class="adm-box im-t-slot" data-im-open="${s.n}"${IMT.open === s.n ? ' open' : ''}>
        <summary><b class="im-t-n im-${s.subj}">${s.n}</b> <span class="im-t-subj im-${s.subj}">${IM_SUBJ_T[s.subj]}</span> <b>${esc(s.title)}</b>
          <span class="adm-hint">${esc(s.level)} · ${s.points} б. · заданий: ${d.count[s.n] || 0}</span></summary>
        <p class="adm-hint">${esc(s.topic)}</p>
        <p><b>Идея.</b> ${esc(s.idea)}</p>
        <p><b>План решения:</b></p><ol>${s.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol>
        <p><b>Типичные ошибки:</b></p><ul>${s.mistakes.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        <div class="im-t-task"><p class="adm-hint">Задание из демоварианта · ответ: <b>${esc(s.demo.ans)}</b></p>${s.demo.html}<div class="im-t-sol">${s.demo.sol}</div></div>
        <div data-im-bank="${s.n}">${IMT.bank[s.n] ? imBankHtml(IMT.bank[s.n]) : `<button type="button" class="btn" data-im-load="${s.n}">Тренировочные задания с ответами (${d.count[s.n] || 0})</button>`}</div>
      </details>`).join('')}</div><p class="adm-hint">${esc(d.source)}</p>`;
      return;
    }
    const q = ($('#imFind').value || '').trim().toLowerCase();
    const list = d.students.filter(x => !q || x.name.toLowerCase().includes(q));
    $('#imBody').innerHTML = pw + (list.length ? `<div class="adm-table-wrap"><table class="adm-table im-t-table"><thead><tr><th>Ученик</th><th>Класс</th>
        ${d.slots.map(s => `<th class="im-c-h im-${s.subj}" title="${esc(s.title)} · ${s.points} б.">${s.n}</th>`).join('')}<th>Варианты</th><th>Лучший</th><th>Последний</th></tr></thead>
      <tbody>${list.map(x => `<tr><td class="name">${esc(x.name)}${x.unlocked ? '' : ' <span class="adm-hint">(без пароля)</span>'}</td><td>${esc(x.class || '—')}</td>
        ${d.slots.map(s => imCell(x.slots[s.n])).join('')}<td class="num">${x.trials}</td>
        <td class="num">${x.best == null ? '—' : `<b>${x.best}</b>/${d.max}`}</td><td class="num">${x.last == null ? '—' : `${x.last}/${d.max} <span class="adm-hint">${fmtDate(x.last_ts)}</span>`}</td></tr>`).join('')}</tbody></table></div>
      <p class="adm-hint">В клетке — верно / всего ответов по номеру (тренировка и пробные варианты). Номера: синий — информатика, фиолетовый — математика, оранжевый — физика.</p>`
      : '<p class="adm-empty">Пока никто из ваших учеников не открыл раздел.</p>');
  }
  const imBankHtml = list => list.map((t, i) => `<details class="im-t-task"><summary>Задание ${i + 1} · ответ: <b>${esc(t.ans)}</b></summary>${t.html}<div class="im-t-sol">${t.sol}</div></details>`).join('');
  $('#imTabs')?.addEventListener('click', e => { const b = e.target.closest('[data-im-pane]'); if (b) { IMT.pane = b.dataset.imPane; renderIm(); } });
  $('#imFind')?.addEventListener('input', renderIm);
  $('#imReload')?.addEventListener('click', loadIm);
  $('#imBody')?.addEventListener('toggle', e => { const d = e.target.closest && e.target.closest('[data-im-open]'); if (d && d.open) IMT.open = +d.dataset.imOpen; }, true);
  $('#imBody')?.addEventListener('click', async e => {
    const b = e.target.closest('[data-im-load]');
    if (!b) return;
    b.disabled = true;
    try { IMT.bank[b.dataset.imLoad] = (await api('im/bank?slot=' + b.dataset.imLoad)).tasks; } catch (err) { toast(err.message); b.disabled = false; return; }
    b.closest('[data-im-bank]').innerHTML = imBankHtml(IMT.bank[b.dataset.imLoad]);
  });
  async function loadArd() {
    try { ARD.d = await learningApi('arduino'); } catch (err) { if (err.status !== 401) $('#ardBody').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    ARD.detail = {};
    renderArd();
  }
  function renderArd() {
    const d = ARD.d, q = ($('#ardFind').value || '').trim().toLowerCase();
    const S = d.students.filter(s => !q || s.name.toLowerCase().includes(q));
    const week = Date.now() / 1000 - 7 * 86400, active = d.students.filter(s => s.last);
    const card = (k, v, sub) => `<div class="adm-card"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
    const cols = 3 + d.tracks.length;
    const cell = (s, t) => {
      const v = s[t.id] || { done: 0, started: 0 };
      return `<td class="num"><b style="color:${pctColor(t.total ? v.done / t.total * 100 : 0)}">${v.done}</b><small>/${t.total}</small> ${cpBar(v.done, t.total)}${v.started ? `<div class="ard-started" title="начато, но не закончено">+${v.started} начато</div>` : ''}</td>`;
    };
    const rows = S.map(s => `<tr class="cp-row${ARD.open === s.id ? ' on' : ''}" data-ard="${s.id}"><td class="name">${esc(s.name)}<small>${esc(s.class || 'без класса')}</small></td>
        ${d.tracks.map(t => cell(s, t)).join('')}
        <td class="muted">${s.last ? fmtWhen(s.last) : s.lab ? 'ещё не занимался' : '—'}</td></tr>
        ${ARD.open === s.id ? `<tr class="cp-detail"><td colspan="${cols}">${ardDetailHtml(s.id)}</td></tr>` : ''}`).join('');
    $('#ardBody').innerHTML = `<div class="adm-cards">
        ${card('С доступом', d.students.length, 'учеников открыли Arduino')}
        ${card('Занимались', active.length, 'есть пройденные шаги уроков')}
        ${card('Пройдено уроков', d.students.reduce((a, s) => a + d.tracks.reduce((b, t) => b + ((s[t.id] || {}).done || 0), 0), 0), 'всеми учениками вместе')}
        ${card('За неделю', d.students.filter(s => (s.last || 0) >= week).length, 'занимались в Arduino')}
      </div>
      ${d.pw_set ? '' : '<p class="adm-hint main-only">Пароль лаборатории Arduino ещё не задан — во вкладке <a href="#" data-goto-tab="access">«Пароли и доступы»</a>.</p>'}
      <div class="adm-table-wrap" style="margin-top:12px"><table class="adm-table cp-table"><thead><tr><th>Ученик</th>${d.tracks.map(t => `<th class="num">${esc(t.title)}</th>`).join('')}<th>Последнее занятие</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="${cols}" class="adm-empty">${d.students.length ? 'Никого не найдено' : 'Пока никто не открыл лабораторию Arduino — сообщите ученикам её пароль.'}</td></tr>`}</tbody></table></div>`;
  }
  function ardDetailHtml(sid) {
    const x = ARD.detail[sid];
    if (!x) return '<p class="adm-hint">Загружаю…</p>';
    const step = (on, name) => `${on ? '✓' : '·'} ${name}`;
    return `<div class="ard-det">${ARD.d.tracks.map(t => {
      const ls = x.tracks[t.id] || [];
      if (!ls.length) return `<div class="cp-lesson"><b>${esc(t.title)}</b><p class="adm-hint">В этом курсе ещё не занимался.</p></div>`;
      return `<div class="cp-lesson"><b>${esc(t.title)}</b><div class="ard-grid">${ls.map((l, i) => {
        const n = l.theory + l.circuit + l.run, cls = n === 3 ? 'ok' : n ? 'part' : '';
        return `<span class="cp-sq ${cls}" title="${esc(`Урок ${i + 1}. ${l.title}\n${step(l.theory, 'теория')} · ${step(l.circuit, 'схема')} · ${step(l.run, 'запуск')}`)}">${i + 1}</span>`;
      }).join('')}</div></div>`;
    }).join('')}</div>`;
  }
  $('#ardBody').addEventListener('click', async e => {
    const row = e.target.closest('[data-ard]');
    if (!row) return;
    const id = +row.dataset.ard;
    if (ARD.open === id) { ARD.open = null; renderArd(); return; }
    ARD.open = id; renderArd();
    if (!ARD.detail[id]) {
      try { ARD.detail[id] = await learningApi('arduino/student?id=' + id); } catch (err) { if (err.status !== 401) toast(err.message); return; }
      if (ARD.open === id) renderArd();
    }
  });
  $('#ardFind').addEventListener('input', () => { if (ARD.d) renderArd(); });
  $('#ardReload').addEventListener('click', loadArd);

  // ------------------------------------------------------------ курс «Программирование для ЕГЭ»: доступ и прогресс
  const PYA = { d: null, open: null, detail: {} };
  async function loadPyc() {
    try { PYA.d = await learningApi('pyc'); } catch (err) { if (err.status !== 401) $('#pycBody').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    PYA.detail = {};
    renderPyc();
  }
  const pycLbl = m => (m.n ? `№${m.n === 19 ? '19–21' : m.n}` : m.id === 'm12' ? 'Архивная тема' : 'Старт');
  function renderPyc() {
    const d = PYA.d, q = ($('#pycFind').value || '').trim().toLowerCase();
    if (!d.modules.length) { $('#pycBody').innerHTML = '<p class="adm-empty">Курс ещё не собран: на сервере нет папки pycourse/.</p>'; return; }
    const total = d.modules.reduce((a, m) => a + m.tasks, 0);
    const pctOf = s => (total ? Math.round(s.done / total * 100) : 0);
    const S = d.students.filter(s => !q || s.name.toLowerCase().includes(q));
    const week = Date.now() / 1000 - 7 * 86400;
    const avg = d.students.length ? Math.round(d.students.reduce((a, s) => a + pctOf(s), 0) / d.students.length) : 0;
    const card = (k, v, sub, color) => `<div class="adm-card"><div class="k">${k}</div><div class="v"${color ? ` style="color:${color}"` : ''}>${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
    const heads = d.modules.map(m => `<th class="num pyc-mh" title="${esc(m.title)}">${m.icon}<small>${esc(pycLbl(m))}</small></th>`).join('');
    const cols = 5 + d.modules.length;
    const rows = S.map(s => {
      const cells = d.modules.map(m => {
        const v = s.mods[m.id] || { done: 0, bad: 0 };
        return `<td class="num"><b style="color:${pctColor(m.tasks ? v.done / m.tasks * 100 : 0)}">${v.done}</b><small>/${m.tasks}</small>${v.bad ? `<em class="cp-bad" title="не решено с первой попытки">${v.bad}</em>` : ''}</td>`;
      }).join('');
      return `<tr class="cp-row${PYA.open === s.id ? ' on' : ''}" data-pya="${s.id}"><td class="name">${esc(s.name)}${s.free ? ' <span class="pyc-free" title="Все уровни открыты">🔓</span>' : ''}<small>${esc(s.class || 'без класса')}</small></td>
        <td class="muted">${s.since ? fmtDate(s.since) : ''}</td>
        <td class="num"><b>${s.done}</b><small>/${total}</small> ${cpBar(s.done, total)}</td>${cells}
        <td class="num"><b class="cp-pct" style="color:${pctColor(pctOf(s))}">${pctOf(s)}%</b></td>
        <td class="muted">${s.last ? fmtWhen(s.last) : '—'}</td></tr>
        ${PYA.open === s.id ? `<tr class="cp-detail"><td colspan="${cols}">${pycDetailHtml(s.id)}</td></tr>` : ''}`;
    }).join('');
    $('#pycBody').innerHTML = `<div class="adm-cards">
        ${card('В курсе', d.students.length, 'учеников открыли курс паролем')}
        ${card('Средний прогресс', avg + '%', 'решённые задачи курса', pctColor(avg))}
        ${card('Решено задач', d.students.reduce((a, s) => a + s.done, 0), 'всеми учениками вместе')}
        ${card('Занимались за неделю', d.students.filter(s => (s.last || 0) >= week).length, 'решали задачи курса')}
      </div>
      <div class="adm-table-wrap" style="margin-top:12px"><table class="adm-table cp-table"><thead><tr><th>Ученик</th><th>Открыл курс</th><th class="num">Решено</th>${heads}<th class="num">Итог</th><th>Последнее решение</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="${cols}" class="adm-empty">${d.students.length ? 'Никого не найдено' : 'Курс пока никто не открыл — сообщите ученикам пароль курса.'}</td></tr>`}</tbody></table></div>`;
  }
  function pycDetailHtml(sid) {
    const x = PYA.detail[sid], st = PYA.d.students.find(s => s.id === sid);
    if (!x) return '<p class="adm-hint">Загружаю…</p>';
    const free = st && st.free;
    return `<div class="pyc-det"><div class="pyc-free-row"><button type="button" class="btn ${free ? 'ghost' : 'primary'}" data-pya-free="${sid}" data-on="${free ? 0 : 1}">${free ? 'Вернуть замки уровней' : 'Открыть все уровни'}</button>
      <span class="adm-hint">${free ? 'Все уровни всех тем открыты сразу — без нормы решённых задач.' : 'Сейчас следующий уровень темы открывается, когда решено указанное в уроке число задач предыдущего уровня.'}</span></div>${x.modules.map(m => `<div class="cp-lesson"><b>${m.icon} ${esc(pycLbl(m))} · ${esc(m.title)}</b>
      <div class="cp-sets">${m.levels.map((lv, i) => `<div class="cp-set"><div class="cp-set-h"><b>${i + 1}. ${esc(lv.title)}</b>
        <span>${lv.tasks.filter(t => t.ok).length}/${lv.tasks.length}</span></div>
        <div class="cp-sqs">${lv.tasks.map((t, k) => `<button type="button" class="cp-sq ${t.ok ? 'ok' : t.tries ? 'bad' : ''}" data-pya-task="${esc(t.id)}"
          title="${k + 1}. ${esc(t.h)}${t.tries ? ` · попыток: ${t.tries}` : ''}">${k + 1}</button>`).join('')}</div></div>`).join('')}</div></div>`).join('')}</div>`;
  }
  function pycShowTask(sid, tid) {
    const x = PYA.detail[sid];
    const t = x && x.modules.flatMap(m => m.levels.flatMap(lv => lv.tasks)).find(z => z.id === tid);
    if (!t) return;
    $('#taskBody').innerHTML = `<div class="adm-task-meta">${esc(x.name)} · задача «${esc(t.h)}» · ${t.ok ? '<b style="color:var(--good)">решена</b>' : t.tries ? 'не решена' : 'не начата'}
      ${t.tries ? ` · попыток: ${t.tries}` : ''}${t.ts ? ` · ${fmtWhen(t.ts)}` : ''}</div>
      <p>${t.independent ? 'Решено самостоятельно' : t.solution_seen ? 'Ученик открывал разбор' : t.hint_used ? 'Ученик открывал подсказку' : 'Использование помощи не отмечено'}</p>
      <p>Правильный ответ: <b>${esc(t.ans)}</b></p>
      ${t.code ? `<div class="adm-hint">Код ученика (последний отправленный с ответом):</div><pre class="tsol">${esc(t.code)}</pre>` : '<p class="adm-hint">Код ученик не отправлял — ответ вводил вручную.</p>'}`;
    $('#taskModal').hidden = false;
  }
  $('#pycBody').addEventListener('click', async e => {
    const fb = e.target.closest('[data-pya-free]');
    if (fb) {
      try {
        await learningApi('pyc/free', { student_id: +fb.dataset.pyaFree, on: fb.dataset.on === '1' });
        toast(fb.dataset.on === '1' ? 'Все уровни открыты — у ученика замки пропадут сразу' : 'Замки уровней возвращены');
      } catch (err) { if (err.status !== 401) toast(err.message); }
      const open = PYA.open;
      await loadPyc();
      if (open) { PYA.open = open; try { PYA.detail[open] = await learningApi('pyc/student?id=' + open); } catch (err) { /* таблица уже обновлена */ } renderPyc(); }
      return;
    }
    const sq = e.target.closest('[data-pya-task]');
    if (sq) { pycShowTask(PYA.open, sq.dataset.pyaTask); return; }
    const r = e.target.closest('[data-pya]');
    if (!r) return;
    const id = +r.dataset.pya;
    PYA.open = PYA.open === id ? null : id;
    renderPyc();
    if (PYA.open && !PYA.detail[id]) {
      try { PYA.detail[id] = await learningApi('pyc/student?id=' + id); } catch (err) { if (err.status !== 401) toast(err.message); return; }
      if (PYA.open === id) renderPyc();
    }
  });
  $('#pycFind').addEventListener('input', () => { if (PYA.d) renderPyc(); });
  $('#pycReload').addEventListener('click', loadPyc);

  // ------------------------------------------------------------ турниры и дуэли: архив
  let COMP = null;
  async function loadComp() {
    try { COMP = await api('competitions'); } catch (err) { if (err.status !== 401) $('#compBody').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; return; }
    renderComp();
  }
  function renderComp() {
    if (!COMP) return;
    const q = $('#compFind').value.trim().toLowerCase();
    const has = (...names) => !q || names.some(n => String(n || '').toLowerCase().includes(q));
    const when = ts => ts ? new Date(ts * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
    const MED = { 1: '🥇', 2: '🥈', 3: '🥉' };
    const sus = f => f && f.length ? ` <span class="comp-sus" title="${esc(f.join(', '))}">⚠ ${esc(f.join(', '))}</span>` : '';
    const tours = COMP.tournaments.filter(t => has(...t.players.map(p => p.name)));
    const tourHtml = tours.map(t => {
      const anySus = t.matches.some(m => (m.sus_a || []).length || (m.sus_b || []).length);
      const pod = t.players.filter(p => p.place && p.place <= 3).map(p => `${MED[p.place]} ${esc(p.name)}${p.xp ? ` <span class="muted">+${p.xp} XP</span>` : ''}`).join(' · ');
      const ms = t.matches.map(m => `<tr><td>${esc(m.stage)}</td><td${m.winner === m.a ? ' class="ok"' : ''}>${esc(m.a)}${sus(m.sus_a)}</td>
        <td class="num">${m.status === 'done' ? `${m.a_solved ?? 0} : ${m.b_solved ?? 0}` : 'идёт'}</td><td${m.winner === m.b ? ' class="ok"' : ''}>${esc(m.b)}${sus(m.sus_b)}</td>
        <td class="muted">${m.admin ? `✋ ${esc(m.admin)}` : m.status !== 'done' ? '' : m.tech ? 'тех. результат' : m.winner ? '' : 'ничья'}</td>
        <td class="comp-act">${m.cur ? `<button type="button" class="link-btn" data-cm="${m.id}:a" title="Засчитать техническую победу">победа ${esc(m.a.split(' ')[0])}</button>
          <button type="button" class="link-btn" data-cm="${m.id}:b" title="Засчитать техническую победу">победа ${esc(m.b.split(' ')[0])}</button>
          <button type="button" class="link-btn" data-cm="${m.id}:replay" title="Обнулить матч и выдать новые задания">переиграть</button>` : ''}</td></tr>`).join('');
      const places = t.players.map(p => `<li>${p.place ? `${p.place}.` : '—'} ${esc(p.name)}${p.grp ? ` <span class="muted">гр. ${esc(p.grp)}</span>` : ''}${p.xp ? ` <span class="muted">+${p.xp} XP</span>` : ''}</li>`).join('');
      return `<details class="adm-box comp-t"><summary><b>${esc(t.title)}</b> <span class="muted">${t.size} игроков · ${t.status === 'done' ? `завершён ${when(t.finished)}` : `идёт с ${when(t.started)}`}</span>
          ${t.nums ? `<span class="muted"> · задания №${t.nums.join(', ')}</span>` : ''}${anySus ? ' <span class="comp-sus">⚠ есть подозрительные ответы</span>' : ''}<div>${pod || '<span class="muted">итогов пока нет</span>'}</div></summary>
        <div class="comp-in"><div><h4>Места</h4><ol class="comp-pl">${places}</ol>
            ${t.status === 'run' ? `<button type="button" class="btn ghost" data-ct-restart="${t.id}" title="Отменить турнир и начать заново с теми же игроками">↻ Перезапустить турнир</button>` : ''}</div>
          <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Стадия</th><th>Игрок</th><th class="num">Счёт</th><th>Игрок</th><th></th><th></th></tr></thead><tbody>${ms}</tbody></table></div></div></details>`;
    }).join('');
    const duels = COMP.duels.filter(d => has(d.a, d.b));
    const eloD = v => v == null ? '' : ` <span class="muted">${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v))} Эло</span>`;
    const duelRows = duels.map(d => `<tr class="${d.status === 'void' ? 'comp-void' : ''}"><td>${when(d.ts)}</td><td${d.winner === d.a ? ' class="ok"' : ''}>${esc(d.a)}${eloD(d.a_elo)}${sus(d.sus_a)}</td>
      <td class="num">${d.status === 'active' ? 'идёт' : `${d.a_solved ?? 0} : ${d.b_solved ?? 0}`}</td><td${d.winner === d.b ? ' class="ok"' : ''}>${esc(d.b)}${eloD(d.b_elo)}${sus(d.sus_b)}</td>
      <td>${d.status === 'void' ? '<span class="muted">отменена</span>' : d.status !== 'finished' ? '<span class="muted">идёт</span>' : d.winner ? `🏆 ${esc(d.winner)}${d.stake ? ` <span class="muted">+${d.stake} XP</span>` : ''}` : 'ничья'}</td>
      <td class="muted">${d.rematch ? 'реванш' : d.quick ? 'подбор' : 'вызов'}</td>
      <td>${d.status !== 'void' ? `<button type="button" class="link-btn" data-cd="${d.id}" title="Отменить дуэль: опыт и рейтинг вернутся">отменить</button>` : ''}</td></tr>`).join('');
    $('#compBody').innerHTML = `<h3 class="adm-h3">Турниры <span class="muted">${tours.length}</span></h3>
      ${tourHtml || '<p class="adm-empty">Турниров пока не было.</p>'}
      <h3 class="adm-h3">Дуэли <span class="muted">${duels.length}</span></h3>
      ${duelRows ? `<div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Когда</th><th>Игрок</th><th class="num">Счёт</th><th>Игрок</th><th>Итог</th><th>Как</th><th></th></tr></thead>
        <tbody>${duelRows}</tbody></table></div>` : '<p class="adm-empty">Дуэлей пока не было.</p>'}`;
  }
  $('#compFind').addEventListener('input', renderComp);
  $('#compBody').addEventListener('click', async e => {
    const cm = e.target.closest('[data-cm]'), cr = e.target.closest('[data-ct-restart]'), cd = e.target.closest('[data-cd]');
    let path, body, ask;
    if (cm) {
      const [id, action] = cm.dataset.cm.split(':');
      path = 'tour/match'; body = { id: +id, action };
      ask = action === 'replay' ? 'Переиграть матч? Результаты обнулятся, игроки получат новые задания.' : 'Засчитать техническую победу?';
    } else if (cr) {
      path = 'tour/restart'; body = { id: +cr.dataset.ctRestart };
      ask = 'Перезапустить турнир? Все матчи отменятся, турнир начнётся заново с теми же игроками.';
    } else if (cd) {
      path = 'duel/cancel'; body = { id: +cd.dataset.cd };
      ask = 'Отменить дуэль? Ставка опыта, бонус и рейтинг Эло вернутся как было.';
    } else return;
    if (!confirm(ask)) return;
    try { await api(path, body); } catch (err) { toast(err.message); return; }
    toast('Готово');
    loadComp();
  });

  // ------------------------------------------------------------ уведомления: сдал работу, техподдержка, подозрительный ответ
  // Колокольчик со счётчиком непрочитанных; прочитанным считается всё до момента, когда учитель открыл список
  // (момент хранится в браузере). Счётчики и на вкладках: «Лента» — работы и ответы, «Статистика сайта» — техподдержка.
  const NTF_KINDS = { finish: '📝', forced: '📝', exam: '🎯', support: '🛟', sus: '⚠' };
  const NTF_KEY = 'egeAdm.ntfSeen';
  let NTF = [];
  let ntfSeen = (() => { try { return +localStorage.getItem(NTF_KEY) || 0; } catch (e) { return 0; } })();
  if (!ntfSeen) { ntfSeen = Date.now() / 1000; try { localStorage.setItem(NTF_KEY, ntfSeen); } catch (e) { /* */ } }   // первый раз — старое не считаем
  function ntfAdd(items) {
    const have = new Set(NTF.map(x => x.kind + x.ts + x.sid));
    const add = items.filter(x => !have.has(x.kind + x.ts + x.sid));
    if (!add.length) return;
    NTF = add.concat(NTF).sort((a, b) => b.ts - a.ts).slice(0, 80);
    ntfRender();
  }
  function ntfRender() {
    const fresh = NTF.filter(x => x.ts > ntfSeen);
    const n = $('#ntfN');
    if (n) { n.hidden = !fresh.length; n.textContent = fresh.length > 99 ? '99+' : fresh.length; }
    const tabCount = (tab, kinds) => {
      const b = $(`#tabs [data-tab="${tab}"]`);
      if (!b) return;
      const c = fresh.filter(x => kinds.includes(x.kind)).length;
      let t = b.querySelector('.tab-n');
      if (!c) { if (t) t.remove(); return; }
      if (!t) { t = document.createElement('b'); t.className = 'tab-n'; b.appendChild(t); }
      t.textContent = c;
    };
    tabCount('feed', ['finish', 'forced', 'exam', 'sus']);
    tabCount('site', ['support']);
    const pop = $('#ntfPop');
    if (pop && !pop.hidden) ntfList();
  }
  function ntfList() {
    const when = ts => new Date(ts * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    $('#ntfPop').innerHTML = `<div class="ntf-h"><b>Уведомления</b><button type="button" class="link-btn" id="ntfRead">прочитать все</button></div>
      ${NTF.length ? `<ul class="ntf-list">${NTF.slice(0, 40).map((x, i) => `<li class="${x.ts > ntfSeen ? 'new' : ''}${x.kind === 'sus' ? ' warn' : ''}" data-ntf="${i}">
        <span class="ntf-ico">${NTF_KINDS[x.kind]}</span><div><b>${esc(x.name)}</b> ${esc(x.text)}<small>${when(x.ts)}</small></div></li>`).join('')}</ul>`
        : '<p class="adm-hint">Пока ничего нового. Здесь появятся сданные работы, обращения в техподдержку и подозрительные ответы.</p>'}`;
  }
  function ntfReadAll() {
    ntfSeen = Math.max(ntfSeen, ...NTF.map(x => x.ts), Date.now() / 1000);
    try { localStorage.setItem(NTF_KEY, ntfSeen); } catch (e) { /* */ }
    ntfRender();
  }
  $('#ntfBtn')?.addEventListener('click', e => {
    e.stopPropagation();
    const pop = $('#ntfPop');
    pop.hidden = !pop.hidden;
    if (!pop.hidden) ntfList();
  });
  $('#ntfPop')?.addEventListener('click', e => {
    e.stopPropagation();
    if (e.target.closest('#ntfRead')) { ntfReadAll(); ntfList(); return; }
    const li = e.target.closest('[data-ntf]');
    if (!li) return;
    const x = NTF[+li.dataset.ntf];
    $('#ntfPop').hidden = true;
    ntfReadAll();
    if (x.kind === 'support') go('site');
    else if (x.sid && typeof openStudent === 'function') openStudent(x.sid);
    else go('feed');
  });
  document.addEventListener('click', () => { const p = $('#ntfPop'); if (p) p.hidden = true; });

  // ------------------------------------------------------------ история версий (changelog.js): для учителя и для учеников
  const CL = window.EGE_CHANGELOG || { student: [], teacher: [] };
  const CL_NOW = (CL.teacher[0] || CL.student[0] || [''])[0];
  let verKind = 'teacher', verLoading = false, verError = '';
  if ($('#admVerBtn')) $('#admVerBtn').textContent = `Версия ${CL_NOW} · что нового`;
  function renderVer(kind) {
    verKind = kind;
    const list = CL[kind] || [];
    $$('#verModal [data-ver]').forEach(b => b.classList.toggle('on', b.dataset.ver === kind));
    const ul = arr => `<ul>${arr.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
    $('#verBody').innerHTML = `<p class="adm-hint">${kind === 'teacher' ? 'Что менялось в панели учителя — с версии 1.0.0.' : 'Что видят ученики в «Что нового» на сайте.'}</p>
      ${verLoading ? '<p role="status" class="adm-hint">Загружаю предыдущие версии…</p>' : ''}${verError ? `<p role="alert">${esc(verError)} <button type="button" class="link-btn" data-ver-retry>Повторить</button></p>` : ''}
      <div class="ver-list">${list.map(([v, d, added, changed], i) => `<section class="ver-item">
        <h3><b>${esc(v)}</b> <span class="muted">${esc(d)}</span>${i === 0 ? ' <span class="ver-now">сейчас</span>' : ''}</h3>
        ${(added || []).length ? `<div class="ver-k ver-add">Добавлено</div>${ul(added)}` : ''}
        ${(changed || []).length ? `<div class="ver-k ver-chg">Изменено</div>${ul(changed)}` : ''}</section>`).join('')}</div>`;
  }
  async function loadVersionHistory() {
    verLoading = !!window.EgeLoadChangelog; verError = '';
    renderVer(verKind);
    try { if (window.EgeLoadChangelog) await window.EgeLoadChangelog(); }
    catch (error) { verError = error.message; }
    finally { verLoading = false; if (!$('#verModal').hidden) renderVer(verKind); }
  }
  $('#admVerBtn')?.addEventListener('click', () => { verKind = 'teacher'; $('#verModal').hidden = false; loadVersionHistory(); });
  $('#verModal').addEventListener('click', e => {
    if (e.target.closest('[data-ver-retry]')) return loadVersionHistory();
    const b = e.target.closest('[data-ver]');
    if (b) return renderVer(b.dataset.ver);
    if (e.target.id === 'verModal' || e.target.closest('.fm-close')) $('#verModal').hidden = true;
  });

  // ------------------------------------------------------------ обзор выбранного класса
  const overviewKey = () => `egeAdmin.lastClass.${ME.id}.${ME.created || ME.login}`;
  let overviewVersion = 0, overviewData = null, overviewDone = false, overviewTarget = null;
  const overviewClosed = a => !!(a.closed || (a.due && a.due * 1000 <= Date.now()));
  const overviewToday = a => !overviewClosed(a) && a.due && new Date(a.due * 1000).toDateString() === new Date().toDateString();
  function rememberClass(id) { try { localStorage.setItem(overviewKey(), String(id)); } catch (e) { /* хранилище недоступно */ } }
  async function loadOverview(cid) {
    const request = ++overviewVersion, box = $('#overviewBody');
    overviewData = null;
    box.innerHTML = '<p class="adm-empty" role="status">Загружаю обзор класса…</p>';
    try {
      await fetchClasses();
      if (request !== overviewVersion || tab !== 'overview') return;
      let saved;
      try { saved = localStorage.getItem(overviewKey()); } catch (e) { /* первый вход */ }
      const cl = classes.find(c => String(c.id) === String(cid || saved)) || classes.find(c => c.teacher_id === ME.id) || classes[0];
      if (!cl) {
        box.innerHTML = `<div class="adm-box ov-empty"><h2>Начните с первого класса</h2><p class="adm-hint">Создайте класс, добавьте учеников и выдайте первую работу. Здесь появятся задания и результаты.</p>
          <button type="button" class="btn primary" data-ov-go="classes">Создать класс</button></div>`;
        return;
      }
      const [s, a] = await Promise.all([api('students?class_id=' + cl.id), api('assignments?class_id=' + cl.id)]);
      if (request !== overviewVersion || tab !== 'overview') return;
      rememberClass(cl.id);
      overviewData = { cl, students: s.students || [], assignments: a.assignments || [], batches: a.batches || [] };
      renderOverview();
    } catch (e) {
      if (request === overviewVersion && tab === 'overview' && e.status !== 401)
        box.innerHTML = `<div class="adm-box ov-empty"><h2>Не удалось загрузить обзор</h2><p class="adm-hint">${esc(e.message)}</p><button type="button" class="btn" data-ov-retry>Попробовать снова</button></div>`;
    }
  }
  function renderOverview() {
    if (!overviewData || tab !== 'overview') return;
    const { cl, students: ss, assignments: aa, batches } = overviewData;
    const active = aa.filter(a => !overviewClosed(a)).sort((a, b) => (a.due || Infinity) - (b.due || Infinity) || b.created - a.created);
    const done = aa.filter(overviewClosed).sort((a, b) => (b.closed || b.due || b.created) - (a.closed || a.due || a.created));
    const today = active.filter(overviewToday), attempts = ss.reduce((n, s) => n + (s.total || 0), 0);
    const week = ss.reduce((n, s) => n + (s.week || 0), 0), forecasts = ss.filter(s => s.forecast != null);
    const work = a => {
      const progress = a.progress || [], total = a.tasks.length;
      const finished = progress.filter(p => p.finished || (total && p.done >= total)).length;
      const started = progress.filter(p => p.started || p.done || p.answered).length;
      if (a.kind === 'lab13') return `<article class="ov-work${overviewToday(a) ? ' due' : ''}"><div><b>${esc(a.title)}</b>
        <small>Лаборатория № 13 · ${a.due ? 'до ' + fmtDate(a.due) : 'без срока'}</small>
        <span class="ov-status">Сдали прогноз: ${finished} из ${progress.length}</span></div>
        <button type="button" class="link-btn" data-ov-results="${a.id}" aria-label="Результаты: ${esc(a.title)}">Результаты →</button></article>`;
      return `<article class="ov-work${overviewToday(a) ? ' due' : ''}"><div><b>${esc(a.title)}</b>
        <small>${esc((KINDS[a.kind] || KINDS.self).name)} · ${total} ${plural(total, 'задание', 'задания', 'заданий')} · ${a.due ? 'до ' + fmtDate(a.due) : 'без срока'}</small>
        <span class="ov-status">${overviewToday(a) ? '<span class="ov-due">Сдать сегодня</span> ' : ''}${!progress.length ? 'В классе пока нет учеников' : finished ? `Решили все задания: ${finished} из ${progress.length}` : started ? `Есть верные решения: ${started} из ${progress.length}` : 'Пока нет верных решений'}</span></div>
        <button type="button" class="link-btn" data-ov-results="${a.id}" aria-label="Результаты: ${esc(a.title)}">Результаты →</button></article>`;
    };
    $('#overviewBody').innerHTML = `<div class="ov-head"><div><label class="ov-kicker" for="ovClass">Мой класс</label>
      <select id="ovClass" class="adm-select">${classes.map(c => `<option value="${c.id}"${c.id === cl.id ? ' selected' : ''}>${esc(c.name)}${ME.is_main && c.teacher_id !== ME.id ? ' · ' + esc(c.teacher || '') : ''}</option>`).join('')}</select>
      <p class="adm-hint">${ss.length} ${plural(ss.length, 'ученик', 'ученика', 'учеников')} · ${active.length} ${plural(active.length, 'текущая работа', 'текущие работы', 'текущих работ')}</p></div>
      <div class="ov-actions"><button type="button" class="btn primary" data-ov-build>+ Выдать работу</button>
        <button type="button" class="btn ghost" data-ov-class="members">Управление классом</button></div></div>
      ${today.length ? `<div class="ov-notice"><span>Сегодня срок сдачи: ${today.length} ${plural(today.length, 'работа', 'работы', 'работ')}</span><button type="button" class="link-btn" data-ov-results="${today[0].id}">Открыть →</button></div>` : ''}
      <div class="ov-metrics"><div class="adm-box"><b>${ss.length}</b><span>Учеников</span></div><div class="adm-box"><b>${active.length}</b><span>Текущие работы класса</span></div>
        <div class="adm-box"><b>${attempts ? week : 'Нет попыток'}</b><span>${attempts ? 'Ответов за 7 дней' : 'Результаты появятся после решения'}</span></div></div>
      <div class="ov-grid"><div class="ov-column"><section class="adm-box ov-works"><div class="ov-section-head"><h3>Работы класса</h3><div class="ov-tabs" aria-label="Статус работ">
        <button type="button" data-ov-status="active" aria-pressed="${!overviewDone}" class="${overviewDone ? '' : 'on'}">Текущие ${active.length}</button>
        <button type="button" data-ov-status="done" aria-pressed="${overviewDone}" class="${overviewDone ? 'on' : ''}">Завершённые ${done.length}</button></div></div>
        ${(overviewDone ? done : active).slice(0, 6).map(work).join('') || `<p class="adm-empty">${overviewDone ? 'Завершённых работ пока нет.' : 'Текущих работ нет. Выдайте новую подборку классу.'}</p>`}
        ${(overviewDone ? done : active).length > 6 ? '<button type="button" class="link-btn" data-ov-class="asg">Все работы →</button>' : ''}
        ${batches.length ? `<p class="ov-personal"><button type="button" class="link-btn" data-ov-class="asg">Личные подборки учеников: ${batches.length} →</button></p>` : ''}</section>
        <section class="adm-box"><div class="ov-section-head"><h3>Ученики</h3><button type="button" class="link-btn" data-ov-class="members">Все ${ss.length} →</button></div>
          ${ss.slice().sort((a, b) => a.name.localeCompare(b.name, 'ru')).slice(0, 5).map(s => `<div class="ov-student"><button type="button" class="task-link" data-ov-student="${s.id}">${esc(s.name)}</button><small>${s.total ? `${s.week || 0} ответов за неделю` : 'Пока нет решений'}</small></div>`).join('') || '<p class="adm-hint">Добавьте учеников в класс, чтобы видеть их результаты.</p>'}</section></div>
        <div class="ov-column">
          <section class="adm-box ov-progress"><h3>Прогресс класса</h3>${attempts ? `<b class="ov-forecast">${forecasts.length ? Math.round(forecasts.reduce((n, s) => n + s.forecast, 0) / forecasts.length) + ' / 100' : 'Прогноз ещё не готов'}</b><p class="adm-hint">${forecasts.length ? `Средний прогноз по ${forecasts.length} из ${ss.length} учеников.` : 'Нужно больше ответов для прогноза балла.'}</p><button type="button" class="link-btn" data-ov-class="digest">Открыть сводку →</button>` : '<b class="ov-no-data">Недостаточно данных</b><p class="adm-hint">После первых решений здесь появится прогресс класса.</p>'}</section></div></div>`;
  }
  $('#overviewBody').addEventListener('change', e => { if (e.target.id === 'ovClass') { overviewDone = false; loadOverview(+e.target.value); } });
  $('#overviewBody').addEventListener('click', e => {
    const t = e.target;
    if (t.closest('[data-ov-retry]')) { loadOverview(); return; }
    const route = t.closest('[data-ov-go]');
    if (route) { go(route.dataset.ovGo); return; }
    if (!overviewData) return;
    const cl = overviewData.cl, status = t.closest('[data-ov-status]');
    if (status) { overviewDone = status.dataset.ovStatus === 'done'; renderOverview(); return; }
    if (t.closest('[data-ov-build]')) { openBuilderFor(cl.id); return; }
    const st = t.closest('[data-ov-student]');
    if (st) { openStudent(+st.dataset.ovStudent); return; }
    const result = t.closest('[data-ov-results]'), pane = t.closest('[data-ov-class]');
    if (result || pane) {
      curClass = { id: cl.id }; clsPane = result ? 'asg' : pane.dataset.ovClass;
      overviewTarget = result ? { cid: cl.id, id: +result.dataset.ovResults } : null;
      go('classes'); return;
    }
  });

  // ------------------------------------------------------------ МЦКО: работы классам и банк заданий
  let mkTab = 'works', MKW = null, MKB = null, mkType = 1, mkOpenWork = null;
  const mkDate = t => t ? new Date(t * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  async function mkLoad() {
    $$('[data-mk-tab]').forEach(b => b.classList.toggle('on', b.dataset.mkTab === mkTab));
    const box = $('#mkBody');
    try {
      if (mkTab === 'works') { MKW = await api('mcko/works'); mkOpenWork ? mkResults(mkOpenWork) : mkWorks(); }
      else { MKB = await api('mcko/bank'); mkBank(); }
    } catch (e) { if (e.status !== 401) box.innerHTML = `<p class="adm-empty">${esc(e.message)}</p>`; }
  }
  function mkWorks() {
    const d = MKW, cls = d.classes;
    const opts = cls.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    $('#mkBody').innerHTML = `
      <div class="adm-box mk-new">
        <h3 class="adm-h3">Выдать работу классу</h3>
        ${cls.length ? `<div class="mk-quick"><label>Класс<select class="inp" id="mkClass">${opts}</select></label>
          <button type="button" class="btn primary" data-mk="random">Выдать случайный вариант</button>
          <span class="adm-hint">каждому ученику — свой: по случайному заданию на каждый номер, 60 минут, одна попытка</span></div>
        <details class="mk-more"><summary>Другие настройки работы</summary>
          <div class="mk-form">
            <label>Название<input class="inp" id="mkTitle" maxlength="120" placeholder="Тренировочная работа МЦКО"></label>
            <label>Вариант<select class="inp" id="mkMode"><option value="random">Каждому свой (случайный)</option>${d.variants.map(v => `<option value="${v}">Вариант ${v} — один на всех</option>`).join('')}</select></label>
            <label>Время, минут<input class="inp" id="mkMin" type="number" min="5" max="240" value="60"></label>
            <label>Попыток<input class="inp" id="mkTries" type="number" min="1" max="10" value="1"></label>
            <label>Принимать до (необязательно)<input class="inp" id="mkCloses" type="datetime-local"></label>
            <label class="mk-check"><input type="checkbox" id="mkHide"> Открыть баллы и начислить награды позже, вручную</label>
            <button type="button" class="btn primary" data-mk="create">Выдать работу</button>
          </div></details>`
        : '<p class="adm-hint">Сначала создайте класс во вкладке «Классы» — работы выдаются классу.</p>'}
        <p class="adm-hint">Ученик увидит работу в разделе «МЦКО» на своей главной, введёт фамилию, имя и класс и начнёт выполнение. Время идёт на сервере: перезагрузка страницы его не сбрасывает, по истечении работа сдаётся сама.</p>
      </div>
      <h3 class="adm-h3">Выданные работы</h3>
      ${d.works.length ? `<div class="adm-table-wrap"><table class="adm-table mk-works"><thead><tr><th>Работа</th><th>Класс</th><th>Вариант</th><th class="num">Сдали</th><th class="num">Средний балл</th><th>Статус</th><th></th></tr></thead><tbody>
        ${d.works.map(w => `<tr><td class="name"><button type="button" class="link-btn" data-mk-res="${w.id}">${esc(w.title)}</button><small>${mkDate(w.created)} · ${w.minutes} мин${w.tries > 1 ? ` · ${w.tries} попыток` : ''}</small></td>
          <td>${esc(w.cls || '—')}</td><td>${w.mode === 'fixed' ? `№${w.variant} на всех` : 'каждому свой'}</td>
          <td class="num">${w.finished} из ${w.pupils}${w.started > w.finished ? `<small>идут: ${w.started - w.finished}</small>` : ''}</td>
          <td class="num" title="По лучшему результату каждого ученика">${w.avg == null ? '—' : w.mode === 'fixed' ? `${w.avg} / ${w.max}` : `${w.avg_pct}%`}</td>
          <td>${w.open ? '<span class="mk-chip good">открыта</span>' : '<span class="mk-chip">закрыта</span>'}</td>
          <td class="num mk-act"><button type="button" class="btn ghost" data-mk-res="${w.id}">Результаты</button>
            <button type="button" class="link-btn" data-mk-st="${w.id}" data-open="${w.open ? 0 : 1}">${w.open ? 'Закрыть' : 'Открыть'}</button></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="adm-empty">Работ пока нет. Выдайте первую — кнопкой «Выдать случайный вариант».</p>'}`;
  }
  async function mkResults(id) {
    mkOpenWork = id;
    const box = $('#mkBody');
    let d;
    try { d = await api('mcko/results?id=' + id); } catch (e) { if (e.status !== 401) box.innerHTML = `<p class="adm-empty">${esc(e.message)}</p>`; return; }
    const w = d.work, rows = d.rows, n = Math.max(0, ...rows.map(r => r.tasks.length));
    const cell = t => `<td class="num mk-cell ${t.points >= t.max ? 'ok' : t.points ? 'part' : (t.answer || []).some(x => String(x).trim()) ? 'bad' : 'none'}"
      title="№${t.type} · ${esc(t.topic)}${t.variant ? ` · вар. ${t.variant}` : ''}\nОтвет: ${esc((t.answer || []).join(', ') || '—')}\nВерно: ${esc((t.key || []).join(', '))}">${t.points}</td>`;
    box.innerHTML = `<div class="mk-res-head"><button type="button" class="link-btn" data-mk-back>← Все работы</button>
        <h3 class="adm-h3">${esc(w.title)} <span class="adm-hint">${esc(w.cls || '')} · ${w.minutes} мин · максимум ${w.max} ${pluralRu(w.max, 'балл', 'балла', 'баллов')}</span></h3>
        <span class="mk-res-btns">${w.show_result ? '' : `<button type="button" class="btn" data-mk-publish="${w.id}">Открыть баллы и начислить награды</button>`}<a class="btn ghost" href="api/admin/mcko/results.csv?id=${w.id}">Скачать CSV</a>
          <button type="button" class="btn ghost" data-mk-st="${w.id}" data-open="${w.open ? 0 : 1}">${w.open ? 'Закрыть приём' : 'Открыть снова'}</button>
          <button type="button" class="link-btn danger" data-mk-del="${w.id}">Удалить работу</button></span></div>
      ${rows.length ? `<div class="adm-table-wrap"><table class="adm-table mk-res"><thead><tr><th>Ученик</th><th>Класс</th><th>Сдано</th><th class="num">Баллы</th>${Array.from({ length: n }, (_, i) => `<th class="num">${i + 1}</th>`).join('')}</tr></thead><tbody>
        ${rows.map(r => `<tr><td class="name">${esc(r.fio || r.student)}${r.fio && r.fio !== r.student ? `<small>аккаунт: ${esc(r.student)}</small>` : ''}${r.try > 1 ? `<small>попытка ${r.try}</small>` : ''}</td>
          <td>${esc(r.klass || '')}</td><td>${r.finished ? mkDate(r.finished) + (r.reason === 'time' ? '<small>время вышло</small>' : '') : `<span class="mk-chip">идёт · до ${mkDate(r.deadline)}</span>`}</td>
          <td class="num"><b>${r.finished ? r.score : '—'}</b> / ${r.max}</td>${r.tasks.map(cell).join('')}</tr>`).join('')}</tbody></table></div>
        <p class="adm-hint">Наведите на клетку — увидите ответ ученика и верный ответ. Зелёный — верно, жёлтый — частично, красный — неверно, серый — нет ответа.</p>`
        : '<p class="adm-empty">Пока никто не начал эту работу.</p>'}`;
  }
  function mkBank() {
    const d = MKB, types = [...new Set([...d.types, ...d.own.map(q => q.type)])].sort((a, b) => a - b);
    if (!types.includes(mkType)) mkType = types[0] || 1;
    const list = [...d.bank.filter(q => q.type === mkType), ...d.own.filter(q => q.type === mkType)];
    const on = list.filter(q => !q.off).length;
    $('#mkBody').innerHTML = `<h3 class="adm-h3">${esc(d.title || 'Информатика · банк заданий')}</h3><p class="adm-hint">${esc(d.description || '')} Отключённые задания не попадают в случайные варианты. Свои задания добавляются к номеру и выпадают наравне с заданиями банка.</p>
      <div class="mk-types">${types.map(t => `<button type="button" class="mk-chip${t === mkType ? ' on' : ''}" data-mk-type="${t}">№${t}</button>`).join('')}</div>
      <div class="mk-bank-head"><h3 class="adm-h3">№${mkType}. ${esc(d.topics[mkType] || 'Свои задания')} <span class="adm-hint">в работе: ${on} из ${list.length}</span></h3>
        <button type="button" class="btn" data-mk="new-task">+ Своё задание</button></div>
      <div id="mkTaskForm"></div>
      <div class="mk-bank">${list.map(q => `<article class="mk-q${q.off ? ' off' : ''}">
        <header><b>${q.custom ? 'Своё задание' : `Разновидность ${q.variant}`}</b><span class="adm-hint">${q.max} ${pluralRu(q.max, 'балл', 'балла', 'баллов')}</span>
          <label class="mk-check"><input type="checkbox" data-mk-off="${esc(q.id)}" ${q.off ? '' : 'checked'}> в работе</label>
          ${q.custom ? `<button type="button" class="link-btn" data-mk-edit="${q.db_id}">изменить</button><button type="button" class="link-btn danger" data-mk-rm="${q.db_id}">удалить</button>` : ''}</header>
        <div class="mk-html">${q.html}</div>
        <p class="mk-key"><b>Ответ:</b> ${esc(q.key.join(' · '))}${q.file ? ` · <a href="api/admin/mcko/file?q=${esc(q.id)}">${esc(q.file)}</a>` : ''}</p>
        ${q.solution ? `<details><summary>Решение</summary><p>${esc(q.solution)}</p></details>` : ''}</article>`).join('') || '<p class="adm-empty">Заданий этого номера нет.</p>'}</div>`;
    $$('#mkBody .mk-html input').forEach(i => { i.disabled = true; });
  }
  function mkTaskForm(q) {
    $('#mkTaskForm').innerHTML = `<div class="adm-box mk-form-box"><h3 class="adm-h3">${q ? 'Изменить задание' : 'Новое задание'}</h3><div class="mk-form">
      <label>Номер задания<input class="inp" id="mkTNum" type="number" min="1" max="30" value="${q ? q.type : mkType}"></label>
      <label>Тема<input class="inp" id="mkTTopic" maxlength="80" value="${esc(q ? q.topic : MKB.topics[mkType] || '')}"></label>
      <label class="wide">Условие (пустая строка — новый абзац)<textarea class="inp" id="mkTText" rows="5" maxlength="4000">${esc(q ? q.text : '')}</textarea></label>
      <label>Ответ: по строке на каждое поле, варианты через «|»<textarea class="inp" id="mkTKey" rows="2" maxlength="600">${esc(q ? q.key.join('\n') : '')}</textarea></label>
      <label>Баллов<input class="inp" id="mkTPts" type="number" min="1" max="10" value="${q ? q.points : 1}"></label>
      <label class="mk-check"><input type="checkbox" id="mkTPart" ${q && q.partial ? 'checked' : ''}> по баллу за каждое верное поле</label>
      <label class="wide">Решение (видите только вы)<textarea class="inp" id="mkTSol" rows="2" maxlength="2000">${esc(q ? q.solution : '')}</textarea></label>
      <span class="mk-form-btns"><button type="button" class="btn primary" data-mk="save-task" data-id="${q ? q.db_id : ''}">Сохранить</button><button type="button" class="link-btn" data-mk="cancel-task">Отмена</button></span></div></div>`;
    $('#mkTText').focus();
  }
  $$('[data-mk-tab]').forEach(b => b.addEventListener('click', () => { mkTab = b.dataset.mkTab; mkOpenWork = null; mkLoad(); }));
  $('#mkBody').addEventListener('change', async e => {
    const off = e.target.closest('[data-mk-off]');
    if (!off) return;
    try { await api('mcko/off', { q: off.dataset.mkOff, off: !off.checked }); off.closest('.mk-q').classList.toggle('off', !off.checked);
      const q = [...MKB.bank, ...MKB.own].find(x => x.id === off.dataset.mkOff); if (q) q.off = !off.checked; }
    catch (err) { off.checked = !off.checked; toast(err.message); }
  });
  $('#mkBody').addEventListener('click', async e => {
    const b = e.target.closest('[data-mk], [data-mk-res], [data-mk-st], [data-mk-publish], [data-mk-del], [data-mk-back], [data-mk-type], [data-mk-edit], [data-mk-rm]');
    if (!b) return;
    try {
      if (b.dataset.mkPublish) {
        const id = +b.dataset.mkPublish;
        await api('mcko/work/publish', { id });
        toast('Баллы открыты. Заработанные монеты начислены.');
        await mkResults(id);
        return;
      }
      if (b.dataset.mkRes) { await mkResults(+b.dataset.mkRes); return; }
      if ('mkBack' in b.dataset) { mkOpenWork = null; mkLoad(); return; }
      if (b.dataset.mkType) { mkType = +b.dataset.mkType; mkBank(); return; }
      if (b.dataset.mkSt) { await api('mcko/work/status', { id: +b.dataset.mkSt, open: b.dataset.open === '1' }); toast(b.dataset.open === '1' ? 'Работа снова открыта' : 'Приём закрыт: новые попытки начать нельзя, начатые идут до своего срока'); mkLoad(); return; }
      if (b.dataset.mkDel) { if (!confirm('Удалить работу вместе с результатами учеников? Это нельзя отменить.')) return; await api('mcko/work/delete', { id: +b.dataset.mkDel }); mkOpenWork = null; toast('Работа удалена'); mkLoad(); return; }
      if (b.dataset.mkEdit) { mkTaskForm(MKB.own.find(q => q.db_id === +b.dataset.mkEdit)); return; }
      if (b.dataset.mkRm) { if (!confirm('Удалить своё задание? Из уже начатых работ оно пропадёт.')) return; await api('mcko/task/delete', { id: +b.dataset.mkRm }); mkLoad(); return; }
      const k = b.dataset.mk;
      if (k === 'random') {
        b.disabled = true;
        await api('mcko/work', { class_id: +$('#mkClass').value, mode: 'random' });
        toast('Работа выдана — ученики увидят её в разделе «МЦКО»'); mkLoad();
      } else if (k === 'create') {
        const mode = $('#mkMode').value, closes = $('#mkCloses').value;
        await api('mcko/work', { class_id: +$('#mkClass').value, title: $('#mkTitle').value, mode: mode === 'random' ? 'random' : 'fixed', variant: +mode || null,
          minutes: +$('#mkMin').value, tries: +$('#mkTries').value, hide_result: $('#mkHide').checked, closes: closes ? new Date(closes).getTime() / 1000 : null });
        toast('Работа выдана'); mkLoad();
      } else if (k === 'new-task') mkTaskForm(null);
      else if (k === 'cancel-task') $('#mkTaskForm').innerHTML = '';
      else if (k === 'save-task') {
        const r = await api('mcko/task', { id: +b.dataset.id || null, num: +$('#mkTNum').value, topic: $('#mkTTopic').value, text: $('#mkTText').value,
          key: $('#mkTKey').value, points: +$('#mkTPts').value, partial: $('#mkTPart').checked, solution: $('#mkTSol').value });
        if (r.ok) { mkType = +$('#mkTNum').value; toast('Задание сохранено'); MKB = await api('mcko/bank'); mkBank(); }
      }
    } catch (err) { b.disabled = false; if (err.status !== 401) toast(err.message); }
  });

  // Открытия моделей и отладчика, а также решения лаборатории ошибок приходят одним отчётом.
  let labStats = null;
  let labRequest = null;
  const labColumns = {
    models: ['Открыто моделей', 'Последнее открытие'],
    trace: ['Последнее открытие отладчика'],
    bugs: ['Начато задач', 'Решено', 'Проверено сервером'],
  };
  function renderLabStats(kind, data) {
    const query = $('#' + kind + 'Find').value.trim().toLowerCase();
    const columns = labColumns[kind];
    const rows = data.students.filter(s => s.name.toLowerCase().includes(query)).map(s => {
      let values;
      if (kind === 'models') values = [s.models + ' / ' + data.model_total, s.models_last ? fmtWhen(s.models_last) : '—'];
      else if (kind === 'trace') values = [s.code_last ? fmtWhen(s.code_last) : '—'];
      else values = [s.bugs + ' / ' + data.bugs_total, s.bugs_ok, s.bugs_verified];
      return `<tr><td class="name">${esc(s.name)}<small>${esc(s.class || 'без класса')}</small></td>
        ${values.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`;
    });
    const empty = query ? 'Никого не найдено' : 'Пока нет учеников с доступом или записанными занятиями.';
    $('#' + kind + 'Body').innerHTML = `<div class="adm-table-wrap"><table class="adm-table cp-table">
      <thead><tr><th>Ученик</th>${columns.map(c => `<th>${c}</th>`).join('')}</tr></thead>
      <tbody>${rows.join('') || `<tr><td colspan="${columns.length + 1}" class="adm-empty">${empty}</td></tr>`}</tbody></table></div>`;
  }
  async function loadLabStats(refresh = false) {
    if (refresh) labStats = null;
    const reports = () => Object.keys(labColumns).filter(k => $(`[data-learning-report="${k}"]`).open);
    if (!labStats) {
      const request = labRequest || (labRequest = learningApi('lab/stats'));
      try {
        const data = await request;
        if (labRequest !== request) return;
        labStats = data;
      } catch (err) {
        if (labRequest === request && err.status !== 401) {
          reports().forEach(k => { $('#' + k + 'Body').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; });
        }
        return;
      } finally {
        if (labRequest === request) labRequest = null;
      }
    }
    reports().forEach(k => renderLabStats(k, labStats));
  }
  Object.keys(labColumns).forEach(k => {
    $('#' + k + 'Find').addEventListener('input', () => { if (labStats) renderLabStats(k, labStats); });
    $('#' + k + 'Reload').addEventListener('click', () => loadLabStats(true));
  });
  const learningReports = {
    course: loadCourseProgress, pyc: loadPyc, ard: loadArd,
    models: loadLabStats, trace: loadLabStats, bugs: loadLabStats,
  };
  const lab13Form = $('#lab13AssignForm'), lab13Open = $('#lab13AssignOpen');
  const lab13Class = $('#lab13AssignClass'), lab13Due = $('#lab13AssignDue');
  const lab13Status = $('#lab13AssignStatus'), lab13Journal = $('#lab13AssignJournal');
  let lab13FormVersion = 0, lab13Pending = null;

  function closeLab13Form() {
    ++lab13FormVersion;
    lab13Form.hidden = true;
    lab13Open.disabled = false;
    lab13Open.textContent = 'Назначить классу';
    lab13Open.setAttribute('aria-expanded', 'false');
    lab13Status.textContent = '';
    lab13Journal.hidden = true;
    $('#lab13AssignNewClass').hidden = true;
  }
  async function openLab13Form() {
    closeLab13Form();
    const version = lab13FormVersion;
    lab13Open.setAttribute('aria-expanded', 'true');
    lab13Open.textContent = 'Отмена';
    lab13Form.hidden = false;
    $('#lab13AssignFields').disabled = true;
    lab13Class.replaceChildren();
    lab13Due.value = '';
    lab13Due.min = todayIso();
    lab13Status.textContent = 'Загружаю классы…';
    try {
      const { classes } = await learningApi('classes');
      if (version !== lab13FormVersion) return;
      if (!classes.length) {
        lab13Status.textContent = 'Для выдачи работы нужен класс.';
        $('#lab13AssignNewClass').hidden = false;
        if (tab === 'learning') $('#lab13AssignNewClass').focus();
        return;
      }
      if (classes.length > 1) lab13Class.add(new Option('Выберите класс', ''));
      for (const c of classes) lab13Class.add(new Option(c.name, c.id));
      $('#lab13AssignFields').disabled = false;
      lab13Status.textContent = '';
      if (tab === 'learning') lab13Class.focus();
    } catch (err) {
      if (version !== lab13FormVersion || err.status === 401) return;
      closeLab13Form();
      lab13Status.textContent = err.status ? err.message : 'Не удалось загрузить классы. Проверьте соединение и попробуйте ещё раз.';
      if (tab === 'learning') lab13Open.focus();
    }
  }
  lab13Open.addEventListener('click', () => {
    if (lab13Form.hidden) openLab13Form(); else closeLab13Form();
  });
  lab13Form.addEventListener('submit', async e => {
    e.preventDefault();
    if (lab13Form.hidden || $('#lab13AssignFields').disabled) return;
    const version = lab13FormVersion, class_id = Number(lab13Class.value), due = dueTs(lab13Due.value);
    const name = lab13Class.selectedOptions[0].textContent;
    if (!lab13Pending || lab13Pending.class_id !== class_id || lab13Pending.due !== due) {
      const request_id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      lab13Pending = { class_id, due, request_id };
    }
    $('#lab13AssignFields').disabled = lab13Open.disabled = true;
    lab13Status.textContent = 'Выдаю работу…';
    try {
      await learningApi('assignment/lab13', lab13Pending);
      if (version !== lab13FormVersion) return;
      lab13Pending = null;
      closeLab13Form();
      lab13Status.textContent = `Работа выдана классу «${name}».`;
      lab13Journal.dataset.classId = class_id;
      lab13Journal.hidden = false;
      if (tab === 'learning') lab13Journal.focus();
    } catch (err) {
      if (version !== lab13FormVersion) return;
      $('#lab13AssignFields').disabled = lab13Open.disabled = false;
      if (err.status !== 401) lab13Status.textContent = err.status ? err.message : 'Нет ответа от сервера. Проверьте соединение и повторите выдачу.';
    }
  });
  lab13Journal.addEventListener('click', () => {
    curClass = { id: Number(lab13Journal.dataset.classId) };
    clsPane = 'journal';
    go('classes');
  });
  $('#lab13AssignNewClass').addEventListener('click', () => { go('classes'); $('#classNewName').focus(); });

  function openAdminStart() {
    if (new URLSearchParams(location.search).get('assign') === 'lab13') {
      go('models');
      openLab13Form();
    } else go('overview');
  }
  function resetLearningReports() {
    labRequest = null;
    labStats = null;
    lab13Pending = null;
    closeLab13Form();
    for (const state of [CP, PYA, ARD]) {
      state.d = null;
      state.open = null;
      state.detail = {};
    }
    $$('#view-learning [data-learning-report]').forEach(panel => {
      panel.open = false;
      panel.querySelector('[id$="Find"]').value = '';
      panel.querySelector('[id$="Body"]').innerHTML = '<p class="adm-hint">Загружаю…</p>';
    });
  }
  $$('#view-learning [data-learning-report]').forEach(panel => {
    panel.addEventListener('toggle', () => {
      if (panel.open && tab === 'learning') learningReports[panel.dataset.learningReport]();
    });
  });

  // ------------------------------------------------------------ вкладки
  let tab = 'overview';
  let backTab = 'overview';            // куда вернуться из карточки ученика
  const MAIN_ONLY_TABS = ['gifts', 'econ', 'supply', 'teachers', 'site', 'errors', 'access', 'security'];
  function go(t) {
    const report = Object.hasOwn(learningReports, t) ? t : null;
    if (report) t = 'learning';
    if (MAIN_ONLY_TABS.includes(t) && !ME.is_main) t = 'overview';   // экономика, подарки и сервис сайта — только главный учитель
    ++studentLoadVersion;                 // ответ старой карточки не должен возвращать из другого раздела
    if (t !== 'student') studentLoadId = null;
    if (t !== 'classes') document.body.classList.remove('jr-full');
    if (t !== 'student') backTab = t;
    tab = t;
    if (['comp', 'gifts', 'econ', 'supply'].includes(t)) navMotiv(true);
    $$('#tabs button[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t || (t === 'student' && b.dataset.tab === backTab)));
    ['overview', 'students', 'classes', 'teachers', 'student', 'feed', 'settings', 'site', 'build', 'learning', 'comp', 'gifts', 'econ', 'supply', 'errors', 'tog', 'archive', 'access', 'mcko', 'security', 'im'].forEach(v => { $('#view-' + v).hidden = v !== t; });
    document.body.classList.toggle('builder-open', t === 'build');
    if (t === 'overview') loadOverview();
    if (t === 'tog') loadTog();
    if (t === 'errors') loadErrors(true);
    if (t === 'security') loadSecurity();
    if (t === 'learning' && report) {
      $(`[data-learning-report="${report}"]`).open = true;
    } else if (t !== 'learning') {
      labStats = null;
      labRequest = null;
      $$('#view-learning details[open]').forEach(panel => { panel.open = false; });
    }
    if (t === 'gifts') loadGifts();
    if (t === 'econ') loadEcon();
    if (t === 'supply') loadSupply();
    if (t === 'site') loadSite();
    if (t === 'build') openBuilder();
    if (t === 'archive') loadArchive();
    if (t === 'mcko') mkLoad();
    if (t === 'teachers') loadTeachers();
    if (t === 'students') { loadStudents(); loadVisitors(); }
    if (t === 'classes') loadClasses();
    if (t === 'feed') { $('#feedDot').hidden = true; renderFeed(); }
    if (t === 'settings') loadSettings();
    if (t === 'access') loadAccess();
    if (t === 'im') loadIm();
    if (t === 'comp') loadComp();
    refreshSteps();
    window.scrollTo({ top: 0 });
  }
  $('#tabs').addEventListener('click', e => {
    if (e.target.closest('#navMotiv')) { navMotiv(!!$('#navMotivList').hidden, true); return; }
    const b = e.target.closest('button[data-tab]');
    if (b) go(b.dataset.tab);
  });
  /** Группа «Мотивация учеников» (дуэли, подарки, экономика, тиражи): свёрнута, пока не нужна. */
  function navMotiv(open, remember) {
    $('#navMotivList').hidden = !open;
    $('#navMotiv').setAttribute('aria-expanded', String(open));
    if (remember) { try { localStorage.setItem('egeAdmin.navMotiv', open ? '1' : '0'); } catch (e) { /* нет доступа */ } }
  }
  try { if (localStorage.getItem('egeAdmin.navMotiv') === '1') navMotiv(true); } catch (e) { /* нет доступа */ }
  // ------------------------------------------------------------ совместная работа (общий код и доска)
  const TOGS = { mode: 'both', sel: new Set(), students: [], task: null, taskT: 0, timer: 0 };
  /** Новая вкладка — сразу по нажатию (иначе браузер сочтёт её всплывающим окном), адрес — когда сеанс создан. */
  function togOpen(id, win) {
    const url = `together.html?id=${id}&as=t`;
    if (win && !win.closed) win.location = url;
    else if (!window.open(url, '_blank')) location.href = url;
  }
  async function loadTog() {
    clearInterval(TOGS.timer);
    TOGS.timer = setInterval(() => { if (tab === 'tog' && !document.hidden) togList(); else clearInterval(TOGS.timer); }, 15000);
    try { TOGS.students = (await api('together/students')).students; } catch (e) { if (e.status !== 401) toast(e.message); return; }
    TOGS.sel = new Set([...TOGS.sel].filter(id => TOGS.students.some(s => s.id === id)));
    togStudents();
    togList();
  }
  function togStartLabel() {
    $('#togGo').textContent = TOGS.sel.size ? 'Позвать и открыть сеанс →' : 'Открыть без учеников →';
  }
  function togStudents() {
    togStartLabel();
    const q = $('#togSearch').value.trim().toLowerCase().replace(/ё/g, 'е');
    const ago = ts => !ts ? 'не заходил(а)' : fmtWhen(ts);
    const rows = TOGS.students.filter(s => !q || s.name.toLowerCase().replace(/ё/g, 'е').includes(q));
    $('#togStu').innerHTML = rows.map(s => `<label class="${TOGS.sel.has(s.id) ? 'on' : ''}"><input type="checkbox" value="${s.id}"${TOGS.sel.has(s.id) ? ' checked' : ''}>
      <span>${esc(s.name)}${s.cls ? `<br><small style="color:var(--muted)">${esc(s.cls)}</small>` : ''}</span>
      <span class="st${s.on ? ' live' : ''}">${s.on ? '● на сайте' : esc(ago(s.seen))}</span></label>`).join('')
      || `<p class="tog-hint">${TOGS.students.length ? 'По запросу никого не найдено.' : 'Учеников пока нет. Доску и код можно открыть для себя.'}</p>`;
  }
  $('#togSearch').addEventListener('input', togStudents);
  $('#togStu').addEventListener('change', e => {
    const i = e.target.closest('input[type=checkbox]');
    if (!i) return;
    if (i.checked) TOGS.sel.add(+i.value); else TOGS.sel.delete(+i.value);
    i.closest('label').classList.toggle('on', i.checked);
    togStartLabel();
  });
  $('#togMode').addEventListener('click', e => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    TOGS.mode = b.dataset.m;
    $$('#togMode button').forEach(x => x.classList.toggle('on', x === b));
  });
  $('#togTask').addEventListener('input', () => {
    clearTimeout(TOGS.taskT);
    TOGS.task = null;
    const q = $('#togTask').value.trim();
    $('#togTaskInfo').textContent = '';
    if (!q) return;
    TOGS.taskT = setTimeout(async () => {
      try {
        const d = await api('bank/find?q=' + encodeURIComponent(q));
        if ($('#togTask').value.trim() !== q) return;
        TOGS.task = d.id;
        $('#togTaskInfo').innerHTML = `<b>№ ${esc(numName(d.n))}</b> · ${esc((d.snip || '').slice(0, 140))}`;
      } catch (e) { if ($('#togTask').value.trim() === q) $('#togTaskInfo').textContent = 'Задание не найдено — можно выбрать его уже в сеансе'; }
    }, 350);
  });
  $('#togGo').addEventListener('click', async () => {
    if ($('#togTask').value.trim() && !TOGS.task) return toast('Задание не найдено — очистите поле или выберите задание в сеансе');
    const win = window.open('', '_blank');
    try {
      const d = await api('together/new', { students: [...TOGS.sel], mode: TOGS.mode, task: TOGS.task, title: $('#togTitle').value.trim() });
      togOpen(d.id, win);
      TOGS.sel.clear();
      $('#togTitle').value = '';
      $('#togTask').value = ''; $('#togTaskInfo').textContent = ''; TOGS.task = null;
      togStudents();
      togList();
    } catch (e) { if (win) win.close(); toast(e.message); }
  });
  async function togList() {
    let d;
    try { d = await api('together/list'); } catch (e) { return; }
    const modes = { both: 'код + доска', code: 'код', board: 'доска' };
    $('#togList').innerHTML = d.sessions.length ? d.sessions.map(s => `<div class="tog-row">
        <div class="who">${s.title ? `<b class="tog-title">${esc(s.title)}</b><br>` : ''}<b>${s.students.map(x => `${x.on ? '<i class="dot" title="в сеансе"></i>' : ''}${esc(x.name)}`).join(', ') || 'Только учитель'}</b>
          <div class="meta">${esc(fmtWhen(s.created))} · ${esc(modes[s.mode] || '')}${s.task ? ' · ' + esc(s.task) : ''}${s.pages > 1 ? ` · страниц: ${s.pages}` : ''}</div></div>
        ${s.ended ? '<span class="meta">завершён</span>' : '<span class="live">● идёт</span>'}
        <button type="button" class="btn${s.ended ? '' : ' primary'}" data-tog-open="${s.id}">${s.ended ? 'Посмотреть' : 'Открыть'}</button>
        ${s.ended ? `<button type="button" class="btn" data-tog-again="${s.id}" title="Продолжить работу — код и доска сохранятся">Продолжить</button>`
          : `<button type="button" class="btn ghost" data-tog-end="${s.id}">Завершить</button>`}
        <button type="button" class="link-btn" data-tog-del="${s.id}" title="Удалить сеанс вместе с кодом и доской">Удалить</button>
      </div>`).join('') : '<p class="tog-hint">Сеансов пока не было.</p>';
    TOGS.list = d.sessions;
  }
  $('#togList').addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.togOpen) togOpen(b.dataset.togOpen);
      else if (b.dataset.togEnd) { await api('together/end', { id: +b.dataset.togEnd }); togList(); }
      else if (b.dataset.togAgain) {
        const s = (TOGS.list || []).find(x => x.id === +b.dataset.togAgain);
        const win = window.open('', '_blank');
        await api('together/invite', { id: s.id, students: s.students.map(x => x.id) });
        togOpen(s.id, win);
        togList();
      } else if (b.dataset.togDel) {
        if (!confirm('Удалить сеанс? Код и доска пропадут насовсем.')) return;
        await api('together/delete', { id: +b.dataset.togDel });
        togList();
      }
    } catch (x) { toast(x.message); }
  });

  /** Из класса — в конструктор: черновик для этого класса, по номеру n (если задан). */
  function openBuilderFor(classId, n) {
    if (String(BLD.d.class_id) !== String(classId)) { BLD.d.class_id = String(classId); BLD.d.id = null; BLD.d.students = []; BLD.d.to = 'class'; BLD.members = []; }
    if (n) { BLD.f.n = [String(n)]; BLD.f.c = []; BLD.page = 0; }
    bldSave();
    go('build');
  }

  // ------------------------------------------------------------ гости на сайте (для главного): нажали «Я ученик» или «Я учитель»,
  // смотрят панель гостем. Видны, пока на сайте; ушли — пропадают (сервер держит отметки в памяти, без ФИО).
  const VISIT_TXT = {
    'student:login': ['🎒', 'Гость-ученик', 'открыл окно входа'],
    'student:reg': ['🎒', 'Гость-ученик', 'регистрируется'],
    'student:forgot': ['🎒', 'Гость-ученик', 'восстанавливает пароль'],
    'teacher:signup': ['🧑‍🏫', 'Гость-учитель', 'заполняет регистрацию'],
    'guest:panel': ['👀', 'Учитель в гостевом доступе', 'смотрит панель'],
  };
  let visitorsBusy = false;
  async function loadVisitors() {
    const box = $('#visitorsBox');
    const want = ME && ME.id && ME.is_main && !$('#view-students').hidden && $('#studentsScope').value === 'none';
    if (!want) { box.hidden = true; return; }
    if (visitorsBusy) return;
    visitorsBusy = true;
    try {
      const d = await api('visitors');
      const mins = ts => Math.max(1, Math.round((d.now - ts) / 60));
      const rows = d.visitors.map(v => {
        const [ico, who, what] = VISIT_TXT[v.role + ':' + v.stage] || ['👤', 'Гость', ''];
        const until = v.guest ? ` · доступ до ${new Date(v.guest * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}` : '';
        return `<li class="vis-${v.role}"><span class="vis-ico" aria-hidden="true">${ico}</span><b>${esc(who)}</b> <span>${esc(what)}</span><small>на сайте ${mins(v.since)} мин${until}</small></li>`;
      });
      box.innerHTML = `<div class="vis-head"><span class="vis-dot" aria-hidden="true"></span>Сейчас на сайте без входа${rows.length ? ` · <b>${rows.length}</b>` : ''}
        <span class="adm-hint">видны, пока на сайте; ушли или вошли — пропадают</span></div>`
        + (rows.length ? `<ul>${rows.join('')}</ul>` : '<p class="adm-hint vis-none">Никого: гости появятся здесь, когда нажмут «Я ученик» или «Я учитель» либо откроют панель без регистрации.</p>');
      box.hidden = false;
    } catch (e) { box.hidden = true; }
    finally { visitorsBusy = false; }
  }
  setInterval(() => { if (!document.hidden) loadVisitors(); }, 10000);

  // ------------------------------------------------------------ ученики
  let students = [];
  let studentsLoadVersion = 0;
  let sortKey = 'last', sortAsc = false;
  const picked = new Set();
  async function loadStudents() {
    const request = ++studentsLoadVersion, scope = $('#studentsScope').value;
    try {
      if (!classes.length) await fetchClasses();
      if (request !== studentsLoadVersion || scope !== $('#studentsScope').value) return;
      const d = await api('students?class_id=' + scope);
      if (request !== studentsLoadVersion || scope !== $('#studentsScope').value) return;
      students = d.students.map(s => Object.assign(s, {
        last: s.last_attempt || s.last_seen || 0,
        acc: s.total ? (s.ok1 || 0) / s.total : -1,
      }));
      renderStudents();
    } catch (e) { if (request === studentsLoadVersion && e.status !== 401) toast('Не удалось загрузить учеников: ' + e.message); }
  }
  function renderStudents() {
    const q = $('#studentSearch').value.trim().toLowerCase().replace(/ё/g, 'е');
    let list = students.filter(s => !q || s.name.toLowerCase().replace(/ё/g, 'е').includes(q));
    list.sort((a, b) => {
      const va = a[sortKey], vb = b[sortKey];
      const r = typeof va === 'string' ? va.localeCompare(vb, 'ru') : (va ?? -1) - (vb ?? -1);
      return sortAsc ? r : -r;
    });
    const scope = $('#studentsScope').value;
    $('#studentsTitle').textContent = scope === 'none' ? 'Новые ученики' : 'Все ученики';
    $('#studentsCount').textContent = students.length ? `· ${students.length}` : '';
    $('#studentsEmpty').hidden = students.length > 0;
    $('#studentsTable').hidden = students.length === 0;
    $$('#studentsTable th').forEach(th => {
      th.classList.toggle('sorted', th.dataset.sort === sortKey);
      th.classList.toggle('asc', th.dataset.sort === sortKey && sortAsc);
    });
    $('#studentsTable tbody').innerHTML = list.map(s => {
      const acc = s.total ? s.ok1 / s.total : null;
      const color = acc == null ? '' : acc >= 0.8 ? 'var(--good)' : acc >= 0.5 ? 'var(--mid)' : 'var(--weak)';
      const susp = suspicion(s);
      const cls = classes.find(c => c.id === s.class_id);
      return `<tr class="click${susp.length ? ' susp-row' : ''}" data-id="${s.id}">
        <td class="chk"><input type="checkbox" data-pick="${s.id}" ${picked.has(s.id) ? 'checked' : ''}></td>
        <td class="name">${esc(s.name)}${cls ? ` <span class="chip">${esc(cls.name)}</span>` : ''}${s.no_rank ? ' <span class="chip" title="Убран из рейтингов">🚫 вне рейтингов</span>' : ''}</td>
        <td class="num"><span class="lvl-mini" title="${s.xp || 0} XP">${s.level || 1}</span>${s.cheat ? `<span class="chip weak cheat-chip" title="Перерешивал подборку по кругу ради опыта (лазейка, закрыта). Опыт, набранный с ${fmtWhen(s.cheat[0])} по ${fmtWhen(s.cheat[1])}, срезан.">накрутка</span>` : ''}</td>
        <td class="adm-off muted">${esc(s.teacher || '')}</td>
        <td class="muted">${fmtWhen(s.last)}</td>
        <td class="num">${s.today || ''}</td>
        <td class="num">${s.week || ''}</td>
        <td class="num">${s.total || 0}</td>
        <td class="num">${acc == null ? '<span class="muted">—</span>' : `<span class="acc-bar"><i><b style="width:${pct(acc)}%;background:${color}"></b></i>${pct(acc)}%</span>`}</td>
        <td class="num">${s.bad_week ? `<span style="color:var(--weak)">${s.bad_week}</span>` : ''}</td>
        <td class="num">${s.rev_week || ''}${susp.length ? ` <span class="chip weak susp" title="${esc('Подозрительно: ' + susp.join('; '))}">⚠</span>` : ''}</td>
        <td class="num">${s.away_week ? `<span style="color:var(--review)">${s.away_week}</span>` : ''}</td>
        <td class="num">${s.exam_last != null ? s.exam_last : '<span class="muted">—</span>'}</td>
        <td class="num">${s.forecast != null ? `<b>${s.forecast}</b>` : '<span class="muted">—</span>'}</td>
      </tr>`;
    }).join('');
    renderBulk();
  }
  function renderBulk() {
    $('#bulkBar').hidden = !picked.size;
    $('#bulkCount').textContent = `Выбрано: ${picked.size}`;
    $('#bulkClass').innerHTML = classes.length
      ? classes.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('') + '<option value="0">— без класса —</option>'
      : '<option value="">сначала создайте класс</option>';
  }
  $('#studentsScope').addEventListener('change', () => { picked.clear(); loadStudents(); loadVisitors(); });
  $('#chkAll').addEventListener('change', e => {
    $$('#studentsTable tbody [data-pick]').forEach(c => { c.checked = e.target.checked; picked[e.target.checked ? 'add' : 'delete'](+c.dataset.pick); });
    renderBulk();
  });
  $('#bulkClear').addEventListener('click', () => { picked.clear(); $('#chkAll').checked = false; renderStudents(); });
  $('#bulkMove').addEventListener('click', async () => {
    const cid = $('#bulkClass').value;
    if (cid === '') { go('classes'); return; }
    try {
      await api('class/members', { class_id: +cid || null, students: [...picked] });
      const c = classes.find(x => x.id === +cid);
      toast(c ? `Перенесено в ${c.name}: ${picked.size}` : 'Ученики без класса');
      picked.clear();
      $('#chkAll').checked = false;
      await fetchClasses();
      loadStudents();
    } catch (err) { if (err.status !== 401) toast(err.message); }
  });
  $('#studentSearch').addEventListener('input', renderStudents);
  $('#studentsTable thead').addEventListener('click', e => {
    const th = e.target.closest('th[data-sort]');
    if (!th) return;
    if (sortKey === th.dataset.sort) sortAsc = !sortAsc;
    else { sortKey = th.dataset.sort; sortAsc = th.dataset.sort === 'name'; }
    renderStudents();
  });
  $('#studentsTable tbody').addEventListener('click', e => {
    const box = e.target.closest('[data-pick]');
    if (box) { picked[box.checked ? 'add' : 'delete'](+box.dataset.pick); renderBulk(); return; }
    if (e.target.closest('td.chk')) return;
    const tr = e.target.closest('tr[data-id]');
    if (tr) openStudent(+tr.dataset.id);
  });


  // ------------------------------------------------------------ учителя (главный)
  let editTeacher = null;
  function moderationCell(t) {
    if (t.is_main) return '';
    const g = t.onboarding || {};
    const labels = {pending: 'На модерации', approved: 'Одобрен', rejected: 'Отклонён'};
    return `<div class="t-moderation"><span class="chip ${g.moderation === 'approved' ? 'good' : 'weak'}">${labels[g.moderation] || labels.pending}</span>
      <span class="chip ${g.email_confirmed ? 'good' : 'weak'}">${g.email_confirmed ? 'Почта подтверждена' : 'Почта не подтверждена'}</span>
      ${g.note ? `<p class="t-review-note">${esc(g.note)}</p>` : ''}
      <div class="t-moderation-actions">
        ${g.moderation !== 'approved' ? `<button type="button" class="btn sm" data-tmoderate="${t.id}" data-decision="approved">Одобрить</button>` : ''}
        ${g.moderation !== 'rejected' ? `<button type="button" class="btn sm ghost" data-tmoderate="${t.id}" data-decision="rejected">Отклонить</button>` : ''}
        ${g.moderation !== 'pending' ? `<button type="button" class="link-btn" data-tmoderate="${t.id}" data-decision="pending">На пересмотр</button>` : ''}
      </div></div>`;
  }
  function accessCell(t) {
    const a = t.access || { state: 'full' };
    if (t.is_main) return '<span class="muted">—</span>';
    if (t.onboarding && !t.onboarding.ready) return moderationCell(t) + '<div class="muted t-sub">Все функции закрыты до обеих проверок</div>';
    const ext = `<span class="t-ext"><button type="button" class="btn sm" data-text="${t.id}" data-days="30">+30 дн</button>
      <button type="button" class="btn sm" data-text="${t.id}" data-days="365">+год</button>
      <button type="button" class="btn sm ghost" data-text="${t.id}" data-days="0" title="Без срока">∞</button>
      ${a.state !== 'full' && !a.expired ? `<button type="button" class="link-btn" data-text="${t.id}" data-days="-${Math.ceil(a.left / 86400)}" title="Закрыть доступ сейчас (только чтение)">закрыть</button>` : ''}</span>`;
    let st;
    if (a.state === 'full') st = '<span class="chip good">без срока</span>';
    else if (a.expired) st = `<span class="chip weak">${a.state === 'paid' ? 'оплата' : 'пробный'} кончился ${fmtDate(a.until)}</span>`;
    else st = `<span class="chip ${a.state === 'paid' ? 'good' : ''}">${a.state === 'paid' ? 'оплачен' : 'пробный'} до ${fmtDate(a.until)}</span>`;
    const req = t.renew_ts ? `<div class="t-req">🔔 просит продлить ${fmtWhen(t.renew_ts)}${t.renew_note ? `: «${esc(t.renew_note)}»` : ''}</div>` : '';
    return moderationCell(t) + st + req + ext;
  }
  let offer = null;
  async function loadTeachers() {
    let d;
    try { d = await api('teachers'); teachers = d.teachers; } catch (e) { if (e.status !== 401) toast(e.message); return; }
    const req = teachers.filter(t => t.renew_ts).length;
    $('#teachersSum').innerHTML = `Учителей: <b>${teachers.length}</b>${d.guests_now ? ` · сейчас в гостевом доступе: <b>${d.guests_now}</b>` : ''}${req ? ` · <b style="color:var(--review)">просят продлить: ${req}</b>` : ''}${d.mail_on ? '' : ' · <span class="muted">письма с сервера не отправляются (SMTP не настроен)</span>'}`;
    if (d.pending) $('#teachersSum').insertAdjacentHTML('beforeend', ` · <b>Ожидают модерации: ${d.pending}</b>`);
    $('#teachersTable tbody').innerHTML = teachers.map(t => `<tr${t.renew_ts || t.onboarding?.moderation === 'pending' ? ' class="t-renew"' : ''}>
      <td class="name">${esc(t.name)}${t.is_main ? ' <span class="chip">главный</span>' : ''}<div class="muted t-sub">код: <code>${esc(t.invite)}</code>${t.created ? ` · с ${fmtDate(t.created)}` : ''}</div></td>
      <td>${t.email ? `<a href="mailto:${esc(t.email)}">${esc(t.email)}</a>` : `<code>${esc(t.login)}</code>`}</td>
      <td class="t-acc">${accessCell(t)}</td>
      <td class="num">${t.students}</td>
      <td class="num">${t.classes}</td>
      <td class="num" style="white-space:nowrap">${t.is_main ? '' : `<button type="button" class="link-btn" data-tedit="${t.id}">изменить</button>
        <button type="button" class="link-btn danger" data-tdel="${t.id}">удалить</button>`}</td></tr>`).join('');
    offer = d.offer;
    renderOffer();
  }
  function renderOffer() {
    if (!offer) return;
    const T = offer.tariffs.slice(0, 3);
    while (T.length < 3) T.push({ name: '', price: '', per: '', items: '' });
    $('#offerTariffs').innerHTML = T.map((t, i) => `<div class="offer-t" data-of="${i}">
      <input class="inp" data-k="name" placeholder="Название" value="${esc(t.name)}" maxlength="60">
      <div class="adm-draft-row"><input class="inp" data-k="price" placeholder="Цена, например 990 ₽" value="${esc(t.price)}" maxlength="40">
        <input class="inp" data-k="per" placeholder="за что: месяц" value="${esc(t.per)}" maxlength="40"></div>
      <textarea class="inp" data-k="items" rows="3" placeholder="Что входит — по пункту на строку" maxlength="400">${esc(t.items)}</textarea></div>`).join('');
    const c = offer.contacts || {};
    $('#ofEmail').value = c.email || ''; $('#ofTg').value = c.telegram || ''; $('#ofPhone').value = c.phone || '';
  }
  $('#offerForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#ofMsg');
    msg.className = 'login-err';
    const tariffs = $$('#offerTariffs [data-of]').map(b => {
      const o = {};
      b.querySelectorAll('[data-k]').forEach(x => { o[x.dataset.k] = x.value.trim(); });
      return o;
    }).filter(t => t.name);
    try {
      const r = await api('offer', { tariffs, contacts: { email: $('#ofEmail').value.trim(), telegram: $('#ofTg').value.trim(), phone: $('#ofPhone').value.trim() } });
      offer = r.offer; ME.offer = r.offer;
      msg.className = 'login-err ok';
      msg.textContent = 'Сохранено — уже на главной странице';
    } catch (err) { if (err.status !== 401) msg.textContent = err.message; }
  });
  function fillTeacherForm(t) {
    editTeacher = t;
    $('#teacherFormTitle').textContent = t ? `Изменить: ${t.name}` : 'Добавить учителя';
    $('#tSave').textContent = t ? 'Сохранить' : 'Добавить';
    $('#tCancel').hidden = !t;
    $('#tName').value = t ? t.name : '';
    $('#tLogin').value = t ? t.login : '';
    $('#tPass').value = '';
    $('#tPass').placeholder = t ? 'Новый пароль (пусто — не менять)' : 'Пароль (от 6 символов)';
    $('#tInvite').value = t ? t.invite : '';
    $('#tMsg').textContent = '';
  }
  $('#teachersTable tbody').addEventListener('click', async e => {
    const review = e.target.closest('[data-tmoderate]');
    if (review) {
      const t = teachers.find(item => item.id === +review.dataset.tmoderate);
      if (!t) return;
      const decision = review.dataset.decision;
      let note = '';
      if (decision === 'approved') {
        if (!confirm(`Одобрить аккаунт «${t.name}»? Доступ откроется только при подтверждённой почте.`)) return;
      } else {
        note = prompt(`${decision === 'rejected' ? 'Отклонить заявку' : 'Вернуть на модерацию'} «${t.name}». Доступ будет закрыт. Комментарий учителю (необязательно):`, t.onboarding?.note || '');
        if (note === null) return;
      }
      review.disabled = true;
      try { await api('teacher/moderate', {id: t.id, decision, note}); toast('Решение сохранено'); await loadTeachers(); }
      catch (err) { if (err.status !== 401) toast(err.message); }
      finally { review.disabled = false; }
      return;
    }
    const x = e.target.closest('[data-text]');
    if (x) {
      const t = teachers.find(y => y.id === +x.dataset.text), days = +x.dataset.days;
      const what = days === 0 ? 'сделать доступ без срока' : days < 0 ? 'закрыть доступ сейчас (панель станет только для чтения)' : `продлить доступ на ${days} ${plural(days, 'день', 'дня', 'дней')}`;
      if (!confirm(`${t.name}: ${what}?`)) return;
      try { await api('teacher/extend', { id: t.id, days }); toast('Готово'); loadTeachers(); } catch (err) { if (err.status !== 401) toast(err.message); }
      return;
    }
    const ed = e.target.closest('[data-tedit]');
    if (ed) { fillTeacherForm(teachers.find(t => t.id === +ed.dataset.tedit)); $('#tName').focus(); return; }
    const del = e.target.closest('[data-tdel]');
    if (!del) return;
    const t = teachers.find(x => x.id === +del.dataset.tdel);
    if (!confirm(`Удалить учителя «${t.name}»? Его ученики, классы и подборки перейдут к вам, результаты сохранятся.`)) return;
    try { await api('teacher/delete', { id: t.id }); loadTeachers(); fetchClasses(); } catch (err) { toast(err.message); }
  });
  $('#tCancel').addEventListener('click', () => fillTeacherForm(null));
  $('#teacherForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#tMsg');
    msg.className = 'login-err';
    try {
      const r = await api('teacher/save', { id: editTeacher && editTeacher.id, name: $('#tName').value, login: $('#tLogin').value,
        password: $('#tPass').value, invite: $('#tInvite').value });
      const login = $('#tLogin').value.trim().toLowerCase(), pw = $('#tPass').value;
      fillTeacherForm(null);
      msg.className = 'login-err ok';
      msg.textContent = `Сохранено. Логин: ${login}${pw ? ', пароль: ' + pw : ''}. Для доступа учителю обязательно нужно подтвердить почту при входе.`;
      loadTeachers();
    } catch (err) { if (err.status !== 401) msg.textContent = err.message; }
  });

  // ------------------------------------------------------------ классы
  let classes = [];
  let curClass = null;            // { id, name, students, assignments }
  async function fetchClasses() {
    const d = await api('classes');
    classes = d.classes || [];
    $('#unassignedHint').textContent = d.unassigned ? `Без класса: ${d.unassigned} — на вкладке «Ученики».` : '';
    return d;
  }
  async function loadClasses() {
    try { await fetchClasses(); } catch (e) { if (e.status !== 401) toast(e.message); return; }
    if (curClass && !classes.some(c => c.id === curClass.id)) curClass = null;
    if (!curClass && classes.length) curClass = { id: classes[0].id };
    renderClassList();
    if (curClass) {
      const id = curClass.id;
      await openClass(id);
      if (tab === 'classes' && curClass?.id === id && overviewTarget?.cid === id) {
        const target = overviewTarget; overviewTarget = null;
        const button = $(`[data-live="${target.id}"]`);
        if (button) { if (liveId !== target.id) button.click(); button.scrollIntoView({ block: 'center' }); }
      }
    } else $('#classBody').innerHTML = '<p class="adm-empty">Создайте класс слева, затем перенесите в него учеников со вкладки «Ученики».</p>';
  }
  function renderClassList() {
    $('#classList').innerHTML = classes.map(c => `<button type="button" class="adm-class${curClass && curClass.id === c.id ? ' on' : ''}" data-class="${c.id}">
      <b>${esc(c.name)}${ME.is_main && c.teacher_id !== ME.id ? `<small>${esc(c.teacher || '')}</small>` : ''}</b><span>${c.students} ${plural(c.students, 'ученик', 'ученика', 'учеников')}</span></button>`).join('')
      || '<p class="adm-hint">Классов пока нет.</p>';
  }
  $('#classList').addEventListener('click', e => {
    const b = e.target.closest('[data-class]');
    if (b) { curClass = { id: +b.dataset.class }; renderClassList(); holdHeight(); openClass(curClass.id); }
  });
  /** Пока новый класс загружается, тело держит прежнюю высоту — прокрутка не сбрасывается, список классов не прыгает. */
  let holdTimer = 0;
  function holdHeight() {
    const body = $('#classBody');
    body.style.minHeight = body.offsetHeight + 'px';
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => { body.style.minHeight = ''; }, 2500);
  }
  $('#classNewForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const r = await api('class/save', { name: $('#classNewName').value });
      $('#classNewName').value = '';
      curClass = { id: r.id };
      loadClasses();
    } catch (err) { if (err.status !== 401) toast(err.message); }
  });
  let classLoadVersion = 0;
  async function openClass(id) {
    const request = ++classLoadVersion;
    try {
      const [s, a] = await Promise.all([api('students?class_id=' + id), api('assignments?class_id=' + id)]);
      if (request !== classLoadVersion || tab !== 'classes' || curClass?.id !== id) return;
      const cl = classes.find(c => c.id === id) || {};
      curClass = { id, name: cl.name || '', goal: cl.goal_tasks || 0, reward: cl.goal_reward || '', weekSolved: cl.week_solved || 0, battle: !!cl.battle,
        students: s.students, assignments: a.assignments, batches: a.batches || [] };
    } catch (e) { if (request === classLoadVersion && e.status !== 401) toast(e.message); return; }
    rememberClass(id);
    renderClass();
    setCsPreset('today');
  }
  function renderClass() {
    const c = curClass;
    const studs = c.students.slice().sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    const members = studs.map(s => {
      const acc = s.total ? s.ok1 / s.total : null;
      return `<tr class="click" data-id="${s.id}">
        <td class="name">${esc(s.name)}</td>
        <td class="num"><span class="lvl-mini" title="${s.xp || 0} XP">${s.level || 1}</span>${s.cheat ? `<span class="chip weak cheat-chip" title="Перерешивал подборку по кругу ради опыта (лазейка, закрыта). Опыт, набранный с ${fmtWhen(s.cheat[0])} по ${fmtWhen(s.cheat[1])}, срезан.">накрутка</span>` : ''}</td>
        <td class="muted">${fmtWhen(s.last_attempt || s.last_seen)}</td>
        <td class="num">${s.week || ''}</td>
        <td class="num">${acc == null ? '<span class="muted">—</span>' : pct(acc) + '%'}</td>
        <td class="num">${s.away_week ? `<span style="color:var(--review)">${s.away_week}</span>` : ''}</td>
        <td class="num">${s.forecast != null ? `<b>${s.forecast}</b>` : '<span class="muted">—</span>'}</td>
        <td class="num"><button type="button" class="link-btn" data-unclass="${s.id}" title="Вернуть в «Новые ученики»">убрать</button></td>
      </tr>`;
    }).join('');
    const asg = c.assignments.map(a => {
      const total = a.tasks.length;
      const done = a.progress.filter(p => p.done >= total).length;
      const zero = a.progress.filter(p => !p.done).length;
      const late = a.due && a.due * 1000 < Date.now();
      return strictAsgHtml(a);
      return `<div class="adm-asg">
        <div class="adm-asg-head"><b>${esc(a.title)}</b>
          <span class="adm-hint">${total} ${plural(total, 'задание', 'задания', 'заданий')} · выдано ${fmtDate(a.created)}${a.due ? ` · срок <span style="${late ? 'color:var(--weak)' : ''}">${fmtDate(a.due)}</span>` : ''}</span>
          <span class="adm-actions">
          <a class="btn ghost" href="/api/admin/asg/archive?id=${a.id}" target="_blank" rel="noopener" title="Сводка, КИМ и работа каждого ученика с ответами, временем и кодом — одна страница для печати или PDF">Архив PDF</a>
        <button type="button" class="btn ghost" data-asg-edit="${a.id}">Изменить</button>
          <button type="button" class="btn ghost danger" data-asg-del="${a.id}">Удалить</button></span></div>
        <div class="adm-hint" style="margin:0 0 8px">Обычная подборка: ответ проверяется сразу, две попытки. Сделали всё: <b>${done}</b> из ${a.progress.length}${zero ? ` · не начинали: ${zero}` : ''}</div>
        <div class="adm-asg-prog">${a.progress.map(p => `<span class="adm-asg-st${p.done >= total ? ' full' : p.done ? '' : ' zero'}" data-open-st="${p.id}" title="${esc(p.name)}: ${p.done} из ${total}">
          <span>${esc(p.name)}</span><i><b style="width:${pct(p.done / total)}%"></b></i><small>${p.done}/${total}</small></span>`).join('') || '<span class="adm-hint">В классе нет учеников.</span>'}</div>
      </div>`;
    }).join('');
    $('#classBody').innerHTML = `
      <div class="adm-toolbar"><h2 class="adm-h">${esc(c.name)} <span class="adm-count">· ${studs.length}</span></h2>
        <span class="adm-actions"><button type="button" class="btn primary" id="classBuild">Выдать работу</button>
        <details class="cls-manage"><summary aria-label="Настройки класса">⋯</summary><div><button type="button" class="btn ghost" id="classRename">Переименовать</button>
        <button type="button" class="btn ghost danger" id="classDelete">Удалить класс</button></div></details></span></div>
      <nav class="cls-tabs" id="clsTabs">${CLS_PANES.map(([k, l]) => `<button type="button" data-pane="${k}" class="${clsPane === k ? 'on' : ''}">${l}</button>`).join('')}</nav>
      <div class="cls-pane" data-pane="digest"${clsPane === 'digest' ? '' : ' hidden'}><div id="clsDigest"><p class="adm-hint">Собираю сводку…</p></div></div>
      <div class="cls-pane" data-pane="members"${clsPane === 'members' ? '' : ' hidden'}>
      <div class="dg-actions"><button type="button" class="btn" data-cls-parents>Ссылки для родителей</button>
        <button type="button" class="btn" data-cls-import>Добавить список учеников</button>
        <span class="adm-hint">Ссылки — родителям, только просмотр. Список — из Excel: ученики с паролями и карточки для входа.</span></div>
      ${studs.length ? `<div class="adm-table-wrap"><table class="adm-table" id="classTable"><thead><tr>
        <th>Ученик</th><th class="num">Ур.</th><th>Был(а)</th><th class="num">За 7 дней</th><th class="num">Верно с 1-й</th>
        <th class="num" title="Уходил со вкладки за 7 дней">Уходил</th><th class="num">Прогноз</th><th></th></tr></thead><tbody>${members}</tbody></table></div>`
        : '<p class="adm-empty">В классе пока нет учеников. Отметьте их галочками на вкладке «Ученики» и нажмите «Перенести в класс».</p>'}
      </div>
      <div class="cls-pane" data-pane="journal"${clsPane === 'journal' ? '' : ' hidden'}><div id="clsJournal"><p class="adm-hint">Загружаю журнал…</p></div></div>
      <div class="cls-pane" data-pane="nums"${clsPane === 'nums' ? '' : ' hidden'}><div id="clsNums"><p class="adm-hint">Загружаю…</p></div></div>
      <div class="cls-pane" data-pane="period"${clsPane === 'period' ? '' : ' hidden'}>
      <div class="adm-box cls-stats" id="clsStats">
        <h3 class="adm-h3">Статистика класса за период — для оценок</h3>
        <div class="cls-stats-bar">
          <span class="cs-seg" id="csPreset">
            <button type="button" data-cs="lesson">Последний час</button><button type="button" data-cs="today" class="on">Сегодня</button>
            <button type="button" data-cs="yesterday">Вчера</button><button type="button" data-cs="week">7 дней</button>
          </span>
          <label>с <input class="inp" type="datetime-local" id="csFrom"></label>
          <label>по <input class="inp" type="datetime-local" id="csTo"></label>
          <select class="adm-select" id="csAsg"><option value="">Все задания</option>
            ${c.assignments.filter(a => a.kind !== 'lab13').map(a => `<option value="${a.id}">Подборка «${esc(a.title)}» (${a.tasks.length})</option>`).join('')}</select>
          <button type="button" class="btn primary" id="csShow">Показать</button>
          <button type="button" class="btn ghost" id="csCsv">Скачать для Excel</button>
        </div>
        <div class="adm-hint cls-grade-cfg">Подсказка оценки по проценту: «5» от <input type="number" min="0" max="100" data-g="5">%,
          «4» от <input type="number" min="0" max="100" data-g="4">%, «3» от <input type="number" min="0" max="100" data-g="3">%.
          Процент — доля верно решённых среди начатых заданий, а для подборки — решённых из всех заданий подборки.</div>
        <div id="csTable"></div>
      </div>
      </div>
      <div class="cls-pane" data-pane="battle"${clsPane === 'battle' ? '' : ' hidden'}>
      <form class="adm-box adm-goal" id="goalForm">
        <h3 class="adm-h3">Битва классов · цель на неделю</h3>
        <label class="adm-switch"><input type="checkbox" id="goalBattle"${c.battle ? ' checked' : ''}> Класс участвует в битве классов</label>
        <p class="adm-hint">Ученики видят классы-участники, их опыт за неделю, цель и прогресс во вкладке «Классы» рейтинга.
          Если ни один класс не участвует, вкладки нет. Считаются верно решённые задания с понедельника.
          В понедельник первые три класса по опыту за неделю получают приз из банка рынка: 5000, 2500 и 1000 ₿ — поровну
          на всех учеников класса, с округлением вниз (5000 на 15 — по 333 ₿). При нехватке монет банк уменьшает все призы пропорционально. Нужно хотя бы два класса в битве.
          Сейчас: <b>${c.weekSolved}</b>${c.goal ? ` из ${c.goal}` : ''}.</p>
        <div class="login-form">
          <input class="inp" id="goalTasks" type="number" min="0" max="100000" placeholder="Заданий, например 300" value="${c.goal || ''}" style="max-width:190px">
          <input class="inp" id="goalReward" maxlength="120" placeholder="Награда, например «отменю домашку»" value="${esc(c.reward)}">
          <button class="btn primary" type="submit">Сохранить</button>
        </div>
      </form>
      </div>
      <div class="cls-pane" data-pane="asg"${clsPane === 'asg' ? '' : ' hidden'}>
      <div class="adm-toolbar"><h2 class="adm-h">Подборки заданий</h2>
        <span class="adm-actions"><button type="button" class="btn ghost" id="asgToBuilder" title="Конструктор с фильтром по всему банку">Собрать в конструкторе</button>
        <button type="button" class="btn primary" id="asgNew">Новая подборка</button></span></div>
      <div id="asgEditor"></div>
      ${asg || '<p class="adm-hint">Подборок пока нет. Соберите задания и отправьте классу — ученики увидят их в карточке «Задания от учителя».</p>'}
      ${c.batches.length ? `<h3 class="adm-h3">Личные подборки</h3>
        <p class="adm-hint">У каждого ученика своя: 🔧 работа над ошибками создаётся сама после самостоятельной, 🎯 слабые места — кнопкой в журнале или сводке, ⭐ персональная — в «Создать подборку» → «Кому: персонально». Результаты — кнопка «📊 Результаты»: у каждого ученика видны его задания и какие он решил верно, а какие нет.</p>
        ${c.batches.map(b => `<div class="adm-asg"><div class="adm-asg-head"><b>${b.batch.startsWith('fix') ? '🔧' : b.batch.startsWith('own') ? '⭐' : '🎯'} ${esc(b.title)}</b>
          <span class="adm-hint">учеников: ${b.students} · сделали всё: ${b.done}${b.closed ? ` · <b style="color:var(--weak)">закрыта у ${b.closed}</b>` : ''}</span>
          <span class="adm-actions"><button type="button" class="btn${batchOpen === b.batch ? ' primary' : ''}" data-batch-stats="${esc(b.batch)}" data-ids="${(b.ids || []).join(',')}">Результаты</button>
          ${handoutLink(b.ids || [])}
          <a class="btn ghost" href="/api/admin/asg/archive?ids=${(b.ids || []).join(',')}" target="_blank" rel="noopener" title="Работы всех учеников этой пачки — одна страница для печати или PDF">Архив с ответами</a>
          <label class="adm-hint batch-due" title="Перенести срок — сразу у всех учеников этой подборки. Закрытые по сроку снова откроются. Пусто — без срока">срок <input class="inp" type="date" data-batch-due="${esc(b.batch)}" value="${dueIso(b.due)}" min="${todayIso()}"></label>
          <select class="adm-select" data-batch-kind="${esc(b.batch)}" data-was="${esc(b.kind || 'self')}" title="Тип работы — сразу у всех учеников этой подборки">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}"${(b.kind || 'self') === k ? ' selected' : ''}>${v.ico} ${v.name}</option>`).join('')}</select>
          <button type="button" class="btn ghost danger" data-batch-del="${esc(b.batch)}">Удалить</button></span></div>
          <div class="adm-live" data-batch-box="${esc(b.batch)}"></div></div>`).join('')}` : ''}
      </div>`;
    if (clsPane === 'journal' || clsPane === 'nums') loadGradebook();
    if (clsPane === 'digest') loadDigest();
  }
  // ---------- вкладки класса: ученики, журнал оценок, номера ЕГЭ, статистика за период, подборки, битва
  const CLS_PANES = [['digest', 'Сводка недели'], ['members', 'Ученики'], ['journal', 'Журнал'], ['nums', 'По номерам'], ['period', 'За период'], ['asg', 'Подборки'], ['battle', 'Битва классов']];
  let clsPane = (() => { try { return localStorage.getItem('egeAdmin.clsPane') || 'digest'; } catch (e) { return 'digest'; } })();
  if (!CLS_PANES.some(p => p[0] === clsPane)) clsPane = 'digest';
  /** Журнал на весь экран: прячутся меню и список классов, таблица получает всю ширину. Esc — свернуть. */
  function jrFull(on) {
    document.body.classList.toggle('jr-full', on);
    $$('[data-jr-full]').forEach(b => { b.textContent = on ? 'Свернуть журнал' : 'Развернуть журнал на весь экран'; });
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('jr-full')) jrFull(false); });
  function showClsPane(k) {
    if (k !== 'journal' && k !== 'nums') jrFull(false);
    clsPane = k;
    try { localStorage.setItem('egeAdmin.clsPane', k); } catch (e) { /* не страшно */ }
    $$('#clsTabs [data-pane]').forEach(b => b.classList.toggle('on', b.dataset.pane === k));
    $$('#classBody .cls-pane').forEach(p => { p.hidden = p.dataset.pane !== k; });
    if (k === 'journal' || k === 'nums') loadGradebook();
    if (k === 'digest') loadDigest();
  }
  // ---------- сводка недели: кто не занимался, кто просел, кто не сдал, кто молодец
  async function loadDigest() {
    const id = curClass && curClass.id;
    let d;
    try { d = await api('class/digest?class_id=' + id); } catch (e) { if (e.status !== 401) toast(e.message); return; }
    const box = $('#clsDigest');
    if (!box || !curClass || curClass.id !== id) return;
    const who = (sid, name) => `<button type="button" class="task-link" data-open-st="${sid}">${esc(name)}</button>`;
    const nl = n => n === 19 ? '19–21' : n;
    const sec = (ico, title, cls, body, empty) => `<div class="dg-card ${cls}"><h4>${title}</h4>${body || `<p class="adm-hint">${empty}</p>`}</div>`;
    /** Просрочки — по одной строке на ученика: число работ, список раскрывается. Больше 6 учеников — остальные под «ещё». */
    const overdueList = items => {
      const by = new Map();
      items.forEach(x => { if (!by.has(x.id)) by.set(x.id, { name: x.name, list: [] }); by.get(x.id).list.push(x); });
      const row = ([sid, v]) => `<li><details class="dg-od"><summary>${who(sid, v.name)} <span class="dg-od-n">${v.list.length} ${plural(v.list.length, 'работа', 'работы', 'работ')}</span></summary>
        <ul>${v.list.map(x => `<li>«${esc(x.title)}» <span class="muted">до ${fmtDate(x.due)}: ${esc(x.state)}</span></li>`).join('')}</ul></details></li>`;
      const all = [...by.entries()].sort((a, b) => b[1].list.length - a[1].list.length);
      const head = all.slice(0, 6), rest = all.slice(6);
      return `<ul class="dg-od-list">${head.map(row).join('')}</ul>${rest.length ? `<details class="dg-more"><summary>ещё ${rest.length} ${plural(rest.length, 'ученик', 'ученика', 'учеников')}</summary><ul class="dg-od-list">${rest.map(row).join('')}</ul></details>` : ''}`;
    };
    const drop = {};
    d.dropped.forEach(x => (drop[x.id] = drop[x.id] || { name: x.name, list: [] }).list.push(x));
    const hasAttempts = curClass.students.some(s => s.total);
    const fcd = d.forecast_avg != null && d.forecast_then != null ? d.forecast_avg - d.forecast_then : 0;
    const kpi = (label, val, sub, cls) => `<div class="dg-kpi ${cls || ''}"><span>${label}</span><b>${val}</b><small>${sub || ''}</small></div>`;
    box.dataset.weak = (d.weak || []).map(w => w.n).join(',');
    box.innerHTML = `<div class="dg-kpis">
        ${kpi('Средний прогноз балла', d.forecast_avg != null ? d.forecast_avg : '—', d.forecast_avg == null ? 'появится после 10 ответов' : fcd ? `<span class="${fcd > 0 ? 'up' : 'down'}">${fcd > 0 ? '▲ +' : '▼ '}${fcd}</span> за месяц` : 'без изменений за месяц')}
        ${kpi('Занимались за неделю', `${d.active} <small>из ${d.total}</small>`, d.inactive.length ? `не заходили: ${d.inactive.length}` : 'все в деле', d.inactive.length ? 'warn' : 'ok')}
        ${kpi('Отстают от класса', d.forecast_avg == null ? '—' : d.behind.length, d.forecast_avg == null ? 'недостаточно данных' : d.behind.length ? 'прогноз на 10+ ниже среднего' : 'по имеющимся прогнозам не выявлены', d.behind.length ? 'warn' : '')}
        ${kpi('Слабые номера', hasAttempts ? d.weak.length : '—', !hasAttempts ? 'недостаточно данных' : d.weak.length ? d.weak.map(w => '№' + nl(w.n)).join(', ') + ' — меньше 50% верно за 30 дней' : 'по номерам с достаточным числом ответов не выявлены', d.weak.length ? 'warn' : '')}
      </div>
      ${d.weak.length ? `<div class="dg-weak"><div>${d.weak.map(w => `<span class="dg-wn"><b>№${nl(w.n)}</b> ${w.pct}% <small>· ${w.answers} отв.</small></span>`).join('')}</div>
        <button type="button" class="btn primary" data-weak-build>Собрать подборку по слабым номерам</button></div>` : ''}
      ${d.behind.length ? `<p class="dg-behind">Отстают: ${d.behind.map(x => `${who(x.id, x.name)} <b class="dg-bad">${x.forecast}</b>`).join(', ')} <span class="muted">· средний по классу ${d.forecast_avg}</span></p>` : ''}
      <p class="adm-hint">${fmtDate(d.from)} — ${fmtDate(d.to)} · занимались <b>${d.active}</b> из ${d.total}. Сравнение — с предыдущими 30 днями.</p>
      <div class="dg-grid">
        ${sec('😴', 'Не занимались за неделю', d.inactive.length ? 'warn' : 'ok', d.inactive.length ? `<ul>${d.inactive.map(x => `<li>${who(x.id, x.name)} <span class="muted">${x.last ? 'последний раз ' + fmtWhen(x.last) : 'ни разу'}</span></li>`).join('')}</ul>` : '', 'Все занимались.')}
        ${sec('📉', 'Просели по номерам', Object.keys(drop).length ? 'warn' : 'ok', Object.keys(drop).length ? `<ul>${Object.entries(drop).map(([sid, v]) => `<li>${who(sid, v.name)}: ${v.list.map(x => `<b>№${nl(x.n)}</b> <span class="muted">${x.was}% → </span><b class="dg-bad">${x.now}%</b>`).join(', ')}</li>`).join('')}</ul>` : '', hasAttempts ? 'По номерам с достаточным числом ответов спад не выявлен.' : 'Недостаточно данных: ученики ещё не решали задания.')}
        ${sec('⌛', 'Не сдали в срок', d.overdue.length ? 'warn' : 'ok', d.overdue.length ? overdueList(d.overdue) : '', 'Все работы с прошедшим сроком сданы.')}
        ${sec('🏆', 'Молодцы недели', 'ok', d.top.length ? `<ol>${d.top.map(x => `<li>${who(x.id, x.name)} — решено <b>${x.solved}</b> из ${x.answers}</li>`).join('')}</ol>` : '', 'Пока никто не решал.')}
      </div>
      <div class="dg-actions"><button type="button" class="btn primary" data-weak>Выдать каждому подборку по его слабым местам</button>
        <span class="adm-hint">По 3 задания на 3 самых слабых номера у каждого ученика — у всех своя подборка, срок неделя.</span></div>`;
    requestAnimationFrame(() => { $('#classBody').style.minHeight = ''; });       // новый класс показан — высота свободна
  }
  /** Одна подборка всему классу: по 3 задания на каждый слабый номер класса. */
  async function buildWeakSet(nums) {
    if (!nums.length) return;
    try { if (!BLD.cat) BLD.cat = await api('bank/catalog'); } catch (e) { return; }
    const cid = curClass.id;
    if (BLD.d.tasks.length && String(BLD.d.class_id) === String(cid) && !BLD.d.id
        && !confirm('В черновике подборки уже есть задания. Добавить к ним задания по слабым номерам?')) return;
    const saved = BLD.f;
    BLD.f = Object.assign({}, saved, { n: nums.map(String), c: [], q: '', sort: 'random', notsolved: '' });
    const pool = await bldSearch(true, true);
    BLD.f = Object.assign({}, saved, { n: nums.map(String), c: [], q: '' });
    if (!pool) return;
    if (String(BLD.d.class_id) !== String(cid)) { BLD.d.class_id = String(cid); BLD.d.id = null; }
    const have = new Set(BLD.d.tasks.map(t => t.id)), byN = {};
    for (const x of pool) if (!have.has(x.id)) (byN[x.n] = byN[x.n] || []).push(x);
    const add = [];
    for (const n of nums) {
      const l = byN[n] || [];
      for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
      add.push(...l.slice(0, 3));
    }
    BLD.d.title = BLD.d.title || `Слабые номера: ${nums.map(n => '№' + (n === 19 ? '19–21' : n)).join(', ')}`;
    BLD.d.kind = BLD.d.kind || 'practice';
    const got = bldAdd(add);
    bldSave();
    go('build');
    toast(`В черновике ${got} ${plural(got, 'задание', 'задания', 'заданий')} — по 3 на номер. Проверьте и нажмите «Отправить классу»`, 5000);
  }
  async function giveWeakSets() {
    if (!confirm('Выдать каждому ученику класса личную подборку: по 3 задания на его 3 самых слабых номера, срок — неделя?')) return;
    let r;
    try { r = await api('class/weak', { class_id: curClass.id, per: 3, nums: 3, days: 7 }); } catch (e) { toast(e.message); return; }
    toast(`Выдано подборок: ${r.made}${r.skipped.length ? ` · мало данных у: ${r.skipped.join(', ')}` : ''}`);
    gradebook = null;
    if (clsPane === 'journal') loadGradebook();
    refreshClassAsg();
  }
  let gradebook = null, gradebookVersion = 0;
  async function loadGradebook() {
    const id = curClass && curClass.id, version = ++gradebookVersion;
    let data;
    try { data = await api('class/journal?class_id=' + id); } catch (e) { if (e.status !== 401) toast(e.message); return; }
    if (!curClass || curClass.id !== id || version !== gradebookVersion) return;
    gradebook = data;
    renderGradebook();
    renderNumsHeat();
  }
  const KIND_ICO = { self: '📝', practice: '🛠', home: '🏠', lab13: '🔬' };
  /** Прогноз балла: сейчас, изменение за месяц и мини-график по дням. */
  function fcCell(f) {
    if (!f || f.now == null) return '<td class="jr-c none" title="прогноза пока нет — мало решённых заданий">—</td>';
    const d = f.then == null ? null : f.now - f.then;
    const sr = (f.series || []).slice(-30);
    let spark = '';
    if (sr.length > 1) {
      const lo = Math.min(...sr), hi = Math.max(...sr), w = 56, h = 18;
      const pts = sr.map((v, i) => `${(i / (sr.length - 1) * w).toFixed(1)},${(h - (hi === lo ? h / 2 : (v - lo) / (hi - lo) * h)).toFixed(1)}`).join(' ');
      spark = `<svg class="jr-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;
    }
    return `<td class="jr-c jr-fc" title="${f.then == null ? 'прогноз сейчас' : `месяц назад: ${f.then}, сейчас: ${f.now}`}"><b>${f.now}</b>
      ${d ? `<small class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲ +' : '▼ '}${d}</small>` : ''}${spark}</td>`;
  }
  function journalCell(c, a) {
    if (!c && a.personal) return '<td class="jr-c none" title="этому ученику не выдавалась">—</td>';
    if (a.kind === 'mcko' && c) {
      if (c.st === 'done') return `<td class="jr-c" title="Лучший результат, попытка ${c.try}"><b>${c.score}/${c.max}</b><small>${c.pct}%</small></td>`;
      if (c.st === 'work') return '<td class="jr-c work" title="Выполняет МЦКО">…</td>';
    }
    if (c && c.lab13) {
      const lab = c.lab13;
      const detail = lab.finished ? `<small>Прогноз ${esc(lab.prediction)} · Модель ${esc(lab.expected)}</small>` : '';
      return `<td class="jr-c jr-lab ${c.st}" title="${esc(lab.ip)}/${esc(lab.prefix)}">${esc(c.label)}${detail}</td>`;
    }
    if (!c || c.st === 'none') return '<td class="jr-c none" title="не начинал">·</td>';
    if (c.st === 'miss') return '<td class="jr-c miss" title="срок прошёл — не сделал">н/с</td>';
    if (c.st === 'work') return `<td class="jr-c work" title="${a.kind === 'self' ? 'пишет' : `решает: сделано ${c.tried || 0} из ${a.total}, сейчас ${c.pct || 0}%`}">${c.grade ? `<b class="g${c.grade} soft">${c.grade}</b>` : '…'}</td>`;
    return `<td class="jr-c cs-grade" title="${c.pct}%"><b class="g${c.grade}">${c.grade || '—'}</b><small>${c.pct}%</small></td>`;
  }
  function renderGradebook() {
    const box = $('#clsJournal');
    if (!box || !gradebook) return;
    const w0 = box.querySelector('.jr-wrap'), sx = w0 ? w0.scrollLeft : 0;    // журнал обновляется сам — не сбивать прокрутку
    const A = gradebook.assignments, S = gradebook.students;
    if (!S.length) { box.innerHTML = '<p class="adm-empty">В классе нет учеников.</p>'; return; }
    if (!A.length) { box.innerHTML = '<p class="adm-empty">Подборок пока нет — когда выдадите, здесь появятся оценки за каждую.</p>'; return; }
    const avg = arr => arr.length ? (arr.reduce((x, y) => x + y, 0) / arr.length) : null;
    const rows = S.map(st => {
      const gs = A.map(a => st.cells[a.id]).filter(c => c && c.st === 'done' && c.grade).map(c => c.grade);
      const miss = A.filter(a => (st.cells[a.id] || {}).st === 'miss').length;
      const m = avg(gs);
      return `<tr><td class="name"><button type="button" class="task-link" data-open-st="${st.id}">${esc(st.name)}</button></td>
        ${fcCell(st.fc)}
        ${st.exam ? `<td class="jr-c" title="последний ${fmtWhen(st.exam.last_ts)} · лучший ${st.exam.best} · всего ${st.exam.count}, за 30 дней ${st.exam.month}">
          <button type="button" class="jr-asg" data-exam="${esc(st.exam.last_id)}"><b>${st.exam.last}</b></button><small>лучший ${st.exam.best} · ×${st.exam.count}</small></td>`
          : '<td class="jr-c none" title="вариантов не решал">—</td>'}
        ${A.map(a => journalCell(st.cells[a.id], a)).join('')}
        <td class="num jr-avg">${m == null ? '<span class="muted">—</span>' : `<b>${m.toFixed(1).replace('.', ',')}</b>`}${miss ? ` <span class="jr-miss" title="не сдано в срок">н/с ${miss}</span>` : ''}</td></tr>`;
    }).join('');
    const foot = A.map(a => {
      const cs = S.map(st => st.cells[a.id]).filter(Boolean);
      const done = cs.filter(c => c.st === 'done').length, gs = cs.filter(c => c.st === 'done' && c.grade).map(c => c.grade);
      const m = avg(gs);
      return `<td class="num jr-foot" title="сдали ${done} из ${S.length}">${m == null ? '' : `<b>${m.toFixed(1).replace('.', ',')}</b><br>`}<small>${done}/${S.length}</small></td>`;
    }).join('');
    box.innerHTML = `<div class="jr-top"><button type="button" class="btn" data-jr-full>${document.body.classList.contains('jr-full') ? 'Свернуть журнал' : 'Развернуть журнал на весь экран'}</button></div>
      <p class="adm-hint">Оценки за подборки класса и лучшие результаты МЦКО. «·» — не начинал, «…» — решает сейчас, <span class="jr-miss">н/с</span> — срок прошёл, а работа не сделана.
        Нажмите на название работы, чтобы открыть её результаты, на имя — карточку ученика.</p>
      <div class="dg-actions"><button type="button" class="btn" data-weak>Каждому — по 3 задания на его 3 слабых номера</button>
        <span class="adm-hint">У каждого ученика своя подборка; появится в журнале отдельной колонкой.</span></div>
      <div class="adm-table-wrap jr-wrap"><table class="adm-table jr-table"><thead><tr><th>Ученик</th><th class="jr-h" title="Прогноз балла ЕГЭ: сейчас и изменение за месяц">Прогноз<small>за 30 дней</small></th><th class="jr-h" title="Варианты ЕГЭ, которые ученик решил сам">Вариант ЕГЭ<small>последний</small></th>
        ${A.map(a => a.personal ? `<th class="jr-h jr-personal" title="${esc(a.title)} — у каждого своя подборка"><span>${a.title.startsWith('Работа') ? '🔧' : a.title.startsWith('Персональная') ? '⭐' : '🎯'} ${esc(a.title.length > 18 ? a.title.slice(0, 17) + '…' : a.title)}</span><small>личные · ${fmtDate(a.created)}</small></th>` : `<th class="jr-h"><button type="button" class="jr-asg" ${a.kind === 'mcko' ? `data-jr-mcko="${a.work_id}"` : `data-jr-asg="${a.id}"`} title="${esc(a.title)}">${KIND_ICO[a.kind] || ''} ${esc(a.title.length > 18 ? a.title.slice(0, 17) + '…' : a.title)}</button><small>${a.kind === 'mcko' ? 'МЦКО · ' : ''}${fmtDate(a.created)}${a.due ? ` → ${fmtDate(a.due)}` : ''}</small></th>`).join('')}
        <th class="num">Средняя</th></tr></thead><tbody>${rows}</tbody>
        <tfoot><tr><td class="muted">По классу</td><td></td><td></td>${foot}<td></td></tr></tfoot></table></div>`;
    const w1 = box.querySelector('.jr-wrap');
    if (w1 && sx) w1.scrollLeft = sx;
  }
  function renderNumsHeat() {
    const box = $('#clsNums');
    if (!box || !gradebook) return;
    const S = gradebook.students;
    if (!S.length) { box.innerHTML = '<p class="adm-empty">В классе нет учеников.</p>'; return; }
    const NUMS = PICK_NUMS;
    const label = numName;
    const cell = v => {
      if (!v || !v[0]) return '<td class="hm-c none" title="не решал">·</td>';
      const p = v[1] / v[0];
      const cls = v[0] < 3 ? 'few' : p >= 0.75 ? 'good' : p >= 0.4 ? 'mid' : 'weak';
      return `<td class="hm-c ${cls}" title="верно с 1-й попытки: ${v[1]} из ${v[0]}">${Math.round(p * 100)}</td>`;
    };
    const cls = NUMS.map(n => {
      let a = 0, ok = 0, who = 0;
      for (const st of S) { const v = st.nums[n]; if (v && v[0]) { a += v[0]; ok += v[1]; who++; } }
      return { n, a, ok, who };
    });
    const weak = cls.filter(x => x.a >= 3 && x.ok / x.a < 0.4).map(x => label(x.n));
    box.innerHTML = `<p class="adm-hint">Доля верных с первой попытки по каждому номеру ЕГЭ — тренажёр и подборки, без вариантов. Серым — меньше 3 ответов.
        Нажмите на номер, чтобы собрать по нему подборку.</p>
      ${weak.length ? `<p class="hm-weak">Слабые места класса: ${weak.map(n => `<b>№${numName(n)}</b>`).join(', ')}</p>` : ''}
      <div class="adm-table-wrap hm-wrap"><table class="adm-table hm-table"><thead><tr><th>Ученик</th>
        ${NUMS.map(n => `<th class="hm-h"><button type="button" class="jr-asg" data-hm-n="${n}" title="Собрать подборку по №${label(n)}">${label(n)}</button></th>`).join('')}</tr></thead>
        <tbody>${S.map(st => `<tr><td class="name"><button type="button" class="task-link" data-open-st="${st.id}">${esc(st.name)}</button></td>${NUMS.map(n => cell(st.nums[n])).join('')}</tr>`).join('')}</tbody>
        <tfoot><tr><td class="muted">Класс</td>${cls.map(x => cell(x.a ? [x.a, x.ok] : null)).join('')}</tr></tfoot></table></div>`;
  }
  const KINDS = {
    self: { name: 'Самостоятельная', ico: '📝', hint: 'Ответ сдаётся без проверки (можно один раз изменить), результат и оценка — после сдачи. Полный экран, уходы со вкладки видны вам онлайн.' },
    practice: { name: 'Практическая', ico: '🛠', hint: 'Ученик сразу видит, верно или нет, — две попытки на задание. Оценка ставится сама: верно с 1-й попытки — полный балл, со 2-й — половина, ошибка — 0.' },
    home: { name: 'Домашняя работа', ico: '🏠', hint: 'Как практическая: проверка сразу, две попытки, оценка ставится сама по попыткам и ответам.' },
  };
  /** Тип уже выданной работы меняется — предупредить, что станет с теми, кто уже решает. */
  function kindChangeOk(was, now) {
    if (!was || was === now) return true;
    return confirm(was === 'self'
      ? `Сделать работу «${KINDS[now].name}»? Кто уже начал самостоятельную — она сдастся по уже данным ответам (в журнал), дальше ученики решают с проверкой сразу.`
      : 'Сделать работу самостоятельной? Ученики, которые ещё не решали, будут сдавать её без проверки; уже данные ответы остаются в журнале.');
  }
  const keptNote = r => (r && r.ended ? ` · сдано начатых самостоятельных: ${r.ended}` : '');
  document.addEventListener('change', async e => {
    const bk = e.target.closest('[data-batch-kind]');
    if (!bk || !curClass) return;
    if (!kindChangeOk(bk.dataset.was, bk.value)) { bk.value = bk.dataset.was; return; }
    try {
      const r = await api('batch/kind', { class_id: curClass.id, batch: bk.dataset.batchKind, kind: bk.value });
      bk.dataset.was = bk.value;
      toast(`Тип изменён: ${KINDS[bk.value].name}` + (r.changed > 1 ? ` · у ${r.changed} учеников` : '') + keptNote(r));
    } catch (err) { bk.value = bk.dataset.was; if (err.status !== 401) toast(err.message); }
  });
  document.addEventListener('change', async e => {
    const d = e.target.closest('[data-batch-due], [data-asg-due]');
    if (!d || !curClass) return;
    const one = d.dataset.asgDue;
    try {
      const r = await api('batch/due', one ? { class_id: curClass.id, asg_id: +one, due: dueTs(d.value) } : { class_id: curClass.id, batch: d.dataset.batchDue, due: dueTs(d.value) });
      toast((d.value ? `Срок перенесён на ${d.value.split('-').reverse().join('.')}` : 'Срок снят') + (r.changed > 1 ? ` · у ${r.changed} учеников` : '')
        + (r.reopened ? ` · снова открыта у ${r.reopened}` : ''));
    } catch (err) { if (err.status !== 401) toast(err.message); }
    if (one) batchLoad(); else openClass(curClass.id);
  });
  document.addEventListener('change', e => {
    const k = e.target.closest('#dKind, #bdKind');
    if (!k) return;
    const h = $('#' + k.id + 'Hint');
    if (h) h.textContent = KINDS[k.value].hint;
    if (k.id === 'bdKind') { BLD.d.kind = k.value; bldSave(); }
  });
  // ---------- задания работы с итогом по каждому: ✓ верно, ½ со 2-й попытки / половина, ✗ неверно, — не решал;
  // щелчок — условие и ответ
  function asgCells(items, cells) {
    if (!items || !items.length) return '';
    const look = { 1: ['c-ok', '✓', 'верно'], 0.5: ['c-half', '½', 'наполовину / со 2-й попытки'], 0: ['c-bad', '✗', 'неверно'] };
    return `<span class="asg-cells">${items.map((it, i) => {
      const v = cells ? cells[i] : null, [cls, mark, word] = v == null ? ['c-none', '—', 'не решал'] : look[v] || look[0];
      const num = it.n == null ? '?' : it.n;
      return `<button type="button" class="asg-cell ${cls}" data-task="${esc(it.id)}" title="${i + 1}. №${num} — ${word}">${num}<i>${mark}</i></button>`;
    }).join('')}</span>`;
  }
  // ---------- личная подборка: результаты всех учеников пачки (у каждого своя копия — собираем по одной)
  let batchOpen = null, batchIds = [];
  const batchBox = () => batchOpen && [...document.querySelectorAll('[data-batch-box]')].find(x => x.dataset.batchBox === batchOpen);
  async function batchLoad() {
    const box = batchBox();
    if (!box) { batchOpen = null; return; }
    if (box.contains(document.activeElement) && document.activeElement.matches('[data-asg-due]')) return;   // учитель выбирает дату — не перерисовываем
    let parts;
    try { parts = await Promise.all(batchIds.map(id => api('asg/live?id=' + id))); } catch (e) { if (e.status !== 401) box.innerHTML = `<p class="adm-hint">${esc(e.message)}</p>`; return; }
    const rows = parts.flatMap(d => d.rows.map(r => ({ ...r, strict: d.strict, title: d.title, items: d.items, aid: d.id, due: d.due, closed: d.closed }))).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    const st = r => (r.strict ? { none: 'не начинал', work: 'пишет', done: 'сдал' } : { none: 'не начинал', work: 'решает', done: 'сделал все' })[r.status];
    const done = rows.filter(r => r.status === 'done').length, work = rows.filter(r => r.status === 'work').length;
    const grades = rows.filter(r => r.grade).map(r => r.grade), avg = grades.length ? (grades.reduce((a, b) => a + b, 0) / grades.length).toFixed(1) : '—';
    box.innerHTML = `<div class="adm-live-bar"><span class="adm-hint">Сделали все: <b>${done}</b> · решают: <b>${work}</b> · не начинали: <b>${rows.length - done - work}</b> из ${rows.length} · средняя оценка: <b>${avg}</b> · обновляется само</span></div>
      <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Ученик</th><th>Статус</th><th class="num">Сдано</th><th class="num">Верно</th><th class="num">Неверно</th><th class="num">%</th><th class="num">Оценка</th><th class="num" title="Заданий с прикреплённым решением">Код</th><th title="Срок этого ученика — можно перенести только ему">Срок</th></tr></thead><tbody>
      ${rows.map(r => `<tr class="${r.status === 'work' ? 'live-work' : ''}"><td class="name"><button type="button" class="task-link" data-open-st="${r.id}">${esc(r.name)}</button></td>
        <td>${r.status === 'work' && r.online ? '<span class="live-dot" title="на сайте"></span>' : ''}${st(r)}${r.forced ? ' <span class="adm-hint">(завершил учитель)</span>' : ''}</td>
        <td class="num">${r.answered}/${r.total}</td><td class="num" style="color:var(--good)">${r.status === 'none' ? '' : r.ok + (r.half ? ` +${r.half}½` : '')}</td>
        <td class="num" style="color:var(--weak)">${r.status === 'none' ? '' : r.bad}</td><td class="num">${r.status === 'none' ? '' : r.pct + '%'}</td>
        <td class="num cs-grade">${r.grade ? `<b class="g${r.grade}">${r.grade}</b>` : ''}</td><td class="num">${r.status === 'none' && !r.sol ? '' : `${r.sol}/${r.tasks}`}</td>
        <td class="batch-due">${r.aid ? `<input class="inp" type="date" data-asg-due="${r.aid}" value="${dueIso(r.due)}" min="${todayIso()}" title="Перенести срок только этому ученику">${r.closed ? ' <span class="adm-hint" style="color:var(--weak)">закрыта</span>' : ''}` : ''}</td></tr>
        <tr class="asg-cells-row"><td colspan="9">${asgCells(r.items, r.cells)} ${r.aid ? handoutLink([r.aid], 'sm') : ''}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="adm-hint">Под каждым учеником — его задания по порядку: ✓ верно, ½ со 2-й попытки, ✗ неверно, — ещё не решал. Щелчок — условие и ответ.
        Срок можно перенести всем сразу (поле «срок» у подборки) или одному ученику (столбец «Срок»); закрытая по сроку работа снова откроется.</p>`;
  }
  document.addEventListener('click', e => {
    const bs = e.target.closest('[data-batch-stats]');
    if (!bs) return;
    const was = batchOpen;
    document.querySelectorAll('[data-batch-box]').forEach(x => { x.innerHTML = ''; });
    document.querySelectorAll('[data-batch-stats]').forEach(x => x.classList.remove('primary'));
    batchOpen = was === bs.dataset.batchStats ? null : bs.dataset.batchStats;
    if (!batchOpen) return;
    bs.classList.add('primary');
    batchIds = bs.dataset.ids.split(',').filter(Boolean).map(Number);
    batchBox().innerHTML = '<p class="adm-hint">Загружаю…</p>';
    batchLoad();
  });
  // ---------- работа класса: онлайн-сводка, «Завершить для всех»
  let liveTimer = null, liveId = null;
  function strictAsgHtml(a) {
    const total = a.tasks.length;
    if (a.kind === 'lab13') return `<div class="adm-asg" data-live-box="${a.id}">
      <div class="adm-asg-head"><b>🔬 ${esc(a.title)}</b>
        <span class="adm-hint">Лаборатория № 13 · выдана ${fmtDate(a.created)}${a.due ? ' · срок ' + fmtDate(a.due) : ''}${a.closed ? ' · закрыта' : ''}</span>
        <span class="adm-actions"><button type="button" class="btn" data-live="${a.id}" aria-expanded="${liveId === a.id}">${liveId === a.id ? 'Скрыть результаты' : 'Результаты'}</button>
        <button type="button" class="btn ghost danger" data-asg-del="${a.id}" data-lab13>Удалить</button></span></div>
      <div class="adm-live" id="live-${a.id}">${liveId === a.id ? '<p class="adm-hint">Загружаю…</p>' : ''}</div></div>`;
    return `<div class="adm-asg strict" data-live-box="${a.id}">
      <div class="adm-asg-head"><b>${(KINDS[a.kind] || KINDS.self).ico} ${esc(a.title)}</b>
        <span class="adm-hint">${(KINDS[a.kind] || KINDS.self).name.toLowerCase()} · ${total} ${plural(total, 'задание', 'задания', 'заданий')} · выдано ${fmtDate(a.created)}${a.closed ? ` · <b style="color:var(--weak)">завершена ${fmtWhen(a.closed)}</b>` : ''}</span>
        <span class="adm-actions"><button type="button" class="btn${liveId === a.id ? ' primary' : ''}" data-live="${a.id}">${liveId === a.id ? 'Скрыть онлайн' : '● Онлайн'}</button>
        ${handoutLink([a.id])}
        <button type="button" class="btn ghost" data-asg-edit="${a.id}">Изменить</button>
        <button type="button" class="btn ghost danger" data-asg-del="${a.id}">Удалить</button></span></div>
      <div class="adm-live" id="live-${a.id}">${liveId === a.id ? '<p class="adm-hint">Загружаю…</p>' : ''}</div>
    </div>`;
  }
  let liveLoadAt = 0;
  async function liveLoad() {
    liveLoadAt = Date.now();
    const box = liveId && $('#live-' + liveId);
    if (!box) { clearInterval(liveTimer); liveId = null; return; }
    let d;
    try { d = await api('asg/live?id=' + liveId); } catch (e) { if (e.status !== 401) box.innerHTML = `<p class="adm-hint">${esc(e.message)}</p>`; return; }
    if (d.kind === 'lab13') {
      const rows = d.rows.map(r => {
        const lab = r.lab13;
        return `<tr><td class="name"><button type="button" class="task-link" data-open-st="${r.id}">${esc(r.name)}</button></td>
          <td>${esc(lab.ip)}/${esc(lab.prefix)}</td><td>${esc(r.label)}</td>
          <td>${lab.finished ? esc(lab.prediction) : '—'}</td><td>${lab.finished ? esc(lab.expected) : '—'}</td>
          <td>${lab.finished ? fmtWhen(lab.finished) : '—'}</td></tr>`;
      }).join('');
      box.innerHTML = `<div class="adm-live-bar"><span>Сдали прогноз: ${d.rows.filter(r => r.status === 'done').length} из ${d.rows.length}</span>
        ${d.closed ? `<button type="button" class="btn ghost" data-reopen="${d.id}">Открыть снова</button>` : `<button type="button" class="btn ghost" data-close="${d.id}" data-lab13>Закрыть лабораторию</button>`}</div>
        <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Ученик</th><th>Узел / префикс</th><th>Статус</th><th>Первый прогноз</th><th>Результат модели</th><th>Проверено</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="adm-hint">В классе нет учеников.</td></tr>'}</tbody></table></div>`;
      return;
    }
    const st = d.strict ? { none: 'не начинал', work: 'пишет', done: 'сдал' } : { none: 'не начинал', work: 'решает', done: 'сделал все' };
    const rows = d.rows.map(r => `<tr class="${r.status === 'work' ? 'live-work' : ''}">
      <td class="name"><button type="button" class="task-link" data-open-st="${r.id}">${esc(r.name)}</button></td>
      <td>${r.status === 'work' && r.online ? '<span class="live-dot" title="на сайте"></span>' : ''}${st[r.status]}${r.forced ? ' <span class="adm-hint">(завершил учитель)</span>' : ''}</td>
      <td class="num">${r.answered}/${r.total}</td>
      <td class="num" style="color:var(--good)">${r.status === 'none' ? '' : r.ok + (r.half ? ` +${r.half}½` : '')}</td>
      <td class="num" style="color:var(--weak)">${r.status === 'none' ? '' : r.bad}</td>
      <td class="num">${r.status === 'none' ? '' : r.pct + '%'}</td>
      <td class="num cs-grade">${r.grade ? `<b class="g${r.grade}">${r.grade}</b>` : ''}</td>
      <td class="num">${r.away ? `<b style="color:var(--review)">${r.away}</b>` : ''}</td>
      <td class="num">${r.fs ? `<b style="color:var(--weak)">${r.fs}</b>` : ''}</td>
      <td class="num" title="Заданий с прикреплённым решением (кодом)">${r.status === 'none' && !r.sol ? '' : `${r.sol}/${r.tasks}`}</td></tr>
      <tr class="asg-cells-row"><td colspan="10">${asgCells(d.items, r.cells)}</td></tr>`).join('');
    const work = d.rows.filter(r => r.status === 'work').length, done = d.rows.filter(r => r.status === 'done').length;
    box.innerHTML = `<div class="adm-live-bar"><span class="adm-hint">${d.strict ? 'Пишут' : 'Решают'}: <b>${work}</b> · ${d.strict ? 'сдали' : 'сделали все'}: <b>${done}</b> из ${d.rows.length} · обновляется каждые 5 секунд.
        ${d.strict ? 'Верно/неверно видите только вы — ученик узнает результат после сдачи.' : 'Оценка ставится сама: верно с 1-й попытки — полный балл, со 2-й — половина.'}</span>
      ${d.closed ? `<button type="button" class="btn ghost" data-reopen="${d.id}">Открыть снова</button>`
        : `<button type="button" class="btn danger" data-close="${d.id}">Завершить для всех</button>`}</div>
      <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Ученик</th><th>Статус</th><th class="num">Сдано</th><th class="num">Верно</th>
        <th class="num">Неверно</th><th class="num">%</th><th class="num">Оценка</th><th class="num" title="Уходы со вкладки">Уходы</th><th class="num" title="Выходы из полного экрана">Выходы из полн. экрана</th><th class="num" title="Заданий с прикреплённым решением">Решения</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="10" class="adm-hint">В классе нет учеников.</td></tr>'}</tbody></table></div>
      <p class="adm-hint">Под каждым учеником — задания работы: ✓ верно, ½ со 2-й попытки или наполовину, ✗ неверно, — не решал. Щелчок — условие и ответ.</p>`;
  }
  $('#classBody').addEventListener('click', async e => {
    const lv = e.target.closest('[data-live]');
    if (lv) {
      const id = +lv.dataset.live, prev = liveId;
      liveId = liveId === id ? null : id;
      clearInterval(liveTimer);
      [prev, id].forEach(asgCardRedraw);
      // живое соединение: сводка обновляется по событиям ленты, опрос раз в 30 с — страховка; без него — каждые 5 с
      if (liveId) { liveLoad(); liveTimer = setInterval(() => { if (!liveOn() || Date.now() - liveLoadAt > 30000) liveLoad(); }, 5000); }
      return;
    }
    const cl = e.target.closest('[data-close]');
    if (cl) {
      if (!confirm(cl.hasAttribute('data-lab13') ? 'Закрыть лабораторию для класса? Ученики больше не смогут сдать прогноз.' : 'Завершить работу для всех? Оценка ставится по уже сданным ответам. Начать её больше будет нельзя.')) return;
      try { const r = await api('asg/close', { id: +cl.dataset.close }); toast(`Работа завершена${r.finished ? ` · сдано за учеников: ${r.finished}` : ''}`); }
      catch (err) { toast(err.message); return; }
      await refreshClassAsg(); liveLoad();
      return;
    }
    const ro = e.target.closest('[data-reopen]');
    if (ro) {
      try { await api('asg/close', { id: +ro.dataset.reopen, reopen: true }); } catch (err) { toast(err.message); return; }
      await refreshClassAsg(); liveLoad();
    }
  });
  function asgCardRedraw(id) {
    const a = id && curClass.assignments.find(x => x.id === id), box = id && $(`[data-live-box="${id}"]`);
    if (a && box) box.outerHTML = strictAsgHtml(a);
  }
  async function refreshClassAsg() {
    try { curClass.assignments = (await api('assignments?class_id=' + curClass.id)).assignments; } catch (e) { return; }
    curClass.assignments.forEach(a => asgCardRedraw(a.id));
  }

  // ---------- статистика класса за период: урок, день, неделя — по всем заданиям или по подборке
  const GRADE_KEY = 'egeAdmin.grades';
  const grades = () => { try { return Object.assign({ 5: 85, 4: 65, 3: 45 }, JSON.parse(localStorage.getItem(GRADE_KEY)) || {}); } catch (e) { return { 5: 85, 4: 65, 3: 45 }; } };
  const toLocalInput = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  let csData = null;
  function setCsPreset(kind) {
    if (!$('#csFrom')) return;
    const now = new Date(), d0 = new Date(now); d0.setHours(0, 0, 0, 0);
    let from = d0.getTime(), to = now.getTime() + 60e3;
    if (kind === 'lesson') from = now.getTime() - 3600e3;
    if (kind === 'yesterday') { to = d0.getTime(); from = to - 864e5; }
    if (kind === 'week') from = d0.getTime() - 6 * 864e5;
    $('#csFrom').value = toLocalInput(from);
    $('#csTo').value = toLocalInput(to);
    $$('#csPreset button').forEach(b => b.classList.toggle('on', b.dataset.cs === kind));
    const g = grades();
    $$('.cls-grade-cfg [data-g]').forEach(i => { i.value = g[i.dataset.g]; });
    loadClassStats();
  }
  async function loadClassStats() {
    if (!curClass) return;
    const from = new Date($('#csFrom').value).getTime() / 1000, to = new Date($('#csTo').value).getTime() / 1000;
    if (!(from < to)) { $('#csTable').innerHTML = '<p class="adm-hint">Начало периода должно быть раньше конца.</p>'; return; }
    try {
      csData = await api(`class/stats?class_id=${curClass.id}&from=${from}&to=${to}&asg=${$('#csAsg').value || ''}`);
    } catch (err) { if (err.status !== 401) toast(err.message); return; }
    csData.from = from; csData.to = to; csData.asgTitle = $('#csAsg').selectedOptions[0].textContent;
    renderClassStats();
  }
  function csPercent(r) {
    if (csData.asg_total != null) return csData.asg_total ? r.solved / csData.asg_total : 0;
    return r.tasks ? r.solved / r.tasks : 0;
  }
  function csGrade(r) {
    if (!r.tasks) return '';
    const p = pct(csPercent(r)), g = grades();
    return p >= g[5] ? 5 : p >= g[4] ? 4 : p >= g[3] ? 3 : 2;
  }
  function renderClassStats() {
    const asg = csData.asg_total != null;
    const rows = csData.rows.map(r => {
      const g = csGrade(r);
      return `<tr${r.tasks ? '' : ' class="muted-row"'}>
        <td class="name">${esc(r.name)}</td>
        <td class="num"><b>${asg ? `${r.solved} / ${csData.asg_total}` : r.solved}</b></td>
        <td class="num">${r.tasks}</td><td class="num">${r.ok1}</td><td class="num">${r.ok2}</td><td class="num">${r.bad}</td>
        <td class="num">${r.shown || ''}</td>
        <td class="num">${r.tasks ? pct(csPercent(r)) + '%' : '<span class="muted">—</span>'}</td>
        <td class="num">${r.spent ? fmtSpent(r.spent) : ''}</td>
        <td class="num">${r.out_n ? `<span style="color:var(--review)" title="уходов со страницы: ${r.out_n}">${r.out_n} · ${fmtSpent(r.out_sec * 1000) || '0 с'}</span>` : ''}</td>
        <td class="num">${r.sus || r.paste || r.ai ? `<span style="color:var(--weak)" title="⚠ ушёл на 30+ с и сразу верно · 📋 вставил ответ · 🤖 ответ нейросети (ловушка)">${[r.sus ? '⚠' + r.sus : '', r.paste ? '📋' + r.paste : '', r.ai ? '🤖' + r.ai : ''].filter(Boolean).join(' ')}</span>` : ''}</td>
        <td class="muted">${r.nums.join(', ')}</td>
        <td class="num">${r.exam != null ? r.exam : ''}</td>
        <td class="num cs-grade">${g ? `<b class="g${g}">${g}</b>` : ''}</td></tr>`;
    }).join('');
    const worked = csData.rows.filter(r => r.tasks).length;
    $('#csTable').innerHTML = `<p class="adm-hint">${fmtDate(csData.from)} ${fmtTime(csData.from)} — ${fmtDate(csData.to)} ${fmtTime(csData.to)} · ${esc(csData.asgTitle)} ·
        занимались ${worked} из ${csData.rows.length}. Вариант ЕГЭ в счёт заданий не идёт — его балл в отдельном столбце.</p>
      <div class="adm-table-wrap"><table class="adm-table"><thead><tr>
        <th>Ученик</th><th class="num">${asg ? 'Решено из подборки' : 'Решено'}</th><th class="num" title="Разных заданий, к которым приступал">Начал</th>
        <th class="num">С 1-й</th><th class="num">Со 2-й</th><th class="num">Неверно</th><th class="num" title="Открыл ответ, не решив">Ответ показан</th>
        <th class="num">%</th><th class="num">Время</th><th class="num" title="Сколько раз уходил со страницы и сколько всего был вне тренажёра">Вне тренажёра</th>
        <th class="num" title="⚠ — ушёл со страницы на 30+ с и сразу ответил верно; 📋 — вставил ответ из буфера; 🤖 — ответ нейросети (сработала ловушка)">Отметки</th><th>Номера</th>
        <th class="num">Вариант</th><th class="num">Оценка</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  function csCsv() {
    if (!csData) return;
    const asg = csData.asg_total != null;
    const head = ['Ученик', asg ? 'Решено из подборки' : 'Решено', 'Начал', 'Верно с 1-й', 'Со 2-й', 'Неверно', 'Ответ показан', '%', 'Время, мин', 'Уходов со страницы', 'Вне тренажёра, мин', 'Ушёл и сразу верно', 'Вставил ответ', 'Ответ нейросети', 'Номера', 'Вариант', 'Оценка (подсказка)'];
    const q = v => { v = String(v == null ? '' : v); if (/^[=+\-@]/.test(v)) v = "'" + v; return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const lines = [head, ...csData.rows.map(r => [r.name, asg ? `${r.solved} из ${csData.asg_total}` : r.solved, r.tasks, r.ok1, r.ok2, r.bad, r.shown,
      r.tasks ? pct(csPercent(r)) : '', Math.round(r.spent / 60000), r.out_n, Math.round(r.out_sec / 60), r.sus, r.paste, r.ai, r.nums.join(' '), r.exam == null ? '' : r.exam, csGrade(r)])];
    const csv = '﻿' + lines.map(l => l.map(q).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `${curClass.name} ${fmtDate(csData.from)}.csv`.replace(/[\\/:*?"<>|]/g, '-');
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  $('#classBody').addEventListener('click', e => {
    const p = e.target.closest('[data-cs]');
    if (p) return setCsPreset(p.dataset.cs);
    if (e.target.closest('#csShow')) { $$('#csPreset button').forEach(b => b.classList.remove('on')); return loadClassStats(); }
    if (e.target.closest('#csCsv')) return csCsv();
  });
  $('#classBody').addEventListener('change', e => {
    if (e.target.id === 'csAsg') return loadClassStats();
    if (e.target.matches('.cls-grade-cfg [data-g]')) {
      const g = grades(); g[e.target.dataset.g] = +e.target.value || 0;
      try { localStorage.setItem(GRADE_KEY, JSON.stringify(g)); } catch (err) { /* не страшно */ }
      if (csData) renderClassStats();
    }
  });
  $('#classBody').addEventListener('submit', async e => {
    if (e.target.id !== 'goalForm' || !curClass) return;
    e.preventDefault();
    try {
      const r = await api('class/goal', { id: curClass.id, goal_tasks: +$('#goalTasks').value || 0, goal_reward: $('#goalReward').value,
        battle: $('#goalBattle').checked });
      curClass.goal = r.goal_tasks; curClass.reward = r.goal_reward; curClass.battle = r.battle;
      await fetchClasses();
      toast(!r.battle ? 'Класс не участвует в битве классов' : r.goal_tasks ? `В битве · цель: ${r.goal_tasks} заданий за неделю` : 'Класс участвует в битве классов');
    } catch (err) { if (err.status !== 401) toast(err.message); }
  });
  $('#classBody').addEventListener('click', async e => {
    const c = curClass;
    if (!c) return;
    const t = e.target;
    if (t.closest('#classBuild')) { openBuilderFor(c.id); return; }
    if (t.closest('#classRename')) {
      const name = prompt('Название класса', c.name);
      if (!name) return;
      try { await api('class/save', { id: c.id, name }); loadClasses(); } catch (err) { toast(err.message); }
      return;
    }
    if (t.closest('#classDelete')) {
      if (!confirm(`Удалить класс «${c.name}»? Ученики вернутся в «Новые ученики», их результаты сохранятся. Подборки класса удалятся.`)) return;
      try { await api('class/delete', { id: c.id }); curClass = null; loadClasses(); } catch (err) { toast(err.message); }
      return;
    }
    const un = t.closest('[data-unclass]');
    if (un) {
      try { await api('class/members', { class_id: null, students: [+un.dataset.unclass] }); await fetchClasses(); renderClassList(); openClass(c.id); }
      catch (err) { toast(err.message); }
      return;
    }
    const pane = t.closest('#clsTabs [data-pane]');
    if (pane) { showClsPane(pane.dataset.pane); return; }
    const mckoWork = t.closest('[data-jr-mcko]');
    if (mckoWork) {
      mkTab = 'works';
      mkOpenWork = +mckoWork.dataset.jrMcko;
      go('mcko');
      return;
    }
    const ja = t.closest('[data-jr-asg]');
    if (ja) {
      showClsPane('asg');
      const id = +ja.dataset.jrAsg;
      if (liveId !== id) { const b = $(`[data-live="${id}"]`); if (b) b.click(); }
      setTimeout(() => { const box = $(`[data-live-box="${id}"]`); if (box) box.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
      return;
    }
    if (t.closest('[data-weak]')) { giveWeakSets(); return; }
    if (t.closest('[data-jr-full]')) { jrFull(!document.body.classList.contains('jr-full')); return; }
    if (t.closest('[data-cls-parents]')) { openClassParents(curClass.id, (classes.find(c => c.id === curClass.id) || {}).name || ''); return; }
    if (t.closest('[data-cls-import]')) { openImport(curClass.id, (classes.find(c => c.id === curClass.id) || {}).name || ''); return; }
    if (t.closest('[data-weak-build]')) { buildWeakSet(($('#clsDigest').dataset.weak || '').split(',').filter(Boolean).map(Number)); return; }
    const bd = t.closest('[data-batch-del]');
    if (bd) {
      if (!confirm('Удалить эти личные подборки у всех учеников? Решённое останется в журнале.')) return;
      try { await api('batch/delete', { class_id: curClass.id, batch: bd.dataset.batchDel }); } catch (err) { toast(err.message); return; }
      openClass(curClass.id);
      return;
    }
    const hn = t.closest('[data-hm-n]');
    if (hn) { openBuilderFor(curClass.id, +hn.dataset.hmN); return; }
    if (t.closest('#asgToBuilder')) { openBuilderFor(curClass.id); return; }
    const openSt = t.closest('[data-open-st]') || (!t.closest('button') && t.closest('#classTable tr[data-id]'));
    if (openSt) { openStudent(+(openSt.dataset.openSt || openSt.dataset.id)); return; }
    if (t.closest('#asgNew')) { editAssignment(null); return; }
    const ed = t.closest('[data-asg-edit]');
    if (ed) { editAssignment(c.assignments.find(a => a.id === +ed.dataset.asgEdit)); return; }
    const del = t.closest('[data-asg-del]');
    if (del) {
      if (!confirm(del.hasAttribute('data-lab13') ? 'Удалить назначение лаборатории и результаты учеников из журнала?' : 'Удалить подборку? Решённые задания останутся в журнале.')) return;
      try { await api('assignment/delete', { id: +del.dataset.asgDel }); openClass(c.id); } catch (err) { toast(err.message); }
    }
  });

  // ------------------------------------------------------------ конструктор подборки
  let draft = null;           // { id, title, due, tasks: [{ id, n, snip }] }
  function editAssignment(a) {
    draft = a ? { id: a.id, title: a.title, due: a.due, kind: a.kind || 'self', origKind: a.kind || 'self', tasks: a.tasks.filter(t => !t.missing).map(t => ({ id: t.id, n: t.n, snip: t.snip })) }
      : { id: null, title: '', due: null, kind: 'self', tasks: [] };
    renderDraft();
    $('#asgEditor').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function renderDraft() {
    const box = $('#asgEditor');
    if (!draft) { box.innerHTML = ''; return; }
    const due = draft.due ? new Date(draft.due * 1000).toISOString().slice(0, 10) : '';
    box.innerHTML = `<form class="adm-box adm-draft" id="draftForm">
      <h3 class="adm-h3" style="margin:0">${draft.id ? 'Изменить подборку' : 'Новая подборка'} для ${esc(curClass.name)}</h3>
      <div class="adm-draft-row">
        <input class="inp" id="dTitle" placeholder="Название, например «Графы: №1 и №15»" maxlength="80" value="${esc(draft.title)}" required>
        <label class="adm-hint">срок <input class="inp" type="date" id="dDue" value="${due}"${draft.id ? '' : ` min="${todayIso()}"`}></label>
      </div>
<label class="adm-hint">Тип работы <select class="adm-select" id="dKind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}"${(draft.kind || 'self') === k ? ' selected' : ''}>${v.name}</option>`).join('')}</select></label>
      <p class="adm-hint" id="dKindHint">${KINDS[draft.kind || 'self'].hint}</p>
      <div class="adm-draft-row">
        <span class="adm-hint">Добавить случайные:</span>
        <select class="adm-select" id="dNum">${PICK_NUMS.map(n => `<option value="${n}">№${numName(n)}${n === 28 ? ' (архив)' : ''}</option>`).join('')}</select>
        <select class="adm-select" id="dCount">${[1, 2, 3, 5, 10].map(k => `<option>${k}</option>`).join('')}</select>
        <button type="button" class="btn" id="dPick">Добавить</button>
        <span class="adm-hint">или по номеру сайта (#123), номеру КомпЕГЭ / коду ФИПИ:</span>
        <input class="inp" id="dFind" placeholder="например 10009" style="width:150px">
        <button type="button" class="btn" id="dFindBtn">Найти</button>
      </div>
      <ol class="adm-draft-list">${draft.tasks.map((t, i) => `<li>${bankTaskBadge(t, true)}
        <button type="button" class="task-link" data-task="${esc(t.id)}">${esc(t.snip || t.id)}</button>
        <span class="adm-draft-tools"><button type="button" class="link-btn" data-up="${i}" title="Выше">↑</button>
        <button type="button" class="link-btn danger" data-rm="${i}" title="Убрать">×</button></span></li>`).join('')}</ol>
      ${draft.tasks.length ? '' : '<p class="adm-hint">Заданий пока нет — добавьте случайные по номеру или найдите конкретные.</p>'}
      <div class="adm-draft-row">
        <button type="submit" class="btn primary">${draft.id ? 'Сохранить' : 'Отправить классу'} · ${draft.tasks.length} ${plural(draft.tasks.length, 'задание', 'задания', 'заданий')}</button>
        ${handoutDraftButton('class', draft.tasks.length)}
        <button type="button" class="btn ghost" id="dCancel">Отмена</button>
      </div></form>`;
  }
  $('#classBody').addEventListener('submit', async e => {
    if (e.target.id !== 'draftForm') return;
    e.preventDefault();
    draft.title = $('#dTitle').value;
    const due = $('#dDue').value;
    try {
      if (!kindChangeOk(draft.id && draft.origKind, $('#dKind').value)) return;
      const r = await api('assignment/save', { id: draft.id, class_id: curClass.id, title: draft.title, kind: $('#dKind').value, grading: grades(),
        due: due ? new Date(due + 'T23:59:00').getTime() / 1000 : null, tasks: draft.tasks.map(t => t.id) });
      toast(draft.id ? 'Подборка сохранена' + keptNote(r) : 'Подборка отправлена классу');
      draft = null;
      openClass(curClass.id);
    } catch (err) { if (err.status !== 401) toast(err.message); }
  });
  $('#classBody').addEventListener('click', async e => {
    if (!draft) return;
    const t = e.target;
    const keep = () => { draft.kind = $('#dKind').value; draft.title = $('#dTitle').value; const d = $('#dDue').value; draft.due = d ? new Date(d + 'T23:59:00').getTime() / 1000 : null; };
    if (t.closest('#dCancel')) { draft = null; renderDraft(); return; }
    if (t.closest('#dPick')) {
      keep();
      const n = $('#dNum').value, k = $('#dCount').value;
      try {
        const d = await api(`bank/pick?n=${n}&count=${k}&skip=${encodeURIComponent(draft.tasks.map(x => x.id).join(','))}`);
        if (!d.tasks.length) toast('Заданий этого номера больше нет');
        draft.tasks.push(...d.tasks);
        renderDraft();
        $('#dNum').value = n; $('#dCount').value = k;
      } catch (err) { toast(err.message); }
      return;
    }
    if (t.closest('#dFindBtn')) {
      keep();
      const q = $('#dFind').value.trim();
      if (!q) return;
      try {
        const d = await api('bank/find?q=' + encodeURIComponent(q));
        if (draft.tasks.some(x => x.id === d.id)) toast('Это задание уже в подборке');
        else draft.tasks.push(d);
        renderDraft();
      } catch (err) { toast(err.message); }
      return;
    }
    const up = t.closest('[data-up]');
    if (up) { keep(); const i = +up.dataset.up; if (i > 0) [draft.tasks[i - 1], draft.tasks[i]] = [draft.tasks[i], draft.tasks[i - 1]]; renderDraft(); return; }
    const rm = t.closest('[data-rm]');
    if (rm) { keep(); draft.tasks.splice(+rm.dataset.rm, 1); renderDraft(); }
  });
  $('#classBody').addEventListener('keydown', e => {
    if (e.target.id === 'dFind' && e.key === 'Enter') { e.preventDefault(); $('#dFindBtn').click(); }
  });

  // ------------------------------------------------------------ карточка ученика
  let st = null;          // { student, attempts, forecast_history }
  let studentLoadVersion = 0;
  let studentLoadId = null;
  const studentMoves = new Set();
  const studentCurrent = s => tab === 'student' && st?.student === s && String(studentLoadId) === String(s.id);
  let jFilter = 'all', jNum = null;
  async function openStudent(id) {
    const request = ++studentLoadVersion;
    studentLoadId = id;
    const days = +$('#stPeriod').value, prev = st && st.student ? st.student.id : null;
    let from = 0;
    if (days) { const d = new Date(); d.setHours(0, 0, 0, 0); from = d.getTime() / 1000 - (days - 1) * 86400; }
    try {
      const result = await api(`student?id=${id}&from=${from}`);
      if (request !== studentLoadVersion) return;
      st = result;
    } catch (e) { if (request === studentLoadVersion && e.status !== 401) toast(e.message); return; }
    jNum = null;
    if (String(prev) !== String(id)) { voidOpen = false; voidPrev = null; }         // другой ученик — панель отмены закрыта
    go('student');
    renderStudent();
  }
  $('#stPeriod').addEventListener('change', () => { if (st) openStudent(st.student.id); });
  $('#stTeacher').addEventListener('change', async e => {
    const s = st.student, teacherId = +e.target.value;
    if (studentMoves.has(s.id)) return;
    const t = teachers.find(x => x.id === teacherId);
    if (!confirm(`Передать ученика учителю «${t ? t.name : ''}»? Класс у ученика снимется.`)) { renderStudent(); return; }
    studentMoves.add(s.id);
    $('#stTeacher').disabled = $('#stClass').disabled = true;
    try {
      await api('student/teacher', { id: s.id, teacher_id: teacherId });
      s.teacher_id = teacherId;
      s.class_id = null;
      if (st?.student.id === s.id) { st.student.teacher_id = teacherId; st.student.class_id = null; }
      await fetchClasses();
      toast('Ученик передан');
    } catch (err) { if (err.status !== 401) toast(err.message); }
    finally { studentMoves.delete(s.id); if (tab === 'student' && st?.student.id === s.id) renderStudent(); }
  });
  $('#stClass').addEventListener('change', async e => {
    const s = st.student, classId = +e.target.value || null;
    if (studentMoves.has(s.id)) return;
    studentMoves.add(s.id);
    $('#stTeacher').disabled = $('#stClass').disabled = true;
    try {
      await api('class/members', { class_id: classId, students: [s.id] });
      s.class_id = classId;
      if (st?.student.id === s.id) st.student.class_id = classId;
      await fetchClasses();
      toast('Класс изменён');
    } catch (err) { if (err.status !== 401) toast(err.message); }
    finally { studentMoves.delete(s.id); if (tab === 'student' && st?.student.id === s.id) renderStudent(); }
  });
  $('#backBtn').addEventListener('click', () => { if (backTab === 'classes' && curClass) { go('classes'); } else go('students'); });

  function renderStudent() {
    const s = st.student, A = st.attempts;
    $('#stTeacher').disabled = $('#stClass').disabled = studentMoves.has(s.id);
    $('#stName').innerHTML = esc(s.name) + (s.role === 'admin' ? ' <span class="adm-tag">👑 admin</span>' : '')
      + (s.no_rank ? ' <span class="adm-tag norank" title="Не участвует в рейтингах: лига, ТОПы, корона, битва классов, Forbes, Эло, сезоны">🚫 вне рейтингов</span>' : '');
    $('#stNoRank').textContent = s.no_rank ? '↺ Вернуть в рейтинги' : '🚫 Убрать из рейтингов';
    $('#stRole').textContent = s.role === 'admin' ? 'Снять плашку admin' : '👑 Плашка admin';
    const periodDays = +$('#stPeriod').value;
    let from = 0;
    if (periodDays) { const d = new Date(); d.setHours(0, 0, 0, 0); from = d.getTime() / 1000 - (periodDays - 1) * 86400; }
    $('#stExport').href = `api/admin/export.csv?student=${s.id}&from=${from}`;

    const ok1 = A.filter(a => a.score === 1).length;
    const ok2 = A.filter(a => a.score === 0.5).length;
    const bad = A.length - ok1 - ok2;
    const spent = A.reduce((x, a) => x + (a.spent_ms || 0), 0);
    const fh = st.forecast_history || [];
    let trend = '';
    if (fh.length > 1) {
      const lim = new Date(Date.now() - 7 * DAY).toISOString().slice(0, 10);
      const old = fh.filter(x => x.d <= lim).pop() || fh[0];
      const dlt = fh[fh.length - 1].s - old.s;
      trend = dlt ? `${dlt > 0 ? '▲ +' : '▼ '}${dlt} с ${old.d.split('-').reverse().slice(0, 2).join('.')}` : 'без изменений';
    }
    const rv = st.reveals || { granted: 0, blocked: 0, early: 0 };
    const act = st.activity || {};
    const nSus = A.filter(a => flagsOf(a).includes('sus')).length, nPaste = A.filter(a => flagsOf(a).includes('paste')).length,
      nAi = A.filter(a => flagsOf(a).includes('ai')).length;
    $('#stClass').innerHTML = '<option value="0">Без класса</option>' + classes
      .filter(c => !ME.is_main || c.teacher_id === s.teacher_id)
      .map(c => `<option value="${c.id}" ${c.id === s.class_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    $('#stTeacher').innerHTML = teachers.map(t =>
      `<option value="${t.id}" ${t.id === s.teacher_id ? 'selected' : ''}>Учитель: ${esc(t.name)}</option>`).join('');
    const exams = st.exams || [];
    const card = (k, v, sub, color) => `<div class="adm-card"><div class="k">${k}</div><div class="v"${color ? ` style="color:${color}"` : ''}>${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
    $('#stCards').innerHTML = [
      card('Решено заданий', A.length, A.length ? `${ok1} верно · ${ok2} со 2-й · ${bad} ошибок` : 'за выбранный период'),
      card('Верно с 1-й попытки', A.length ? pct(ok1 / A.length) + '%' : '—', '',
        A.length ? (ok1 / A.length >= 0.8 ? 'var(--good)' : ok1 / A.length >= 0.5 ? 'var(--mid)' : 'var(--weak)') : ''),
      card('Прогноз ЕГЭ', s.forecast != null ? s.forecast : '—', s.forecast != null ? trend : 'появится после 10 ответов'),
      card('Время на задания', spent ? fmtMinutes(spent) : '—', A.length && spent ? `в среднем ${fmtSpent(spent / A.length)} на задание` : ''),
      card('Был(а) на сайте', `<span style="font-size:16px">${fmtWhen(s.last_seen)}</span>`, `в тренажёре с ${fmtDate(s.created)}`),
      card('Показал ответ', rv.granted, [
        rv.blocked ? `<span style="color:var(--weak)">упёрся в лимит: ${rv.blocked}</span>` : '',
        rv.early ? `просил раньше времени: ${rv.early}` : '',
        A.length ? `${pct(rv.granted / A.length)}% заданий` : ''].filter(Boolean).join(' · '),
        rv.blocked || (A.length >= 10 && rv.granted / A.length >= 0.5) ? 'var(--weak)' : ''),
      card('Уровень', st.game ? `${st.game.level}` : '—', st.game ? `${esc(st.game.title)} · ${st.game.xp} XP · за неделю +${st.game.week} · достижений ${(st.game.ach || []).filter(a => a.got).length}` : ''),
      card('Огонёк', st.game ? `🔥 ${st.game.fire}` : '—', st.game
        ? `заморозок ❄️ ${st.game.freezes || 0} из 4 · <button type="button" class="btn ghost" data-fire-restore title="Например, после сбоя сервера: недостающие дни засчитаются огоньку">Восстановить</button>` : ''),
      card('Уходил со вкладки', act.away ? act.away.count : 0, [
        act.away ? `всего ${fmtMinutes(act.away.sec * 1000)}` : 'ни разу за период',
        nSus ? `<span style="color:var(--weak)">⚠ ушёл и сразу верно: ${nSus}</span>` : '',
        nPaste ? `<span style="color:var(--weak)">📋 вставил ответ: ${nPaste}</span>` : '',
        nAi ? `<span style="color:var(--weak)">🤖 ответ нейросети: ${nAi}</span>` : '',
        act.away && act.away.exam ? `<span style="color:var(--weak)">во время варианта: ${act.away.exam}</span>` : '',
        act.shot ? `<span style="color:var(--weak)">клавиши снимка экрана: ${act.shot.count}</span>` : ''].filter(Boolean).join(' · '),
        (act.shot && act.shot.count) || (act.away && act.away.exam) || nSus || nPaste || nAi ? 'var(--weak)' : ''),
      card('Варианты ЕГЭ', exams.length ? exams[0].test_score : '—', exams.length
        ? `последний ${fmtDate(exams[0].finished)}: ${exams[0].primary_score} перв. · ${fmtMinutes((exams[0].finished - exams[0].started) * 1000)}${exams.length > 1 ? ` · всего ${exams.length}, лучший ${Math.max(...exams.map(e => e.test_score))}` : ''}`
          + (exams[0].away || exams[0].fs || exams[0].paste
            ? `<br><span style="color:var(--weak)">строгий режим: уходов ${exams[0].away}${exams[0].away_sec ? ` (${fmtMinutes(exams[0].away_sec * 1000)})` : ''}, выходов из полного экрана ${exams[0].fs}${exams[0].paste ? `, вставок ${exams[0].paste}` : ''}</span>`
            : '<br>строгий режим: без нарушений')
        : 'ещё не решал'),
    ].join('');
    $('#stExams').innerHTML = exams.length ? `<h3 class="adm-h3">Варианты ЕГЭ · ${exams.length}</h3>
      <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Сдан</th><th class="num">Тестовый</th><th class="num">Первичный</th>
        <th class="num">Верно целиком</th><th class="num">Без ответа</th><th class="num">Время</th><th class="num" title="Уходы со страницы / выходы из полного экрана во время варианта">Уходы</th><th></th></tr></thead>
      <tbody>${exams.map(x => `<tr><td>${fmtWhen(x.finished)}</td><td class="num"><b class="exs b${x.test_score >= 80 ? 'g' : x.test_score >= 60 ? 'a' : x.test_score >= 40 ? 'm' : 'w'}">${x.test_score}</b></td>
        <td class="num">${x.primary_score} / 29</td><td class="num">${x.full} из ${x.total}</td><td class="num">${x.blank || ''}</td>
        <td class="num">${fmtMinutes((x.finished - x.started) * 1000)}</td><td class="num">${x.away || x.fs ? `<span style="color:var(--weak)">${x.away}/${x.fs}</span>` : ''}</td>
        <td class="num"><button type="button" class="btn ghost" data-exam="${esc(x.id)}">Разбор</button></td></tr>`).join('')}</tbody></table></div>` : '';
    const ipLine = $('#stIp');
    if (ipLine) {
      ipLine.hidden = false;
      ipLine.innerHTML = (s.consent_ok ? `Документы приняты ${fmtWhen(s.consent_ts)}${s.consent_ip ? ` с адреса <code>${esc(s.consent_ip)}</code>` : ''}. `
          : '<b>Документы ещё не приняты</b> — ученик примет их при следующем входе. ')
        + (s.has_password ? 'Пароль задан. ' : '<b>Пароль не задан</b> — ученик задаст его при следующем входе с кодом приглашения. ')
        + (s.last_ip ? `Последний вход с адреса <code>${esc(s.last_ip)}</code>${(st.same_ip || []).length
        ? `. С него же входили: ${st.same_ip.map(esc).join(', ')}. Для класса за одним адресом школы это нормально; много новых ФИО с одного адреса — повод проверить.`
        : ''}` : '');
    }

    stVoidRender();
    // где ученик сейчас вошёл: устройства, адреса, школьный ли компьютер
    const SS = st.sessions || [];
    $('#stSessions').innerHTML = SS.length ? `<details class="adm-sess"><summary>Где выполнен вход · ${SS.length}${SS.some(x => x.shared) ? ' · есть компьютер в классе' : ''}</summary>
      <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Устройство</th><th>Адрес</th><th>Вошёл</th><th>Был(а)</th></tr></thead>
      <tbody>${SS.map(x => `<tr><td>${esc(x.device)}${x.shared ? ' · 🏫 класс' : ''}</td><td><code>${esc(x.ip)}</code></td>
        <td class="muted">${fmtWhen(x.created)}</td><td class="muted">${fmtWhen(x.last_seen)}</td></tr>`).join('')}</tbody></table></div></details>` : '';

    // по номерам
    const per = {};
    for (const a of A) {
      const x = per[a.n] || (per[a.n] = { t: 0, ok: 0, bad: 0 });
      x.t++;
      if (a.score === 1) x.ok++;
      if (a.score === 0) x.bad++;
    }
    $('#stNums').innerHTML = [...Array.from({ length: 27 }, (_, i) => i + 1), ...(per[28] ? [28] : [])].map(n => {
      const x = per[n];
      const acc = x ? x.ok / x.t : null;
      const lv = !x ? 'none' : acc >= 0.8 ? 'good' : acc >= 0.5 ? 'mid' : 'weak';
      return `<button type="button" class="adm-num lv-${lv}${lv === 'none' ? ' none' : ''}${jNum === n ? ' on' : ''}" data-n="${n}" ${x ? '' : 'disabled'}>
        <span class="nn">№${numName(n)}</span>
        <span class="nc">${x ? `${x.t} · ${pct(acc)}% верно` : 'не решал'}</span>
        ${x && x.bad ? `<span class="nb">ошибок: ${x.bad}</span>` : ''}
      </button>`;
    }).join('');

    // по дням
    const byDay = new Map();
    for (const a of A) {
      const d = new Date(a.ts * 1000);
      const k = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(a);
    }
    $('#stDays').innerHTML = byDay.size ? [...byDay.entries()].map(([k, arr]) => {
      const d = new Date(arr[0].ts * 1000);
      const o1 = arr.filter(a => a.score === 1).length, o2 = arr.filter(a => a.score === 0.5).length;
      const bads = arr.filter(a => a.score === 0);
      const nums = [...new Set(arr.map(a => a.n))].sort((a, b) => a - b);
      const badByN = {};
      bads.forEach(a => { badByN[a.n] = (badByN[a.n] || 0) + 1; });
      const spentDay = arr.reduce((x, a) => x + (a.spent_ms || 0), 0);
      return `<div class="adm-day">
        <div class="d">${pad(d.getDate())}.${pad(d.getMonth() + 1)}<span>${WEEKDAYS[d.getDay()]}</span></div>
        <div>
          <b>${arr.length}</b> ${plural(arr.length, 'задание', 'задания', 'заданий')}: ${o1} верно${o2 ? `, ${o2} со 2-й попытки` : ''}, <span style="color:${bads.length ? 'var(--weak)' : 'inherit'}">${bads.length} ${plural(bads.length, 'ошибка', 'ошибки', 'ошибок')}</span>${spentDay ? ` · ${fmtMinutes(spentDay)}` : ''}
          <div class="chips">
            <span class="muted" style="font-size:12px">Номера: ${nums.map(n => '№' + n).join(', ')}</span>
          </div>
          ${bads.length ? `<div class="chips">${Object.entries(badByN).sort((a, b) => a[0] - b[0]).map(([n, c]) =>
            `<span class="chip weak" data-n="${n}">ошибка в №${numName(n)}${c > 1 ? ' ×' + c : ''}</span>`).join('')}</div>` : ''}
        </div>
      </div>`;
    }).join('') : '<p class="adm-empty">За выбранный период ученик не решал.</p>';

    renderAway();
    renderJournal();
  }

  /** Сводка «вне тренажёра» по дням: сколько раз уходил, сколько всего и на каких заданиях. */
  const AWAY_KIND = { away: 'ушёл со страницы', fs: 'вышел из полного экрана', paste: 'вставил ответ', shot: 'клавиши снимка экрана' };
  function renderAway() {
    const L = st.away_log || [];
    if (!L.length) { $('#stAway').innerHTML = '<p class="adm-empty">За выбранный период со страницы не уходил.</p>'; return; }
    const days = new Map();
    for (const e of L) {
      const k = fmtDate(e.ts);
      if (!days.has(k)) days.set(k, []);
      days.get(k).push(e);
    }
    $('#stAway').innerHTML = [...days].map(([day, arr]) => {
      const aw = arr.filter(e => e.kind === 'away');
      const sec = aw.reduce((x, e) => x + (e.dur || 0), 0);
      const by = new Map();
      for (const e of aw) {
        const k = e.exam ? 'Вариант ЕГЭ' : e.n ? '№' + e.n : 'задание';
        const x = by.get(k) || { c: 0, s: 0 };
        x.c++; x.s += e.dur || 0;
        by.set(k, x);
      }
      const other = arr.filter(e => e.kind !== 'away');
      const chips = [...by].map(([k, x]) => `<span class="chip${x.s >= 60 ? ' weak' : ''}">${k}${x.c > 1 ? ' ×' + x.c : ''} · ${fmtSpent(x.s * 1000) || '0 с'}</span>`).join('')
        + other.map(e => `<span class="chip weak">${AWAY_KIND[e.kind] || e.kind}${e.exam ? ' (вариант)' : ''}</span>`).join('');
      const rows = arr.map(e => `<tr><td class="muted">${fmtTime(e.ts)}</td><td>${AWAY_KIND[e.kind] || e.kind}</td>
        <td class="num">${e.kind === 'away' ? fmtSpent(e.dur * 1000) || '—' : ''}</td>
        <td>${e.exam ? '<b>вариант ЕГЭ</b> · ' : ''}${e.n ? `<button type="button" class="task-link" data-task="${esc(e.task_id)}">№${e.n}</button> <span class="task-snip">${esc(e.snip || '')}</span>` : ''}</td></tr>`).join('');
      return `<div class="adm-away-day"><div class="adm-away-sum"><b>${day}</b> · уходил ${aw.length} ${plural(aw.length, 'раз', 'раза', 'раз')}, всего ${sec ? (sec < 60 ? fmtSpent(sec * 1000) : fmtMinutes(sec * 1000)) : '—'}
          <div class="chips">${chips}</div></div>
        <details><summary>Подробно</summary><div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Время</th><th>Что</th><th class="num">Сколько</th><th>Задание</th></tr></thead>
          <tbody>${rows}</tbody></table></div></details></div>`;
    }).join('');
  }

  function renderJournal() {
    const A = st.attempts.filter(a => (jNum == null || a.n === jNum) &&
      (jFilter === 'all' || (jFilter === 'flag' ? flagsOf(a).length > 0 : jFilter === 'bad' ? resultOf(a).bad : !resultOf(a).bad)));
    $$('#stFilters button').forEach(b => b.classList.toggle('on', b.dataset.f === jFilter));
    const nf = $('#numFilter');
    nf.hidden = jNum == null;
    nf.innerHTML = jNum == null ? '' : `только №${jNum} <button type="button" class="link-btn" id="clearNum">× сбросить</button>`;
    $$('#stNums .adm-num').forEach(b => b.classList.toggle('on', +b.dataset.n === jNum));
    $('#journalTitle').textContent = `Журнал · ${A.length} ${plural(A.length, 'запись', 'записи', 'записей')}`;
    $('#journalEmpty').hidden = A.length > 0;
    $('#stJournal').hidden = A.length === 0;
    // одна подборка — смена 05:00–16:15 или 16:15–05:00 (ночь — к вечеру прошлого дня); вариант ЕГЭ — своей подборкой
    const groups = new Map();
    for (const a of A) {
      let key, label;
      if (a.exam) {
        key = 'x:' + a.exam;
        label = `Вариант ЕГЭ · ${fmtDate(a.ts)}`;
      } else {
        const d = new Date(a.ts * 1000);
        const mins = d.getHours() * 60 + d.getMinutes();
        const day = mins >= 16 * 60 + 15 ? 'pm' : mins >= 5 * 60 ? 'am' : 'pm';
        if (mins < 5 * 60) d.setDate(d.getDate() - 1);
        key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${day}`;
        label = `${fmtDate(d.getTime() / 1000)} · ${day === 'am' ? '05:00–16:15' : '16:15–05:00'}`;
      }
      if (!groups.has(key)) groups.set(key, { label, exam: !!a.exam, rows: [] });
      groups.get(key).rows.push(a);
    }
    const groupHead = g => {
      const ok = g.rows.filter(a => !resultOf(a).bad).length;
      const spent = g.rows.reduce((x, a) => x + (a.spent_ms || 0), 0);
      const tasks = new Set(g.rows.map(a => a.task_id)).size;
      return `<tr class="j-group${g.exam ? ' j-exam' : ''}"><td colspan="8"><b>${esc(g.label)}</b>
        <span class="muted"> · ${tasks} ${plural(tasks, 'задание', 'задания', 'заданий')} · верно ${ok}, ошибок ${g.rows.length - ok}${spent ? ` · ${fmtSpent(spent)}` : ''}</span></td></tr>`;
    };
    $('#stJournal tbody').innerHTML = [...groups.values()].map(g => groupHead(g) + g.rows.map(a => {
      const r = resultOf(a);
      return `<tr>
        <td class="muted" style="white-space:nowrap">${fmtDate(a.ts)} ${fmtTime(a.ts)}</td>
        <td class="num"><b>${a.n}</b></td>
        <td><button type="button" class="task-link" data-task="${esc(a.task_id)}">${esc(BANK_NAMES[a.bank] || a.bank)} · ${esc(idOf(a.task_id))}</button>
            <span class="task-snip">${esc(a.snip || '')}</span></td>
        <td class="ans">${answersCell(a)}${a.has_code ? ` <button type="button" class="link-btn code-link" data-code="${esc(a.task_id)}" title="Решение, которое ученик прикрепил к заданию">код</button>` : ''}${provenanceHtml(a)}</td>
        <td class="ans">${esc(a.correct)}</td>
        <td><span class="res ${r.cls}">${r.text}</span>${flagsHtml(a)}</td>
        <td class="num muted">${fmtSpent(a.spent_ms)}</td>
        <td class="num">${a.away ? `<span style="color:var(--review)" title="уходил со вкладки, пока решал${a.away_sec ? ' · всего ' + fmtSpent(a.away_sec * 1000) : ''}">${a.away}${a.away_sec ? `<small> · ${fmtSpent(a.away_sec * 1000)}</small>` : ''}</span>` : ''}</td>
      </tr>`;
    }).join('')).join('');
  }
  $('#stFilters').addEventListener('click', e => {
    const b = e.target.closest('button[data-f]');
    if (b) { jFilter = b.dataset.f; renderJournal(); }
    if (e.target.id === 'clearNum') { jNum = null; renderJournal(); }
  });
  $('#stNums').addEventListener('click', e => {
    const b = e.target.closest('.adm-num');
    if (!b || b.disabled) return;
    const n = +b.dataset.n;
    jNum = jNum === n ? null : n;
    renderJournal();
    $('#journalTitle').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#stDays').addEventListener('click', e => {
    const c = e.target.closest('.chip[data-n]');
    if (!c) return;
    jNum = +c.dataset.n;
    jFilter = 'bad';
    renderJournal();
    $('#journalTitle').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  $('#stRename').addEventListener('click', async () => {
    const s = st.student;
    const name = prompt('Новое ФИО ученика. Если такое ФИО уже есть, журналы объединятся.', s.name);
    if (!name || name.trim() === s.name) return;
    try {
      const r = await api('student/rename', { id: s.id, name });
      toast(r.merged_into ? 'Журналы объединены' : 'Переименовано');
      if (studentCurrent(s)) openStudent(r.merged_into || s.id);
    } catch (e) { if (e.status !== 401) toast(e.message); }
  });
  $('#stRole').addEventListener('click', async () => {
    const s = st.student, on = s.role !== 'admin';
    if (!confirm(on ? `Выдать «${s.name}» золотую плашку «👑 admin» рядом с именем на сайте?` : `Снять плашку «👑 admin» у «${s.name}»?`)) return;
    try { await api('student/role', { id: s.id, admin: on }); toast(on ? 'Плашка выдана' : 'Плашка снята'); if (studentCurrent(s)) openStudent(s.id); }
    catch (e) { if (e.status !== 401) toast(e.message); }
  });
  $('#stCards').addEventListener('click', async e => {
    if (!e.target.closest('[data-fire-restore]')) return;
    const s = st.student, now = (st.game && st.game.fire) || 0;
    const v = prompt(`Сколько дней огонька должно быть у «${s.name}»? Сейчас: ${now}.\nНедостающие дни до сегодняшнего засчитаются как восстановленные.`, String(Math.max(now, 1)));
    if (v == null) return;
    const days = parseInt(v, 10);
    if (!(days >= 1 && days <= 365)) { toast('Нужно число от 1 до 365'); return; }
    try {
      const r = await api('student/fire', { id: s.id, days });
      toast(r.added ? `Огонёк восстановлен: ${r.fire} дн.` : `Огонёк уже ${r.fire} дн. — восстанавливать нечего`);
      if (studentCurrent(s)) openStudent(s.id);
    } catch (x) { if (x.status !== 401) toast(x.message); }
  });
  // ---- отменить ответы за промежуток: в аккаунт зашёл кто-то другой. Сначала — что попадёт, потом — в корзину (можно вернуть)
  let voidOpen = false, voidPrev = null;
  const dtLocal = ts => { const d = new Date(ts * 1000); d.setSeconds(0, 0); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const dtTs = v => (v ? new Date(v).getTime() / 1000 : 0);
  function stVoidRender() {
    const V = (st && st.voids) || [], box = $('#stVoid');
    if (!box) return;
    const past = V.length ? `<div class="void-past">${V.map(v => `<div><span>🧹 ${fmtWhen(v.ts)} отменено ${v.n} ${pluralRu(v.n, 'ответ', 'ответа', 'ответов')}
      <span class="muted">(ответы ${new Date(v.t_from * 1000).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
        — ${new Date(v.t_to * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })})</span></span>
      <button type="button" class="btn ghost" data-void-undo="${esc(v.batch)}">↺ Вернуть</button></div>`).join('')}</div>` : '';
    if (!voidOpen) { box.innerHTML = past ? `<div class="adm-box void-box">${past}</div>` : ''; return; }
    const now = Date.now() / 1000, P = voidPrev;
    box.innerHTML = `<div class="adm-box void-box"><h3 class="adm-h3" style="margin-top:0">Отменить ответы за промежуток</h3>
      <p class="adm-hint">Если в аккаунт зашёл кто-то другой: его ответы уберутся из журнала, а опыт, монеты за задания, точность, огонёк,
        прогноз и место в рейтингах пересчитаются сами. Отменённое хранится — его можно вернуть. Время — по журналу ниже (с точностью до минуты, конец включительно).</p>
      <div class="th-form"><label>С<input class="inp" type="datetime-local" id="voidFrom" value="${esc(P ? P.from_v : dtLocal(now - 3600))}"></label>
        <label>По<input class="inp" type="datetime-local" id="voidTo" value="${esc(P ? P.to_v : dtLocal(now))}"></label>
        <button type="button" class="btn" id="voidPreview">Показать, что попадёт</button>
        <button type="button" class="btn ghost" id="voidClose">Закрыть</button></div>
      ${P ? (P.n ? `<div class="void-sum"><b>${P.n} ${pluralRu(P.n, 'ответ', 'ответа', 'ответов')}</b>: верно ${P.ok}, неверно ${P.bad}${P.exam ? `, из варианта ${P.exam}` : ''}
          · номера ${P.nums.join(', ') || '—'}${P.gift_ops ? ` · <span class="void-warn">в это время ещё ${P.gift_ops} ${pluralRu(P.gift_ops, 'операция', 'операции', 'операций')} с подарками — их отмена не затронет</span>` : ''}</div>
        <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Когда</th><th class="num">№</th><th>Ответ</th><th>Итог</th></tr></thead>
          <tbody>${P.list.map(a => `<tr><td class="muted">${new Date(a.ts * 1000).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
            <td class="num">${a.n || ''}</td><td><code>${esc(a.answer)}</code>${a.exam ? ' <span class="muted">· вариант</span>' : ''}</td>
            <td>${a.score >= 1 ? '✅' : a.score > 0 ? '½' : '❌'}</td></tr>`).join('')}${P.n > P.list.length ? `<tr><td colspan="4" class="muted">и ещё ${P.n - P.list.length}…</td></tr>` : ''}</tbody></table></div>
        <div class="th-form"><button type="button" class="btn danger" id="voidGo">Отменить ${P.n} ${pluralRu(P.n, 'ответ', 'ответа', 'ответов')}</button></div>`
        : '<p class="adm-empty">За этот промежуток ответов нет.</p>') : ''}
      ${past}</div>`;
  }
  $('#stVoidBtn')?.addEventListener('click', () => { voidOpen = !voidOpen; voidPrev = null; stVoidRender(); if (voidOpen) $('#stVoid').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  $('#stVoid')?.addEventListener('click', async e => {
    if (!st) return;
    const s = st.student, sid = s.id;
    if (e.target.closest('#voidClose')) { voidOpen = false; voidPrev = null; stVoidRender(); return; }
    if (e.target.closest('#voidPreview')) {
      const button = e.target.closest('#voidPreview');
      if (button.disabled) return;
      button.disabled = true;
      const fv = $('#voidFrom').value, tv = $('#voidTo').value, from = dtTs(fv), to = dtTs(tv) + 59.999;   // конец минуты — включительно
      try {
        const result = await api('student/void', { id: sid, from, to, preview: true });
        if (!studentCurrent(s) || !voidOpen || !button.isConnected) return;
        voidPrev = Object.assign(result, { from, to, from_v: fv, to_v: tv });
      }
      catch (err) { if (err.status !== 401) toast(err.message); return; }
      finally { if (button.isConnected) button.disabled = false; }
      stVoidRender();
      return;
    }
    if (e.target.closest('#voidGo') && voidPrev) {
      if (!confirm(`Отменить ${voidPrev.n} ${pluralRu(voidPrev.n, 'ответ', 'ответа', 'ответов')} у «${st.student.name}»?\n\nОни уберутся из журнала, статистика пересчитается. Вернуть можно здесь же.`)) return;
      try { const r = await api('student/void', { id: sid, from: voidPrev.from, to: voidPrev.to }); toast(`Отменено: ${r.voided}`); }
      catch (err) { if (err.status !== 401) toast(err.message); return; }
      if (!studentCurrent(s)) return;
      voidOpen = false; voidPrev = null;
      openStudent(sid);
      return;
    }
    const u = e.target.closest('[data-void-undo]');
    if (u) {
      if (!confirm('Вернуть отменённые ответы в журнал?')) return;
      try { const r = await api('student/void-undo', { id: sid, batch: u.dataset.voidUndo }); toast(`↺ Возвращено: ${r.restored}`); }
      catch (err) { if (err.status !== 401) toast(err.message); return; }
      if (studentCurrent(s)) openStudent(sid);
    }
  });
  $('#stNoRank').addEventListener('click', async () => {
    const s = st.student, on = !s.no_rank;
    if (!confirm(on ? `Убрать «${s.name}» из всех рейтингов?\n\nЛига, ТОПы дня, недели и месяца, корона задания дня, битва классов, Forbes, Эло и сезоны — его там не будет, `
        + 'и места других сдвинутся. Заниматься, получать монеты, дарить и торговать он сможет как раньше. Вернуть можно здесь же.'
      : `Вернуть «${s.name}» в рейтинги?`)) return;
    try { await api('student/norank', { id: s.id, on }); toast(on ? '🚫 Убран из рейтингов' : '↺ Снова в рейтингах'); if (studentCurrent(s)) openStudent(s.id); }
    catch (e) { if (e.status !== 401) toast(e.message); }
  });
  $('#stLogout').addEventListener('click', async () => {
    const s = st.student;
    if (!confirm(`Выйти у «${s.name}» на всех устройствах?\n\nНапример, если он забыл выйти на компьютере в классе. Войти можно снова по ФИО и паролю; если под ним заходил кто-то другой, лучше ещё и сбросить пароль.`)) return;
    try {
      const r = await api('student/logout', { id: s.id });
      toast(r.ended ? `Вход закрыт на устройствах: ${r.ended}` : 'Открытых входов не было');
      if (studentCurrent(s)) openStudent(s.id);
    } catch (e) { if (e.status !== 401) toast(e.message); }
  });
  $('#logoutHere').addEventListener('click', async () => {
    if (!confirm('Конец урока: выйти всем вашим ученикам на компьютерах этой сети?\n\nЗакроются входы с того же адреса, что у вас сейчас (компьютеры класса). Вход дома и на телефонах с мобильным интернетом не тронется.')) return;
    try {
      const r = await api('logout-here', {});
      toast(r.ended ? `Вышли на компьютерах класса: ${r.ended} ${pluralRu(r.ended, 'вход', 'входа', 'входов')}` : 'С этого адреса сейчас никто не вошёл');
    } catch (e) { if (e.status !== 401) toast(e.message); }
  });
  // ---- отчёт родителям: ссылка «только просмотр» и почта для письма раз в неделю
  const parentLink = tok => `${location.origin}/parent?t=${tok}`;
  function copyText(text, ok) {
    try { navigator.clipboard.writeText(text).then(() => toast(ok), () => prompt('Скопируйте:', text)); } catch (x) { prompt('Скопируйте:', text); }
  }
  async function openParent(sid, name) {
    let d;
    try { d = await api('student/parent', { id: sid }); } catch (e) { if (e.status !== 401) toast(e.message); return; }
    const box = $('#parentBody');
    $('#parentTitle').textContent = 'Отчёт для родителей';
    const draw = () => {
      box.innerHTML = `<p class="fm-note"><b>${esc(name)}</b>: родитель видит занятия за 4 недели, прогноз балла, работы с оценками и что не сдано,
          слабые номера. Только этого ученика, ничего нельзя изменить.</p>
        <div class="inv-row"><code>${esc(parentLink(d.token).replace(/^https?:\/\//, ''))}</code></div>
        <div class="adm-row-btns"><button type="button" class="btn primary" data-pcopy>Скопировать ссылку</button>
          <a class="btn ghost" href="${esc(parentLink(d.token))}" target="_blank" rel="noopener">Открыть</a>
          <button type="button" class="btn ghost" data-pnew title="Старая ссылка перестанет работать">Новая ссылка</button></div>
        <h3 class="adm-h3" style="margin-top:14px">Письмо родителю раз в неделю</h3>
        <div class="login-form"><input class="inp" id="parentEmail" type="email" maxlength="120" placeholder="почта родителя" value="${esc(d.email)}">
          <button type="button" class="btn primary" data-pmail>Сохранить</button></div>
        <p class="fm-note">${d.mail_on ? 'По понедельникам — итоги недели и ссылка на отчёт. Пусто — письма не приходят.' : 'Отправка писем на сервере пока не настроена — сохраните почту, письма начнут приходить, когда её включат.'}
          Почту родителя вписывайте только с его согласия.</p>
        <div class="login-err" id="parentMsg"></div>`;
    };
    draw();
    box.onclick = async e => {
      if (e.target.closest('[data-pcopy]')) copyText(parentLink(d.token), 'Ссылка для родителей скопирована');
      if (e.target.closest('[data-pnew]')) {
        if (!confirm('Выпустить новую ссылку? Старая перестанет открываться.')) return;
        try { d = await api('student/parent', { id: sid, new: true }); draw(); toast('Новая ссылка готова'); } catch (x) { toast(x.message); }
      }
      if (e.target.closest('[data-pmail]')) {
        const msg = $('#parentMsg');
        msg.className = 'login-err';
        try {
          d = await api('student/parent', { id: sid, email: $('#parentEmail').value });
          draw();
          $('#parentMsg').className = 'login-err ok';
          $('#parentMsg').textContent = d.email ? 'Сохранено: письмо придёт в понедельник' : 'Письма родителю отключены';
        } catch (x) { if (x.status !== 401) msg.textContent = x.message; }
      }
    };
    $('#parentModal').hidden = false;
  }
  async function openClassParents(cid, cname) {
    let d;
    try { d = await api('class/parents?class_id=' + cid); } catch (e) { if (e.status !== 401) toast(e.message); return; }
    const all = d.students.map(x => `${x.name}: ${parentLink(x.token)}`).join('\n');
    const box = $('#parentBody');
    $('#parentTitle').textContent = 'Ссылки для родителей';
    box.innerHTML = `<p class="fm-note">Ссылки для родителей класса <b>${esc(cname)}</b>: у каждого ученика своя, открывает только его отчёт.
        Отправьте каждому родителю его ссылку — в личные сообщения, не в общий чат.</p>
      <div class="adm-row-btns"><button type="button" class="btn primary" data-pall>Скопировать все (имя — ссылка)</button></div>
      <div class="parent-list">${d.students.map(x => `<div><span>${esc(x.name)}${x.email ? ` <small class="muted">· письмо: ${esc(x.email)}</small>` : ''}</span>
        <button type="button" class="btn sm" data-pone="${esc(parentLink(x.token))}">Скопировать</button>
        <button type="button" class="link-btn" data-pst="${x.id}" data-pname="${esc(x.name)}">почта…</button></div>`).join('') || '<p class="adm-hint">В классе нет учеников.</p>'}</div>`;
    box.onclick = e => {
      if (e.target.closest('[data-pall]')) copyText(all, 'Ссылки всего класса скопированы');
      const one = e.target.closest('[data-pone]');
      if (one) copyText(one.dataset.pone, 'Ссылка скопирована');
      const pst = e.target.closest('[data-pst]');
      if (pst) openParent(+pst.dataset.pst, pst.dataset.pname);
    };
    $('#parentModal').hidden = false;
  }
  $('#stParent').addEventListener('click', () => openParent(st.student.id, st.student.name));

  // ---- список класса из Excel и карточки входа с QR
  function parseNames(text) {
    return String(text || '').split(/\r?\n/).map(l => l.split('\t').map(x => x.trim()).filter(Boolean)
      .filter(x => !/^\d+[.)]?$/.test(x)).join(' ').replace(/\s+/g, ' ').trim())
      .filter(x => x && !/^(фио|ф\.и\.о\.?|фамилия|ученик|учащийся|имя)(?=[\s:,.]|$)/i.test(x));
  }
  function openImport(cid, cname) {
    const box = $('#parentBody');
    $('#parentTitle').textContent = 'Добавить список учеников';
    box.innerHTML = `<p class="fm-note">Скопируйте столбец с ФИО из Excel или электронного журнала и вставьте сюда — каждый ученик с новой строки.
        Столбцы «Фамилия» и «Имя» тоже подойдут. Ученики появятся в классе <b>${esc(cname)}</b> сразу с паролями, а вы распечатаете карточки входа.</p>
      <textarea class="inp imp-text" id="impText" rows="9" placeholder="Иванов Иван&#10;Петрова Мария&#10;…"></textarea>
      <p class="adm-hint" id="impCount">Учеников: 0</p>
      <div class="adm-row-btns"><button type="button" class="btn primary" data-imp-go disabled>Создать учеников и карточки</button></div>
      <div class="login-err" id="impMsg"></div><div id="impRes"></div>`;
    const upd = () => { const n = parseNames($('#impText').value).length; $('#impCount').textContent = `Учеников: ${n}`; box.querySelector('[data-imp-go]').disabled = !n; };
    $('#impText').addEventListener('input', upd);
    box.onclick = async e => {
      const go = e.target.closest('[data-imp-go]');
      if (go) {
        go.disabled = true;
        let r;
        try { r = await api('class/import', { class_id: cid, names: parseNames($('#impText').value) }); }
        catch (x) { if (x.status !== 401) $('#impMsg').textContent = x.message; go.disabled = false; return; }
        const made = r.rows.filter(x => x.status === 'new'), moved = r.rows.filter(x => x.status === 'mine');
        const taken = r.rows.filter(x => x.status === 'taken'), bad = r.rows.filter(x => x.status === 'bad');
        IMP_CARDS = made.map(x => ({ name: x.name, password: x.password, login: x.login }));
        $('#impRes').innerHTML = `<p class="fm-note"><b>Создано: ${made.length}</b>${moved.length ? ` · уже были вашими, перенесены в класс: ${moved.length}` : ''}</p>
          ${taken.length ? `<p class="fm-note" style="color:var(--weak)">Такое ФИО уже есть у другого учителя — не добавлены: ${taken.map(x => esc(x.name)).join(', ')}. Допишите отчество или вторую букву имени.</p>` : ''}
          ${bad.length ? `<p class="fm-note" style="color:var(--weak)">Не похоже на «Фамилия Имя»: ${bad.map(x => esc(x.name)).join(', ')}</p>` : ''}
          ${made.length ? `<div class="adm-row-btns"><button type="button" class="btn primary" data-imp-print>Распечатать карточки входа</button></div>
          <p class="adm-hint">Пароли видно только сейчас — распечатайте карточки или сохраните их в PDF. Забыл пароль — «Новый пароль и карточка» в карточке ученика.</p>` : ''}`;
        $('#impText').value = '';
        upd();
        loadClasses();
        return;
      }
      if (e.target.closest('[data-imp-print]')) printCards(IMP_CARDS, cname);
    };
    $('#parentModal').hidden = false;
    setTimeout(() => $('#impText').focus(), 30);
  }
  let IMP_CARDS = [];
  function printCards(cards, cname) {
    const w = window.open('', '_blank');
    if (!w) { toast('Браузер заблокировал новое окно — разрешите всплывающие окна для этого сайта'); return; }
    const host = location.host, card = c => {
      const link = `${location.origin}/?n=${encodeURIComponent(c.login || c.name)}`;
      return `<div class="c"><div class="t"><b>Egeshka</b><span>${esc(cname || '')}</span></div>
        <div class="b"><div class="q">${window.egeQRsvg ? window.egeQRsvg(link, 120) : ''}</div>
        <div><div class="n">${esc(c.name)}</div><div class="l">Сайт: <b>${esc(host)}</b></div>
        ${c.login ? `<div class="l">Логин: <b class="p">${esc(c.login)}</b></div>` : ''}
        <div class="l">Пароль: <b class="p">${esc(c.password)}</b></div>
        <div class="h">Наведи камеру на код или открой сайт → «Вход» → логин и пароль. Добавь почту в меню с именем — сможешь сам восстановить пароль.</div></div></div></div>`;
    };
    w.document.write(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Карточки входа — ${esc(cname || '')}</title>
      <style>@page{size:A4;margin:10mm}body{margin:0;font-family:Arial,sans-serif;color:#111}
      .g{display:grid;grid-template-columns:1fr 1fr;gap:0}
      .c{border:1px dashed #999;padding:10px 12px;height:53mm;box-sizing:border-box;break-inside:avoid;page-break-inside:avoid}
      .t{display:flex;justify-content:space-between;font-size:12px;color:#2f8f2f;margin-bottom:6px}.t span{color:#666}
      .b{display:flex;gap:10px;align-items:flex-start}.q svg{width:36mm;height:36mm}
      .n{font-size:16px;font-weight:bold;margin-bottom:6px}.l{font-size:13px;margin:2px 0}.p{font-family:Consolas,monospace;font-size:17px;letter-spacing:1px}
      .h{font-size:10.5px;color:#555;margin-top:6px}.bar{padding:10px;font-family:Arial}@media print{.bar{display:none}}</style></head>
      <body><div class="bar"><button onclick="print()">Распечатать</button> Разрежьте по пунктиру и раздайте ученикам.</div>
      <div class="g">${cards.map(card).join('')}</div></body></html>`);
    w.document.close();
  }
  $('#stNewPw').addEventListener('click', async () => {
    const s = st.student;
    if (!confirm(`Выдать «${s.name}» новый пароль? Старый перестанет работать, входы на всех устройствах закроются.`)) return;
    try {
      const r = await api('student/newpw', { id: s.id });
      const cls = classes.find(c => c.id === s.class_id);
      printCards([{ name: r.name, password: r.password, login: r.login }], cls ? cls.name : '');
    } catch (e) { if (e.status !== 401) toast(e.message); }
  });
  $('#stPwReset').addEventListener('click', async () => {
    const s = st.student;
    if (!confirm(`Сбросить пароль ученика «${s.name}»?\n\nОн войдёт через «Регистрацию» с тем же ФИО и кодом приглашения и придумает новый пароль. Журнал и прогресс сохранятся.`)) return;
    try {
      await api('student/password-reset', { id: s.id });
      toast('Пароль сброшен');
      openStudent(s.id);
    } catch (e) { if (e.status !== 401) toast(e.message); }
  });
  $('#stDelete').addEventListener('click', async () => {
    const s = st.student;
    if (!confirm(`Удалить ученика «${s.name}» и весь его журнал? Это нельзя отменить.`)) return;
    try {
      await api('student/delete', { id: s.id });
      toast('Ученик удалён');
      go('students');
    } catch (e) { if (e.status !== 401) toast(e.message); }
  });

  // ------------------------------------------------------------ лента
  let feed = [], feedSince = 0, feedTimer = null, freshIds = new Set();
  // уведомления контрольных: начал, ушёл со вкладки, вышел из полного экрана, сдал
  let feedEv = [], evSince = 0, evPolled = false;
  const EV_TEXT = {
    start: () => 'начал(а) самостоятельную', away: e => `ушёл(ла) со вкладки${e.info ? ` на ${e.info} с` : ''}`,
    fs: () => 'вышел(ла) из полного экрана', finish: e => `сдал(а) самостоятельную${gradeOf(e)}`, forced: e => `работа завершена учителем${gradeOf(e)}`,
    exam: e => { try { const g = JSON.parse(e.info || '{}'); return `решил(а) вариант ЕГЭ · ${g.test} тест. баллов (${g.primary} перв.)`; } catch (err) { return 'решил(а) вариант ЕГЭ'; } },
    support: e => `написал(а) в техподдержку: «${e.info}»`,
  };
  function gradeOf(e) { try { const g = JSON.parse(e.info || '{}'); return g.grade ? ` · оценка ${g.grade} (${g.pct}%)` : ''; } catch (err) { return ''; } }
  const evWarn = k => k === 'fs' || k === 'away';
  function feedEvents(list, first) {
    ntfAdd((list || []).filter(e => NTF_KINDS[e.kind]).map(e => ({ ts: e.ts, kind: e.kind, sid: e.student_id, name: e.name,
      text: EV_TEXT[e.kind](e) + (e.kind === 'support' ? ` · ${e.title}` : e.kind === 'exam' ? '' : ` — «${e.title}»`) })));
    if (!list || !list.length) return;
    const fresh = list.filter(e => e.ts > evSince);
    if (!fresh.length) return;
    evSince = Math.max(evSince, ...fresh.map(e => e.ts));
    feedEv = fresh.concat(feedEv).slice(0, 100);
    // новое обращение — сразу в списке (если вы не пишете ответ: черновик не стираем)
    if (!first && tab === 'site' && fresh.some(e => e.kind === 'support') && !spBusy()) loadSite(true);
    if (!first) {
      fresh.filter(e => evWarn(e.kind) || e.kind === 'finish' || e.kind === 'exam').slice(0, 3)
        .forEach(e => toast(`${evWarn(e.kind) ? '⚠ ' : e.kind === 'exam' ? '🎯 ' : '📝 '}${e.name}: ${EV_TEXT[e.kind](e)}${e.kind === 'exam' ? '' : ` — «${e.title}»`}`));
      if (tab !== 'feed') $('#feedDot').hidden = false;
    }
    renderFeedEvents();
  }
  function renderFeedEvents() {
    const box = $('#feedEvents');
    if (!box) return;
    box.hidden = !feedEv.length;
    box.innerHTML = `<h3 class="adm-h3">Работы и варианты · уведомления</h3><ul class="adm-events">${feedEv.slice(0, 30).map(e => `<li class="${evWarn(e.kind) ? 'warn' : ''}">
      <span class="muted">${fmtWhen(e.ts)}</span> <button type="button" class="task-link" data-student="${e.student_id}">${esc(e.name)}</button>
      ${esc(EV_TEXT[e.kind] ? EV_TEXT[e.kind](e) : e.kind)} ${e.kind === 'support' ? `<span class="muted">· ${esc(e.title)}</span>` : e.kind === 'exam' ? `<button type="button" class="link-btn" data-exam="${esc(e.exam)}">разбор</button>` : `<span class="muted">· «${esc(e.title)}»</span>`}</li>`).join('')}</ul>`;
  }
  async function pollFeed() {
    try {
      const d = await api(`feed?since=${feedSince}`);
      feedEvents(d.events, !evPolled);
      if (evPolled && d.events?.length && !$('#stepsCard').hidden) refreshSteps();
      evPolled = true;
      // подозрительные ответы (ушёл со страницы и сразу верно, вставка ответа) — тоже в уведомления
      ntfAdd(d.attempts.filter(a => /sus|paste|ai/.test(a.flags || '')).map(a => ({ ts: a.ts, kind: 'sus', sid: a.student_id, name: a.name,
        text: `${/\bai\b/.test(a.flags) ? '🤖 ответил(а) как нейросеть (сработала ловушка)' : /paste/.test(a.flags) ? 'вставил(а) ответ из буфера' : 'ушёл(ла) со страницы и сразу ответил(а) верно'} — №${numName(a.n)}${a.exam ? ', вариант ЕГЭ' : /asg/.test(a.reason || '') ? ', работа от учителя' : ''}` })));
      if (d.attempts.length) {
        const first = feedSince === 0;
        d.attempts.forEach(a => { if (!first) freshIds.add(a.id); });
        feed = d.attempts.concat(feed).slice(0, 300);
        feedSince = Math.max(feedSince, ...d.attempts.map(a => a.ts));
        if (!first && tab !== 'feed') $('#feedDot').hidden = false;
        if (tab === 'feed') renderFeed();
        if (!first && tab === 'students') loadStudents();
      }
    } catch (e) { /* сервер недоступен — попробуем позже */ }
  }
  function startFeed() {
    clearInterval(feedTimer);
    feed = []; feedSince = 0; feedEv = []; evSince = 0; evPolled = false;
    pollFeed();
    // есть живое соединение — сервер сам скажет «в ленте новое», опрос раз в 2 минуты только на всякий случай
    feedTimer = setInterval(() => { if (!liveOn() || Date.now() - feedAt > 120000) feedNow(); }, 10000);
    liveStart();
  }
  let feedAt = 0, feedT = null;
  /** Обновить ленту: не чаще раза в 2 с (класс отвечает пачкой — один запрос). */
  function feedNow() {
    if (feedT) return;
    const wait = Math.max(0, feedAt + 2000 - Date.now());
    feedT = setTimeout(() => { feedT = null; feedAt = Date.now(); pollFeed(); feedSide(); }, wait);
  }

  /** Вместе с лентой — то, что открыто сейчас: онлайн-сводка работы и журнал класса (не чаще раза в 10 с). */
  let jrAt = 0, jrTimer = null;
  function feedSide() {
    if (liveId && $('#live-' + liveId)) liveLoad();
    if (batchOpen && batchBox()) batchLoad();
    const jr = tab === 'classes' && curClass && (clsPane === 'journal' || clsPane === 'nums');
    if (jr && !jrTimer) jrTimer = setTimeout(() => {
      jrTimer = null;
      if (tab === 'classes' && curClass && (clsPane === 'journal' || clsPane === 'nums')) {
        jrAt = Date.now();
        loadGradebook();
      }
    }, Math.max(0, jrAt + 10000 - Date.now()));
    if (tab === 'learning' && $('[data-learning-report="pyc"]').open && PYA.d && Date.now() - pyaAt > 10000) {
      pyaAt = Date.now();
      const open = PYA.open;
      loadPyc().then(() => { if (open && PYA.open === open) learningApi('pyc/student?id=' + open).then(r => { PYA.detail[open] = r; renderPyc(); }).catch(() => {}); });
    }
  }
  let pyaAt = 0;
  // живые обновления: одно соединение на браузер (вкладки делят его через Web Locks и BroadcastChannel), как у учеников
  const LV = { up: false, upAt: 0, sentAt: 0, chan: null, started: false, lead: false, dirty: false };
  const liveOn = () => LV.up && Date.now() - LV.upAt < 70000;
  function liveStart() {
    if (LV.started || !window.fetch || !window.ReadableStream || !window.TextDecoder) return;
    LV.started = true;
    const key = 'egeshka-live-teacher';
    if ('BroadcastChannel' in window) {
      LV.chan = new BroadcastChannel(key);
      LV.chan.onmessage = e => {
        const m = e.data || {};
        if (m.t === 'up') { LV.up = true; LV.upAt = Date.now(); }
        else if (m.t === 'down') LV.up = false;
        else if (m.t === 'hi' && LV.lead && liveOn()) LV.chan.postMessage({ t: 'up' });
        else if (m.t === 'ev') liveEvent(m.topic);
      };
    }
    if (navigator.locks && LV.chan) {
      LV.chan.postMessage({ t: 'hi' });
      navigator.locks.request(key, () => liveConnect()).catch(() => {});
    } else liveConnect();
  }
  function liveMark(up) {
    const was = LV.up;
    LV.up = up; LV.upAt = Date.now();
    if (LV.chan && (up !== was || Date.now() - LV.sentAt > 20000)) { LV.sentAt = Date.now(); LV.chan.postMessage({ t: up ? 'up' : 'down' }); }
  }
  async function liveConnect() {
    LV.lead = true;
    let delay = 3000, again = false;
    for (;;) {
      let got = false;
      try {
        const r = await fetch('api/admin/live', { credentials: 'same-origin', cache: 'no-store' });
        if (r.status === 401) break;
        if (!r.ok || !r.body) throw new Error('live ' + r.status);
        const rd = r.body.getReader(), dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await rd.read();
          if (done) break;
          liveMark(true);
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const ev = (/^event: (\w+)$/m.exec(buf.slice(0, i)) || [])[1];
            buf = buf.slice(i + 2);
            if (ev === 'hello') { got = true; if (again) liveSend('feed'); again = true; }   // переподключились — догнать пропущенное
            else if (ev) liveSend(ev);
          }
        }
      } catch (e) { /* сеть пропала — переподключимся */ }
      liveMark(false);
      delay = got ? 3000 : Math.min(delay * 2, 120000);
      await new Promise(res => setTimeout(res, delay + Math.random() * 2000));
    }
    LV.lead = false;
  }
  function liveSend(topic) {
    if (LV.chan) LV.chan.postMessage({ t: 'ev', topic });
    liveEvent(topic);
  }
  function liveEvent(topic) {
    if (topic !== 'feed') return;
    if (document.hidden) { LV.dirty = true; return; }
    feedNow();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && LV.dirty) { LV.dirty = false; feedNow(); } });
  function renderFeed() {
    $('#feedEmpty').hidden = feed.length > 0;
    $('#feedTable').hidden = feed.length === 0;
    $('#feedTable tbody').innerHTML = feed.map(a => {
      const r = resultOf(a);
      return `<tr class="${freshIds.has(a.id) ? 'fresh' : ''}">
        <td class="muted" style="white-space:nowrap">${fmtWhen(a.ts)}</td>
        <td><button type="button" class="task-link" data-student="${a.student_id}">${esc(a.name)}</button></td>
        <td class="num"><b>${a.n}</b></td>
        <td><button type="button" class="task-link" data-task="${esc(a.task_id)}">${esc(BANK_NAMES[a.bank] || a.bank)} · ${esc(idOf(a.task_id))}</button>
            <span class="task-snip">${esc(a.snip || '')}</span></td>
        <td class="ans">${answersCell(a)}${provenanceHtml(a)}</td>
        <td class="ans">${esc(a.correct)}</td>
        <td><span class="res ${r.cls}">${r.text}</span>${flagsHtml(a)}</td>
      </tr>`;
    }).join('');
    freshIds.clear();
  }
  $('#feedEvents').addEventListener('click', e => {
    const b = e.target.closest('[data-student]');
    if (b) openStudent(+b.dataset.student);
  });
  $('#feedTable tbody').addEventListener('click', e => {
    const b = e.target.closest('[data-student]');
    if (b) openStudent(+b.dataset.student);
  });

  // ------------------------------------------------------------ решение ученика
  document.addEventListener('click', async e => {
    const x = e.target.closest('[data-exam]');
    if (!x) return;
    let r;
    try { r = await api('exam?id=' + encodeURIComponent(x.dataset.exam)); } catch (err) { if (err.status !== 401) toast(err.message); return; }
    const full = r.rows.filter(q => q.points === q.max).length;
    $('#taskBody').innerHTML = `<div class="adm-task-meta">Вариант ЕГЭ · ${esc(r.student)} · ${fmtWhen(r.finished)} · ${fmtMinutes((r.finished - r.started) * 1000)}</div>
      <h3 style="margin:6px 0 4px">${r.test} тестовых баллов · ${r.primary} первичных из 29 · верно целиком ${full} из ${r.rows.length}</h3>
      ${r.shown ? '' : '<p class="adm-hint">Ученик решал меньше 20 минут — правильные ответы ему не показывались (вам видны).</p>'}
      <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>№</th><th>Задание</th><th>Ответ ученика</th><th>Правильный</th><th class="num">Баллы</th></tr></thead>
      <tbody>${r.rows.map(q => `<tr class="${q.points === q.max ? 'ex-ok' : q.points ? 'ex-half' : 'ex-bad'}"><td class="num"><b>${q.n}</b></td>
        <td><button type="button" class="task-link" data-task="${esc(q.task)}">открыть</button> <span class="task-snip">${esc((q.snip || '').slice(0, 70))}</span></td>
        <td class="ans">${q.blank ? '<span class="muted">нет ответа</span>' : esc(q.mine)}</td><td class="ans">${esc(q.answer).replace(/\n/g, '<br>')}</td>
        <td class="num">${q.points} / ${q.max}</td></tr>`).join('')}</tbody></table></div>`;
    $('#taskModal').hidden = false;
  });
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-code]');
    if (!b || !st) return;
    try {
      const r = await api(`solution?student=${st.student.id}&task=${encodeURIComponent(b.dataset.code)}`);
      $('#taskBody').innerHTML = `<div class="adm-task-meta">Решение ученика · ${esc(st.student.name)} · ${esc(idOf(b.dataset.code))} · ${fmtWhen(r.ts)}</div>
        <pre class="tsol">${esc(r.code)}</pre>
        <button type="button" class="btn" data-task="${esc(b.dataset.code)}">Открыть задание</button>`;
      $('#taskModal').hidden = false;
    } catch (err) { if (err.status !== 401) toast(err.message); }
  });

  // ------------------------------------------------------------ просмотр задания
  function bankSolutionsHtml(t) {
    const solutions = new Map();
    if (t.sol) solutions.set(t.sol, []);
    for (const part of t.parts || []) {
      if (!part.sol || part.sol === t.sol) continue;
      if (!solutions.has(part.sol)) solutions.set(part.sol, []);
      solutions.get(part.sol).push(part.n);
    }
    return Array.from(solutions, ([html, nums]) =>
      `<details class="solution"><summary>Решение${nums.length ? ' №' + esc(nums.join(', ')) : ''}</summary><div class="cond">${safeHtml(html)}</div></details>`
    ).join('');
  }
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-task]');
    if (!b) return;
    try {
      const t = await api('task?id=' + encodeURIComponent(b.dataset.task));
      const rows = ansRows(t);
      $('#taskBody').innerHTML = `
        <div class="adm-task-meta">${bankTaskBadge(t)}${esc(BANK_NAMES[t.bank] || t.bank)} · ${esc(idOf(t.id))}${t.src ? ' · ' + esc(t.src) : ''}${t.link ? ` · <a href="${esc(t.link)}" target="_blank" rel="noopener">на сайте источника</a>` : ''}</div>
        <article class="cond">${safeHtml(t.html)}</article>
        ${(t.att || []).length ? `<div class="files"><span>Файлы:</span>${t.att.map(a => `<a class="file" href="${esc(a.href)}" target="_blank" rel="noopener">${esc(a.name)}</a>`).join('')}</div>` : ''}
        <div class="feedback show ok adm-task-ans"><div class="fb-title">Ответ</div><div class="right-answer" style="display:inline-block">${rows.map(esc).join('<br>')}</div></div>
        ${bankSolutionsHtml(t)}
        <form class="adm-box tsol-form" id="tsolForm" data-id="${esc(t.id)}">
          <h3 class="adm-h3" style="margin:0">Ваше решение</h3>
          <p class="fm-note">Код или объяснение. Ученики увидят его после того, как ответят на это задание.</p>
          <textarea class="inp" id="tsolText" rows="8" spellcheck="false" placeholder="например:&#10;with open('17.txt') as f:&#10;    a = [int(x) for x in f]">${esc(t.teacher_sol || '')}</textarea>
          <div class="adm-draft-row"><button type="submit" class="btn primary">Сохранить решение</button><span class="login-err" id="tsolMsg"></span></div>
        </form>`;
      $('#taskModal').hidden = false;
      $$('#taskBody .cond table').forEach(tb => {
        const w = document.createElement('div'); w.className = 'table-wrap';
        tb.parentNode.insertBefore(w, tb); w.appendChild(tb);
      });
      if (window.renderMathInElement) {
        try {
          window.renderMathInElement($('#taskBody'), {
            delimiters: [{ left: '$$', right: '$$', display: true }, { left: '\\[', right: '\\]', display: true }, { left: '\\(', right: '\\)', display: false }],
            throwOnError: false,
          });
        } catch (err) { /* формулы останутся текстом */ }
      }
    } catch (err) { if (err.status !== 401) toast(err.message); }
  });
  $('#taskModal').addEventListener('click', e => {
    if (e.target.id === 'taskModal' || e.target.closest('.fm-close')) $('#taskModal').hidden = true;
  });
  $('#taskModal').addEventListener('submit', async e => {
    if (e.target.id !== 'tsolForm') return;
    e.preventDefault();
    const msg = $('#tsolMsg');
    try {
      await api('task-solution', { task: e.target.dataset.id, text: $('#tsolText').value });
      msg.className = 'login-err ok';
      msg.textContent = $('#tsolText').value.trim() ? 'Сохранено — ученики увидят после ответа' : 'Решение удалено';
    } catch (err) { if (err.status !== 401) { msg.className = 'login-err'; msg.textContent = err.message; } }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#taskModal').hidden = true; });

  // ------------------------------------------------------------ настройки
  async function loadSettings() {
    $('#siteUrl').textContent = location.origin + '/';
    try {
      const d = await api('info');
      showMediaWarning(d);
      $('#infoLine').textContent = `В банке ${d.tasks} заданий · учеников: ${d.students} · записей в журнале: ${d.attempts}. Резервная копия — файл trainer/server_data/trainer.db.`;
      $('#inviteCode').value = d.invite || '';
      ME.invite = d.invite || ME.invite;
      $('#inviteLinkSet').textContent = inviteLink().replace(/^https?:\/\//, '');
      $('#hintsOn').checked = !!ME.hints;
      $('#reportEmail').value = ME.email || '';
      $('#reportOn').checked = ME.report !== false;
      $('#reportState').textContent = ME.mail_on ? '' : (ME.is_main
        ? 'Отправка писем на сервере не настроена — отчёты не уходят. Настройка SMTP — в deploy/DEPLOY.md.'
        : 'Отправка писем на сервере пока не включена — отчёт можно посмотреть кнопкой выше.');
      $('#authoredOn').checked = d.authored_on !== false;
      $('#authoredNote').textContent = `Авторских в банке: ${d.authored_tasks || 0} из ${d.tasks}. Ученики увидят изменение, когда обновят страницу. Найти задание по номеру и открыть из избранного или истории можно в любом случае.`;
    } catch (e) { /* не страшно */ }
  }
  // ---- темы оформления панели
  function applyUiTheme(t) {
    t = t || 'blue';
    if (t === 'blue') delete document.documentElement.dataset.admTheme; else document.documentElement.dataset.admTheme = t;
    try { localStorage.setItem('egeAdmin.uiTheme', t === 'blue' ? '' : t); } catch (e) { /* нет доступа */ }
    $$('#uiThemes .ui-theme').forEach(b => b.classList.toggle('on', b.dataset.ui === t));
  }
  let uiThemeSaving = false;
  $('#uiThemes').addEventListener('click', async e => {
    const b = e.target.closest('[data-ui]');
    if (!b || uiThemeSaving) return;
    uiThemeSaving = true;
    $$('#uiThemes .ui-theme').forEach(button => { button.disabled = true; });
    const prev = ME.ui_theme || 'blue';
    ME.ui_theme = b.dataset.ui;
    applyUiTheme(ME.ui_theme);                       // сразу — без ожидания сервера
    try { await api('ui', { theme: ME.ui_theme }); } catch (err) { if (err.status !== 401) { toast(err.message); ME.ui_theme = prev; applyUiTheme(prev); } }
    finally { uiThemeSaving = false; $$('#uiThemes .ui-theme').forEach(button => { button.disabled = false; }); }
  });
  $('#hintsOn').addEventListener('change', async e => {
    const msg = $('#hintsMsg');
    msg.className = 'login-err';
    msg.textContent = '';
    try {
      const r = await api('hints', { on: e.target.checked });
      ME.hints = e.target.checked = r.on;
      msg.className = 'login-err ok';
      msg.textContent = r.on ? 'Подсказки включены — ученики увидят их, когда обновят страницу' : 'Подсказки выключены: снова кнопка «Показать ответ»';
    } catch (err) { e.target.checked = !e.target.checked; if (err.status !== 401) msg.textContent = err.message; }
  });
  $('#authoredOn').addEventListener('change', async e => {
    const msg = $('#authoredMsg');
    msg.className = 'login-err';
    msg.textContent = '';
    try {
      const r = await api('authored', { on: e.target.checked });
      e.target.checked = r.on;
      msg.className = 'login-err ok';
      msg.textContent = r.on ? 'Авторские задания включены' : 'Авторские задания убраны из подборок и вариантов';
    } catch (err) {
      e.target.checked = !e.target.checked;
      if (err.status !== 401) msg.textContent = err.message;
    }
  });
  const pluralRu = (n, one, few, many) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? few : many; };
  // ------------------------------------------------------------ пароли и доступы: курс, программирование, лаборатории
  const ACC = [
    { kind: 'course', title: 'Курс по заданиям', icon: '🎓', what: 'Раздел «Курс ЕГЭ»: уроки по номерам 1–27 и подборки к ним.', who: ['ученик открыл', 'ученика открыли', 'учеников открыли'] },
    { kind: 'pyc', title: 'Курс программирования', icon: '🐍', what: 'Курс «Программирование для ЕГЭ»: Python с нуля и темы по номерам.', who: ['ученик открыл', 'ученика открыли', 'учеников открыли'] },
    { kind: 'lab', title: 'Лаборатории', icon: '🧪', what: 'Лабораторные работы, пошаговая лаборатория программирования и «Исправление ошибок».', who: ['ученик открыл', 'ученика открыли', 'учеников открыли'] },
    { kind: 'im', title: 'Интеллектуальный мегаполис', icon: '🏙️', what: 'Подготовка к конкурсу «Интеллектуальный мегаполис. Потенциал» (ИТ-класс, теория): разборы 10 номеров, тренировка и пробный вариант на 120 минут. Свой пароль — общий пароль разделов его не открывает.', who: ['ученик открыл', 'ученика открыли', 'учеников открыли'] },
    { kind: 'ard', title: 'Лаборатория Arduino', icon: '🔌', what: 'Отдельное приложение: схемы, код и симулятор Arduino, 2 курса по 36 уроков. Свой пароль — пароль лабораторий его не открывает.', who: ['ученик открыл', 'ученика открыли', 'учеников открыли'] },
  ];
  function renderPasswords(d) {
    $('#accGrid').innerHTML = ACC.map(a => {
      const st = d[a.kind] || {};
      return `<form class="adm-box acc-card" data-acc="${a.kind}">
        <div class="acc-h"><span class="acc-ic" aria-hidden="true">${a.icon}</span><div><h3 class="adm-h3">${a.title}</h3>
          <span class="acc-state ${st.set ? 'on' : 'off'}">${st.set ? 'Открывается по паролю' : 'Выключен: пароль не задан'}</span></div></div>
        <p class="fm-note">${a.what}</p>
        <p class="acc-n"><b>${st.students || 0}</b> ${pluralRu(st.students || 0, ...a.who)}</p>
        <div class="login-form">
          <input class="inp" name="pw" type="text" autocomplete="off" maxlength="200" placeholder="${st.set ? 'новый пароль' : 'задать пароль'}" aria-label="Пароль: ${a.title}">
          <button class="btn primary" type="submit">${st.set ? 'Сменить' : 'Включить'}</button>
        </div>
        <div class="adm-row-btns">
          <button class="btn ghost" type="button" data-acc-act="revoke"${st.students ? '' : ' disabled'}>Закрыть всем</button>
          <button class="btn ghost" type="button" data-acc-act="off"${st.set ? '' : ' disabled'}>Выключить</button>
        </div>
        <div class="login-err" data-acc-msg></div>
      </form>`;
    }).join('');
  }
  async function loadAccess() {
    try { renderPasswords(await api('access')); } catch (err) { if (err.status !== 401) $('#accGrid').innerHTML = `<p class="adm-empty">${esc(err.message)}</p>`; }
  }
  async function accSave(body, okText, msgEl) {
    msgEl.className = 'login-err';
    msgEl.textContent = '';
    try {
      const d = await api('access', body);
      renderPasswords(d);
      const m = body.kind ? $(`[data-acc="${body.kind}"] [data-acc-msg]`) : msgEl;
      m.className = 'login-err ok';
      m.textContent = okText;
      return true;
    } catch (err) { if (err.status !== 401) msgEl.textContent = err.message; return false; }
  }
  $('#accGrid').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target.closest('[data-acc]'), pw = f.elements.pw.value.trim();
    if (pw) accSave({ kind: f.dataset.acc, password: pw }, 'Пароль сохранён', f.querySelector('[data-acc-msg]'));
  });
  $('#accGrid').addEventListener('click', e => {
    const b = e.target.closest('[data-acc-act]');
    if (!b) return;
    const f = b.closest('[data-acc]'), a = ACC.find(x => x.kind === f.dataset.acc);
    if (b.dataset.accAct === 'revoke' && confirm(`«${a.title}»: закрыть всем ученикам? Им придётся снова ввести пароль.`))
      accSave({ kind: a.kind, revoke: true }, 'Закрыто всем — нужен пароль', f.querySelector('[data-acc-msg]'));
    if (b.dataset.accAct === 'off' && confirm(`«${a.title}»: выключить? Пароль сбросится, раздел закроется у всех.`))
      accSave({ kind: a.kind, off: true }, 'Выключено', f.querySelector('[data-acc-msg]'));
  });
  $('#accAllForm').addEventListener('submit', async e => {
    e.preventDefault();
    const pw = $('#accAll').value.trim();
    if (!pw || !confirm('Задать этот пароль курсу по заданиям, курсу программирования и лабораториям?')) return;
    if (await accSave({ all: pw }, 'Пароль задан всем трём разделам', $('#accAllMsg'))) $('#accAll').value = '';
  });
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-goto-tab]');
    if (a) { e.preventDefault(); go(a.dataset.gotoTab); }
  });
  $('#inviteForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#inviteMsg');
    msg.className = 'login-err';
    msg.textContent = '';
    try {
      const r = await api('invite', { code: $('#inviteCode').value });
      $('#inviteCode').value = r.code;
      ME.invite = r.code;
      $('#inviteLinkSet').textContent = inviteLink().replace(/^https?:\/\//, '');
      renderSteps();
      msg.className = 'login-err ok';
      msg.textContent = 'Код сохранён. Старая ссылка-приглашение больше не работает';
    } catch (err) { if (err.status !== 401) msg.textContent = err.message; }
  });
  $('#reportForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#reportMsg');
    msg.className = 'login-err';
    try {
      const result = await api('report', { email: $('#reportEmail').value, on: $('#reportOn').checked });
      if (result.onboarding && !result.onboarding.ready) { showMailGate(); return; }
      ME.email = $('#reportEmail').value.trim().toLowerCase(); ME.report = $('#reportOn').checked;
      msg.className = 'login-err ok';
      msg.textContent = ME.report && ME.email ? 'Сохранено: отчёт придёт в понедельник утром' : 'Сохранено';
    } catch (err) { if (err.status !== 401) msg.textContent = err.message; }
  });
  $('#pwForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#pwMsg');
    msg.className = 'login-err';
    msg.textContent = '';
    try {
      await api('password', { old: $('#pwOld').value, new: $('#pwNew').value });
      msg.className = 'login-err ok';
      msg.textContent = 'Пароль изменён';
      $('#pwOld').value = ''; $('#pwNew').value = '';
    } catch (err) { if (err.status !== 401) msg.textContent = err.message; }
  });

  /** Нет папок с картинками заданий — ученики увидят «Рисунок не загрузился». */
  function showMediaWarning(info) {
    const el = $('#mediaWarn');
    const miss = (info && info.missing_media) || [];
    el.hidden = !miss.length;
    if (!miss.length) return;
    el.innerHTML = `<b>Картинки и файлы к заданиям не найдены:</b> нет ${miss.map(d => `<code>${esc(d)}</code>`).join(', ')}.
      Укажите, где они лежат, и перезапустите сервер: <code>python server.py --banks "C:\\путь\\к\\Biblio"</code>
      (папка, внутри которой ege_bank, kompege_bank…; запоминается). Для сервера в интернете проще собрать банк так, чтобы всё лежало
      внутри тренажёра: <code>python build.py --standalone</code> — и выложить папку <code>media</code> вместе с остальными файлами.`;
  }

  // ------------------------------------------------------------ старт
  (async () => {
    const params = new URLSearchParams(location.search);
    if (params.has('switch')) {
      history.replaceState(null, '', location.pathname);
      let who = null;
      try { const r = await fetch('api/admin/me', { credentials: 'same-origin' }); if (r.ok) who = await r.json(); } catch (e) { /* не вошёл */ }
      showLogin();
      if (who) {
        const el = $('#admAlready');
        el.innerHTML = `Сейчас открыт аккаунт <b>${esc(who.name)}</b>${who.guest ? ' (гостевой доступ)' : ''}.
          <button type="button" class="link-btn" id="admBack">Вернуться в него</button>`;
        el.hidden = false;
        $('#admBack').onclick = () => { location.href = '/admin'; };
      }
      return;
    }
    try {
      showMediaWarning(await api('info'));
      await loadMe();
      showApp();
      openAdminStart();
      startFeed();
      if (tab === 'overview') maybeAdminTour();
      if (ME.guest && window.EgVisit) EgVisit.start('guest', 'panel');   // главный учитель видит гостя, пока панель открыта
    } catch (e) {
      if (e.status !== 401) {
        showLogin();
        $('#admLoginErr').textContent = location.protocol === 'file:'
          ? 'Панель работает только через сервер: запустите python server.py и откройте http://localhost:8000/admin'
          : 'Нет связи с сервером';
      }
    }
  })();
})();
