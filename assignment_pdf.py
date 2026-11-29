"""Offline A4 handouts made from the teacher's answer-free question model."""
import base64
from functools import lru_cache
from html import escape
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import secrets
import threading
from urllib.parse import urlsplit

from assignment_pdf_content import FILE_ROUTE, MATH_ATTRS, MATH_TAGS, TEXT_TAGS, safe_style
from pdf_chromium import PdfRenderError, print_document


_ROOT = Path(__file__).resolve().parent
_PRINT_SLOT = threading.BoundedSemaphore(1)
_MIB = 1024 ** 2
_TAGS = TEXT_TAGS | MATH_TAGS | {"a"}
_VOID = {"br", "hr", "col"}
_MISSING = "Иллюстрация недоступна"
_CSS = """
@page { size: A4; margin: 18mm 16mm 19mm; }
* { box-sizing:border-box; }
html { color:#17202e; font:11pt/1.48 Nunito, sans-serif; -webkit-print-color-adjust:exact; }
body { margin:0; } main { width:178mm; max-width:100%; }
.watermark { position:fixed; top:44%; right:10%; transform:rotate(-24deg);
  color:rgba(70,91,108,.13); font-size:52pt; font-weight:800; letter-spacing:.025em; pointer-events:none; z-index:2; }
.variant + .variant { break-before:page; }
header { border-bottom:1.25pt solid #42566b; padding-bottom:3mm; margin-bottom:7mm; break-after:avoid; }
header p { font-size:10pt; margin:0 0 1mm; color:#455771; }
h1 { font:800 19pt/1.16 Nunito,sans-serif; margin:0; overflow-wrap:anywhere; }
.question + .question { margin-top:7mm; }
h2 { color:#263b55; font-size:13pt; margin:0 0 2mm; break-after:avoid; }
.content { overflow-wrap:anywhere; }
.content > :first-child { margin-top:0; } .content > :last-child { margin-bottom:0; }
.content p { margin:0 0 2mm; orphans:2; widows:2; }
.content h1,.content h2,.content h3,.content h4,.content h5,.content h6 { font-size:12pt; break-after:avoid; }
.content ol,.content ul { padding-inline-start:7mm; }
.content pre,.content code,.content samp { font-family:monospace; font-size:9pt; }
.content pre { white-space:pre-wrap; overflow-wrap:anywhere; }
.content img { max-width:100%; max-height:205mm; object-fit:contain; vertical-align:middle; }
.content figure { margin:2mm 0; } .content figcaption { font-size:9pt; }
.content table { max-width:100%; border-collapse:collapse; font-size:10pt; }
.content td,.content th { border:.6pt solid #8a96a3; vertical-align:top; padding:1mm 2mm; }
.content tr { break-inside:avoid; } .content th { background:#edf1f4; }
.content thead { display:table-header-group; } .content .katex { font-size:1.06em; }
.missing { display:inline-block; border:.7pt dashed #8a96a3; padding:2mm; font-size:9pt; }
.files { font-size:9pt; margin:2mm 0 0; color:#465365; } .files a { color:#274b65; }
"""

# User HTML is never interpreted as script. The only executable script and styles
# in the document come from this repository. Math is rendered with KaTeX trust:false.
_READY = r"""
window.pdfReady = (async function () {
  for (const el of document.querySelectorAll('.content [data-math]')) {
    katex.render(el.getAttribute('data-math'), el, {throwOnError:false, trust:false, maxSize:30});
  }
  const options = {trust:false, maxSize:30, throwOnError:false, delimiters:[
    {left:'$$',right:'$$',display:true}, {left:'\\[',right:'\\]',display:true}, {left:'\\(',right:'\\)',display:false}
  ]};
  for (const el of document.querySelectorAll('.content')) renderMathInElement(el, options);
  await Promise.all(Array.from(document.images, async function (img) {
    img.src = imageSources[Number(img.dataset.image)];
    try { await img.decode(); }
    catch (_) {
      const warning = document.createElement('span'); warning.className = 'missing';
      warning.textContent = 'Иллюстрация недоступна' + (img.alt ? ' · ' + img.alt : '');
      img.replaceWith(warning);
    }
  }));
  document.body.getBoundingClientRect();
  await document.fonts.ready;
  for (const el of document.querySelectorAll('.content table, .content .katex')) {
    const available = el.closest('.content').clientWidth, width = el.getBoundingClientRect().width;
    if (width > available && available > 0) el.style.zoom = String(available / width);
  }
  return true;
})();
"""


def _uri(mime, data):
    return "data:" + mime + ";base64," + base64.b64encode(data).decode("ascii")


@lru_cache(maxsize=1)
def _assets():
    katex = _ROOT / "vendor/katex"
    fonts = _ROOT / "vendor/fonts"
    math_css = (katex / "katex.min.css").read_text(encoding="utf-8")
    # The local distribution ships woff2. Eliminate all external and fallback URLs.
    math_css = re.sub(r'src:url\((fonts/[\w-]+\.woff2)\)[^}]*',
                      lambda m: 'src:url(' + _uri("font/woff2", (katex / m[1]).read_bytes()) + ') format("woff2")', math_css)
    text_css = re.sub(r'url\(([\w-]+\.woff2)\)', lambda m: 'url(' + _uri("font/woff2", (fonts / m[1]).read_bytes()) + ')',
                      (fonts / "fonts.css").read_text(encoding="utf-8"))
    js = (katex / "katex.min.js").read_text(encoding="utf-8") + "\n;" + (katex / "contrib/auto-render.min.js").read_text(encoding="utf-8")
    return text_css + math_css + _CSS, js


