  // ------------------------------------------------------------ уровни, опыт, достижения
  // Опыт считает сервер по журналу: за первое решение задания (сложнее номер — больше), за дневную пятёрку,
  // за вариант ЕГЭ. Страница только показывает и празднует.
  let GAME = null;
  function renderLevel() {
    const el = $('#lvlCard');
    if (!el) return;
    el.hidden = !SERVER || !GAME;
    if (el.hidden) return;
    $('#lvlNum').textContent = GAME.level;
    $('#lvlTitle').textContent = GAME.title;
    $('#lvlXp').textContent = `${GAME.cur} / ${GAME.need} XP`;
    $('#xpBar').style.width = pct(GAME.cur / GAME.need) + '%';
    el.title = `Уровень ${GAME.level} · ${GAME.title} — опыт и достижения`;
    const c = $('#coinCard');
    if (c) {
      c.hidden = TEACHER;                    // учитель дарит из панели — монеты ему не нужны
      $('#coinNum').textContent = GAME.coins || 0;
      c.title = `Монеты: ${GAME.coins || 0} ₿ — магазин подарков`;
    }
  }
  function xpPop(v, unit = 'XP') {
    if (viewPrefs().focus || !viewPrefs().anim) return;
    const b = document.createElement('div');
    b.className = 'xp-pop' + (unit === '₿' ? ' btc-pop' : '');
    b.textContent = v < 0 ? `−${-v} ${unit}` : `+${v} ${unit}`;
    if (v < 0) b.classList.add('minus');
    document.body.appendChild(b);
    setTimeout(() => b.remove(), 1500);
  }
  function levelUp(g) {
    const box = document.createElement('div');
    box.className = 'lvlup';
    box.innerHTML = `<div class="lvlup-box"><div class="lvlup-title">LEVEL UP!</div>
      <div class="lvlup-sub">Уровень ${g.level} · ${esc(g.title)}</div></div>`;
    box.addEventListener('click', () => box.remove());
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 3200);
  }
  function achToast(a) {
    const t = document.createElement('div');
    t.className = 'ach-toast';
    t.innerHTML = `<span class="ach-icon">${esc(a.icon)}</span><span><small>Новое достижение${a.xp ? ` · +${a.xp} XP` : ''}</small><b>${esc(a.title)}</b><small>${esc(a.desc)}</small></span>`;
    document.body.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 4200);
  }
  function onGame(g) {
    const old = GAME;
    GAME = g;
    renderLevel();
    if (!old) return;
    if (g.froze) toast(`❄️ Заморозка спасла огонёк`, 5000);
    if (g.gift_drop) setTimeout(giftLive, 1500);           // решил очередные 25 — подарок за труд
    if (g.btc_fast > (old.btc_fast || 0)) toast('−1 ₿: задание решено слишком быстро — монеты даются за труд', 5000);
    if (g.exam_coins > (old.exam_coins || 0)) toast(`🎓 +${g.exam_coins - (old.exam_coins || 0)} ₿ — бонус за вариант`, 5000);
    if (g.xp !== old.xp) xpPop(g.xp - old.xp);
    if (g.xp !== old.xp && g.coins !== old.coins) setTimeout(() => xpPop(g.coins - old.coins, '₿'), 180);   // монеты за труд — тоже всплывают
    if (g.level > old.level) setTimeout(() => levelUp(g), 900);
    const had = new Set((old.ach || []).filter(a => a.got).map(a => a.id));
    (g.ach || []).filter(a => a.got && !had.has(a.id))
      .forEach((a, i) => setTimeout(() => achToast(a), 1300 + i * 1500));
  }
  async function openGame() {
    if (!GAME) return;
    const g = GAME;
    const got = (g.ach || []).filter(a => a.got).length;
    const ach = (g.ach || []).map(a => `<div class="ach${a.got ? '' : ' locked'}" title="${esc(a.desc)}">
        <span class="ach-icon">${esc(a.icon)}</span>
        <span><b>${esc(a.title)}</b><small>${esc(a.desc)}${a.got ? '' : ` · ${a.have}/${a.goal}`}</small></span>
        ${a.xp ? `<span class="ach-xp${a.xp >= 150 ? ' epic' : a.xp >= 50 ? ' hard' : ''}">+${a.xp}</span>` : ''}</div>`).join('');
    $('#forecastBody').innerHTML = `
      <div class="gm-head"><span class="gm-level">${g.level}</span>
        <div style="flex:1"><h2 class="fm-title" style="margin:0">${esc(g.title)}</h2>
          <i class="xp-bar"><b style="width:${pct(g.cur / g.need)}%"></b></i>
          <span class="fm-muted">${g.cur} / ${g.need} XP до ${g.level + 1}-го уровня · всего ${g.xp} XP · за неделю +${g.week}</span></div></div>
      <p class="fm-note">За первое верное решение задания №1–10 начисляется 10 XP, а для №11–27 базовый опыт равен номеру задания. Каждая ступень сложности выше первой добавляет 5 XP (до +20). Решение со второй попытки приносит половину опыта.</p>
      <p class="fm-note"><b>Награда за день.</b> За первые 20 новых зачтённых задач получаешь обычные XP и ₿. С 21-й задачи за день получаешь 50% обычной награды. С 21-й задачи одного номера ЕГЭ за тот же день остаётся 30% обычной награды. Счёт начинается заново в 00:00 МСК.</p>
      <p class="fm-note">Ещё +15 XP за пять решённых за день и за вариант ЕГЭ — 30 XP и по 3 XP за первичный балл.
        За достижения — от 5 до 300 XP: чем труднее получить, тем больше.
        <b>Верный ответ быстрее чем за минуту</b> с открытия задания — <b>−1 XP</b>: так быстро задания обычно не решают, а подсматривают.
        На долгие задачи нужно не меньше: №24 — 10 минут, №25 — 3, №26 — 20, №27 — 25; быстрее — <b>−1 XP и −1 ₿</b>, и задание не засчитано.</p>
      <p><button type="button" class="btn small" data-prof="me">🏅 Мой профиль: награды и значки у ника</button></p>
      ${(g.xplog || []).length ? `<details class="xp-log"><summary>Откуда опыт: последние изменения</summary><table class="fm-table">${g.xplog.map(x => {
        const d = new Date(x.ts * 1000);
        return `<tr><td class="fm-muted">${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}</td>
          <td>${esc(x.why)}</td><td class="num ${x.v > 0 ? 'xp-plus' : x.v < 0 ? 'xp-minus' : 'fm-muted'}">${x.v > 0 ? '+' : x.v < 0 ? '−' : ''}${Math.abs(x.v)} XP</td></tr>`;
      }).join('')}</table>
        <p class="fm-note">Минус — только за верный ответ быстрее минуты (−1) и проигранную дуэль. Ноль — за уже решённое задание или задание, ответ на которое уже показывали.</p></details>` : ''}
      <h3 class="fm-sub">Достижения · ${got} из ${(g.ach || []).length}</h3>
      <div class="ach-grid">${ach}</div>
      <p class="fm-note">Рейтинг — кнопка с кубком в верхней панели.</p>`;
    $('#forecastModal').hidden = false;
  }

  // ------------------------------------------------------------ соревнования: лига, рейтинги, классы, значки
  const LB_TABS = [['league', 'Лига'], ['day', 'День'], ['week', 'Неделя'], ['month', 'Месяц'], ['fire', 'Огонёк'], ['classes', 'Классы']];
  const LEAGUE_ICONS = ['🥉', '🥈', '🥇', '💎'];
  const LEAGUE_NAMES = ['Бронзовая', 'Серебряная', 'Золотая', 'Алмазная'];
  const LEAGUE_TO = ['бронзовую', 'серебряную', 'золотую', 'алмазную'];      // «поднимутся в … лигу»
  const lbValue = (key, v) => key === 'fire' ? `<span class="pf-fire${fireCls(v)}" title="${fireTier(v)[2]}">${FLAME}</span>${v} ${plural(v, 'день', 'дня', 'дней')}` : `${v} ${plural(v, 'очко', 'очка', 'очков')}`;
  /** Из чего сложились очки: опыт, заработанные ₿ и доля заданий без ошибок за период. */
  const lbParts = r => (r.xp == null ? '' : `${r.xp} XP · ${r.btc} ₿ · ${r.acc}%<span class="lp-noerr"> без ошибок</span>`);
  /** Значок у ника: строка (старый формат) или {i, t, n} — у повторяемых наград маленькое число, сколько раз получена. */
  const badgeHtml = b => typeof b === 'string' ? esc(b)
    : `<span class="bdg" title="${esc(b.t || '')}${b.n ? ' × ' + b.n : ''}">${esc(b.i)}${b.n ? `<sup>${b.n}</sup>` : ''}</span>`;
  /** Подарки у ника — маленькие значки после наград: уникальный — на своём цветном фоне, одинаковые обычные — числом. */
  // лимитки Хеллоуина (тыква, маска) — своей картинкой вместо значка; в плитке, аватарке и значке — миниатюра, обрезанная
  // по рамке (*_t.webp), чтобы подарок заполнял её целиком; полная картинка с конфетти — в магазине и историях
  const hwThumb = src => String(src).replace(/\.webp$/, '_t.webp');
  const giftImg = src => `<img src="${esc(hwThumb(src))}" alt="" draggable="false">`;
  const giftBadge = g => (g.u ? `<span class="bdg ugb${g.u.img ? ' img' : ''} r-${g.u.r}" style="--c1:${g.u.c1};--c2:${g.u.c2}" title="${esc(g.t)}">${g.u.img ? giftImg(g.u.img) : `<i class="gfx-${g.u.fx}">${esc(g.i)}</i>`}</span>`
    : g.img ? `<span class="bdg bdg-img" title="${esc(g.t)}${g.n ? ' × ' + g.n : ''}">${giftImg(g.img)}${g.n ? `<sup>${g.n}</sup>` : ''}</span>` : badgeHtml(g));
  const giftsHtml = r => (r.gifts || []).length ? ` <span class="lb-gifts">${r.gifts.map(giftBadge).join('')}</span>` : '';
  const placeHtml = p => p <= 3 ? ['🥇', '🥈', '🥉'][p - 1] : p;
  // ---- подиум + список: тройка лидеров крупно, остальные строкой; аватар — самый редкий уникальный подарок
  // «главный» подарок (как gift_rank на сервере): лимитка Хеллоуина — выше любого уникального, её наряд — ещё выше по редкости
  const GIFT_RANK = { myth: 4, legend: 3, epic: 2, rare: 1 };
  const iconRank = g => (g.u ? (g.u.img ? 100 : 0) + (GIFT_RANK[g.u.r] || 0) : g.img ? 100 : 0);
  const topGift = r => (r.gifts || []).filter(g => iconRank(g) > 0).sort((a, b) => iconRank(b) - iconRank(a))[0];
  function lbAvatar(r, size) {
    const a = r.ava;                                  // подарок-аватарка, выбранная учеником в «Оформить профиль»
    if (a && a.u) return `<span class="lp-av${a.u.img ? ' img' : ''} r-${a.u.r}" style="--c1:${a.u.c1};--c2:${a.u.c2};--s:${size}px" title="${esc(a.t)}">${a.u.img ? giftImg(a.u.img) : `<i class="gfx-${a.u.fx}">${esc(a.i)}</i>`}</span>`;
    if (a) return `<span class="lp-av gift r-${esc(a.r || 'common')}${a.img ? ' img' : ''}" style="--s:${size}px" title="${esc(a.t)}">${a.img ? giftImg(a.img) : `<i>${esc(a.i)}</i>`}</span>`;
    const g = topGift(r);
    if (g && !g.u) return `<span class="lp-av img r-limited" style="--s:${size}px" title="${esc(g.t)}">${giftImg(g.img)}</span>`;   // лимитка без улучшения
    return g ? `<span class="lp-av${g.u.img ? ' img' : ''} r-${g.u.r}" style="--c1:${g.u.c1};--c2:${g.u.c2};--s:${size}px" title="${esc(g.t)}">${g.u.img ? giftImg(g.u.img) : `<i class="gfx-${g.u.fx}">${esc(g.i)}</i>`}</span>`
      : `<span class="lp-av plain" style="--s:${size}px" aria-hidden="true">${esc(((r.name || '?').trim()[0]) || '?')}</span>`;
  }
  /** Значки и подарки у ника: первые max — крупно, остальные — «+N» (все — в профиле). skip — подарок, который уже в аватаре. */
  function lbItems(r, skip) {
    return [...(r.badges || []).map(b => (typeof b === 'string' ? { i: b } : b)), ...(r.gifts || []).filter(g => g !== skip).map(g => Object.assign({ gift: 1 }, g))];
  }
  const lbIcon = x => {
    const tip = esc((x.t || '') + (x.n ? ' × ' + x.n : '')), sup = x.n ? `<sup>${x.n}</sup>` : '';
    if (x.gift && x.u) return `<span class="lp-ic lp-ug${x.u.img ? ' img' : ''} r-${x.u.r}" style="--c1:${x.u.c1};--c2:${x.u.c2}" title="${tip}">${x.u.img ? giftImg(x.u.img) : `<i class="gfx-${x.u.fx}">${esc(x.i)}</i>`}</span>`;
    if (x.gift && x.img) return `<span class="lp-ic lp-img" title="${tip}">${giftImg(x.img)}${sup}</span>`;
    return `<span class="lp-ic${/^[\x20-\x7e]{2,}$/.test(x.i) ? ' lp-txt' : ''}" title="${tip}">${esc(x.i)}${sup}</span>`;
  };
  function lbIcons(items, max, cls = 'lp-icons') {
    const rest = items.length - max;
    return `<span class="${cls}">${items.slice(0, max).map(lbIcon).join('')}${rest > 0           // пустой — тоже: держит колонку в строке
      ? `<span class="lp-more" title="${esc(items.slice(max).map(x => x.t || x.i).join(', '))}">+${rest}</span>` : ''}</span>`;
  }
  const lbNm = r => (r.sid ? `<button type="button" class="lb-name lp-nm" data-prof="${r.sid}" title="Открыть профиль">${esc(r.name)}</button>` : `<span class="lp-nm">${esc(r.name)}</span>`) + admTag(r.sid);
  /** rows — места по порядку; zoneOf(r) → 'up' | 'down' | ''; lines(r) — разделитель зоны перед строкой; tail — строки «…» и «ты». */
  function podiumHtml(rows, key, zoneOf = () => '', lines = () => '', tail = []) {
    const top = rows.filter(r => r.place <= 3), rest = rows.filter(r => r.place > 3);
    const pd = r => {
      const z = zoneOf(r);
      return `<div class="lp-pd lp-p${r.place}${r.me ? ' me' : ''}${z ? ' z-' + z : ''}">${r.place === 1 ? '<span class="lp-crown" aria-hidden="true">👑</span>' : ''}
        ${lbAvatar(r, r.place === 1 ? 64 : 52)}${lbNm(r)}${r.level ? `<small class="fm-muted">ур. ${r.level}</small>` : ''}
        <span class="lp-medal">${placeHtml(r.place)}</span><b class="lp-val">${lbValue(key, r.value)}</b>
        ${lbParts(r) ? `<small class="lp-parts">${lbParts(r)}</small>` : ''}${lbIcons(lbItems(r, topGift(r)), 2, 'lp-chips')}
        <i class="lp-step"></i></div>`;
    };
    const order = [top.find(r => r.place === 2), top.find(r => r.place === 1), top.find(r => r.place === 3)].filter(Boolean);
    const row = r => {
      const z = zoneOf(r);
      return `${lines(r)}<div class="lp-row${r.me ? ' me' : ''}${z ? ' z-' + z : ''}"><span class="lp-place">${r.place}</span>${lbAvatar(r, 36)}
        <span class="lp-who">${lbNm(r)}${r.level ? `<small>ур. ${r.level}</small>` : ''}</span>${lbIcons(lbItems(r, topGift(r)), 3)}
        <span class="lp-val"><b>${lbValue(key, r.value)}</b>${lbParts(r) ? `<small>${lbParts(r)}</small>` : ''}</span></div>`;
    };
    return `${order.length ? `<div class="lp-podium n${order.length}">${order.map(pd).join('')}</div>` : ''}
      <div class="lp-list">${rest.map(row).join('')}${tail.length ? `<div class="lp-gap">…</div>${tail.map(row).join('')}` : ''}</div>`;
  }
  const daysLeft = endSec => Math.max(0, Math.ceil((endSec * 1000 - Date.now()) / 864e5));

  function rankPrizes(board, period) {
    const prizes = board.prizes;
    if (!prizes?.length) return '';
    const labels = prizes.map((amount, i) =>
      `<div><dt>${i + 1}-е место</dt><dd>${num(amount)} ₿</dd></div>`).join('');
    // Призовое место считается только среди тех, кто решал задания за период (как при подведении итогов).
    const place = board.prize_place ?? (board.me?.value > 0 ? board.me.place : null);
    const forecast = place && prizes[place - 1] > 0
      ? ` Если сохранишь ${place}-е призовое место, получишь ${num(prizes[place - 1])} ₿${board.prize_full_people && board.prize_people < board.prize_full_people ? ' (при нынешнем числе участников)' : ''}.` : '';
    const ends = board.ends ? new Date(board.ends * 1000).toLocaleString('ru-RU', {
      timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
    }) : '';
    const full = board.prize_full_people, people = board.prize_people || 0;
    const scale = full && board.prizes_full
      ? (people >= full
        ? ` В рейтинге ${num(people)} ${plural(people, 'участник', 'участника', 'участников')}, решавших задания, — награды полные.`
        : ` Награды зависят от числа участников, решавших задания: полные — от ${num(full)}, сейчас ${num(people)}. Чем больше участников, тем больше награды (за 1-е место до ${num(board.prizes_full[0])} ₿).`)
      : '';
    return `<section class="lb-prizes"><h3>Награды по итогам ${period}</h3><dl>${labels}</dl>
      <p>Для награды нужно набрать больше 0 очков и решить за этот период хотя бы одно задание.${scale}${forecast}
        ${ends ? `Итоги ${esc(ends)} МСК.` : ''}</p></section>`;
  }

  function leagueHtml(L) {
    const zoneOf = r => (r.value > 0 && r.place <= L.up ? 'up' : L.down && r.place > L.total - L.down ? 'down' : '');
    const lines = r => (L.up && r.place === L.up + 1 ? `<div class="lp-zone up">▲ ${L.up === 1 ? 'первый поднимется' : `топ-${L.up} поднимутся`}</div>` : '')
      + (L.down && r.place === L.total - L.down + 1 ? '<div class="lp-zone down">▼ опустятся</div>' : '');
    const mineOut = L.me && L.me.place > L.top.length;              // я ниже 20-го места — покажу свою строку отдельно
    const left = daysLeft(L.ends);
    return `<div class="lg-head"><span class="lg-icon">${L.icon}</span><div><b>${esc(L.name)}</b>
        <div class="fm-muted">Итоги в понедельник — ${left ? `через ${left} ${plural(left, 'день', 'дня', 'дней')}` : 'сегодня ночью'}.
        ${L.up ? `Первые ${L.up} поднимутся в ${LEAGUE_TO[L.idx + 1]} лигу.` : 'Это высшая лига — удержись в ней!'}
        ${L.down ? ` Последние ${L.down} опустятся.` : ''}</div></div></div>
      ${rankPrizes(L, 'недели в лиге')}
      ${L.top.length ? podiumHtml(L.top, 'league', zoneOf, lines,
          mineOut ? [{ place: L.me.place, name: 'Ты', me: true, level: '', badges: [], value: L.me.value, sid: student && student.sid }] : [])
        : '<p class="fm-muted lb-empty">В лиге пока никого — реши задание, и ты в игре.</p>'}
      ${L.total > L.top.length ? `<p class="fm-muted lb-mine">Показаны первые ${L.top.length} из ${L.total}.</p>` : ''}`;
  }
  /** Призы битвы классов: правила и итоги прошлой недели. */
  function classPrizeNote(C) {
    const P = C.prizes || [], last = C.last || [];
    const ends = C.ends ? new Date(C.ends * 1000).toLocaleDateString('ru-RU', { weekday: 'long' }) : 'понедельник';
    const rules = P.length ? `Итоги — в ${ends}: 1-е место — ${num(P[0])} ₿ классу, 2-е — ${num(P[1])} ₿, 3-е — ${num(P[2])} ₿. Приз делится поровну
      на всех учеников класса с округлением вниз. Если банку не хватает монет, призы уменьшаются пропорционально. Считается опыт всех учеников класса с понедельника${C.min ? `; нужно хотя бы ${C.min} класса в битве` : ''}.` : '';
    const prev = last.length ? `<div class="cl-last"><b>Прошлая неделя:</b> ${last.map(r => `${placeHtml(r.place)} ${esc(r.name)} — по ${num(r.each_btc)} ₿`).join(' · ')}</div>` : '';
    return `${prev}<p class="fm-muted lb-mine">${rules} Цель и награду за неё задаёт учитель.</p>`;
  }
  function classesHtml(C) {
    if (!C.list.length) return '<p class="fm-muted lb-empty">Классов пока нет: битва начнётся, когда учитель распределит учеников по классам.</p>';
    return C.list.map((c, i) => {
      const goal = c.goal ? `<div class="cl-goal"><i class="xp-bar"><b style="width:${Math.min(100, pct(c.solved / c.goal))}%"></b></i>
        <span>${c.solved} / ${c.goal} заданий${c.reward ? ` — ${esc(c.reward)}` : ''}${c.solved >= c.goal ? ' ✅' : ''}</span></div>` : '';
      const prize = c.prize ? `<div class="cl-prize">🏆 До ${num(c.prize)} ₿ классу · до <b>${num(c.each)} ₿</b> каждому</div>` : '';
      return `<div class="cl-row${c.mine ? ' me' : ''}"><span class="lb-place">${placeHtml(i + 1)}</span>
        <div class="cl-main"><b>${esc(c.name)}</b>${c.mine ? ' <span class="chip good">твой класс</span>' : ''}
          <span class="fm-muted"> · ${c.members} ${plural(c.members, 'ученик', 'ученика', 'учеников')}</span>${prize}${goal}</div>
        <span class="num">+${c.xp} XP</span></div>`;
    }).join('') + classPrizeNote(C);
  }
  /** Переключатель лиг: своя — по умолчанию, остальные можно посмотреть (без своей строки). */
  function leaguesHtml(B, view) {
    const own = B.league, all = B.leagues || [];
    const idx = view == null ? (own ? own.idx : 0) : view;
    const sw = all.length ? `<div class="lg-switch" role="tablist">${all.map(L => `<button type="button" data-lgview="${L.idx}" class="${L.idx === idx ? 'on' : ''}">
        <span>${L.icon}</span>${esc(LEAGUE_NAMES[L.idx])}<small>${L.total}${own && L.idx === own.idx ? ' · твоя' : ''}</small></button>`).join('')}</div>` : '';
    if (!all.length || (own && idx === own.idx)) return sw + (own ? leagueHtml(own) : '');
    const L = Object.assign({}, all[idx], { ends: all[idx].ends || own?.ends, me: null });
    const note = own ? (idx === own.idx + 1 ? `Ты в лиге «${esc(LEAGUE_NAMES[own.idx])}». Попасть сюда — войти в первые ${own.up} своей лиги по итогам недели.`
      : idx > own.idx ? `Ты в лиге «${esc(LEAGUE_NAMES[own.idx])}». Сюда ведут лиги по очереди: каждую неделю — на одну ступень выше.`
      : `Ты выше — в лиге «${esc(LEAGUE_NAMES[own.idx])}».`) : '';
    return sw + leagueHtml(L) + (note ? `<p class="fm-muted lb-mine">${note}</p>` : '');
  }
  function pointsRule() {
    return '<p class="fm-muted lb-legend"><b>Как считаются очки</b><br>(XP + заработанные за учёбу ₿) / 2 × доля заданий без ошибок. При 300 XP, 40 ₿ и 90% заданий без ошибок получится 153 очка. Вторую попытку и показ ответа учитываем как ошибку. Повтор уже решённой задачи виден в журнале и не меняет точность рейтинга.</p>';
  }
  function boardHtml(d, key, view) {
    const B = d.boards || {};
    if (key === 'league') return B.league || B.leagues ? leaguesHtml(B, view) + pointsRule() : '';
    if (key === 'classes') return B.classes ? classesHtml(B.classes) : '';
    const b = B[key] || { top: [] };
    const period = { day: 'дня', week: 'недели', month: 'месяца' }[key];
    const prizes = period ? rankPrizes(b, period) : '';
    const rules = key === 'fire' ? '<p class="fm-muted lb-legend">Место зависит от числа дней подряд с огоньком.</p>'
      : pointsRule();
    if (!b.top.length) {
      return prizes + `<p class="fm-muted lb-empty">${key === 'day' ? 'Сегодня ещё никто не решал — стань первым!'
        : key === 'fire' ? 'Пока ни у кого не горит огонёк. Ответь на 3 задания за день, чтобы зажечь его.' : 'В этом рейтинге пока никого — реши задание, чтобы попасть сюда.'}</p>` + rules;
    }
    const mine = b.me && b.me.place > 10
      ? `<p class="lb-mine">Твоё место: <b>${b.me.place}</b> из ${b.total} · ${lbValue(key, b.me.value)}${lbParts(b.me) ? ` (${lbParts(b.me).replace(/<[^>]+>/g, '')})` : ''}</p>`
      : (!b.me ? `<p class="lb-mine fm-muted">${key === 'fire' ? 'Зажги огонёк — и попадёшь в рейтинг' : 'Реши задание — и попадёшь в рейтинг'}</p>` : '');
    return `${prizes}${podiumHtml(b.top, key)}${mine}${rules}`;
  }
  function boardsHtml(d, key, leagueView) {
    const noClasses = !(d.boards && d.boards.classes && d.boards.classes.list.length);   // учитель не включил битву классов
    const tabs = LB_TABS.filter(([k]) => k !== 'classes' || !noClasses);
    return `<div class="lb-wrap" data-lb='${esc(JSON.stringify(d))}'>
      <div class="lb-tabs" role="tablist">${tabs.map(([k, t]) => `<button type="button" data-lbtab="${k}" class="${k === key ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div class="lb-body">${boardHtml(d, key, leagueView)}</div>
      <p class="fm-muted lb-legend">Нажми на имя — откроется профиль с наградами. Значки у ника (до трёх) каждый выбирает сам в своём профиле;
        число у значка — сколько раз награда получена: 👑 — быстрее всех решил задание дня, 🏆 — 1-е место в лиге за неделю, 🚀 — повышение, ⚔️ — победа в дуэли.</p></div>`;
  }
  document.addEventListener('click', e => {
    const tab = e.target.closest('[data-lbtab]');
    if (!tab) return;
    const wrap = tab.closest('.lb-wrap');
    let d = {};
    try { d = JSON.parse(wrap.dataset.lb); } catch (err) { return; }
    $$('[data-lbtab]', wrap).forEach(b => b.classList.toggle('on', b === tab));
    $('.lb-body', wrap).innerHTML = boardHtml(d, tab.dataset.lbtab);
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-lgview]');
    if (!b) return;
    const wrap = b.closest('.lb-wrap');
    let d = {};
    try { d = JSON.parse(wrap.dataset.lb); } catch (err) { return; }
    $('.lb-body', wrap).innerHTML = boardHtml(d, 'league', +b.dataset.lgview);
  });

  // ------------------------------------------------------------ профиль: награды, достижения, значки у ника
  let PROF = null, profPick = null, profBack = null;
  let profLook = null;                          // черновик оформления (баннер, аватарка, витрина) — пока ученик выбирает
  let profTab = 'gifts', profMore = false;      // вкладка профиля; показаны ли неполученные награды
  async function openProfile(sid, back) {
    profBack = back || null;
    profTab = 'gifts';
    profMore = false;
    $('#forecastBody').innerHTML = '<h2 class="fm-title">Профиль</h2><p class="fm-muted">Загружаю…</p>';
    $('#forecastModal').hidden = false;
    try { PROF = await api('profile' + (sid && sid !== 'me' ? '?sid=' + encodeURIComponent(sid) : '')); } catch (e) {
      $('#forecastBody').innerHTML = `<h2 class="fm-title">Профиль</h2><p class="fm-muted">${esc(e.message || 'Нет связи с сервером.')}</p>`;
      return;
    }
    profPick = null;
    profLook = null;
    renderProfile();
  }
  const lookOf = P => profLook || P.look || { banner: null, ava: null, show: [] };
  const giftById = (P, id) => (P.gift_list || []).find(g => g.id === id);
  /** Плитка подарка для витрины и выбора: уникальный — со своим фоном, обычный — значком. */
  const profTile = g => (g.uniq ? uniqTile(g) : g.img ? `<span class="ug plain img r-${g.rar.k}"><span class="ug-ic">${giftImg(g.img)}</span></span>`
    : `<span class="ug plain r-${g.rar.k}"><span class="ug-ic">${g.i}</span></span>`);
  const giftName = g => `${g.t}${g.uniq && g.uniq.st ? ' · ' + g.uniq.st : ''}${g.uniq ? ' #' + g.uniq.n : ''}`;
  /** Витрина: до 4 подарков, которые ученик сам выставил напоказ. */
  function profShowHtml(P) {
    const list = (lookOf(P).show || []).map(id => giftById(P, id)).filter(Boolean);
    if (!list.length) return '';
    return `<div class="pf-show"><div class="pf-show-h">🏆 Витрина</div>
      <div class="pf-show-g">${list.map(g => `<div class="pf-show-i" title="${esc(giftName(g))}">${profTile(g)}<small>${esc(giftName(g))}</small>${rarHtml(g)}</div>`).join('')}</div></div>`;
  }
  /** Редактор оформления: баннер, подарок-аватарка, витрина; шапка сверху сразу показывает, как будет. */
  function profLookHtml(P) {
    const L = profLook, gifts = P.gift_list || [];
    const giftsBy = [...gifts.filter(g => giftRank(g) > 0).sort(byRank), ...gifts.filter(g => !giftRank(g))];
    const bns = `<button type="button" class="pl-bn auto${!L.banner ? ' on' : ''}" data-pl-bn=""><span>Авто</span><small>цвет самого редкого подарка</small></button>`
      + (P.banners || []).map(b => `<button type="button" class="pl-bn bn-${b.k}${L.banner === b.k ? ' on' : ''}${b.open ? '' : ' locked'}"
          data-pl-bn="${b.k}"${b.open ? '' : ' disabled'} title="${esc(b.open ? b.t : 'Откроется: ' + b.how)}"><span>${esc(b.t)}</span>${b.open ? '' : `<small>🔒 ${esc(b.how)}</small>`}</button>`).join('');
    const tile = (g, attr, on, num) => `<button type="button" class="pl-g${on ? ' on' : ''}" ${attr}="${g.id}" title="${esc(giftName(g))}" aria-pressed="${on}">
      ${profTile(g)}${num ? `<b class="pl-num">${num}</b>` : ''}</button>`;
    const none = gifts.length ? '' : '<p class="fm-muted">Пока нет подарков — их можно купить в магазине или получить от одноклассников.</p>';
    return `<div class="pl-ed">
      <div class="pl-sec"><h3>🖼 Баннер шапки</h3><div class="pl-bns">${bns}</div></div>
      <div class="pl-sec"><h3>🎁 Аватарка <small>подарок в круге профиля, в рейтинге и Forbes</small></h3>
        ${gifts.length ? `<div class="pl-gs"><button type="button" class="pl-g auto${L.ava ? '' : ' on'}" data-pl-ava=""><span>Авто</span></button>${giftsBy.map(g => tile(g, 'data-pl-ava', L.ava === g.id)).join('')}</div>` : none}</div>
      <div class="pl-sec"><h3>🏆 Витрина <small>выбери до ${P.show_max} подарков — их увидят все в профиле</small></h3>
        ${gifts.length ? `<div class="pl-gs">${giftsBy.map(g => { const i = L.show.indexOf(g.id); return tile(g, 'data-pl-show', i >= 0, i >= 0 ? i + 1 : 0); }).join('')}</div>` : none}</div>
      <div class="pf-tools"><button type="button" class="btn primary small" id="plSave">Сохранить</button>
        <button type="button" class="btn small ghost" id="plCancel">Отмена</button></div></div>`;
  }
  async function saveLook() {
    try { await api('profile/look', profLook); } catch (e) { toast(e.message || 'Не получилось сохранить'); return; }
    toast('🎨 Профиль оформлен', 2500);
    await openProfile('me', profBack);
    loadRating();
  }
  function profItem(a, kind) {
    const has = kind === 'ach' || a.n > 0 || kind === 'extra';
    const on = profPick && profPick.includes(a.k);
    const count = a.n && kind !== 'extra' ? `<span class="pf-n">×${a.n}</span>` : a.n ? `<span class="pf-n">${a.n} ${plural(a.n, 'день', 'дня', 'дней')}</span>` : '';
    const tag = profPick && has ? 'button type="button"' : 'div';
    return `<${tag} class="ach pf-item${has ? '' : ' locked'}${on ? ' on' : ''}"${profPick && has ? ` data-pick="${esc(a.k)}" aria-pressed="${on}"` : ''} title="${esc(a.d)}">
      <span class="ach-icon">${esc(a.i)}</span><span><b>${esc(a.t)}</b><small>${esc(a.d)}</small></span>${count}${on ? '<span class="pf-check">✓</span>' : ''}</${tag.split(' ')[0]}>`;
  }
  /** 6,2к — коротко для плашки статистики. */
  const shortNum = v => (v >= 10000 ? Math.round(v / 1000) + 'к' : v >= 1000 ? String(Math.round(v / 100) / 10).replace('.', ',') + 'к' : String(v));
  function renderProfile() {
    const P = PROF;
    if (!P) return;
    const back = profBack ? `<button type="button" class="btn small ghost" id="profBack">← ${profBack === 'forbes' ? 'к Forbes' : 'к рейтингу'}</button>` : '';
    const pick = profPick;
    const nick = (pick ? pick.map(k => [...P.awards, ...P.extra, ...P.ach].find(a => a.k === k)).filter(Boolean)
      .map(a => ({ i: a.i, t: a.t, n: a.k === 'fire' || a.n > 1 ? a.n : 0 })) : P.badges);
    const name = `${esc(P.name)}${admTag(P.sid)}${P.me ? ' <span class="chip good">это ты</span>' : ''}`;
    const sub = `${esc(P.title)} · ${P.league.icon} ${esc(P.league.name)} · ${P.xp.toLocaleString('ru-RU')} XP`;
    const xpLine = P.need ? `<div class="ph-xp">${P.cur.toLocaleString('ru-RU')} / ${P.need.toLocaleString('ru-RU')} XP до ${P.level + 1}-го уровня</div>` : '';
    const cnt = k => (P.awards.find(a => a.k === k) || {}).n || 0;
    const stat = (v, t) => `<div class="pf-stat"><b>${v}</b><small>${t}</small></div>`;
    const stats = `<div class="pf-stats">${stat(`<span class="pf-fire${fireCls(P.fire || 0)}" title="${fireTier(P.fire || 0)[2]}">${FLAME}</span> ` + (P.fire || 0), plural(P.fire || 0, 'день подряд', 'дня подряд', 'дней подряд'))}
      ${stat('👑 ' + cnt('crown'), plural(cnt('crown'), 'корона', 'короны', 'корон'))}${stat('⚔️ ' + cnt('duel'), plural(cnt('duel'), 'победа', 'победы', 'побед'))}
      ${stat('💎 ' + shortNum(P.gift_value?.worth ?? P.gift_value?.sell ?? 0), '₿ подарки')}</div>`;
    const acts = P.me ? `<button type="button" class="btn" id="profLookBtn">🎨 Оформить профиль</button><button type="button" class="btn" id="profEdit">🏅 Значки у ника</button>${SERVER && !TEACHER ? '<button type="button" class="btn" data-gift-to="">🛍 Магазин</button>' : ''}`
      : !TEACHER && SERVER ? `<button type="button" class="btn primary" data-gift-to="${P.sid}">🎁 Подарить подарок</button>` : '';
    const nickLine = `<div class="pf-nick">У ника: ${nick.length || (P.gifts || []).length ? `<span class="lb-badges">${nick.map(badgeHtml).join('')}</span>${giftsHtml(P)}` : '<span class="fm-muted">пока ничего</span>'}
      ${P.me && !pick ? `<small class="fm-muted" title="${P.chosen ? '' : 'Автоматически: огонёк 7+, корона дня, алмазная лига'}">· ${P.chosen ? 'выбраны тобой' : 'автоматически'}</small>` : ''}</div>`;
    const earned = [...P.awards.filter(a => a.n > 0), ...P.extra];
    let body;
    if (profLook) body = profLookHtml(P);
    else if (pick) {                      // выбор значков у ника — все полученные награды и достижения сразу
      body = `<div class="pf-tools"><span class="fm-muted">Выбрано ${pick.length} из ${P.max} — нажимай на полученные награды и достижения.</span>
          <button type="button" class="btn small" id="profSave">Сохранить</button>
          <button type="button" class="btn small ghost" id="profAuto">Автоматически</button>
          <button type="button" class="btn small ghost" id="profCancel">Отмена</button></div>
        ${earned.length || P.ach.length ? `<div class="ach-grid">${earned.map(a => profItem(a, a.k === 'fire' || a.k === 'diamond' ? 'extra' : 'award')).join('')}${P.ach.map(a => profItem(a, 'ach')).join('')}</div>`
          : '<p class="fm-muted">Пока нечего выбрать — значками становятся полученные награды и достижения.</p>'}`;
    } else {
      const tab = (k, t) => `<button type="button" class="pf-tab${profTab === k ? ' on' : ''}" data-ptab="${k}">${t}</button>`;
      const locked = P.awards.filter(a => !a.n);
      const more = (n, w) => n ? `<p class="pf-more">${w}</p>` : '';
      body = `<div class="pf-tabs" role="tablist">${tab('gifts', `🎁 Подарки ${P.gifts_total}`)}${tab('awards', `🏆 Награды ${earned.length}`)}${tab('ach', `⭐ ${P.ach.length}/${P.ach_total}`)}</div>
        ${profTab === 'gifts' ? profGiftsHtml(P)
          : profTab === 'awards' ? `${earned.length ? `<div class="ach-grid">${earned.map(a => profItem(a, a.k === 'fire' || a.k === 'diamond' ? 'extra' : 'award')).join('')}</div>` : '<p class="fm-muted">Пока ни одной — награды дают за корону дня, лиги и дуэли.</p>'}
            ${locked.length ? (profMore ? `<div class="ach-grid pf-locked">${locked.map(a => profItem(a, 'award')).join('')}</div>`
              : `<button type="button" class="pf-more" data-pmore>🔒 Ещё ${locked.length} ${plural(locked.length, 'награду', 'награды', 'наград')} можно получить — показать</button>`) : ''}`
          : `${P.ach.length ? `<div class="ach-grid">${P.ach.map(a => profItem(a, 'ach')).join('')}</div>` : '<p class="fm-muted">Пока ни одного.</p>'}
            ${more(P.ach_total - P.ach.length, `🔒 Ещё ${P.ach_total - P.ach.length} ${plural(P.ach_total - P.ach.length, 'достижение', 'достижения', 'достижений')} можно получить — каждое один раз`)}`}`;
    }
    $('#forecastBody').innerHTML = `${back}
      ${profHeroHtml(P, profFlyers(P), `<h2 class="fm-title">${name}</h2><span>${sub}</span>${xpLine}`)}
      ${stats}
      ${profLook ? '' : profShowHtml(P)}
      ${acts && !profLook ? `<div class="pf-acts">${acts}</div>` : ''}
      ${nickLine}
      ${body}`;
  }
  /** Насколько подарок «главный»: лимитка Хеллоуина (hw) — выше любого уникального, её наряд — ещё выше по редкости. */
  const giftRank = g => (g.hw ? 100 : 0) + (g.uniq ? GIFT_RANK[g.uniq.rar.k] || 0 : 0);
  const byRank = (a, b) => giftRank(b) - giftRank(a) || (a.uniq ? a.uniq.n : 0) - (b.uniq ? b.uniq.n : 0);
  /** Что летает в шапке профиля: лимитки Хеллоуина и улучшенные подарки, сначала самые главные (при равной редкости —
   *  меньший номер), до 6. Цвет шапки — по первому. */
  const profFlyers = P => (P.gift_list || []).filter(g => g.uniq || g.hw).sort(byRank).slice(0, 6);
  const HW_HERO = { c1: '#ff9a3c', c2: '#3b1a5a', ch: '✦' };    // шапка, когда главная — лимитка без улучшения
  /** Кольцо прогресса до следующего уровня вокруг круга с уровнем. */
  function xpRing(cur, need) {
    const r = 56, c = 2 * Math.PI * r, part = need ? Math.min(1, cur / need) : 0;
    return `<svg class="ph-ring" viewBox="0 0 118 118" aria-hidden="true"><circle cx="59" cy="59" r="${r}" class="ph-ring-bg"/>
      ${part > 0 ? `<circle cx="59" cy="59" r="${r}" class="ph-ring-xp" stroke-dasharray="${(c * part).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 59 59)"/>` : ''}</svg>`;
  }
  /** Шапка профиля: цвет и узор самого редкого улучшенного подарка (без них — цвета сайта), уровень с кольцом XP,
   *  вокруг летают уникальные подарки. */
  function profHeroHtml(P, fly, info) {
    const L = lookOf(P), bn = L.banner, ava = L.ava && giftById(P, L.ava);
    const u = bn ? null : fly.length ? fly[0].uniq || HW_HERO : null;
    const pat = u ? Array.from({ length: 12 }, (_, k) => `<i class="ph-p p${k}">${esc(u.ch || (fly[0].hw ? HW_HERO.ch : ''))}</i>`).join('') : '';
    const items = fly.map((g, k) => {
      if (!g.uniq) {                                         // лимитка без улучшения
        const tip = `${g.t} · ${g.rar.t}`;
        return `<button type="button" class="ph-fly f${k}" data-fly="${esc(tip)}" title="${esc(tip)}" aria-label="${esc(tip)}" style="--glow:${HW_HERO.c1}">${giftImg(g.img)}</button>`;
      }
      const tip = `${g.t}${g.uniq.st ? ' · ' + g.uniq.st : ''} #${g.uniq.n} · ${g.uniq.rar.t}`, pose = g.uniq.pose || 'stand';
      return `<button type="button" class="ph-fly f${k}" data-fly="${esc(tip)}" title="${esc(tip)}" aria-label="${esc(tip)}" style="--glow:${g.uniq.c1}">
        ${g.uniq.img ? giftImg(g.uniq.img) : `<span class="ug-ic gfx-${g.uniq.fx}"><i class="ugp-${pose}">${g.i}${pose === 'twin' ? g.i : ''}</i></span>`}</button>`;
    }).join('');
    const center = ava ? `<span class="ph-ava gift" title="${esc(giftName(ava))}">${profTile(ava)}<em class="ph-lv" title="Уровень">${P.level}</em></span>`
      : `<span class="ph-ava"><b>${P.level}</b><small>уровень</small></span>`;
    return `<div class="pf-hero${bn ? ' bn bn-' + bn : u ? '' : ' plain'}"${u ? ` style="--c1:${u.c1};--c2:${u.c2}"` : ''}>${bn ? '' : pat}
      <div class="ph-stage">${xpRing(P.cur || 0, P.need || 0)}${center}${items}</div>
      <div class="ph-name">${info}</div></div>`;
  }
  /** Вкладка «Подарки»: оценка коллекции одной строкой и плитки — уникальные (сначала редкие), потом обычные. */
  function profGiftsHtml(P) {
    const list = P.gift_list || [];
    if (!list.length) return `<p class="fm-muted">Пока ни одного подарка${P.me && !TEACHER ? ' — <button type="button" class="link-btn" data-gift-to="">открыть магазин подарков</button>' : ''}.</p>`;
    const from = g => g.from === 'учитель' ? 'от учителя' : g.from === 'труд' ? 'за труд' : g.from === 'сам себе' ? 'купил себе' : g.from ? 'от ' + g.from : '';
    const tip = g => [g.t + (g.uniq ? ' #' + g.uniq.n : ''), gfRar(g) ? `${gfRar(g).t}: ${rarWhy(g)}` : '',
      g.uniq ? g.uniq.props.map(p => `${p.k}: ${p.t} (${String(p.p).replace('.', ',')}%)`).join(', ') : '', from(g)].filter(Boolean).join(' · ');
    const V = P.gift_value;
    const sorted = [...list.filter(g => giftRank(g) > 0).sort(byRank), ...list.filter(g => !giftRank(g))];
    return `${V && V.n ? `<div class="pf-value" title="Рыночная оценка за вычетом комиссии продавца. При быстрой продаже всей коллекции владелец получит ${V.sell.toLocaleString('ru-RU')} ₿.">
        <span class="fm-muted">💎 Оценка коллекции</span><b>≈ ${(V.worth ?? V.sell).toLocaleString('ru-RU')} ₿</b></div>` : ''}
      <div class="pf-gifts">${sorted.map(g => `<div class="pf-gift${g.uniq ? ' uniq' : ''}" title="${esc(tip(g))}">${g.uniq ? uniqTile(g) : g.img ? `<span class="ug plain img r-${g.rar.k}"><span class="ug-ic">${giftImg(g.img)}</span></span>`
          : `<span class="ug plain r-${g.rar.k}"><span class="ug-ic">${g.i}</span></span>`}
        <small>${esc(g.t)}${g.uniq && g.uniq.st ? ' · ' + esc(g.uniq.st) : ''}${g.uniq ? ' #' + g.uniq.n : ''}</small>${rarHtml(g)}</div>`).join('')}</div>
      ${P.me ? '<p class="fm-note">Улучшить подарок до уникального — в «Монеты и подарки» (кнопка ₿ вверху): уникальные летают в шапке профиля.</p>' : ''}`;
  }
  async function saveBadges(keys) {
    try { await api('profile/badges', { keys }); } catch (e) { toast(e.message || 'Не получилось сохранить'); return; }
    await openProfile('me', profBack);
    loadRating();
  }
  document.addEventListener('click', e => {
    const pr = e.target.closest('[data-prof]');
    if (pr) { openProfile(pr.dataset.prof, pr.closest('.lb-wrap') ? 'rating' : pr.closest('[data-fb-prof]') ? 'forbes' : null); return; }
    const fl = e.target.closest('[data-fly]');
    if (fl) { toast(fl.dataset.fly, 2500); return; }      // летающий подарок: на телефоне подсказки нет — название всплывает
    if (!PROF || !e.target.closest('#forecastBody')) return;
    const tb = e.target.closest('[data-ptab]');
    if (tb) { profTab = tb.dataset.ptab; profMore = false; renderProfile(); return; }
    if (e.target.closest('[data-pmore]')) { profMore = true; renderProfile(); return; }
    const lk = e.target.closest('#profLookBtn, #plSave, #plCancel, [data-pl-bn], [data-pl-ava], [data-pl-show]');
    if (lk) {
      if (lk.disabled) return;
      if (lk.id === 'profLookBtn') { const L = PROF.look || {}; profLook = { banner: L.banner || null, ava: L.ava || null, show: (L.show || []).slice() }; profPick = null; }
      else if (lk.id === 'plCancel') profLook = null;
      else if (lk.id === 'plSave') return saveLook();
      else if (lk.dataset.plBn != null) profLook.banner = lk.dataset.plBn || null;
      else if (lk.dataset.plAva != null) profLook.ava = +lk.dataset.plAva || null;
      else {
        const id = +lk.dataset.plShow, i = profLook.show.indexOf(id);
        if (i >= 0) profLook.show.splice(i, 1);
        else if (profLook.show.length < PROF.show_max) profLook.show.push(id);
        else { toast(`В витрине — не больше ${PROF.show_max} подарков`, 2500); return; }
      }
      const y = $('#forecastModal').scrollTop;
      renderProfile();
      $('#forecastModal').scrollTop = y;
      return;
    }
    const t = e.target.closest('#profBack, #profEdit, #profSave, #profAuto, #profCancel, [data-pick]');
    if (!t) return;
    if (t.id === 'profBack') return profBack === 'forbes' ? openForbes() : openRating();
    if (t.id === 'profEdit') { profPick = (PROF.chosen || PROF.badges.map(b => b.k)).slice(0, PROF.max); return renderProfile(); }
    if (t.id === 'profCancel') { profPick = null; return renderProfile(); }
    if (t.id === 'profSave') return saveBadges(profPick);
    if (t.id === 'profAuto') return saveBadges(null);
    const k = t.dataset.pick;
    if (profPick.includes(k)) profPick = profPick.filter(x => x !== k);
    else if (profPick.length < PROF.max) profPick.push(k);
    else toast(`Не больше ${PROF.max} значков — сначала сними один`);
    renderProfile();
  });

  // кнопка в верхней панели: лига и место в ней; по клику — все рейтинги
  let LB = null, lbTimer = null;
  const CUP = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path class="cup-b" d="M7 3h10v2h3a1 1 0 0 1 1 1v2a5 5 0 0 1-4.6 5A5 5 0 0 1 13 15.9V18h3v3H8v-3h3v-2.1A5 5 0 0 1 7.6 13 5 5 0 0 1 3 8V6a1 1 0 0 1 1-1h3V3Zm10 4v3.9A3 3 0 0 0 19 8V7h-2ZM5 7v1a3 3 0 0 0 2 2.9V7H5Z"/></svg>';
  function rankBtnHtml() {
    const L = LB && LB.boards && LB.boards.league;
    const me = L && L.me;
    const top3 = me && me.value > 0 && me.place <= 3;
    return `<button type="button" class="rank-btn${me && me.value ? '' : ' none'}${top3 ? ' top' : ''}" id="rankBtn" title="${L ? esc(L.name) + ' · ' : ''}рейтинги: лига, день, неделя, месяц, огонёк, классы">
      ${L ? `<span class="rank-lg">${L.icon}</span>` : CUP}<span>${me && me.value ? `<b>${me.place}</b> место` : 'Рейтинг'}</span></button>`;
  }
  async function loadRating() {
    try { LB = await api('leaderboard'); } catch (e) { return; }
    const b = $('#rankBtn');
    if (b) b.outerHTML = rankBtnHtml();
    saveLeagueSnap();
    hubRefresh();
  }
  async function openRating(tab) {
    if (isNarrow()) setSideOpen(false);
    $('#forecastBody').innerHTML = '<h2 class="fm-title">Рейтинг</h2><p class="fm-muted">Загружаю…</p>';
    $('#forecastModal').hidden = false;
    await loadRating();
    if (!LB) { $('#forecastBody').innerHTML = '<h2 class="fm-title">Рейтинг</h2><p class="fm-muted">Нет связи с сервером.</p>'; return; }
    $('#forecastBody').innerHTML = `<h2 class="fm-title">Рейтинг</h2>
      ${LB.spectator && !TEACHER ? '<p class="daily-used">Сейчас ты не участвуешь в рейтингах — решай задания как обычно: опыт и монеты начисляются.</p>' : ''}${LB.spectator && TEACHER ? '<p class="daily-used">🎓 Вы учитель: рейтинг ваших учеников виден, но вы сами в нём не участвуете — ни в лиге, ни в ТОП-10, ни в дуэлях.</p>' : ''}
      <p class="fm-note">${LB.spectator && TEACHER ? 'Ваши ученики' : 'Ученики твоего учителя'}. В лигах и личных рейтингах за день, неделю и месяц места определяются по очкам за период. В лигах неделя начинается в понедельник. Можно получить награды сразу в нескольких рейтингах.</p>${boardsHtml(LB, tab || 'league')}`;
  }

  // «Тебя обогнали!»: сравниваем лигу с тем, что видели в прошлый раз
  const snapKey = () => `egeTrainer.lgSnap.${student ? student.sid : ''}`;
  function saveLeagueSnap() {
    const L = LB && LB.boards && LB.boards.league;
    if (!L || !L.me) return;
    writeJSON(snapKey(), { week: L.week, place: L.me.place, xp: L.me.value, above: L.top.filter(r => r.place < L.me.place).map(r => r.name) });
  }
  function overtakeNote(L) {
    if (!L || !L.me || !L.me.value && !L.top.length) return '';
    const prev = readJSON(snapKey());
    const me = L.me, above = L.top.find(r => r.place === me.place - 1);
    const tasks = gap => Math.max(1, Math.ceil((gap + 1) / 10));
    if (prev && prev.week === L.week && me.place > prev.place) {
      const passer = L.top.find(r => r.place < me.place && !(prev.above || []).includes(r.name));
      if (passer) {
        const gap = passer.value - me.value;
        const k = tasks(above ? above.value - me.value : 0);
        return `<b>${esc(passer.name)}</b> обогнал тебя на ${gap} ${plural(gap, 'очко', 'очка', 'очков')} — до ${me.place - 1}-го места ${k} ${plural(k, 'задание', 'задания', 'заданий')}. Отыграйся!`;
      }
    }
    if (!me.value) {                                         // ещё без опыта на этой неделе
      const last = L.top.filter(r => r.value > 0 && !r.me).pop();
      if (!last) return 'В лиге на этой неделе ещё никто не набрал очков — реши задание и стань первым!';
      const k = tasks(last.value);
      return `Реши ${k} ${plural(k, 'задание', 'задания', 'заданий')} — и обгонишь ${esc(last.name)} (${last.place}-е место в лиге)`;
    }
    if (above) {
      const gap = above.value - me.value;
      return `До ${me.place - 1}-го места ${gap + 1} ${plural(gap + 1, 'очко', 'очка', 'очков')} — примерно ${tasks(gap)} ${plural(tasks(gap), 'задание', 'задания', 'заданий')}. Впереди — ${esc(above.name)}`;
    }
    return 'Ты первый в лиге — держи отрыв!';
  }

  // ------------------------------------------------------------ задание дня
  let DAILY = null, DAILY_STATE = 'loading', dailyLoadId = 0;
  function resetDaily() { DAILY = null; DAILY_STATE = 'loading'; ++dailyLoadId; }
  const dailyNotice = () => DAILY_STATE === 'error' ? 'Не удалось загрузить задание'
    : DAILY_STATE === 'loading' ? 'Загружаем задание…' : 'Сегодня задание недоступно';
  async function loadDaily() {
    if (!SERVER || !student) return;
    const request = ++dailyLoadId, sid = student.sid;
    DAILY_STATE = 'loading';
    try {
      const data = await api('daily');
      if (request !== dailyLoadId || student?.sid !== sid) return;
      DAILY = data; DAILY_STATE = 'ready';
    } catch (e) {
      if (request !== dailyLoadId || student?.sid !== sid) return;
      DAILY_STATE = 'error';
    }
    renderDailyCard();
  }
  const fmtMs = ms => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)}:${pad2(s % 60)}` : `${s} с`; };
  function renderDailyCard() {
    const card = $('#dailyCard');
    if (!card) return;
    hubRefresh();
    card.hidden = !(SERVER && student);
  }
  function dailyHtml() {
    if (!DAILY?.ready || DAILY_STATE === 'error') return `<p class="fm-note" role="status">${dailyNotice()}</p><button type="button" class="btn" id="dailyRetry">Повторить загрузку</button>`;
    const rows = DAILY.top.map(r => `<tr class="${r.me ? 'me' : ''}"><td class="lb-place">${placeHtml(r.place)}</td><td>${esc(r.name)}${admTag(r.sid)}</td><td class="num">${fmtMs(r.ms)}</td></tr>`).join('');
    return `<p class="fm-note">Задание дня — №${DAILY.n}: <b>у каждого своё</b>, но одного типа и одной сложности.
        Место — по времени решения <b>с первой попытки</b> (время считает сервер с момента открытия задания). Самый быстрый завтра весь день носит 👑.${DAILY.crown ? ` Сегодня корона у <b>${esc(DAILY.crown)}</b>.` : ''}</p>
      ${DAILY.my_place ? `<p class="lb-mine">Ты решил за <b>${fmtMs(DAILY.mine)}</b> — ${DAILY.my_place}-е место из ${DAILY.count}.</p>`
        : DAILY.fast ? `<p class="daily-used">⚠ Решено за ${fmtMs(DAILY.mine)} — так быстро задание не прочитать, ответ был известен заранее. Результат в рейтинг не засчитан.</p>`
        : dailyNow() ? '<p class="lb-mine">Вы сейчас решаете задание дня — время идёт. <button type="button" class="btn ghost" id="dailyBack">Вернуться к заданию</button></p>'
        : DAILY.started ? `<p class="daily-used">🔒 Вы уже заходили выполнять задание дня сегодня в ${new Date(DAILY.started * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}. Войти второй раз нельзя — новое задание появится завтра.</p>`
        : '<p><button type="button" class="btn primary" id="dailyGo">Решать задание дня</button></p><p class="fm-note">Войти в задание можно <b>один раз</b>: время пойдёт сразу, а выйти и вернуться уже не получится.</p>'}
      ${rows ? `<table class="lb">${rows}</table>` : '<p class="fm-muted lb-empty">Пока никто не решил — стань первым!</p>'}`;
  }
  async function openDaily() {
    if (isNarrow()) setSideOpen(false);
    $('#forecastBody').innerHTML = '<h2 class="fm-title">👑 Задание дня</h2><div id="dailyBody"><p class="fm-note" role="status">Загружаем задание…</p></div>';
    const body = $('#dailyBody');
    $('#forecastModal').hidden = false;
    await loadDaily();
    if (body.isConnected) body.innerHTML = dailyHtml();
  }
  $('#forecastBody').addEventListener('click', e => { if (e.target.closest('#dailyRetry')) openDaily(); });
  /** Ученик сейчас на открытом задании дня. */
  const dailyNow = () => !!(DAILY && cur && !cur.done && cur.task && cur.task.id === DAILY.task);
  async function goDaily() {
    if (!DAILY || !DAILY.ready) return;
    closeForecast();
    if (dailyNow()) return;
    if (DAILY.started && !DAILY.my_place) { toast('Вы уже заходили выполнять задание дня сегодня — войти второй раз нельзя. Новое задание будет завтра.', 5000); return; }
    if (!leaveExam()) return;
    // какое задание — сервер скажет только сейчас: у каждого своё, время пошло
    let r;
    try { r = await api('daily/start', {}); } catch (e) { netError(e); return; }
    const t = byId.get(r.task);
    if (!t) { toast('Задание дня не найдено — обновите страницу'); return; }
    DAILY.task = r.task;
    DAILY.started = r.started;
    show({ task: t, why: { type: 'daily' } });
    renderDailyCard();
  }

