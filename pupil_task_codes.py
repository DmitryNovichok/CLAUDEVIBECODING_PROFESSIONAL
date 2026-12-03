"""External task references for one pupil. Database keys and the teacher's catalogue stay stable."""
from contextvars import ContextVar
from functools import lru_cache
import gzip
import hashlib
import hmac
import re
import secrets
import time

viewer = ContextVar('task_code_pupil', default=None)
PUBLIC_ID_FIELD = re.compile(rb'("id":")(t[0-9a-f]{14})(")')


class PupilTaskCodes:
    def __init__(self, secret, legacy_ids=(), raw=b'', etag=''):
        self.secret = secret
        self.legacy_ids = tuple(legacy_ids)
        self.raw = raw
        self.etag = etag
        # Keep only a bounded number of catalogues and reverse indexes in memory.
        self.key = lru_cache(maxsize=256)(self._key)
        self.reverse = lru_cache(maxsize=48)(self._reverse)
        self.compressed = lru_cache(maxsize=8)(self._compressed)

    def _key(self, sid):
        return hmac.digest(self.secret, b'pupil-task/v1\0' + str(sid).encode('ascii'), 'sha256')

    def code(self, sid, legacy):
        return 'p' + hashlib.blake2s(legacy.encode('ascii'), key=self.key(sid), digest_size=12).hexdigest()

    def _reverse(self, sid):
        return {self.code(sid, old): old for old in self.legacy_ids}

    def cache_tag(self, sid):
        tag = hmac.digest(self.key(sid), self.etag.encode('ascii'), 'sha256')[:16].hex()
        return '"' + tag + '"'

    def _compressed(self, sid):
        def replace(m):
            return m[1] + self.code(sid, m[2].decode('ascii')).encode('ascii') + m[3]
        body = PUBLIC_ID_FIELD.sub(replace, self.raw)
        body = body.replace(b'window.EGE_BANK = {', b'window.EGE_BANK = {"owner":%d,' % sid, 1)
        return gzip.compress(body, compresslevel=5, mtime=0)


def prepare_upgrade(db, *, denied_fingerprint):
    """Snapshot only references owned before the upgrade, and revoke the reported credential."""
    with db.transaction():
        if db.setting('pupil_task_codes_v1'):
            return
        conn = db.conn
        conn.execute("""CREATE TABLE IF NOT EXISTS pupil_old_task_refs(
                     student_id INTEGER NOT NULL, ref TEXT NOT NULL,
                     PRIMARY KEY(student_id, ref)) WITHOUT ROWID""")
        conn.execute("""CREATE TRIGGER IF NOT EXISTS pupil_old_refs_delete AFTER DELETE ON students
                     BEGIN DELETE FROM pupil_old_task_refs WHERE student_id=OLD.id; END""")
        for table in ('attempts', 'solution_history', 'solution_drafts', 'solutions', 'activity', 'bank_html_seen'):
            conn.execute(f"""INSERT OR IGNORE INTO pupil_old_task_refs
                         SELECT student_id, task_id FROM {table} WHERE task_id IS NOT NULL""")
        conn.execute("""INSERT OR IGNORE INTO pupil_old_task_refs
                     SELECT e.student_id, j.value FROM exams e,
                     json_each(CASE WHEN json_valid(e.tasks) THEN e.tasks ELSE '[]' END) j
                     WHERE e.finished IS NULL AND j.type='text'""")
        conn.execute("""INSERT OR IGNORE INTO pupil_old_task_refs
                     SELECT s.id, j.value FROM students s JOIN assignments a ON a.class_id=s.class_id,
                     json_each(CASE WHEN json_valid(a.tasks) THEN a.tasks ELSE '[]' END) j
                     WHERE (a.student_id IS NULL OR a.student_id=s.id) AND a.closed IS NULL AND j.type='text'""")
        for key, column in (('fav', 'value'), ('notes', 'key'), ('skip', 'key')):
            conn.execute(f"""INSERT OR IGNORE INTO pupil_old_task_refs
                         SELECT s.id, j.{column} FROM students s,
                         json_each(CASE WHEN json_valid(s.prefs) THEN s.prefs ELSE '{{}}' END, '$.{key}') j
                         WHERE typeof(j.{column})='text'""")
        # Only the fingerprint is shipped. Other sessions, passwords and learning records are untouched.
        for row in conn.execute("SELECT id,token FROM student_sessions WHERE ended IS NULL AND token IS NOT NULL").fetchall():
            if hashlib.sha256(row['token'].encode()).hexdigest() == denied_fingerprint:
                conn.execute('UPDATE student_sessions SET ended=? WHERE id=?', (time.time(), row['id']))
        for row in conn.execute("SELECT id,token FROM students WHERE token IS NOT NULL").fetchall():
            if hashlib.sha256(row['token'].encode()).hexdigest() == denied_fingerprint:
                conn.execute('UPDATE students SET token=? WHERE id=?', (secrets.token_urlsafe(24), row['id']))
        db.setting('pupil_task_codes_v1', str(time.time()))


def legacy_references(db, bank, sid):
    """Old browser drafts can be re-keyed only for this pupil's recorded tasks."""
    old = {}
    for row in db.q('SELECT ref FROM pupil_old_task_refs WHERE student_id=?', (sid,)):
        real = bank.stored_real(row['ref'])
        if real not in bank.tasks:
            continue
        # Old drafts belong to the exact card issued, including a partial game.
        card = bank.tasks[real]
        parent = real if card.get('parts') else card.get('group') or real
        task = bank.tasks.get(parent) or {}
        for tid in (parent, *(p['id'] for p in task.get('parts', []))):
            legacy = bank.stored_pid(tid)
            old[legacy] = bank.codes.code(sid, legacy)
    return old
