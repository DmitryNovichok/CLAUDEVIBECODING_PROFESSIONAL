"""Realistic OpenFIPI links and contradictory labels in questions 19–21."""
import unittest
from collections import Counter

from game_links import clean_game_links, game_links
from openfipi_parser import Parser


class FipiGameLinks(unittest.TestCase):
    def setUp(self):
        self.parser = Parser.__new__(Parser)
        self.parser.stats = Counter()
        self.base = {'id': '401329', 'n': 19, 'html': '<p>Правила игры</p>', 'date': '2022-05-01T12:00:00'}
        self.part = {'id': 'C841AB', 'n': 20, 'html': '<p>Для игры из задания 19…</p>',
                     'date': '2022-05-01T12:00:10'}
        self.items = {it['id']: it for it in (self.base, self.part)}

    def test_standalone_and_old_style_links(self):
        refs = ('<p><a href="https://openfipi.devinf.ru/task/401329/">Задание 19</a></p>'
                "<p>Задание&nbsp;20 <a href='/task/C841AB?x=1'>ссылка</a></p>"
                '<a href="/task/37A9DA/#question">Задание №21</a>')
        self.assertEqual(list(game_links(refs)), [(19, '401329'), (20, 'C841AB'), (21, '37A9DA')])
        self.part['html'] += refs
        self.part['date'] = None
        self.items['37A9DA'] = {'id': '37A9DA', 'n': 20, 'html': refs}
        self.parser.fix_numbers(self.items)
        self.assertEqual(self.items['37A9DA']['n'], 21)
        linked = self.parser.link_game_tasks(self.part['html'], self.part, self.items)
        self.assertEqual(self.part['group'], self.base['id'])
        self.assertIn('Правила игры', linked)
        self.assertIn('Для игры из задания 19', linked)
        self.assertNotIn('/task/', linked)
        file = '<a href="/files/19.pdf">Задание 19</a>'
        self.assertEqual(clean_game_links(file), file)

    def test_reverse_reference_beats_date_and_conflicts_stay_unlinked(self):
        self.base['html'] += '<p><a href="/task/C841AB/">Задание 20</a></p>'
        self.items['nearby'] = dict(self.base, id='nearby', html='', date=self.part['date'])
        self.assertIs(self.parser.find_game_base(self.part, self.items)[0], self.base)
        self.part['html'] += '<a href="/task/nearby">Задание 19</a>'
        self.assertIsNone(self.parser.find_game_base(self.part, self.items)[0])
        del self.items['nearby']
        self.assertIsNone(self.parser.find_game_base(self.part, self.items)[0])
