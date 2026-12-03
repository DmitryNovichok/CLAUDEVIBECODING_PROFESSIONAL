"""Regressions for №19–21 in the shipped banks and previously issued cards."""
from copy import deepcopy
from html import unescape
import json
from pathlib import Path
import re
import unittest

from game_bank import restore_games


DATA = Path(__file__).resolve().parents[1] / "data"
HEADING = re.compile(r'<h3 class="gq-title">Задание (\d+)</h3>')


def visible_text(markup):
    return " ".join(unescape(re.sub(r"<[^>]*>", " ", markup)).split())


class GameBankTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        script = (DATA / "bank.js").read_text(encoding="utf-8")
        core, _ = json.JSONDecoder().raw_decode(script.split("=", 1)[1].lstrip())
        extra = json.loads((DATA / "egeshka_bank.json").read_text(encoding="utf-8"))
        games = [t for catalog in (core, extra) for t in catalog["tasks"] if t["n"] in (19, 20, 21)]
        cls.cards, cls.legacy = restore_games(games)
        cls.by_id = {t["id"]: t for t in cls.cards}

    def test_every_catalogue_game_has_three_distinct_answered_questions(self):
        self.assertGreaterEqual(len(self.cards), 525)
        self.assertEqual(len(self.cards), len(self.by_id))
        part_ids = set()
        for t in self.cards:
            with self.subTest(game=t["id"]):
                self.assertEqual(t["n"], 19)
                self.assertTrue(t["html"].strip())
                self.assertEqual([p["n"] for p in t["parts"]], [19, 20, 21])
                for p in t["parts"]:
                    self.assertTrue(p["ans"].strip())
                    self.assertNotIn(p["id"], part_ids)
                    part_ids.add(p["id"])

    def test_repaired_cards_keep_the_correct_questions_and_answers(self):
        examples = {
            "openfipi_bank:game:401329": ("13", "9 12", "8"),
            "openfipi_bank:game:2C24A7": ("24", "12 23", "22"),
            "openfipi_bank:game:0A61A4": ("39", "70 75", "68"),
            "openfipi_bank:game:4B9187": ("18", "42 43", "49"),
            "openfipi_bank:game:5c7A99": ("31", "30 53", "50"),
            "openfipi_bank:game:A347B2": ("24", "40 46", "39"),
            "openfipi_bank:game:B3864F": ("15", "11 14", "10"),
            "ege_bank:game:3a61a487a02a9895": ("124", "127 128", "132"),
            "ege_bank:game:5c49f624e9287f67": ("10", "5 11", "8"),
            "ege_bank:game:d58a3eb116725a8f": ("38", "22 35", "16"),
        }
        for old_id, expected in examples.items():
            with self.subTest(game=old_id):
                game = self.by_id[old_id + ":trio"]
                self.assertEqual(tuple(p["ans"] for p in game["parts"]), expected)
                self.assertEqual(HEADING.findall(game["html"]), ["19", "20", "21"])
                self.assertEqual(visible_text(game["html"]).count("Два игрока"), 1)
                self.assertNotIn("openfipi.devinf.ru/task/", game["html"])

        # The screenshots are from different games with different target sums.
        for parent, part20, target in [("401329", "C841AB", 27), ("2C24A7", "79A190", 49)]:
            game = self.by_id[f"openfipi_bank:game:{parent}:trio"]
            self.assertEqual(game["parts"][1]["id"], "openfipi_bank:" + part20)
            self.assertIn(f"не менее {target}", visible_text(game["html"]))

        # Removing the repeated rules must preserve each question's own starting piles.
        blocks = HEADING.split(self.by_id["ege_bank:game:d58a3eb116725a8f:trio"]["html"])
        self.assertIn("11 камней", visible_text(blocks[4]))
        self.assertIn("31 камень", visible_text(blocks[6]))
        blocks = HEADING.split(self.by_id["ege_bank:game:5c49f624e9287f67:trio"]["html"])
        self.assertRegex(visible_text(blocks[4]), r"K\s*=\s*6")

    def test_old_cards_retain_their_original_grading_scopes(self):
        self.assertEqual(self.legacy["openfipi_bank:game:401329:trio"], {
            "openfipi_bank:game:401329": ["openfipi_bank:401329", "openfipi_bank:37A9DA"],
            "openfipi_bank:game:C841AB": ["openfipi_bank:C841AB"],
        })
        self.assertEqual(self.legacy["openfipi_bank:game:2C24A7:trio"], {
            "openfipi_bank:game:2C24A7": ["openfipi_bank:2C24A7"],
        })
        for game_id, scopes in self.legacy.items():
            ids = {p["id"] for p in self.by_id[game_id]["parts"]}
            for old_id, scope in scopes.items():
                self.assertNotIn(old_id, self.by_id)
                self.assertTrue(scope)
                self.assertLess(set(scope), ids)

    def test_reloading_a_repaired_catalogue_is_idempotent(self):
        cards, legacy = restore_games(deepcopy(self.cards))
        self.assertEqual(cards, self.cards)
        self.assertEqual(legacy, self.legacy)

    def test_import_restores_known_questions_and_skips_unlinked_fragments(self):
        from build import group_games
        raw = [
            {"id": "openfipi_bank:2C24A7", "bank": "openfipi_bank", "n": 19,
             "html": "<p>Игра до 49 камней</p>", "ans": "24"},
            {"id": "openfipi_bank:orphan", "bank": "openfipi_bank", "n": 20,
             "html": "<p>В игре из задания 19...</p>", "ans": "9 12"},
        ]
        games, _ = group_games(raw)
        self.assertEqual(len(games), 1)
        self.assertEqual(games[0]["id"], "openfipi_bank:game:2C24A7:trio")
        self.assertEqual([p["ans"] for p in games[0]["parts"]], ["24", "12 23", "22"])
