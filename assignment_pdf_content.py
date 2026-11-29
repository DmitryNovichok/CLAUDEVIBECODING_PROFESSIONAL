"""Student-facing conditions and registered bank assets for printable assignments."""
import html
from html.parser import HTMLParser
import posixpath
import re
from urllib.parse import quote, unquote, urlsplit
from xml.etree import ElementTree
import zipfile


MAX_IMAGE_BYTES = 8 * 1024 * 1024
IMAGES = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'}
DOCUMENTS = {'.txt', '.xlsx', '.xls', '.ods', '.csv', '.zip', '.rar', '.7z', '.docx', '.doc', '.odt',
             '.pdf', '.rtf', '.accdb', '.mdb', '.sqlite', '.db', '.json', '.xml', '.sql', '.py', '.pas'}
FILE_ROUTE = re.compile(r'/?files/([0-9a-f]{20})/([^/]+)\Z')
ANSWER_BLOCK = re.compile(r'(?:^|[-_\s])(?:answers?|solutions?|explanations?|spoiler|разбор|решени[ея]|ответы?)(?:$|[-_\s])', re.I)
ANSWER_WORD = r'(?:ответ(?:ы|ов|а)?|решени[еяй]|разбор|answers?|solutions?)'
ANSWER_FILE = re.compile(rf'(?:^|[\W_\d]){ANSWER_WORD}(?=$|[\W_\d])', re.I)
ANSWER_LABEL = re.compile(rf'^\s*(?:(?:показать|скачать|смотреть|посмотреть|правильн(?:ый|ые)|подробное)\s+)*'
                          rf'{ANSWER_WORD}(?=$|[\W_\d])', re.I)
VOID = set('area base br col embed hr img input link meta param source track wbr'.split())
BLOCKED = set('script style template iframe object embed form input textarea button select noscript '
              'video audio canvas details svg annotation annotation-xml'.split())
TEXT_TAGS = set('p div span strong b i em u s strike sub sup code pre kbd samp var mark small blockquote h1 h2 h3 '
                'h4 h5 h6 ol ul li dl dt dd table caption colgroup col thead tbody tfoot tr td th hr br figure figcaption'.split())
MATH_TAGS = set('math semantics mrow mi mn mo mtext mspace ms mfrac msqrt mroot mstyle merror mpadded mphantom '
                'mfenced menclose msub msup msubsup mmultiscripts mprescripts none munder mover munderover '
                'mtable mtr mtd mlabeledtr'.split())
MATH_ATTRS = set('display displaystyle mathvariant stretchy fence separator accent accentunder linethickness '
                 'notation open close separators rowspan columnspan columnalign rowalign'.split())
STYLE = {
    'text-align': {'center', 'left', 'right', 'justify'},
    'text-decoration': {'overline', 'underline', 'line-through'},
    'text-decoration-line': {'overline', 'underline', 'line-through'},
    'font-weight': {'bold', '600', '700'}, 'font-style': {'italic'},
    'vertical-align': {'sub', 'super', 'middle', 'top', 'bottom'},
    'white-space': {'pre', 'pre-wrap', 'nowrap'},
}


def _origin(url):
    try:
        u = urlsplit(url)
        if u.scheme not in ('http', 'https') or not u.hostname or u.username is not None or u.password is not None:
            return None
        return u.scheme, u.hostname, u.port or (443 if u.scheme == 'https' else 80)
    except ValueError:
        return None


def _registered(href, bank, site_origin=''):
    """Resolve ONLY the opaque public handle. The URL filename never chooses a disk path."""
    if not isinstance(href, str) or re.search(r'[\x00-\x20\\\x7f]', href):
        return None
    try:
        u = urlsplit(href)
    except ValueError:
        return None
    if u.scheme or u.netloc:
        if not _origin(href) or _origin(href) != _origin(site_origin):
            return None
    if u.query or u.fragment:
        return None
    m = FILE_ROUTE.fullmatch(u.path)
    if not m:
        return None
    token, name = m.group(1), unquote(m.group(2))
    target = bank.files.get(token)
    if (not target or name in ('.', '..') or re.search(r'[/\\\x00-\x1f\x7f]', name)):
        return None
    return f'files/{token}/{quote(name, safe="")}', name, target


def _suffix(name):
    return posixpath.splitext(name)[-1].lower()


def _asset_filename(target):
    return posixpath.basename(target[1] or unquote(urlsplit(target[0]).path))


def _answer_asset(entry):
    _, name, target = entry
    # A public name such as file.png can stand for either a disk file or a ZIP member.
    return any(ANSWER_FILE.search(unquote(str(value))) for value in (name, *target[:2]) if value)


def _download(href, bank, site_origin):
    entry = _registered(href, bank, site_origin)
    if not entry or not _origin(site_origin):
        return None
    path, name, target = entry
    original_name = _asset_filename(target)
    ext = '.txt' if len(target) > 2 else _suffix(original_name)
    if ext not in DOCUMENTS or _suffix(name) != ext or _answer_asset(entry):
        return None
    origin = urlsplit(site_origin)
    return f'{origin.scheme}://{origin.netloc}/{path}'