def _image_type(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    if re.search(rb'<svg(?:\s|>)', data[:4096], re.IGNORECASE):
        return "image/svg+xml"
    return None


class _Images:
    def __init__(self, load):
        self.load = load
        self.by_src = {}
        self.sources = []
        self.size = 0

    def index(self, src):
        if src not in self.by_src:
            index = None
            if FILE_ROUTE.fullmatch(src):
                data = self.load(src)
                if data:
                    if len(data) > 8 * _MIB or self.size + len(data) > 24 * _MIB:
                        raise PdfRenderError("Иллюстрации слишком велики для одного PDF. Разделите подборку на части.", 413)
                    mime = _image_type(data)
                    if mime:
                        index = len(self.sources)
                        self.sources.append(_uri(mime, data))
                        self.size += len(data)
            self.by_src[src] = index
        return self.by_src[src]


class _Question(HTMLParser):
    def __init__(self, images):
        super().__init__()
        self.parts = []
        self.images = images

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "img":
            alt = escape(attrs.get("alt") or "", quote=True)
            index = self.images.index(attrs.get("src") or "")
            self.parts.append(f'<img data-image="{index}" alt="{alt}">' if index is not None else
                              f'<span class="missing">{_MISSING}{" · " + alt if alt else ""}</span>')
        elif tag in _TAGS:
            allowed = ""
            for key in ("colspan", "rowspan", "start", "span"):
                value = attrs.get(key) or ""
                if re.fullmatch(r"-?[0-9]{1,4}", value):
                    allowed += f' {key}="{value}"'
            if tag == "a" and _file_link(attrs.get("href") or ""):
                allowed += ' href="' + escape(attrs["href"], quote=True) + '"'
            if tag in MATH_TAGS:
                for key, value in attrs.items():
                    if key in MATH_ATTRS and value is not None and key != 'rowspan':
                        allowed += f' {key}="{escape(value, quote=True)}"'
            elif attrs.get("style"):
                allowed += ' style="' + escape(safe_style(attrs), quote=True) + '"'
            if tag == "span" and "data-math" in attrs:
                allowed += ' data-math="' + escape(attrs["data-math"] or "", quote=True) + '"'
            self.parts.append("<" + tag + allowed + ">")

    def handle_endtag(self, tag):
        if tag in _TAGS and tag not in _VOID:
            self.parts.append("</" + tag + ">")

    def handle_data(self, data):
        self.parts.append(escape(data, quote=False))


def _file_link(url):
    # The model resolves the handle and checks the canonical site origin. Reject other URL shapes.
    try:
        dest = urlsplit(url)
        return (dest.scheme in ("http", "https") and dest.hostname and dest.username is None and
                dest.password is None and not dest.query and not dest.fragment and FILE_ROUTE.fullmatch(dest.path))
    except ValueError:
        return False


def _attachments(items):
    labels = []
    for file in items:
        name = escape(str(file["name"]))
        url = str(file.get("href") or "")
        if _file_link(url):
            name = f'<a href="{escape(url, quote=True)}">{name}</a>'
        labels.append(name)
    return '<p class="files">Файлы к заданию · ' + ', '.join(labels) + '</p>' if labels else ''


def _document(title, variants, image_loader):
    images = _Images(image_loader)
    title = escape(title)
    body = []
    total = 0
    for i, tasks in enumerate(variants, 1):
        body.append(f'<section class="variant"><header><p>Вариант {i}</p><h1>{title}</h1></header>')
        for task in tasks:
            total += len(task["html"])
            if total > 4 * _MIB:
                raise PdfRenderError("В подборке слишком много текста для одного PDF. Разделите её на части.", 413)
            question = _Question(images)
            question.feed(task["html"])
            question.close()
            n = escape(str(task["n"]))
            body.append(f'<section class="question"><h2>Задание №{n}</h2><div class="content">'
                        + ''.join(question.parts) + '</div>' + _attachments(task.get("attachments", [])) + '</section>')
        body.append('</section>')
    css, js = _assets()
    nonce = secrets.token_urlsafe(24)
    policy = (f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; img-src data:; "
              "font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'")
    return ('<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'
            + policy + '"><title>' + title + '</title><style>' + css
            + '</style><body><div class="watermark" aria-hidden="true">Егэшка</div><main>' + ''.join(body)
            + '</main><script nonce="' + nonce + '">' + js + '\n;const imageSources=' + json.dumps(images.sources)
            + ';\n' + _READY + '</script></body></html>')


def render_pdf(title, variants, image_loader):
    """Return PDF bytes, without querying or modifying the source selection."""
    if not _PRINT_SLOT.acquire(blocking=False):
        raise PdfRenderError("Сейчас готовится другой PDF. Попробуйте скачать подборку через минуту.")
    try:
        return print_document(_document(title, variants, image_loader))
    except OSError as error:
        raise PdfRenderError("Не удалось открыть ресурсы для печати. Сообщите администратору.") from error
    finally:
        _PRINT_SLOT.release()
