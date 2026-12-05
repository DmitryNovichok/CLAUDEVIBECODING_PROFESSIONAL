"""Compatibility and account isolation of pupil-facing task references with fixture data."""
import gzip
import hashlib
import http.client
import json
import time
import unittest
import unittest.mock

import pupil_task_codes
import server
import test_server as fixtures


class PupilTaskCodeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.ServerTest.setUpClass()
        cls.client = fixtures.ServerTest()

    @classmethod
    def tearDownClass(cls):
        fixtures.ServerTest.tearDownClass()

    def setUp(self):
        self.client.setUp()
        self.db = server.APP.db
        self.bank = server.APP.bank

    def get(self, path, token=None, **headers):
        if token:
            headers['Cookie'] = 'egest=' + token
        conn = http.client.HTTPConnection('127.0.0.1', self.client.port, timeout=5)
        try:
            conn.request('GET', path, headers=headers)
            r = conn.getresponse()
            data = r.read()
            if r.getheader('Content-Encoding') == 'gzip':
                data = gzip.decompress(data)
            return r.status, r.getheader('ETag'), data
        finally:
            conn.close()

    def test_saving_settings_never_drops_task_records_it_cannot_see(self):
        token = self.client.login('Настроев Олег')
        sid = self.client.req('GET', '/api/me', token=token)[1]['sid']
        gone = 'b:removed-from-bank'
        saved = {'fav': ['b:5', gone], 'notes': {'b:5': 'было', gone: 'заметка к убранному'}, 'skip': {gone: 1700000000}}
        self.db.x('UPDATE students SET prefs=? WHERE id=?', (json.dumps(saved), sid))
        def stored():
            return json.loads(self.db.q('SELECT prefs FROM students WHERE id=?', (sid,), one=True)['prefs'])

        # The pupil edits what they can see. The task absent from the bank keeps its records.
        code = self.client.pupil_code(token, 'b:5')
        status, _ = self.client.req('POST', '/api/progress', {'prefs': {'fav': [code], 'notes': {code: 'новая'}, 'skip': {}}}, token)
        self.assertEqual(status, 200)
        self.assertEqual(stored(), {'fav': ['b:5', gone], 'notes': {'b:5': 'новая', gone: 'заметка к убранному'},
                                    'skip': {gone: 1700000000}})
        # A task the pupil can see is removed from favourites as asked.
        self.assertEqual(self.client.req('POST', '/api/progress', {'prefs': {'fav': [], 'notes': {}, 'skip': {}}}, token)[0], 200)
        self.assertEqual(stored()['fav'], [gone])

        # Without a loaded bank nothing can be checked, so nothing is overwritten.
        before = stored()
        with unittest.mock.patch.object(self.bank, 'ensure', return_value=False):
            status, body = self.client.req('POST', '/api/progress', {'prefs': {'fav': [], 'notes': {}, 'skip': {}}}, token)
        self.assertEqual(status, 503, body)
        self.assertEqual(stored(), before)

    def test_catalogue_and_saved_work_are_account_scoped(self):
        a = self.client.login('Кодов Антон')
        b = self.client.login('Кодов Борис')
        second_session = self.client.req('POST', '/api/login', {'mode': 'login', 'name': 'Кодов Антон', 'password': 'secret1'})[1]['token']
        self.assertNotEqual(a, second_session)
        path = '/data/bank.js'
        status, tag, first = self.get(path, a, **{'Accept-Encoding': 'gzip'})
        self.assertEqual(status, 200)
        self.assertEqual(self.get(path, second_session), (200, tag, first))
        self.assertEqual(self.get(path, second_session, **{'If-None-Match': tag})[0], 304)
        status, other_tag, other = self.get(path, b, **{'If-None-Match': tag})
        self.assertEqual(status, 200)
        self.assertNotEqual(tag, other_tag)
        self.assertIn(b'locked', self.get(path)[2])
        def catalogue(data):
            return json.loads(data[data.index(b'{'):data.rindex(b'}') + 1])
        def refs(cat):
            return {task['id'] for page in cat['tasks'] for task in [page, *page.get('parts', [])]}
        aa, bb = catalogue(first), catalogue(other)
        self.assertNotEqual(aa['owner'], bb['owner'])
        self.assertEqual(len(refs(aa)), len(self.bank.tasks))
        self.assertTrue(refs(aa).isdisjoint(refs(bb)))
        personal = self.client.pupil_code(a, 'b:5')
        other_code = self.client.pupil_code(b, 'b:5')
        self.assertIn(personal, refs(aa))
        for ref in (other_code, self.bank.stored_pid('b:5'), 'b:5'):
            self.assertEqual(self.client.req('GET', '/api/solution?task=' + ref, token=a)[0], 404)
            self.assertEqual(self.client.req('GET', '/api/html?ids=' + ref, token=a)[1]['html'], {})
        self.assertEqual(self.client.req('POST', '/api/solution', {'task': personal, 'code': 'print(123)'}, a)[0], 200)
        self.assertEqual(self.client.req('GET', '/api/solution?task=' + personal, token=second_session)[1]['code'], 'print(123)')
        self.assertEqual(self.client.req('GET', '/api/solution?task=' + other_code, token=b)[1]['code'], '')

    def test_rollout_preserves_existing_work_and_revokes_only_the_matching_session(self):
        owner = self.client.login('Переходов Олег')
        neighbor = self.client.login('Переходов Никита')
        sid = self.client.req('GET', '/api/me', token=owner)[1]['sid']
        other_sid = self.client.req('GET', '/api/me', token=neighbor)[1]['sid']
        old = self.bank.stored_pid('b:5')
        code = self.client.pupil_code(owner, 'b:5')
        already = time.time() - 90
        self.db.x('INSERT INTO solutions VALUES(?,?,?,?)', (sid, 'b:5', 'print(456)', already))
        self.db.x('INSERT INTO solution_drafts VALUES(?,?,?,?,?)', (sid, 'b:5', 'training', 'unfinished', already))
        self.db.x('UPDATE students SET prefs=? WHERE id=?', (json.dumps({'fav': ['b:5']}), sid))
        self.db.x('INSERT INTO exams(id,student_id,started,tasks,save_protocol) VALUES(?,?,?,?,1)',
                  ('pending-rollout', sid, already, json.dumps(['b:5'])))
        self.db.x('DELETE FROM settings WHERE key=?', ('pupil_task_codes_v1',))
        fingerprint = hashlib.sha256(neighbor.encode()).hexdigest()
        pupil_task_codes.prepare_upgrade(self.db, denied_fingerprint=fingerprint)
        self.assertEqual(self.client.req('GET', '/api/me', token=neighbor)[0], 401)
        self.assertEqual(self.client.req('GET', '/api/me', token=owner)[0], 200)
        me = json.loads(self.get('/api/me', owner, **{'X-Task-Code-Migration': '1'})[2])
        self.assertEqual(me['old_task_refs'], {old: code})
        self.assertEqual(me['prefs']['fav'], [code])
        self.assertEqual(pupil_task_codes.legacy_references(self.db, self.bank, other_sid), {})
        self.assertEqual(self.client.req('GET', '/api/solution?task=' + code, token=owner)[1]['code'], 'print(456)')
        self.assertEqual(self.db.q('SELECT code FROM solution_drafts WHERE student_id=?', (sid,), one=True)['code'], 'unfinished')
        self.db.x('INSERT INTO solutions VALUES(?,?,?,?)', (sid, 'b:6', 'post-upgrade', already))
        pupil_task_codes.prepare_upgrade(self.db, denied_fingerprint=fingerprint)
        self.assertEqual(pupil_task_codes.legacy_references(self.db, self.bank, sid), {old: code})
        result = self.client.req('POST', '/api/exam/finish', {'exam_id': 'pending-rollout',
            'answers': [{'task': old, 'answer': '12'}]}, owner)[1]
        self.assertEqual((result['primary'], result['results'][0]['task']), (1, code))
        stored = json.loads(self.db.q('SELECT result FROM exams WHERE id=?', ('pending-rollout',), one=True)['result'])
        self.assertEqual(stored['results'][0]['task'], old)
        view = self.client.req('GET', '/api/exam/view?id=pending-rollout', token=owner)[1]
        self.assertEqual((view['results'][0]['task'], view['results'][0]['mine']), (code, '12'))
