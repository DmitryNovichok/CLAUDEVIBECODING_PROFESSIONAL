"""Calendar and standings shared by the live competitions and their settlements."""
from datetime import datetime, timedelta, timezone


MSK = timezone(timedelta(hours=3), name="МСК")
PERIOD_PRIZES = {"day": (1000, 500, 250), "week": (5000, 2500, 1000), "month": (30000, 20000, 10000)}
LEAGUE_PRIZES = ((3000, 1500, 750), (5000, 2500, 1250), (10000, 5000, 2500), (15000, 7500, 3750))
# The advertised amounts are paid in full only on a board of a class-sized group.
# Smaller boards get a proportional share, so a tiny group cannot take full prizes for a single solve.
PRIZE_FULL_PARTICIPANTS = 30


def scaled_prizes(prizes, participants):
    """Prize amounts for a board with this many participants (pupils with more than 0 points)."""
    share = min(max(int(participants), 0), PRIZE_FULL_PARTICIPANTS)
    return [amount * share // PRIZE_FULL_PARTICIPANTS for amount in prizes]


def period_bounds(kind, ts):
    """Inclusive first and exclusive last instant of the Moscow calendar period."""
    date = datetime.fromtimestamp(ts, MSK).replace(hour=0, minute=0, second=0, microsecond=0)
    if kind == "day":
        start, end = date, date + timedelta(days=1)
    elif kind == "week":
        start = date - timedelta(days=date.weekday())
        end = start + timedelta(days=7)
    elif kind == "month":
        start = date.replace(day=1)
        end = (start + timedelta(days=32)).replace(day=1)
    else:
        raise ValueError(f"Unknown ranking period: {kind}")
    return int(start.timestamp()), int(end.timestamp())


def period_key(kind, ts):
    return datetime.fromtimestamp(period_bounds(kind, ts)[0], MSK).date().isoformat()


def rank_order(value, xp, display_name, sid):
    # The ID keeps namesakes tied on score and XP in the same order for every viewer.
    return -value, -xp, display_name, sid
