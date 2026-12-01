  // ------------------------------------------------------------ монеты и подарки
  // Монеты (₿) считает сервер (GAME.coins): 1 за каждые 10 XP опыта + начисления учителя − покупки. Подарок покупают
  // себе или однокласснику, «🎲 Случайный подарок» выпадает любой (дорогие — реже), учитель дарит из панели.
  // Свой подарок можно улучшить — он станет уникальным: номер и случайные фон, узор и эффект, у каждого своя редкость.
  // Редкость считает сервер: у обычного — шанс выпасть в «🎲», у уникального — шанс сочетания («1 из N»); видна на подарке.
  // Экономика саморегулируется: термостат на сервере раз в сутки двигает цены, заработок и комиссию рынка к норме среднего
  // состояния (кошелёк + подарки); комиссия и плата за хранение больших сумм уходят в банк рынка, из него — стипендии и начисления учителей.
  // Комиссии и проценты ученику не показываем: только итоговые суммы («получишь N ₿», «продать сразу за N ₿»).
  // Тираж уникальных каждого вида ограничен, проданный подарок сгорает; каждые 25 решённых — подарок.
  let GF = null;                          // магазин и свои подарки с сервера
  let gfTo = '';                          // кому дарим: '' — себе, иначе sid одноклассника
  let gfNote = '';                        // сообщение к подарку однокласснику — его увидит только получатель
  const GF_NOTE_MAX = 120;
  let gfTab = 'shop';                     // вкладка окна: shop, market, mine, forbes, log
  const gfDate = ts => { const d = new Date(ts * 1000); return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`; };
  const gfMate = sid => (GF.mates.find(m => String(m.sid) === String(sid)) || {}).name || '';
  const btcWord = n => plural(n, 'монета', 'монеты', 'монет');
  const gfFrom = g => (g.market ? 'с рынка · ' + g.market : g.from === 'учитель' ? 'от учителя' : g.from === 'труд' ? 'за труд'
    : g.from === 'сам себе' ? 'купил себе' : g.from ? 'от ' + g.from : '') + (g.box ? ' · выпал в 🎲' : '');
  const feeRate = g => (g && g.fee != null ? g.fee : GF.market_fee);
  // Считаем целыми монетами даже для крупных ставок. Доли комиссии заданы в базисных пунктах.
  const roundedFee = (price, rate) => {
    const points = Math.round(rate * 10000);
    return Math.floor(price / 10000) * points + Math.ceil((price % 10000) * points / 10000);
  };
  // с части цены выше over_k опорных — комиссия побольше (переплата между своими невыгодна); ученику — только итог
  const fee = (p, g) => {
    const over = g && g.mk_ref ? Math.max(0, p - Math.floor(GF.over_k * g.mk_ref)) : 0;
    return roundedFee(p - over, feeRate(g)) + roundedFee(over, Math.max(feeRate(g), GF.over_fee || 0));
  };
  const mkGetTxt = (p, g, instant) => `${instant ? 'При выкупе' : 'При продаже по стартовой ставке'} получишь ${num(p - fee(p, g))} ₿ после комиссии`;
  /** Сбор с покупателя — сверху ставки (ученику показываем только итог «спишется ₿ N»). */
  const bfee = p => roundedFee(p, GF.buy_fee || 0);
  const withFee = p => BigInt(p) + BigInt(bfee(p));
  const markLabels = {single:'Оценка с учётом одной сделки', catalog:'Расчётная оценка', preliminary:'Предварительная оценка', sales:'Оценка по продажам', last_quote:'Последняя подтверждённая оценка'};
  const tierNames = {rare:'Редкий', epic:'Эпический', legend:'Легендарный', myth:'Мифический'};
  const mkPriceTxt = (p, source) => `${markLabels[source] || 'Оценка'} ≈ ${num(p)} ₿`;
  /** Сколько осталось до конца торгов: «5 ч 12 мин», «3 мин», «меньше минуты». */
  function aucLeft(until) {
    const s = Math.max(0, Math.round(until - Date.now() / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return !s ? 'подводим итог' : h ? `${h} ч ${m} мин` : m ? `${m} мин` : `${s} с`;
  }
  const aucSpan = until => `<span data-auc="${until}">${aucLeft(until)}</span>`;
  // время торгов идёт — обновляем надписи; торги кончились, пока окно открыто, — перезагрузить рынок
  setInterval(() => {
    const els = document.querySelectorAll('[data-auc]');
    els.forEach(el => { el.textContent = aucLeft(+el.dataset.auc); });
    if (!GF || aucReload || gfSel || $('#forecastModal').hidden) return;
    const sheet = gfSheet, timers = sheet ? document.querySelectorAll('#forecastBody .bx-sheet [data-auc]') : els;
    const expired = [...timers].find(el => +el.dataset.auc < Date.now() / 1000 - 3);
    if (expired) {
      aucReload = setTimeout(async () => {
        try {
          if (gfSheet === sheet && expired.isConnected) await refreshGiftList(false, sheet);
        } finally { aucReload = 0; }
      }, 2500);
    }
  }, 1000);
  let aucReload = 0;
  const idxTxt = x => String(x).replace('.', ',');
  /** Уникальный подарок: фон-градиент, узор из символов, эффект и номер; рамка — цвета редкости. */
  function uniqTile(g, cls = '') {
    const u = g.uniq;
    const pat = Array.from({ length: 8 }, (_, k) => `<i class="ug-s s${k}">${esc(u.ch)}</i>`).join('');
    const pose = u.pose || 'stand';         // поза: наклон, великан, вверх ногами, близнецы (значок дважды), вихрь…
    // чем реже сочетание — тем богаче плитка: у всех — глянец и блик, от эпического — искры, от легендарного — лучи за значком
    const k = u.rar.k, rays = k === 'legend' || k === 'myth' ? '<span class="ug-rays"></span>' : '';
    const spk = k === 'epic' || rays ? '<span class="ug-spk"><i></i><i></i><i></i><i></i></span>' : '';
    if (u.img) {                            // наряд лимитки ивента (тыква, маска) — своей картинкой
      return `<span class="ug img r-${k} ${cls}">${rays}<span class="ug-ic">${giftImg(u.img)}</span>${spk}<b class="ug-n">#${u.n}</b><span class="ug-gloss"></span></span>`;
    }
    return `<span class="ug r-${k} ${cls}" style="--c1:${u.c1};--c2:${u.c2}">${rays}${pat}<span class="ug-ic gfx-${u.fx}"><i class="ugp-${pose}">${g.i}${pose === 'twin' ? g.i : ''}</i></span>${spk}<b class="ug-n">#${u.n}</b><span class="ug-gloss"></span></span>`;
  }
  // уникальный подарок в шторке наклоняется за курсором, как голографическая наклейка: блик бежит за мышкой
  document.addEventListener('pointermove', e => {
    const t = e.target.closest && e.target.closest('.bx-sh .ug:not(.plain), .ug.big:not(.plain)');
    document.querySelectorAll('.ug.tilt').forEach(x => { if (x !== t) { x.classList.remove('tilt'); x.style.removeProperty('--rx'); x.style.removeProperty('--ry'); } });
    if (!t || e.pointerType !== 'mouse') return;
    const r = t.getBoundingClientRect(), mx = (e.clientX - r.left) / r.width, my = (e.clientY - r.top) / r.height;
    t.classList.add('tilt');
    t.style.setProperty('--rx', `${((.5 - my) * 22).toFixed(1)}deg`);
    t.style.setProperty('--ry', `${((mx - .5) * 22).toFixed(1)}deg`);
    t.style.setProperty('--mx', `${(mx * 100).toFixed(0)}%`);
    t.style.setProperty('--my', `${(my * 100).toFixed(0)}%`);
  }, { passive: true });
  /** Редкость подарка: уровень (у уникального — его сочетания) и шанс. */
  const gfRar = g => (g.uniq ? g.uniq.rar : g.rar);
  const rarHtml = g => { const r = gfRar(g); return r ? `<span class="rar r-${r.k}" title="${esc(rarWhy(g))}">${esc(r.t)}</span>` : ''; };
  const rarWhy = g => (g.uniq ? `шанс такого ${g.uniq.img ? 'наряда' : 'сочетания'} — 1 из ${g.uniq.rar.one_in.toLocaleString('ru-RU')}`
    : g.rar && g.rar.why ? g.rar.why
    : g.rar && g.rar.k === 'limited' ? 'продавался одну неделю ограниченным тиражом, в 🎲 не выпадает'
    : g.rar && g.rar.cap ? `живой тираж — ${num(g.rar.live)} из ${num(g.rar.cap)}: проданные сразу и улучшенные делают вид реже`
    : g.rar ? `шанс выпасть в 🎲 случайном подарке — ${String(g.rar.p).replace('.', ',')}%` : '');
  /** Тираж вида: «в магазине 3 из 20 · в обороте 15 · сгорело 2» (у лимитки — нет). */
  const supTxt = gid => {
    const x = GF && GF.supply && GF.supply[gid];
    if (!x || gid.startsWith('lim_')) return '';
    const shop = !(GF.hw_all || []).includes(gid) || (GF.hw || []).some(x => x.gift === gid);   // лимитка с картинкой после своего срока в магазине не продаётся
    return `<small class="bx-sup">📦 ${!shop ? `тираж ${num(x.cap)}` : x.left ? `в магазине ${num(x.left)} из ${num(x.cap)}` : `раскупили (тираж ${num(x.cap)})`} · в обороте ${num(x.alive)}${x.burned ? ` · сгорело ${num(x.burned)}` : ''}${x.up ? ` · улучшено ${num(x.up)}` : ''}</small>`;
  };
  // Окно «Монеты» как приложение: вкладки снизу (Магазин / Рынок / Мои / Forbes / История), нажал на подарок — снизу шторка
  // с крупными кнопками; правила и экономика — под «?». Текста на экране — минимум: суммы и действия.
  let gfSheet = null;                     // шторка: { k: 'mine' | 'shop' | 'mk' | 'help', id } или null
  let gfMkOpen = false;                   // в шторке своего подарка открыта строка «выставить на рынок»
  let gfSel = null;                       // «Мои подарки»: режим выбора нескольких — Set id выбранных (null — обычный режим)
  let gfFresh = 0;                        // только что улучшенный подарок — плитка «раскрывается»
  let FB = null, fbTab = 'rich';          // Forbes (общий для учеников всех учителей) и его вкладка
  let gfFind = '';                        // поиск одноклассника в шторке «Купить» (список длинный — выпадающий не листается)
  const PH = {};                          // графики цены подарков: gift → { pts, at } (с сервера, на 5 минут)
  let marketHistory = new Map();
  let marketCursors = [];                 // Курсоры посещённых страниц, начиная со второй.
  let marketPage = null;                  // Первая страница всегда лежит в GF.market.
  let marketRequest = 0;                  // Запоздалый ответ не должен менять уже открытую вкладку.
  const marketView = G => marketPage || G;
  const marketBadge = G => {
    const offers = G.market.filter(x => !x.mine).length;
    return G.market_next ? offers + '+' : offers;
  };
  const fetchMarketPage = cursors => cursors.length
    ? api('gifts?market_after=' + encodeURIComponent(cursors[cursors.length - 1])) : null;

  function selectMarketPage(cursors, page) {
    marketPage = page && page.market.length ? page : null;
    marketCursors = marketPage ? cursors : [];
  }
  const num = v => (typeof v === 'bigint' ? v : Number(v || 0)).toLocaleString('ru-RU');
  const gfTile = (g, s = 52, extra = '') => `<span class="bx-t s${s}">${g.uniq ? uniqTile(g, extra) : g.img
    ? `<span class="ug plain img r-${g.rar.k} ${extra}"><span class="ug-ic">${giftImg(g.img)}</span></span>`
    : `<span class="ug plain r-${g.rar.k} ${extra}"><span class="ug-ic">${g.i}</span></span>`}</span>`;
  const gfName = g => esc(g.t) + (g.uniq && g.uniq.st ? ' · ' + esc(g.uniq.st) : '') + (g.uniq ? ` <span class="ug-num">#${g.uniq.n}</span>` : '');
  /** Лимитка Хеллоуина в магазине (пока идёт ивент) — или null. */
  const hwOf = id => (GF && GF.hw || []).find(x => x.gift === id) || null;
  /** Наряды лимитки, которые может дать улучшение: картинка, название, редкость. */
  const hwSkins = gid => {
    const xs = (GF && GF.hw_skins && GF.hw_skins[gid]) || [];
    return xs.length ? `<div class="ug-sk">${xs.map(x => `<span class="r-${x.k}" title="${esc(x.t)} · ${esc(x.k === 'rare' ? 'редкий' : x.k === 'epic' ? 'эпический' : x.k === 'legend' ? 'легендарный' : 'мифический')}">${giftImg(x.img)}${esc(x.t)}</span>`).join('')}</div>` : '';
  };

  async function openGifts(to, open, tab) {
    if (!SERVER) return;
    const wasOpen = !$('#forecastModal').hidden && !!$('#forecastBody .bx');
    const cursors = wasOpen && tab === 'market' && gfTab === 'market' ? marketCursors : [];
    const request = ++marketRequest;
    try {
      const [current, page] = await Promise.all([api('gifts'), fetchMarketPage(cursors)]);
      if (request !== marketRequest || (wasOpen && ($('#forecastModal').hidden || !$('#forecastBody .bx')))) return;
      GF = current;
      selectMarketPage(cursors, page);
    } catch (e) { if (request === marketRequest && e.status !== 401) toast(e.message || 'Не получилось открыть подарки'); return; }
    marketHistory = new Map();
    if (to !== undefined) { gfTo = to && gfMate(to) ? String(to) : ''; if (gfTo) gfTab = 'shop'; }
    gfSheet = open ? { k: 'mine', id: open } : null;
    if (open) gfTab = 'mine';
    if (tab) gfTab = tab;
    gfMkOpen = false;
    if (gfTab === 'forbes') loadForbes();
    const fresh = $('#forecastModal').hidden;
    renderGifts();
    $('#forecastModal').hidden = false;
    if (fresh) {                                  // только что открыли — с начала (на телефоне окно само уезжало вниз)
      const m = $('#forecastModal');
      m.scrollTop = 0;
      requestAnimationFrame(() => { m.scrollTop = 0; });
    }
    return true;
  }
  async function turnMarketPage(button) {
    const forward = button.dataset.bxMarketPage === 'next';
    const cursor = marketView(GF).market_next;
    if (forward ? !cursor : !marketCursors.length) return;
    const cursors = forward ? [...marketCursors, cursor] : marketCursors.slice(0, -1);
    const request = ++marketRequest;
    button.disabled = true;
    try {
      const page = await fetchMarketPage(cursors);
      // Лоты на последней странице могли закончиться с момента показа «Дальше».
      const first = !page || !page.market.length ? await api('gifts') : null;
      if (request !== marketRequest || gfTab !== 'market' || gfSheet || $('#forecastModal').hidden || !$('#forecastBody .bx')) return;
      if (first) GF = first;
      selectMarketPage(cursors, page);
      renderGifts();
      $('#forecastModal').scrollTop = 0;
    } catch (e) { if (request === marketRequest && e.status !== 401) toast(e.message || 'Не получилось загрузить лоты'); }
    finally { button.disabled = false; }
  }
  let refreshingGifts = false, giftRefreshPending = false;
  async function refreshGiftList(live = false, expiredSheet = null) {
    const model = GF, tab = gfTab, cursors = marketCursors, request = marketRequest;
    const listTab = tab === 'market' || tab === 'mine';
    const visible = () => !document.hidden && !$('#forecastModal').hidden && $('#forecastBody .bx') && gfSheet === expiredSheet && !gfSel;
    if (!model || (!listTab && !live && !expiredSheet) || !visible()) return;
    if (refreshingGifts) {
      if (live) giftRefreshPending = true;
      return;
    }
    refreshingGifts = true;
    try {
      const [current, page] = await Promise.all([api('gifts'), fetchMarketPage(cursors)]);
      if (request !== marketRequest || GF !== model || cursors !== marketCursors || tab !== gfTab || !visible()) return;
      const previous = tab === 'market' ? marketView(model) : model;
      selectMarketPage(cursors, page);
      const next = tab === 'market' ? marketView(current) : current;
      const changed = expiredSheet || !listTab || JSON.stringify(previous[tab]) !== JSON.stringify(next[tab]) || previous.market_next !== next.market_next ||
        cursors.length !== marketCursors.length || marketBadge(model) !== marketBadge(current) || model.coins !== current.coins ||
        JSON.stringify(model.value) !== JSON.stringify(current.value) || JSON.stringify(model.market_index) !== JSON.stringify(current.market_index);
      GF = current;
      marketHistory = new Map();
      if (changed) {
        const input = expiredSheet && $('#bidAmt');
        const focused = input && document.activeElement === input;
        const draft = input && (focused || input.value !== input.defaultValue) ? input.value : null;
        if (expiredSheet && expiredSheet.k === 'mk' && !marketView(current).market.some(x => x.id === expiredSheet.id)) gfSheet = null;
        renderGifts();
        // При продлении тех же торгов оставляем введённую за время запроса ставку.
        const updated = draft !== null && gfSheet === expiredSheet && $('#bidAmt');
        if (updated) {
          updated.value = draft;
          if (focused) updated.focus({preventScroll:true});
        }
      }
      if (tab === 'forbes') loadForbes();
    } catch (_) { /* keep the last successful view until the next refresh */ }
    finally {
      refreshingGifts = false;
      if (giftRefreshPending) { giftRefreshPending = false; refreshGiftList(true); }
    }
  }
  setInterval(refreshGiftList, 60000);
  async function loadForbes() {
    try { FB = await api('forbes'); } catch (e) { if (e.status !== 401) toast(e.message || 'Не получилось открыть Forbes'); return; }
    if (gfTab === 'forbes' && GF && !$('#forecastModal').hidden) renderGifts();
  }
  function renderGifts() {
    if (gfSheet && gfSheet.k === 'mine' && !GF.mine.find(x => x.id === gfSheet.id)) gfSheet = null;
    const G = GF, tabs = [['shop', '🛍', 'Магазин'], ['market', '🏪', G.teacher ? 'Рынок' : 'Общий рынок', marketBadge(G)],
      ['mine', '🎁', 'Мои', G.mine.length], ['forbes', '🏆', 'Forbes'], ['log', '📜', 'История']];
    const body = { shop: shopTab, market: marketTab, mine: mineTab, forbes: forbesTab, log: logTab }[gfTab] || shopTab;
    $('#forecastBody').innerHTML = `<div class="bx${gfSheet ? ' has-sheet' : ''}">
      <div class="bx-top"><h2>Монеты</h2><span class="bx-pill" title="${num(G.coins)} ${btcWord(G.coins)}">₿ ${num(G.coins)}</span>
        <button type="button" class="bx-q" data-bx-help title="Как заработать и как всё устроено">?</button></div>
      ${G.promo && !G.teacher ? `<button type="button" class="bx-promo" id="promoOpen">⚡ <b>${esc(G.promo.title)}</b>
        <span>задания ${xTxt(G.promo.task)} · варианты ${xTxt(G.promo.exam)} · до ${G.promo.day.slice(8, 10)}.${G.promo.day.slice(5, 7)} включительно</span></button>` : ''}
      <div class="bx-body">${body(G)}</div>
      ${gfSheet ? `<div class="bx-sheet" role="dialog"><button type="button" class="bx-grab" data-bx-close aria-label="Закрыть"></button>${sheetHtml(G)}</div>` : ''}
      <nav class="bx-tabs">${tabs.map(([k, i, t, n]) => `<button type="button" class="${gfTab === k ? 'on' : ''}" data-bx-tab="${k}"><span>${i}</span>${t}${n ? `<b>${n}</b>` : ''}</button>`).join('')}</nav>
    </div>`;
    drawPrices();
  }
  // ---- вкладки
  /** Лимитки с картинкой в магазине — по ивентам: [[«🎃 Хеллоуин», [..]], [«⚔️ Световые мечи», [..]]]. */
  // до какого момента лимитка в магазине: у «суточных» — точное время, у остальных — день включительно
  function hwUntil(x) {
    if (x.until_ts) {
      const d = new Date(x.until_ts * 1000), p = n => String(n).padStart(2, '0');
      return `до ${p(d.getHours())}:${p(d.getMinutes())} ${p(d.getDate())}.${p(d.getMonth() + 1)}`;
    }
    return `до ${x.until.slice(8, 10)}.${x.until.slice(5, 7)} включительно`;
  }
  function hwGroups(hw) {
    const m = new Map();
    for (const x of hw || []) {
      const k = `${x.ev_i || '🎃'} ${x.ev_t || 'Хеллоуин'}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(x);
    }
    return [...m.entries()];
  }
  function shopTab(G) {
    const lim = G.limited, who = gfTo ? gfMate(gfTo) : '';
    const left = Math.max(0, G.per_day - G.bought_today);
    const trend = d => (d >= 1.05 ? '<em class="gf-trend up">▲</em>' : d <= 0.95 ? '<em class="gf-trend down">▼</em>' : '');
    const out = id => G.supply && G.supply[id] && !G.supply[id].left;
    const item = (id, i, t, price, cls, rar, dem) => `<button type="button" class="bx-it ${cls || ''}${rar ? ' r-' + rar.k : ''}${price > G.coins || out(id) ? ' dim' : ''}" data-bx-shop="${id}" title="${esc(t)}">
      <span class="e">${i}</span><b>₿ ${num(price)}${trend(dem || 1)}</b>${cls === 'box' ? '<small>Случайный</small>' : out(id) ? '<small>распродан</small>' : ''}</button>`;
    return `${who ? `<div class="bx-for">🎁 Подарок для <b>${esc(who)}</b><button type="button" class="bx-x" data-bx-to="" title="Покупать себе">✕</button></div>` : ''}
      ${G.mine.length ? `<div class="bx-sec">🎁 Мои подарки <small>${G.mine.length}</small><button type="button" class="bx-more" data-bx-tab="mine">все →</button></div>
        <div class="bx-shelf">${G.mine.slice(0, 12).map(x => `<button type="button" class="bx-own" data-bx-mine="${x.id}" title="${esc(x.t)}">${gfTile(x, 64)}${x.listed != null ? '<span class="bx-listed" role="img" aria-label="На рынке">🏪</span>' : ''}</button>`).join('')}</div>` : ''}
      ${lim && lim.left ? `<button type="button" class="bx-lim${lim.img ? ' img' : ''}" data-bx-shop="${lim.gift}"><span class="e">${lim.img ? `<img src="${esc(lim.img)}" alt="">` : lim.i}</span><span><b>${esc(lim.label || 'Лимитка недели')} · ${esc(lim.t)}</b>
        <small>осталось ${lim.left} из ${lim.cap} · до ${gfDate(lim.stop).slice(0, 5)}</small></span><span class="bx-price">₿ ${num(lim.price)}</span></button>` : ''}
      ${hwGroups(G.hw).map(([ev, xs]) => `<div class="bx-hw${xs[0].gift.startsWith('sw_') ? ' sw' : xs[0].gift.startsWith('vi_') ? ' vi' : ''}"><div class="bx-hw-h">${esc(ev)} <small>${xs.length > 1 ? 'лимитки' : 'лимитка'} · ${hwUntil(xs[0])}</small></div>
        ${xs.map(x => `<button type="button" class="bx-hwc${x.price > G.coins || !x.left ? ' dim' : ''}" data-bx-shop="${x.gift}"><img src="${esc(x.img)}" alt="" draggable="false">
          <b>${esc(x.t)}</b><small>${x.left ? `осталось ${num(x.left)} из ${num(x.cap)}` : 'всё раскупили — ищи на рынке'}</small><span class="bx-price">₿ ${num(x.price)}</span></button>`).join('')}</div>`).join('')}
      <div class="bx-sec">🛍 Магазин${left < 5 ? ` <small>${left ? `сегодня можно ещё ${left}` : 'на сегодня всё — завтра снова'}</small>` : ''}</div>
      ${G.teacher ? '<p class="fm-muted">Учительский аккаунт дарит подарки из панели учителя.</p>' : ''}
      <div class="bx-grid">${item('box', '🎲', 'Случайный подарок', G.box, 'box')}${G.catalog.map(x => item(x.id, x.i, x.t, x.price, '', x.rar, x.demand)).join('')}</div>`;
  }
  function marketTab(G) {
    const ix = G.market_index;
    const index = ix && ix.kinds >= 3 ? `<div class="bx-sum"><span>Отклонение рынка от номинала <b>${ix.pct > 0 ? '+' : ''}${ix.pct}%</b> · по ${num(ix.kinds)} видам за 30 дней</span></div>` : '';
    const page = marketView(G);
    if (!page.market.length) return `${index}<div class="bx-empty"><span>🔨</span>${G.teacher ? '<b>У твоих учеников пока нет торгов</b>' : '<b>Пока нет торгов</b><small>Свой подарок — во вкладке «Мои» → «На аукцион»</small>'}</div>`;
    const pager = page.market_next || marketCursors.length ? `<nav class="bx-acts" aria-label="Страницы рынка">
      <button type="button" class="btn" data-bx-market-page="prev"${marketCursors.length ? '' : ' disabled'}>← Назад</button>
      <span class="fm-muted">Страница ${marketCursors.length + 1}</span>
      <button type="button" class="btn" data-bx-market-page="next"${page.market_next ? '' : ' disabled'}>Дальше →</button></nav>` : '';
    return `${index}${G.teacher ? '<div class="bx-sec">Лоты твоих учеников</div>' : ''}<div class="bx-list">${page.market.map(x => `<button type="button" class="bx-row${x.mine ? ' mine' : ''}${x.lead ? ' lead' : ''}" data-bx-mk="${x.id}">${gfTile(x, 52)}
      <span class="bx-rt"><b>${gfName(x)}</b> ${rarHtml(x)}<small>${x.mine ? 'твой' : esc(x.seller)} · ориентир ${num(x.guide)} ₿ · ${x.bids ? `🔨 ${x.bids} ${plural(x.bids, 'ставка', 'ставки', 'ставок')}` : 'ставок нет'}${x.lead ? ' · <b class="bx-lead">твоя выше всех</b>' : ''}</small></span>
      <span class="bx-auc"><span class="bx-price${x.mine || x.lead ? ' ghost' : ''}">₿ ${num(x.price)}</span><small>⏳ ${aucSpan(x.until)}</small></span></button>`).join('')}</div>${pager}`;
  }
  function mineTab(G) {
    if (!G.mine.length) return `<div class="bx-empty"><span>🎁</span><b>Пока ни одного подарка</b><small>Купи себе первый в «Магазине»</small>
      <button type="button" class="btn primary" data-bx-tab="shop">🛍 В магазин</button></div>`;
    const V = G.value;
    return `${V && V.n ? `<div class="bx-worth"><small>Оценка коллекции после комиссии</small><b>≈ ₿ ${num(V.worth != null ? V.worth : V.sell)}</b><small>Продажа всех подарков сразу · ${num(V.sell)} ₿</small></div>` : ''}
      ${G.teacher ? '' : selBar(G)}
      <div class="bx-mine${gfSel ? ' picking' : ''}">${G.mine.map(x => `<button type="button" class="bx-card r-${gfRar(x).k}${gfSel && gfSel.has(x.id) ? ' sel' : ''}"
        ${gfSel ? (x.listed != null ? 'disabled title="Выставлен на рынок — сначала сними с продажи"' : `data-bx-selg="${x.id}"`) : `data-bx-mine="${x.id}"`}>${gfTile(x, 64)}
        <b>${gfName(x)}</b><small>${x.listed != null ? `🔨 ₿ ${num(x.mk_bid || x.listed)}` : gfSel ? `продать — ₿ ${num(x.sell)}` : `≈ ₿ ${num(x.worth != null ? x.worth : x.sell)}`}</small></button>`).join('')}</div>`;
  }
  /** Строка выбора нескольких подарков: «Выбрать» → отметить → «Продать выбранные» (с подтверждением). */
  function selBar(G) {
    if (!gfSel) return `<div class="bx-selbar"><button type="button" class="btn ghost" data-bx-selmode="1">☑ Выбрать несколько — продать разом</button></div>`;
    const pick = G.mine.filter(x => gfSel.has(x.id)), sum = pick.reduce((a, x) => a + (x.sell || 0), 0);
    const free = G.mine.filter(x => x.listed == null);
    return `<div class="bx-selbar on"><b>Выбрано ${pick.length}</b>${pick.length ? `<small>продать сразу — ₿ ${num(sum)}</small>` : '<small>нажимай на подарки</small>'}
      <span class="bx-selbtns"><button type="button" class="link-btn" data-bx-selall="1">${pick.length === free.length ? 'снять все' : 'выбрать все'}</button>
        <button type="button" class="btn primary" data-bx-sellsel="1"${pick.length ? '' : ' disabled'}>💰 Продать выбранные</button>
        <button type="button" class="btn ghost" data-bx-selmode="0">Отмена</button></span></div>`;
  }
  async function sellSelected() {
    const pick = GF.mine.filter(x => gfSel && gfSel.has(x.id) && x.listed == null);
    if (!pick.length) return;
    const sum = pick.reduce((a, x) => a + (x.sell || 0), 0);
    const names = pick.slice(0, 6).map(x => `${x.i} ${x.t}${x.uniq ? ' #' + x.uniq.n : ''}`).join(', ') + (pick.length > 6 ? ` и ещё ${pick.length - 6}` : '');
    if (!confirm(`Продать ${pick.length} ${plural(pick.length, 'подарок', 'подарка', 'подарков')} за ₿ ${num(sum)}?\n${names}\n\nПодарки сгорят — вернуть их будет нельзя.`)) return;
    let got = 0, n = 0, err = '';
    for (const x of pick) {
      try { const r = await api('gifts/sell', { id: x.id, price:x.sell }); got += r.price; n++; if (r.game) onGame(r.game); }
      catch (e) { if (e.status === 401) return; err = e.message || 'не получилось'; }
    }
    gfSel = null;
    toast(n ? `💰 Продано ${n} ${plural(n, 'подарок', 'подарка', 'подарков')} за ₿ ${num(got)}${err ? ` · часть не продалась: ${err}` : ''}` : `Не получилось продать: ${err}`, 5000);
    await openGifts(undefined, undefined, 'mine');
  }
  function logTab(G) {
    const why = { grant: '➕ Учитель', take: '➖ Учитель', gift: '🎁 Покупка', upgrade: '✨ Улучшение', sell: '💰 Продажа',
      mbuy: '🏪 Купил у', msell: '🏪 Продал —', bid: '🔨 Ставка —', bidback: '↩ Вернулась ставка:', storage: '📦 Хранение', stipend: '🎓 Стипендия', duel: '⚔️ Дуэль', class: '🏆 Битва классов', rating_prize: '🏆 Приз за место в рейтинге', mcko: '📋 МЦКО' };
    const sum = [G.task_coins ? `🧩 за задания <b class="xp-plus">+${num(G.task_coins)}</b>` : '', G.exam_coins ? `🎓 за варианты <b class="xp-plus">+${num(G.exam_coins)}</b>` : '',
      G.mcko_coins ? `📋 за МЦКО <b class="xp-plus">+${num(G.mcko_coins)}</b>` : '', G.fines ? `⏱ штрафы <b class="xp-minus">−${num(G.fines)}</b>` : ''].filter(Boolean);
    const rows = G.ledger.map(r => `<tr><td class="fm-muted">${gfDate(r.ts).slice(0, 5)}</td><td>${why[r.reason] || esc(r.reason)}${r.note ? (['mbuy', 'msell', 'bid', 'bidback'].includes(r.reason) ? ` ${esc(r.note)}` : ` <span class="fm-muted">«${esc(r.note)}»</span>`) : ''}</td>
      <td class="num ${r.delta > 0 ? 'xp-plus' : 'xp-minus'}">${r.delta > 0 ? '+' : '−'}${num(Math.abs(r.delta))}</td></tr>`).join('');
    return `${sum.length ? `<div class="bx-sum">${sum.map(x => `<span>${x}</span>`).join('')}</div>` : ''}
      ${rows ? `<table class="fm-table bx-log">${rows}</table>` : '<div class="bx-empty"><span>📜</span><b>Операций пока нет</b><small>Здесь появятся покупки, подарки и начисления от учителя</small></div>'}`;
  }
  // ---- Forbes (общий на весь сайт): обложка журнала, список и вкладки
  const fbAv = (r, s) => (r.avatar && !r.avatar.uniq ? `<span class="fb-av img r-limited" style="--s:${s}px">${giftImg(r.avatar.img)}</span>`   // лимитка без улучшения
    : r.avatar ? `<span class="fb-av${r.avatar.uniq.img ? ' img' : ''} r-${r.avatar.uniq.rar.k}" style="--c1:${r.avatar.uniq.c1};--c2:${r.avatar.uniq.c2};--s:${s}px">${r.avatar.uniq.img ? giftImg(r.avatar.uniq.img) : r.avatar.i}</span>`
    : `<span class="fb-av plain" style="--s:${s}px">${esc(r.name[0] || '?')}</span>`);
  const fbDelta = w => (w == null ? '' : `<em class="fb-dl ${w > 0 ? 'up' : w < 0 ? 'dn' : ''}">${w > 0 ? '▲' : w < 0 ? '▼' : '='} ${w ? num(Math.abs(w)) : ''}</em>`);
  const fbTags = r => [r.rocket ? '<span class="fb-tag rocket">🚀 рывок недели</span>' : '', r.new ? '<span class="fb-tag new">новичок</span>' : '',
    r.me ? '<span class="fb-tag me">это ты</span>' : ''].join('');
  const RK_T = { limited: 'лимитка', 'u:myth': 'мифич.', 'u:legend': 'легенд.', 'u:epic': 'эпич.', 'u:rare': 'редк.' };
  function forbesTab() {
    const subs = [['rich', '💰 Состояние'], ['gift', '🎁 Подарок'], ['coll', '🖼 Коллекция'], ['rare', '💎 Редкость']];
    const head = `<div class="fb-head"><div class="fb-title">FORBES <i>Egeshka</i></div><small>Самые богатые на Egeshka · ${FB ? FB.month : ''}</small></div>
      <div class="fb-subs">${subs.map(([k, t]) => `<button type="button" class="${fbTab === k ? 'on' : ''}" data-fb-tab="${k}">${t}</button>`).join('')}</div>`;
    if (!FB) return head + '<p class="fm-muted">Загружаю…</p>';
    const gap = (list, i) => (i && list[i].rank > list[i - 1].rank + 1 ? '<div class="fb-gap">…</div>' : '');
    const row = (r, i, list, val, sub) => `${gap(list, i)}<button type="button" class="fb-row${r.me ? ' me' : ''}" data-prof="${r.sid}" data-fb-prof>
      <span class="fb-pl">${r.rank}</span>${fbAv(r, 40)}<span class="fb-who"><b>${esc(r.name)} ${fbTags(r)}</b>${sub}</span><span class="fb-val">${val}</span></button>`;
    const shelf = r => `<span class="fb-shelf">${r.tops.slice(0, 4).map(g => gfTile(g, 24)).join('')}</span>`;
    if (fbTab === 'gift') {
      if (!FB.gifts.length) return head + '<div class="bx-empty"><span>🎁</span><b>Подарков пока нет</b></div>';
      return head + `<div class="fb-list">${FB.gifts.map((g, i) => `<button type="button" class="fb-row${g.me ? ' me' : ''}" data-prof="${g.sid}" data-fb-prof>
        <span class="fb-pl">${i + 1}</span>${gfTile(g, i ? 40 : 56)}<span class="fb-who"><b>${gfName(g)}</b><small>${rarHtml(g)} ${esc(g.owner)}${g.me ? ' · это ты' : ''}</small></span>
        <span class="fb-val"><b><span class="coin">₿</span> ${num(g.sell)}</b></span></button>`).join('')}</div>`;
    }
    if (fbTab === 'coll') {
      if (!FB.coll.length) return head + '<div class="bx-empty"><span>🖼</span><b>Коллекций пока нет</b></div>';
      return head + `<div class="fb-list">${FB.coll.map((r, i, l) => row(r, i, l, `<b><span class="coin">₿</span> ${num(r.value)}</b><small>${r.n} ${plural(r.n, 'подарок', 'подарка', 'подарков')}</small>`, shelf(r))).join('')}</div>`;
    }
    if (fbTab === 'rare') {
      if (!FB.rare.length) return head + '<div class="bx-empty"><span>💎</span><b>Коллекций пока нет</b></div>';
      const tiers = r => Object.entries(r.tiers).filter(([k]) => RK_T[k]).sort((a, b) => Object.keys(RK_T).indexOf(a[0]) - Object.keys(RK_T).indexOf(b[0]))
        .map(([k, c]) => `<span class="fb-tier r-${k.replace('u:', '')}">${c} ${RK_T[k]}</span>`).join('');
      return head + `<div class="fb-list">${FB.rare.map((r, i, l) => row(r, i, l, `${r.rarest ? gfTile(r.rarest, 40) : ''}`,
        `<span class="fb-tiers">${tiers(r) || '<small>обычные подарки</small>'}</span>`)).join('')}</div>`;
    }
    const L = FB.rich;
    if (!L.length) return head + '<div class="bx-empty"><span>💰</span><b>Начислений пока нет</b><small>Монеты приходят за решённые задания</small></div>';
    const h = L[0];
    const hero = `<button type="button" class="fb-hero" data-prof="${h.sid}" data-fb-prof><span class="crown">👑</span>${fbAv(h, 64)}
      <span class="fb-hm"><b class="nm">${esc(h.name)} ${fbTags(h)}</b><b class="big"><span>₿</span> ${num(h.total)}</b>
        <small>кошелёк ${num(h.wallet)} · подарки ${num(h.value)}${h.week ? ` · за неделю ${h.week > 0 ? '+' : '−'}${num(Math.abs(h.week))}` : ''}</small>
        <span class="fb-bar"><i style="width:${h.total ? Math.round(100 * h.wallet / h.total) : 0}%"></i></span></span>
      <span class="fb-tops">${h.tops.slice(0, 2).map(g => gfTile(g, 46)).join('')}</span></button>`;
    return head + hero + `<div class="fb-list">${L.slice(1).map((r, i, l) => row(r, i, l, `<b><span class="coin">₿</span> ${num(r.total)}</b>${fbDelta(r.week)}`, shelf(r))).join('')}</div>
      <p class="fb-foot">Состояние — монеты и подарки вместе · у всех вместе ₿ ${num(FB.sum)}</p>`;
  }
  // ---- шторки
  function sheetHtml(G) {
    const S = gfSheet;
    if (S.k === 'help') return helpSheet(G);
    if (S.k === 'shop') {
      const box = S.id === 'box', hw = hwOf(S.id), lim = hw || (G.limited && G.limited.gift === S.id ? G.limited : null);
      const g = box ? { i: '🎲', t: 'Случайный подарок', price: G.box, rar: null } : hw || (lim ? { ...lim, rar: { k: 'limited', t: 'Лимитка' } } : G.catalog.find(x => x.id === S.id));
      if (!g) return '';
      const short = Math.max(0, g.price - G.coins), who = gfTo ? gfMate(gfTo) : '';
      const sp = !box && (!lim || hw) && G.supply ? G.supply[S.id] : null, mineN = G.mine.filter(x => x.gift === S.id).length;
      const block = hw && !hw.left ? 'всё раскупили — ищи на рынке' : sp && !sp.left ? 'распродан — ищи на рынке' : sp && !who && mineN >= sp.own_max ? `у тебя уже ${mineN} — больше нельзя` : '';
      return `<div class="bx-sh">${box ? '<span class="bx-t s76"><span class="ug plain gf-boxt"><span class="ug-ic">🎲</span></span></span>' : gfTile(g, 76)}
          <div><b class="nm">${esc(g.t)}</b>${g.rar ? rarHtml(g) : ''}<small>${box ? 'выпадет любой из тех, что остались в магазине, — дорогие реже'
            : hw ? `лимитка «${esc(hw.ev_t)}» · осталось ${num(hw.left)} из ${num(hw.cap)} · в магазине ${hwUntil(hw)}`
            : lim ? `осталось ${lim.left} из ${lim.cap}` : ''}</small>${box || lim ? '' : supTxt(S.id)}
          ${sp ? `<small class="bx-sup">одному ученику — не больше ${num(sp.own_max)}</small>` : ''}</div></div>
        ${g.guide != null ? `<small class="bx-mkhint">Ориентир на рынке · ${num(g.guide)} ₿</small>` : ''}
        ${hw && hw.up ? `<div class="bx-hwup"><small>✨ Улучшение за ₿ ${num(hw.up)} — случайный наряд:</small>${hwSkins(S.id)}</div>` : ''}
        ${box || lim ? '' : priceBox(S.id)}
        ${G.teacher ? '' : whoHtml(G)}
        <div class="bx-acts one"><button type="button" class="bx-btn pri" data-bx-buy="${esc(S.id)}"${short || block || G.teacher ? ' disabled' : ''}>
          <span>${who ? '🎁' : '🛍'}</span>${who ? 'Подарить' : 'Купить'}<small>${block || (short ? `не хватает ₿ ${num(short)}` : `₿ ${num(g.price)}`)}</small></button></div>`;
    }
    if (S.k === 'mk') {
      const x = marketView(G).market.find(m => m.id === S.id);
      if (!x) return '';
      const balance = BigInt(G.coins);
      const buyDue = x.buy_now ? withFee(x.buy_now) - BigInt(x.reserved || 0) : 0;
      const short = balance < withFee(x.next), bnShort = buyDue > balance;
      const fixed = x.buy_now === x.next;
      const acts = x.mine ? (x.bids ? `<button type="button" class="bx-btn" disabled><span>🔨</span>Идут торги<small>снять уже нельзя</small></button>`
          : `<button type="button" class="bx-btn" data-bx-unlist="${x.id}"><span>↩</span>Снять с торгов<small>ставок нет</small></button>`)
        : x.lead ? `<button type="button" class="bx-btn pri" disabled><span>👑</span>Твоя ставка выше всех<small>₿ ${num(x.bid)}</small></button>`
        : x.back ? `<button type="button" class="bx-btn org" disabled><span>🔨</span>Ставка<small>ты недавно продал его — выкупить через ${G.buyback_days} дн.</small></button>`
        : fixed ? ''
        : `<button type="button" class="bx-btn org" data-bx-bid="${x.id}"${G.teacher || short ? ' disabled' : ''}><span>🔨</span>${x.bids ? 'Перебить' : 'Сделать ставку'}<small>${short ? `не хватает ₿ ${num(withFee(x.next) - balance)}` : `₿ ${num(x.next)} · спишется ₿ ${num(withFee(x.next))}`}</small></button>`;
      const bn = !x.mine && !x.back && x.buy_now ? `<button type="button" class="bx-btn pri" data-bx-mbuy="${x.id}"${G.teacher || bnShort ? ' disabled' : ''}><span>⚡</span>Купить сразу<small>${bnShort ? `не хватает ₿ ${num(buyDue - balance)}` : x.reserved ? `доплатить ₿ ${num(buyDue)}` : `₿ ${num(x.buy_now)} · спишется ₿ ${num(buyDue)}`}</small></button>` : '';
      return `<div class="bx-sh">${gfTile(x, 76)}<div><b class="nm">${gfName(x)}</b>${rarHtml(x)}<small>${x.mine ? 'твой лот' : 'продаёт ' + esc(x.seller)} · до конца торгов ⏳ ${aucSpan(x.until)}</small>
          <small>${mkPriceTxt(x.typ, x.mk_source)} · по ценам магазина ${num(x.shop)} ₿</small>${supTxt(x.gift)}</div></div>
        <div class="bx-sum"><span>старт <b>₿ ${num(x.start)}</b></span><span>${x.bids ? `ставка <b>₿ ${num(x.bid)}</b> · ${x.bids} ${plural(x.bids, 'ставка', 'ставки', 'ставок')}` : 'ставок пока нет'}</span>${x.buy_now ? `<span>купить сразу <b>₿ ${num(x.buy_now)}</b></span>` : ''}</div>
        ${marketPriceBox(x)}
        <div class="bx-acts${bn && acts ? '' : ' one'}">${acts}${bn}</div>
        ${x.mine || x.lead || x.back || fixed || G.teacher ? '' : `<div class="bx-mkrow"><label>своя ставка ₿ <input class="inp" id="bidAmt" type="number" min="${x.next}" max="${Number.MAX_SAFE_INTEGER}" step="1" value="${x.next}" required></label>
          <button type="button" class="btn" data-bx-bid="${x.id}" data-own="1">Поставить</button></div>`}
        ${fixed ? '' : `<small class="bx-mkhint">${x.mine ? '' : 'Ставка и сбор замораживаются до конца торгов. Если ставку перебьют, монеты вернутся. '}Для следующей ставки достаточно прибавить 1 ₿. Ставка в последние ${Math.round(G.auc_snipe / 60)} минут продлевает торги.</small>`}`;
    }
    const g = G.mine.find(x => x.id === S.id);
    if (!g) return '';
    const u = g.uniq, listed = g.listed != null;
    const up = u ? `<button type="button" class="bx-btn pri" disabled><span>✨</span>Уникальный<small>1 из ${num(u.rar.one_in)}</small></button>`
      : g.limited ? '<button type="button" class="bx-btn pri" disabled><span>✨</span>Улучшить<small>лимитку нельзя</small></button>'
      : g.up == null ? `<button type="button" class="bx-btn pri" disabled><span>✨</span>Улучшить<small>${g.hw ? 'наряды скоро' : 'тираж кончился'}</small></button>`
      : listed ? '<button type="button" class="bx-btn pri" disabled><span>✨</span>Улучшить<small>подарок на торгах</small></button>'
      : `<button type="button" class="bx-btn pri" data-bx-up="${g.id}"${GF.coins < g.up ? ' disabled' : ''}><span>✨</span>Улучшить<small>₿ ${num(g.up)}${GF.coins < g.up ? ` · не хватает ${num(g.up - GF.coins)}` : ''}</small></button>`;
    const sell = `<button type="button" class="bx-btn" data-bx-sell="${g.id}"${listed ? ' disabled' : ''}><span>💰</span>Продать сразу<small>₿ ${num(g.sell)}</small></button>`;
    const mk = !listed && g.mk_wait ? `<button type="button" class="bx-btn org" disabled><span>🔨</span>На аукцион<small>через ${g.mk_wait}: куплен на рынке</small></button>`
      : !listed ? `<button type="button" class="bx-btn org${gfMkOpen ? ' on' : ''}" data-bx-mkopen><span>🔨</span>На аукцион<small>старт ₿ ${num(g.mk_suggest)}</small></button>`
      : g.mk_bids ? `<button type="button" class="bx-btn org" disabled><span>🔨</span>Идут торги<small>ставка ₿ ${num(g.mk_bid)}</small></button>`
      : `<button type="button" class="bx-btn org" data-bx-unlist="${g.id}"><span>↩</span>Снять с торгов<small>ставок нет</small></button>`;
    const suggest = Math.max(g.mk_suggest, g.guide);
    const props = u ? `<div class="bx-props">${u.props.map(p => `<span><small>${p.k}</small>${esc(p.t)}</span>`).join('')}</div>`
      : g.hw && g.up != null ? `<div class="bx-hwup"><small>✨ Улучши — наденет случайный наряд:</small>${hwSkins(g.gift)}</div>` : '';
    return `<div class="bx-sh">${gfTile(g, 76, gfFresh === g.id ? 'reveal' : '')}<div><b class="nm">${gfName(g)}</b>${rarHtml(g)}
        <small>${esc([gfFrom(g), gfDate(g.ts).slice(0, 5)].filter(Boolean).join(' · '))}</small>${g.note ? `<small class="bx-note">«${esc(g.note)}»</small>` : ''}
        ${g.paid != null ? `<small>Цена покупки · ${num(g.paid)} ₿</small>` : ''}
        ${g.upgrade_paid != null ? `<small>Улучшение обошлось в ${num(g.upgrade_paid)} ₿</small>` : ''}
        ${g.mk_typ ? `<small class="bx-mkp">${mkPriceTxt(g.mk_typ, g.mk_source)}</small><small>В портфеле после комиссии · ${num(g.worth)} ₿</small>` : ''}${supTxt(g.gift)}
        ${g.appraisal_transition ? `<small class="bx-mkhint">Рыночная оценка после комиссии · ${num(g.appraisal_transition.market_net)} ₿. Переход в Forbes завершится через ${g.appraisal_transition.days} ${plural(g.appraisal_transition.days, 'день', 'дня', 'дней')}.</small>` : ''}
        ${listed && g.mk_until ? `<small>🔨 на торгах: ${g.mk_bids ? `ставка ₿ ${num(g.mk_bid)} (${g.mk_bids} ${plural(g.mk_bids, 'ставка', 'ставки', 'ставок')})` : `старт ₿ ${num(g.listed)}, ставок нет`} · ⏳ ${aucSpan(g.mk_until)}${g.mk_bn ? ` · купить сразу ₿ ${num(g.mk_bn)}` : ''}</small>` : ''}</div></div>
      ${props}
      ${g.up_preview && Object.keys(g.up_preview).length ? `<details class="bx-pc bx-sales"><summary>Сколько может стоить подарок после улучшения</summary>
        <p>Редкость выпадает случайно. Оценка до комиссии по сегодняшним ценам.</p><table><tbody>${Object.entries(g.up_preview).map(([k, v]) =>
          `<tr><th scope="row">${tierNames[k]}</th><td>${num(v)} ₿</td></tr>`).join('')}</tbody></table></details>` : ''}
      ${marketPriceBox(g)}
      ${!listed && !g.market_payout_at && g.sell < Math.floor(g.mk_typ * 0.9) ? '<small class="bx-mkhint">В выплату сайта входят обеспеченные вложения и доступная доля комиссий рынка. Продать другому ученику можно на аукционе.</small>' : ''}
      <div class="bx-acts">${up}${sell}${mk}</div>
      ${g.market_payout_at && !listed ? `<small class="bx-mkhint">Сейчас выкуп ограничен стоимостью приобретения. С ${new Date(g.market_payout_at * 1000).toLocaleString('ru-RU', {day:'numeric', month:'long', hour:'2-digit', minute:'2-digit'})} станет доступна доплата за рост цены в пределах комиссий рынка.</small>` : ''}
      ${gfMkOpen && !listed ? `<div class="bx-mkrow"><label>Стартовая ставка, ₿ <input class="inp" id="mkStart" type="number" min="1" max="${Number.MAX_SAFE_INTEGER}" step="1" value="${g.mk_suggest}" required></label>
        <label><input type="checkbox" id="mkBnOn"> купить сразу за ₿ <input class="inp" id="mkPrice" type="number" min="${g.mk_suggest}" max="${Number.MAX_SAFE_INTEGER}" step="1" value="${suggest}" required disabled></label>
        <label>торги <select class="inp" id="mkHours">${(GF.auc_hours_set || [GF.auc_hours]).map(h => `<option value="${h}"${h === GF.auc_hours ? ' selected' : ''}>${h} ч</option>`).join('')}</select></label>
        <button type="button" class="btn primary" data-bx-list="${g.id}">Выставить</button><span class="fm-muted" id="mkGet">${mkGetTxt(g.mk_suggest, g, false)}</span></div>
        <small class="bx-mkhint">Лот увидят ученики всех учителей. Рыночный ориентир · ${num(g.guide)} ₿. Старт от 1 ₿. Для продажи по фиксированной цене укажи ту же сумму в поле «Купить сразу».</small>` : ''}`;
  }
  /** «Кому»: себе или одноклассник, найденный поиском по имени. */
  function whoHtml(G) {
    const who = gfTo ? gfMate(gfTo) : '';
    return `<div class="bx-who"><span>Кому</span>${who ? `<button type="button" class="bx-chip" data-bx-to="" title="Покупать себе">🎁 ${esc(who)} <i>✕</i></button>`
      : '<span class="bx-chip me">себе</span>'}</div>
      ${who ? `<label class="bx-note"><span>💌 Сообщение к подарку <small>увидит только ${esc(who)}</small></span>
        <textarea class="inp" id="bxNote" rows="2" maxlength="${GF_NOTE_MAX}" placeholder="Например: «С днём рождения!» или «Спасибо, что помог с №19»">${esc(gfNote)}</textarea>
        <small class="bx-note-n" id="bxNoteN">${gfNote.length} / ${GF_NOTE_MAX}</small></label>` : ''}
      <div class="bx-find"><input class="inp" id="bxFind" type="search" placeholder="🔍 Найти одноклассника" autocomplete="off"
        enterkeyhint="done" value="${esc(gfFind)}"><div class="bx-found" id="bxFound">${foundHtml(G)}</div></div>`;
  }
  const normName = t => String(t).toLowerCase().replace(/ё/g, 'е');
  /** Одноклассники, у которых в имени есть набранное (ё = е): сначала те, у кого с него начинается фамилия или имя. */
  function foundList(G) {
    const q = normName(gfFind.trim());
    if (!q) return [];
    const starts = m => normName(m.name).split(/\s+/).some(w => w.startsWith(q));
    return G.mates.filter(m => normName(m.name).includes(q)).sort((a, b) => starts(b) - starts(a)).slice(0, 8);
  }
  function foundHtml(G) {
    if (!gfFind.trim()) return '';
    const hit = foundList(G);
    return hit.length ? hit.map(m => `<button type="button" data-bx-pick="${m.sid}"${String(m.sid) === gfTo ? ' class="on"' : ''}>${esc(m.name)}</button>`).join('')
      : '<small>никого не нашлось</small>';
  }
  // ---- график цены подарка в магазине за месяц: место — в шторке, данные — с сервера, рисуем по ширине шторки
  const priceBox = gid => `<div class="bx-pc" data-pc="${esc(gid)}"><div class="bx-pc-h"><b>📈 Цена в магазине за месяц</b><small></small></div>
    <div class="bx-pc-c"></div><div class="bx-pc-f"><span></span><span></span></div></div>`;
  const marketPriceBox = gift => `<section class="bx-pc bx-sales" aria-label="Продажи за 30 дней" data-sales-gift="${esc(gift.gift)}" data-sales-tier="${esc(gift.uniq?.rar.k || '')}">
    <h3>Продажи за 30 дней</h3><div class="bx-sales-data" aria-live="polite">Загрузка…</div></section>`;
  function salesHtml(data) {
    const shared = `<p>Общий ориентир · <b>${num(data.guide)} ₿</b></p>`;
    const exits = data.exit_sellers ? `<p>Выкупы сайтом за 7 дней снизили ориентир на ${data.exit_sellers}%.</p>` : '';
    const fallback = data.source === 'last_quote' ? 'Действует последняя подтверждённая оценка.'
      : data.source === 'single' ? 'Одна сделка может сдвинуть ориентир вида в пределах 3%.'
      : data.source === 'preliminary' ? 'Две сделки четырёх участников могут сдвинуть ориентир вида в пределах 10%.'
      : 'Оценка опирается на номинал и вложения в этот экземпляр.';
    if (!data.count) return shared + 'Продаж этого вида за 30 дней нет. ' + fallback + exits;
    const last = data.last, pts = data.pts;
    const count = n => num(n) + ' ' + plural(n, 'сделка', 'сделки', 'сделок');
    let trend = '';
    if (data.week) {
      const w = data.week, pct = Math.round((w.current / w.previous - 1) * 100);
      trend = `<p>Медиана за 7 дней <b>${num(w.current)} ₿</b> <strong class="bx-sales-change">${pct > 0 ? '+' : ''}${pct}%</strong></p>
        <p>Предыдущие 7 дней · ${num(w.previous)} ₿</p>`;
    }
    let history = '';
    if (pts.length > 1) {
      const first = Date.parse(pts[0].d), span = Date.parse(pts[pts.length - 1].d) - first;
      const prices = pts.map(p => p.p), low = Math.min(...prices), high = Math.max(...prices);
      const x = p => 58 + (Date.parse(p.d) - first) / span * 236;
      const y = p => high === low ? 32 : 58 - (p.p - low) / (high - low) * 52;
      const axis = (low === high ? [low] : [low, high]).map(value => {
        const at = y({p:value});
        return `<line x1="54" x2="295" y1="${at}" y2="${at}"/><text x="49" y="${at + 3}" text-anchor="end">${num(value)} ₿</text>`;
      }).join('');
      const path = pts.map((p, i) => ((i && Date.parse(p.d) - Date.parse(pts[i - 1].d) === 86400000) ? 'L' : 'M') + x(p) + ',' + y(p)).join(' ');
      const dots = pts.map(p => `<circle cx="${x(p)}" cy="${y(p)}" r="3"><title>${pcDay(p.d)} · ${num(p.p)} ₿ · ${count(p.n)}</title></circle>`).join('');
      history = `<svg class="bx-sales-plot" viewBox="0 0 300 64" role="img" aria-label="Медианная цена продаж по дням, от ${num(low)} до ${num(high)} ₿">${axis}<path d="${path}"/>${dots}</svg>
        <div class="bx-pc-f"><span>${pcDay(pts[0].d)}</span><span>${pcDay(pts[pts.length - 1].d)}</span></div>
        <details><summary>Цены по дням</summary><table><thead><tr><th>Дата</th><th>Медиана</th><th>Сделки</th></tr></thead>
        <tbody>${pts.slice().reverse().map(p => `<tr><td>${pcDay(p.d)}</td><td>${num(p.p)} ₿</td><td>${num(p.n)}</td></tr>`).join('')}</tbody></table></details>`;
    }
    return `${shared}<p>Последняя продажа <b>${num(last.p)} ₿</b> · ${pcDay(last.d)}</p><p>В истории · ${count(data.count)}</p>${data.qualified < data.minimum ? `<p>${fallback} Для подтверждённой цены подходят ${data.qualified} из ${data.minimum} сделок.</p>` : ''}${exits}${trend}${history}`;
  }
  function loadMarketSales(el) {
    if (el.dataset.loading) return;
    el.dataset.loading = '1';
    const url = 'gifts/price?market=1&gift=' + encodeURIComponent(el.dataset.salesGift) + '&tier=' + encodeURIComponent(el.dataset.salesTier);
    const cache = marketHistory;
    if (!cache.has(url)) cache.set(url, api(url));
    const request = cache.get(url), slot = el.querySelector('.bx-sales-data');
    request.then(data => { if (el.isConnected) slot.innerHTML = salesHtml(data); }).catch(() => {
      if (cache.get(url) === request) cache.delete(url);
      if (!el.isConnected) return;
      slot.innerHTML = '<button type="button" class="btn ghost">Загрузить историю ещё раз</button>';
      slot.firstElementChild.onclick = () => { delete el.dataset.loading; loadMarketSales(el); };
    });
  }
  function drawPrices() {
    const sales = document.querySelector('#forecastBody [data-sales-gift]');
    if (sales) loadMarketSales(sales);
    document.querySelectorAll('#forecastBody .bx-pc[data-pc]').forEach(el => {
      const gid = el.dataset.pc, D = PH[gid];
      if (D) drawPrice(el, D);
      if ((D && Date.now() - D.at < 5 * 60000) || PH['…' + gid]) return;
      PH['…' + gid] = 1;                                          // уже загружается
      api('gifts/price?gift=' + encodeURIComponent(gid)).finally(() => { delete PH['…' + gid]; }).then(r => {
        PH[gid] = { pts: r.pts, at: Date.now() };
        const now = document.querySelector(`#forecastBody .bx-pc[data-pc="${CSS.escape(gid)}"]`);
        if (now) drawPrice(now, PH[gid]);
      }).catch(() => { el.querySelector('.bx-pc-c').innerHTML = '<small class="fm-muted">график не загрузился</small>'; });
    });
  }
  const pcDay = d => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
  function drawPrice(el, D) {
    const pts = D.pts, box = el.querySelector('.bx-pc-c');
    if (!box) return;
    if (!pts || pts.length < 2) { box.innerHTML = '<small class="fm-muted">Магазин открылся недавно — график появится завтра</small>'; return; }
    const W = Math.max(200, box.clientWidth), H = 92, T = 10, B = 6, X0 = 6, X1 = W - 6;
    const ps = pts.map(p => p.p), lo = Math.min(...ps), hi = Math.max(...ps), pad = Math.max(1, (hi - lo) * 0.2);
    const x = i => X0 + i / (pts.length - 1) * (X1 - X0);
    const y = v => T + (hi + pad - v) / (hi - lo + 2 * pad) * (H - T - B);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.p).toFixed(1)}`).join('');
    const last = pts[pts.length - 1], wk = pts[pts.length - 8], dl = wk ? last.p - wk.p : 0;
    el.querySelector('.bx-pc-h small').innerHTML = !wk ? '' : dl > 0 ? `<em class="gf-trend up">▲</em> +${num(dl)} ₿ за неделю`
      : dl < 0 ? `<em class="gf-trend down">▼</em> −${num(-dl)} ₿ за неделю` : 'за неделю не менялась';
    const [f1, f2] = el.querySelectorAll('.bx-pc-f span');
    f1.textContent = lo === hi ? `₿ ${num(lo)} за весь период` : `от ₿ ${num(lo)} до ₿ ${num(hi)}`;
    f2.textContent = `${pcDay(pts[0].d)} — сейчас`;
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Цена за месяц: от ${lo} до ${hi} ₿, сейчас ${last.p} ₿">
        <path d="${line}L${x(pts.length - 1).toFixed(1)},${H}L${X0},${H}Z" class="fc-area"/><path d="${line}" class="fc-line"/>
        <circle cx="${x(pts.length - 1)}" cy="${y(last.p)}" r="4.5" class="fc-dot"/>
        <line class="fc-cross" y1="0" y2="${H}" x1="0" x2="0" visibility="hidden"/><circle class="fc-hover" r="4.5" cx="0" cy="0" visibility="hidden"/>
        <rect x="0" y="0" width="${W}" height="${H}" fill="transparent"/></svg><div class="fc-tip" hidden></div>`;
    const svg = box.querySelector('svg'), tip = box.querySelector('.fc-tip');
    const cross = svg.querySelector('.fc-cross'), dot = svg.querySelector('.fc-hover');
    const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); };
    const move = ev => {
      const r = svg.getBoundingClientRect();
      const i = Math.max(0, Math.min(pts.length - 1, Math.round(((ev.clientX - r.left) / r.width * W - X0) / (X1 - X0) * (pts.length - 1))));
      const p = pts[i], cx = x(i), cy = y(p.p);
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.setAttribute('visibility', 'visible');
      tip.innerHTML = `<b>₿ ${num(p.p)}</b><span>${i === pts.length - 1 ? 'сейчас' : pcDay(p.d)} · выпущено всего ${num(p.n)}</span>`;
      tip.hidden = false;
      tip.style.left = Math.min(Math.max(cx, 90), W - 90) + 'px';
      tip.style.top = cy + 'px';
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', hide);
  }
  function helpSheet(G) {
    return `<h3 class="bx-h">Как это устроено</h3>
      <ul class="bx-help">
        <li>⚒ За каждые ${G.coin_xp} XP начисляется 1 ₿${G.econ.earn !== 1 ? ` (сейчас весь заработок ×${idxTxt(G.econ.earn)})` : ''}. За впервые решённую задачу также начисляются монеты по её номеру. С 21-й новой зачтённой задачи за день получаешь 50% обычной награды, а с 21-й задачи одного номера ЕГЭ — 30%. Счёт начинается заново в 00:00 МСК.</li>
        <li>🎓 Вариант ЕГЭ — бонус по тестовому баллу: ${examBtcTxt(G)}. Самостоятельные от учителя — так же.</li>
        <li>🎁 Каждые ${G.work_every} решённых заданий — подарок в награду.</li>
        <li>🔥 Огонёк — +1% к опыту и монетам за задания и варианты за каждый его день, до +${(GAME && GAME.fire_bonus_max) || 30}%${GAME && GAME.fire_bonus ? `. Сейчас у тебя <b>+${GAME.fire_bonus}%</b>` : ''}.</li>
        <li>⏱ Решено слишком быстро — минус 1 ₿: быстрее ${G.fine_sec} секунд, №24–27 — быстрее ${Object.entries(G.hard_min || {}).map(([n, m]) => `${m} мин (№${n})`).join(', ')}.</li>
        <li>✨ Улучшение делает подарок уникальным: номер, фон, узор, эффект и поза. Тираж — ${G.cap} штук каждого вида. Улучшение обычного подарка стоит половину его каталожной цены с округлением до 5 ₿, минимум 10 ₿. Стоимость каждого варианта можно посмотреть перед улучшением.</li>
        ${(G.hw || []).filter(x => x.gift.startsWith('sw_')).length ? `<li>⚔️ Световые мечи: синий и красный — по ₿ ${num(G.hw.find(x => x.gift.startsWith('sw_')).price)}, всего по ${G.hw.find(x => x.gift.startsWith('sw_')).cap} штук каждого на весь сайт, в магазине до ${G.hw.find(x => x.gift.startsWith('sw_')).until.slice(8, 10)}.${G.hw.find(x => x.gift.startsWith('sw_')).until.slice(5, 7)} включительно, потом — только на рынке. Не улучшаются.</li>` : ''}
        ${(G.hw || []).filter(x => x.gift.startsWith('vi_')).map(x => `<li>${x.ev_i} «${esc(x.t)}» — лимитка за ₿ ${num(x.price)}, всего ${num(x.cap)} штук на весь сайт, в магазине 7 дней (${hwUntil(x)}), потом — только на рынке. Не улучшается и не выпадает в «🎲».</li>`).join('')}
        ${(G.hw || []).filter(x => x.gift.startsWith('hw_')).length ? `<li>🎃 Хеллоуин: лимитки «Тыква» и «Маска клоуна» — по ₿ ${num(G.hw.find(x => x.gift.startsWith('hw_')).price)}, тираж ограничен, в магазине до ${G.hw.find(x => x.gift.startsWith('hw_')).until.slice(8, 10)}.${G.hw.find(x => x.gift.startsWith('hw_')).until.slice(5, 7)} включительно. Улучшение за ₿ ${num(G.hw.find(x => x.gift.startsWith('hw_')).up)} — случайный наряд: чем реже наряд, тем дороже подарок. Потом — только на рынке.</li>` : ''}
        <li>💰 Сайт выплачивает 90% обеспеченной суммы при быстрой продаже. Через 48 часов доплату за рост цены обеспечивают комиссии со сделок этого вида и свободные монеты в банке. Для доплаты нужны свежие независимые продажи. Сумма к получению указана на кнопке.</li>
        <li>🔨 На общем рынке торгуют ученики всей «Егэшки». ${G.teacher ? 'В учительском режиме видны лоты твоих учеников. ' : ''}Выставляя подарок, назначь старт от 1 ₿ и, если хочешь, цену «Купить сразу». Для продажи по фиксированной цене укажи одну и ту же сумму в обоих полях. Торги длятся 1, 6 или 24 часа. Предыдущую ставку можно перебить на 1 ₿ или больше. Если тебя перебьют, ставка вернётся вместе со сбором. Ставка в последние ${Math.round(G.auc_snipe / 60)} минут продлевает торги.</li>
        <li>Цена в магазине зависит от остатка тиража и не опускается ниже подтверждённой оценки. До подтверждённых продаж оценка коллекции учитывает номинал и вложения в конкретный экземпляр. Одна независимая сделка сдвигает ориентир вида максимум на 3%, две сделки четырёх участников — на 10%. Для подтверждённой котировки нужны три разных экземпляра одной редкости и шесть разных участников за 30 дней. Ориентир — медиана цен, новые сделки меняют оценку максимум на 25% за день с округлением до монеты. Учитываются продажи от тех, кто за месяц продал больше экземпляров, чем купил, тем, кто увеличил коллекцию.</li>
        <li>За выкуп сайтом ориентир вида снижается на 1% за каждого отдельного продавца за семь дней, всего до 5%. Когда торгуют хотя бы тремя видами подарков шесть разных участников, общий индекс может сдвинуть оценку видов без своих торгов в пределах 3%. В истории продаж точки показывают медиану за день. Сравнение двух недель появляется, когда в каждой есть хотя бы две независимые продажи. В коллекции и Forbes указана рыночная оценка после комиссии продавца.</li>
        <li>⏳ Купленный на рынке подарок можно снова выставить через ${G.relist_h} ч, а свой проданный — выкупить через ${G.buyback_days} дней.</li>
        <li>🏷 Цены и заработок меняются раз в сутки сами — по тому, сколько монет и подарков у всех. Копить очень много невыгодно.</li>
        <li>📦 У каждого подарка свой тираж на весь сайт: замков — 20, драконов — 30, печенек — 2000. Чем меньше осталось в магазине, тем дороже. Проданные сразу и улучшенные в тираж не возвращаются — оставшиеся становятся реже и дороже, в магазине. Распродан — купить можно только на рынке. У одного ученика — не больше 10% тиража одного вида.</li>
      </ul>
      <div class="bx-sum"><span>⚒ заработок <b>×${idxTxt(G.econ.earn)}</b></span><span>🏷 цены <b>×${idxTxt(G.econ.idx)}</b></span><span>🏦 банк <b>₿ ${num(G.econ.bank)}</b></span></div>`;
  }
  // ---- действия
  let gfBuying = false;
  const pendingGiftPurchases = new Map();
  async function submitGiftPurchase(gift, price, note) {
    const body = { gift, price, to: gfTo ? +gfTo : null, note: note || undefined };
    const intent = JSON.stringify([student.sid, gift, body.to, note || '']);
    const slot = 'egeshka.gift.purchase.' + student.sid + '.' + gift + '.' + (body.to || 0);
    let pending = pendingGiftPurchases.get(intent);
    if (!pending) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(slot) || 'null');
        if (saved?.intent === intent) pending = saved;
      } catch (_) {}
      if (!pending) {
        const key = Array.from(window.crypto.getRandomValues(new Uint8Array(16)), v => v.toString(16).padStart(2, '0')).join('');
        pending = {intent, key, price};
      }
      pendingGiftPurchases.set(intent, pending);
      try { sessionStorage.setItem(slot, JSON.stringify(pending)); } catch (_) {}
    }
    const clear = () => {
      pendingGiftPurchases.delete(intent);
      try {
        if (JSON.parse(sessionStorage.getItem(slot) || 'null')?.key === pending.key) sessionStorage.removeItem(slot);
      } catch (_) {}
    };
    try {
      const result = await api('gifts/buy', {...body, price:pending.price, request_key:pending.key});
      if (!result.ok || !result.got) throw new Error('Сервер ещё не подтвердил покупку');
      clear();
      return result;
    } catch (error) {
      if (error.status >= 400 && error.status < 500) clear();
      throw error;
    }
  }
  async function buyGift(id) {
    if (id === 'box') { rollBox(); return; }                  // «🎲» — с прокруткой ленты (12e-case.js)
    const g = hwOf(id) || (GF.limited && GF.limited.gift === id ? GF.limited : GF.catalog.find(x => x.id === id));
    const who = gfTo ? gfMate(gfTo) : '';
    if (!g || gfBuying) return;
    gfBuying = true;
    try {
      const note = gfTo ? gfNote.trim() : '';
      const r = await submitGiftPurchase(id, g.price, note);
      if (r.game) onGame(r.game);
      const got = GF.catalog.find(x => x.id === r.got) || g;
      if (note) gfNote = '';
      toast(who ? `🎁 ${got.i} ${got.t} — подарено: ${who}${note ? ' · с сообщением 💌' : ''}` : `🎁 ${got.i} ${got.t} — теперь у тебя`, 5000);
      await openGifts();
    } catch (e) { if (e.status !== 401) toast(e.message || 'Не получилось купить'); if (e.status === 409) await openGifts(); }
    finally { gfBuying = false; }
  }
  async function upgradeGift(id) {
    const g = GF.mine.find(x => x.id === id);
    if (!g || !confirm(g.hw ? `Улучшить ${g.i} ${g.t} за ${g.up} ₿? Она наденет случайный наряд — какой, решит удача.`
      : `Улучшить ${g.i} ${g.t} за ${g.up} ₿? Подарок станет уникальным.`)) return;
    try {
      const r = await api('gifts/upgrade', { id, price:g.up });
      if (r.game) onGame(r.game);
      gfFresh = id;
      await openGifts(undefined, id);
      setTimeout(() => { gfFresh = 0; }, 2500);
    } catch (e) { if (e.status !== 401) toast(e.message || 'Не получилось улучшить'); if (e.status === 409) await openGifts(undefined, id); }
  }
  async function sellGift(id) {
    const g = GF.mine.find(x => x.id === id);
    if (!g || !confirm(`Продать ${g.i} ${g.t}${g.uniq ? ' #' + g.uniq.n : ''} за ${g.sell} ₿? Подарок сгорит — вернуть его будет нельзя.`)) return;
    try {
      const r = await api('gifts/sell', { id, price:g.sell });
      if (r.game) onGame(r.game);
      toast(`💰 Продано за ${r.price} ₿`, 4000);
      await openGifts(undefined, undefined, 'mine');
    } catch (e) { if (e.status !== 401) toast(e.message || 'Не получилось продать'); if (e.status === 409) await openGifts(undefined, id); }
  }
  async function listGift(id) {
    const start = $('#mkStart'), price = $('#mkPrice');
    if (!start || !price || !start.reportValidity() || !price.reportValidity()) return;
    const bn = price.disabled ? null : price.valueAsNumber;
    try {
      const r = await api('gifts/list', { id, start:start.valueAsNumber, buy_now:bn, hours: +(($('#mkHours') || {}).value || 0) || undefined });
      toast(`🔨 Торги начались: старт ₿ ${r.start}, ${r.hours} ч${r.buy_now ? ` · купить сразу ₿ ${r.buy_now}` : ''}`, 4500);
      await openGifts(undefined, id);
    } catch (e) { if (e.status !== 401) toast(e.message || 'Не получилось выставить'); }
  }
  async function unlistGift(id) {
    const tab = gfTab;
    try { await api('gifts/unlist', { id }); toast('Снято с торгов', 3000); await openGifts(undefined, tab === 'mine' ? id : undefined, tab); }
    catch (e) { if (e.status !== 401) toast(e.message || 'Не получилось снять'); }
  }
  async function marketBuy(id) {
    const x = marketView(GF).market.find(m => m.id === id);
    if (!x) return;
    const total = withFee(x.buy_now), due = total - BigInt(x.reserved || 0);
    const payment = x.reserved ? `С учётом замороженных ${num(x.reserved)} ₿ доплата ${num(due)} ₿.` : `Спишется ${num(total)} ₿ со сбором.`;
    if (!confirm(`Купить ${x.i} ${x.t}${x.uniq ? ' #' + x.uniq.n : ''} сразу за ${num(x.buy_now)} ₿? ${payment}`)) return;
    try {
      const r = await api('gifts/mbuy', { id, price:x.buy_now });
      if (r.game) onGame(r.game);
      toast(`🏪 ${x.i} ${x.t}${x.uniq ? ' #' + x.uniq.n : ''} — теперь у тебя`, 5000);
      await openGifts(undefined, undefined, 'mine');
    } catch (e) { if (e.status !== 401) toast(e.message || 'Не получилось купить'); await openGifts(undefined, undefined, 'market'); }
  }
  /** Ставка на лот: за следующую минимальную или своя (own — из поля «своя ставка»). */
  async function placeBid(id, own) {
    const x = marketView(GF).market.find(m => m.id === id);
    if (!x) return;
    const input = $('#bidAmt');
    if (own && (!input || !input.reportValidity())) return;
    const amount = own ? input.valueAsNumber : x.next;
    if (x.buy_now && amount >= x.buy_now) return marketBuy(id);
    if (withFee(amount) > GF.coins) { toast(`Не хватает монет: нужно ${withFee(amount)} ₿ (со сбором), у тебя ${GF.coins} ₿`); return; }
    try {
      const r = await api('gifts/bid', { id, amount });
      if (r.game) onGame(r.game);
      toast(r.bought ? `🏪 ${x.i} ${x.t} — теперь у тебя` : `🔨 Ставка ₿ ${r.price} — твоя выше всех. Перебьют — монеты вернутся`, 4500);
      const opened = await openGifts(undefined, undefined, r.bought ? 'mine' : 'market');
      if (opened && !r.bought && marketView(GF).market.some(m => m.id === id)) { gfSheet = { k: 'mk', id }; renderGifts(); }
    } catch (e) { if (e.status !== 401) toast(e.message || 'Не получилось сделать ставку'); await openGifts(undefined, undefined, 'market'); }
  }
  /** «40+ — 15 ₿, 60+ — 30 ₿…» — бонусы за вариант ЕГЭ от меньшего балла к большему. */
  const examBtcTxt = G => G.exam_btc.slice().reverse().map(([low, b]) => `${low}+ — ${b} ₿`).join(', ');
  /** Учитель начислил или снял монеты — короткое уведомление с причиной, один раз. */
  function coinNotify(list) {
    if (!list || !list.length || TEACHER) return;
    list.forEach((c, i) => setTimeout(() => toast(c.reason === 'msell' ? `🏪 Твой подарок купили на рынке: +${c.delta} ₿ (покупатель — ${c.note})`
      : c.reason === 'bidback' ? `🔨 ${c.note}: ₿ ${c.delta} вернулись`
      : c.reason === 'storage' ? `📦 Плата за хранение большой суммы: −${-c.delta} ₿. Монеты выгоднее тратить, чем копить`
      : c.reason === 'stipend' ? `🎓 Стипендия из банка рынка: +${c.delta} ₿ — ${c.note}`
      : c.reason === 'rating_prize' ? `🏆 Приз за место в рейтинге: +${c.delta} ₿ · ${c.note}`
      : c.reason === 'class' ? `🏆 Битва классов: +${c.delta} ₿ — ${c.note}`
      : c.reason === 'mcko' ? `📋 МЦКО «${c.note}» · +${c.delta} ₿`
      : c.reason === 'support' ? `🎁 Спасибо за помощь сайту: +${c.delta} ₿ — ${c.note}`
      : `${c.delta > 0 ? `➕ Учитель начислил ${c.delta} ₿` : `➖ Учитель снял ${-c.delta} ₿`}${c.note ? ` — «${c.note}»` : ''}`, 6000), 400 + i * 1200));
    api('gifts/seen', { coin_ids: list.map(c => c.id) }).catch(() => {});
  }
  /** Новые подарки (от учителя, одноклассника, за труд) — на весь экран коробками: открыл — подарок и сообщение к нему.
      «Открыть всё» — все сразу. Просмотренными отмечаются, когда окно закрыли (не успел открыть — покажутся при следующем входе). */
  let GO = null;                           // { list, open: Set(id) }
  function giftNotify(list) {
    if (!list || !list.length || TEACHER) return;
    if (GO) {
      const add = list.filter(g => !GO.list.some(x => x.id === g.id));
      if (add.length) { GO.list.push(...add); goRender(); }
      return;
    }
    GO = { list: list.slice(), open: new Set() };
    setTimeout(goRender, 500);
  }
  const goFrom = g => { const f = gfFrom(g); return f && f !== 'купил себе' ? f : 'подарок'; };
  function goCard(g) {
    const one = GO.list.length === 1;
    if (!GO.open.has(g.id)) {
      return `<button type="button" class="go-card shut${one ? ' one' : ''}" data-go-open="${g.id}" aria-label="Открыть подарок ${esc(goFrom(g))}">
        <span class="go-box" aria-hidden="true"><i class="go-lid"></i><i class="go-body"></i><i class="go-rib"></i><i class="go-bow">🎀</i></span>
        <small>${esc(goFrom(g))}</small><span class="go-tap">Открыть</span></button>`;
    }
    return `<div class="go-card opened${one ? ' one' : ''}">
      <span class="go-burst" aria-hidden="true">${Array.from({ length: 10 }, (_, k) => `<i style="--k:${k}"></i>`).join('')}</span>
      <span class="go-gift">${gfTile(g, 76, 'big')}</span>
      <b>${esc(g.t)}${g.uniq && g.uniq.st ? ' · ' + esc(g.uniq.st) : ''}${g.uniq ? ' #' + g.uniq.n : ''}</b>
      <small>${esc(goFrom(g))}</small>
      ${g.note ? `<p class="go-msg"><span aria-hidden="true">💌</span>${esc(g.note)}</p>` : ''}</div>`;
  }
  function goRender() {
    if (!GO) return;
    let ov = $('#goOv');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'goOv';
      ov.className = 'go-ov';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      document.body.appendChild(ov);
    }
    const n = GO.list.length, shut = GO.list.filter(g => !GO.open.has(g.id)).length;
    ov.setAttribute('aria-label', n > 1 ? `Тебе ${n} ${plural(n, 'подарок', 'подарка', 'подарков')}` : 'Тебе подарок');
    ov.innerHTML = `<div class="go-wrap${n === 1 ? ' one' : ''}">
      <h2>${n > 1 ? `🎁 Тебе ${n} ${plural(n, 'подарок', 'подарка', 'подарков')}!` : '🎁 Тебе подарок!'}</h2>
      <p class="go-sub">${shut ? (n > 1 ? 'Нажми на коробку — или открой все сразу' : 'Нажми на коробку, чтобы открыть') : 'Все подарки — в «Монеты и подарки»'}</p>
      <div class="go-grid">${GO.list.map(goCard).join('')}</div>
      <div class="go-acts">${shut > 1 ? `<button type="button" class="btn primary" data-go-all>🎁 Открыть всё · ${shut}</button>` : ''}
        ${shut === 1 && n === 1 ? '<button type="button" class="btn primary" data-go-all>🎁 Открыть</button>' : ''}
        <button type="button" class="btn${shut ? ' ghost' : ' primary'}" data-go-close>${shut ? 'Позже' : 'Готово'}</button></div></div>`;
    const f = ov.querySelector('[data-go-all]') || ov.querySelector('[data-go-close]');
    if (f && !ov.contains(document.activeElement)) f.focus({ preventScroll: true });
  }
  /** Открыть коробки: крышка улетает, через миг — подарок и сообщение. */
  function goOpen(ids) {
    if (!GO) return;
    const todo = ids.filter(id => !GO.open.has(id));
    if (!todo.length) return;
    todo.forEach(id => { const c = document.querySelector(`#goOv [data-go-open="${id}"]`); if (c) c.classList.add('opening'); });
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => { if (!GO) return; todo.forEach(id => GO.open.add(id)); goRender(); }, reduce ? 0 : 520);
  }
  function goClose() {
    if (!GO) return;
    const shut = GO.list.filter(g => !GO.open.has(g.id)).map(g => g.id);
    const seen = GO.list.filter(g => GO.open.has(g.id)).map(g => g.id);
    if (seen.length) api('gifts/seen', { ids: seen }).catch(() => {});
    GO = null;
    const ov = $('#goOv');
    if (ov) ov.remove();
    if (shut.length) toast(`🎁 Неоткрытые подарки (${shut.length}) — откроешь при следующем входе или в «Монеты и подарки»`, 4500);
  }
  document.addEventListener('click', e => {
    if (!GO || !e.target.closest('#goOv')) return;
    const o = e.target.closest('[data-go-open]');
    if (o) { goOpen([+o.dataset.goOpen]); return; }
    if (e.target.closest('[data-go-all]')) { goOpen(GO.list.map(g => g.id)); return; }
    if (e.target.closest('[data-go-close]')) goClose();
  });
  document.addEventListener('keydown', e => {
    if (!GO || !$('#goOv')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); goClose(); return; }
    if (e.key === 'Tab') {                            // фокус не уходит из окна
      const f = [...document.querySelectorAll('#goOv button')];
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  }, true);
  /** Подарили или начислили монеты — уведомление и новый счёт сразу. */
  async function giftLive() {
    let me;
    try { me = await api('me'); } catch (e) { return; }
    if (me.game) onGame(me.game);
    giftNotify(me.gifts_new);
    coinNotify(me.coin_news);
    refreshGiftList(true);
  }
  // ---- акция (например, перед пробником): значок вверху, объявление при входе раз в день, полоска в «Монетах»
  let PROMO = null;                       // { title, task, exam, day } с сервера или null
  const xTxt = v => '×' + String(Math.round(v * 100) / 100).replace('.', ',');
  const promoDay = P => new Date(P.day + 'T12:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const promoLeft = P => Math.max(0, Math.round((new Date(P.day + 'T00:00') - new Date(new Date().toDateString())) / 86400000));
  function promoUpdate(p) {
    PROMO = p || null;
    hubRefresh();
    const b = $('#promoBtn');
    if (!b) return;
    b.hidden = !PROMO || TEACHER;
    if (PROMO) {
      $('#promoTxt').textContent = `${xTxt(Math.max(PROMO.task, PROMO.exam))} ₿`;
      b.title = `${PROMO.title}: монеты за задания ${xTxt(PROMO.task)}, за вариант ЕГЭ ${xTxt(PROMO.exam)} — до ${promoDay(PROMO)} включительно`;
    }
  }
  function openPromo() {
    const P = PROMO;
    if (!P) return;
    const left = promoLeft(P);
    $('#forecastBody').innerHTML = `<div class="promo">
      <div class="promo-hero"><span class="promo-bolt" aria-hidden="true">⚡</span><h2>${esc(P.title)}</h2>
        <p>до ${promoDay(P)} включительно · ${left ? `осталось ${left} ${plural(left, 'день', 'дня', 'дней')}` : 'сегодня последний день'}</p></div>
      <div class="promo-tiles">
        ${P.task > 1 ? `<div class="promo-tile"><span aria-hidden="true">🧩</span><b>${xTxt(P.task)}</b><small>монет за каждое решённое задание</small></div>` : ''}
        ${P.exam > 1 ? `<div class="promo-tile hot"><span aria-hidden="true">📝</span><b>${xTxt(P.exam)}</b><small>монет за вариант ЕГЭ</small></div>` : ''}
      </div>
      <p class="promo-note">Решай и пиши варианты — бонус начисляется сразу. Монеты тратятся в магазине подарков 🎁</p>
      <div class="promo-acts"><button type="button" class="btn primary" id="tourGo">🧩 Решать задания</button>
        ${P.exam > 1 ? '<button type="button" class="btn" id="promoExam">📝 Написать вариант</button>' : ''}</div></div>`;
    $('#forecastModal').hidden = false;
    setTimeout(() => { const b = $('#tourGo'); if (b) b.focus(); }, 50);
  }
  /** Объявление при входе — раз в день на устройстве (на компьютере в классе — при каждом входе: там всё стирается). */
  const promoKey = () => `egeshka.promo.${student ? student.sid : ''}`;
  function promoAuto() {
    if (!PROMO || TEACHER) return false;
    try { if (localStorage.getItem(promoKey()) === dayKey(Date.now()) + PROMO.day) return false; } catch (e) { /* не страшно */ }
    promoMarkSeen();
    openPromo();
    return true;
  }
  /** Объявление сегодня уже показано (или акция была в историях). */
  function promoMarkSeen() {
    if (PROMO) try { localStorage.setItem(promoKey(), dayKey(Date.now()) + PROMO.day); } catch (e) { /* не страшно */ }
  }
  $('#promoBtn')?.addEventListener('click', openPromo);
  document.addEventListener('click', e => {
    if (e.target.closest('#promoOpen')) { openPromo(); return; }
    if (e.target.closest('#promoExam')) { closeForecast(); $('#examCard').click(); }
  });
  $('#coinCard')?.addEventListener('click', () => openGifts(undefined, undefined, 'shop'));
  $('#whoGifts')?.addEventListener('click', () => { setWhoMenu(false); openGifts(undefined, undefined, 'shop'); });
  /** Forbes — вкладка окна «Монеты» (и возврат к ней из профиля). */
  const openForbes = () => openGifts(undefined, undefined, 'forbes');
  document.addEventListener('click', e => {
    const to = e.target.closest('[data-gift-to]');
    if (to) { openGifts(to.dataset.giftTo, undefined, 'shop'); return; }
    if (!GF || !e.target.closest('#forecastBody .bx')) return;
    const b = e.target.closest(`[data-bx-tab], [data-bx-market-page], [data-bx-help], [data-bx-close], [data-bx-shop], [data-bx-mine], [data-bx-mk], [data-bx-to], [data-bx-buy],
      [data-bx-up], [data-bx-sell], [data-bx-selmode], [data-bx-selg], [data-bx-selall], [data-bx-sellsel], [data-bx-mkopen], [data-bx-list], [data-bx-unlist], [data-bx-mbuy], [data-bx-bid], [data-fb-tab], [data-bx-pick]`);
    if (gfSheet && !e.target.closest('.bx-sheet')) {      // нажал мимо шторки — закрыть (вкладка снизу и «?» — ещё и сработать)
      gfSheet = null;
      gfMkOpen = false;
      if (!b || (b.dataset.bxTab == null && b.dataset.bxHelp == null)) { renderGifts(); return; }
    }
    if (!b || b.disabled) return;
    const d = b.dataset;
    if (d.bxClose != null) { gfSheet = null; gfMkOpen = false; renderGifts(); return; }
    if (d.bxHelp != null) { gfSheet = { k: 'help' }; renderGifts(); return; }
    if (d.bxMarketPage) { turnMarketPage(b); return; }
    if (d.bxTab != null) {
      ++marketRequest;
      if (d.bxTab !== gfTab) selectMarketPage([], null);
      gfTab = d.bxTab;
      gfSheet = null;
      gfSel = null;
      if (gfTab === 'forbes') loadForbes();
      renderGifts();
      $('#forecastModal').scrollTop = 0;
      refreshGiftList();
      return;
    }
    if (d.fbTab) { fbTab = d.fbTab; renderGifts(); return; }
    if (d.bxShop) { gfSheet = { k: 'shop', id: d.bxShop }; gfFind = ''; renderGifts(); return; }
    if (d.bxMine) { gfSheet = { k: 'mine', id: +d.bxMine }; gfMkOpen = false; renderGifts(); return; }
    if (d.bxMk) { gfSheet = { k: 'mk', id: +d.bxMk }; renderGifts(); return; }
    if (d.bxTo != null) { gfTo = ''; renderGifts(); return; }
    if (d.bxPick) { gfTo = d.bxPick; gfFind = ''; renderGifts(); return; }
    if (d.bxMkopen != null) { gfMkOpen = !gfMkOpen; renderGifts(); if (gfMkOpen) { const i = $('#mkStart'); if (i) { i.focus(); i.select(); } } return; }
    if (d.bxBuy) { buyGift(d.bxBuy); return; }
    if (d.bxUp) { upgradeGift(+d.bxUp); return; }
    if (d.bxSell) { sellGift(+d.bxSell); return; }
    if (d.bxSelmode != null) { gfSel = d.bxSelmode === '1' ? new Set() : null; renderGifts(); return; }
    if (d.bxSelg) { const id = +d.bxSelg; if (gfSel.has(id)) gfSel.delete(id); else gfSel.add(id); renderGifts(); return; }
    if (d.bxSelall != null) {
      const free = GF.mine.filter(x => x.listed == null).map(x => x.id);
      gfSel = gfSel.size === free.length ? new Set() : new Set(free);
      renderGifts(); return;
    }
    if (d.bxSellsel != null) { sellSelected(); return; }
    if (d.bxList) { listGift(+d.bxList); return; }
    if (d.bxUnlist) { unlistGift(+d.bxUnlist); return; }
    if (d.bxMbuy) { marketBuy(+d.bxMbuy); return; }
    if (d.bxBid) { placeBid(+d.bxBid, !!d.own); }
  });
  window.addEventListener('resize', () => { if (gfSheet && GF && !$('#forecastModal').hidden) drawPrices(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.id === 'bxFind' && GF) {     // Enter — первый найденный
      const m = foundList(GF)[0];
      if (m) { e.preventDefault(); gfTo = String(m.sid); gfFind = ''; renderGifts(); }
      return;
    }
    if (e.key === 'Escape' && gfSheet && !$('#forecastModal').hidden && $('#forecastBody .bx')) { e.stopPropagation(); gfSheet = null; gfMkOpen = false; renderGifts(); }
  }, true);
  document.addEventListener('input', e => {
    if (e.target.id === 'bxFind' && GF) { gfFind = e.target.value; $('#bxFound').innerHTML = foundHtml(GF); return; }
    if (e.target.id === 'bxNote') { gfNote = e.target.value.slice(0, GF_NOTE_MAX); const n = $('#bxNoteN'); if (n) n.textContent = `${gfNote.length} / ${GF_NOTE_MAX}`; return; }
    if (!['mkStart', 'mkPrice', 'mkBnOn'].includes(e.target.id) || !GF) return;
    const start = $('#mkStart'), inp = $('#mkPrice'), toggle = $('#mkBnOn'), el = $('#mkGet');
    const g = GF.mine.find(x => x.id === (gfSheet || {}).id);
    if (!start || !inp || !toggle || !g) return;
    const opening = start.valueAsNumber;
    inp.disabled = !toggle.checked;
    inp.min = String(start.validity.valid ? opening : 1);
    if (e.target === start && start.validity.valid && inp.valueAsNumber < opening) inp.value = start.value;
    const active = inp.disabled ? start : inp;
    if (el) el.textContent = active.validity.valid ? mkGetTxt(active.valueAsNumber, g, toggle.checked) : `Укажи целую цену от ${num(active.min)} ₿`;
  });
