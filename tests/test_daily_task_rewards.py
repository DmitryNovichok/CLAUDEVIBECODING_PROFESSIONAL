"""Daily reward limits applied to the real pupil summary and wallet."""
import math
import tempfile
import unittest
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import server


class DailyTaskRewardsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "trainer.db"
        self.db = server.DB(self.path)
        self.addCleanup(self.db.conn.close)
        self.enterContext(patch.object(server, "APP", SimpleNamespace(db=self.db, bank=SimpleNamespace(tasks={}))))
        self.enterContext(patch.object(server, "_FAST_SINCE", []))
        self.enterContext(patch.object(server, "_BTC_SINCE", []))
        self.enterContext(patch.object(server, "_SINCE", {}))
        self.enterContext(patch.object(server, "TASK_BTC", {18: 7, 20: 9}))
        self.start = datetime(2026, 11, 17, 12, tzinfo=timezone.utc).timestamp()
        self.initial_cutoff = self.db.setting("task_reward_limits_since")
        for key in ("task_btc_since", "fast_xp_since", "btc_fast_since", "task_reward_limits_since"):
            self.db.setting(key, str(self.start - 86400))
        self.db.setting("fire_bonus_since", str(self.start + 10 * 86400))
        self.sid = self.pupil("Первый")

    def pupil(self, name):
        return self.db.x("INSERT INTO students(name, name_key, token, created) VALUES(?,?,?,?)",
                         (name, name, name, self.start - 86400))

    def attempt(self, pos, number=20, *, task=None, score=1, spent=90000, revealed=0,
                exam=None, reason="", sid=None, ts=None):
        ts = self.start + 100 * pos if ts is None else ts
        self.db.x("""INSERT INTO attempts(student_id,ts,task_id,n,score,spent_ms,revealed,exam,reason)
                     VALUES(?,?,?,?,?,?,?,?,?)""",
                  (self.sid if sid is None else sid, ts, task or f"task:{pos}", number,
                   score, spent, revealed, exam, reason))
        return ts

    def summary(self, **kwargs):
        return server.game_summary(self.db, self.sid, **kwargs)

    def task_xp_at(self, summary, ts):
        return next(e["v"] for e in summary["xplog"] if e["ts"] == ts and e["why"].startswith("№"))

    def test_interleaved_numbers_compound_on_the_twenty_first_of_a_number(self):
        for i in range(1, 20):
            self.attempt(i)
        twentieth = self.attempt(20, 18)
        twentieth_same = self.attempt(21)  # 21st overall, but only 20th of number 20
        twenty_first_same = self.attempt(22)
        second_try = self.attempt(23, 18, score=0.5)
        g = self.summary(windows={"reduced": (twentieth_same, second_try + 1)})

        values = [self.task_xp_at(g, ts) for ts in (twentieth, twentieth_same, twenty_first_same, second_try)]
        self.assertEqual(values, [18, 10, 6, 5])  # second try: 9 XP at 50%, rounded half up
        reasons = {e["ts"]: e["why"] for e in g["xplog"] if e["why"].startswith("№")}
        self.assertIn("50%", reasons[twentieth_same])
        self.assertIn("30%", reasons[twenty_first_same])
        reduced_btc = Fraction(9, 2) + Fraction(9 * 3, 10) + Fraction(7, 4)
        self.assertEqual(g["task_coins"], math.floor(19 * 9 + 7 + reduced_btc))
        self.assertEqual(g["mined"], g["xp"] // server.COIN_XP)
        self.assertEqual(g["coins"], g["mined"] + g["task_coins"])
        self.assertEqual(g["rank"]["reduced"]["xp"], 21)
        self.assertEqual(g["rank"]["reduced"]["btc"], math.floor(reduced_btc + Fraction(21, server.COIN_XP)))

    def test_only_new_rewardable_solves_consume_slots_for_the_current_pupil(self):
        for i in range(1, 20):
            self.attempt(i)
        self.attempt(20, task="task:1")
        self.attempt(21, task="shown", score=0, revealed=1)
        self.attempt(22, task="shown")
        self.attempt(23, score=0)
        self.attempt(24, spent=1000)
        self.attempt(25, exam=1)
        self.attempt(26, task="task:1", reason=server.WORK_REASON)
        twentieth = self.attempt(27, score=0.5, reason=server.WORK_REASON)
        twenty_first = self.attempt(28)
        sid2 = self.pupil("Второй")
        first = self.attempt(28, sid=sid2)

        g = self.summary()
        self.assertEqual(self.task_xp_at(g, twentieth), 10)
        self.assertEqual(self.task_xp_at(g, twenty_first), 6)
        self.assertEqual(g["task_coins"], math.floor(19 * 9 + Fraction(9 * 3, 10)))
        self.assertEqual(self.task_xp_at(server.game_summary(self.db, sid2), first), 20)

    def test_moscow_midnight_resets_both_counters(self):
        midnight = datetime(2026, 11, 17, 21, tzinfo=timezone.utc).timestamp()
        for i in range(1, 22):
            self.attempt(i, ts=midnight - (22 - i) * 100)
        self.attempt(22, ts=midnight)
        g = self.summary()
        self.assertEqual(self.task_xp_at(g, midnight - 100), 6)
        self.assertEqual(self.task_xp_at(g, midnight), 20)

    def test_rollout_counts_earlier_solves_today_without_reducing_earlier_rewards(self):
        self.assertGreater(float(self.initial_cutoff or 0), 0)
        cutoff = self.start + 3600
        self.db.setting("task_reward_limits_since", str(cutoff))
        reopened = server.DB(self.path)
        self.addCleanup(reopened.conn.close)
        self.assertEqual(float(reopened.setting("task_reward_limits_since")), cutoff)

        # The pupil solving 21 before deployment is still paid in full even for the 21st.
        mixed = self.pupil("Разные номера")
        yesterday = self.pupil("Накануне")
        for i in range(1, 22):
            self.attempt(i)
            self.attempt(i, 18 if i % 2 else 20, sid=mixed)
            self.attempt(i, sid=yesterday, ts=self.start - 86400 + i * 100)
        before = self.summary()
        self.assertEqual(before["task_coins"], 21 * 9)
        self.assertEqual(self.task_xp_at(before, self.start + 2100), 20)

        for sid, first_xp, past_coins in (
                (self.sid, 6, 21 * 9), (mixed, 10, 11 * 7 + 10 * 9), (yesterday, 20, 21 * 9)):
            with self.subTest(sid=sid):
                self.attempt(22, ts=cutoff, sid=sid)
                after = server.game_summary(self.db, sid)
                self.assertEqual(self.task_xp_at(after, cutoff), first_xp)
                self.assertEqual(after["task_coins"], past_coins + math.floor(Fraction(first_xp * 9, 20)))
