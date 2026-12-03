"""A split FIPI card opened from the teacher's bank or a pupil's journal."""
import json
import unittest
from unittest.mock import patch

import server
import test_server as fixtures


BASE = "openfipi_bank:game:401329"
OLD = "openfipi_bank:game:C841AB"
PART = "openfipi_bank:C841AB"
TRIO = BASE + ":trio"
BANK = {
    "banks": [{"id": "openfipi_bank", "title": "ФИПИ", "count": 2}],
    "tasks": [
        {"id": BASE, "n": 19, "bank": "openfipi_bank",
         "html": '<h3 class="gq-title">Задание 19</h3><p>Правила игры</p>'
                 '<h3 class="gq-title">Задание 21</h3><p>Вопрос про Ваню</p>',
         "parts": [{"id": "openfipi_bank:401329", "n": 19, "ans": "13"},
                   {"id": "openfipi_bank:37A9DA", "n": 21, "ans": "8"}]},
        {"id": OLD, "n": 19, "bank": "openfipi_bank",
         "html": '<p>Вопрос про Петю</p>'
                 '<p><a href="https://openfipi.devinf.ru/task/C841AB">Задание 20</a></p>',
         "parts": [{"id": PART, "n": 20, "ans": "9 12", "sol": "Разбор Пети"}]},
    ],
}


class TeacherGamesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch.object(fixtures, "BANK", BANK):
            fixtures.ServerTest.setUpClass()
        cls.client = fixtures.ServerTest()

    @classmethod
    def tearDownClass(cls):
        fixtures.ServerTest.tearDownClass()
        fixtures.ServerTest.httpd.server_close()

    def teacher_get(self, path):
        status, data = self.client.admin("GET", "/api/admin/" + path)
        self.assertEqual(status, 200, data)
        return data

    def test_lookup_and_preview_resolve_the_whole_game(self):
        for key in ("C841AB", PART, OLD):
            with self.subTest(key=key):
                self.assertEqual(self.teacher_get("bank/find?q=" + key)["id"], TRIO)
        found = self.teacher_get("bank/search?q=c841ab")
        self.assertEqual([t["id"] for t in found["tasks"]], [TRIO])
        for key in (PART, OLD, BASE, TRIO):
            with self.subTest(key=key):
                t = self.teacher_get("task?id=" + key)
                self.assertEqual(t["id"], TRIO)
                self.assertEqual([(p["n"], p["ans"]) for p in t["parts"]],
                                 [(19, "13"), (20, "9 12"), (21, "8")])
                self.assertEqual(t["parts"][1]["sol"], "Разбор Пети")
                self.assertLess(t["html"].index("Правила игры"), t["html"].index("Вопрос про Петю"))
                self.assertLess(t["html"].index("Вопрос про Петю"), t["html"].index("Вопрос про Ваню"))

    def test_historical_pupil_card_keeps_rules_without_private_answers_or_links(self):
        bank = server.APP.bank
        bank.ensure()
        old = bank.pubs[OLD]
        self.assertIn("Правила игры", old["html"])
        self.assertEqual([p["n"] for p in old["parts"]], [20])
        public = json.dumps(old, ensure_ascii=False)
        for private in ('"ans"', '"sol"', "9 12", "Разбор Пети", "C841AB", "openfipi.devinf.ru"):
            self.assertNotIn(private, public)
