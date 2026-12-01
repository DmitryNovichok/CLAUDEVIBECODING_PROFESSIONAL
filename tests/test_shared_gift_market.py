"""HTTP regressions for pupils trading across independently managed classrooms."""
import time
from urllib.parse import urlencode

import server
from test_teacher_students_boundary import TwoTeacherFixture


class SharedGiftMarketTest(TwoTeacherFixture):
    def wallet(self, token, after=None):
        path = '/api/gifts'
        if after is not None:
            path += '?' + urlencode({'market_after': after})
        status, data = self.client.req('GET', path, token=token)
        self.assertEqual(status, 200, data)
        return data

    def action(self, token, action, **data):
        return self.client.req('POST', '/api/gifts/' + action, data, token)

    def fund(self, sid, amount):
        self.db.x("INSERT INTO coins(student_id,ts,delta,reason) VALUES(?,?,?,'grant')",
                  (sid, time.time(), amount))

    def tea(self, sid):
        return self.db.x("INSERT INTO gifts(student_id,gift,ts) VALUES(?,'tea',?)", (sid, time.time()))

    def test_public_fixed_price_sale_preserves_private_gifts_and_contacts(self):
        self.db.x('UPDATE students SET no_rank=1, class_id=NULL WHERE id=?', (self.sid,))
        self.fund(self.foreign, 100)
        self.fund(self.peer, 1000)
        giver = server.session_new(self.db, self.peer, '198.51.100.24', 'synthetic', False)
        self.assertEqual(self.action(giver, 'buy', gift='tea', to=self.sid, note='Private dedication')[0], 200)
        original = self.wallet(self.session)['mine'][0]
        offer = original['id']
        self.assertEqual(original['from'], server.short_name(self.row(self.peer)['name']))
        gifted_at = time.time() - 3600
        self.db.x('UPDATE gifts SET ts=? WHERE id=?', (gifted_at, offer))
        old_notices = self.client.req('GET', '/api/notices', token=self.session)[1]['items']
        self.assertTrue(any(x.get('note') == 'Private dedication' and x['ts'] == gifted_at for x in old_notices))
        private = self.tea(self.sid)
        status, listed = self.action(self.session, 'list', id=offer, start=30, buy_now=30)
        self.assertEqual(status, 200, listed)

        wallet = self.wallet(self.other_session)
        lots = {lot['id']: lot for lot in wallet['market']}
        self.assertIn(offer, lots)
        self.assertNotIn(private, lots)
        lot = lots[offer]
        self.assertEqual((lot['mine'], lot['buy_now']), (False, 30))
        self.assertTrue({'student_id', 'teacher_id', 'class_id', 'bid_sid', 'from_sid', 'paid', 'note', 'email'}.isdisjoint(lot))
        self.assertIsNone(lot.get('quick'))
        self.assertNotIn('Private dedication', str(lot))
        self.assertNotIn(self.row(self.sid)['name'], str(lot))
        self.assertNotIn(self.sid, {m['sid'] for m in wallet['mates']})
        self.assertEqual(self.action(self.other_session, 'buy', gift='tea', to=self.sid)[0], 404)
        self.assertEqual(self.client.req('GET', f'/api/profile?sid={self.sid}', token=self.other_session)[0], 404)
        for action in ('list', 'unlist', 'sell'):
            self.assertEqual(self.action(self.other_session, action, id=offer)[0], 404)
        self.assertEqual(self.action(self.session, 'mbuy', id=offer, price=30)[0], 404)

        status, sale = self.action(self.other_session, 'mbuy', id=offer, price=30)
        self.assertEqual(status, 200, sale)
        self.assertEqual((sale['bought'], sale['game']['coins']), (True, 100 - 30 - server.buy_fee(30)))
        self.assertEqual(self.wallet(self.session)['coins'], listed['get'])
        bought = next(g for g in self.wallet(self.other_session)['mine'] if g['id'] == offer)
        self.assertEqual(bought['paid'], 30)
        self.assertNotIn('Private dedication', str(bought))
        self.assertNotIn(original['from'], str(bought))
        self.assertEqual(bought['market'], server.short_name(self.row(self.sid)['name']))
        notices = self.client.req('GET', '/api/notices', token=self.other_session)[1]['items']
        self.assertFalse(any(n['k'] == 'gift' and n.get('id') == offer and n['ts'] == gifted_at for n in notices))
        self.assertNotIn(original['from'], str(notices))
        provenance = self.db.q('SELECT from_sid, ts, market_ts FROM gifts WHERE id=?', (offer,), one=True)
        self.assertEqual((provenance['from_sid'], provenance['ts']), (self.peer, gifted_at))
        self.assertEqual(bought['ts'], provenance['market_ts'])
        self.assertEqual(self.wallet(giver)['bought_today'], 1)
        self.assertEqual(self.action(self.other_session, 'mbuy', id=offer, price=30)[0], 404)

    def test_foreign_bidders_get_refunds_and_win_at_expiry(self):
        peer = server.session_new(self.db, self.peer, '198.51.100.24', 'synthetic', False)
        for sid in (self.sid, self.peer):
            self.fund(sid, 100)
        offer = self.tea(self.foreign)
        self.assertEqual(self.action(self.other_session, 'list', id=offer, start=10)[0], 200)
        self.assertEqual(self.action(self.session, 'bid', id=offer, amount=10)[0], 200)
        self.assertEqual(self.wallet(self.session)['coins'], 90 - server.buy_fee(10))
        self.assertEqual(self.action(peer, 'bid', id=offer, amount=11)[0], 200)
        refunded = self.wallet(self.session)
        self.assertEqual(refunded['coins'], 100)
        self.assertEqual([e['delta'] for e in refunded['ledger'] if e['reason'] == 'bidback'], [10 + server.buy_fee(10)])

        self.db.x('UPDATE gifts SET auc_end=? WHERE id=?', (time.time() - 1, offer))
        server.market_expire(self.db)
        server.market_expire(self.db)
        winner = self.wallet(peer)
        self.assertIn(offer, [g['id'] for g in winner['mine']])
        self.assertEqual(winner['coins'], 89 - server.buy_fee(11))
        self.assertNotIn(offer, [g['id'] for g in self.wallet(self.other_session)['market']])
        deals = self.db.q('SELECT seller,buyer,price FROM market_deals WHERE gift_id=?', (offer,))
        self.assertEqual([tuple(r) for r in deals], [(self.foreign, self.peer, 11)])

    def test_pages_include_every_real_lot_and_exclude_demo_guest_and_teacher_lots(self):
        guest_tid = self.teacher('guest')
        self.db.x('UPDATE teachers SET guest=1 WHERE id=?', (guest_tid,))
        guest = self.pupil('Гостевой', guest_tid, None)
        demo = self.pupil('Пример', self.tid, self.cid)
        proxy = self.pupil('Преподаватель', self.tid, self.cid)
        self.db.x('UPDATE students SET name_key=? WHERE id=?', ('demo:' + self.key, demo))
        self.db.x('UPDATE students SET is_teacher=1 WHERE id=?', (proxy,))
        holders = [self.pupil('Продавец' + chr(0x410 + n), self.other_tid, self.other_cid) for n in range(9)]
        self.db.x('UPDATE students SET teacher_id=NULL, class_id=NULL WHERE id=?', (holders[0],))
        self.db.x('UPDATE students SET teacher_id=0, class_id=NULL WHERE id=?', (holders[1],))
        now = time.time()
        def seed(sid):
            return self.db.x("""INSERT INTO gifts(student_id,gift,ts,listed,listed_ts,auc_end,buy_now)
                VALUES(?,'tea',?,2,?,?,2)""", (sid, now, now, now + 3600))

        with self.db.transaction():
            hidden = [seed(sid) for sid in (demo, guest, proxy)]
            expected = [seed(holders[n % len(holders)]) for n in range(201)]
        self.addCleanup(self.db.x, 'DELETE FROM gifts WHERE id BETWEEN ? AND ?', (hidden[0], expected[-1]))
        first = self.wallet(self.session)
        self.assertEqual([g['id'] for g in first['market']], expected[:200])
        self.assertIsInstance(first['market_next'], str)
        # A purchase or withdrawal between page requests must not skip the next lot.
        self.db.x('UPDATE gifts SET listed=NULL, listed_ts=NULL, auc_end=NULL, buy_now=NULL WHERE id=?', (expected[199],))
        second = self.wallet(self.session, first['market_next'])
        self.assertEqual([g['id'] for g in second['market']], expected[200:])
        self.assertIsNone(second['market_next'])
        self.assertEqual(self.client.req('GET', '/api/gifts?market_after=bad', token=self.session)[0], 400)
        self.fund(self.sid, 100)
        for sid, gift_id in zip((demo, guest, proxy), hidden):
            self.assertEqual(self.action(self.session, 'bid', id=gift_id, amount=2)[0], 404)
            self.assertEqual(self.action(self.session, 'mbuy', id=gift_id, price=2)[0], 404)
            session = server.session_new(self.db, sid, '198.51.100.25', 'synthetic', False)
            self.assertEqual(self.action(session, 'bid', id=expected[0], amount=2)[0], 403)
        self.assertEqual(self.wallet(self.session)['coins'], 100)