def public_attachments(items, bank, site_origin):
    result, seen = [], set()
    for item in items or ():
        if not isinstance(item, dict) or item.get('hidden'):
            continue
        markers = ' '.join(str(item.get(k) or '') for k in ('kind', 'role', 'type'))
        if ANSWER_BLOCK.search(markers):
            continue
        href = _download(item.get('href'), bank, site_origin)
        name = str(item.get('name') or '') or (unquote(href.rsplit('/', 1)[-1]) if href else '')
        if href and href not in seen and not ANSWER_FILE.search(name):
            result.append({'name': name, 'href': href})
            seen.add(href)
    return result


def _attrs(attrs):
    return ''.join(f' {k}="{html.escape(str(v), quote=True)}"' for k, v in attrs.items())


def safe_style(a):
    declarations = [p.split(':', 1) for p in a.get('style', '').lower().split(';') if ':' in p]
    return ';'.join(f'{k}:{v}' for key, val in declarations
                    if (v := val.strip()) in STYLE.get(k := key.strip(), ()))


def _mathml(source):
    """MathJax 2 stores the original MathML alongside multiple visual/accessibility copies."""
    if len(source) > 100_000 or '<!' in source:
        return ''
    try:
        root = ElementTree.fromstring(source)
    except (ValueError, ElementTree.ParseError):
        return ''
    def serialize(node, depth=0):
        name = node.tag.rsplit('}', 1)[-1]
        if name not in MATH_TAGS or depth > 80:
            return ''
        attrs = {k: v for k, v in node.attrib.items() if k in MATH_ATTRS}
        children = ''.join(serialize(child, depth + 1) + html.escape(child.tail or '') for child in node)
        return f'<{name}{_attrs(attrs)}>{html.escape(node.text or "")}{children}</{name}>'
    return serialize(root) if root.tag.rsplit('}', 1)[-1] == 'math' else ''


class _Condition(HTMLParser):
    def __init__(self, bank, site_origin):
        super().__init__(convert_charrefs=True)
        self.bank, self.origin = bank, site_origin
        self.stack, self.out = [], []

    def handle_starttag(self, tag, attrs):
        a = {k: v or '' for k, v in attrs}
        markers = ' '.join(a.get(k, '') for k in ('class', 'id', 'data-role', 'data-kind'))
        css = re.sub(r'\s+', '', a.get('style', '').lower())
        hidden = (self.stack and self.stack[-1][2] or tag in BLOCKED or 'hidden' in a or 'inert' in a
                  or 'data-answer' in a or 'data-solution' in a or ANSWER_BLOCK.search(markers)
                  or a.get('aria-hidden', '').lower() == 'true' or 'display:none' in css or 'visibility:hidden' in css)
        start = len(self.out)
        if tag in ('a', 'img') and not hidden:
            ref = a.get('src' if tag == 'img' else 'href', '')
            entry = _registered(ref, self.bank, self.origin)
            hidden = (ANSWER_FILE.search(unquote(ref)) or entry and _answer_asset(entry)
                      or any(ANSWER_LABEL.match(a.get(k, '')) for k in ('alt', 'title', 'aria-label')))
        end = ''
        if not hidden:
            if 'data-math' in a:
                tex = a['data-math']
                self.out.append(f'<span{_attrs({"data-math": tex})}>{html.escape(tex)}</span>')
                hidden = True
            elif a.get('data-mathml') and (mathml := _mathml(a['data-mathml'])):
                self.out.append(mathml)
                hidden = True
            elif tag == 'img':
                alt = a.get('alt', '')
                if entry and len(entry[2]) == 2 and _suffix(_asset_filename(entry[2])) in IMAGES | {''}:
                    self.out.append(f'<img{_attrs({"src": entry[0], "alt": alt})}>')
                else:
                    self.out.append(html.escape(alt or '[Иллюстрация недоступна]'))
            elif tag == 'a':
                href = _download(a.get('href'), self.bank, self.origin)
                if href:
                    self.out.append(f'<a{_attrs({"href": href})}>')
                    end = '</a>'
            elif tag in TEXT_TAGS | MATH_TAGS:
                allowed = {}
                if tag in MATH_TAGS:
                    allowed = {k: v for k, v in a.items() if k in MATH_ATTRS}
                elif style := safe_style(a):
                    allowed['style'] = style
                if tag in ('td', 'th', 'col', 'colgroup'):
                    for field in ('rowspan', 'colspan', 'span'):
                        if re.fullmatch(r'[1-9][0-9]{0,2}', a.get(field, '')):
                            allowed[field] = a[field]
                if tag == 'ol' and re.fullmatch(r'-?[0-9]{1,5}', a.get('start', '')):
                    allowed['start'] = a['start']
                self.out.append(f'<{tag}{_attrs(allowed)}>')
                if tag not in VOID:
                    end = f'</{tag}>'
        if tag not in VOID:
            self.stack.append((tag, end, bool(hidden), start))

    def end_element(self):
        tag, end, hidden, start = self.stack.pop()
        if tag == 'a' and not hidden:
            # Remove answer links even if the bank anonymized the URL, and do not leave
            # a source URL as autolinkable text when the original anchor was discarded.
            label = html.unescape(re.sub(r'<[^>]*>', '', ''.join(self.out[start:]))).strip()
            if ANSWER_LABEL.match(label) or not end and re.match(r'https?://\S+\Z', label, re.I):
                del self.out[start:]
                return
        self.out.append(end)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                if self.stack[-1][2] and not self.stack[i][2]:
                    return
                while len(self.stack) > i:
                    self.end_element()
                break

    def handle_data(self, text):
        if not self.stack or not self.stack[-1][2]:
            self.out.append(html.escape(text))


