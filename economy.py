"""Atomic economic operations. Pricing/thermostat rules remain in server.py for now."""
from functools import wraps

# Called on rollback: in-memory projections must never retain uncommitted values.
on_rollback = lambda: None


def atomic(fn):
    @wraps(fn)
    def wrapped(db, *args, **kwargs):
        with db.lock:
            try:
                with db.transaction():
                    return fn(db, *args, **kwargs)
            except BaseException:
                on_rollback()
                raise
    return wrapped


def financial_path(path):
    # These JSON workflows also read, modify and write shared state.
    return (path.startswith(('/api/asg/', '/api/exam/', '/api/duel/'))
            or (path.startswith('/api/admin/asg/') and path not in ('/api/admin/asg/archive', '/api/admin/asg/pdf'))
            or path.startswith('/api/admin/batch/')
            or path in ('/api/teacher/signup', '/api/teacher/guest', '/api/admin/teacher/delete',
                        '/api/solution', '/api/assignments', '/api/admin/assignment/save', '/api/admin/assignment/lab13',
                        '/api/admin/assignment/delete', '/api/admin/class/delete', '/api/admin/class/members',
                        '/api/admin/class/weak')
            or path.startswith('/api/gifts') or path in ('/api/forbes', '/api/freeze/buy')
            or path.startswith('/api/admin/gifts')
            or path in ('/api/admin/bank', '/api/admin/thermo', '/api/admin/promo'))


class Rejected(Exception):
    pass


def atomic_response(handler, db, run, before_send=None, after_rollback=None, before_transaction=None):
    # Send HTTP success only AFTER durable commit. A disconnect cannot undo a sale.
    send = handler.send_json
    response = []
    def capture(obj, code=200, extra=None):
        response[:] = [obj, code, extra]
    handler.send_json = capture
    try:
        with db.lock:
            if before_transaction:
                before_transaction(db)
            try:
                with db.transaction():
                    run()
                    if not response:
                        raise RuntimeError('transactional endpoint did not return JSON')
                    if response[1] >= 400:
                        raise Rejected()
            except Rejected:
                try:
                    on_rollback()
                finally:
                    if after_rollback:
                        after_rollback()
            except BaseException:
                try:
                    on_rollback()
                finally:
                    if after_rollback:
                        after_rollback()
                raise
    finally:
        handler.send_json = send
    if before_send:
        before_send()
    return send(response[0], response[1], response[2])


def thermostat_goal(avg, med, target, *, idx, earn, fee):
    """Demand/wealth-driven targets; no fixed prices, balances or payouts."""
    r, m = avg / target, (avg + med) / 2 / target
    return {'idx': min(idx[1], max(idx[0], m ** 0.5 if m > 0 else idx[0])),
            'earn': min(earn[1], max(earn[0], r ** -0.7 if r > 0 else earn[1])),
            'fee': round(fee[0] + (fee[1] - fee[0]) * min(1, max(0, (r - 0.6) / 1.4)), 3)}
