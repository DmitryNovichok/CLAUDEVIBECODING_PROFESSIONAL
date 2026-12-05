"""Calendar prize settlement against isolated wallets, attempts and league memberships."""
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import ranking_rules
import server


MOSCOW = timezone(timedelta(hours=3))


def instant(date):
    return datetime.fromisoformat(date).replace(tzinfo=MOSCOW).timestamp()


class RankingPrizesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = server.DB(Path(tmp.name) / 'test.db')
        self.addCleanup(self.db.conn.close)
        self.enterContext(patch.object(server, 'APP', SimpleNamespace(db=self.db, bank=SimpleNamespace(tasks={}))))
        self.enterContext(patch.object(server, '_GS_CACHE', {}))
        self.enterContext(patch.object(server, 'HERE', Path(tmp.name)))
        self.tid = server.main_teacher()['id']
        self.sunday = '2027-01-31'
        self.week = '2027-01-25'
        self.midnight = instant('2027-02-01')
        self.db.setting('ranking_prize_day', self.sunday)
        self.db.setting('league_week', self.week)
        # Settlement mechanics below use full amounts; scaling by board size is covered by BoardSizePrizesTest.
        self.enterContext(patch.object(ranking_rules, 'PRIZE_FULL_PARTICIPANTS', 1))

    def pupil(self, name, league=0, teacher=None, *, hidden=0, is_teacher=0):
        sid = self.db.x('''INSERT INTO students(name,name_key,token,created,teacher_id,no_rank,is_teacher)
                           VALUES(?,?,?,?,?,?,?)''', (name, name, name, instant(self.week) - 100,
                                                     teacher or self.tid, hidden, is_teacher))
        self.db.x('INSERT INTO leagues(student_id,league,week) VALUES(?,?,?)', (sid, league, self.week))
        return sid

    def earn(self, sid, xp, when, solved=True):
        # Duel XP is part of the rating, with a separate coin award. It does not mine wallet coins.
        self.db.x("INSERT INTO xp_adjust(student_id,ts,delta,reason) VALUES(?,?,?,'dwin:synthetic')", (sid, when, xp))
        if solved:
            # Prizes need a task solved in the period. A correct answer after «Показать ответ» adds no XP or coins,
            # so the settlement amounts below stay determined by the synthetic XP alone.
            self.db.x("""INSERT INTO attempts(student_id,ts,task_id,n,score,spent_ms,answers,revealed)
                         VALUES(?,?,?,5,1,120000,'["1"]',1)""", (sid, when, f'synthetic:solved:{sid}:{when}'))

    def prize_coins(self, sid):
        # Wallet without coins mined from task XP: the synthetic solved task of earn() mines a little.
        g = server.game_summary(self.db, sid, brief=True)
        return g['coins'] - g['mined']

    def awards(self, kind, period, tid=None, league=-1):
        rows = self.db.q('''SELECT place,student_id,amount FROM ranking_prizes
                            WHERE kind=? AND period=? AND teacher_id=? AND league=? ORDER BY place''',
                         (kind, period, tid or self.tid, league))
        return [(r['place'], r['student_id'], r['amount']) for r in rows]

    def payouts(self):
        return [(r['student_id'], r['delta']) for r in self.db.q(
            "SELECT student_id,delta FROM coins WHERE reason='rating_prize' ORDER BY id")]

    def test_four_leagues_and_three_calendar_periods_settle_at_moscow_midnight(self):
        # A Monday that is also day one of the next month. Prizes belong to the old leagues.
        prizes = ((3000, 1500, 750), (5000, 2500, 1250),
                  (10000, 5000, 2500), (15000, 7500, 3750))
        groups = []
        for league in range(4):
            group = [self.pupil(f'Ученик {league}{i}', league) for i in range(3)]
            for i, sid in enumerate(group):
                self.earn(sid, 100 * (league + 1) - i * 10, self.midnight - 1)
            groups.append(group)
        for sid in (self.pupil('Зритель', hidden=1), self.pupil('Учитель', is_teacher=1)):
            self.earn(sid, 10000, self.midnight - 5)
        tomorrow = self.pupil('Начал в понедельник')
        self.earn(tomorrow, 100000, self.midnight)
        second_teacher = self.db.x(
            "INSERT INTO teachers(name,login,invite,created) VALUES('Второй','second','second',?)",
            (instant(self.week) - 100,))
        other = self.pupil('Другая группа', 1, second_teacher)
        self.earn(other, 20, self.midnight - 60)

        bank = server.bank_balance(self.db)
        server.ranking_settle(self.db, now=self.midnight - 0.01)
        self.assertEqual(self.payouts(), [])
        server.ranking_settle(self.db, now=self.midnight)
        for league, (group, amounts) in enumerate(zip(groups, prizes)):
            self.assertEqual(self.awards('league', self.week, league=league), list(zip((1, 2, 3), group, amounts)))
        for kind, period, amounts in (('day', self.sunday, (1000, 500, 250)),
                                      ('week', self.week, (5000, 2500, 1000)),
                                      ('month', '2027-01-01', (30000, 20000, 10000))):
            self.assertEqual(self.awards(kind, period), list(zip((1, 2, 3), groups[3], amounts)))
            self.assertEqual(self.awards(kind, period, second_teacher), [(1, other, amounts[0])])
        self.assertEqual(self.awards('league', self.week, second_teacher, 1), [(1, other, 5000)])
        self.assertEqual(self.prize_coins(groups[3][0]), 51000)
        self.assertEqual(self.prize_coins(groups[0][2]), 750)
        self.assertEqual(self.prize_coins(tomorrow), 0)
        self.assertEqual(server.bank_balance(self.db), bank)
        self.assertEqual(len(self.payouts()), 25)
        self.assertEqual(self.db.q('SELECT league FROM leagues WHERE student_id=?', (groups[0][0],), one=True)['league'], 1)

    def test_accuracy_ignores_familiar_tasks_across_periods_and_modes(self):
        pupil = self.pupil('Тренируется повторно')
        start = self.midnight

        def attempt(task, offset, score, *, reason='', exam=None, revealed=False):
            self.db.x("""INSERT INTO attempts(student_id,ts,task_id,n,score,spent_ms,reason,exam,revealed)
                         VALUES(?,?,?,5,?,120000,?,?,?)""",
                      (pupil, start + offset, task, score, reason, exam, int(revealed)))

        for i in range(10):
            attempt(f'known:{i}', -3600 + i, 1, exam=12 if i == 0 else None)
        attempt('shown', -300, 0, revealed=True)
        attempt('shown-in-exam', -200, 0, exam=12, revealed=True)
        for i in range(8):
            attempt(f'new:{i}', 60 + i, 1)
        attempt('second-try', 70, 0.5)
        attempt('mistake', 80, 0)
        attempt('mistake', 81, 1)  # successful retry cannot erase a genuine error

        def standings():
            return server.game_summary(self.db, pupil, brief=True, windows={'settled': (start, start + 86400)})['rank']

        with patch.object(server.time, 'time', return_value=start + 7200):
            before = standings()
            for i in range(10):
                attempt(f'known:{i}', 600 + i, 1, reason=server.WORK_REASON if i == 1 else '', exam=15 if i == 2 else None)
            attempt('shown', 625, 1, reason=server.WORK_REASON)
            attempt('shown-in-exam', 626, 1)
            attempt('new:0', 627, 0)  # a mistaken repeat must not lower accuracy either
            after = standings()
        for kind in ('day', 'week', 'month', 'settled'):
            with self.subTest(kind=kind):
                self.assertEqual((before[kind]['tasks'], before[kind]['err'], before[kind]['acc']), (10, 2, 80))
                self.assertEqual((after[kind]['tasks'], after[kind]['err'], after[kind]['acc']), (10, 2, 80))
        self.assertEqual(self.db.q("SELECT COUNT(*) AS n FROM attempts WHERE student_id=?", (pupil,), one=True)['n'], 36)

    def test_wrong_answers_in_work_without_disclosure_can_be_solved_in_a_later_period(self):
        pupil = self.pupil('Исправляет ошибки')
        start = self.midnight
        for reason in ('asg', server.WORK_REASON):
            self.db.x("""INSERT INTO attempts(student_id,ts,task_id,n,score,reason,revealed,abandoned)
                         VALUES(?,?,?,5,0,?,0,?)""", (pupil, start - 60, reason, reason, int(reason == 'asg')))
            self.db.x("""INSERT INTO attempts(student_id,ts,task_id,n,score,spent_ms,reason)
                         VALUES(?,?,?,5,1,120000,'')""", (pupil, start + 60, reason))
        windows = {'prior': (start - 86400, start), 'current': (start, start + 86400)}
        rank = server.game_summary(self.db, pupil, brief=True, windows=windows)['rank']
        self.assertEqual((rank['prior']['tasks'], rank['prior']['err']), (2, 2))
        self.assertEqual((rank['current']['tasks'], rank['current']['err']), (2, 0))

    def test_paid_places_match_composite_points_on_every_public_board(self):
        xp_leader = self.pupil('Ученик с опытом')
        last_name = self.pupil('Яковлев Пётр')
        first_name = self.pupil('Алексеев Пётр')
        for sid, xp in ((xp_leader, 400), (last_name, 100), (first_name, 100)):
            self.earn(sid, xp, self.midnight - 200, solved=sid != xp_leader)
        self.db.x("""INSERT INTO attempts(student_id,ts,task_id,n,score,spent_ms,answers)
                     VALUES(?,?,'synthetic:miss',5,0,120000,'["0", "1"]')""", (xp_leader, self.midnight - 60))
        viewer = self.db.q('SELECT * FROM students WHERE id=?', (xp_leader,), one=True)
        endpoint = SimpleNamespace(student=lambda data: viewer, send_json=lambda body: body)
        with patch.object(server.time, 'time', return_value=self.midnight - 1), patch.object(server, '_LB_PEOPLE', {}):
            boards = server.Handler.api_route(endpoint, 'GET', '/api/leaderboard', {}, {})['boards']
            leaders = server.game_summary(self.db, xp_leader, brief=True)['rank']['day']
            self.assertGreater(leaders['xp'], boards['day']['top'][0]['xp'])
            self.assertEqual((leaders['acc'], leaders['score']), (0, 0))

        server.ranking_settle(self.db, now=self.midnight)
        periods = {'day': self.sunday, 'week': self.week, 'month': '2027-01-01', 'league': self.week}
        for kind, period in periods.items():
            with self.subTest(kind=kind):
                board = boards[kind]
                self.assertEqual(board['metric'], 'score')
                placed = [r for r in board['top'] if r['value'] > 0]
                self.assertEqual([r['sid'] for r in placed], [first_name, last_name])  # same score, sorted by name
                expected = [(r['place'], r['sid'], board['prizes'][r['place'] - 1]) for r in placed]
                self.assertEqual(self.awards(kind, period, league=0 if kind == 'league' else -1), expected)
        self.assertEqual(self.prize_coins(first_name), 39000)
        self.assertEqual(self.prize_coins(last_name), 24500)
        self.assertEqual(self.prize_coins(xp_leader), 0)

    def test_concurrent_catchup_retries_after_a_rolled_back_credit(self):
        self.db.setting('ranking_prize_day', '2027-02-02')  # Tuesday through Friday during downtime.
        self.db.setting('league_week', '2027-02-01')
        first, second = self.pupil('Первый'), self.pupil('Второй')
        self.earn(first, 10, instant('2027-02-02T16:00'))
        self.earn(second, 5, instant('2027-02-02T14:00'))
        self.earn(second, 50, instant('2027-02-03T17:30'))
        friday = instant('2027-02-05T21:00')
        # Fail the second transfer after the first INSERT has run in the same settlement.
        self.db.x(f"""CREATE TRIGGER fail_credit BEFORE INSERT ON coins
                       WHEN NEW.reason='rating_prize' AND NEW.student_id={second}
                       BEGIN SELECT RAISE(ABORT, 'simulated transfer failure'); END""")
        with self.assertRaisesRegex(sqlite3.DatabaseError, 'simulated transfer failure'):
            server.ranking_settle(self.db, now=friday)
        self.assertEqual(self.payouts(), [])
        self.assertEqual(self.awards('day', '2027-02-02'), [])
        self.assertEqual(self.db.setting('ranking_prize_day'), '2027-02-02')
        self.db.x('DROP TRIGGER fail_credit')

        gate = threading.Barrier(2)
        def settle(_):
            gate.wait(timeout=5)
            server.ranking_settle(self.db, now=friday)
        with ThreadPoolExecutor(max_workers=2) as workers:
            list(workers.map(settle, (0, 1)))
        server.ranking_settle(self.db, now=friday)
        self.assertEqual(self.awards('day', '2027-02-02'), [(1, first, 1000), (2, second, 500)])
        self.assertEqual(self.awards('day', '2027-02-03'), [(1, second, 1000)])
        self.assertEqual(self.awards('day', '2027-02-04'), [])  # Yesterday's prizes cannot generate new places.
        self.assertCountEqual(self.payouts(), [(first, 1000), (second, 500), (second, 1000)])

    def test_merged_wallet_keeps_both_places_and_deletion_anonymizes_them(self):
        tuesday = '2027-02-02'
        self.db.setting('ranking_prize_day', tuesday)
        self.db.setting('league_week', '2027-02-01')
        first, second, third, fourth = [self.pupil(name) for name in ('Первый', 'Второй', 'Третий', 'Четвёртый')]
        for sid, xp in zip((first, second, third, fourth), (40, 30, 20, 10)):
            self.earn(sid, xp, instant(tuesday) + 3600)
        closes = instant('2027-02-03')
        server.ranking_settle(self.db, now=closes)
        self.assertEqual(self.awards('day', tuesday), [(1, first, 1000), (2, second, 500), (3, third, 250)])
        with self.db.transaction():
            server.merge_student_economy(self.db, first, second)
            server.delete_student(self.db, first)
        self.assertEqual(self.payouts(), [(second, 1000), (second, 500), (third, 250)])
        self.assertEqual(self.prize_coins(second), 1500)
        self.assertEqual(self.awards('day', tuesday), [(1, second, 1000), (2, second, 500), (3, third, 250)])

        server.delete_student(self.db, second)
        # Replaying this same period with its new standings must not re-award the vacant identities.
        self.db.setting('ranking_prize_day', tuesday)
        server.ranking_settle(self.db, now=closes)
        self.assertEqual(self.awards('day', tuesday), [(1, None, 1000), (2, None, 500), (3, third, 250)])
        self.assertEqual(self.prize_coins(third), 250)
        self.assertEqual(self.prize_coins(fourth), 0)

    def test_several_missed_weeks_pay_the_league_before_each_promotion(self):
        sid = self.pupil('Победитель')
        for day in ('2027-01-31', '2027-02-01', '2027-02-08'):
            self.earn(sid, 30, instant(day) + 7200)
        server.ranking_settle(self.db, now=instant('2027-02-16'))
        league_rows = self.db.q("""SELECT period,league,amount FROM ranking_prizes
                                   WHERE kind='league' AND student_id=? ORDER BY period""", (sid,))
        self.assertEqual([tuple(row) for row in league_rows],
                         [('2027-01-25', 0, 3000), ('2027-02-01', 1, 5000), ('2027-02-08', 2, 10000)])
        snapshot = self.payouts()
        server.ranking_settle(self.db, now=instant('2027-02-01'))  # An older worker wakes after catch-up.
        server.ranking_settle(self.db, now=instant('2027-02-16'))
        self.assertEqual(self.db.setting('ranking_prize_day'), '2027-02-16')
        self.assertEqual(self.payouts(), snapshot)

    def test_class_pool_still_splits_among_members_alongside_personal_prizes(self):
        # Class battles keep the existing school calendar and bank-funded split.
        this_class_week = server.week_start()
        self.week = server.week_key(this_class_week - 2 * 86400)
        solved_at = this_class_week - 12 * 3600
        sunday = datetime.fromtimestamp(solved_at, MOSCOW).date().isoformat()
        self.db.setting('ranking_prize_day', sunday)
        self.db.setting('league_week', self.week)
        self.db.setting('class_week', self.week)
        pupils = [self.pupil(name) for name in ('Первый', 'Соклассник', 'Второй')]
        for name, members in (('А', pupils[:2]), ('Б', pupils[2:])):
            cid = self.db.x('INSERT INTO classes(name,teacher_id,battle,created) VALUES(?,?,1,?)',
                            (name, self.tid, solved_at - 86400))
            for sid in members:
                self.db.x('UPDATE students SET class_id=? WHERE id=?', (cid, sid))
        self.earn(pupils[0], 200, solved_at)
        self.earn(pupils[2], 100, solved_at)
        server.bank_move(self.db, 7500, 'seed', ts=solved_at)
        initial_bank = server.bank_balance(self.db)
        settled_at = instant(sunday) + 86400

        server.ranking_settle(self.db, now=settled_at)
        self.assertEqual(server.bank_balance(self.db), initial_bank)
        server.class_rollover(self.db)
        server.class_rollover(self.db)
        class_credits = self.db.q("SELECT student_id, delta FROM coins WHERE reason='class'")
        self.assertCountEqual([(r['student_id'], r['delta']) for r in class_credits],
                              [(sid, 2500) for sid in pupils])
        self.assertEqual(server.bank_balance(self.db), initial_bank - 7500)
        self.assertEqual(self.awards('day', sunday), [(1, pupils[0], 1000), (2, pupils[2], 500)])

    def test_install_does_not_pay_for_already_closed_periods(self):
        self.db.x("DELETE FROM settings WHERE key='ranking_prize_day'")
        old = self.pupil('Прежний лидер')
        self.earn(old, 900, self.midnight - 30)
        server.ranking_settle(self.db, now=self.midnight + 18000)
        self.assertEqual(self.payouts(), [])
        self.assertEqual(self.db.setting('ranking_prize_day'), '2027-02-01')
        current = self.pupil('Лидер после запуска')
        self.earn(current, 25, self.midnight + 20000)
        server.ranking_settle(self.db, now=instant('2027-02-02'))
        self.assertEqual(self.payouts(), [(current, 1000)])


