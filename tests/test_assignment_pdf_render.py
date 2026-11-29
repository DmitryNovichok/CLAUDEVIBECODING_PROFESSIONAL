import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import tempfile
import unittest
from unittest.mock import Mock, patch

import assignment_pdf as pdf
import pdf_chromium


IMAGE = 'files/0123456789abcdef0123/file'
DOC = 'https://example.invalid/files/0123456789abcdef0123/input.txt'


class HandoutRenderTest(unittest.TestCase):
    def test_media_is_local_and_deduplicated_across_variants(self):
        load = Mock(return_value=b'GIF89a-synthetic')
        html = (f'<img src="{IMAGE}" alt="Граф"><img src="file:///etc/passwd" alt="Стена">'
                '<img src="https://example.invalid/image"><script src="https://example.invalid/script"></script>'
                '<span data-math="x^2" style="text-decoration:overline">x</span>'
                '<math><mfrac linethickness="0"><mi>a</mi><mi>b</mi></mfrac></math>')
        task = {'html': html, 'n': '19–21', 'attachments': [{'name': 'input.txt', 'href': DOC}]}
        document = pdf._document('<Сборник>', [[task], [task]], load)
        load.assert_called_once_with(IMAGE)
        self.assertEqual(document.count('data:image/gif;base64,'), 1)
        self.assertEqual(document.count('data-image="0"'), 2)
        self.assertIn('Иллюстрация недоступна · Стена', document)
        self.assertNotIn('file:///etc/passwd', document)
        self.assertNotIn('example.invalid/script', document)
        self.assertIn('data-math="x^2"', document)
        self.assertIn('text-decoration:overline', document)
        self.assertIn('linethickness="0"', document)
        self.assertIn('href="' + DOC + '"', document)
        self.assertIn('&lt;Сборник&gt;', document)

    def test_unavailable_oversized_or_busy_is_explicit_and_releases_slot(self):
        task = {'html': f'<img src="{IMAGE}">', 'n': 1}
        with patch.dict(os.environ, {'EGE_PDF_CHROMIUM': '/no/such/browser'}):
            with self.assertRaises(pdf.PdfRenderError) as unavailable:
                pdf.render_pdf('Вариант', [[task]], lambda _: None)
            self.assertEqual(unavailable.exception.status, 503)
        with self.assertRaises(pdf.PdfRenderError) as large:
            pdf.render_pdf('Вариант', [[task]], lambda _: b'x' * (8 * 1024**2 + 1))
        self.assertEqual(large.exception.status, 413)
        with pdf._PRINT_SLOT, self.assertRaises(pdf.PdfRenderError) as busy:
            pdf.render_pdf('Вариант', [[task]], lambda _: None)
        self.assertEqual(busy.exception.status, 503)
        self.assertTrue(pdf._PRINT_SLOT.acquire(blocking=False))
        pdf._PRINT_SLOT.release()

    def test_large_network_event_does_not_discard_the_next_command_reply(self):
        # The DevTools network domain echoes a complete data URI for larger scanned diagrams.
        peer = r"""import sys
sys.stdin.buffer.read(1)
event = b'{"method":"Network.requestWillBeSent","params":{"url":"data:' + b'x' * 3_100_000 + b'"}}'
reply = b'{"id":1,"result":{"ok":true}}'
sys.stdout.buffer.write(event + b'\0' + reply + b'\0')
"""
        with subprocess.Popen([sys.executable, '-c', peer], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            cdp = pdf_chromium._DevTools(proc, time.monotonic() + 8)
            self.assertEqual(cdp.call('Page.test'), {'ok': True})

    @unittest.skipUnless(os.environ.get('EGE_PDF_CHROMIUM') and shutil.which('pdftotext'),
                         'real print smoke requires EGE_PDF_CHROMIUM and poppler')
    def test_real_pdf_has_russian_text_and_watermark_on_overflow_and_next_variant(self):
        tasks = [{'n': 1, 'html': '<p>Значение <span data-math="x^2">x^2</span></p>' + '<p>Продолжение строки</p>' * 75}]
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'document.pdf'
            path.write_bytes(pdf.render_pdf('Тестовый сборник', [tasks, [{'n': 5, 'html': 'Новая часть'}]], lambda _: None))
            pages = subprocess.check_output(['pdftotext', '-raw', str(path), '-'], encoding='utf-8').strip().split('\f')
        self.assertGreater(len(pages), 2)
        for page in pages:
            self.assertIn('Егэшка', page)
        self.assertIn('Тестовый сборник', pages[0])
        self.assertIn('Новая часть', pages[-1])
        self.assertNotIn('Новая часть', pages[0])


if __name__ == '__main__':
    unittest.main()
