"""Build games and restore verified №19–21 links in older bank snapshots."""
import html as H
import json
from functools import lru_cache
from pathlib import Path
import re

from game_links import clean_game_links


SEP = '<hr class="subtask-sep">'


def plain_key(h):
    txt = H.unescape(re.sub(r"<[^>]+>", " ", h or "")).lower().replace("ё", "е")
    return re.sub(r"[^0-9a-zа-я]+", "", txt)


def linked_base_text(h):
    """Текст подставленного условия №19 в задании 20/21 из OpenFIPI."""
    if not h.lstrip().startswith('<div class="linked-task">') or SEP not in h:
        return None
    base = h.split(SEP, 1)[0]
    base = re.sub(r"<p><b>Задание 19 \(условие игры\)</b></p>", "", base, count=1)
    return plain_key(base)


QWORDS = re.compile(r"Будем говорить|Известно|Укажите|Найдите|Определите|Для игры|Выясните|Сколько|Какое|Каком|Какой|Каким|"
                    r"Необходимо|Требуется|Назовите|Запишите|Найти|Определить", re.I)
BLOCK_RE = re.compile(r"<(p|ul|ol|pre|table|blockquote)\b[^>]*>.*?</\1>", re.S | re.I)


def desc_key(h):
    """Описание игры — текст до первого вопроса («Известно…», «Найдите…», «Будем говорить…»)."""
    plain = H.unescape(re.sub(r"<[^>]+>", " ", h or ""))
    k = plain_key(QWORDS.split(plain, maxsplit=1)[0])
    return k if len(k) >= 60 else None


def strip_shared(first_html, h):
    """Убрать из текста части начальные абзацы, которые уже есть в первой части (общее условие игры).
    Абзацы могут быть разбиты по-разному, поэтому проверяем, что текст абзаца входит в текст первой части."""
    first_plain = plain_key(first_html)
    blocks = [b.group(0) for b in BLOCK_RE.finditer(h)]
    k = 0
    while k < len(blocks):
        pk = plain_key(blocks[k])
        if pk and not (len(pk) >= 15 and pk in first_plain):
            break
        k += 1
    if 0 < k < len(blocks):
        return "".join(blocks[k:])
    return h


def make_game(bank, parts):
    """Собрать задание «19–21» из частей (1–3 штуки)."""
    seen, uniq = set(), []
    for p in sorted(parts, key=lambda t: t["n"]):
        if p["n"] in seen:
            continue
        seen.add(p["n"])
        uniq.append(p)
    parts = uniq
    first = parts[0]
    htmls = [p["html"] for p in parts]
    if len(parts) == 1:
        html = first["html"]
    elif all(plain_key(h) == plain_key(htmls[0]) for h in htmls):
        html = first["html"]                      # банк ЕГЭ: одно условие на все три вопроса
    else:
        common, qs = None, []
        for p in parts:
            h = p["html"]
            if h.lstrip().startswith('<div class="linked-task">') and SEP in h:
                base, q = h.split(SEP, 1)
                if common is None and not any(x["n"] == 19 for x in parts):
                    common = base                 # №19 нет — условие игры берём из подстановки
            elif SEP in h:
                c, q = h.split(SEP, 1)            # КомпЕГЭ: общее условие + подвопрос
                common = common if common is not None else c
                q = re.sub(r'^\s*<div class="subtask">(.*)</div>\s*$', r"\1", q, flags=re.S)
            else:
                q = h if not qs else strip_shared(parts[0]["html"], h)   # без повтора условия игры
            qs.append((p["n"], q))
        html = (common or "") + "".join(f'<h3 class="gq-title">Задание {n}</h3>{q}' for n, q in qs)
    raw = first["id"].split(":", 1)[1].split("#")[0]
    g = {"id": f"{bank}:game:{raw}", "n": 19, "bank": bank, "html": html, "parts": []}
    for p in parts:
        part = {"id": p["id"], "n": p["n"], "ans": p["ans"]}
        if p.get("sol"):
            part["sol"] = p["sol"]
        g["parts"].append(part)
    for k in ("topic", "lv", "src", "link", "video", "y", "dt", "fmt"):
        v = next((p[k] for p in parts if p.get(k)), None)
        if v:
            g[k] = v
    ds = [p["d"] for p in parts if p.get("d")]
    if ds:
        g["d"] = max(ds)
    att, hrefs = [], set()
    for p in parts:
        for a in p.get("att") or []:
            if a["href"] not in hrefs:
                hrefs.add(a["href"])
                att.append(a)
    if att:
        g["att"] = att
    return g


