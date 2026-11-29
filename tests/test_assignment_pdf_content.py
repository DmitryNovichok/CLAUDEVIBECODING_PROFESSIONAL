"""Only public, registered bank resources are available to a printable condition."""
import base64
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from assignment_pdf_content import clean_condition, image_loader, public_attachments

ORIGIN = 'https://school.example'
TOKENS = [str(i) * 20 for i in range(1, 8)]
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlSAAAAAASUVORK5CYII=')


class Bank:
    def __init__(self, root):
        self.root = root
        self.files = {TOKENS[0]: ('media/orig', None), TOKENS[1]: ('media/input.xlsx', None),
                      TOKENS[2]: ('media/files.zip', 'table/график.gif'),
                      TOKENS[3]: ('media/input.xlsx', None, '.xlsx'), TOKENS[4]: ('media/answer.txt', None),
                      TOKENS[5]: ('media/svg.svg', None), TOKENS[6]: ('media/untrusted.png', None)}
        self.read = []

    def ref_path(self, path):
        self.read.append(path)
        assert path.startswith('media/')
        return self.root / path[6:]


class AssignmentPdfContentTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.bank = Bank(self.root)

    def test_public_condition_keeps_question_contents_and_math_once(self):
        source = ('<article>Найдите число. Ответ: <u>___</u><table><tr><td colspan="2" rowspan="3">'
                  'H<sub>2</sub>O</td><td style="text-decoration:overline">X</td></tr></table>'
                  '<span data-math="x^2"><span>дублирующая формула</span></span>'
                  '<span data-mathml="&lt;math&gt;&lt;mfrac&gt;&lt;mi&gt;a&lt;/mi&gt;&lt;mn&gt;2&lt;/mn&gt;&lt;/mfrac&gt;'
                  '&lt;annotation&gt;секрет&lt;/annotation&gt;&lt;/math&gt;">дублирующая формула</span>'
                  '<p hidden>секрет</p><div class="task-solution">секрет</div><script>секрет</script>'
                  '<a href="https://outside.example/">текст условия</a></article>')
        result = clean_condition(source, self.bank, ORIGIN)
        for piece in ('Ответ: <u>___</u>', 'colspan="2"', 'rowspan="3"', 'H<sub>2</sub>O', 'text-decoration:overline',
                      'data-math="x^2"', '<mfrac><mi>a</mi><mn>2</mn></mfrac>', 'текст условия'):
            self.assertIn(piece, result)
        for piece in ('секрет', 'дублирующая', 'outside.', '<script'):
            self.assertNotIn(piece, result)

    def test_only_registered_first_party_links_and_images(self):
        file = f'files/{TOKENS[1]}/26.xlsx'
        img = f'files/{TOKENS[0]}/file'
        condition = ''.join([f'<img src="/{img}" alt="Карта">', f'<a href="{ORIGIN}/{file}">Скачать</a>',
                             f'<img src="//bad.example/{img}">', '<img src="/etc/passwd">',
                             f'<a href="/{img}?anything">Схема</a>'])
        result = clean_condition(condition, self.bank, ORIGIN)
        self.assertEqual(result.count('<img'), 1)
        self.assertIn(f'src="{img}"', result)
        self.assertEqual(result.count('<a '), 1)
        self.assertIn(f'href="{ORIGIN}/{file}"', result)
        cases = [file, '/' + file, f'HTTPS://school.example/{file}', f'https://bad.example/{file}',
                 f'//bad.example/{file}', f'files/{TOKENS[1]}/..%2F26.xlsx', 'javascript:noop',
                 f'files/{TOKENS[4]}/27.txt', f'files/{TOKENS[0]}/26.xlsx', f"/files/{'0'*20}/26.txt"]
        result = public_attachments([{'name': 'Таблица', 'href': value, 'answer': 'секрет'} for value in cases] +
                                    [{'name': '9.txt', 'href': f'files/{TOKENS[3]}/9.txt'}], self.bank, ORIGIN)
        self.assertEqual(result, [{'name': 'Таблица', 'href': f'{ORIGIN}/{file}'},
                                  {'name': '9.txt', 'href': f'{ORIGIN}/files/{TOKENS[3]}/9.txt'}])

    def test_images_are_read_without_filename_trust_from_media_or_registered_zip_member(self):
        (self.root / 'orig').write_bytes(PNG)
        (self.root / 'untrusted.png').write_bytes(b'not an image')
        GIF = b'GIF89a' + bytes(40)
        with zipfile.ZipFile(self.root / 'files.zip', 'w') as z:
            z.writestr('table/график.gif', GIF)
        load = image_loader(self.bank)
        self.assertEqual(load(f'/files/{TOKENS[0]}/file'), PNG)
        self.assertEqual(load(f'files/{TOKENS[2]}/graph.gif'), GIF)
        self.assertIsNone(load(f'files/{TOKENS[6]}/photo.png'))
        self.assertIsNone(load(f'files/{TOKENS[3]}/cloaked.png'))
        before = list(self.bank.read)
        for bad in ('file:///etc/passwd', '/etc/passwd', f'http://localhost/files/{TOKENS[0]}/file', 'media/orig',
                    f'files/{TOKENS[0]}/..%2forig'):
            self.assertIsNone(load(bad))
        self.assertEqual(self.bank.read, before)
        with patch('assignment_pdf_content.MAX_IMAGE_BYTES', 30):
            self.assertIsNone(load(f'files/{TOKENS[0]}/file'))
            self.assertIsNone(load(f'files/{TOKENS[2]}/graph.gif'))

    def test_answer_assets_are_removed_even_behind_generic_public_names(self):
        self.bank.files[TOKENS[0]] = ('media/ответ_42.png', None)
        self.bank.files[TOKENS[2]] = ('media/archive.zip', 'рисунки/решение24.gif')
        figures = [f'files/{TOKENS[0]}/file.png', f'files/{TOKENS[2]}/file.gif']
        harmless = f'files/{TOKENS[6]}/file.png'
        self.bank.files[TOKENS[6]] = ('media/ответственный.png', None)
        (self.root / 'ответственный.png').write_bytes(PNG)
        link = f'files/{TOKENS[1]}/26.xlsx'
        h = clean_condition('Ответ: ___ ' + ''.join(f'<img src="{src}" alt="СЕКРЕТ">' for src in figures)
                            + f'<img src="{harmless}" alt="Ответ: СЕКРЕТ"><img src="{harmless}" alt="Бланк">'
                            + f'<a href="{link}">Правильный <b>ответ</b>: СЕКРЕТ</a>'
                            + '<a href="/solutions/72">СЕКРЕТ</a>', self.bank, ORIGIN)
        self.assertNotIn('СЕКРЕТ', h)
        self.assertIn('Ответ: ___', h)
        self.assertEqual(h.count('<img'), 1)
        self.assertNotIn('<a ', h)
        load = image_loader(self.bank)
        for src in figures:
            self.assertIsNone(load(src))
        self.assertEqual(self.bank.read, [])
        self.assertEqual(load(harmless), PNG)

    def test_svg_is_a_static_drawing_without_external_resources(self):
        src = f'files/{TOKENS[5]}/file.svg'
        svg = self.root / 'svg.svg'
        svg.write_text('<svg xmlns="http://www.w3.org/2000/svg" onload="external()"><rect width="10" height="10"/>'
                       '<image href="https://outside.example/f.png"/><script>external()</script></svg>')
        body = image_loader(self.bank)(src)
        self.assertTrue(body.startswith(b'<svg'))
        self.assertIn(b'<rect', body)
        self.assertNotIn(b'external', body)
        self.assertNotIn(b'outside', body)
        svg.write_text('<!DOCTYPE svg><svg/>')
        self.assertIsNone(image_loader(self.bank)(src))


if __name__ == '__main__':
    unittest.main()
