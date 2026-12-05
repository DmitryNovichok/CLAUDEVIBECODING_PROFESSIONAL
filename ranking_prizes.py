"""Settle calendar leaderboards and the previous week's leagues atomically."""
from datetime import date, datetime, timedelta

from ranking_rules import MSK, LEAGUE_PRIZES, PERIOD_PRIZES, period_bounds, period_key, rank_order, scaled_prizes


LEAGUE_UP = [10, 5, 3, 0]
LEAGUE_DOWN = 3
_PERIOD_NAMES = {"day": "за день", "week": "за неделю", "month": "за месяц"}


def league_min_demote(lg):
    """The promotion and relegation zones must not overlap."""
    return max(LEAGUE_UP[lg], LEAGUE_DOWN) + LEAGUE_DOWN


def migrate(conn, now):
    conn.execute("""CREATE TABLE IF NOT EXISTS ranking_prizes(
        period TEXT NOT NULL, kind TEXT NOT NULL, teacher_id INTEGER NOT NULL, league INTEGER NOT NULL,
        place INTEGER NOT NULL, student_id INTEGER, amount INTEGER NOT NULL, ts REAL NOT NULL,
        PRIMARY KEY(period,kind,teacher_id,league,place))""")
    conn.execute("INSERT OR IGNORE INTO settings(key,value) VALUES('ranking_prize_day',?)",
                 (period_key("day", now),))


def _award(db, kind, period, tid, league, place, sid, amount, note, now):
    if db.xn("""INSERT OR IGNORE INTO ranking_prizes(period,kind,teacher_id,league,place,student_id,amount,ts)
                VALUES(?,?,?,?,?,?,?,?)""", (period, kind, tid, league, place, sid, amount, now)):
        db.x("""INSERT INTO coins(student_id,ts,delta,reason,note,seen)
                VALUES(?,?,?,'rating_prize',?,0)""", (sid, now, amount, note))


def _advance_league(db, members, lg, week, next_week):
    for place, (value, _, _, sid) in enumerate(members, 1):
        new_lg, result = lg, ("stay" if value > 0 else None)
        if place <= LEAGUE_UP[lg] and value > 0:
            new_lg, result = lg + 1, "up"
        elif lg > 0 and len(members) >= league_min_demote(lg) and place > len(members) - LEAGUE_DOWN:
            new_lg, result = lg - 1, "down"
        db.x("""INSERT INTO leagues(student_id,league,week,result,result_place,result_league,result_week)
                VALUES(?,?,?,?,?,?,?) ON CONFLICT(student_id) DO UPDATE SET league=excluded.league,
                week=excluded.week,result=excluded.result,result_place=excluded.result_place,
                result_league=excluded.result_league,result_week=excluded.result_week""",
             (sid, new_lg, next_week, result, place, lg, week))
        if value > 0 and place == 1:
            db.x("INSERT OR IGNORE INTO awards(student_id,kind,week,info) VALUES(?,'league1',?,?)", (sid, week, lg))
        if result == "up":
            db.x("INSERT OR IGNORE INTO awards(student_id,kind,week,info) VALUES(?,'up',?,?)", (sid, week, lg))


def _settle_boundary(db, end, kinds, advance_leagues, pay, now, game_summary, short_name, leagues):
    # Use a single game_summary per student even when all three contests end together.
    periods = {kind: period_bounds(kind, end - 1) for kind in kinds}
    windows = {"prize_" + kind: span for kind, span in periods.items()}
    if not windows:
        return set()
    main = db.q("SELECT id FROM teachers WHERE is_main=1", one=True)["id"]
    pupils = db.q("""SELECT s.id,s.name,s.teacher_id,COALESCE(l.league,0) AS league
                     FROM students s LEFT JOIN leagues l ON s.id=l.student_id
                     WHERE COALESCE(s.is_teacher,0)=0 AND COALESCE(s.no_rank,0)=0 AND COALESCE(s.created,0)<?""",
                  (end,))
    boards = {}
    # Prizes and the board size count only pupils who solved at least one task in the period:
    # points from duels alone (or empty accounts) neither win prizes nor enlarge the board.
    solvers = set()
    for p in pupils:
        sid, tid, name = p["id"], p["teacher_id"] or main, short_name(p["name"])
        summary = game_summary(db, sid, brief=True, windows=windows)
        for kind in periods:
            key = "prize_" + kind
            score, xp = summary["rank"][key]["score"], max(0, summary["win"][key])
            if summary["rank"][key]["tasks"] > 0:
                solvers.add((kind, sid))
            if pay and score > 0:
                boards.setdefault((kind, tid, -1), []).append((score, xp, name, sid))
            if kind == "week" and advance_leagues:
                boards.setdefault(("league", tid, p["league"]), []).append((score, xp, name, sid))
    changed = set()
    for (kind, tid, lg), members in boards.items():
        members.sort(key=lambda m: rank_order(*m))
        period = period_key("week" if kind == "league" else kind, end - 1)
        if pay:
            base = LEAGUE_PRIZES[lg] if kind == "league" else PERIOD_PRIZES[kind]
            board_kind = "week" if kind == "league" else kind
            paid = [m for m in members if m[0] > 0 and (board_kind, m[3]) in solvers]
            prizes = scaled_prizes(base, len(paid))
            for place, (value, _, _, sid) in enumerate(paid[:len(prizes)], 1):
                if prizes[place - 1] <= 0:
                    continue
                label = f"в лиге «{leagues[lg][0]}» за неделю" if kind == "league" else f"в рейтинге {_PERIOD_NAMES[kind]}"
                note = f"{place}-е место {label} · {period}"
                _award(db, kind, period, tid, lg, place, sid, prizes[place - 1], note, now)
                changed.add(sid)
        if kind == "league":
            _advance_league(db, members, lg, period, period_key("week", end))
    return changed


def settle(db, now, game_summary, short_name, leagues):
    """Commit one Moscow midnight at a time. A restart resumes at the first uncommitted day."""
    today = period_key("day", now)
    week = period_key("week", now)
    if db.setting("ranking_prize_day") == today and db.setting("league_week") == week:
        return set()
    changed = set()
    while True:
        with db.transaction():
            cursor = db.setting("ranking_prize_day") or today
            if cursor > today:  # a backwards clock adjustment must not rewind either cursor
                return changed
            first = datetime.fromisoformat(cursor).replace(tzinfo=MSK).timestamp()
            cursor_week = period_key("week", first)
            last_week = db.setting("league_week")
            # Preserve an overdue legacy promotion on upgrade, before the new paid contests started.
            if last_week and last_week < cursor_week:
                boundary = period_bounds("week", first)[0]
                _settle_boundary(db, boundary, ("week",), True, False, now, game_summary, short_name, leagues)
            if not last_week or last_week < cursor_week:
                db.setting("league_week", cursor_week)
            if cursor == today:
                if not db.setting("ranking_prize_day"):
                    db.setting("ranking_prize_day", today)
                return changed
            next_day = date.fromisoformat(cursor) + timedelta(days=1)
            end = period_bounds("day", first)[1]
            kinds = ["day"]
            monday = next_day.weekday() == 0
            if monday:
                kinds.append("week")
            if next_day.day == 1:
                kinds.append("month")
            changed.update(_settle_boundary(db, end, kinds, monday, True, now, game_summary, short_name, leagues))
            if monday:
                db.setting("league_week", next_day.isoformat())
            db.setting("ranking_prize_day", next_day.isoformat())