def clean_condition(source, bank, site_origin):
    p = _Condition(bank, site_origin)
    p.feed(source or '')
    p.close()
    while p.stack:
        p.end_element()
    return ''.join(p.out)


def _static_svg(body):
    # Return a newly serialized static drawing, with no processing instructions, foreign
    # elements, CSS stylesheets, events or network/file references from the original XML.
    if len(body) > 2 * 1024 * 1024:
        return None
    try:
        source = body.decode('utf-8-sig')
        if re.search(r'<!\s*(?:DOCTYPE|ENTITY)', source, re.I):
            return None
        root = ElementTree.fromstring(source)
    except (UnicodeError, ElementTree.ParseError):
        return None
    ns = '{http://www.w3.org/2000/svg}'
    if root.tag not in (ns + 'svg', 'svg'):
        return None
    tags = set('svg g defs symbol use title desc path rect line circle ellipse polyline polygon text tspan '
               'clipPath marker linearGradient radialGradient stop pattern'.split())
    attrs = set('id x y x1 y1 x2 y2 cx cy r rx ry fx fy width height viewBox preserveAspectRatio d points '
                'fill fill-rule fill-opacity stroke stroke-width stroke-dasharray stroke-linecap stroke-linejoin '
                'stroke-opacity opacity transform clip-path marker-start marker-mid marker-end markerWidth markerHeight '
                'refX refY orient offset stop-color stop-opacity gradientUnits gradientTransform patternUnits '
                'patternTransform font-size font-family font-weight font-style text-anchor dx dy'.split())
    def drawing(node, depth):
        tag = node.tag.removeprefix(ns)
        if depth > 64 or tag not in tags:
            return ''
        kept = {}
        values = dict(node.attrib)
        style = values.pop('style', '')
        for declaration in style.split(';'):
            key, sep, value = declaration.partition(':')
            if sep and key.strip() in attrs:
                values[key.strip()] = value.strip()
        for key, val in values.items():
            if key in ('href', '{http://www.w3.org/1999/xlink}href') and re.fullmatch(r'#[\w.-]+', val):
                kept['href'] = val
            elif key in attrs and (re.fullmatch(r'[\w\s.,#%+();-]+', val)
                                   and ('url' not in val.lower() or re.fullmatch(r'url\(#[\w.-]+\)', val))):
                kept[key] = val
        if depth == 0:
            kept['xmlns'] = ns[1:-1]
        content = ''.join(drawing(child, depth + 1) + html.escape(child.tail or '') for child in node)
        return f'<{tag}{_attrs(kept)}>{html.escape(node.text or "")}{content}</{tag}>'
    return drawing(root, 0).encode()


def _image_bytes(body):
    if body.startswith(b'\x89PNG\r\n\x1a\n') or body.startswith((b'GIF87a', b'GIF89a', b'\xff\xd8\xff')):
        return body
    if body.startswith(b'RIFF') and body[8:12] == b'WEBP':
        return body
    if body.lstrip(b'\xef\xbb\xbf \r\t\n').startswith(b'<'):
        return _static_svg(body)
    return None


def image_loader(bank):
    def load(src):
        entry = _registered(src, bank)
        if not entry or _answer_asset(entry):
            return None
        target = entry[2]
        if len(target) != 2 or _suffix(_asset_filename(target)) not in IMAGES | {''}:
            return None
        href, member = target
        path = bank.ref_path(href)
        if not path:
            return None
        try:
            if member is None:
                if not path.is_file() or path.stat().st_size > MAX_IMAGE_BYTES:
                    return None
                with path.open('rb') as f:
                    data = f.read(MAX_IMAGE_BYTES + 1)
            else:
                with zipfile.ZipFile(path) as z:
                    info = z.getinfo(member)
                    if info.is_dir() or info.file_size > MAX_IMAGE_BYTES:
                        return None
                    with z.open(info) as f:
                        data = f.read(MAX_IMAGE_BYTES + 1)
        except (OSError, KeyError, ValueError, RuntimeError, zipfile.BadZipFile):
            return None
        return _image_bytes(data) if len(data) <= MAX_IMAGE_BYTES else None
    return load
