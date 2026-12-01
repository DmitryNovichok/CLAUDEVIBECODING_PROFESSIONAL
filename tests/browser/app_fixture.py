#!/usr/bin/env python3
"""Real HTTP app with only temporary synthetic accounts/bank for browser tests."""
import contextlib
import functools
import io
import json
import os
import shutil
import signal
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'tests')]
import server
import test_server as fixtures


def seed_market(helper, db, buyer):
    seller = helper.login('Рынков Продавец')
    sid = helper.req('GET', '/api/me', token=seller)[1]['sid']
    give = '/api/admin/gifts/give'
    assert helper.admin('POST', give, {'student_id': sid, 'gift': 'cake'})[0] == 200
    cake = helper.req('GET', '/api/gifts', token=seller)[1]['mine'][0]
    price = cake['mk_start'] + 20
    assert helper.admin('POST', give, {'student_id': buyer, 'gift': 'guitar', 'coins': price + server.buy_fee(price)})[0] == 200
    assert helper.req('POST', '/api/gifts/list', {'id': cake['id'], 'buy_now': price}, seller)[0] == 200
    db.x('UPDATE gifts SET seen=1 WHERE student_id=?', (buyer,))
    db.x('UPDATE coins SET seen=1 WHERE student_id=?', (buyer,))
    guitar = db.q("SELECT id FROM gifts WHERE student_id=? AND gift='guitar'", (buyer,), one=True)['id']
    now = time.time()
    for i, (days, amount) in enumerate(((10, 120), (10, 120), (1, 170), (1, 170), (0, 190), (0, 190))):
        db.x("""INSERT INTO market_deals(gift_id, ts, gift, mkey, tier, price, signal, ref, seller, buyer, bidders)
                VALUES(?,?,'guitar','guitar',?,?,60,120,?,?,1)""",
             (1000 + i, now - days * 86400, server.gift_rarity('guitar')['k'], amount, 100 + i, 200 + i))
    rare = json.dumps({"n": 1, "bg": "mint", "sym": "dot", "fx": "classic", "pose": "stand"})
    dragon = db.x("""INSERT INTO gifts(student_id,gift,ts,uniq,kind,seen,appraisal_base,upgrade_paid,
                     legacy_quote_key,legacy_worth) VALUES(?,'dragon',?,?,'box',1,4665,3895,'dragon:rare',3869)""",
                  (buyer, now - 86400, rare))
    for i in range(3):
        db.x("""INSERT INTO market_deals(gift_id,ts,gift,mkey,price,seller,buyer)
                VALUES(?,?,'dragon','dragon:rare',943,?,?)""", (2000+i, now, 300+i, 400+i))
    server._MKT_TYP['day'] = None
    return {'lot': cake['id'], 'price': price, 'sellerSid': sid, 'guitar': guitar, 'dragon': dragon}