class BoardSizePrizesTest(unittest.TestCase):
    """A small group gets a share of the advertised prizes: participants with points / 30."""
    pupil, earn = RankingPrizesTest.pupil, RankingPrizesTest.earn
    awards, payouts, prize_coins = RankingPrizesTest.awards, RankingPrizesTest.payouts, RankingPrizesTest.prize_coins

    def setUp(self):
        RankingPrizesTest.setUp(self)
        self.enterContext(patch.object(ranking_rules, 'PRIZE_FULL_PARTICIPANTS', 30))
        self.db.setting('ranking_prize_day', '2027-02-02')  # Tuesday: only the daily board closes.
        self.db.setting('league_week', '2027-02-01')

    def test_scaled_amounts_round_down_and_cap_at_a_full_class(self):
        base = (1000, 500, 250)
        self.assertEqual(ranking_rules.scaled_prizes(base, 0), [0, 0, 0])
        self.assertEqual(ranking_rules.scaled_prizes(base, 1), [33, 16, 8])
        self.assertEqual(ranking_rules.scaled_prizes(base, 15), [500, 250, 125])
        self.assertEqual(ranking_rules.scaled_prizes(base, 30), [1000, 500, 250])
        self.assertEqual(ranking_rules.scaled_prizes(base, 200), [1000, 500, 250])

    def test_small_board_is_paid_and_shown_in_proportion_to_pupils_with_points(self):
        day = instant('2027-02-02')
        pupils = [self.pupil(name) for name in ('Первый', 'Второй', 'Третий')]
        idle = self.pupil('Без очков')  # Registered but without points: does not enlarge the board.
        for sid, xp in zip(pupils, (300, 200, 100)):
            self.earn(sid, xp, day + 3600)
        viewer = self.db.q('SELECT * FROM students WHERE id=?', (pupils[0],), one=True)
        endpoint = SimpleNamespace(student=lambda data: viewer, send_json=lambda body: body)
        with patch.object(server.time, 'time', return_value=day + 7200), patch.object(server, '_LB_PEOPLE', {}):
            board = server.Handler.api_route(endpoint, 'GET', '/api/leaderboard', {}, {})['boards']['day']
        self.assertEqual((board['prizes'], board['prizes_full']), ([100, 50, 25], [1000, 500, 250]))
        self.assertEqual((board['prize_people'], board['prize_full_people']), (3, 30))

        server.ranking_settle(self.db, now=instant('2027-02-03'))
        self.assertEqual(self.awards('day', '2027-02-02'),
                         [(1, pupils[0], 100), (2, pupils[1], 50), (3, pupils[2], 25)])
        self.assertNotIn(idle, [sid for sid, _ in self.payouts()])

    def test_points_without_solved_tasks_neither_win_nor_enlarge_the_board(self):
        day = instant('2027-02-02')
        solver = self.pupil('Решала')
        self.earn(solver, 50, day + 3600)
        idle = [self.pupil(f'Дуэлянт {i}') for i in range(29)]  # 29 accounts with duel XP only
        for sid in idle:
            self.earn(sid, 500, day + 3600, solved=False)
        server.ranking_settle(self.db, now=instant('2027-02-03'))
        # The solver takes 1st place among eligible pupils; the board has one participant, not 30.
        self.assertEqual(self.awards('day', '2027-02-02'), [(1, solver, 33)])

    def test_lone_pupil_of_a_separate_teacher_no_longer_takes_a_full_prize(self):
        day = instant('2027-02-02')
        own = self.db.x("INSERT INTO teachers(name,login,pw,invite,is_main,created) VALUES('Свой','own','x','own-invite',0,?)",
                        (day - 86400,))
        lone = self.pupil('Единственный', teacher=own)
        self.earn(lone, 50, day + 3600)
        server.ranking_settle(self.db, now=instant('2027-02-03'))
        self.assertEqual(self.awards('day', '2027-02-02', tid=own), [(1, lone, 33)])

