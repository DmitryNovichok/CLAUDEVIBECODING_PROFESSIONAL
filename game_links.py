"""Navigation links between FIPI questions about a shared game."""
import html as H
import re

TASK_HREF = re.compile(
    r"""\shref\s*=\s*["'](?:(?:https?:)?//[^/"']+/|/)?task/([^/"'?#\s]+)/?(?:[?#][^"']*)?["']""", re.I)
GAME_ANCHOR = re.compile(
    r"(?:(?P<label>Задание(?:\s|&nbsp;)*№?(?:\s|&nbsp;)*(?:19|20|21))(?:\s|&nbsp;|:)*)?"
    r"<a\b(?P<attrs>[^>]*)>(?P<body>.*?)</a\s*>", re.I | re.S)
GAME_NUMBER = re.compile(r"(?:Задание\s*)?№?\s*(19|20|21)", re.I)


def game_link(m):
    href = TASK_HREF.search(m["attrs"])
    if not href:
        return None
    # Обе формы встречаются в банке: «Задание 19 <a>URL</a>» и «<a>Задание 19</a>».
    label = H.unescape(re.sub(r"<[^>]+>", "", m["label"] or m["body"])).strip()
    number = GAME_NUMBER.fullmatch(label)
    return int(number[1]) if number else None, H.unescape(href[1])


def game_links(h):
    for m in GAME_ANCHOR.finditer(h):
        link = game_link(m)
        if link:
            yield link


def clean_game_links(h):
    """Убрать навигацию «Задание 19/20/21», сохранив ссылки внутри самого условия."""
    def clean(m):
        link = game_link(m)
        if not link or not link[0]:
            return m[0]
        # Ссылка вида «в задании <a>19</a>» — часть предложения.
        if not m["label"] and not re.search(r"Задание|№", m["body"], re.I):
            return m["body"]
        return ""

    cleaned = GAME_ANCHOR.sub(clean, h)
    if cleaned != h:
        cleaned = re.sub(r"<p\b[^>]*>(?:\s|&nbsp;)*</p\s*>", "", cleaned, flags=re.I)
    return cleaned