# Each tuple is the original set of questions in one issued card. Multiple
# cards on the same line have identical game rules. Keep these sets even after
# a rebuild, so an assignment keeps exactly the questions on which it was graded.
ORIGINAL_CARDS = {
    "ege_bank": [
        [("3a61a487a02a9895", "e1a5ca88c55b20fc"), ("d07eb75b9af0ca26",)],
        [("5c49f624e9287f67", "9af865ae01cb1ae9"), ("304ee6dc08a05a72",)],
        [("d58a3eb116725a8f",), ("24869948584cb863",), ("9b8a24c5f00026fd",)],
    ],
    "openfipi_bank": [
        [("401329", "37A9DA"), ("C841AB",)],
        [("0A61A4", "471BD2")],
        [("2C24A7",)], [("4B9187",)], [("5c7A99",)], [("A347B2",)], [("B3864F",)],
    ],
}


@lru_cache(maxsize=1)
def verified_games():
    extras = json.loads((Path(__file__).parent / "data/game_parts.json").read_text(encoding="utf-8"))
    games = {}
    for bank, groups in ORIGINAL_CARDS.items():
        for cards in groups:
            parent = f"{bank}:{cards[0][0]}"
            old = {f"{bank}:game:{card[0]}": [f"{bank}:{p}" for p in card] for card in cards}
            missing = {p["id"]: p for p in extras if p["grp"] == parent}
            games[parent] = old, missing
    return games


def verified_parents():
    parents = {}
    for parent, (cards, missing) in verified_games().items():
        for ids in [*cards.values(), missing]:
            parents.update(dict.fromkeys(ids, parent))
    return parents


def original_questions(game):
    """Unpack old HTML from make_game, including one-question cards without a heading."""
    blocks = re.split(r'<h3 class="gq-title">Задание (19|20|21)</h3>', game["html"])
    questions = dict(zip(blocks[1::2], blocks[2::2]))
    for part in game["parts"]:
        yield dict(part, html=questions.get(str(part["n"]), game["html"]))


def restore_games(tasks):
    """Return current cards and legacy grading scopes. Part IDs stay stable."""
    sources = {}
    for t in tasks:
        if not t.get("parts"):
            continue
        if t.get("bank") == "openfipi_bank":
            t["html"] = clean_game_links(t["html"])
        for p in t["parts"]:
            sources[p["id"]] = t

    # Independent and restored mini-banks need no FIPI supplement.
    if not any(f"{bank}:{cards[0][0]}" in sources
               for bank, groups in ORIGINAL_CARDS.items() for cards in groups):
        return tasks, {}

    replacements, absorbed, legacy = {}, set(), {}
    for parent, (cards, missing) in verified_games().items():
        base = sources.get(parent)
        if not base:
            continue
        ids = {i for group in cards.values() for i in group} | missing.keys()
        originals = {sources[i]["id"]: sources[i] for i in ids if i in sources}
        # Prefer the source over a supplemental question on a newer import.
        available = dict(missing)
        for game in originals.values():
            available.update((p["id"], p) for p in original_questions(game))
        if set(available) < ids:
            # A partial export cannot be repaired by guessing; group_games
            # reports and skips incomplete cards on rebuild.
            continue
        if set(available) != ids or sorted(p["n"] for p in available.values()) != [19, 20, 21]:
            raise ValueError(f"Состав игры {parent} изменился — проверьте привязку вопросов")
        complete = dict(base)
        if len(base["parts"]) != 3:
            joined = make_game(base["bank"], list(available.values()))
            complete.update(html=joined["html"], parts=joined["parts"])
        # A fresh assignment references the whole game. Old IDs remain addressable
        # for previously issued work, but are absent from the training catalogue.
        complete["id"] = next(iter(cards)) + ":trio"
        replacements[base["id"]] = complete
        absorbed.update(originals.keys() - {base["id"]})
        legacy[complete["id"]] = cards
    return [replacements.get(t["id"], t) for t in tasks if t["id"] not in absorbed], legacy