def main():
    # The application and its real routes run unmodified. Only its data directory,
    # content fixture and clock-dependent waiting threshold are test-specific.
    count = int(os.environ.get('EGE_SYNTHETIC_TASKS', len(fixtures.BANK['tasks'])))
    if not 5 <= count <= 20000:
        raise ValueError('Synthetic task count must be 5..20000')
    for i in range(max(0, count - len(fixtures.BANK['tasks']))):
        fixtures.BANK['tasks'].append({'id': f'b:fixture-{i}', 'n': i % 27 + 1,
            'src': 'b', 'html': f'<p>Синтетическое условие {i}</p>', 'ans': '42',
            'att': []})
    fixtures.BANK['tasks'][0]['att'] = [{'name': 'sample.txt', 'href': 'media/b/assets/sample.txt'}]
    handout = os.environ.get('EGE_SYNTHETIC_HANDOUT') == '1'
    if handout:
        from handout_sample import handout_tasks
        fixtures.BANK['tasks'].extend(handout_tasks())
    with contextlib.redirect_stdout(io.StringIO()):
        fixtures.ServerTest.setUpClass()
        # Browser pages keep SSE connections open. Synthetic request threads must
        # not keep this disposable fixture alive after its owner terminates it.
        fixtures.ServerTest.httpd.daemon_threads = True
        helper = fixtures.ServerTest()
        helper.setUp()
        tmp = fixtures.ServerTest.tmp
        # The unavailable-service UI case must never contact a host's real runner.
        import buglab_verifier
        buglab_verifier.Client = functools.partial(buglab_verifier.Client, path=str(tmp / 'absent-verifier.sock'))
        for name in set(server.SITE_FILES) | {'admin-login.js', 'teacher-gate.html'}:
            source = ROOT / name
            if source.is_file():
                target = tmp / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)
        for name in ('vendor', 'min', 'course', 'pycourse'):
            shutil.copytree(ROOT / name, tmp / name, dirs_exist_ok=True)
        shutil.copytree(ROOT / 'arduino', tmp / 'arduino', dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('source'))
        runtime = Path(__file__).parent / 'node_modules/pyodide'
        if (runtime / 'pyodide.js').is_file():
            shutil.copytree(runtime, tmp / 'vendor/pyodide', dirs_exist_ok=True)
        file = tmp / 'media/b/assets/sample.txt'
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text('10\n20\n12\n', encoding='utf-8')
        if handout:
            shutil.copy2(Path(__file__).parent / 'assets/handout-network.png', file.parent)
        server.APP.bank.ensure()
        db = server.APP.db
        now = time.time()
        teachers = []
        for email_ok, moderation in ((0, 'pending'), (1, 'pending'), (0, 'approved'), (1, 'approved')):
            key = f'fixture-{email_ok}-{moderation}'
            tid = db.x("""INSERT INTO teachers(name,login,pw,invite,created,email,email_ok,
                moderation,consent_ver,until) VALUES(?,?,?,?,?,?,?,?,?,?)""",
                ('Учитель Пример', key, server.hash_pw('synthetic-password'), key, now,
                 key+'@example.invalid', email_ok, moderation, server.LEGAL_VERSION, now+86400))
            db.x('INSERT INTO admin_sessions(token,expires,teacher_id) VALUES(?,?,?)', (key, now+3600, tid))
            teachers.append({'cookie': key, 'id': tid, 'email_ok': bool(email_ok), 'moderation': moderation})
        token = helper.login('Учебный Ученик')
        status, pupil = helper.req('GET', '/api/me', token=token)
        assert status == 200
        db.x('UPDATE teachers SET consent_ver=? WHERE is_main=1', (server.LEGAL_VERSION,))
        status, main_teacher = helper.admin('GET', '/api/admin/me')
        assert status == 200 and main_teacher['is_main']
        market = seed_market(helper, db, pupil['sid']) if os.environ.get('EGE_SYNTHETIC_MARKET') == '1' else None
        # Real entitlement checks still run; this synthetic pupil can open learning UI.
        db.setting('course_pw', server.hash_pw('fixture-only-course-password'))
        db.setting('pyc_pw', server.hash_pw('fixture-only-pyc-password'))
        db.setting('lab_pw', server.hash_pw('fixture-only-lab-password'))
        db.setting('ard_pw', server.hash_pw('fixture-only-arduino-password'))
        db.x('UPDATE students SET lab=1, course=1, pyc=1 WHERE id=?', (pupil['sid'],))
        participants = []
        ready = teachers[-1]
        for name in ('Совместный Ученик Один', 'Совместный Ученик Два'):
            status, body = helper.req('POST', '/api/login', {
                'mode': 'register', 'consent': True, 'code': ready['cookie'],
                'name': name, 'new_password': 'synthetic-student-password'})
            assert status == 200, body
            db.x('UPDATE students SET lab=1 WHERE id=?', (body['sid'],))
            participants.append({'token': body['token'], 'sid': body['sid']})
        if market:
            # The first pupil of the other teacher can just afford the main teacher's pupil's cake.
            amount = market['price'] + server.buy_fee(market['price'])
            db.x("INSERT INTO coins(student_id,ts,delta,reason,seen) VALUES(?,?,?,'grant',1)",
                 (participants[0]['sid'], now, amount))
        status, lesson, _ = helper.creq('POST', '/api/admin/together/new',
            {'students': [s['sid'] for s in participants], 'mode': 'code'},
            cookie='egeadm=' + ready['cookie'])
        assert status == 200, lesson
        origin = f'http://127.0.0.1:{fixtures.ServerTest.port}'
        server.SITE_URL = origin
        # No real SMTP or external requests exist in this fixture.
        server.smtp_conf = lambda: None
    print(json.dumps({'origin': origin, 'teachers': teachers, 'principal': {'cookie': 'admtest', 'id': main_teacher['id']},
                      'student': {'token': token, 'sid': pupil['sid']},
                      # Teacher bank routes use canonical IDs; pupil routes expose opaque IDs.
                      'task': helper.pupil_code(token, 'b:5'), 'teacherTask': 'b:5', 'participants': participants,
                      'together': {'id': lesson['id']}, 'taskCount': len(fixtures.BANK['tasks']), 'market': market}), flush=True)
    stopped = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopped.set())
    signal.signal(signal.SIGINT, lambda *_: stopped.set())
    try:
        stopped.wait()
    finally:
        fixtures.ServerTest.httpd.shutdown()
        fixtures.ServerTest.httpd.server_close()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
