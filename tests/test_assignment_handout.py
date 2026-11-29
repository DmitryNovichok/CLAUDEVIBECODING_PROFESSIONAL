"""HTTP boundary for the answer-free handout; PDF layout is tested separately."""
import http.client
import json
import unittest
from unittest.mock import patch
from urllib.parse import unquote

import assignment_handout
from economy import financial_path
import server
from test_teacher_work_boundary import TeacherWorkFixture


class AssignmentHandoutTests(TeacherWorkFixture, unittest.TestCase):
    def pdf(self, *, query='', body=None, cookie=None):
        con = http.client.HTTPConnection('127.0.0.1', self.client.port, timeout=15)
        try:
            headers = {'X-Forwarded-For': '203.0.113.9'}
            if cookie:
                headers['Cookie'] = cookie
            payload = None
            if body is not None:
                headers['Content-Type'] = 'application/json'
                headers['Origin'] = f'http://127.0.0.1:{self.client.port}'
                payload = json.dumps(body)
            con.request('POST' if body is not None else 'GET', '/api/admin/asg/pdf' + query, payload, headers)
            res = con.getresponse()
            return res.status, dict(res.getheaders()), res.read()
        finally:
            con.close()

    def test_whole_batch_authorized_before_rendering(self):
        token = self.db.q('SELECT token FROM students WHERE id=?', (self.sid,), one=True)['token']
        with patch.object(assignment_handout, 'render_handout') as render:
            for cookie in (None, 'egest=' + token):
                self.assertIn(self.pdf(query=f'?id={self.aid}', cookie=cookie)[0], (401, 403))
                self.assertIn(self.pdf(body={'tasks': ['b:5']}, cookie=cookie)[0], (401, 403))
            for query in (f'?id={self.other_aid}', f'?ids={self.aid},{self.other_aid}', '?id=9999999'):
                self.assertEqual(self.pdf(query=query, cookie=self.cookie)[0], 404)
            self.assertEqual(self.pdf(query='?ids=1,oops', cookie=self.cookie)[0], 400)
            self.assertEqual(self.pdf(body={'tasks': ['b:5', 'missing']}, cookie=self.cookie)[0], 409)
            self.assertEqual(self.pdf(body={'tasks': []}, cookie=self.cookie)[0], 400)
            render.assert_not_called()

    def test_expired_teacher_can_still_print_without_issuing_work(self):
        self.db.x('UPDATE teachers SET until=1 WHERE id=?', (self.tid,))
        with patch.object(assignment_handout, 'render_handout', return_value=b'%PDF-handout'):
            self.assertEqual(self.pdf(query=f'?id={self.aid}', cookie=self.cookie)[0], 200)
            self.assertEqual(self.pdf(body={'tasks': ['b:5']}, cookie=self.cookie)[0], 200)
        st, _, _ = self.request('POST', 'assignment/save',
                                {'class_id': self.cid, 'title': 'Закрыто', 'tasks': ['b:5']})
        self.assertEqual(st, 402)

    def test_material_is_from_pupil_bank_and_different_orders_are_distinct(self):
        ordered = self.work(self.cid, title='Лист', tasks=['b:g', 'b:5'])
        same = self.work(self.cid, title='Лист', tasks=['b:g', 'b:5'])
        reversed_order = self.work(self.cid, title='Лист', tasks=['b:5', 'b:g'])
        self.db.x('INSERT INTO solution_history(student_id,task_id,code,ts,assignment_id) VALUES(?,?,?,1,?)',
                  (self.sid, 'b:5', 'SAVED_PUPIL_CODE', ordered))
        bank = server.APP.bank
        with patch.dict(bank.tasks['b:5'], ans='PRIVATE_ANSWER', sol='PRIVATE_SOLUTION', tsol='PRIVATE_TEACHER',
                        video={'url': 'PRIVATE_VIDEO'}), patch.object(
                assignment_handout, 'render_handout', return_value=b'%PDF-test-boundary') as render:
            st, headers, body = self.pdf(query=f'?ids={ordered},{same},{reversed_order}', cookie=self.cookie)
            self.assertEqual((st, body), (200, b'%PDF-test-boundary'))
            self.assertEqual(headers['Content-Type'], 'application/pdf')
            self.assertIn('no-store', headers['Cache-Control'])
            self.assertIn("filename*=UTF-8''Лист.pdf", unquote(headers['Content-Disposition']))
            title, variants, _ = render.call_args.args
            self.assertEqual(title, 'Лист')
            self.assertEqual([[t['n'] for t in v] for v in variants], [['19–20', '5'], ['5', '19–20']])
            for variant in variants:
                for task in variant:
                    self.assertEqual(set(task), {'n', 'html', 'attachments'})
            material = json.dumps(variants, ensure_ascii=False)
            self.assertIn('Игра', material)
            self.assertNotIn('PRIVATE_', material)
            self.assertNotIn('SAVED_PUPIL_CODE', material)
            self.assertNotIn(self.db.q('SELECT name FROM students WHERE id=?', (self.sid,), one=True)['name'], material)

    def test_draft_order_and_subquestions_without_issuing_work(self):
        # Chromium must run outside the shared JSON/SQLite transaction.
        self.assertFalse(financial_path('/api/admin/asg/pdf'))
        before = self.db.q('SELECT COUNT(*) n FROM assignments', one=True)['n']
        with patch.object(assignment_handout, 'render_handout', return_value=b'%PDF-draft') as render:
            data = {'title': 'Черновик', 'tasks': ['b:5', 'b:g20', 'b:g', 'b:g19'],
                    'answers': 'DRAFT_ANSWER', 'html': '<b>INJECTED_BODY</b>'}
            self.assertEqual(self.pdf(body=data, cookie=self.cookie)[0], 200)
            title, variants, _ = render.call_args.args
            self.assertEqual((title, [t['n'] for t in variants[0]]), ('Черновик', ['5', '19–20']))
            self.assertNotIn('INJECTED_BODY', str(variants))
            self.assertNotIn('DRAFT_ANSWER', str(variants))
            self.assertEqual(self.db.q('SELECT COUNT(*) n FROM assignments', one=True)['n'], before)
            self.db.x('UPDATE teachers SET authored=0 WHERE id=?', (self.tid,))
            self.assertEqual(self.pdf(body={'tasks': ['b:6']}, cookie=self.cookie)[0], 409)
            self.db.x("UPDATE assignments SET kind='lab13' WHERE id=?", (self.aid,))
            self.assertEqual(self.pdf(query=f'?id={self.aid}', cookie=self.cookie)[0], 400)
            self.assertEqual(render.call_count, 1)


if __name__ == '__main__':
    unittest.main()
