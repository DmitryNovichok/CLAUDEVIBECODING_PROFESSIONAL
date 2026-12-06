"""Тесты сервера: python -m unittest discover tests

Поднимают server.py на свободном порту с временной базой и маленьким банком заданий.
"""
import http.client
import datetime
import gzip
import os
import json
import math
import re
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
from urllib.parse import quote
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402

BANK = {
    "generated": "test",
    "banks": [{"id": "b", "title": "Тест", "count": 4}],
    "tasks": [
        {"id": "b:5", "n": 5, "bank": "b", "html": "<p>Пять</p>", "ans": "12", "sol": "<p>решение</p>",
         "link": "https://kompege.ru/task?id=5", "video": {"yt": "abc"},
         "att": [{"name": "5_7831_1698406948.xlsx", "href": "media/b/assets/x.xlsx"}]},
        {"id": "b:6", "n": 6, "bank": "b", "ans": "7", "src": "КомпЕГЭ · Джобс 14.05.2022",
         "html": '<p>Шесть, как в <a href="https://openfipi.devinf.ru/task/B9FC0F">задании 19</a>, автор <a href="https://vk.com/a">А.</a></p>'},
        {"id": "b:27", "n": 27, "bank": "b", "html": "<p>Двадцать семь</p>", "ans": "10 20", "src": "КомпЕГЭ · Демоверсия 2025"},
        {"id": "fip:02143E", "n": 3, "bank": "fip_bank", "ans": "1",
         "html": '<p><img src="../fip_bank/assets/0079D4-08bc5d/a.gif"> <a href="../fip_bank/files/ege/3/02143E.zip">Скачать</a></p>',
         "att": [{"name": "02143E.zip", "href": "../fip_bank/files/ege/3/02143E.zip"},
                 {"name": "BAD001.zip", "href": "../fip_bank/files/ege/9/BAD001.zip"}]},
        {"id": "b:g", "n": 19, "bank": "b", "html": "<p>Игра</p>",
         "parts": [{"id": "b:g19", "n": 19, "ans": "3"}, {"id": "b:g20", "n": 20, "ans": "4"}]},
    ],
}


def fmt_day(ts):
    return time.strftime("%Y-%m-%d", time.localtime(ts))


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.saved_rewards = server.TASK_BTC
        server.TASK_BTC = {n: server.Fraction(n, 10) for n in range(1, 28)}  # synthetic policy, never production values
        cls.tmp = Path(tempfile.mkdtemp())
        (cls.tmp / "data").mkdir()
        (cls.tmp / "data" / "bank.js").write_text("window.EGE_BANK = " + json.dumps(BANK) + ";", encoding="utf-8")
        (cls.tmp / "server_data").mkdir()
        (cls.tmp / "server_data" / "secret.txt").write_text("secret")
        # банк ФИПИ: картинка в папке с кодом задания, файлы — в zip, один архив битый
        fip = cls.tmp / "fip_bank"
        (fip / "assets" / "0079D4-08bc5d").mkdir(parents=True)
        (fip / "assets" / "0079D4-08bc5d" / "a.gif").write_bytes(b"GIF89a")
        (fip / "files" / "ege" / "3").mkdir(parents=True)
        (fip / "files" / "ege" / "9").mkdir(parents=True)
        import zipfile
        with zipfile.ZipFile(fip / "files" / "ege" / "3" / "02143E.zip", "w") as z:
            z.writestr("02143E.xls", b"XLSDATA")
            z.writestr("__MACOSX/._02143E.xls", b"junk")
            z.writestr("Задание 3.txt", b"1 2 3")
        (fip / "files" / "ege" / "9" / "BAD001.zip").write_text("<html>Ошибка</html>", encoding="utf-8")
        (cls.tmp / "vendor").mkdir()
        (cls.tmp / "vendor" / "ok.css").write_text("body{}")
        cls.saved = {k: getattr(server, k) for k in ("HERE", "DB_PATH", "BANK_JS", "EXTRA_BANK", "THINK_SEC_DEFAULT", "THINK_SEC_HARD",
                                                     "ACH_CLOCK", "BTC_RATE_FREE")}
        server.BTC_RATE_FREE = 10 ** 9      # курс монеты в тестах не плавает (кроме теста курса): учеников «онлайн» здесь много
        # «забавные» достижения (ночью, в обед, в выходные, 31 декабря…) зависят от часов — тесты идут в обычную среду, 10:00
        server.ACH_CLOCK = lambda ts: time.struct_time((2026, 3, 4, 10, 0, 0, 2, 63, -1))
        server.HERE = cls.tmp
        server.DB_PATH = cls.tmp / "server_data" / "trainer.db"
        server.BANK_JS = cls.tmp / "data" / "bank.js"
        server.EXTRA_BANK = cls.tmp / "data" / "egeshka_bank.json"   # своего авторского банка у тестов нет
        server.APP = server.App()
        server.APP.db.x("UPDATE teachers SET invite=? WHERE is_main=1", ("1234",))
        cls.seeded_promo = server.promo_get(server.APP.db)
        server.promo_set(server.APP.db, None)         # акция, засеянная при запуске, — только в своём тесте
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        server.TASK_BTC = cls.saved_rewards
        for k, v in cls.saved.items():
            setattr(server, k, v)
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self):
        server.TOURS_ON = True              # турниры на сайте закрыты, но их код проверяем (начатые доигрываются)
        server.LIVE.subs.clear()            # закрытые тестами живые соединения не должны двигать турниры в фоне
        server.THINK_SEC_DEFAULT = 0
        server.THINK_SEC_HARD = 0
        server.OPENED.m.clear()
        server.THROTTLE.fails.clear()
        server.CHECKS.recent.clear()
        server.CHECKS.per_task.clear()
        server._REG_LOG.clear()            # лимит регистраций с адреса считается для каждого теста заново
        server.APP.db.x("DELETE FROM reveal_log")
        server.APP.db.x("DELETE FROM exams")

    # ------------------------------------------------------------ помощники
    def req(self, method, path, body=None, token=None, raw_path=False, ip=None, hdrs=False, ua=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        headers = {"Content-Type": "application/json"}
        if ua:
            headers["User-Agent"] = ua
        if token:
            headers["X-Token"] = token
        if ip:
            headers["X-Forwarded-For"] = ip                # адрес ученика (сервер за прокси)
        c.request(method, path, body=json.dumps(body) if body is not None else None, headers=headers)
        r = c.getresponse()
        data = r.read()
        c.close()
        try:
            data = json.loads(data)
        except ValueError:
            pass
        return (r.status, data, r.getheader("Set-Cookie") or "") if hdrs else (r.status, data)

    @staticmethod
    def pupil_code(tok, real):
        sid = server.APP.db.q("SELECT student_id FROM student_sessions WHERE token=?", (tok,), one=True)["student_id"]
        bank = server.APP.bank
        return bank.codes.code(sid, bank.stored_pid(real))

    @staticmethod
    def pupil_real(sid, code):
        bank = server.APP.bank
        return bank.stored_real(bank.codes.reverse(sid).get(code))

    def real_for_token(self, token, code):
        sid = server.APP.db.q("SELECT student_id FROM student_sessions WHERE token=?", (token,), one=True)["student_id"]
        return self.pupil_real(sid, code)

    def public_bank(self, tok):
        """Метаданные и условия маленького тестового банка, загруженные порциями."""
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", "/data/bank.js", headers={"Cookie": "egest=" + tok})
        body = c.getresponse().read().decode()
        c.close()
        bank = json.loads(body[body.index("{"):body.rindex("}") + 1])
        self.assertNotIn('"html"', json.dumps(bank["tasks"], ensure_ascii=False))   # условия — только отдельно
        ids = [t['id'] for t in bank['tasks']]
        for offset in range(0, len(ids), 20):
            st, d = self.req("GET", '/api/html?ids=' + ','.join(ids[offset:offset + 20]), token=tok)
            self.assertEqual(st, 200)
            body += "\n/*html*/" + json.dumps(d, ensure_ascii=False)
        return body

    def login(self, name="Иванов Иван"):
        st, d = self.req("POST", "/api/login", {"mode": "register", "consent": True, "code": "1234", "name": name,
                                                "new_password": "secret1"})
        self.assertEqual(st, 200, d)
        return d["token"]

    # ------------------------------------------------------------ аккаунты
    def test_register_and_login_with_password(self):
        tok = self.login("Паролев Павел")
        st, d = self.req("POST", "/api/login", {"mode": "login", "name": "паролев  павел", "password": "secret1"})
        self.assertEqual(st, 200, d)                       # регистр и пробелы в ФИО не важны
        self.assertNotEqual(d["token"], tok)               # второй вход — своё устройство, свой токен; первый тоже действует
        self.assertEqual((self.req("GET", "/api/me", token=tok)[0], self.req("GET", "/api/me", token=d["token"])[1]["name"]),
                         (200, "Паролев Павел"))
        self.assertTrue(d["has_password"])
        st, d = self.req("POST", "/api/login", {"mode": "login", "name": "Паролев Павел", "password": "wrong"})
        self.assertEqual(st, 403)
        st, d = self.req("POST", "/api/login", {"mode": "register", "consent": True, "code": "1234", "name": "Паролев Павел",
                                                "new_password": "другой1"})
        self.assertEqual(st, 409)                          # чужой аккаунт кодом приглашения не перехватить
        st, d = self.req("POST", "/api/login", {"mode": "login", "name": "Нет Такого", "password": "x"})
        self.assertEqual(st, 404)
        st, d = self.req("POST", "/api/login", {"mode": "register", "consent": True, "code": "0000", "name": "Новый Ученик",
                                                "new_password": "secret1"})
        self.assertEqual(st, 403)                          # без верного кода не зарегистрироваться
        st, d = self.req("POST", "/api/login", {"mode": "register", "consent": True, "code": "1234", "name": "Новый Ученик",
                                                "new_password": "123"})
        self.assertEqual(st, 400)

    def test_old_student_without_password_keeps_progress(self):
        db = server.APP.db
        db.x("INSERT INTO students(name,name_key,token,created,last_seen) VALUES(?,?,?,?,?)",
             ("Старый Степан", "старый степан", "oldtok", time.time(), time.time()))
        sid = db.q("SELECT id FROM students WHERE name_key='старый степан'", one=True)["id"]
        db.x("INSERT INTO attempts(student_id,ts,task_id,n,score) VALUES(?,?,?,?,?)", (sid, time.time(), "b:5", 5, 1.0))
        st, d = self.req("GET", "/api/me", token="oldtok")
        self.assertFalse(d["has_password"])                # страница попросит задать пароль
        st, d = self.req("POST", "/api/login", {"mode": "login", "name": "Старый Степан", "password": ""})
        self.assertEqual((st, d.get("need")), (409, "set_password"))
        st, d = self.req("POST", "/api/login", {"mode": "register", "consent": True, "code": "1234", "name": "Старый Степан",
                                                "new_password": "secret1"})
        self.assertEqual(st, 200, d)
        self.assertEqual(d["sid"], sid)                    # тот же ученик — журнал на месте
        st, h = self.req("GET", "/api/history", token=d["token"])
        self.assertEqual(len(h["h"]), 1)

    def test_registration_limit_per_ip(self):
        server._REG_LOG.clear()
        server._REG_LOG["127.0.0.1"] = [time.time()] * server.REG_PER_HOUR_IP
        st, d = self.req("POST", "/api/login", {"mode": "register", "consent": True, "code": "1234", "name": "Лимитов Лев",
                                                "new_password": "secret1"})
        self.assertEqual(st, 429, d)
        server._REG_LOG.clear()
        self.login("Лимитов Лев")                         # через час (здесь — после очистки) снова можно

    def test_student_cookie_lifetime(self):
        def cookie(headers):
            c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
            c.request("POST", "/api/login", body=json.dumps({"mode": "register", "consent": True, "code": "1234",
                      "name": headers.pop("name"), "new_password": "secret1"}),
                      headers=dict({"Content-Type": "application/json"}, **headers))
            r = c.getresponse(); r.read(); c.close()
            return r.getheader("Set-Cookie")
        self.assertIn("Max-Age=%d" % (30 * 86400), cookie({"name": "Куков Карл"}))
        self.assertNotIn("Max-Age", cookie({"name": "Чужаков Чеслав", "X-Temp": "1"}))   # «Чужой компьютер»

    def test_change_password_logs_out_other_devices(self):
        tok = self.login("Сменов Сергей")
        other = self.req("POST", "/api/login", {"mode": "login", "name": "Сменов Сергей", "password": "secret1"})[1]["token"]
        st, d = self.req("POST", "/api/password", {"old": "wrong", "new": "newpass1"}, tok)
        self.assertEqual(st, 403)
        st, d = self.req("POST", "/api/password", {"old": "secret1", "new": "newpass1"}, tok)
        self.assertEqual(st, 200)
        self.assertEqual(self.req("GET", "/api/me", token=other)[0], 401)     # вход на другом устройстве больше не действует
        self.assertEqual(d["token"], tok)                                       # а на этом — остаётся
        self.assertEqual(self.req("GET", "/api/me", token=tok)[0], 200)
        st, d = self.req("POST", "/api/login", {"mode": "login", "name": "Сменов Сергей", "password": "newpass1"})
        self.assertEqual(st, 200)

    def test_device_sessions_and_school_network(self):
        db = server.APP.db
        school, home = "10.20.30.40", "10.99.0.7"
        logins = {}
        for name in ("Школьнов Андрей", "Школьнов Борис", "Школьнов Виктор"):
            st, d = self.req("POST", "/api/login", {"mode": "register", "consent": True, "code": "1234", "name": name,
                                                    "new_password": "secret1"}, ip=school)
            self.assertEqual(st, 200, d)
            logins[name] = d
        self.assertFalse(logins["Школьнов Андрей"]["shared"])                     # пока один ученик с адреса — не школа
        self.assertTrue(self.req("GET", "/api/net", ip=school)[1]["shared"])        # трое — школьная сеть
        self.assertFalse(self.req("GET", "/api/net", ip=home)[1]["shared"])
        # в школе вход временный: cookie до закрытия браузера, в ответе shared
        st, d, ck = self.req("POST", "/api/login", {"mode": "login", "name": "Школьнов Андрей", "password": "secret1"}, ip=school, hdrs=True)
        self.assertTrue(d["shared"])
        self.assertIn("egest=", ck)
        self.assertNotIn("Max-Age", ck)
        t_school = d["token"]
        st, d, ck = self.req("POST", "/api/login", {"mode": "login", "name": "Школьнов Андрей", "password": "secret1"}, ip=home, hdrs=True)
        self.assertFalse(d["shared"])
        self.assertIn("Max-Age", ck)
        t_home = d["token"]
        # входы ученика: дома видно и школьный; выйти на других устройствах — школьный перестаёт действовать
        S = self.req("GET", "/api/sessions", token=t_home, ip=home)[1]["sessions"]
        self.assertEqual(len(S), 3)
        self.assertEqual([x["current"] for x in S].count(True), 1)
        self.assertTrue(any(x["shared"] and x["ip"] == school for x in S))
        self.assertEqual(self.req("POST", "/api/sessions/end", {}, t_home, ip=home)[1]["ended"], 2)
        self.assertEqual(self.req("GET", "/api/me", token=t_school, ip=school)[0], 401)
        self.assertEqual(self.req("GET", "/api/me", token=t_home, ip=home)[0], 200)
        # «Выйти» отзывает вход на сервере
        self.req("POST", "/api/logout", {}, t_home, ip=home)
        self.assertEqual(self.req("GET", "/api/me", token=t_home, ip=home)[0], 401)
        # школьный вход кончается на следующий день и после долгого бездействия
        t1 = self.req("POST", "/api/login", {"mode": "login", "name": "Школьнов Борис", "password": "secret1"}, ip=school)[1]["token"]
        db.x("UPDATE student_sessions SET created=created-86400 WHERE token=?", (t1,))
        self.assertEqual(self.req("GET", "/api/me", token=t1, ip=school)[0], 401)
        t2 = self.req("POST", "/api/login", {"mode": "login", "name": "Школьнов Борис", "password": "secret1"}, ip=school)[1]["token"]
        db.x("UPDATE student_sessions SET last_seen=last_seen-?, created=? WHERE token=?",
             (server.SHARED_IDLE + 60, time.time() - 5, t2))
        self.assertEqual(self.req("GET", "/api/me", token=t2, ip=school)[0], 401)
        # прежний общий токен: в школе не пускает, дома — становится входом устройства со своим токеном
        sid_v = logins["Школьнов Виктор"]["sid"]
        db.x("UPDATE students SET token='legacy-viktor' WHERE id=?", (sid_v,))
        self.assertEqual(self.req("GET", "/api/me", token="legacy-viktor", ip=school)[0], 401)
        st, d = self.req("GET", "/api/me", token="legacy-viktor", ip=home)
        self.assertEqual((st, d["sid"]), (200, sid_v))
        self.assertNotEqual(d["token"], "legacy-viktor")
        self.assertEqual(self.req("GET", "/api/me", token=d["token"], ip=home)[0], 200)
        since = db.setting("sessions_since")
        try:
            db.setting("sessions_since", str(time.time() - (server.LEGACY_DAYS + 1) * 86400))
            self.assertEqual(self.req("GET", "/api/me", token="legacy-viktor", ip=home)[0], 401)   # переходный срок кончился
        finally:
            db.setting("sessions_since", since)
        # учитель: выйти у ученика везде; конец урока — выйти всем на компьютерах этой сети
        tv = self.req("POST", "/api/login", {"mode": "login", "name": "Школьнов Виктор", "password": "secret1"}, ip=home)[1]["token"]
        self.assertEqual(self.admin("POST", "/api/admin/student/logout", {"id": sid_v})[1]["ended"], 3)   # регистрация, дом ×2
        self.assertEqual(self.req("GET", "/api/me", token=tv, ip=home)[0], 401)
        ta = self.req("POST", "/api/login", {"mode": "login", "name": "Школьнов Андрей", "password": "secret1"}, ip=school)[1]["token"]
        tb = self.req("POST", "/api/login", {"mode": "login", "name": "Школьнов Борис", "password": "secret1"}, ip=school)[1]["token"]
        th = self.req("POST", "/api/login", {"mode": "login", "name": "Школьнов Андрей", "password": "secret1"}, ip=home)[1]["token"]
        st, d = self.admin("POST", "/api/admin/logout-here", {}, ip=school)
        self.assertEqual((st, d["ended"], d["ip"]), (200, 3, school))      # Андрей, Борис и вход Бориса с регистрации
        self.assertEqual([self.req("GET", "/api/me", token=t, ip=ip)[0] for t, ip in ((ta, school), (tb, school), (th, home))], [401, 401, 200])
        # банк заданий — только с действующим входом
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", "/data/bank.js", headers={"Cookie": f"egest={ta}", "X-Forwarded-For": school})
        self.assertIn(b"locked", c.getresponse().read())
        c.close()

    def test_password_guessing_is_limited(self):
        self.login("Подбиров Пётр")
        for _ in range(server.FAIL_LIMIT["account"]):
            self.req("POST", "/api/login", {"mode": "login", "name": "Подбиров Пётр", "password": "bad"})
        st, d = self.req("POST", "/api/login", {"mode": "login", "name": "Подбиров Пётр", "password": "secret1"})
        self.assertEqual(st, 429)

    def admin(self, method, path, body=None, ip=None):
        """Запрос учителя: сессию кладём прямо в базу."""
        server.APP.db.x("INSERT OR IGNORE INTO admin_sessions(token, expires) VALUES('admtest', ?)", (time.time() + 3600,))
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request(method, path, body=json.dumps(body) if body is not None else None,
                  headers={"Content-Type": "application/json", "Cookie": "egeadm=admtest", **({"X-Forwarded-For": ip} if ip else {})})
        r = c.getresponse()
        data = json.loads(r.read() or b"null")
        c.close()
        return r.status, data

    def check(self, tok, task, **kw):
        return self.req("POST", "/api/check", dict(task=task, **kw), tok)

    def thermo_day_passed(self, db, days=1):
        """Рычаги термостата «поставлены» days суток назад — следующий пересчёт сдвинет их (как наутро)."""
        db.x("UPDATE thermo SET ts = ts - ?", (days * 86400,))
        server._THERMO["db"] = None

    def thermo_reset(self, db):
        """Термостат и недельные действия — как до первого запуска: другие тесты считают монеты без множителя."""
        db.x("DELETE FROM thermo")
        db.x("DELETE FROM limited")
        db.x("DELETE FROM coins WHERE reason IN ('storage', 'stipend')")
        db.x("DELETE FROM settings WHERE key IN ('thermo_mode', 'thermo_week', 'econ_target')")
        server._THERMO["db"] = None
        server._ECON.update(t=0, v=None)
        server._MKT.update(t=0, v=None)

    # ------------------------------------------------------------ файлы
    def test_extra_bank_merged(self):
        # авторский банк Egeshka лежит отдельным файлом и подмешивается к bank.js без пересборки
        old_bank = server.APP.bank
        server.APP.bank = server.Bank(old_bank.path, old_bank.secret.decode())
        extra = {"bank": {"id": "egeshka_bank", "title": "Egeshka", "count": 1},
                 "tasks": [{"id": "egeshka_bank:e5-01", "n": 5, "bank": "egeshka_bank", "html": "<p>Задача</p>",
                            "ans": "657", "src": "Egeshka Malevin D.", "y": 2026}]}
        server.EXTRA_BANK.write_text(json.dumps(extra, ensure_ascii=False), encoding="utf-8")
        try:
            self.assertTrue(server.APP.bank.ensure())
            self.assertIn("egeshka_bank:e5-01", server.APP.bank.tasks)
            pub = server.APP.bank.public_raw.decode("utf-8")
            self.assertIn('"title":"Egeshka"', pub)
            self.assertNotIn('"657"', pub)                          # ответ ученику не уходит
        finally:
            server.EXTRA_BANK.unlink()
            server.APP.bank = old_bank

    def test_egeshka_bank_file_is_sound(self):
        # настоящий авторский банк: id не повторяются, у каждого задания есть ответ, файлы и картинки на месте,
        # 19–21 — одна игра с тремя ответами; сервер загружает его без ошибок
        root = Path(__file__).resolve().parent.parent
        data = json.loads((root / "data" / "egeshka_bank.json").read_text(encoding="utf-8"))
        tasks = data["tasks"]
        self.assertEqual(data["bank"]["count"], len(tasks))
        ids = [t["id"] for t in tasks] + [p["id"] for t in tasks for p in t.get("parts") or []]
        self.assertEqual(len(ids), len(set(ids)))
        by_n = {}
        for t in tasks:
            by_n[t["n"]] = by_n.get(t["n"], 0) + 1
            if t["n"] == 19:
                self.assertEqual([p["n"] for p in t["parts"]], [19, 20, 21], t["id"])
                self.assertTrue(all(p["ans"] for p in t["parts"]), t["id"])
            else:
                self.assertTrue(str(t.get("ans", "")).strip(), t["id"])
            for a in t.get("att") or []:
                self.assertTrue((root / a["href"]).is_file(), a["href"])
            for src in re.findall(r'src="(media/egeshka_bank/[^"]+)"', t["html"]):
                self.assertTrue((root / src).is_file(), src)
        self.assertEqual(sorted(by_n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 22, 23])
        self.assertTrue(all(v >= 30 for v in by_n.values()), by_n)
        old = server.EXTRA_BANK
        old_bank = server.APP.bank
        server.APP.bank = server.Bank(old_bank.path, old_bank.secret.decode())
        server.EXTRA_BANK = root / "data" / "egeshka_bank.json"
        try:
            self.assertTrue(server.APP.bank.ensure())
            self.assertIn("egeshka_bank:e19-01-20", server.APP.bank.tasks)
            self.assertEqual(server.APP.bank.tasks["egeshka_bank:e6-01"]["n"], 6)
        finally:
            server.EXTRA_BANK = old
            server.APP.bank = old_bank

    def test_task9_gets_txt_copy_of_table(self):
        # №9 решают, скопировав таблицу в .txt: сервер сам даёт 9.txt (ячейки через табуляцию)
        tok = self.login('Табличный Файл')
        old_bank = server.APP.bank
        server.APP.bank = server.Bank(old_bank.path, old_bank.secret.decode())
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
        import gen_egeshka
        media = self.tmp / "media" / "t9"
        media.mkdir(parents=True, exist_ok=True)
        gen_egeshka.write_xlsx(media / "9.xlsx", [("Лист1", [[12, 7, 33], [100, 8, "x"]])])
        extra = {"bank": {"id": "egeshka_bank", "title": "Egeshka", "count": 1},
                 "tasks": [{"id": "egeshka_bank:t9", "n": 9, "bank": "egeshka_bank", "html": "<p>9</p>", "ans": "1",
                            "att": [{"name": "9.xlsx", "href": "media/t9/9.xlsx"}]}]}
        server.EXTRA_BANK.write_text(json.dumps(extra, ensure_ascii=False), encoding="utf-8")
        try:
            server.APP.bank.ensure()
            pub = json.loads(server.APP.bank.public_raw.decode()[len("window.EGE_BANK = "):-2])
            att = next(t for t in pub["tasks"] if t["n"] == 9 and t["bank"] == "egeshka_bank")["att"]
            self.assertEqual([a["name"] for a in att], ["9.xlsx", "9.txt"])
            c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
            c.request("GET", "/" + att[1]["href"], headers={'X-Token': tok})
            r = c.getresponse()
            self.assertEqual((r.status, r.read()), (200, b"12\t7\t33\n100\t8\tx\n"))
            c.close()
        finally:
            server.EXTRA_BANK.unlink()
            server.APP.bank = old_bank

    def test_answer_alternatives(self):
        # в банке ФИПИ бывает «13992 или 13993»: одна ячейка, засчитывается любой из ответов
        self.assertEqual(server.shape_of("13992 или 13993"), {"type": "single"})
        self.assertEqual(server.answer_credit(7, "13992 или 13993", "13993"), 1.0)
        self.assertEqual(server.answer_credit(7, "13992 или 13993", "13992"), 1.0)
        self.assertEqual(server.answer_credit(7, "13992 или 13993", "13992 13993"), 0.0)
        self.assertEqual(server.answer_credit(27, "1 2\n3 4", "1 2 3 5"), 0.5)

    def test_path_traversal_blocked(self):
        for p in ("/vendor/../server_data/secret.txt", "/vendor/%2e%2e/server_data/secret.txt",
                  "/media/../server.py", "/vendor/../data/bank.js"):
            st, _ = self.req("GET", p)
            self.assertEqual(st, 404, p)
        self.assertEqual(self.req("GET", "/vendor/ok.css")[0], 200)

    def test_bank_images_served_from_found_folder(self):
        tok = self.login('Картинкин Файл')
        bank = self.tmp / "img_bank" / "assets"
        bank.mkdir(parents=True)
        (bank / "a.png").write_bytes(b"\x89PNG")
        saved = server.BIBLIO
        server.BIBLIO = self.tmp
        server._bank_cache.clear()
        try:
            self.assertEqual(self.req("GET", "/img_bank/assets/a.png")[0], 401)
            self.assertEqual(self.req("GET", "/img_bank/assets/a.png", token=tok)[0], 200)
            # банк собран из другой папки: перед именем банка лишние папки — всё равно находим
            self.assertEqual(self.req("GET", "/Documents/Biblio/img_bank/assets/a.png", token=tok)[0], 200)
            self.assertEqual(self.req("GET", "/img_bank/assets/../../server_data/secret.txt", raw_path=True)[0], 404)
            self.assertEqual(self.req("GET", "/img_bank/task.json")[0], 404)
        finally:
            server.BIBLIO = saved
            server._bank_cache.clear()

    def test_bank_hides_everything_that_leads_to_answer(self):
        tok = self.login("Скрытов Семён")
        body = self.public_bank(tok)
        for leak in ("kompege.ru/task", "devinf.ru/task", '"video"', '"link"', "b:5", "b:g19", "_7831_"):   # номер задачи из имени файла (просто «7831» случайно бывает в hex-id)
            self.assertNotIn(leak, body, leak)
        self.assertIn("vk.com/a", body)                    # ссылки на авторов остаются
        self.assertIn("5.xlsx", body)                      # имя файла без номера задания
        pid = self.pupil_code(tok, "b:5")
        self.assertIn(pid, body)
        # ссылка на источник приходит только вместе с ответом
        self.req("POST", "/api/open", {"task": pid}, tok)
        st, d = self.check(tok, pid, answer="1")
        self.assertNotIn("link", d)
        st, d = self.check(tok, pid, answer="12")
        self.assertEqual(d["link"], "https://kompege.ru/task?id=5")
        self.assertEqual(d["video"], {"yt": "abc"})

    def test_fipi_files_hide_code_and_unpack_zip(self):
        tok = self.login("Файлов Фёдор")
        body = self.public_bank(tok)
        bank = json.loads(body[body.index("{"):body.index("\n/*html*/")].rstrip().rstrip(";"))
        task = next(t for t in bank["tasks"] if t["n"] == 3)
        task["html"] = self.req("GET", "/api/html?n=3", token=tok)[1]["html"][task["id"]]
        for leak in ("02143E", "0079D4", "../", "BAD001"):
            self.assertNotIn(leak, json.dumps(task, ensure_ascii=False), leak)
        names = [a["name"] for a in task["att"]]
        self.assertIn("3.xls", names)                       # файл из архива, имя без кода ФИПИ
        self.assertIn("Задание 3.txt", names)
        from types import SimpleNamespace                   # архив из Windows: имя в cp866 без флага UTF-8
        win = SimpleNamespace(flag_bits=0, filename="Задание 3.txt".encode("cp866").decode("cp437"))
        self.assertEqual(server.zip_display_name(win), "Задание 3.txt")
        self.assertEqual(server.clean_file_name("02143E.xls", 3), "3.xls")
        self.assertEqual(server.clean_file_name("3_7831_1698406948.xlsx", 3), "3.xlsx")
        self.assertEqual(server.clean_file_name("27_A.txt", 27), "27_A.txt")
        self.assertNotIn("Скачать</a>", task["html"])       # ссылка на распакованный архив убрана из текста
        self.assertEqual(server.APP.bank.broken[-1:], [str((self.tmp / "fip_bank/files/ege/9/BAD001.zip").resolve())])

        def get(href):
            c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
            c.request("GET", "/" + href, headers={'X-Token': tok})
            r = c.getresponse()
            out = (r.status, r.read(), r.headers.get("Content-Disposition") or "")
            c.close()
            return out
        xls = next(a for a in task["att"] if a["name"] == "3.xls")
        st, data, disp = get(xls["href"])
        self.assertEqual((st, data), (200, b"XLSDATA"))
        self.assertIn("3.xls", disp)
        self.assertNotIn("02143E", disp)
        img = re.search(r'src="([^"]+)"', task["html"]).group(1)
        self.assertEqual(get(img)[:2], (200, b"GIF89a"))
        self.assertEqual(get("files/0000000000000000aaaa/x.png")[0], 404)

    def test_authored_tasks_marked_and_switchable(self):
        for src, au in (("Джобс Е.", True), ("КомпЕГЭ · /dev/inf 11.22", True), ("КомпЕГЭ · Статград 08.02.2022", True),
                        ("КомпЕГЭ · Демоверсия 2025", False), ("КомпЕГЭ · Переcдача 04.07.24", False),
                        ("Открытый банк ФИПИ", False), ("КомпЕГЭ", False), ("", False), (None, False)):
            self.assertEqual(server.is_authored(src), au, src)
        tok = self.login("Авторов Антон")
        body = self.public_bank(tok)
        tasks = {t["id"]: t for t in json.loads(body[body.index("{"):body.index("\n/*html*/")].rstrip().rstrip(";"))["tasks"]}
        self.assertEqual(tasks[self.pupil_code(tok, "b:6")].get("au"), 1)
        self.assertNotIn("au", tasks[self.pupil_code(tok, "b:27")])
        self.assertTrue(self.req("GET", "/api/me", token=tok)[1]["rules"]["authored"])
        # переключатель — только у учителя
        self.assertEqual(self.req("POST", "/api/admin/authored", {"on": False})[0], 401)
        server.APP.db.x("INSERT INTO admin_sessions(token, expires) VALUES('admtok', ?)", (time.time() + 3600,))
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("POST", "/api/admin/authored", body=json.dumps({"on": False}),
                  headers={"Content-Type": "application/json", "Cookie": "egeadm=admtok"})
        r = c.getresponse()
        self.assertEqual((r.status, json.loads(r.read())["on"]), (200, False))
        c.close()
        try:
            self.assertFalse(self.req("GET", "/api/me", token=tok)[1]["rules"]["authored"])
        finally:
            server.APP.db.x("UPDATE teachers SET authored=1 WHERE is_main=1")
            server.APP.db.x("DELETE FROM admin_sessions WHERE token='admtok'")

    # ------------------------------------------------------------ классы, подборки, опыт
    def test_classes_and_unassigned_students(self):
        tok = self.login("Классов Кирилл")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        st, d = self.admin("GET", "/api/admin/students?class_id=none")
        self.assertIn(sid, [x["id"] for x in d["students"]])
        st, d = self.admin("POST", "/api/admin/class/save", {"name": "11А"})
        cid = d["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [sid]})
        st, d = self.admin("GET", "/api/admin/students?class_id=none")
        self.assertNotIn(sid, [x["id"] for x in d["students"]])          # в «новых» его больше нет
        st, d = self.admin("GET", f"/api/admin/students?class_id={cid}")
        self.assertEqual([x["id"] for x in d["students"]], [sid])
        st, d = self.admin("GET", "/api/admin/classes")
        self.assertEqual([(c["name"], c["students"]) for c in d["classes"] if c["id"] == cid], [("11А", 1)])
        self.admin("POST", "/api/admin/class/delete", {"id": cid})
        st, d = self.admin("GET", "/api/admin/students?class_id=none")
        self.assertIn(sid, [x["id"] for x in d["students"]])              # удалили класс — снова «новый»

    def test_assignment_progress_and_xp(self):
        tok = self.login("Подборкин Павел")
        me = self.req("GET", "/api/me", token=tok)[1]
        self.assertEqual((me["game"]["level"], me["game"]["xp"]), (1, 0))
        st, d = self.admin("POST", "/api/admin/class/save", {"name": "10Б"})
        cid = d["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [me["sid"]]})
        st, d = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "Графы", "tasks": ["b:5", "b:27", "нет:такого"]})
        self.assertEqual(st, 200, d)
        st, d = self.req("GET", "/api/assignments", token=tok)
        a = d["assignments"][0]
        pid5, pid6 = self.pupil_code(tok, "b:5"), self.pupil_code(tok, "b:6")
        self.assertEqual((a["title"], len(a["tasks"]), a["done"], a["strict"]), ("Графы", 2, [], True))   # любая подборка — контрольная
        self.assertNotIn("b:5", json.dumps(d))                             # настоящие id ученику не уходят
        self.assertEqual(self.check(tok, pid5, answer="12")[0], 403)       # задание подборки — только через контрольную
        self.req("POST", "/api/open", {"task": pid6}, tok)
        st, r = self.check(tok, pid6, answer="7", away=3)
        self.assertEqual(r["game"]["xp"], server.task_xp(server.APP.bank.tasks["b:6"]["n"], server.APP.bank.tasks["b:6"].get("r")) + 5)    # №6: опыт за задание + 5 за «Первый шаг»
        self.assertEqual(r["game"]["ach"][0]["id"], "first")
        self.assertTrue(r["game"]["ach"][0]["got"])
        row = server.APP.db.q("SELECT away FROM attempts WHERE student_id=? ORDER BY id DESC", (me["sid"],), one=True)
        self.assertEqual(row["away"], 3)                                   # уходы со вкладки — в журнале
        # уже решённое задание снова (из истории) — ни опыта, ни огонька, ни серии
        g0 = server.game_summary(server.APP.db, me["sid"])
        for _ in range(3):
            self.req("POST", "/api/open", {"task": pid6}, tok)
            st, r = self.check(tok, pid6, answer="7")
            self.assertEqual(r["game"]["xp"], server.task_xp(server.APP.bank.tasks["b:6"]["n"], server.APP.bank.tasks["b:6"].get("r")) + 5)
        g1 = server.game_summary(server.APP.db, me["sid"])
        self.assertEqual((g1["fire"], g1["day"]), (g0["fire"], g0["day"]))
        self.assertNotIn("dejavu", [a["id"] for a in g1["ach"]])            # «Дежавю» (решить одно задание трижды) убрано
        st, d = self.req("GET", "/api/leaderboard", token=tok)
        me_row = next(r for r in d["boards"]["day"]["top"] if r["me"])          # рейтинг дня по очкам с полуночи МСК
        self.assertEqual((me_row["name"], me_row["xp"]), ("Подборкин П.", server.task_xp(server.APP.bank.tasks["b:6"]["n"], server.APP.bank.tasks["b:6"].get("r")) + 5))
        self.assertEqual(me_row["value"], round((me_row["xp"] + me_row["btc"]) / 2 * (1 - me_row["err"] / me_row["tasks"])))
        self.assertEqual((d["boards"]["day"]["me"]["xp"], d["boards"]["day"]["me"]["value"]), (me_row["xp"], me_row["value"]))
        self.assertLessEqual(len(d["boards"]["week"]["top"]), 10)
        self.assertIn("fire", d["boards"])
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_practice_assignment_grades_itself(self):
        # практическая (и домашняя): верно или нет — сразу, оценка — сама по ответам после выдачи
        tok = self.login("Практиков Пётр")
        me = self.req("GET", "/api/me", token=tok)[1]["sid"]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "11П"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [me]})
        st, d = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "Практика", "kind": "practice",
                                                                  "grading": {"5": 90, "4": 70, "3": 40}, "tasks": ["b:5", "b:6", "b:27"]})
        aid = d["id"]
        a = self.req("GET", "/api/assignments", token=tok)[1]["assignments"][0]
        self.assertEqual((a["kind"], a.get("strict"), a["score"]["tried"], a["score"]["grade"]), ("practice", None, 0, None))
        pid5, pid6, pid27 = (self.pupil_code(tok, x) for x in ("b:5", "b:6", "b:27"))
        self.req("POST", "/api/open", {"assignment": aid, "task": pid5}, tok)
        st, r = self.check(tok, pid5, answer="12", reason="asg", assignment=aid)
        self.assertEqual(st, 200)
        self.assertTrue(r["correct"])                                       # проверка сразу — не как в самостоятельной
        self.req("POST", "/api/open", {"assignment": aid, "task": pid6}, tok)
        self.check(tok, pid6, answer="1", reason="asg", assignment=aid)
        self.check(tok, pid6, answer="7", reason="asg", assignment=aid)                     # со второй попытки — половина
        self.req("POST", "/api/open", {"assignment": aid, "task": pid27}, tok)
        self.check(tok, pid27, answer="1 1", reason="asg", assignment=aid)
        self.check(tok, pid27, answer="2 2", reason="asg", assignment=aid)                  # не решил — 0
        sc = self.req("GET", "/api/assignments", token=tok)[1]["assignments"][0]["score"]
        self.assertEqual((sc["tried"], sc["ok"], sc["half"], sc["bad"], sc["pct"], sc["grade"], sc["final"]), (3, 1, 1, 1, 50, 3, True))
        st, live = self.admin("GET", f"/api/admin/asg/live?id={aid}")
        row = next(x for x in live["rows"] if x["id"] == me)
        self.assertEqual((row["status"], row["grade"], row["pct"]), ("done", 3, 50))
        # учитель видит задания работы и итог по каждому: верно, со 2-й попытки, неверно
        self.assertEqual([x["id"] for x in live["items"]], ["b:5", "b:6", "b:27"])
        self.assertEqual(row["cells"], [1, 0.5, 0])
        # архив работ для печати / PDF: сводка, КИМ с ответами, раздел ученика с его ответами и временем
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", f"/api/admin/asg/archive?id={aid}", headers={"Cookie": "egeadm=admtest"})
        r = c.getresponse()
        page = r.read().decode("utf-8")
        c.close()
        self.assertEqual(r.status, 200)
        me_name = server.APP.db.q("SELECT name FROM students WHERE id=?", (me,), one=True)["name"]
        for piece in ("КИМ ПОДБОРКИ", me_name, "Ответ ученика: 12", "Эталон: 12", "Затраченное время", "Верно", "Половина"):
            self.assertIn(piece, page)
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", f"/api/admin/asg/archive?id={aid}")
        self.assertEqual(c.getresponse().status, 401)                      # без входа учителя — нельзя
        c.close()
        st, d = self.admin("GET", f"/api/admin/assignments?class_id={cid}")
        self.assertEqual(d["assignments"][0]["kind"], "practice")
        # журнал класса: оценка за подборку и точность по номерам
        st, j = self.admin("GET", f"/api/admin/class/journal?class_id={cid}")
        self.assertEqual(st, 200)
        self.assertEqual([a["title"] for a in j["assignments"]], ["Практика"])
        me_row = next(x for x in j["students"] if x["id"] == me)
        self.assertEqual((me_row["cells"][str(aid)]["st"], me_row["cells"][str(aid)]["grade"]), ("done", 3))
        self.assertEqual(me_row["nums"]["5"], [1, 1])
        self.assertEqual(self.admin("GET", "/api/admin/class/journal?class_id=999999")[0], 404)
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_fix_weak_due_digest(self):
        T = server.APP.bank.tasks
        extra = {"b:27x": dict(T["b:27"], id="b:27x", ans="1 2"), "b:5x": dict(T["b:5"], id="b:5x", ans="3"),
                 "b:6x": dict(T["b:6"], id="b:6x", ans="4")}
        T.update(extra)
        try:
            tok = self.login("Ошибкин Олег")
            me = self.req("GET", "/api/me", token=tok)[1]["sid"]
            cid = self.admin("POST", "/api/admin/class/save", {"name": "10Р"})[1]["id"]
            self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [me]})
            aid = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "СР-1", "kind": "self",
                                                                    "tasks": ["b:5", "b:27"]})[1]["id"]
            self.req("POST", "/api/asg/start", {"id": aid}, tok)
            self.req("POST", "/api/asg/answer", {"id": aid, "task": self.pupil_code(tok, "b:5"), "answer": "12"}, tok)
            self.req("POST", "/api/asg/answer", {"id": aid, "task": self.pupil_code(tok, "b:27"), "answer": "1 1"}, tok)
            self.req("POST", "/api/asg/finish", {"id": aid}, tok)
            # работа над ошибками: ошибка в №27 — похожее задание №27 (того же типа), а №5 решён верно — его нет
            mine = self.req("GET", "/api/assignments", token=tok)[1]["assignments"]
            fix = next(x for x in mine if x.get("personal") == "fix")
            self.assertEqual(fix["kind"], "practice")
            self.assertEqual(fix["tasks"], [self.pupil_code(tok, "b:27x")])
            self.assertTrue(fix["title"].startswith("Работа над ошибками"))
            # журнал: личная серия — одна колонка; прогноз
            server.APP.db.x("UPDATE students SET forecast=70, fc=? WHERE id=?",
                            (json.dumps([{"d": (datetime.datetime.now() - datetime.timedelta(days=40)).strftime("%Y-%m-%d"), "s": 55},
                                         {"d": datetime.datetime.now().strftime("%Y-%m-%d"), "s": 70}]), me))
            j = self.admin("GET", f"/api/admin/class/journal?class_id={cid}")[1]
            self.assertEqual([c["title"] for c in j["assignments"]], ["СР-1", "Работа над ошибками: СР-1"])
            row = j["students"][0]
            self.assertEqual((row["fc"]["now"], row["fc"]["then"]), (70, 55))
            self.assertEqual(row["cells"][f"b:fix:{aid}"]["st"], "none")
            # слабые места: по 1 заданию на 2 номера — свои у ученика
            for i in range(3):
                server.APP.db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score) VALUES(?,?,?,?,?,?,?)",
                                (me, time.time() - 100 + i, "b:6", 6, "[]", "7", 0.0))
            r = self.admin("POST", "/api/admin/class/weak", {"class_id": cid, "per": 1, "nums": 2})[1]
            self.assertEqual(r["made"], 1)
            weak = next(x for x in self.req("GET", "/api/assignments", token=tok)[1]["assignments"] if x.get("personal") == "weak")
            self.assertIn("№6", weak["title"])
            # срок: самостоятельная с прошедшим сроком закрывается, начатая — сдаётся сама; в журнале н/с
            aid2 = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "СР-2", "kind": "self",
                                                                     "tasks": ["b:6"], "due": time.time() + 3600})[1]["id"]
            self.req("POST", "/api/asg/start", {"id": aid2}, tok)
            server.APP.db.x("UPDATE assignments SET due=? WHERE id=?", (time.time() - 60, aid2))
            a2 = next(x for x in self.req("GET", "/api/assignments", token=tok)[1]["assignments"] if x["id"] == aid2)
            self.assertTrue(a2["closed"] and a2["finished"])
            self.assertEqual(self.req("POST", "/api/asg/start", {"id": aid2}, tok)[0], 200)      # уже сдана — просто состояние
            # новую работу с прошедшим сроком выдать нельзя — срок проходит потом
            self.assertEqual(self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "ДЗ", "kind": "home",
                                                                               "tasks": ["b:6x"], "due": time.time() - 60})[0], 400)
            aid3 = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "ДЗ", "kind": "home",
                                                                     "tasks": ["b:6x"], "due": time.time() + 3600})[1]["id"]
            server.APP.db.x("UPDATE assignments SET due=? WHERE id=?", (time.time() - 60, aid3))
            j = self.admin("GET", f"/api/admin/class/journal?class_id={cid}")[1]
            self.assertEqual(j["students"][0]["cells"][str(aid3)]["st"], "miss")
            d = self.admin("GET", f"/api/admin/class/digest?class_id={cid}")[1]
            self.assertIn("ДЗ", [x["title"] for x in d["overdue"]])
            self.assertEqual((d["total"], d["active"]), (1, 1))
            b = self.admin("GET", f"/api/admin/assignments?class_id={cid}")[1]["batches"]
            self.assertEqual(sorted(x["batch"].split(":")[0] for x in b), ["fix", "fix", "weak"])   # и СР-2, сданная по сроку
            self.admin("POST", "/api/admin/batch/delete", {"class_id": cid, "batch": next(x["batch"] for x in b if x["batch"].startswith("weak"))})
            self.assertEqual(len(self.admin("GET", f"/api/admin/assignments?class_id={cid}")[1]["batches"]), 2)
            self.admin("POST", "/api/admin/class/delete", {"id": cid})
        finally:
            for k in extra:
                T.pop(k, None)

    def test_personal_assignment_from_teacher(self):
        # учитель выдаёт подборку только выбранным ученикам: у них — «персональная», у остальных её нет
        t1, t2 = self.login("Персонов Пётр"), self.login("Персонова Полина")
        s1, s2 = (self.req("GET", "/api/me", token=t)[1]["sid"] for t in (t1, t2))
        cid = self.admin("POST", "/api/admin/class/save", {"name": "11П"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [s1, s2]})
        st, d = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "Только Пете", "kind": "practice",
                                                                  "tasks": ["b:5", "b:6"], "students": [s1, 999999]})
        self.assertEqual((st, d.get("personal")), (200, 1), d)
        a1 = self.req("GET", "/api/assignments", token=t1)[1]["assignments"]
        self.assertEqual([(a["title"], a["personal"]) for a in a1], [("Только Пете", "own")])
        self.assertEqual(self.req("GET", "/api/assignments", token=t2)[1]["assignments"], [])
        b = self.admin("GET", f"/api/admin/assignments?class_id={cid}")[1]["batches"]
        self.assertEqual((b[0]["title"], b[0]["students"]), ("Персональная: Только Пете", 1))
        self.assertEqual(self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "x", "tasks": ["b:5"],
                                                                          "students": [999999]})[0], 400)
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_finished_self_work_lists_tasks_by_number(self):
        # во время работы порядок у ученика свой; после сдачи итог, разбор и карточки — по номерам 1–27
        tok = self.login("Порядков Пётр")
        me = self.req("GET", "/api/me", token=tok)[1]["sid"]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "Порядок"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [me]})
        aid = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "По номерам", "strict": True,
                                                                "tasks": ["b:27", "b:g", "b:5"]})[1]["id"]
        self.assertEqual(self.req("POST", "/api/asg/start", {"id": aid}, tok)[0], 200)
        self.assertEqual(self.req("POST", "/api/asg/finish", {"id": aid}, tok)[0], 200)
        number = lambda code: server.APP.bank.tasks[self.pupil_real(me, code)]["n"]
        a = next(x for x in self.req("GET", "/api/assignments", token=tok)[1]["assignments"] if x["id"] == aid)
        self.assertEqual([x["n"] for x in a["result"]["items"]], [5, 19, 20, 27])
        self.assertEqual([number(x) for x in a["tasks"]], [5, 19, 27])
        review = self.req("GET", f"/api/asg/review?id={aid}", token=tok)[1]
        self.assertEqual([x["n"] for x in review["items"]], [5, 19, 20, 27])

    def test_strict_assignment(self):
        # контрольная: ответ один раз, проверка — после сдачи, учитель видит онлайн и может завершить для всех
        tok = self.login("Контрольнов Костя")
        tok2 = self.login("Контрольнова Катя")
        me = self.req("GET", "/api/me", token=tok)[1]["sid"]
        me2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "11К"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [me, me2]})
        st, d = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "Контрольная", "strict": True,
                                                                  "grading": {"5": 90, "4": 60, "3": 30},
                                                                  "tasks": ["b:5", "b:27", "b:g"]})
        self.assertEqual(st, 200, d)
        aid = d["id"]
        a = self.req("GET", "/api/assignments", token=tok)[1]["assignments"][0]
        self.assertTrue(a["strict"])
        a2 = self.req("GET", "/api/assignments", token=tok2)[1]["assignments"][0]
        self.assertEqual({self.pupil_real(me, x) for x in a["tasks"]}, {self.pupil_real(me2, x) for x in a2["tasks"]})                    # те же задания, порядок у каждого свой
        self.assertEqual(a["tasks"], self.req("GET", "/api/assignments", token=tok)[1]["assignments"][0]["tasks"])  # и не меняется
        self.assertEqual([server.asg_order(list("abcdefghij"), aid, me) for _ in range(2)][0], server.asg_order(list("abcdefghij"), aid, me))
        self.assertNotEqual(server.asg_order(list("abcdefghij"), aid, me), server.asg_order(list("abcdefghij"), aid, me2))
        self.assertEqual((a["items"], a["started"], a["done"]), (4, None, []))       # №19–21 — два вопроса отдельно
        pid5, pid27 = self.pupil_code(tok, "b:5"), self.pupil_code(tok, "b:27")
        p19, p20 = self.pupil_code(tok, "b:g19"), self.pupil_code(tok, "b:g20")
        # в обычной тренировке задание контрольной не проверить
        self.assertEqual(self.req("POST", "/api/check", {"task": pid5, "answer": "12"}, tok)[0], 403)
        self.assertEqual(self.req("POST", "/api/asg/answer", {"id": aid, "task": pid5, "answer": "12"}, tok)[0], 409)  # не начата
        st, r = self.req("POST", "/api/asg/start", {"id": aid}, tok)
        self.assertEqual(st, 200, r)
        st, r = self.req("POST", "/api/asg/answer", {"id": aid, "task": pid5, "answer": "12"}, tok)
        self.assertEqual(st, 200, r)
        self.assertNotIn("result", r)                                        # верно или нет — до сдачи не говорим
        self.assertNotIn("correct", json.dumps(r))
        self.assertEqual(self.req("POST", "/api/asg/answer", {"id": aid, "task": pid5, "answer": "13"}, tok)[0], 409)  # без «изменить» — нельзя
        st, r = self.req("POST", "/api/asg/answer", {"id": aid, "task": pid5, "answer": "13", "change": True}, tok)
        self.assertEqual((st, r["changed"], r["mine"][pid5]), (200, [pid5], "13"))                          # один раз — можно
        self.assertEqual(self.req("POST", "/api/asg/answer", {"id": aid, "task": pid5, "answer": "12", "change": True}, tok)[0], 409)  # второй — нет
        server.APP.db.x("UPDATE asg_runs SET answers=json_set(answers, '$.\"b:5\".a', '12') WHERE asg_id=? AND student_id=?", (aid, me))  # вернём верный для проверок ниже
        self.req("POST", "/api/asg/answer", {"id": aid, "task": pid27, "answer": "10 99"}, tok)      # половина №27
        self.req("POST", "/api/asg/answer", {"id": aid, "task": p19, "answer": "5"}, tok)
        st, r = self.req("POST", "/api/asg/answer", {"id": aid, "task": p20, "answer": "4"}, tok)
        self.assertEqual(sorted(r["done"]), sorted([pid5, pid27, self.pupil_code(tok, "b:g")]))
        self.req("POST", "/api/asg/away", {"id": aid}, tok)
        self.req("POST", "/api/asg/away", {"id": aid, "kind": "fs"}, tok)
        self.req("POST", "/api/asg/away", {"id": aid, "kind": "fs"}, tok)
        ev = self.admin("GET", "/api/admin/feed?since=0")[1]["events"]                 # учителю — уведомления в ленте
        self.assertEqual(sorted(e["kind"] for e in ev if e["student_id"] == me), ["away", "fs", "fs", "start"])
        # учитель видит онлайн: сколько сдано и сколько верно
        self.assertEqual(self.req("POST", "/api/solution", {"task": pid5, "code": "print(12)"}, tok)[0], 200)   # решение прикреплено
        st, live = self.admin("GET", f"/api/admin/asg/live?id={aid}")
        self.assertEqual(st, 200, live)
        row = next(x for x in live["rows"] if x["id"] == me)
        self.assertEqual((row["sol"], row["tasks"]), (1, 3))
        self.assertEqual((row["status"], row["answered"], row["ok"], row["half"], row["bad"], row["away"], row["fs"]), ("work", 4, 2, 1, 1, 1, 2))
        self.assertEqual(len(row["cells"]), len(live["items"]))               # по каждому заданию (у 19–21 — по вопросу)
        self.assertEqual(sorted(v for v in row["cells"] if v is not None), [0, 0.5, 1, 1])
        self.assertEqual(next(x for x in live["rows"] if x["id"] == me2)["status"], "none")
        self.assertEqual(set(next(x for x in live["rows"] if x["id"] == me2)["cells"]), {None})
        st, r = self.req("POST", "/api/asg/finish", {"id": aid}, tok)
        self.assertEqual(st, 200, r)
        self.assertEqual((r["result"]["ok"], r["result"]["half"], r["result"]["bad"], r["result"]["pct"], r["result"]["grade"]),
                         (2, 1, 1, 63, 4))                                    # 2.5 из 4 = 63% → «4» (порог 60)
        self.assertEqual(self.req("POST", "/api/asg/finish", {"id": aid}, tok)[1]["result"]["grade"], 4)   # повторно — то же
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", f"/api/admin/asg/archive?id={aid}", headers={"Cookie": "egeadm=admtest"})
        r = c.getresponse()
        page = r.read().decode("utf-8")
        c.close()
        self.assertEqual(r.status, 200)
        self.assertIn("Результат: 2.5 / 4 баллов", page)                   # самостоятельная: итог и уходы со вкладки
        self.assertIn("Уходы со вкладки: 1", page)
        self.assertIn("print(12)", page)                                    # прикреплённое решение
        n = server.APP.db.q("SELECT COUNT(*) AS c FROM attempts WHERE student_id=? AND reason='work'", (me,), one=True)["c"]
        self.assertEqual(n, 4)                                               # в журнал — один раз
        self.assertEqual(self.check(tok, pid5, answer="12")[0], 200)          # после сдачи — обычная тренировка
        st, rv = self.req("GET", f"/api/asg/review?id={aid}", token=tok)
        self.assertTrue(rv["locked"])                                       # одноклассница ещё не сдавала — ответов не видно
        self.assertNotIn("items", rv)
        self.assertEqual(self.req("GET", f"/api/asg/review?id={aid}", token=tok2)[0], 409)     # не сдала — разбора нет
        # вторая ученица начала, учитель завершает для всех — оценка ставится по сданному
        self.req("POST", "/api/asg/start", {"id": aid}, tok2)
        self.req("POST", "/api/asg/answer", {"id": aid, "task": self.pupil_code(tok2, "b:5"), "answer": "12"}, tok2)
        st, c = self.admin("POST", "/api/admin/asg/close", {"id": aid})
        self.assertEqual((st, c["finished"]), (200, 1))
        st, rv = self.req("GET", f"/api/asg/review?id={aid}", token=tok)    # завершена для всех — разбор открыт
        self.assertEqual(st, 200, rv)
        it5 = next(x for x in rv["items"] if x["task"] == pid5)
        self.assertEqual((it5["mine"], it5["answer"], it5["credit"], it5["code"]), ("12", "12", 1.0, "print(12)"))
        self.assertIn("решение", it5["sol"])
        st, r = self.req("POST", "/api/asg/answer", {"id": aid, "task": pid27, "answer": "10 20"}, tok2)
        self.assertTrue(r["closed"])
        self.assertEqual((r["result"]["ok"], r["result"]["blank"], r["result"]["grade"], r["result"]["forced"]), (1, 3, 2, True))
        tok3 = self.login("Опоздалов Олег")
        me3 = self.req("GET", "/api/me", token=tok3)[1]["sid"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [me3]})
        self.assertEqual(self.req("POST", "/api/asg/start", {"id": aid}, tok3)[0], 409)          # закрыта — не начать
        # состав начатой контрольной не меняется
        st, d = self.admin("POST", "/api/admin/assignment/save", {"id": aid, "class_id": cid, "title": "К", "strict": True, "tasks": ["b:5"]})
        self.assertEqual(st, 409, d)
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_fast_solve_costs_xp(self):
        # верно, но быстрее минуты с открытия задания (по часам сервера) — −1 XP вместо опыта
        tok = self.login("Быстров Борис")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        pid5, pid6 = self.pupil_code(tok, "b:5"), self.pupil_code(tok, "b:6")
        self.req("POST", "/api/open", {"task": pid5}, tok)
        server.OPENED.get(sid, "b:5")["ts"] -= 20                            # открыл 20 секунд назад
        st, r = self.check(tok, pid5, answer="12", spent_ms=999999)            # клиент «сказал» больше — верим серверу
        self.assertTrue(r["correct"] and r["fast"])
        self.assertEqual(r["game"]["xp"], 0)                                   # −1, но ниже нуля опыт не уходит
        self.req("POST", "/api/open", {"task": pid6}, tok)
        server.OPENED.get(sid, "b:6")["ts"] -= 90                            # полторы минуты — честное решение
        st, r = self.check(tok, pid6, answer="7")
        self.assertFalse(r["fast"])
        self.assertEqual(r["game"]["xp"], server.task_xp(server.APP.bank.tasks["b:6"]["n"], server.APP.bank.tasks["b:6"].get("r")) + 5 - 1)                  # −1 за быстрое, задание, «Первый шаг»
        self.req("POST", "/api/open", {"task": pid5}, tok)                     # быстрое решение не засчитано решённым:
        server.OPENED.get(sid, "b:5")["ts"] -= 120                           # честный повтор даёт полный опыт
        st, r = self.check(tok, pid5, answer="12")
        self.assertEqual(r["game"]["xp"], server.task_xp(server.APP.bank.tasks["b:6"]["n"], server.APP.bank.tasks["b:6"].get("r")) + server.task_xp(server.APP.bank.tasks["b:5"]["n"], server.APP.bank.tasks["b:5"].get("r")) + 5 - 1)
        # решённое до появления правила задним числом не пересчитывается
        server.APP.db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score,spent_ms) VALUES(?,?,?,?,?,?,?,?)",
                        (sid, server.fast_xp_since(server.APP.db) - 100, "b:27", 27, "[]", "1", 1.0, 5000))
        self.assertGreaterEqual(server.game_summary(server.APP.db, sid)["xp"], 46)   # +22 за №27 (и достижения), без −1

    def test_reason_from_browser_gives_no_repeat_xp(self):
        # лазейка из журнала: одно и то же задание по кругу с «почему выдано: asg» — каждый раз опыт
        tok = self.login("Кругов Костя")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        pid5 = self.pupil_code(tok, "b:5")
        xp = []
        for reason in ("new", "asg", "asg", "work", "asg"):
            self.req("POST", "/api/open", {"task": pid5}, tok)
            server.OPENED.get(sid, "b:5")["ts"] -= 120
            st, r = self.check(tok, pid5, answer="12", reason=reason)
            xp.append(r["game"]["xp"])
        self.assertEqual(len(set(xp)), 1, xp)                                # опыт — только за первое решение
        self.assertNotIn("work", {r["reason"] for r in server.APP.db.q("SELECT reason FROM attempts WHERE student_id=?", (sid,))})

    def test_exploit_window_cuts_all_xp(self):
        # пользовался лазейкой (5+ повторов с «подборка») — срезается весь опыт с первого повтора до исправления
        db = server.APP.db
        sid = db.x("INSERT INTO students(name,name_key,token,created,last_seen) VALUES('Багов Борис','багов борис','tkbug',0,0)")
        t0 = time.time() - 3 * 3600
        add = lambda ts, tid, n, reason, ms=120000: db.x(
            "INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score,spent_ms,reason) VALUES(?,?,?,?,?,?,?,?,?)",
            (sid, ts, tid, n, "[]", "x", 1.0, ms, reason))
        add(t0, "b:5", 5, "new")                                            # честно, до лазейки
        for k in range(8):
            add(t0 + 300 + k * 20, "b:5", 5, "asg")                         # честное повторение подборки (по 2 минуты) — не лазейка
        for k in range(12):
            add(t0 + 600 + k * 30, "b:5", 5, "asg", 6000)                   # по кругу по 6 секунд — лазейка
        add(t0 + 1200, "b:6", 6, "new")                                     # пока пользовался — тоже срезается
        fixed = t0 + 3600
        old = db.setting("asg_exploit_fixed")
        db.setting("asg_exploit_fixed", str(fixed))
        add(fixed + 60, "b:27", 27, "new")                                  # после исправления — снова считается
        g = server.game_summary(db, sid)
        x5 = server.task_xp(5, server.APP.bank.tasks["b:5"].get("r"))
        x27 = server.task_xp(27, server.APP.bank.tasks["b:27"].get("r"))
        self.assertEqual(g["cheat"][0], t0 + 600)
        self.assertEqual(g["xp"], x5 + 5 + x27 + server.ACH_XP["lucky"])     # №5 и «Первый шаг» до; №27 и «Новичкам везёт» после; №6 срезан
        db.setting("asg_exploit_fixed", old)
        db.x("DELETE FROM attempts WHERE student_id=?", (sid,))
        db.x("DELETE FROM students WHERE id=?", (sid,))

    def test_task_xp_scale(self):
        # №1–10 — 10 XP, №11–27 — по номеру; +5 за каждую ступень сложности выше первой
        self.assertEqual([server.task_xp(n) for n in (1, 7, 10, 11, 17, 27)], [10, 10, 10, 11, 17, 27])
        self.assertEqual([server.task_xp(5, r) for r in (1, 2, 3, 4, 5)], [10, 15, 20, 25, 30])
        self.assertEqual(server.task_xp(27, 5), 47)
        self.assertEqual(server.task_xp(7, None) * 7, 70)                    # 7 заданий №1–10 → 70 XP

    def test_seen_answer_gives_no_xp(self):
        # лазейка: ошибиться дважды → увидеть правильный ответ → открыть задание снова и ввести его
        tok = self.login("Лазейкин Лёва")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        pid6 = self.pupil_code(tok, "b:6")
        self.req("POST", "/api/open", {"task": pid6}, tok)
        server.OPENED.get(sid, "b:6")["ts"] -= 120
        self.check(tok, pid6, answer="1")
        st, r = self.check(tok, pid6, answer="2")
        self.assertEqual(r["answer"], "7")                                   # ответ показан
        server.OPENED.reset(sid, "b:6")
        server.OPENED.get(sid, "b:6")["ts"] -= 120                          # открыл снова, «подумал» две минуты
        st, r = self.check(tok, pid6, answer="7")
        self.assertTrue(r["correct"] and r["nocount"])
        self.assertEqual(r["game"]["xp"], 0)                                 # ни опыта, ни «Первого шага»
        h = self.req("GET", "/api/history", token=tok)[1]["h"]
        self.assertEqual([x[10] for x in h], [0, 1])                         # сайт тоже знает, что ответ не засчитан
        # а задание, ответ на которое не показывали, — как обычно
        pid5 = self.pupil_code(tok, "b:5")
        self.req("POST", "/api/open", {"task": pid5}, tok)
        server.OPENED.get(sid, "b:5")["ts"] -= 120
        st, r = self.check(tok, pid5, answer="12")
        self.assertFalse(r["nocount"])
        self.assertEqual(r["game"]["xp"], server.task_xp(server.APP.bank.tasks["b:5"]["n"], server.APP.bank.tasks["b:5"].get("r")) + 5)
        self.assertNotIn("flash", [a["id"] for a in r["game"]["ach"]])       # «Флэш» за скорость убран

    def test_repeats_do_not_count_retroactively(self):
        # нафармленное раньше повторами снимается: засчитывается только первое решение задания
        db = server.APP.db
        sid = db.x("INSERT INTO students(name,name_key,token,created,last_seen) VALUES('Фармов Фёдор','фармов фёдор','tkfarm',0,0)")
        t0 = time.time() - 30 * 86400
        for k in range(20):                                                 # одно задание №5 двадцать раз за месяц
            db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score,spent_ms) VALUES(?,?,?,?,?,?,?,?)",
                 (sid, t0 + k * 86400, "b:5", 5, "[]", "12", 1.0, 120000))
        g = server.game_summary(db, sid)
        self.assertEqual(g["fire"], 0)                                      # огонёк повторами не горел
        got = {a["id"] for a in g["ach"] if a["got"]}
        self.assertNotIn("days7", got)
        self.assertEqual(g["xp"], server.task_xp(server.APP.bank.tasks["b:5"]["n"], server.APP.bank.tasks["b:5"].get("r")) + 5)                               # №5 один раз + «Первый шаг»
        db.x("DELETE FROM attempts WHERE student_id=?", (sid,))
        db.x("DELETE FROM students WHERE id=?", (sid,))

    def test_fire_streak_on_server(self):
        db = server.APP.db
        sid = db.x("INSERT INTO students(name,name_key,token,created,last_seen) VALUES('Огнев Олег','огнев олег','tkfire',0,0)")
        noon = time.mktime(datetime.date.today().timetuple()) + 12 * 3600
        for back, n in ((0, 3), (1, 4), (2, 3), (4, 5)):      # сегодня, вчера, позавчера; 3 дня назад — пропуск
            for i in range(n):
                db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score) VALUES(?,?,?,?,?,?,?)",
                     (sid, noon - back * 86400 + i, f"b:{i}", 5, "[]", "1", 0))
        self.assertEqual(server.game_summary(db, sid, brief=True)["fire"], 3)
        for t in ("attempts", "students"):
            db.x(f"DELETE FROM {t} WHERE {'student_id' if t == 'attempts' else 'id'}=?", (sid,))

    def test_brief_summary_cache_refreshes(self):
        db = server.APP.db
        sid = db.x("INSERT INTO students(name,name_key,token,created,last_seen) VALUES('Кэшев Кирилл','кэшев кирилл','tkcache',0,0)")
        def add(i):
            db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score) VALUES(?,?,?,?,?,?,?)",
                 (sid, time.time() - 60 + i, f"cache:{i}", 2, "[]", "1", 1.0))
        add(0)
        xp1 = server.game_summary(db, sid, brief=True)["xp"]
        self.assertEqual(server.game_summary(db, sid, brief=True)["xp"], xp1)      # из кэша — то же самое
        add(1)                                                                     # новый ответ — кэш сбрасывается
        self.assertGreater(server.game_summary(db, sid, brief=True)["xp"], xp1)
        db.x("DELETE FROM attempts WHERE student_id=?", (sid,))
        db.x("DELETE FROM students WHERE id=?", (sid,))

    def test_course_password(self):
        tok = self.login("Курсовой Кирилл")
        self.assertFalse(self.req("GET", "/api/me", token=tok)[1]["course"])
        self.assertEqual(self.req("POST", "/api/course/unlock", {"password": "x"}, tok)[0], 403)      # пароль ещё не задан
        st, d = self.admin("POST", "/api/admin/course", {"password": "сова2026"})
        self.assertEqual((st, d["set"]), (200, True))
        self.assertEqual(self.req("POST", "/api/course/unlock", {"password": "неверно"}, tok)[0], 403)
        self.assertEqual(self.req("POST", "/api/course/unlock", {"password": "сова2026"}, tok)[0], 200)
        self.assertTrue(self.req("GET", "/api/me", token=tok)[1]["course"])
        who = self.admin("GET", "/api/admin/course/list")[1]["students"]                          # список для главного учителя
        self.assertEqual([w["name"] for w in who], ["Курсовой Кирилл"])
        self.assertTrue(who[0]["ts"])
        self.admin("POST", "/api/admin/course", {"revoke": True})                                 # закрыть всем
        self.assertFalse(self.req("GET", "/api/me", token=tok)[1]["course"])
        tok2 = self.login("Подборщик Пароля")
        codes = [self.req("POST", "/api/course/unlock", {"password": f"p{i}"}, tok2)[0] for i in range(server.COURSE_TRIES + 1)]
        self.assertEqual(codes[-1], 429)                                                          # подбор пароля — стоп
        self.assertEqual(self.req("POST", "/api/course/unlock", {"password": "сова2026"}, tok2)[0], 429)
        self.assertEqual(self.req("GET", "/api/course/lesson?n=5", token=tok)[0], 403)            # курс закрыт — слайдов нет
        self.admin("POST", "/api/admin/course", {"password": "сова2026"})
        self.req("POST", "/api/course/unlock", {"password": "сова2026"}, tok)
        (server.HERE / "course").mkdir(exist_ok=True)                                              # презентация из репозитория
        (server.HERE / "course" / "5.json").write_text((Path(__file__).resolve().parent.parent / "course" / "5.json").read_text(encoding="utf-8"), encoding="utf-8")
        st, d = self.req("GET", "/api/course/lesson?n=5", token=tok)
        self.assertEqual(st, 200)
        self.assertGreater(len(d["slides"]), 10)                                                  # презентация №5 на месте
        self.assertEqual(self.req("GET", "/api/course/lesson?n=99", token=tok)[1]["slides"], [])
        self.admin("POST", "/api/admin/course", {"off": True})
        self.assertFalse(self.admin("GET", "/api/admin/info")[1]["course_set"])

    def test_course_sets_and_progress(self):
        # подборки курса собирает сервер; главный учитель видит прогресс: слайды и решённые задания подборок
        self.admin("POST", "/api/admin/course", {"password": "лиса2026"})
        tok = self.login("Прогрессов Пётр")
        self.assertEqual(self.req("GET", "/api/course/sets", token=tok)[0], 403)                 # курс не открыт
        self.req("POST", "/api/course/unlock", {"password": "лиса2026"}, tok)
        st, d = self.req("GET", "/api/course/sets", token=tok)
        self.assertEqual(st, 200, d)
        p5 = self.pupil_code(tok, "b:5")
        self.assertIn(p5, [i for v in d["sets"]["5"].values() for i in v])                     # задание №5 попало в подборки урока
        (server.HERE / "course").mkdir(exist_ok=True)
        (server.HERE / "course" / "5.json").write_text((Path(__file__).resolve().parent.parent / "course" / "5.json").read_text(encoding="utf-8"), encoding="utf-8")
        self.assertEqual(self.req("POST", "/api/course/seen", {"n": 5, "slide": 7, "total": 34}, tok)[0], 200)
        self.req("POST", "/api/course/seen", {"n": 5, "slide": 3, "total": 34}, tok)              # назад — максимум не уменьшается
        self.assertEqual(self.req("POST", "/api/course/seen", {"n": 5, "slide": 99, "total": 34}, tok)[0], 400)
        self.req("POST", "/api/open", {"task": p5}, tok)
        self.check(tok, p5, answer="12")
        st, d = self.admin("GET", "/api/admin/course/progress")
        self.assertEqual(st, 200, d)
        me = next(s for s in d["students"] if s["name"] == "Прогрессов Пётр")
        self.assertEqual(me["lessons"]["5"]["seen"], 7)
        self.assertGreaterEqual(sum(v["done"] for v in me["lessons"]["5"]["sets"].values()), 1)   # в маленьком банке контрольная повторяет задания
        self.assertGreater(me["pct"], 0)
        sid = me["id"]
        st, d = self.admin("GET", f"/api/admin/course/progress?id={sid}")
        tasks = [t for v in d["students"][0]["lessons"]["5"]["sets"].values() for t in v["tasks"]]
        self.assertEqual({t["st"] for t in tasks if t["id"] == "b:5"}, {"ok"})
        self.admin("POST", "/api/admin/course", {"off": True})

    def test_pycourse_access_levels_check(self):
        # курс программирования закрыт: открывает учитель; уровни по порядку; ответ проверяет сервер и не отдаёт заранее
        d = server.HERE / "pycourse"
        (d / "data" / "m90" / "t1").mkdir(parents=True, exist_ok=True)
        (d / "data" / "m90" / "t1" / "a.txt").write_text("1\n2\n", encoding="utf-8")
        lv = lambda i, ans: {"title": f"Уровень {i}", "goal": "", "need": 1, "slides": [{"t": "text", "h": "Слайд", "html": "<p>x</p>"}],
                             "tasks": [{"id": f"m90.t{i}", "h": "Задача", "cond": "<p>?</p>", "stars": 1, "ans": ans, "sol": "print(42)"}]}
        mod = {"id": "m90", "n": 5, "title": "Тест", "icon": "🐍", "sub": "", "levels": [lv(1, "2, 5"), lv(2, "abc")]}
        mod['levels'][0]['tasks'][0]['files'] = [{'name': 'a.txt', 'url': 'pyc-data/m90/t1/a.txt'}]
        (d / "m90.json").write_text(json.dumps(mod, ensure_ascii=False), encoding="utf-8")
        (d / "index.json").write_text(json.dumps([{**{k: mod[k] for k in ("id", "n", "title", "icon", "sub")}, "group": "ege",
                                                   "levels": [{"title": x["title"], "goal": "", "need": 1, "tasks": [t["id"] for t in x["tasks"]],
                                                               "slides": 1} for x in mod["levels"]]}], ensure_ascii=False), encoding="utf-8")
        tok = self.login("Кодов Константин")
        me = self.req("GET", "/api/me", token=tok)[1]
        # курс — по паролю, как раздел «Курс»: пока пароль не задан, закрыт у всех учеников
        self.assertEqual((me["pyc"], me["pyc_pw"]), (False, False))
        self.assertEqual(self.req("GET", "/api/pyc", token=tok)[1], {"access": False, "pw": False})
        self.assertEqual(self.req("GET", "/api/pyc/level?m=m90&l=0", token=tok)[0], 403)
        self.assertEqual(self.req("POST", "/api/pyc/unlock", {"password": "kod-2026"}, tok)[0], 403)
        self.assertEqual(self.admin("POST", "/api/admin/pyc/access", {"student_id": me["sid"], "on": True})[0], 404)  # галочек нет
        self.assertEqual(self.admin("POST", "/api/admin/pyc/password", {"password": "12"})[0], 400)    # слишком короткий
        st, r = self.admin("POST", "/api/admin/pyc/password", {"password": "kod-2026"})
        self.assertEqual((st, r["pw_set"], r["students"]), (200, True, 0))
        self.assertNotIn("kod-2026", json.dumps([dict(x) for x in server.APP.db.q("SELECT * FROM settings")]))  # в базе только хеш
        me = self.req("GET", "/api/me", token=tok)[1]
        self.assertEqual((me["pyc"], me["pyc_pw"]), (False, True))                                 # у ученика — замок и поле пароля
        self.assertEqual(self.req("GET", "/api/pyc", token=tok)[1], {"access": False, "pw": True})
        self.assertEqual(self.req("POST", "/api/pyc/unlock", {"password": "kod-2025"}, tok)[0], 403)
        self.assertEqual(self.req("POST", "/api/pyc/unlock", {"password": " kod-2026 "}, tok)[0], 200)
        st, plan = self.req("GET", "/api/pyc", token=tok)
        self.assertTrue(plan["access"])
        self.assertEqual(plan["modules"][0]["open"], 1)                                          # открыт только первый уровень
        st, L = self.req("GET", "/api/pyc/level?m=m90&l=0", token=tok)
        self.assertEqual(st, 200, L)
        self.assertNotIn("ans", L["level"]["tasks"][0])                                          # ответа и разбора заранее нет
        self.assertNotIn("sol", L["level"]["tasks"][0])
        self.assertEqual(self.req("GET", "/api/pyc/level?m=m90&l=1", token=tok)[0], 403)          # второй уровень закрыт
        self.assertEqual(self.req("POST", "/api/pyc/check", {"task": "m90.t2", "answer": "abc"}, tok)[0], 403)
        st, r = self.req("POST", "/api/pyc/check", {"task": "m90.t1", "answer": "7"}, tok)
        self.assertEqual((r["ok"], r["tries"]), (False, 1))
        self.assertNotIn("sol", r)
        st, r = self.req("POST", "/api/pyc/check", {"task": "m90.t1", "answer": " 2 ;5 ", "code": "print(2, 5)"}, tok)
        self.assertTrue(r["ok"])                                                                  # «2, 5» = «2 ;5»
        self.assertTrue(r["opened"])                                                              # открылся следующий уровень
        self.assertEqual(r["sol"], "print(42)")
        self.assertEqual(self.req("GET", "/api/pyc/level?m=m90&l=1", token=tok)[0], 200)
        self.assertEqual(self.req("GET", "/pyc-data/m90/t1/a.txt")[0], 401)
        self.assertEqual(self.req("GET", "/pyc-data/m90/t1/a.txt", token=tok)[1], b"1\n2\n")
        self.assertEqual(self.req("GET", "/pycourse/m90.json")[0], 404)                         # а уроки с ответами — нет
        st, a = self.admin("GET", "/api/admin/pyc")
        self.assertEqual([x["id"] for x in a["students"]], [me["sid"]])                            # в списке — только вошедшие
        row = a["students"][0]
        self.assertEqual((row["done"], row["mods"], row["free"]), (1, {"m90": {"done": 1, "bad": 0}}, False))
        self.assertTrue(row["since"])                                                             # учитель видит, когда вошёл
        st, det = self.admin("GET", f"/api/admin/pyc/student?id={me['sid']}")
        t1 = det["modules"][0]["levels"][0]["tasks"][0]
        self.assertEqual((t1["ok"], t1["tries"], t1["code"]), (True, 2, "print(2, 5)"))
        # другой ученик пароля не знает — курс ему закрыт; подбирать пароль не выйдет
        tok2 = self.login("Подборов Пётр")
        self.assertFalse(self.req("GET", "/api/pyc", token=tok2)[1]["access"])
        # учитель открывает ученику все уровни сразу: второй уровень доступен без решённых задач первого
        self.assertEqual(self.req("POST", "/api/pyc/unlock", {"password": "kod-2026"}, tok2)[0], 200)
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        self.assertEqual(self.req("GET", "/api/pyc/level?m=m90&l=1", token=tok2)[0], 403)
        self.assertEqual(self.admin("POST", "/api/admin/pyc/free", {"student_id": sid2, "on": True})[0], 200)
        self.assertEqual(self.req("GET", "/api/pyc", token=tok2)[1]["modules"][0]["open"], 2)
        self.assertEqual(self.req("GET", "/api/pyc/level?m=m90&l=1", token=tok2)[0], 200)
        self.assertNotIn("sol", self.req("GET", "/api/pyc/level?m=m90&l=1", token=tok2)[1]["level"]["tasks"][0])  # разбор — нет
        self.assertTrue(next(x for x in self.admin("GET", "/api/admin/pyc")[1]["students"] if x["id"] == sid2)["free"])
        self.admin("POST", "/api/admin/pyc/free", {"student_id": sid2, "on": False})
        self.assertEqual(self.req("GET", "/api/pyc/level?m=m90&l=1", token=tok2)[0], 403)
        tok2 = self.login("Переборов Павел")                                                      # этот пароль подбирает
        for _ in range(server.COURSE_TRIES):
            self.req("POST", "/api/pyc/unlock", {"password": "kod-0000"}, tok2)
        self.assertEqual(self.req("POST", "/api/pyc/unlock", {"password": "kod-2026"}, tok2)[0], 429)
        # «Закрыть всем» — снова нужен пароль; «Выключить курс» — пароль сброшен, закрыт у всех
        st, r = self.admin("POST", "/api/admin/pyc/password", {"revoke": True})
        self.assertEqual((r["pw_set"], r["students"]), (True, 0))
        self.assertFalse(self.req("GET", "/api/pyc", token=tok)[1]["access"])
        self.assertEqual(self.req("POST", "/api/pyc/unlock", {"password": "kod-2026"}, tok)[0], 200)
        self.admin("POST", "/api/admin/pyc/password", {"off": True})
        self.assertEqual(self.req("GET", "/api/pyc/level?m=m90&l=0", token=tok)[0], 403)
        self.assertEqual(self.req("POST", "/api/pyc/unlock", {"password": "kod-2026"}, tok)[0], 403)
        self.assertEqual(self.req("GET", "/api/me", token=tok)[1]["pyc_pw"], False)
        shutil.rmtree(d)

    def test_lab_password_admin(self):
        """Пароль лабораторий задаётся в админке отдельно от курсов: в базе только хеш, «закрыть всем» и «выключить» работают."""
        tok = self.login("Лабов Леонид")
        self.assertEqual(self.req("GET", "/api/lab", token=tok)[1], {"access": False, "pw": False})
        self.assertEqual(self.admin("GET", "/api/admin/lab/password")[1]["pw_set"], False)
        self.assertEqual(self.admin("POST", "/api/admin/lab/password", {"password": "12"})[0], 400)
        st, r = self.admin("POST", "/api/admin/lab/password", {"password": "synthetic-lab-77"})
        self.assertEqual((st, r["pw_set"], r["students"]), (200, True, 0))
        self.assertNotIn("synthetic-lab-77", json.dumps([dict(x) for x in server.APP.db.q("SELECT * FROM settings")]))
        self.assertFalse(server.APP.db.setting("pyc_pw"))                      # другие пароли не тронуты
        self.assertEqual(self.req("POST", "/api/lab/unlock", {"password": "wrong-pass"}, tok)[0], 403)
        self.assertTrue(self.req("POST", "/api/lab/unlock", {"password": "synthetic-lab-77"}, tok)[1]["access"])
        self.assertEqual(self.admin("GET", "/api/admin/lab/password")[1]["students"], 1)
        r = self.admin("POST", "/api/admin/lab/password", {"revoke": True})[1]
        self.assertEqual((r["pw_set"], r["students"]), (True, 0))
        self.assertFalse(self.req("GET", "/api/lab", token=tok)[1]["access"])
        r = self.admin("POST", "/api/admin/lab/password", {"off": True})[1]
        self.assertEqual(r["pw_set"], False)
        self.assertEqual(self.req("GET", "/api/lab", token=tok)[1], {"access": False, "pw": False})

    def test_access_passwords_in_one_place(self):
        """«Пароли и доступы»: курс по заданиям, курс программирования и лаборатории — одна точка; в базе только хеши."""
        tok = self.login("Доступов Денис")
        st, d = self.admin("GET", "/api/admin/access")
        self.assertEqual((st, d["course"]["set"], d["pyc"]["set"], d["lab"]["set"]), (200, False, False, False))
        self.assertEqual(self.admin("POST", "/api/admin/access", {"kind": "course", "password": "12"})[0], 400)
        self.assertEqual(self.admin("POST", "/api/admin/access", {"kind": "nope", "password": "abcd1234"})[0], 400)
        d = self.admin("POST", "/api/admin/access", {"kind": "course", "password": "synthetic-course-1"})[1]
        self.assertEqual((d["course"]["set"], d["pyc"]["set"], d["lab"]["set"]), (True, False, False))
        self.assertEqual(self.req("POST", "/api/course/unlock", {"password": "synthetic-course-1"}, tok)[0], 200)
        self.assertEqual(self.admin("GET", "/api/admin/access")[1]["course"]["students"], 1)
        # смена пароля: вошедший остаётся, новый пароль работает, старый — нет
        self.admin("POST", "/api/admin/access", {"kind": "course", "password": "synthetic-course-2"})
        self.assertTrue(self.req("GET", "/api/me", token=tok)[1]["course"])
        self.admin("POST", "/api/admin/access", {"kind": "course", "revoke": True})
        self.assertFalse(self.req("GET", "/api/me", token=tok)[1]["course"])
        self.assertEqual(self.req("POST", "/api/course/unlock", {"password": "synthetic-course-1"}, tok)[0], 403)
        self.assertEqual(self.req("POST", "/api/course/unlock", {"password": "synthetic-course-2"}, tok)[0], 200)
        # один пароль на всё
        d = self.admin("POST", "/api/admin/access", {"all": "synthetic-all-3"})[1]
        self.assertTrue(all(d[k]["set"] for k in ("course", "pyc", "lab")))
        self.assertTrue(self.req("POST", "/api/lab/unlock", {"password": "synthetic-all-3"}, tok)[1]["access"])
        self.assertEqual(self.req("POST", "/api/pyc/unlock", {"password": "synthetic-all-3"}, tok)[0], 200)
        dump = json.dumps([dict(x) for x in server.APP.db.q("SELECT * FROM settings")])
        for pw in ("synthetic-course-1", "synthetic-course-2", "synthetic-all-3"):
            self.assertNotIn(pw, dump)
        # лаборатория Arduino: «один пароль на всё» её не задаёт; пароль лабораторий её не открывает — у неё свой
        self.assertFalse(d["ard"]["set"])
        self.assertEqual(self.req("POST", "/api/arduino/unlock", {"password": "synthetic-all-3"}, tok)[0], 403)
        me = self.req("GET", "/api/me", token=tok)[1]
        self.assertEqual((me["lab"], me["ard"], me["ard_pw"]), (True, False, False))
        d = self.admin("POST", "/api/admin/access", {"kind": "ard", "password": "synthetic-ard-4"})[1]
        self.assertTrue(d["ard"]["set"])
        self.assertEqual(self.req("POST", "/api/arduino/unlock", {"password": "synthetic-all-3"}, tok)[0], 403)
        self.assertTrue(self.req("POST", "/api/arduino/unlock", {"password": "synthetic-ard-4"}, tok)[1]["access"])
        self.assertTrue(self.req("GET", "/api/me", token=tok)[1]["ard"])
        self.assertEqual(self.admin("GET", "/api/admin/access")[1]["ard"]["students"], 1)
        self.assertNotIn("synthetic-ard-4", json.dumps([dict(x) for x in server.APP.db.q("SELECT * FROM settings")]))
        d = self.admin("POST", "/api/admin/access", {"kind": "ard", "off": True})[1]
        self.assertEqual((d["ard"]["set"], d["ard"]["students"], d["lab"]["set"]), (False, 0, True))
        self.assertFalse(self.req("GET", "/api/me", token=tok)[1]["ard"])
        # выключить один раздел — остальные не трогаются
        d = self.admin("POST", "/api/admin/access", {"kind": "pyc", "off": True})[1]
        self.assertEqual((d["course"]["set"], d["pyc"]["set"], d["lab"]["set"], d["pyc"]["students"]), (True, False, True, 0))
        for k in ("course", "lab"):                          # общая база тестов: возвращаем всё как было
            self.admin("POST", "/api/admin/access", {"kind": k, "off": True})
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        server.APP.db.x("DELETE FROM students WHERE id=?", (sid,))      # лишний ученик сдвинул бы лиги в других тестах

    def test_funny_achievements(self):
        db = server.APP.db
        sid = db.x("INSERT INTO students(name,name_key,token,created,last_seen) VALUES('Шутов Шура','шутов шура','tkfun',0,0)")
        fri13 = time.mktime((2026, 3, 13, 12, 0, 0, 0, 0, -1))            # пятница, 13 марта 2026
        rows = [(fri13 - 30 * 86400, 2, 1, None)]                          # месяц назад — потом перерыв (Феникс)
        rows += [(fri13 + i, 3, 0, None) for i in range(1, 6)]             # пять ошибок подряд…
        rows += [(fri13 + 10, 6, 1, 15000), (fri13 + 11, 27, 1, 60000)]   # …и решено: №6 быстро, первое же №27 верно
        for i, (ts, n, sc, ms) in enumerate(rows):
            db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score,spent_ms) VALUES(?,?,?,?,?,?,?,?)",
                 (sid, ts, f"fun:{i}", n, "[]", "1", sc, ms))
        for k, sc in enumerate((0, 0, 0, 1)):                               # одно и то же задание: три раза мимо, потом верно
            db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score,spent_ms) VALUES(?,?,?,?,?,?,?,?)",
                 (sid, fri13 + 20 + k, "fun:stub", 8, "[]", "1", sc, 2000000))
        clock, server.ACH_CLOCK = server.ACH_CLOCK, time.localtime          # здесь нужны настоящие даты попыток
        try:
            got = {a["id"] for a in server.game_summary(db, sid)["ach"] if a["got"]}
        finally:
            server.ACH_CLOCK = clock
        self.assertTrue({"bug", "phoenix", "fri13", "lucky", "stubborn", "snail"} <= got, got)
        self.assertFalse({"pi", "newyear", "cinderella", "perfect", "dejavu", "rainbow"} & got)
        db.x("DELETE FROM attempts WHERE student_id=?", (sid,))
        db.x("DELETE FROM students WHERE id=?", (sid,))

    # ------------------------------------------------------------ соревнования
    def test_league_week_rollover(self):
        db = server.APP.db
        prev = server.ranking_rules.period_bounds("week", time.time())[0] - 4 * 86400  # середина прошлой недели лиг
        sids = []
        for i in range(16):                                               # 16 человек в серебряной лиге
            sid = db.x("INSERT INTO students(name,name_key,token,created,last_seen) VALUES(?,?,?,0,0)",
                       (f"Лигов{chr(1040 + i)} Л", f"лигов{i} л", f"tklg{i}"))
            db.x("INSERT INTO leagues(student_id, league, week) VALUES(?,1,?)", (sid, server.ranking_rules.period_key("week", prev)))
            for k in range(i):                                            # i-й ученик решил i заданий
                db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score) VALUES(?,?,?,?,?,?,?)",
                     (sid, prev + k, f"lg:{i}:{k}", 2, "[]", "1", 1.0))
            sids.append(sid)
        db.setting("league_week", server.ranking_rules.period_key("week", prev))
        server.league_rollover(db)
        got = {sid: db.q("SELECT league, result, result_place FROM leagues WHERE student_id=?", (sid,), one=True) for sid in sids}
        self.assertEqual([got[x]["league"] for x in sids], [0, 0, 0] + [1] * 8 + [2] * 5)   # трое вниз, из серебра — пятеро вверх
        aw = {(r["student_id"], r["kind"]) for r in db.q("SELECT student_id, kind FROM awards")}
        self.assertIn((sids[15], "league1"), aw)                          # победитель лиги и повышение — в награды профиля
        self.assertEqual({k for x, k in aw if x in sids}, {"league1", "up"})
        self.assertEqual(sum(1 for x, k in aw if x in sids and k == "up"), 5)
        self.assertEqual(got[sids[15]]["result"], "up")
        self.assertEqual(got[sids[15]]["result_place"], 1)
        self.assertEqual(got[sids[0]]["result"], "down")
        server.league_rollover(db)                                        # повторно в ту же неделю — ничего не меняется
        self.assertEqual(db.q("SELECT league FROM leagues WHERE student_id=?", (sids[15],), one=True)["league"], 2)
        for sid in sids:
            for t in ("attempts", "leagues", "awards"):
                db.x(f"DELETE FROM {t} WHERE student_id=?", (sid,))
            db.x("DELETE FROM students WHERE id=?", (sid,))

    def test_daily_task_and_crown(self):
        tok = self.login("Дневной Денис")
        st, d = self.req("GET", "/api/daily", token=tok)
        self.assertEqual(st, 200, d)
        self.assertIsNone(d["task"])                                      # какое задание — только после «Решать»
        d = self.req("POST", "/api/daily/start", {}, tok)[1]
        real = self.real_for_token(tok, d["task"])
        ans = next(t for t in BANK["tasks"] if t["id"] == real)["ans"]
        self.req("POST", "/api/open", {"task": d["task"]}, tok)
        old_min, server.DAILY_MIN_SEC = server.DAILY_MIN_SEC, {n: 0 for n in range(1, 28)}
        try:
            self.check(tok, d["task"], answer=ans)
        finally:
            server.DAILY_MIN_SEC = old_min
        st, d = self.req("GET", "/api/daily", token=tok)
        mine = next(r for r in d["top"] if r["me"])                       # другие ученики тестов могли решить раньше
        self.assertEqual((mine["name"], mine["place"], d["my_place"]), ("Дневной Д.", d["my_place"], d["my_place"]))
        self.assertGreaterEqual(d["mine"], 0)
        # вчерашний самый быстрый носит корону
        me = self.req("GET", "/api/me", token=tok)[1]["sid"]
        y = (datetime.date.today() - datetime.timedelta(days=1)).isoformat()
        server.APP.db.x("INSERT INTO daily_results(day, student_id, task_id, ms, ts) VALUES(?,?,?,?,?)", (y, me, real, 5000, 0))
        self.assertEqual(self.req("GET", "/api/daily", token=tok)[1]["crown"], "Дневной Д.")
        board = self.req("GET", "/api/leaderboard", token=tok)[1]["boards"]
        self.assertIn("👑", [b["i"] for b in next(r for r in board["day"]["top"] if r["me"])["badges"]])
        self.assertEqual(board["league"]["name"], "Бронзовая лига")
        lgs = board.get("leagues") or self.req("GET", "/api/leaderboard", token=tok)[1]["boards"]["leagues"]
        self.assertEqual([x["name"] for x in lgs], ["Бронзовая лига", "Серебряная лига", "Золотая лига", "Алмазная лига"])
        self.assertTrue(any(r["me"] for r in lgs[0]["top"]))                # своя лига — со своей строкой
        # профиль: корона посчитана, значки у ника выбираются (до трёх и только полученные)
        st, pr = self.req("GET", "/api/profile", token=tok)
        self.assertEqual(st, 200, pr)
        self.assertTrue(pr["me"])
        self.assertEqual(next(a for a in pr["awards"] if a["k"] == "crown")["n"], 1)
        self.assertTrue(pr["ach"])                                          # первое задание решено — «Первый шаг»
        first = pr["ach"][0]["k"]
        self.assertEqual(self.req("POST", "/api/profile/badges", {"keys": ["duel"]}, tok)[0], 400)      # дуэлей не выигрывал
        self.assertEqual(self.req("POST", "/api/profile/badges", {"keys": ["crown", first, "x", "y"]}, tok)[0], 400)
        self.assertEqual(self.req("POST", "/api/profile/badges", {"keys": [first, "crown"]}, tok)[0], 200)
        board = self.req("GET", "/api/leaderboard", token=tok)[1]["boards"]
        mine = next(r for r in board["day"]["top"] if r["me"])
        self.assertEqual([b["k"] for b in mine["badges"]], [first, "crown"])
        self.assertEqual(mine["sid"], me)
        # повторная корона — у значка число
        y2 = (datetime.date.today() - datetime.timedelta(days=2)).isoformat()
        server.APP.db.x("INSERT INTO daily_results(day, student_id, task_id, ms, ts) VALUES(?,?,?,?,?)", (y2, me, real, 1, 0))
        pr = self.req("GET", "/api/profile", token=tok)[1]
        self.assertEqual(next(b for b in pr["badges"] if b["k"] == "crown")["n"], 2)
        # чужой профиль — только ученики того же учителя
        other = self.login("Соседов Сеня")
        st, pr2 = self.req("GET", f"/api/profile?sid={me}", token=other)
        self.assertEqual(st, 200, pr2)
        self.assertFalse(pr2["me"])
        self.assertEqual(pr2["name"], "Дневной Д.")
        self.assertEqual(self.req("GET", "/api/profile?sid=999999", token=other)[0], 404)
        self.assertEqual(self.req("POST", "/api/profile/badges", {"keys": None}, tok)[0], 200)     # сброс — значки автоматически

    def test_daily_once_per_day(self):
        # зашёл в задание дня — сервер это помнит; вторая попытка в рейтинг не идёт, время — от первого входа
        tok = self.login("Однодневов Олег")
        d = self.req("GET", "/api/daily", token=tok)[1]
        self.assertIsNone(d["started"])
        d = self.req("POST", "/api/daily/start", {}, tok)[1]
        self.assertEqual(self.req("POST", "/api/daily/start", {}, tok)[1], d)   # второй вход — то же задание и время
        real = self.real_for_token(tok, d["task"])
        ans = next(t for t in BANK["tasks"] if t["id"] == real)["ans"]
        self.req("POST", "/api/open", {"task": d["task"]}, tok)
        started = self.req("GET", "/api/daily", token=tok)[1]["started"]
        self.assertIsNotNone(started)
        self.check(tok, d["task"], answer="неверно-1")
        self.check(tok, d["task"], answer="неверно-2")                     # попытки кончились
        self.req("POST", "/api/open", {"task": d["task"]}, tok)            # «зашёл второй раз»
        self.assertEqual(self.req("GET", "/api/daily", token=tok)[1]["started"], started)   # время первого входа
        self.check(tok, d["task"], answer=ans)
        d = self.req("GET", "/api/daily", token=tok)[1]
        self.assertIsNone(d["my_place"])                                   # в рейтинг не попал

    def test_daily_personal_and_too_fast(self):
        # у каждого своё задание дня того же номера и типа; ответ за пару секунд в рейтинг не идёт
        ta, tb = self.login("Личнов Лев"), self.login("Личнов Марк")
        da = self.req("POST", "/api/daily/start", {}, ta)[1]
        db_ = self.req("POST", "/api/daily/start", {}, tb)[1]
        base = server.APP.bank.tasks[server.daily_task_id()]
        for token, d in ((ta, da), (tb, db_)):
            t = server.APP.bank.tasks[self.real_for_token(token, d["task"])]
            self.assertEqual((t["n"], t.get("c")), (base["n"], base.get("c")))
        real = self.real_for_token(ta, da["task"])
        ans = next(t for t in BANK["tasks"] if t["id"] == real)["ans"]
        self.req("POST", "/api/open", {"task": da["task"]}, ta)
        st, r = self.check(ta, da["task"], answer=ans)
        self.assertEqual(st, 200, r)
        self.assertTrue(r.get("daily_fast"))
        d = self.req("GET", "/api/daily", token=ta)[1]
        self.assertTrue(d["fast"])
        self.assertIsNone(d["my_place"])
        self.assertFalse(any(x["me"] for x in d["top"]))

    def test_duel_full_cycle(self):
        ta, tb = self.login("Дуэлев Аркадий"), self.login("Дуэлев Борис")
        sb = self.req("GET", "/api/me", token=tb)[1]["sid"]
        server.APP.db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score) VALUES(?,?,?,?,?,?,?)",
                        (sb, time.time() - 100, "du:old", 5, "[]", "1", 1.0))   # у Бориса есть опыт — будет что забрать
        self.assertEqual(self.req("GET", "/api/duels", token=ta)[0], 200)   # дуэли открыты всем, без кода
        self.assertEqual(self.req("POST", "/api/duel/create", {"sid": sb}, ta)[0], 410)   # прямого вызова больше нет
        server.APP.db.x("DELETE FROM duel_queue")
        self.req("POST", "/api/duel/find", {}, tb)
        st, d = self.req("POST", "/api/duel/find", {}, ta)
        self.assertEqual(st, 200, d)
        did = d["matched"]
        inv = self.req("GET", "/api/duels", token=tb)[1]["duels"][0]
        self.assertEqual((inv["status"], inv["opponent"]), ("active", "Дуэлев А."))
        tasks = self.req("POST", "/api/duel/start", {"id": did}, ta)[1]["tasks"]
        for pid in tasks:                                                 # Аркадий решает всё верно
            real = self.real_for_token(ta, pid)
            self.req("POST", "/api/open", {"task": pid}, ta)
            self.check(ta, pid, answer=next(t for t in BANK["tasks"] if t["id"] == real)["ans"])
        self.req("POST", "/api/duel/finish", {"id": did}, ta)
        self.req("POST", "/api/duel/start", {"id": did}, tb)
        self.req("POST", "/api/duel/finish", {"id": did}, tb)              # Борис ничего не решил
        res = {d["id"]: d for d in self.req("GET", "/api/duels", token=ta)[1]["duels"]}[did]
        self.assertEqual((res["status"], res["result"], res["my_solved"], res["op_solved"]), ("finished", "win", len(tasks), 0))
        self.assertEqual(res["stake"], server.DUEL_STAKE)                 # за победу — полная награда
        self.assertGreater(self.req("GET", "/api/me", token=tb)[1]["game"]["xp"], 0)   # проигравший опыт не теряет
        # турнирная таблица недели: победа — 3 очка; в таблицу идёт первая дуэль пары за неделю
        T = self.req("GET", "/api/duels", token=ta)[1]["tournament"]
        top = {r["name"]: r for r in T["table"]}
        self.assertEqual((top["Дуэлев А."]["pts"], top["Дуэлев А."]["w"], top["Дуэлев Б."]["pts"], top["Дуэлев Б."]["l"]), (3, 1, 0, 1))
        self.assertEqual(T["table"][0]["name"], "Дуэлев А.")
        arch = self.admin("GET", "/api/admin/competitions")[1]["duels"]
        self.assertEqual(next(x for x in arch if x["id"] == did)["winner"], "Дуэлев Аркадий")      # архив дуэлей у учителя
        # с тем же соперником можно сыграть снова сразу же; в таблицу недели идёт только первая дуэль пары
        self.req("POST", "/api/duel/find", {}, tb)
        st, d = self.req("POST", "/api/duel/find", {}, ta)
        again = d.get("matched")
        self.assertTrue(again, d)
        # пока эта дуэль идёт, вторую одновременно с тем же соперником не начнём — и объясняем почему
        server.APP.db.x("UPDATE duels SET accepted=accepted-120 WHERE id=?", (again,))   # уже не «только что найденная»
        self.req("POST", "/api/duel/find", {}, tb)
        st, d = self.req("POST", "/api/duel/find", {}, ta)
        self.assertEqual((d.get("searching"), d["blocked"]["running"]), (True, 1))
        self.req("POST", "/api/duel/cancel", {}, ta)
        self.req("POST", "/api/duel/cancel", {}, tb)
        T = self.req("GET", "/api/duels", token=ta)[1]["tournament"]
        self.assertEqual({r["name"]: r["games"] for r in T["table"]}["Дуэлев А."], 1)
        server.APP.db.x("DELETE FROM duels WHERE id=?", (again,))

    def test_live_events(self):
        # живые обновления: без входа — 401; соперник нашёлся — обоим приходит «comp»; учитель выдал подборку — «asg»
        self.assertEqual(self.req("GET", "/api/live")[0], 401)
        server.APP.db.x("DELETE FROM duel_queue")
        ta, tb = self.login("Живой Андрей"), self.login("Живой Борис")
        sid_a = self.req("GET", "/api/me", token=ta)[1]["sid"]
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", "/api/live", headers={"X-Token": ta})
        r = c.getresponse()
        self.assertEqual((r.status, r.getheader("Content-Type")), (200, "text/event-stream; charset=utf-8"))

        def next_event():
            ev = None
            while True:
                line = r.fp.readline().decode().strip()
                if line.startswith("event: "):
                    ev = line[7:]
                elif not line and ev:
                    return ev

        self.assertEqual(next_event(), "hello")
        time.sleep(0.5)                                  # сервер запомнил подпись дуэлей и турниров
        self.req("POST", "/api/duel/find", {}, ta)      # встал в очередь — это ещё не событие
        self.assertIn("matched", self.req("POST", "/api/duel/find", {}, tb)[1])
        self.assertEqual(next_event(), "comp")
        server.live_class(server.APP.db, None, [sid_a])
        self.assertEqual(next_event(), "asg")
        self.assertEqual(server.LIVE.count(), 1)
        c.close()
        for t in (ta, tb):
            self.req("POST", "/api/duel/cancel", {}, t)

    def test_live_teacher_and_support(self):
        # учитель: обращение ученика и его ответы — «feed»; учитель ответил — ученику «support»
        self.admin("GET", "/api/admin/me")                       # сессия учителя в базе
        tok = self.login("Живолентов Павел")

        def stream(headers):
            c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
            c.request("GET", "/api/admin/live" if "Cookie" in headers else "/api/live", headers=headers)
            r = c.getresponse()
            self.assertEqual(r.status, 200)

            def nxt():
                ev = None
                while True:
                    line = r.fp.readline().decode().strip()
                    if line.startswith("event: "):
                        ev = line[7:]
                    elif not line and ev:
                        return ev
            self.assertEqual(nxt(), "hello")
            return c, nxt

        self.assertEqual(self.req("GET", "/api/admin/live")[0], 401)
        ct, teacher = stream({"Cookie": "egeadm=admtest"})
        cs, pupil = stream({"X-Token": tok})
        self.assertEqual(self.req("POST", "/api/support", {"kind": "bug", "text": "Не открывается задание"}, tok)[0], 200)
        self.assertEqual(teacher(), "feed")
        self.check(tok, self.pupil_code(tok, "b:5"), answer="12")
        self.assertEqual(teacher(), "feed")
        got = {pupil(), pupil()}
        self.assertEqual(got, {"mine", "rate"})   # верный ответ: другим вкладкам ученика — «мои данные», классу — рейтинг
        sid = server.APP.db.q("SELECT id FROM support ORDER BY id DESC LIMIT 1", one=True)["id"]
        self.assertEqual(self.admin("POST", "/api/admin/support/answer", {"id": sid, "answer": "Починили"})[0], 200)
        self.assertEqual(pupil(), "support")
        ct.close()
        cs.close()

    def test_duel_matchmaking(self):
        # «Найти соперника»: первый ждёт в очереди, второй нажал — дуэль создана сразу, первый узнаёт о ней при следующем опросе
        ta, tb = self.login("Подборов Аркадий"), self.login("Подборов Борис")
        server.APP.db.x("DELETE FROM duel_queue")
        st, d = self.req("POST", "/api/duel/find", {}, ta)
        self.assertEqual((st, d.get("searching")), (200, True), d)
        self.assertTrue(self.req("GET", "/api/duels", token=ta)[1]["searching"])
        self.assertEqual(self.req("GET", "/api/duels", token=tb)[1]["seekers"], 1)
        st, d = self.req("POST", "/api/duel/find", {}, tb)
        self.assertEqual(st, 200, d)
        did = d["matched"]
        self.assertEqual(self.req("POST", "/api/duel/find", {}, ta)[1].get("matched"), did)
        duel = next(x for x in self.req("GET", "/api/duels", token=ta)[1]["duels"] if x["id"] == did)
        self.assertEqual((duel["status"], duel["quick"]), ("active", True))
        # номера заданий: меньше трёх — нельзя; без трёх общих номеров не сводим; дуэль — только по общим номерам
        server.APP.db.x("DELETE FROM duel_queue")
        td, te, tf = self.login("Номеров Дима"), self.login("Номеров Егор"), self.login("Номеров Фёдор")
        self.assertEqual(self.req("POST", "/api/duel/find", {"nums": [1, 2]}, td)[0], 400)
        self.req("POST", "/api/duel/find", {"nums": [1, 2, 3]}, td)
        self.assertTrue(self.req("POST", "/api/duel/find", {"nums": [4, 5, 6]}, te)[1].get("searching"))   # не совпали
        st, d = self.req("POST", "/api/duel/find", {"nums": [3, 5, 6, 7]}, tf)
        self.assertTrue(d.get("searching"))                                  # общих с Димой 1, с Егором 2 — мало
        self.assertEqual((d["blocked"]["nums"], d["blocked"]["common"], d["blocked"]["running"]), (2, [5, 6], 0))
        self.req("POST", "/api/duel/cancel", {}, tf)
        st, d = self.req("POST", "/api/duel/find", {"nums": [1, 2, 3, 5]}, tf)
        self.assertIn("matched", d)                                          # с Димой три общих номера
        row = server.APP.db.q("SELECT * FROM duels WHERE id=?", (d["matched"],), one=True)
        self.assertTrue({server.APP.bank.tasks[x]["n"] for x in json.loads(row["tasks"])} <= {1, 2, 3})
        for t in (td, te, tf):
            self.req("POST", "/api/duel/cancel", {}, t)
        # лимит времени: №1–23 — 10 минут на задание, №24–27 — 30; оба вышли за лимит — дуэль закрывается сама
        self.assertEqual(server.duel_cap(["b:5", "b:6"]), 1200)
        self.assertEqual(server.duel_cap(["b:5", "b:27"]), 600 + 1800)
        st, d = self.req("POST", "/api/duel/start", {"id": did}, ta)
        self.assertEqual(d["cap"], server.duel_cap(server.side_tasks(server.APP.db.q("SELECT * FROM duels WHERE id=?", (did,), one=True), "a")))
        long_ago = time.time() - 4 * 3600
        server.APP.db.x("UPDATE duels SET a_start=?, b_start=? WHERE id=?", (long_ago, long_ago, did))
        duel = next(x for x in self.req("GET", "/api/duels", token=ta)[1]["duels"] if x["id"] == did)
        self.assertEqual(duel["status"], "finished")
        # отмена поиска
        tc = self.login("Подборов Виктор")
        self.req("POST", "/api/duel/find", {}, tc)
        self.req("POST", "/api/duel/cancel", {}, tc)
        self.assertFalse(self.req("GET", "/api/duels", token=tc)[1]["searching"])

    def test_duel_bets(self):
        # ставка ₿ на свою победу: сводим только равные ставки, списываем у обоих при старте, победитель забирает обе
        db = server.APP.db
        db.x("DELETE FROM duel_queue")
        ta, tb, tc = self.login("Ставкин Антон"), self.login("Ставкин Борис"), self.login("Ставкин Виктор")
        sa, sb, sc = (self.req("GET", "/api/me", token=t)[1]["sid"] for t in (ta, tb, tc))
        for x, amount in ((sa, 100), (sb, 100), (sc, 5)):
            db.x("INSERT INTO coins(student_id, ts, delta, reason, note, seen) VALUES(?,?,?, 'grant', 'test', 1)", (x, time.time(), amount))
        coins = lambda x: server.game_summary(db, x)["coins"]
        start = {x: coins(x) for x in (sa, sb, sc)}
        self.assertEqual(self.req("POST", "/api/duel/find", {"bet": 7}, ta)[0], 400)            # таких ставок нет
        st, d = self.req("POST", "/api/duel/find", {"bet": 10_000}, tc)
        self.assertEqual(st, 400)                                                               # ставка не по карману
        st, d = self.req("POST", "/api/duel/find", {"bet": 25}, ta)
        self.assertTrue(d.get("searching"))
        D = self.req("GET", "/api/duels", token=tb)[1]
        self.assertEqual((D["bet_seekers"]["25"], D["bet_seekers"]["0"], D["bets"]), (1, 0, server.DUEL_BETS))
        st, d = self.req("POST", "/api/duel/find", {"bet": 10}, tb)                             # другая ставка — не сводим
        self.assertEqual((d.get("searching"), d["blocked"]["bet"]), (True, 1))
        st, d = self.req("POST", "/api/duel/find", {"bet": 25}, tb)
        did = d["matched"]
        row = db.q("SELECT * FROM duels WHERE id=?", (did,), one=True)
        self.assertEqual(row["bet"], 25)
        self.assertEqual((coins(sa), coins(sb)), (start[sa] - 25, start[sb] - 25))              # ставки заморожены
        # победил Борис: забирает обе ставки
        task = json.loads(row["tasks_b"] or row["tasks"])[0]
        now = time.time()
        db.x("UPDATE duels SET a_start=?, b_start=?, a_done=?, b_done=? WHERE id=?", (now - 50, now - 50, now - 5, now - 5, did))
        db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score) VALUES(?,?,?,?,?,?,?)",
             (sb, now - 20, task, server.APP.bank.tasks[task]["n"], "[]", "1", 1.0))
        server.duel_settle(db, db.q("SELECT * FROM duels WHERE id=?", (did,), one=True))
        duel_coins = lambda x: db.q("SELECT COALESCE(SUM(delta), 0) s FROM coins WHERE student_id=? AND reason='duel' AND note=?",
                                    (x, f"duel:{did}"), one=True)["s"]
        self.assertEqual((duel_coins(sa), duel_coins(sb)), (-25, 25))       # плюс обычные ₿ за само решённое задание
        x = next(y for y in self.req("GET", "/api/duels", token=tb)[1]["duels"] if y["id"] == did)
        self.assertEqual((x["result"], x["got_btc"], x["bet"]), ("win", 25, 25))
        # учитель отменил дуэль — все монеты на месте
        self.assertEqual(self.admin("POST", "/api/admin/duel/cancel", {"id": did})[0], 200)
        self.assertEqual((duel_coins(sa), duel_coins(sb)), (0, 0))
        db.x("DELETE FROM attempts WHERE student_id=?", (sb,))
        self.assertEqual((coins(sa), coins(sb)), (start[sa], start[sb]))
        # ничья (никто не решил) — ставки возвращаются
        did2 = db.x("""INSERT INTO duels(a, b, tasks, created, status, accepted, a_start, b_start, a_done, b_done, bet)
                       VALUES(?,?,?,?, 'active', ?, ?, ?, ?, ?, 50)""", (sa, sb, json.dumps([task]), now, now, now - 50, now - 50, now - 5, now - 5))
        server.duel_escrow(db, {"id": did2, "a": sa, "b": sb}, 50)
        self.assertEqual((coins(sa), coins(sb)), (start[sa] - 50, start[sb] - 50))
        server.duel_settle(db, db.q("SELECT * FROM duels WHERE id=?", (did2,), one=True))
        self.assertEqual((coins(sa), coins(sb)), (start[sa], start[sb]))
        db.x("DELETE FROM duel_queue")
        db.x("DELETE FROM duel_elo WHERE student_id IN (?,?)", (sa, sb))           # не влиять на таблицы Эло других тестов
        db.x("DELETE FROM duels WHERE id IN (?,?)", (did, did2))

    def test_duel_elo_streak_rematch_twins_cancel(self):
        db = server.APP.db
        ta, tb = self.login("Эловский Антон"), self.login("Эловский Борис")
        sa, sb = (self.req("GET", "/api/me", token=t)[1]["sid"] for t in (ta, tb))
        db.x("DELETE FROM duel_queue")
        self.req("POST", "/api/duel/find", {}, tb)
        did = self.req("POST", "/api/duel/find", {}, ta)[1]["matched"]
        row = db.q("SELECT * FROM duels WHERE id=?", (did,), one=True)
        ta_tasks, tb_tasks = server.side_tasks(row, "a"), server.side_tasks(row, "b")
        self.assertEqual(len(ta_tasks), len(tb_tasks))
        for x, y in zip(ta_tasks, tb_tasks):                                   # у соперника — свои задания того же номера
            self.assertEqual(server.APP.bank.tasks[x]["n"], server.APP.bank.tasks[y]["n"])
        # Антон (b в дуэли) решает всё, Борис (a) — ничего
        tasks = self.req("POST", "/api/duel/start", {"id": did}, ta)[1]["tasks"]
        self.assertEqual([self.real_for_token(ta, p) for p in tasks], tb_tasks)
        for pid in tasks:
            real = self.real_for_token(ta, pid)
            self.req("POST", "/api/open", {"task": pid}, ta)
            self.check(ta, pid, answer=next(t for t in BANK["tasks"] if t["id"] == real)["ans"])
        self.req("POST", "/api/duel/finish", {"id": did}, ta)
        self.req("POST", "/api/duel/start", {"id": did}, tb)
        self.req("POST", "/api/duel/finish", {"id": did}, tb)
        da = self.req("GET", "/api/duels", token=ta)[1]
        x = next(d for d in da["duels"] if d["id"] == did)
        self.assertEqual(x["result"], "win")
        self.assertGreater(x["elo"], 0)
        self.assertGreater(da["my_elo"], 1000)
        self.assertEqual(da["streak"], 1)
        tour = self.req("GET", "/api/tour", token=ta)[1]
        self.assertEqual(tour["elo"]["top"][0]["name"], "Эловский А.")              # рейтинг Эло сверху
        # реванш: только проигравший, один раз; принимается как вызов
        db_ = self.req("GET", "/api/duels", token=tb)[1]
        self.assertTrue(next(d for d in db_["duels"] if d["id"] == did)["can_rematch"])
        self.assertEqual(self.req("POST", "/api/duel/rematch", {"id": did}, ta)[0], 409)
        st, r = self.req("POST", "/api/duel/rematch", {"id": did}, tb)
        self.assertEqual(st, 200, r)
        self.assertEqual(self.req("POST", "/api/duel/rematch", {"id": did}, tb)[0], 409)
        inv = next(d for d in self.req("GET", "/api/duels", token=ta)[1]["duels"] if d["id"] == r["id"])
        self.assertEqual((inv["status"], inv["rematch"]), ("pending", True))
        # учитель отменяет первую дуэль — опыт и Эло возвращаются
        xp_before = self.req("GET", "/api/me", token=ta)[1]["game"]["xp"]
        st, _ = self.admin("POST", "/api/admin/duel/cancel", {"id": did})
        self.assertEqual(st, 200)
        self.assertEqual(round(server.elo_of(db, sa)), 1000)
        self.assertLessEqual(self.req("GET", "/api/me", token=ta)[1]["game"]["xp"], xp_before)
        arch = self.admin("GET", "/api/admin/competitions")[1]["duels"]
        self.assertEqual(next(d for d in arch if d["id"] == did)["status"], "void")
        # серия побед: считается подряд с последней дуэли
        for i in range(3):
            db.x("INSERT INTO duels(a, b, tasks, created, status, winner, finished) VALUES(?,?,?,?, 'finished', ?, ?)",
                 (sa, sb, "[]", time.time(), sa, time.time() + i))
        self.assertGreaterEqual(server.duel_streak(db, sa), 3)

    def test_themed_tournament_and_season_and_admin(self):
        db = server.APP.db
        db.x("DELETE FROM tournaments")
        db.x("DELETE FROM tour_players")
        db.x("DELETE FROM tour_matches")
        toks = [self.login(f"Спринтов {n}") for n in ("Антон", "Борис", "Виктор", "Глеб")]
        sids = [self.req("GET", "/api/me", token=t)[1]["sid"] for t in toks]
        lobs = self.req("GET", "/api/tour", token=toks[0])[1]["lobbies"]
        sprint = next(l for l in lobs if l["theme"] == "sprint")
        self.assertEqual((sprint["fixed_nums"], sprint["cap_min"]), ([1, 2, 3, 4, 5], 15))
        self.assertEqual(self.req("POST", "/api/tour/join", {"id": sprint["id"]}, toks[0])[0], 200)
        self.assertEqual(self.req("POST", "/api/tour/vote", {"id": sprint["id"], "nums": [7]}, toks[0])[0], 409)   # номера заданы
        for t in toks[1:]:
            self.req("POST", "/api/tour/join", {"id": sprint["id"]}, t)
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        self.assertEqual((T["theme"], T["cap_min"], T["nums"]), ("sprint", 15, [1, 2, 3, 4, 5]))
        m = next(x for x in T["groups"][0]["matches"] if x["mine"])
        st, r = self.req("POST", "/api/tour/start", {"match": m["id"]}, toks[0])
        self.assertEqual(r["cap"], 900)
        # учитель: победа одному, переигровка, перезапуск
        self.assertEqual(self.admin("POST", "/api/admin/tour/match", {"id": m["id"], "action": "replay"})[0], 200)
        row = db.q("SELECT * FROM tour_matches WHERE id=?", (m["id"],), one=True)
        self.assertEqual((row["status"], row["a_start"], row["admin"]), ("play", None, "переигровка"))
        self.assertEqual(self.admin("POST", "/api/admin/tour/match", {"id": m["id"], "action": "a"})[0], 200)
        row = db.q("SELECT * FROM tour_matches WHERE id=?", (m["id"],), one=True)
        self.assertEqual((row["status"], row["winner"]), ("done", row["a"]))
        st, r = self.admin("POST", "/api/admin/tour/restart", {"id": T["id"]})
        self.assertEqual(st, 200, r)
        T2 = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        self.assertEqual((T2["id"], T2["status"], T2["theme"]), (r["id"], "run", "sprint"))
        self.assertEqual(db.q("SELECT status FROM tournaments WHERE id=?", (T["id"],), one=True)["status"], "void")
        # сезон: места в завершённых турнирах этого месяца дают очки; прошлый месяц — значки тройке
        self.tour_expire(T2["id"])
        for _ in range(3):
            self.req("GET", "/api/tour", token=toks[0])
            self.tour_expire(T2["id"])
        d = self.req("GET", "/api/tour", token=toks[0])[1]
        self.assertEqual(d["mine"]["status"], "done")
        self.assertEqual(len(d["season"]["top"]), 4)
        self.assertEqual(d["season"]["top"][0]["pts"], 6)
        tid = server.main_teacher()["id"]
        first = datetime.datetime.fromtimestamp(server.season_bounds(server.season_key())[0])
        prev = (first - datetime.timedelta(days=1)).strftime("%Y-%m")
        db.x("DELETE FROM settings WHERE key=?", (f"season:{tid}:{prev}",))
        old = server.season_bounds(prev)[0] + 3600
        db.x("UPDATE tournaments SET finished=? WHERE id=?", (old, T2["id"]))
        self.req("GET", "/api/tour", token=toks[0])
        self.assertEqual(db.q("SELECT COUNT(*) c FROM awards WHERE kind LIKE 'season%' AND week=?", (prev,), one=True)["c"], 3)

    def test_surrender_duel_and_match(self):
        db = server.APP.db
        db.x("DELETE FROM duel_queue")
        ta, tb = self.login("Сдавалов Антон"), self.login("Сдавалов Борис")
        sa, sb = (self.req("GET", "/api/me", token=t)[1]["sid"] for t in (ta, tb))
        self.req("POST", "/api/duel/find", {}, tb)
        did = self.req("POST", "/api/duel/find", {}, ta)[1]["matched"]
        self.req("POST", "/api/duel/start", {"id": did}, ta)
        self.assertEqual(self.req("POST", "/api/duel/surrender", {"id": did}, ta)[0], 200)   # Антон сдался — сразу итог
        x = next(d for d in self.req("GET", "/api/duels", token=tb)[1]["duels"] if d["id"] == did)
        self.assertEqual((x["status"], x["result"], x["surrender"], x["stake"]), ("finished", "win", "op", 0))   # сдался — опыт победителю, только если он что-то решил
        # полная награда — за первые 3 победы в сутки, дальше — меньше
        db = server.APP.db
        for _ in range(3):
            db.x("INSERT INTO duels(a, b, tasks, created, status, winner, stake, finished) VALUES(?,?,?,?, 'finished', ?, ?, ?)",
                 (sa, sb, "[]", time.time(), sa, server.DUEL_STAKE, time.time()))
        now = time.time()
        task = next(t["id"] for t in BANK["tasks"] if t.get("ans") and not t.get("parts"))
        did2 = db.x("""INSERT INTO duels(a, b, tasks, created, status, accepted, a_start, b_start, a_done, b_done)
                       VALUES(?,?,?,?, 'active', ?, ?, ?, ?, ?)""", (sa, sb, json.dumps([task]), now, now, now - 50, now - 50, now + 5, now + 5))
        db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score) VALUES(?,?,?,?,?,?,?)", (sa, now, task, 5, "[]", "1", 1.0))
        server.duel_settle(db, db.q("SELECT * FROM duels WHERE id=?", (did2,), one=True))
        r = db.q("SELECT winner, stake FROM duels WHERE id=?", (did2,), one=True)
        self.assertEqual((r["winner"], r["stake"]), (sa, server.DUEL_STAKE_LATE))
        self.assertEqual(self.req("POST", "/api/duel/surrender", {"id": did}, tb)[0], 409)   # уже закончена
        # турнир: сдался в матче группы — сопернику победа (3 очка), не техническое поражение
        db.x("DELETE FROM tournaments"); db.x("DELETE FROM tour_players"); db.x("DELETE FROM tour_matches")
        toks = [ta, tb, self.login("Сдавалов Виктор"), self.login("Сдавалов Глеб")]
        quick = {l["size"]: l["id"] for l in self.req("GET", "/api/tour", token=ta)[1]["lobbies"] if not l["theme"]}[4]
        for t in toks:
            self.req("POST", "/api/tour/join", {"id": quick}, t)
        T = self.req("GET", "/api/tour", token=ta)[1]["mine"]
        m = next(x for x in T["groups"][0]["matches"] if x["mine"])
        self.assertEqual(self.req("POST", "/api/tour/surrender", {"match": m["id"]}, ta)[0], 200)
        row = db.q("SELECT * FROM tour_matches WHERE id=?", (m["id"],), one=True)
        op = row["b"] if row["a"] == sa else row["a"]
        self.assertEqual((row["status"], row["winner"], row["tech"], row["surrender"]), ("done", op, 0, sa))
        self.assertEqual(self.req("POST", "/api/tour/surrender", {"match": m["id"]}, ta)[0], 409)

    def test_xls_to_txt_builtin(self):
        # старый .xls (КомпЕГЭ, №9) → 9.txt без сторонних библиотек: числа как в Excel, текст — как есть
        import base64, gzip
        data = gzip.decompress(base64.b64decode("H4sIAHDo0WoC/+1YTWgTQRT+ZjL5pU03NRWbQggBo9YeLF6K0KwtaE6W6kVRQVObg7SkErzoxdqaoyB4UrwUevFS9eIP/qA3D0JFD4IgJHoUBEHBQ5v1zcuuTX8ODWhQmW+Zb96+mTfzknnzdmdfL8Yqc/cSVaxBFj7UnDACDTpBJezdWKB2x9GiV4eoOAb/FMIhWsiAH4/bXwX1Gur1rkLirnpBDHykchLnMDJVLKRaiGH2IS+0D4PEArdIE0U3e9XJfIZ5C/Md7vmEeT9rrjIPUt+KOI5Fe6R3wI3iYzLNbVHocR+wzXvW9KMLL3UUX7om6n39GCqdzU/+nQ1J1YZ50LrlCsVCKT9ZQZwWcB7fnRTwzdupz1NG31q9AOl/rNYHN9BflwqYhnOaA7xMofrMp1v8okcNqCE1rPqxRIsv3OTrh0irrMqpfWqPiuhszLvXWrV72zmq24jH0cFyjGPbovy8dPvrm0Njo/Yp1kxzxq4PvV27AgeXtQUZR7nF94t72WI38wyP2sNygjlOrlGdGe1yhYOz3OcKt2Zonr2Mt/aOBnknyeXPhx8my5/sXSQv5KoX4wvv7Dmk6TkzTvb6mkWf6BM3b2g8sr1auDngA3P3unwQkpbru+M+vDrwlGw0Yogyf6H8J7AM/U9KuodrJ9bZbWNdDCek5gjLM4kAWen+coP+kvskmdPMGZ4lKztxXzdSllpBBAYGBgYGBgYGBgatgOC30vo7vuIjRv0UEXS/6yxTqZnPJP8tjmCKrvN0MD2AItUlXGgqfrbSYdUbS2zSxvteqHGUZi9hAmPsx0TT8UunQNH4ezZtaP2+LdTs/LVm/PzD8/8EouSJWQAWAAA="))
        self.assertEqual(server._xls_rows_builtin(data), [["3", "-5", "Точка"], ["1.5", "2", "100000"], ["7", "8", "9"]])
        self.assertEqual(server.table_to_text(data, ".xls"), "3\t-5\tТочка\n1.5\t2\t100000\n7\t8\t9\n".encode())

    def tour_play(self, tok, mid, solve):
        tasks = self.req("POST", "/api/tour/start", {"match": mid}, tok)[1]["tasks"]
        for pid in tasks[:solve]:
            real = self.real_for_token(tok, pid)
            self.req("POST", "/api/open", {"task": pid}, tok)
            self.check(tok, pid, answer=next(t for t in BANK["tasks"] if t["id"] == real)["ans"])
        self.req("POST", "/api/tour/finish", {"match": mid}, tok)

    def tour_expire(self, tour_id):
        server.APP.db.x("UPDATE tour_matches SET ends=? WHERE tour_id=? AND status='play'", (time.time() - 1, tour_id))

    def test_tournament_groups_playoff_prizes(self):
        server.APP.db.x("DELETE FROM tournaments")
        server.APP.db.x("DELETE FROM tour_players")
        server.APP.db.x("DELETE FROM tour_matches")
        toks = [self.login(f"Турниров {n}") for n in ("Антон", "Борис", "Виктор", "Глеб", "Денис")]
        sids = [self.req("GET", "/api/me", token=t)[1]["sid"] for t in toks]
        st, d = self.req("GET", "/api/tour", token=toks[0])
        self.assertEqual(st, 200)                                                      # без кода
        lob = {l["size"]: l for l in d["lobbies"] if not l["theme"]}
        self.assertEqual(sorted(lob), [4, 8, 12])
        quick, big = lob[4]["id"], lob[8]["id"]
        server.APP.db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score) VALUES(?,?,?,?,?,?,?)",
                        (sids[0], time.time() - 100, "tr:old", 5, "[]", "1", 1.0))
        self.assertEqual(self.req("POST", "/api/tour/join", {"id": quick}, toks[0])[1]["started"], False)
        self.assertEqual(self.req("POST", "/api/tour/join", {"id": big}, toks[0])[0], 409)   # один турнир за раз
        self.req("POST", "/api/tour/leave", {"id": quick}, toks[0])
        self.assertEqual(self.req("POST", "/api/tour/join", {"id": big}, toks[0])[0], 200)
        self.req("POST", "/api/tour/leave", {"id": big}, toks[0])
        for t in toks[:3]:
            self.req("POST", "/api/tour/join", {"id": quick}, t)
        # голосование за номера: только записавшиеся, не больше трёх номеров
        self.assertEqual(self.req("POST", "/api/tour/vote", {"id": quick, "nums": [5]}, toks[4])[0], 403)
        self.assertEqual(self.req("POST", "/api/tour/vote", {"id": quick, "nums": [1, 2, 3, 4]}, toks[0])[0], 400)
        for t in toks[:3]:
            self.assertEqual(self.req("POST", "/api/tour/vote", {"id": quick, "nums": [5, 6]}, t)[0], 200)
        lob4 = {l["size"]: l for l in self.req("GET", "/api/tour", token=toks[0])[1]["lobbies"] if not l["theme"]}[4]
        self.assertEqual((lob4["votes"], lob4["my_votes"]), ({"5": 3, "6": 3}, [5, 6]))
        st, d = self.req("POST", "/api/tour/join", {"id": quick}, toks[3])
        self.assertEqual((st, d["started"]), (200, True))                               # набрались — турнир пошёл
        d = self.req("GET", "/api/tour", token=toks[0])[1]
        lob = {l["size"]: l for l in d["lobbies"] if not l["theme"]}
        self.assertNotEqual(lob[4]["id"], quick)                                        # сразу открыт следующий набор
        self.assertEqual((lob[4]["today"], lob[4]["per_day"]), (1, 3))
        T = d["mine"]
        self.assertEqual((T["status"], T["stage"], len(T["groups"]), len(T["groups"][0]["matches"])), ("run", "Групповой этап", 1, 6))
        self.assertTrue({5, 6} <= set(T["nums"]))                                        # выигравшие голосование номера
        self.assertEqual(T["ranks"], [2, 5])                                             # группы проще, финал — сложнее
        row = server.APP.db.q("SELECT * FROM tournaments WHERE id=?", (T["id"],), one=True)
        stage = server.tour_stage_sec(row, T["nums"], group=True)                       # все играют одновременно:
        self.assertEqual(stage, sum(server.DUEL_TASK_SEC[n] for n in T["nums"]) * 3 + 600)   # три матча подряд + 10 минут
        self.assertAlmostEqual(T["round_ends"] - T["started"], stage, delta=2)
        mine = [m for m in T["groups"][0]["matches"] if m["mine"]]
        self.assertEqual(len(mine), 3)
        # Антон решает по 2 в каждом матче группы — он первый; второй матч, пока первый не закончен, начать нельзя
        self.req("POST", "/api/tour/start", {"match": mine[0]["id"]}, toks[0])
        self.assertEqual(self.req("POST", "/api/tour/start", {"match": mine[1]["id"]}, toks[0])[0], 409)
        self.req("POST", "/api/tour/finish", {"match": mine[0]["id"]}, toks[0])
        for m in mine[1:]:
            self.tour_play(toks[0], m["id"], 2)
        # Борис решает по 1 в каждом из своих матчей (кроме матча с Антоном) — второй
        tb = {s: t for s, t in zip(sids, toks)}
        for m in T["groups"][0]["matches"]:
            if sids[1] in (m["a"]["sid"], m["b"]["sid"]) and sids[0] not in (m["a"]["sid"], m["b"]["sid"]):
                self.tour_play(toks[1], m["id"], 1)
        self.tour_expire(T["id"])
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        rows = T["groups"][0]["rows"]
        self.assertEqual([r["sid"] for r in rows[:2]], [sids[0], sids[1]])
        self.assertEqual((rows[0]["pts"], rows[0]["w"], rows[1]["pts"]), (9, 3, 6))      # не пришёл на матч — техническое поражение
        self.assertEqual(T["stage"], "Финал")
        final = T["playoff"][0]["matches"][0]
        self.assertEqual({final["a"]["sid"], final["b"]["sid"]}, {sids[0], sids[1]})
        third = T["third"]
        self.assertEqual({third["a"]["sid"], third["b"]["sid"]}, {sids[2], sids[3]})
        self.tour_play(toks[1], final["id"], 2)
        self.tour_play(toks[0], final["id"], 0)
        self.tour_play(toks[3], third["id"], 1)
        self.tour_expire(T["id"])
        d = self.req("GET", "/api/tour", token=toks[1])[1]
        T = d["mine"]
        self.assertEqual((T["status"], d["busy"], d["wins"]), ("done", False, 1))
        self.assertEqual([(p["sid"], p["place"], p["xp"]) for p in T["podium"]],
                         [(sids[1], 1, 200), (sids[0], 2, 100), (sids[3], 3, 67), (sids[2], 4, 0)])
        self.assertTrue(server.APP.db.q("SELECT 1 FROM awards WHERE student_id=? AND kind='tour1'", (sids[1],), one=True))
        self.assertEqual(self.req("POST", "/api/tour/join", {"id": big}, toks[1])[0], 200)    # доиграл — можно в новый
        # у учителя — архив: турнир с местами и матчами
        st, c = self.admin("GET", "/api/admin/competitions")
        self.assertEqual(st, 200, c)
        ct = next(x for x in c["tournaments"] if x["id"] == T["id"])
        self.assertEqual((ct["status"], ct["players"][0]["place"], ct["players"][0]["name"]), ("done", 1, "Турниров Борис"))
        self.assertEqual(len(ct["matches"]), 8)                                        # 6 в группе + финал + за 3-е

    def test_tournament_noshow_and_daily_limit(self):
        # не начал ни одного матча за 3 минуты после старта — сдался: его матчи группы проиграны
        db = server.APP.db
        db.x("DELETE FROM tournaments")
        db.x("DELETE FROM tour_players")
        db.x("DELETE FROM tour_matches")
        toks = [self.login(f"Неявкин {n}") for n in ("Антон", "Борис", "Виктор", "Глеб")]
        sids = [self.req("GET", "/api/me", token=t)[1]["sid"] for t in toks]
        quick = {l["size"]: l["id"] for l in self.req("GET", "/api/tour", token=toks[0])[1]["lobbies"] if not l["theme"]}[4]
        for t in toks:
            self.req("POST", "/api/tour/join", {"id": quick}, t)
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        mine = [m for m in T["groups"][0]["matches"] if m["mine"]]
        self.req("POST", "/api/tour/start", {"match": mine[0]["id"]}, toks[0])          # Антон на месте, остальные — нет
        db.x("UPDATE tournaments SET started=? WHERE id=?", (time.time() - 200, T["id"]))
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        self.assertEqual(sorted(T["gone"]), sorted(sids[1:]))
        ms = {m["id"]: m for m in T["groups"][0]["matches"]}
        self.assertEqual(ms[mine[0]["id"]]["status"], "play")                           # пришедший доигрывает спокойно
        self.assertTrue(all(m["status"] == "done" for m in ms.values() if m["id"] not in {x["id"] for x in mine}))
        self.assertEqual(self.req("POST", "/api/tour/start", {"match": mine[1]["id"]}, toks[0])[0], 409)   # сначала закончи начатый
        assert T["match_min"] > 0                                                       # время на матч — по заданиям
        db.x("UPDATE tour_matches SET a_start=a_start-36000 WHERE id=? AND a_start IS NOT NULL", (mine[0]["id"],))
        db.x("UPDATE tour_matches SET b_start=b_start-36000 WHERE id=? AND b_start IS NOT NULL", (mine[0]["id"],))
        self.assertEqual(self.req("POST", "/api/tour/start", {"match": mine[1]["id"]}, toks[0])[0], 200)   # время вышло — можно дальше
        late = db.q("SELECT id, a FROM tour_matches WHERE tour_id=? AND status='play' AND a!=? AND b=?",
                    (T["id"], sids[0], sids[0]), one=True) or db.q(
                    "SELECT id, b AS a FROM tour_matches WHERE tour_id=? AND status='play' AND a=? AND b!=?",
                    (T["id"], sids[0], sids[0]), one=True)
        self.assertEqual(self.req("POST", "/api/tour/start", {"match": late["id"]}, toks[sids.index(late["a"])])[0], 409)   # опоздавший не играет
        self.req("POST", "/api/tour/finish", {"match": mine[0]["id"]}, toks[0])
        for m in mine[1:]:
            self.req("POST", "/api/tour/start", {"match": m["id"]}, toks[0])
            self.req("POST", "/api/tour/finish", {"match": m["id"]}, toks[0])
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        rows = {r["sid"]: r for r in T["groups"][0]["rows"]}
        self.assertEqual((rows[sids[0]]["w"], rows[sids[0]]["pts"]), (3, 9))           # все три матча — победы
        self.assertTrue(all(rows[x]["pts"] == 0 for x in sids[1:]))
        self.assertEqual(T["stage"], "Финал")
        fin = T["playoff"][0]["matches"][0]
        loser_tok = toks[sids.index(fin["b"]["sid"] if fin["a"]["sid"] == sids[0] else fin["a"]["sid"])]
        self.assertEqual(self.req("POST", "/api/tour/start", {"match": fin["id"]}, loser_tok)[0], 200)   # в плей-офф — снова можно
        # не больше трёх турниров каждого вида в сутки
        # Выше старт сдвинут на 200 секунд для проверки неявки. После полуночи это уже вчера.
        db.x("UPDATE tournaments SET started=? WHERE id=?", (time.time(), T["id"]))
        for _ in range(2):
            db.x("INSERT INTO tournaments(teacher_id, size, title, status, created, started, fmt) VALUES(?,?,?,?,?,?,2)",
                 (server.main_teacher()["id"], 4, "x", "done", time.time(), time.time()))
        db.x("DELETE FROM tournaments WHERE size=4 AND status='reg'")
        lob = {l["size"]: l for l in self.req("GET", "/api/tour", token=toks[0])[1]["lobbies"] if not l["theme"]}[4]
        self.assertIsNone(lob["id"])
        # дуэлей в сутки — сколько угодно
        for _ in range(12):
            db.x("INSERT INTO duels(a, b, tasks, created, status) VALUES(?,?,?,?, 'finished')", (sids[2], sids[3], "[]", time.time()))
        st, d = self.req("POST", "/api/duel/find", {}, toks[2])
        self.assertEqual((st, d.get("searching")), (200, True), d)
        self.req("POST", "/api/duel/cancel", {}, toks[2])

    def test_tournament_12_groups_thirds_bracket(self):
        server.APP.db.x("DELETE FROM tournaments")
        server.APP.db.x("DELETE FROM tour_players")
        server.APP.db.x("DELETE FROM tour_matches")
        toks = [self.login(f"Чемпионов {chr(0x410 + i)}") for i in range(12)]
        tid = self.req("GET", "/api/tour", token=toks[0])[1]
        cid = {l["size"]: l["id"] for l in tid["lobbies"] if not l["theme"]}[12]
        for t in toks:
            self.req("POST", "/api/tour/join", {"id": cid}, t)
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        self.assertEqual([len(g["rows"]) for g in T["groups"]], [4, 4, 4])
        self.assertEqual(T["ranks"], [2, 3, 4, 5])                                      # от групп к финалу сложнее
        self.assertEqual(sum(len(g["matches"]) for g in T["groups"]), 18)
        seeds = {p["sid"]: p for p in T["players"]}
        for g in T["groups"]:                       # корзины: в каждой группе по одному из каждой четвёрки сеяных
            self.assertEqual(sorted((seeds[r["sid"]]["seed"] - 1) // 3 for r in g["rows"]), [0, 1, 2, 3])
        self.tour_expire(T["id"])                    # никто не сыграл — всем поражения, решает посев
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        qf = T["playoff"][0]
        self.assertEqual((qf["name"], len(qf["matches"]), T["stage"]), ("Четвертьфинал", 4, "Четвертьфинал"))
        grp = {p["sid"]: p["grp"] for p in T["players"]}
        for m in qf["matches"]:
            self.assertNotEqual(grp[m["a"]["sid"]], grp[m["b"]["sid"]])               # в 1/4 — из разных групп
        self.tour_expire(T["id"])
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        self.assertEqual((T["playoff"][1]["name"], len(T["playoff"][1]["matches"])), ("Полуфинал", 2))
        self.tour_expire(T["id"])
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        self.assertEqual(T["stage"], "Финал")
        self.assertTrue(T["third"])
        self.tour_expire(T["id"])
        T = self.req("GET", "/api/tour", token=toks[0])[1]["mine"]
        self.assertEqual(T["status"], "done")
        self.assertEqual([p["place"] for p in T["podium"]], [1, 2, 3, 4])
        self.assertEqual(T["podium"][0]["xp"], 600)

    def test_support_rewards(self):
        # монеты за помощь сайту: главный учитель начисляет из обращения, каждый вид — один раз, ученик видит в теме и в уведомлении
        db = server.APP.db
        tok = self.login("Наградин Игорь")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        me = self.req("GET", "/api/me", token=tok)[1]
        self.assertEqual([r[0] for r in me["rules"]["support_rewards"]], list(server.SUPPORT_REWARDS))   # страница «за что и сколько»
        self.assertEqual({r[0]: r[3] for r in me["rules"]["support_rewards"]}, {
            "idea": 250, "ux": 500, "bug": 250, "task": 250, "typo": 250, "content": 250,
            "done": 100, "critical": 1000,
        })
        self.assertIn("ux", server.SUPPORT_KINDS)
        st, d = self.req("POST", "/api/support", {"kind": "ux", "text": "Кнопку «Проверить» плохо видно в тёмной теме"}, tok)
        self.assertEqual(st, 200, d)
        x = next(r for r in self.admin("GET", "/api/admin/site-stats")[1]["support"] if r["text"].startswith("Кнопку «Проверить»"))
        coins = lambda: server.game_summary(db, sid)["coins"]
        before = coins()
        st, r = self.admin("POST", "/api/admin/support/reward", {"id": x["id"], "kind": "ux"})
        self.assertEqual((st, r["amount"]), (200, 500), r)
        self.assertEqual(coins(), before + 500)
        self.assertEqual(self.admin("POST", "/api/admin/support/reward", {"id": x["id"], "kind": "ux"})[0], 409)    # дважды — нельзя
        self.assertEqual(self.admin("POST", "/api/admin/support/reward", {"id": x["id"], "kind": "nope"})[0], 400)
        self.assertEqual(self.admin("POST", "/api/admin/support/reward", {"id": x["id"], "kind": "custom", "amount": 501})[0], 400)
        st, r = self.admin("POST", "/api/admin/support/reward", {"id": x["id"], "kind": "custom", "amount": 30, "note": "Отличный скриншот"})
        self.assertEqual(st, 200, r)
        self.assertEqual(coins(), before + 530)
        d = self.admin("GET", "/api/admin/site-stats")[1]
        self.assertEqual(sum(g["amount"] for g in d["support_given"][str(x["id"])]), 530)
        item = next(i for i in self.req("GET", "/api/support", token=tok)[1]["items"] if i["id"] == x["id"])
        self.assertIn("🎁 Начислено +500 ₿", " ".join(m["text"] for m in item["thread"]))            # сообщение в теме
        news = self.req("GET", "/api/me", token=tok)[1]["coin_news"]
        self.assertEqual(sorted((c["reason"], c["delta"]) for c in news), [("support", 30), ("support", 500)])  # уведомление
        # обычный учитель наградить не может
        tid = db.x("""INSERT INTO teachers(name, login, pw, invite, is_main, created, email, email_ok, moderation)
                      VALUES('Учитель Наград', 'nagrteach', 'x', 'NAGR77', 0, ?, 'n@example.ru', 1, 'approved')""", (time.time(),))
        db.x("INSERT INTO admin_sessions(token, expires, teacher_id) VALUES('nagr-session', ?, ?)", (time.time() + 3600, tid))
        self.assertEqual(self.teacher_req("egeadm=nagr-session", "POST", "/api/admin/support/reward", {"id": x["id"], "kind": "bug"})[0], 403)
        self.assertEqual(self.teacher_req("egeadm=nagr-session", "GET", "/api/admin/support")[0], 403)
        db.x("DELETE FROM admin_sessions WHERE teacher_id=?", (tid,))
        db.x("DELETE FROM teachers WHERE id=?", (tid,))
        server.delete_student(db, sid)
        self.assertIsNone(db.q("SELECT 1 FROM support_rewards WHERE student_id=?", (sid,), one=True))

    def test_support_idea_bonus_and_legacy_payout(self):
        from concurrent.futures import ThreadPoolExecutor

        tok = self.login("Идеев Николай")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        db = server.APP.db
        def ticket(kind, text):
            status, response = self.req("POST", "/api/support", {"kind": kind, "text": text}, tok)
            self.assertEqual(status, 200, response)
            return db.q("SELECT id FROM support WHERE student_id=? AND text=?", (sid, text), one=True)["id"]
        def pay(ticket_id, kind):
            return self.admin("POST", "/api/admin/support/reward", {"id": ticket_id, "kind": kind})

        old = ticket("idea", "Идея, принятая до изменения тарифа")
        idea = ticket("idea", "Сохранять выбранную тему тренировки")
        critical = ticket("bug", "После выхода из профиля теряется прогресс")
        before = server.game_summary(db, sid)["coins"]
        old_rate = (*server.SUPPORT_REWARDS["idea"][:2], 50)
        with mock.patch.dict(server.SUPPORT_REWARDS, {"idea": old_rate}):
            self.assertEqual(pay(old, "idea")[1]["amount"], 50)
        self.assertEqual(pay(old, "idea")[0], 409)
        self.assertEqual(pay(old, "done")[1]["amount"], 100)
        self.assertEqual(pay(idea, "idea")[1]["amount"], 250)
        with ThreadPoolExecutor(max_workers=2) as pool:
            calls = [pool.submit(pay, idea, "done") for _ in range(2)]
        self.assertEqual(sorted(call.result()[0] for call in calls), [200, 409])
        self.assertEqual(pay(critical, "critical")[1]["amount"], 1000)
        self.assertEqual(server.game_summary(db, sid)["coins"] - before, 50 + 100 + 250 + 100 + 1000)
        given = self.admin("GET", "/api/admin/site-stats")[1]["support_given"]
        self.assertEqual({r["kind"]: r["amount"] for r in given[str(old)]}, {"idea": 50, "done": 100})
        self.assertEqual({r["kind"]: r["amount"] for r in given[str(idea)]}, {"idea": 250, "done": 100})
        server.delete_student(db, sid)

    def test_support_history_after_reply_and_reward(self):
        db = server.APP.db
        token, other = self.login("Архивов Михаил"), self.login("Архивова Анна")
        sid = self.req("GET", "/api/me", token=token)[1]["sid"]
        self.addCleanup(server.delete_student, db, sid)

        def ticket(kind, text):
            self.assertEqual(self.req("POST", "/api/support", {"kind": kind, "text": text}, token)[0], 200)
            return self.req("GET", "/api/support", token=token)[1]["items"][0]["id"]

        old = ticket("bug", "Давнее обращение с ошибкой")
        idea = ticket("idea", "Пожелание ученика")
        with db.transaction():
            db.conn.executemany("INSERT INTO support(student_id,ts,kind,text) VALUES(?,?,'bug',?)",
                                [(sid, time.time(), f"Следующее обращение {i}") for i in range(202)])
        fresh = ticket("bug", "Новое обращение с ошибкой")
        admin_url = "/api/admin/support"
        self.assertEqual(self.admin("GET", admin_url + "?section=help")[1]["support"][0]["id"], fresh)
        for issue in (old, fresh, idea):
            st, result = self.admin("POST", admin_url + "/answer", {"id": issue, "answer": "Исправили ошибку"})
            self.assertEqual(st, 200, result)
            before_award = result["support"][0]["answered"]
            st, award = self.admin("POST", admin_url + "/reward", {"id": issue, "kind": "bug"})
            self.assertEqual(st, 200, award)
            self.assertEqual(award["support"][0]["id"], issue)
            self.assertIn("Начислено +250 ₿", award["support"][0]["thread"][-1]["text"])
        # Ответ и награда не перемещают свежую тему за сотни необработанных.
        first = self.admin("GET", "/api/admin/site-stats?section=help")[1]
        self.assertEqual(len(first["support"]), 200)
        self.assertEqual(first["support"][0]["id"], fresh)
        second = self.admin("GET", f"{admin_url}?section=help&before={first['support_next']}")[1]
        saved = next(x for x in second["support"] if x["id"] == old)
        self.assertEqual([m["text"] for m in saved["thread"][:2]], ["Давнее обращение с ошибкой", "Исправили ошибку"])
        self.assertIn("Начислено +250 ₿", saved["thread"][2]["text"])
        self.assertEqual([r["amount"] for r in second["support_given"][str(old)]], [250])
        self.assertFalse({x["id"] for x in first["support"]} & {x["id"] for x in second["support"]})
        self.assertIn(idea, [x["id"] for x in self.admin("GET", admin_url + "?section=idea")[1]["support"]])

        def history(query, owner=token):
            status, data = self.req("GET", "/api/support?" + query, token=owner)
            self.assertEqual(status, 200, data)
            return data

        self.assertEqual(history("summary=1")["unread_tabs"], {"help": 2, "idea": 1})
        self.assertEqual(history("section=idea")["items"][0]["id"], idea)
        self.assertEqual(history(f"id={old}", other)["items"], [])
        self.assertEqual(history("section=help&unread=1")["items"][-1]["id"], old)
        # Прочтение предыдущей редакции не скрывает новую награду.
        seen = self.req("POST", "/api/support/seen", {"shown": [{"id": idea, "answered": before_award}]}, token)[1]
        self.assertEqual(seen["unread"], 3)
        revision = history(f"id={idea}")["items"][0]["answered"]
        seen = self.req("POST", "/api/support/seen", {"shown": [{"id": idea, "answered": revision}]}, token)[1]
        self.assertEqual(seen["unread_tabs"], {"help": 2, "idea": 0})
        self.assertEqual(history("section=auto&prefer=idea")["section"], "help")

        found = []
        page = history("section=help")
        while True:
            found.extend(x["id"] for x in page["items"])
            if not page["next_before"]:
                break
            self.assertLessEqual(len(found), 204)
            page = history(f"section=help&before={page['next_before']}")
        self.assertEqual(len(set(found)), 204)
        self.assertEqual(found, sorted(set(found), reverse=True))
        self.assertEqual((found[0], found[-1]), (fresh, old))
        self.admin("POST", admin_url + "/answer", {"id": old, "close": True})
        item = history(f"id={old}")["items"][0]
        self.assertEqual((item["status"], item["thread"]), ("closed", saved["thread"]))
        self.assertEqual(self.admin("POST", admin_url + "/reward", {"id": old, "kind": "bug"})[0], 409)
        self.assertEqual(db.q("SELECT SUM(delta) AS paid FROM coins WHERE student_id=? AND reason='support'",
                              (sid,), one=True)["paid"], 750)

    def test_support_ticket_flow(self):
        tok = self.login("Поддержкин Павел")
        self.assertEqual(self.req("POST", "/api/support", {"text": "ой"}, tok)[0], 400)            # слишком коротко
        st, d = self.req("POST", "/api/support", {"kind": "task", "text": "В задании неверный ответ", "task": "kp:1"}, tok)
        self.assertEqual(st, 200, d)
        st, d = self.admin("GET", "/api/admin/site-stats")
        x = next(r for r in d["support"] if r["text"] == "В задании неверный ответ")
        self.assertEqual((x["status"], x["kind"], x["task"], x["name"]), ("new", "task", "kp:1", "Поддержкин Павел"))
        self.admin("POST", "/api/admin/support/answer", {"id": x["id"], "answer": "Исправили, спасибо!"})
        d = self.req("GET", "/api/support", token=tok)[1]
        self.assertEqual((d["unread"], d["items"][0]["answer"], d["items"][0]["status"]), (1, "Исправили, спасибо!", "answered"))
        self.req("POST", "/api/support/seen", {}, tok)
        self.assertEqual(self.req("GET", "/api/support", token=tok)[1]["unread"], 0)
        self.admin("POST", "/api/admin/support/answer", {"id": x["id"], "close": True})
        self.assertEqual(self.req("GET", "/api/support", token=tok)[1]["items"][0]["status"], "closed")
        for i in range(12):                                # лимита на число обращений нет
            self.assertEqual(self.req("POST", "/api/support", {"text": f"ещё обращение {i}"}, tok)[0], 200)
        self.assertEqual(self.req("GET", "/api/support")[0], 401)
        # удаляет только главный учитель — обращение стирается из базы, ученик его тоже больше не видит
        mine = self.req("GET", "/api/support", token=tok)[1]["items"]
        self.assertEqual(self.req("POST", "/api/support/delete", {"id": mine[0]["id"]}, tok)[0], 404)   # ученику — нельзя
        self.admin("POST", "/api/admin/support/delete", {"id": mine[0]["id"]})
        self.assertEqual(len(self.req("GET", "/api/support", token=tok)[1]["items"]), len(mine) - 1)
        self.assertIsNone(server.APP.db.q("SELECT 1 FROM support WHERE id=?", (mine[0]["id"],), one=True))
        self.assertEqual(self.admin("POST", "/api/admin/support/delete", {"closed": True})[1]["deleted"], 1)   # закрытое ранее

    def test_sound_switch(self):
        # рубильник звуков: учитель выключает — у его учеников rules.sounds = false (и событие sound), включает — снова true
        tok = self.login("Звуков Захар")
        self.assertTrue(self.req("GET", "/api/me", token=tok)[1]["rules"]["sounds"])
        self.assertTrue(self.admin("GET", "/api/admin/me")[1]["sounds"])
        self.assertEqual(self.admin("POST", "/api/admin/sounds", {"on": False})[1], {"ok": True, "on": False})
        self.addCleanup(self.admin, "POST", "/api/admin/sounds", {"on": True})
        self.assertFalse(self.req("GET", "/api/me", token=tok)[1]["rules"]["sounds"])
        self.assertFalse(self.admin("GET", "/api/admin/me")[1]["sounds"])
        self.admin("POST", "/api/admin/sounds", {"on": True})
        self.assertTrue(self.req("GET", "/api/me", token=tok)[1]["rules"]["sounds"])

    def test_support_ideas(self):
        # «💡 Пожелания»: своя тема idea — приходит учителю вместе с обращениями, отвечать можно как обычно
        tok = self.login("Идеев Илья")
        d = self.req("GET", "/api/support", token=tok)[1]
        self.assertEqual(d["kinds"]["idea"], "💡 Пожелание")
        st, d = self.req("POST", "/api/support", {"kind": "idea", "text": "ой"}, tok)
        self.assertEqual((st, d.get("error")), (400, "Опиши идею подробнее — хотя бы пару слов"))
        self.assertEqual(self.req("POST", "/api/support", {"kind": "idea", "text": "Добавьте тёмную тему для доски"}, tok)[0], 200)
        x = next(r for r in self.admin("GET", "/api/admin/site-stats")[1]["support"] if r["text"] == "Добавьте тёмную тему для доски")
        self.assertEqual((x["kind"], x["status"]), ("idea", "new"))
        self.admin("POST", "/api/admin/support/answer", {"id": x["id"], "answer": "Отличная идея!"})
        item = self.req("GET", "/api/support", token=tok)[1]["items"][0]
        self.assertEqual((item["kind"], item["answer"]), ("idea", "Отличная идея!"))

    def test_support_dialog_and_close(self):
        # переписка в теме: ученик отвечает, учитель отвечает ещё раз; закрытая тема — писать нельзя, можно открыть снова
        tok = self.login("Диалогов Денис")
        self.req("POST", "/api/support", {"kind": "bug", "text": "Не грузится задание"}, tok)
        sid = server.APP.db.q("SELECT id FROM support ORDER BY id DESC LIMIT 1", one=True)["id"]
        self.admin("POST", "/api/admin/support/answer", {"id": sid, "answer": "Какое именно?"})
        self.assertEqual(self.req("POST", "/api/support/reply", {"id": sid, "text": "№7 из подборки"}, tok)[0], 200)
        x = next(r for r in self.admin("GET", "/api/admin/site-stats")[1]["support"] if r["id"] == sid)
        self.assertEqual(x["status"], "new")                                  # ученик ответил — снова ждёт учителя
        self.assertEqual([m["who"] for m in x["thread"]], ["student", "teacher", "student"])
        self.admin("POST", "/api/admin/support/answer", {"id": sid, "answer": "Починили", "close": True})
        item = self.req("GET", "/api/support", token=tok)[1]["items"][0]
        self.assertEqual((item["status"], [m["text"] for m in item["thread"]]),
                         ("closed", ["Не грузится задание", "Какое именно?", "№7 из подборки", "Починили"]))
        self.assertEqual(self.req("POST", "/api/support/reply", {"id": sid, "text": "спасибо"}, tok)[0], 409)
        other = self.login("Чужаков Чарли")
        self.assertEqual(self.req("POST", "/api/support/reply", {"id": sid, "text": "я не автор"}, other)[0], 404)
        self.admin("POST", "/api/admin/support/answer", {"id": sid, "reopen": True})
        self.assertEqual(self.req("GET", "/api/support", token=tok)[1]["items"][0]["status"], "answered")
        self.assertEqual(self.req("POST", "/api/support/reply", {"id": sid, "text": "спасибо"}, tok)[0], 200)
        self.admin("POST", "/api/admin/support/delete", {"id": sid})
        self.assertIsNone(server.APP.db.q("SELECT 1 FROM support_msgs WHERE support_id=?", (sid,), one=True))

    def test_support_images(self):
        # картинка в обращении: только настоящая картинка, видна автору и главному учителю, удаляется вместе с обращением
        import base64
        jpg = b"\xff\xd8\xff\xe0" + b"0" * 100
        url = "data:image/jpeg;base64," + base64.b64encode(jpg).decode()
        tok, other = self.login("Скриншотов Семён"), self.login("Подсмотров Пётр")
        bad = "data:image/png;base64," + base64.b64encode(b"<script>alert(1)</script>").decode()
        self.assertEqual(self.req("POST", "/api/support", {"kind": "bug", "text": "Белый экран", "img": bad}, tok)[0], 400)
        big = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff" + b"0" * 1_600_000).decode()
        self.assertEqual(self.req("POST", "/api/support", {"kind": "bug", "text": "Белый экран", "img": big}, tok)[0], 400)
        self.assertEqual(self.req("POST", "/api/support", {"kind": "bug", "text": "Белый экран", "img": url}, tok)[0], 200)
        item = self.req("GET", "/api/support", token=tok)[1]["items"][0]
        name = item["thread"][0]["img"]
        self.assertRegex(name, r"^[0-9a-f]{32}\.jpg$")
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", "/api/support/img?f=" + name, headers={"X-Token": tok})
        r = c.getresponse()
        self.assertEqual((r.status, r.getheader("Content-Type"), r.read()), (200, "image/jpeg", jpg))
        c.close()
        self.assertEqual(self.req("GET", "/api/support/img?f=" + name, token=other)[0], 404)       # чужую — нельзя
        self.assertEqual(self.req("GET", "/api/support/img?f=../trainer.db", token=tok)[0], 404)
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", "/api/admin/support/img?f=" + name, headers={"Cookie": "egeadm=admtest"})
        r = c.getresponse()
        self.assertEqual((r.status, r.read()), (200, jpg))                                       # главному учителю — можно
        c.close()
        # ответ учителя с картинкой и ответ ученика картинкой без текста
        self.admin("POST", "/api/admin/support/answer", {"id": item["id"], "img": url})
        self.assertEqual(self.req("POST", "/api/support/reply", {"id": item["id"], "text": "", "img": url}, tok)[0], 200)
        thread = self.req("GET", "/api/support", token=tok)[1]["items"][0]["thread"]
        self.assertEqual([bool(m["img"]) for m in thread], [True, True, True])
        self.assertTrue(all((server.DB_PATH.parent / "support_img" / m["img"]).is_file() for m in thread))
        self.admin("POST", "/api/admin/support/delete", {"id": item["id"]})
        self.assertFalse(any((server.DB_PATH.parent / "support_img" / m["img"]).exists() for m in thread))

    def test_change_kind_of_personal_batch(self):
        # персональная подборка: тип меняется сразу у всех учеников пачки
        t1, t2 = self.login("Пачкин Пётр"), self.login("Пачкина Полина")
        ids = [self.req("GET", "/api/me", token=t)[1]["sid"] for t in (t1, t2)]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "10П"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": ids})
        self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "Лично", "kind": "self", "tasks": ["b:5"], "students": ids})
        b = self.admin("GET", f"/api/admin/assignments?class_id={cid}")[1]["batches"][0]
        self.assertEqual((b["kind"], b["students"]), ("self", 2))
        aid = server.APP.db.q("SELECT id FROM assignments WHERE student_id=? AND class_id=?", (ids[0], cid), one=True)["id"]
        self.req("POST", "/api/asg/start", {"id": aid}, t1)
        st, d = self.admin("POST", "/api/admin/batch/kind", {"class_id": cid, "batch": b["batch"], "kind": "home"})
        self.assertEqual((st, d["changed"], d["ended"]), (200, 2, 1))
        kinds = {r["kind"] + str(r["strict"]) for r in server.APP.db.q("SELECT kind, strict FROM assignments WHERE class_id=?", (cid,))}
        self.assertEqual(kinds, {"home0"})
        self.assertEqual(self.admin("POST", "/api/admin/batch/kind", {"class_id": cid, "batch": b["batch"], "kind": "zzz"})[0], 400)

    def test_personal_batch_due_can_be_moved(self):
        # срок личной подборки переносится у всех учеников пачки или у одного; закрытая по сроку — снова открыта
        t1, t2 = self.login("Срокова Соня"), self.login("Сроков Савва")
        ids = [self.req("GET", "/api/me", token=t)[1]["sid"] for t in (t1, t2)]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "10С"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": ids})
        db, now = server.APP.db, time.time()
        self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "Лично в срок", "kind": "practice",
                                                         "tasks": ["b:5"], "students": ids, "due": now + 3600})
        rows = db.q("SELECT id, student_id FROM assignments WHERE class_id=? ORDER BY student_id", (cid,))
        aid = {r["student_id"]: r["id"] for r in rows}
        # срок прошёл — работа закрылась сама
        db.x("UPDATE assignments SET due=? WHERE class_id=?", (now - 60, cid))
        b = self.admin("GET", f"/api/admin/assignments?class_id={cid}")[1]["batches"][0]
        self.assertEqual(b["closed"], 2)
        # перенос в прошлое нельзя, в чужом классе — не найдена
        self.assertEqual(self.admin("POST", "/api/admin/batch/due", {"class_id": cid, "batch": b["batch"], "due": now - 10})[0], 400)
        self.assertEqual(self.admin("POST", "/api/admin/batch/due", {"class_id": cid, "batch": "own:nope", "due": now + 99})[0], 404)
        # всем сразу: срок новый, обе снова открыты
        st, d = self.admin("POST", "/api/admin/batch/due", {"class_id": cid, "batch": b["batch"], "due": now + 86400})
        self.assertEqual((st, d["changed"], d["reopened"]), (200, 2, 2))
        got = db.q("SELECT due, closed FROM assignments WHERE class_id=?", (cid,))
        self.assertEqual({(round(r["due"]), r["closed"]) for r in got}, {(round(now + 86400), None)})
        mine = self.req("GET", "/api/assignments", token=t1)[1]["assignments"]
        self.assertFalse(next(x for x in mine if x["title"] == "Лично в срок").get("closed"))
        # одному ученику — ещё неделя, у второго срок прежний; в «Результатах» видно у каждого свой
        st, d = self.admin("POST", "/api/admin/batch/due", {"class_id": cid, "asg_id": aid[ids[0]], "due": now + 7 * 86400})
        self.assertEqual((st, d["changed"]), (200, 1))
        self.assertEqual(round(self.admin("GET", f"/api/admin/asg/live?id={aid[ids[0]]}")[1]["due"]), round(now + 7 * 86400))
        self.assertEqual(round(self.admin("GET", f"/api/admin/asg/live?id={aid[ids[1]]}")[1]["due"]), round(now + 86400))
        # без срока
        self.assertEqual(self.admin("POST", "/api/admin/batch/due", {"class_id": cid, "batch": b["batch"], "due": None})[1]["changed"], 2)
        self.assertEqual({r["due"] for r in db.q("SELECT due FROM assignments WHERE class_id=?", (cid,))}, {None})
        # закрытую учителем вручную перенос срока не открывает
        db.x("UPDATE assignments SET closed=? WHERE id=?", (now - 5, aid[ids[1]]))
        self.assertEqual(self.admin("POST", "/api/admin/batch/due", {"class_id": cid, "asg_id": aid[ids[1]], "due": now + 600})[1]["reopened"], 0)
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_change_kind_of_started_work(self):
        # самостоятельную уже пишут — тип всё равно можно сменить: начатые сдаются по уже данным ответам
        tok = self.login("Типов Тимур")
        me = self.req("GET", "/api/me", token=tok)[1]["sid"]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "10Т"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [me]})
        aid = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "СР-тип", "kind": "self", "tasks": ["b:5", "b:6"]})[1]["id"]
        self.req("POST", "/api/asg/start", {"id": aid}, tok)
        self.req("POST", "/api/asg/answer", {"id": aid, "task": self.pupil_code(tok, "b:5"), "answer": "12"}, tok)
        st, d = self.admin("POST", "/api/admin/assignment/save", {"id": aid, "class_id": cid, "title": "СР-тип", "kind": "practice", "tasks": ["b:5", "b:6"]})
        self.assertEqual((st, d.get("ended")), (200, 1), d)
        row = server.APP.db.q("SELECT kind, strict FROM assignments WHERE id=?", (aid,), one=True)
        self.assertEqual((row["kind"], row["strict"]), ("practice", 0))
        run = server.APP.db.q("SELECT finished, forced FROM asg_runs WHERE asg_id=? AND student_id=?", (aid, me), one=True)
        self.assertTrue(run["finished"] and run["forced"])
        # состав заданий у начатой самостоятельной менять по-прежнему нельзя
        aid2 = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "СР-2", "kind": "self", "tasks": ["b:5"]})[1]["id"]
        self.req("POST", "/api/asg/start", {"id": aid2}, tok)
        self.assertEqual(self.admin("POST", "/api/admin/assignment/save", {"id": aid2, "class_id": cid, "title": "СР-2", "kind": "self", "tasks": ["b:6"]})[0], 409)

    def test_common_bank_rule(self):
        ok = lambda **t: server.bank_ok(dict({"n": 5, "ans": "1"}, **t))
        self.assertTrue(ok(y=2022))
        self.assertFalse(ok(y=2019))                         # до первого компьютерного ЕГЭ
        self.assertFalse(ok(n=23, y=2023))                   # №23 (исполнитель, КИМ-2027) в нынешнем виде — с 2024 года
        self.assertTrue(ok(n=23, y=2023, fmt="cur"))         # помечено при сборке как актуальное
        self.assertTrue(ok(n=13, y=2023))                    # №13 теперь IP-адреса: формат не менялся
        self.assertFalse(ok(fmt="old"))
        self.assertFalse(ok(ans=""))                         # без ответа — не в банке
        self.assertFalse(ok(group="g1"))                     # вопрос 19–21 — только всей игрой
        self.assertTrue(ok(n=19, ans="", parts=[{"id": "p"}]))
        self.assertFalse(server.bank_ok({"n": 19, "parts": [{"id": "p"}]}, single=True))
        for i in server.bank_pool():
            self.assertFalse(server.task_outdated(server.APP.bank.tasks[i]))

    def test_class_battle_goal(self):
        tok = self.login("Классный Карл")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "9Ц"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [sid]})
        self.assertEqual(self.req("GET", "/api/leaderboard", token=tok)[1]["boards"]["classes"]["list"], [])   # пока не участвует
        st, d = self.admin("POST", "/api/admin/class/goal", {"id": cid, "goal_tasks": 300, "goal_reward": "отменю домашку",
                                                             "battle": True})
        self.assertEqual((st, d["goal_tasks"]), (200, 300))
        self.req("POST", "/api/open", {"task": self.pupil_code(tok, "b:5")}, tok)
        self.check(tok, self.pupil_code(tok, "b:5"), answer="12")
        cl = next(c for c in self.req("GET", "/api/leaderboard", token=tok)[1]["boards"]["classes"]["list"] if c["mine"])
        self.assertEqual((cl["name"], cl["goal"], cl["reward"], cl["solved"]), ("9Ц", 300, "отменю домашку", 1))
        self.assertGreater(cl["xp"], 0)
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_class_stats_for_grades(self):
        tok = self.login("Оценкин Олег")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "8Ж"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [sid]})
        p5, p6 = self.pupil_code(tok, "b:5"), self.pupil_code(tok, "b:6")
        self.req("POST", "/api/open", {"task": p5}, tok)
        self.check(tok, p5, answer="12")                                  # верно с 1-й
        self.req("POST", "/api/open", {"task": p6}, tok)
        self.check(tok, p6, answer="1")
        self.check(tok, p6, answer="7")                                   # со 2-й
        st, a = self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "kind": "practice", "title": "Урок", "tasks": ["b:5"]})
        self.assertEqual(st, 200)
        aid = a["id"]
        now = time.time()
        st, d = self.admin("GET", f"/api/admin/class/stats?class_id={cid}&from={now - 3600}&to={now + 60}")
        r = d["rows"][0]
        self.assertEqual((r["name"], r["tasks"], r["solved"], r["ok1"], r["ok2"], r["nums"]), ("Оценкин Олег", 2, 2, 1, 1, [5, 6]))
        self.assertIsNone(d["asg_total"])
        work_stats = f"/api/admin/class/stats?class_id={cid}&from={now - 3600}&to={now + 60}&asg={aid}"
        st, d = self.admin("GET", work_stats)
        self.assertEqual((d["asg_total"], d["rows"][0]["solved"], d["rows"][0]["tasks"]), (1, 0, 0))
        self.assertEqual(self.req("POST", "/api/open", {"task": p5, "assignment": aid}, tok)[0], 200)
        self.assertTrue(self.check(tok, p5, answer="12", assignment=aid)[1]["correct"])
        st, d = self.admin("GET", work_stats)
        self.assertEqual((d["asg_total"], d["rows"][0]["solved"], d["rows"][0]["tasks"]), (1, 1, 1))   # только задания подборки
        st, d = self.admin("GET", f"/api/admin/class/stats?class_id={cid}&from={now - 7200}&to={now - 3600}")
        self.assertEqual(d["rows"][0]["tasks"], 0)                                                   # вне периода — пусто
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_bank_pick_and_find_for_teacher(self):
        st, d = self.admin("GET", "/api/admin/bank/pick?n=5&count=3")
        self.assertEqual([t["id"] for t in d["tasks"]], ["b:5"])
        st, d = self.admin("GET", "/api/admin/bank/find?q=b:27")
        self.assertEqual((d["id"], d["n"]), ("b:27", 27))
        self.assertEqual(self.req("GET", "/api/admin/bank/pick?n=5")[0], 401)

    def test_activity_logged_for_teacher(self):
        tok = self.login("Уходов Ульян")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        pid = self.pupil_code(tok, "b:6")
        st, _ = self.req("POST", "/api/activity", {"events": [{"kind": "away", "dur": 42, "task": pid},
                                                              {"kind": "shot", "task": pid, "exam": 1},
                                                              {"kind": "hack"}]}, tok)
        self.assertEqual(st, 200)
        st, d = self.admin("GET", f"/api/admin/student?id={sid}&from=0")
        self.assertEqual(d["activity"]["away"], {"count": 1, "sec": 42, "exam": 0})
        self.assertEqual(d["activity"]["shot"]["exam"], 1)
        self.assertNotIn("hack", d["activity"])
        row = server.APP.db.q("SELECT task_id FROM activity WHERE student_id=? AND kind='away'", (sid,), one=True)
        self.assertEqual(row["task_id"], "b:6")

    def test_ai_trap(self):
        # ловушка «+K»: K — при открытии задания и в варианте, у ученика и задания постоянный; ответ «верный + K» — неверно
        # для ученика и отметка ai учителю; просто неверный — без отметки; у 19–21 и ответа из двух чисел ловушки нет
        tok = self.login("Ловушкин Лев")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        p5, p27, pg = (self.pupil_code(tok, x) for x in ("b:5", "b:27", "b:g"))
        k = self.req("POST", "/api/open", {"task": p5}, tok)[1]["trap"]
        self.assertTrue(server.TRAP_MIN <= k < server.TRAP_MIN + server.TRAP_SPAN and k % 10, k)
        self.assertEqual(self.req("POST", "/api/open", {"task": p5}, tok)[1]["trap"], k)
        self.assertIsNone(self.req("POST", "/api/open", {"task": p27}, tok)[1]["trap"])
        self.assertIsNone(self.req("POST", "/api/open", {"task": pg}, tok)[1]["trap"])
        st, d = self.check(tok, p5, answer=str(12 + k))
        self.assertEqual((st, d["correct"]), (200, False))
        self.check(tok, p5, answer="12")                               # со второй попытки верно — отметка остаётся
        tok2 = self.login("Промахов Пётр")
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        second_p5 = self.pupil_code(tok2, "b:5")
        k2 = self.req("POST", "/api/open", {"task": second_p5}, tok2)[1]["trap"]
        self.check(tok2, self.pupil_code(tok2, "b:5"), answer=str(12 + k2 + 1))
        self.check(tok2, self.pupil_code(tok2, "b:5"), answer=str(12 + k))                       # чужое K — просто ошибка (если K совпали — пропускаем)
        flags = lambda sid_: [a["flags"] for a in self.admin("GET", f"/api/admin/student?id={sid_}&from=0")[1]["attempts"] if a["task_id"] == "b:5"]
        self.assertEqual(flags(sid), ["ai"])
        self.assertEqual(flags(sid2), ["ai"] if k2 == k else [None])
        # вариант: K — в каждом задании; ответ «верный + K» — отметка в журнале варианта
        st, e = self.req("POST", "/api/exam/start", {}, tok)
        self.assertTrue(all("trap" in x for x in e["items"]))
        ek = {x["id"]: x["trap"] for x in e["items"]}
        if ek.get(p5):
            self.req("POST", "/api/exam/finish", {"exam_id": e["exam_id"], "answers": [{"task": p5, "answer": str(12 + ek[p5])}]}, tok)
            self.assertEqual(server.APP.db.q("SELECT flags FROM attempts WHERE exam=?", (e["exam_id"],), one=True)["flags"], "ai")

    def test_class_prizes(self):
        # битва классов: в понедельник первые три класса по опыту за прошлую неделю получают 5000 / 2500 / 1000 ₿ из банка —
        # поровну на всех учеников класса с округлением вниз; один раз за неделю; класс без опыта — без приза
        db = server.APP.db
        w1 = server.week_start()
        w0 = server.week_start(w1 - 3 * 86400)
        groups = []
        for cname, n, solved in (("Призовой А", 3, 4), ("Призовой Б", 2, 2), ("Призовой В", 1, 1), ("Призовой Г", 2, 0)):
            cid = self.admin("POST", "/api/admin/class/save", {"name": cname})[1]["id"]
            self.admin("POST", "/api/admin/class/goal", {"id": cid, "battle": True})
            sids = []
            for k in range(n):
                tok = self.login(f"{cname.split()[1]}классов {('Кирилл', 'Марк', 'Лев')[k]}")
                sids.append(self.req("GET", "/api/me", token=tok)[1]["sid"])
            self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": sids})
            for k in range(solved):                                       # прошлая неделя: решено solved заданий на класс
                db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,?,1,?)",
                     (sids[0], w0 + 3600 + k * 60, f"cp:{cid}:{k}", 27, 30 * 60000))
            groups.append((cid, sids))
        self.addCleanup(lambda: [self.admin("POST", "/api/admin/class/goal", {"id": c, "battle": False}) for c, _ in groups])
        self.addCleanup(lambda: [db.x("UPDATE students SET no_rank=1 WHERE id=?", (x,)) for _, sids in groups for x in sids])   # не теснить чужие тесты в рейтинге
        server._GS_CACHE.clear()
        bank0 = server.bank_balance(db)
        db.setting("class_week", "2000-01-03")                            # «прошлая неделя ещё не подведена»
        server.class_rollover(db)
        got = lambda sid: db.q("SELECT COALESCE(SUM(delta), 0) s FROM coins WHERE student_id=? AND reason='class'", (sid,), one=True)["s"]
        ranked = server.class_week_xp(db, server.main_teacher()["id"], w0, w1)
        order = [c["name"] for xp, c, cm in ranked if c["name"].startswith("Призовой")]
        self.assertEqual(order[:3], ["Призовой А", "Призовой Б", "Призовой В"])
        prize = {r["name"]: r for r in db.q("SELECT * FROM class_prizes WHERE week='2000-01-03'")}
        mine = {g[0]: g[1] for g in groups}
        place_of = {c["name"]: i + 1 for i, (xp, c, cm) in enumerate(ranked)}
        for (cid, sids), cname in zip(groups, ("Призовой А", "Призовой Б", "Призовой В", "Призовой Г")):
            pl = place_of[cname]
            if pl <= 3 and cname != "Призовой Г":
                pool = server.CLASS_PRIZES[pl - 1]
                n_all = prize[cname]["members"]
                self.assertEqual(prize[cname]["each_btc"], pool // n_all)
                self.assertEqual([got(x) for x in sids], [pool // n_all] * len(sids))
            else:
                self.assertEqual([got(x) for x in sids], [0] * len(sids))      # без опыта или ниже третьего — без приза
        self.assertLess(server.bank_balance(db), bank0)                         # приз — из банка рынка
        n_coins = db.q("SELECT COUNT(*) c FROM coins WHERE reason='class'", one=True)["c"]
        server.class_rollover(db)                                               # второй раз за неделю — ничего
        self.assertEqual(db.q("SELECT COUNT(*) c FROM coins WHERE reason='class'", one=True)["c"], n_coins)
        self.assertGreaterEqual(server.bank_balance(db), 0)

    def test_no_bot_detector(self):
        # детектор ботов убран: присланные счётчики игнорируются, отметок «бот» нет
        self.assertFalse(hasattr(server, "bot_reasons"))
        tok = self.login("Роботов Роман")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        p5 = self.pupil_code(tok, "b:5")
        self.req("POST", "/api/open", {"task": p5}, tok)
        st, d = self.check(tok, p5, answer="12", bot={"mv": 1, "clk": 3, "tclk": 3, "wd": 1})
        self.assertEqual(st, 200)
        at = {a["task_id"]: a for a in self.admin("GET", f"/api/admin/student?id={sid}&from=0")[1]["attempts"]}
        self.assertIsNone(at["b:5"]["flags"])
        self.assertIsNone(at["b:5"]["bot_why"])

    def test_integrity_flags(self):
        # ⚠ — вернулся после долгого ухода и сразу верно; 📋 — ответ вставлен; сводка «вне тренажёра» и строгий режим варианта
        tok = self.login("Честнов Чеслав")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        p5, p6 = self.pupil_code(tok, "b:5"), self.pupil_code(tok, "b:6")
        self.req("POST", "/api/open", {"task": p5}, tok)
        self.check(tok, p5, answer="12", away=1, away_sec=95, back_sec=8)
        self.req("POST", "/api/open", {"task": p6}, tok)
        self.check(tok, p6, answer="1", paste=1)
        self.check(tok, p6, answer="2", back_sec=5)                # неверный ответ не бывает «подозрительным»
        self.req("POST", "/api/activity", {"events": [{"kind": "away", "dur": 95, "task": p5},
                                                      {"kind": "fs", "task": p6, "exam": 1},
                                                      {"kind": "paste", "task": p6, "exam": 1}]}, tok)
        st, d = self.admin("GET", f"/api/admin/student?id={sid}&from=0")
        by = {a["task_id"]: a for a in d["attempts"]}
        self.assertEqual((by["b:5"]["flags"], by["b:5"]["away_sec"]), ("sus", 95))
        self.assertEqual(by["b:6"]["flags"], "paste")
        self.assertEqual({e["kind"] for e in d["away_log"]}, {"away", "fs", "paste"})
        self.assertEqual(next(e for e in d["away_log"] if e["kind"] == "away")["n"], 5)
        # без долгого ухода и без вставки — без отметок
        tok2 = self.login("Чистов Чеслав")
        self.req("POST", "/api/open", {"task": self.pupil_code(tok2, "b:5")}, tok2)
        self.check(tok2, self.pupil_code(tok2, "b:5"), answer="12", back_sec=None)
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        self.assertIsNone(self.admin("GET", f"/api/admin/student?id={sid2}&from=0")[1]["attempts"][0]["flags"])
        # статистика класса: отметки и время вне тренажёра
        cid = self.admin("POST", "/api/admin/class/save", {"name": "Честный класс"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [sid]})
        now = time.time()
        st, d = self.admin("GET", f"/api/admin/class/stats?class_id={cid}&from={now - 3600}&to={now + 60}")
        r = d["rows"][0]
        self.assertEqual((r["sus"], r["paste"], r["out_n"], r["out_sec"]), (1, 1, 1, 95))
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_solutions_student_and_teacher(self):
        tok = self.login("Решалов Роман")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        pid = self.pupil_code(tok, "b:5")
        st, _ = self.req("POST", "/api/solution", {"task": pid, "code": "print(12)"}, tok)
        self.assertEqual(st, 200)
        st, d = self.req("GET", "/api/solution?task=" + pid, token=tok)
        self.assertEqual(d["code"], "print(12)")
        self.assertEqual(self.req("POST", "/api/solution", {"task": pid, "code": "x" * 60000}, tok)[0], 413)
        # учитель видит код в журнале
        self.req("POST", "/api/open", {"task": pid}, tok)
        self.check(tok, pid, answer="1")
        st, d = self.admin("GET", f"/api/admin/student?id={sid}&from=0")
        self.assertEqual(d["attempts"], [])                                # попытка ещё не закончена — в журнале её нет
        self.check(tok, pid, answer="12")
        st, d = self.admin("GET", f"/api/admin/student?id={sid}&from=0")
        self.assertEqual(d["attempts"][0]["has_code"], 1)
        st, d = self.admin("GET", f"/api/admin/solution?student={sid}&task=b:5")
        self.assertEqual(d["code"], "print(12)")
        # решение учителя приходит ученику только вместе с ответом
        self.admin("POST", "/api/admin/task-solution", {"task": "b:6", "text": "ответ 7 — перебором"})
        st, d = self.admin("GET", "/api/admin/task?id=b:6")
        self.assertEqual(d["teacher_sol"], "ответ 7 — перебором")
        p6 = self.pupil_code(tok, "b:6")
        self.req("POST", "/api/open", {"task": p6}, tok)
        st, r = self.check(tok, p6, answer="1")
        self.assertNotIn("tsol", r)
        st, r = self.check(tok, p6, answer="7")
        self.assertEqual(r["tsol"], "ответ 7 — перебором")
        self.admin("POST", "/api/admin/task-solution", {"task": "b:6", "text": ""})
        self.assertIsNone(self.admin("GET", "/api/admin/task?id=b:6")[1]["teacher_sol"])

    def test_author_in_task_text(self):
        self.assertTrue(server.is_authored("КомпЕГЭ", "<p>(Д. Бахтиев) В файле приведён фрагмент</p>"))
        self.assertTrue(server.is_authored("КомпЕГЭ", "<div><p><b>(PRO100 ЕГЭ)</b> Текст</p></div>"))
        self.assertFalse(server.is_authored("КомпЕГЭ", "<p>(Демоверсия 2025) Текст</p>"))
        self.assertFalse(server.is_authored("КомпЕГЭ", "<p>(1) Сначала…</p>"))
        self.assertFalse(server.is_authored("КомпЕГЭ", "<p>Текст (Д. Бахтиев) в середине</p>"))

    def teacher_req(self, cookie, method, path, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request(method, path, body=json.dumps(body) if body is not None else None,
                  headers={"Content-Type": "application/json", "Cookie": cookie})
        r = c.getresponse()
        data = json.loads(r.read() or b"null")
        c.close()
        return r.status, data, r.getheader("Set-Cookie") or ""

    def test_teachers_and_their_students(self):
        # главный создаёт учителя со своим кодом приглашения
        st, d = self.admin("POST", "/api/admin/teacher/save", {"name": "Мария Ивановна", "login": "maria",
                                                                "password": "secret77", "invite": "MARIA1"})
        self.assertEqual(st, 200, d)
        tid = d["id"]
        self.approve_fixture_teacher(tid)
        self.assertEqual(self.admin("POST", "/api/admin/teacher/save", {"name": "X", "login": "maria2",
                                                                        "password": "secret77", "invite": "MARIA1"})[0], 409)
        # учитель входит своим логином
        st, d, ck = self.teacher_req("", "POST", "/api/admin/login", {"login": "maria", "password": "wrong"})
        self.assertEqual(st, 403)
        server.THROTTLE.fails.clear()
        st, d, ck = self.teacher_req("", "POST", "/api/admin/login", {"login": "Maria", "password": "secret77"})
        self.assertEqual(st, 200)
        cookie = ck.split(";")[0]
        st, me, _ = self.teacher_req(cookie, "GET", "/api/admin/me")
        self.assertEqual((me["name"], me["is_main"], me["invite"]), ("Мария Ивановна", 0, "MARIA1"))
        # ученик по её коду попадает к ней
        st, d = self.req("POST", "/api/login", {"mode": "register", "consent": True, "code": "MARIA1", "name": "Машин Михаил",
                                                "new_password": "secret1"})
        self.assertEqual(st, 200, d)
        her = d["sid"]
        mine = self.req("GET", "/api/me", token=self.login("Главнов Глеб"))[1]["sid"]
        st, d, _ = self.teacher_req(cookie, "GET", "/api/admin/students?class_id=all")
        self.assertEqual([x["id"] for x in d["students"]], [her])              # видит только своего
        self.assertEqual(self.teacher_req(cookie, "GET", f"/api/admin/student?id={mine}")[0], 404)
        self.assertEqual(self.teacher_req(cookie, "POST", "/api/admin/student/delete", {"id": mine})[0], 404)
        self.assertEqual(self.teacher_req(cookie, "GET", "/api/admin/teachers")[0], 403)
        st, d = self.admin("GET", "/api/admin/students?class_id=all")
        ids = {x["id"]: x["teacher"] for x in d["students"]}
        self.assertNotIn(her, ids)                                           # главный тоже видит только своих…
        self.assertIn(mine, ids)
        self.assertEqual(self.admin("GET", f"/api/admin/student?id={her}")[0], 404)
        st, d = self.admin("GET", "/api/admin/site-stats")                   # …а по всему сайту — только цифры
        self.assertEqual(st, 200, d)
        self.assertEqual(next(t for t in d["by_teacher"] if t["name"] == "Мария Ивановна")["students"], 1)
        self.assertEqual(self.teacher_req(cookie, "GET", "/api/admin/site-stats")[0], 403)
        # свои классы: чужой класс учитель не видит
        st, d, _ = self.teacher_req(cookie, "POST", "/api/admin/class/save", {"name": "9В"})
        her_class = d["id"]
        st, d = self.admin("POST", "/api/admin/class/save", {"name": "11Г"})
        main_class = d["id"]
        st, d, _ = self.teacher_req(cookie, "GET", "/api/admin/classes")
        self.assertEqual([c["id"] for c in d["classes"]], [her_class])
        self.assertEqual(self.teacher_req(cookie, "POST", "/api/admin/class/members",
                                          {"class_id": main_class, "students": [her]})[0], 404)
        # и главный учитель не видит классы других учителей
        st, d = self.admin("GET", "/api/admin/classes")
        self.assertNotIn(her_class, [c["id"] for c in d["classes"]])
        self.assertEqual(self.admin("GET", f"/api/admin/assignments?class_id={her_class}")[0], 404)
        # своя настройка авторских заданий — у её учеников
        self.teacher_req(cookie, "POST", "/api/admin/authored", {"on": False})
        tok = self.req("POST", "/api/login", {"mode": "login", "name": "Машин Михаил", "password": "secret1"})[1]["token"]
        self.assertFalse(self.req("GET", "/api/me", token=tok)[1]["rules"]["authored"])
        self.assertTrue(self.req("GET", "/api/me", token=self.login("Главнов Гордей"))[1]["rules"]["authored"])
        # удалили учителя — ученики и классы переходят главному, вход по её сессии больше не работает
        self.admin("POST", "/api/admin/teacher/delete", {"id": tid})
        self.assertEqual(self.teacher_req(cookie, "GET", "/api/admin/me")[0], 401)
        st, d = self.admin("GET", "/api/admin/students?class_id=all")
        self.assertEqual({x["id"]: x["teacher"] for x in d["students"]}[her], "Главный учитель")   # теперь её ученик — свой
        self.assertEqual(self.admin("POST", "/api/admin/teacher/delete", {"id": server.main_teacher()["id"]})[0], 400)
        for c in (her_class, main_class):
            self.admin("POST", "/api/admin/class/delete", {"id": c})

    def test_teacher_solves_as_student(self):
        # учитель решает тренажёр своим аккаунтом: без кода и пароля, в рейтингах и списках учеников его нет
        st, d = self.admin("POST", "/api/admin/as-student", {})
        self.assertEqual(st, 200, d)
        tok, tsid = d["token"], d["sid"]
        self.assertEqual(self.admin("POST", "/api/admin/as-student", {})[1]["sid"], tsid)   # тот же аккаунт
        me = self.req("GET", "/api/me", token=tok)[1]
        self.assertTrue(me["teacher"])
        self.assertTrue(me["course"])                                        # курс учителю открыт без пароля
        pid = self.pupil_code(tok, "b:5")
        self.req("POST", "/api/open", {"task": pid}, tok)
        self.assertEqual(self.check(tok, pid, answer="12")[0], 200)
        lb = self.req("GET", "/api/leaderboard", token=tok)[1]
        self.assertTrue(lb["spectator"])
        self.assertIsNone(lb["boards"]["week"]["me"])
        stud = self.login("Рейтингов Роман")
        lb = self.req("GET", "/api/leaderboard", token=stud)[1]
        self.assertNotIn(me["name"], [r["name"] for r in lb["boards"]["week"]["top"]])
        for t in (stud, tok):
            self.req("POST", "/api/dev/unlock", {"code": server.DEV_CODE}, t)
        self.assertNotIn(tsid, [m["sid"] for m in self.req("GET", "/api/duels", token=stud)[1]["mates"]])
        self.assertEqual(self.req("GET", "/api/duels", token=tok)[1]["mates"], [])
        st, d = self.admin("GET", "/api/admin/students?class_id=all")
        self.assertNotIn(tsid, [x["id"] for x in d["students"]])
        self.assertEqual(self.admin("GET", f"/api/admin/student?id={tsid}")[0], 404)
        # по имени войти в учительский аккаунт нельзя
        self.assertNotEqual(self.req("POST", "/api/login", {"mode": "login", "name": me["name"], "password": ""})[0], 200)

    def test_site_stats_counts(self):
        self.req("GET", "/")
        tok = self.login("Статистиков Сергей")
        pid = self.pupil_code(tok, "b:6")
        self.req("POST", "/api/open", {"task": pid}, tok)
        self.check(tok, pid, answer="7")
        st, d = self.admin("GET", "/api/admin/site-stats")
        self.assertGreaterEqual(d["users"], 1)
        self.assertGreaterEqual(d["solved"], 1)
        self.assertGreaterEqual(d["online"], 1)
        self.assertGreaterEqual(d["visitors_today"], 1)
        self.assertEqual(len(d["series"]), 14)
        self.assertGreaterEqual(d["series"][-1]["solved"], 1)

    def test_clusters_classify(self):
        import clusters
        T = [{"n": 5, "html": "<p>Строится двоичная запись числа N. Какое наименьшее число…</p>", "lv": "Простая"},
             {"n": 5, "html": "<p>Строится троичная запись числа N…</p>", "d": 3},
             {"n": 17, "html": "<p>Определите количество пар, затем максимальную из сумм…</p>"},
             {"n": 1, "html": "<p>Определите длину кратчайшего пути из пункта А в пункт Г.</p>"},
             {"n": 8, "html": "<p>Все слова записаны в алфавитном порядке. Под каким номером в списке…</p>"},
             {"n": 7, "html": "<p>Ничего похожего</p>"}]
        clusters.annotate(T)
        self.assertEqual([t["c"] for t in T], ["bin", "ter", "pairs", "path", "list", "misc"])
        self.assertEqual((T[0]["r"], T[1]["r"]), (2, 4))                 # «Простая» → 2, d=3 → 4
        self.assertTrue(all(1 <= t["r"] <= 5 for t in T))
        self.assertIn(["bin", "Двоичная запись"], clusters.catalog()[5])

    def test_bank_search_for_builder(self):
        st, d = self.admin("GET", "/api/admin/bank/catalog")
        self.assertEqual(st, 200, d)
        self.assertIn("5", {str(k) for k in d["clusters"]})
        st, d = self.admin("GET", "/api/admin/bank/search?n=5,6&sort=rank")
        self.assertEqual(st, 200, d)
        self.assertEqual(sorted(t["id"] for t in d["tasks"]), ["b:5", "b:6"])
        self.assertTrue(all(t["c"] and t["r"] for t in d["tasks"]))
        key = f"5:{d['tasks'][[t['n'] for t in d['tasks']].index(5)]['c']}"
        st, d = self.admin("GET", f"/api/admin/bank/search?c={key}")
        self.assertEqual([t["id"] for t in d["tasks"]], ["b:5"])
        st, d = self.admin("GET", "/api/admin/bank/search?q=" + quote("двадцать"))
        self.assertEqual([t["id"] for t in d["tasks"]], ["b:27"])
        st, d = self.admin("GET", "/api/admin/bank/search?n=19")
        self.assertEqual([t["id"] for t in d["tasks"]], ["b:g"])         # игра целиком, без частей
        st, d = self.admin("GET", "/api/admin/bank/search?r=9")
        self.assertEqual(d["total"], 0)

    def test_levels(self):
        self.assertEqual(server.level_of(0)[:2], (1, "Новичок"))
        self.assertEqual(server.level_of(99)[0], 1)
        self.assertEqual(server.level_of(100)[0], 2)
        self.assertEqual(server.level_of(300)[0], 3)
        lvl, title, cur, need = server.level_of(350)
        self.assertEqual((lvl, title, cur, need), (3, "Ученик", 50, 300))

    def test_find_returns_code_and_is_limited(self):
        tok = self.login("Поисков Пётр")
        st, d = self.req("GET", "/api/find?q=g20", token=tok)
        self.assertEqual(d["task"], self.pupil_code(tok, "b:g"))   # вопрос 20 открывает всю игру 19–21
        self.assertEqual(self.req("GET", "/api/find?q=nothing", token=tok)[0], 404)
        for _ in range(server.FAIL_LIMIT["find"]):
            self.req("GET", "/api/find?q=5", token=tok)
        self.assertEqual(self.req("GET", "/api/find?q=5", token=tok)[0], 429)

    def test_site_numbers(self):
        bank = server.APP.bank
        sn = bank.sn["b:g"]
        self.assertTrue(sn >= 1 and len(set(bank.sn.values())) == len(bank.sn))
        self.assertEqual(bank.site_num("b:g20"), sn)                       # часть 19–21 — номер всей игры
        self.assertTrue(bank.snippet("b:g20").startswith(f"#{sn} · "))     # учитель видит номер рядом с условием
        tok = self.login("Номеров Ной")
        st, d = self.req("GET", "/api/find?q=%23" + str(sn), token=tok)
        self.assertEqual(d["task"], self.pupil_code(tok, "b:g"))
        self.assertEqual(self.req("GET", "/api/find?q=%23999999", token=tok)[0], 404)
        self.assertEqual(bank.pubs["b:g"]["sn"], sn)
        # номер закреплён: при перезагрузке банка выданные номера не меняются, новое задание получает следующий
        before = dict(bank.sn)
        got = server.site_numbers(server.APP.db, list(before) + ["zz:new-task"])
        self.assertEqual({k: got[k] for k in before}, before)
        self.assertEqual(got["zz:new-task"], max(before.values()) + 1)
        server.APP.db.x("DELETE FROM site_nums WHERE task='zz:new-task'")

    def test_task_families(self):
        cond = "<p>Два узла, находящиеся в одной сети, имеют IP-адреса {} и {}. Сколько существует различных значений маски?</p>"
        tasks = [{"id": "x:1", "n": 13, "html": cond.format("10.0.0.1", "10.0.0.9")},
                 {"id": "x:2", "n": 13, "html": cond.format("172.1.2.3", "172.1.2.200")},        # те же слова, другие числа
                 {"id": "x:3", "n": 13, "html": "<p>Определите наибольшее количество единиц в маске сети для адреса 10.0.0.1.</p>"},
                 {"id": "x:4", "n": 14, "html": cond.format("1.1.1.1", "1.1.1.2")}]               # другой номер — не семья
        fam = server.task_families(tasks)
        self.assertEqual(fam["x:1"], fam["x:2"])
        self.assertNotIn("x:3", fam)
        self.assertNotIn("x:4", fam)

    def test_prefs_store_real_ids(self):
        tok = self.login("Избранов Иван")
        pid = self.pupil_code(tok, "b:6")
        self.req("POST", "/api/progress", {"prefs": {"fav": [pid], "notes": {pid: "заметка"}}}, tok)
        raw = server.APP.db.q("SELECT prefs FROM students WHERE name='Избранов Иван'", one=True)["prefs"]
        self.assertIn('"b:6"', raw)                        # если банк пересоберут, коды не потеряются
        st, d = self.req("GET", "/api/me", token=tok)
        self.assertEqual(d["prefs"]["fav"], [pid])
        self.assertEqual(d["prefs"]["notes"], {pid: "заметка"})

    def test_health_for_watchdog(self):
        st, d = self.req("GET", "/api/health")
        self.assertEqual((st, d["ok"], d["version"]), (200, True, server.APP_VERSION))
        self.assertGreater(d["tasks"], 0)
        saved = server.APP.bank.tasks
        server.APP.bank.tasks = {}
        try:
            self.assertEqual(self.req("GET", "/api/health")[0], 503)
        finally:
            server.APP.bank.tasks = saved

    def test_page_cache_follows_assets_and_gzip(self):
        """Страница с адресами скриптов (?v=…) запоминается, но обновляется, как только поменялся app.js."""
        def page(gz):
            c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
            c.request("GET", "/", headers={"Accept-Encoding": "gzip"} if gz else {})
            r = c.getresponse(); body = r.read(); enc = r.getheader("Content-Encoding"); c.close()
            return gzip.decompress(body).decode() if enc == "gzip" else body.decode()
        index, app = server.HERE / "index.html", server.HERE / "min" / "app.js"
        app.parent.mkdir(exist_ok=True)
        saved = {f: f.read_bytes() if f.exists() else None for f in (index, app)}
        index.write_text('<!doctype html><script src="app.js"></script>' + "x" * 3000, encoding="utf-8")
        app.write_text("// app", encoding="utf-8")
        old = app.read_bytes()
        try:
            first = page(False)
            self.assertEqual(first, page(True))
            v = re.search(r'app\.js\?v=([0-9a-f]+)', first).group(1)
            app.write_bytes(old + "\n// новая версия\n".encode())
            os.utime(app, (time.time() + 5, time.time() + 5))
            self.assertNotEqual(re.search(r'app\.js\?v=([0-9a-f]+)', page(True)).group(1), v)
        finally:
            for f, data in saved.items():
                if data is None:
                    f.unlink(missing_ok=True)
                else:
                    f.write_bytes(data)

    def test_teacher_students_by_index(self):
        """Ученики учителя выбираются в базе: у главного — и старые ученики без учителя, учителя не попадают."""
        db = server.APP.db
        main = server.main_teacher()["id"]
        ids = lambda tid: [r["id"] for r in server.teacher_students(db, tid)]
        everyone = db.q("SELECT id, teacher_id FROM students WHERE COALESCE(is_teacher, 0) = 0")
        self.assertEqual(sorted(ids(main)), sorted(r["id"] for r in everyone if (r["teacher_id"] or main) == main))
        for t in db.q("SELECT id FROM teachers WHERE is_main=0"):
            self.assertEqual(sorted(ids(t["id"])), sorted(r["id"] for r in everyone if r["teacher_id"] == t["id"]))
        self.assertIn("students_teacher", [r["name"] for r in db.q("PRAGMA index_list(students)")])

    def test_course_data_files_are_served(self):
        """Файлы данных к программам на слайдах курса: отдаются по course-data/, сама презентация course/*.json — нет."""
        d = server.HERE / "course" / "data" / "24"
        d.mkdir(parents=True, exist_ok=True)
        (d / "24.txt").write_text("ABCABC\n", encoding="utf-8")
        (server.HERE / "course" / "24.json").write_text('{"n": 24, "slides": []}', encoding="utf-8")
        tok = self.login('Файлов Курс')
        sid = self.req('GET', '/api/me', token=tok)[1]['sid']
        old_password = server.APP.db.setting('course_pw')
        self.addCleanup(lambda: server.APP.db.setting('course_pw', old_password or ''))
        self.addCleanup(lambda: server.APP.db.x('UPDATE students SET course=0 WHERE id=?', (sid,)))
        server.APP.db.setting('course_pw', server.hash_pw('synthetic-course'))
        server.APP.db.x('UPDATE students SET course=1 WHERE id=?', (sid,))
        self.assertEqual(self.req('GET', '/course-data/24/24.txt')[0], 401)
        st, body = self.req("GET", "/course-data/24/24.txt?v=abc12345", token=tok)
        self.assertEqual((st, body if isinstance(body, str) else body), (200, body))
        self.assertIn("ABCABC", body if isinstance(body, str) else body.decode())
        self.assertEqual(self.req("GET", "/course-data/24/none.txt", token=tok)[0], 404)
        self.assertEqual(self.req("GET", "/course-data/../24.json")[0], 404)
        self.assertEqual(self.req("GET", "/course/24.json")[0], 404)

    def test_arduino_lab_is_served(self):
        """Лаборатория Arduino — отдельное приложение в папке arduino/: страница, скрипты, шрифты; компилятора на сервере нет."""
        import shutil
        src = Path(server.__file__).resolve().parent / "arduino"          # сайт в тестах живёт во временной папке — кладём лабораторию туда же
        shutil.copytree(src, server.HERE / "arduino", dirs_exist_ok=True, ignore=shutil.ignore_patterns("source"))
        tok = self.login("Макетов Электрон")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        db = server.APP.db
        old_pw = db.setting("ard_pw")
        self.addCleanup(db.setting, "ard_pw", old_pw or "")
        self.addCleanup(db.x, "DELETE FROM students WHERE id=?", (sid,))
        db.setting("ard_pw", server.hash_pw("synthetic-arduino-lab"))
        for path in ("/arduino/", "/arduino/index.html"):
            self.assertEqual(self.req("GET", path)[0], 302)
            self.assertEqual(self.req("GET", path, token=tok)[0], 302)
        server.APP.db.x("UPDATE students SET ard=1 WHERE id=?", (sid,))
        st, body = self.req("GET", "/arduino/", token=tok)
        self.assertEqual(st, 200)
        self.assertIn(b'egeshka.js?v=', body)
        self.assertIn(b'data-src="app.js?v=', body)
        server.APP.db.x("UPDATE students SET ard=0 WHERE id=?", (sid,))
        self.assertEqual(self.req("GET", "/arduino/", token=tok)[0], 302)
        self.assertIn(b"egeshka.js", body)
        self.assertIn(b"app.js", body)
        files = ("app.js", "elements.js", "egeshka.js", "lab.css", "blink-uno.hex", "licenses.txt", "LICENSE",
                 "fonts/ibm-plex-sans-cyrillic-400-normal.woff2")
        for f in files:                                   # код приложения — только с доступом к лабораториям
            self.assertEqual(self.req("GET", "/arduino/" + f)[0], 403, f)
            self.assertEqual(self.req("GET", "/arduino/" + f, token=tok)[0], 403, f)
        server.APP.db.x("UPDATE students SET ard=1 WHERE id=?", (sid,))
        for f in files:
            self.assertEqual(self.req("GET", "/arduino/" + f, token=tok)[0], 200, f)
        server.APP.db.x("UPDATE students SET ard=0 WHERE id=?", (sid,))
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", "/arduino")
        r = c.getresponse(); r.read(); c.close()
        self.assertEqual((r.status, r.getheader("Location")), (302, "/arduino/"))
        self.assertEqual(self.req("GET", "/arduino/../server.py", raw_path=True)[0], 404)
        self.assertEqual(self.req("GET", "/api/status"), (200, {"compiler": False, "boards": []}))
        self.assertIn(self.req("POST", "/api/compile", {"code": "void setup(){}", "board": "uno"})[0], (401, 404))   # чужой код не собираем

    def test_task_texts_load_by_number_and_need_login(self):
        self.assertEqual(self.req("GET", "/api/html?n=5")[0], 401)
        tok = self.login("Номеров Нил")
        pid = self.pupil_code(tok, "b:5")
        st, d = self.req("GET", "/api/html?n=5", token=tok)
        self.assertEqual((st, d["html"][pid]), (200, "<p>Пять</p>"))
        self.assertNotIn(self.pupil_code(tok, "b:27"), d["html"])          # только задания этого номера
        st, d = self.req("GET", "/api/html?ids=" + pid + ",nope", token=tok)
        self.assertEqual(d["html"], {pid: "<p>Пять</p>"})
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", "/api/html?n=5", headers={"X-Token": tok})
        r = c.getresponse(); r.read(); c.close()
        self.assertIsNone(r.getheader("ETag"))
        self.assertEqual(r.getheader("Cache-Control"), "private, no-store")
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", "/api/html?n=5", headers={"X-Token": tok, "If-None-Match": '"old-bank"'})
        r = c.getresponse(); r.read()
        self.assertEqual(r.status, 200)                 # старый ETag не обходит проверку доступа и квоты
        c.close()

    def test_bank_has_no_answers(self):
        tok = self.login()
        body = self.public_bank(tok)
        self.assertIn("Пять", body)
        self.assertNotIn('"ans"', body)
        self.assertNotIn("решение", body)

    # ------------------------------------------------------------ попытки
    def test_attempts_counted_on_server(self):
        tok = self.login("Попытков Пётр")
        self.req("POST", "/api/open", {"task": self.pupil_code(tok, "b:5")}, tok)
        st, d = self.check(tok, self.pupil_code(tok, "b:5"), answer="1")
        self.assertEqual((d["correct"], d["final"]), (False, False))
        self.assertNotIn("answer", d)
        st, d = self.check(tok, self.pupil_code(tok, "b:5"), answer="2")      # вторая неверная — итог, ответ показан
        self.assertTrue(d["final"])
        self.assertEqual(d["answer"], "12")
        st, d = self.check(tok, self.pupil_code(tok, "b:5"), answer="12")     # подобрать ответ дальше нельзя
        self.assertFalse(d["correct"])

    def test_second_try_and_solution(self):
        tok = self.login("Второй Попыткин")
        self.req("POST", "/api/open", {"task": self.pupil_code(tok, "b:5")}, tok)
        self.check(tok, self.pupil_code(tok, "b:5"), answer="5")
        st, d = self.check(tok, self.pupil_code(tok, "b:5"), answer="12")
        self.assertEqual((d["correct"], d["score"]), (True, 0.5))
        self.assertIn("решение", d["sol"])

    def test_reopen_after_wrong_keeps_tries(self):
        # ушёл к другому заданию подборки или перезагрузил — попытка не сгорает, но и новых не появляется
        tok = self.login("Хитров Хитрец")
        self.req("POST", "/api/open", {"task": self.pupil_code(tok, "b:6")}, tok)
        self.check(tok, self.pupil_code(tok, "b:6"), answer="1")
        st, d = self.req("POST", "/api/open", {"task": self.pupil_code(tok, "b:6")}, tok)
        self.assertEqual(d["tries"], {self.pupil_code(tok, "b:6"): 1})
        self.assertIsNone(server.APP.db.q("""SELECT 1 FROM attempts a JOIN students s ON s.id=a.student_id
                                             WHERE a.task_id='b:6' AND s.name='Хитров Хитрец'""", one=True))
        st, d = self.check(tok, self.pupil_code(tok, "b:6"), answer="7")            # верно со второй попытки — половина
        self.assertEqual((d["correct"], d["score"]), (True, 0.5))

    def test_skip_without_answer_is_free(self):
        tok = self.login("Пропусков Павел")
        self.req("POST", "/api/open", {"task": self.pupil_code(tok, "b:6")}, tok)
        st, d = self.check(tok, self.pupil_code(tok, "b:6"), abandoned=True)
        self.assertTrue(d.get("skipped"))
        n = server.APP.db.q("SELECT COUNT(*) c FROM attempts a JOIN students s ON s.id=a.student_id "
                            "WHERE s.name='Пропусков Павел'", one=True)["c"]
        self.assertEqual(n, 0)

    # ------------------------------------------------------------ показ ответа
    def test_think_time_hides_answer(self):
        server.THINK_SEC_DEFAULT = 60
        tok = self.login("Торопыгин Тимур")
        self.req("POST", "/api/open", {"task": self.pupil_code(tok, "b:5")}, tok)
        st, d = self.check(tok, self.pupil_code(tok, "b:5"), gave_up=True)
        self.assertNotIn("answer", d)
        self.assertEqual(d["hidden"]["why"], "think")
        st, d = self.req("POST", "/api/reveal", {"task": self.pupil_code(tok, "b:5")}, tok)
        self.assertIn("hidden", d)
        server.OPENED.get(server.APP.db.q("SELECT id FROM students WHERE name='Торопыгин Тимур'", one=True)["id"],
                          "b:5")["ts"] -= 61                   # прошла минута
        st, d = self.req("POST", "/api/reveal", {"task": self.pupil_code(tok, "b:5")}, tok)
        self.assertEqual(d["answer"], "12")

    def test_reveal_limit_per_hour(self):
        tok = self.login("Выкачкин Вадим")
        got = 0
        for i in range(server.REVEAL_PER_HOUR + 3):
            tid = self.pupil_code(tok, ("b:5", "b:6")[i % 2])
            self.req("POST", "/api/open", {"task": tid}, tok)
            st, d = self.check(tok, tid, gave_up=True)
            if "answer" in d:
                got += 1
            else:
                self.assertEqual(d["hidden"]["why"], "limit")
        self.assertEqual(got, server.REVEAL_PER_HOUR)
        st, d = self.req("GET", "/api/admin/students")
        self.assertEqual(st, 401)                               # без входа учителя — нельзя

    # ------------------------------------------------------------ частичный балл
    def test_partial_credit_27(self):
        self.assertEqual(server.answer_credit(27, "10 20", "10 20"), 1.0)
        self.assertEqual(server.answer_credit(27, "10 20", "10 21"), 0.5)
        self.assertEqual(server.answer_credit(27, "10 20", "10", ["", "20"]), 0.5)
        self.assertEqual(server.answer_credit(27, "10 20", "1 2"), 0.0)
        self.assertEqual(server.answer_credit(17, "10 20", "10 21"), 0.0)   # №17 — только целиком
        self.assertEqual(server.answer_credit(26, "1 2 3 4", "1 2 9 9"), 0.5)
        tok = self.login("Половинкин Олег")
        self.req("POST", "/api/open", {"task": self.pupil_code(tok, "b:27")}, tok)
        st, d = self.check(tok, self.pupil_code(tok, "b:27"), answer="10 99")
        self.assertTrue(d["half"])

    # ------------------------------------------------------------ история
    def test_history_rebuilds_progress(self):
        tok = self.login("Историков Илья")
        self.req("POST", "/api/open", {"task": self.pupil_code(tok, "b:g")}, tok)
        self.check(tok, self.pupil_code(tok, "b:g19"), answer="3", rk="19|")
        st, d = self.req("GET", "/api/history", token=tok)
        self.assertEqual(st, 200)
        row = d["h"][-1]
        pid = lambda real: self.pupil_code(tok, real)
        self.assertEqual((row[0], row[2], row[5], row[7]), (pid("b:g19"), 1.0, "19|", pid("b:g")))

    def test_prefs_and_forecast(self):
        tok = self.login("Настроек Нил")
        st, d = self.req("POST", "/api/progress", {"forecast": 55, "prefs": {"fav": [self.pupil_code(tok, "b:5")], "goal": 15}}, tok)
        self.assertEqual(st, 200)
        st, d = self.req("GET", "/api/me", token=tok)
        self.assertEqual(d["prefs"]["fav"], [self.pupil_code(tok, "b:5")])
        self.assertEqual(d["fc"][-1]["s"], 55)
        self.assertIn("think", d["rules"])

    # ------------------------------------------------------------ вариант ЕГЭ
    def test_exam(self):
        tok = self.login("Экзаменов Эдуард")
        st, e = self.req("POST", "/api/exam/start", {}, tok)
        self.assertEqual(st, 200)
        answers = [{"task": self.pupil_code(tok, "b:5"), "answer": "12"}, {"task": self.pupil_code(tok, "b:6"), "answer": ""},
                   {"task": self.pupil_code(tok, "b:27"), "answer": "10 21"}, {"task": self.pupil_code(tok, "b:5"), "answer": "12"}]   # дубль не считается
        st, r = self.req("POST", "/api/exam/finish", {"exam_id": e["exam_id"], "answers": answers}, tok)
        self.assertEqual(st, 200, r)
        self.assertEqual(r["primary"], 2)                 # 1 за №5 + 1 из 2 за №27
        self.assertEqual(r["test"], server.EGE_SCALE[2])
        self.assertFalse(r["shown"])                      # решали меньше 20 минут — ответы не раскрываем
        self.assertTrue(all("answer" not in x for x in r["results"]))
        self.assertTrue(any(x["blank"] for x in r["results"]))
        logged = [x["n"] for x in server.APP.db.q("SELECT n FROM attempts WHERE exam=?", (e["exam_id"],))]
        self.assertEqual(sorted(logged), [5, 27])          # нетронутое №6 — не ошибка, в журнал не попало
        st, r2 = self.req("POST", "/api/exam/finish", {"exam_id": e["exam_id"], "answers": []}, tok)
        self.assertEqual(r2["primary"], 2)                # повторная отправка не пересчитывает
        for _ in range(server.EXAM_PER_DAY - 1):
            self.req("POST", "/api/exam/start", {}, tok)
        st, d = self.req("POST", "/api/exam/start", {}, tok)
        self.assertEqual(st, 429)

    def test_teacher_sees_exams(self):
        tok = self.login("Вариантова Валерия")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        since = time.time() - 1
        st, e = self.req("POST", "/api/exam/start", {}, tok)
        self.req("POST", "/api/exam/finish", {"exam_id": e["exam_id"], "answers": [
            {"task": self.pupil_code(tok, "b:5"), "answer": "12"}, {"task": self.pupil_code(tok, "b:6"), "answer": "1"}]}, tok)
        d = self.admin("GET", f"/api/admin/student?id={sid}")[1]
        x = d["exams"][0]
        self.assertEqual((x["id"], x["full"], x["primary_score"]), (e["exam_id"], 1, 1))
        r = self.admin("GET", f"/api/admin/exam?id={e['exam_id']}")[1]
        row = {q["task"]: q for q in r["rows"]}
        self.assertEqual((row["b:5"]["mine"], row["b:5"]["answer"], row["b:6"]["mine"], row["b:6"]["answer"]), ("12", "12", "1", "7"))
        ev = [x for x in self.admin("GET", f"/api/admin/feed?since={since}")[1]["events"] if x["kind"] == "exam"]
        self.assertEqual(ev[0]["exam"], e["exam_id"])
        cid = self.admin("POST", "/api/admin/class/save", {"name": "11Вар"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [sid]})
        j = self.admin("GET", f"/api/admin/class/journal?class_id={cid}")[1]
        self.assertEqual((j["students"][0]["exam"]["last_id"], j["students"][0]["exam"]["count"]), (e["exam_id"], 1))
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_admin_badge(self):
        tok = self.login("Malevin Dmitry")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        self.assertNotIn(sid, self.req("GET", "/api/me", token=tok)[1]["admins"])     # новым — только через панель
        self.assertEqual(self.admin("POST", "/api/admin/student/role", {"id": sid, "admin": True})[0], 200)
        self.assertIn(sid, self.req("GET", "/api/me", token=tok)[1]["admins"])
        self.assertEqual(self.admin("GET", f"/api/admin/student?id={sid}")[1]["student"]["role"], "admin")
        self.admin("POST", "/api/admin/student/role", {"id": sid, "admin": False})
        self.assertNotIn(sid, self.req("GET", "/api/me", token=tok)[1]["admins"])

    def test_exam_history(self):
        tok = self.login("Вариантов Виктор")
        st, e = self.req("POST", "/api/exam/start", {}, tok)
        self.req("POST", "/api/exam/finish", {"exam_id": e["exam_id"], "answers": [
            {"task": self.pupil_code(tok, "b:5"), "answer": "12"}, {"task": self.pupil_code(tok, "b:6"), "answer": "1"}]}, tok)
        lst = self.req("GET", "/api/exams", token=tok)[1]["exams"]
        self.assertEqual((len(lst), lst[0]["id"], lst[0]["primary"], lst[0]["full"]), (1, e["exam_id"], 1, 1))
        v = self.req("GET", f"/api/exam/view?id={e['exam_id']}", token=tok)[1]
        mine = {self.real_for_token(tok, x["task"]): x["mine"] for x in v["results"]}
        self.assertEqual((mine["b:5"], mine["b:6"]), ("12", "1"))
        self.assertTrue(all("answer" not in x for x in v["results"]))         # меньше 20 минут — правильные скрыты
        other = self.login("Чужаков Чен")
        self.assertEqual(self.req("GET", f"/api/exam/view?id={e['exam_id']}", token=other)[0], 404)   # чужой вариант не открыть

    def test_exam_cannot_leak_foreign_or_strict_answers(self):
        tok = self.login("Взломов Вадим")
        me = self.req("GET", "/api/me", token=tok)[1]["sid"]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "9Взл"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [me]})
        self.admin("POST", "/api/admin/assignment/save", {"class_id": cid, "title": "Сам", "kind": "self", "tasks": ["b:5"]})
        st, e = self.req("POST", "/api/exam/start", {}, tok)
        issued = {self.real_for_token(tok, x["id"]) for x in e["items"]}
        self.assertNotIn("b:5", issued)                        # задание идущей самостоятельной в вариант не попадёт
        self.assertIn("b:6", issued)
        server.APP.db.x("UPDATE exams SET started=? WHERE id=?", (time.time() - 3600, e["exam_id"]))   # «сидел» час
        st, r = self.req("POST", "/api/exam/finish", {"exam_id": e["exam_id"], "answers": [
            {"task": self.pupil_code(tok, "b:5"), "answer": "1"}, {"task": self.pupil_code(tok, "b:6"), "answer": "1"}]}, tok)
        self.assertTrue(r["shown"])
        got = {self.real_for_token(tok, x["task"]): x.get("answer") for x in r["results"]}
        self.assertNotIn("b:5", got)                           # подставленное задание — ни балла, ни ответа
        self.assertEqual(got["b:6"], "7")
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def test_check_bruteforce_limited(self):
        tok = self.login("Переборов Пётр")
        pid = self.pupil_code(tok, "b:6")
        codes = []
        for guess in range(1, 12):
            if guess % 2:
                self.req("POST", "/api/open", {"task": pid}, tok)
            codes.append(self.check(tok, pid, answer=str(100 + guess))[0])
        self.assertEqual(codes[:server.CHECKS_PER_TASK_DAY], [200] * server.CHECKS_PER_TASK_DAY)
        self.assertEqual(set(codes[server.CHECKS_PER_TASK_DAY:]), {429})   # перебором ответ не подобрать

    # ------------------------------------------------------------ прочее
    def test_kompege_escaped_newlines(self):
        # в КомпЕГЭ перенос строки в ответе бывает записан двумя символами «\\n»
        ans = server.clean_ans("597 432\\n408 352")
        self.assertEqual(ans, "597 432\n408 352")
        self.assertEqual(server.shape_of(ans, 27), {"type": "grid", "rows": 2, "cols": 2})
        self.assertEqual(server.answer_credit(27, ans, "597 432\n408 352", ["597", "432", "408", "352"]), 1.0)
        self.assertEqual(server.answer_credit(27, "597 432\\n408 352", "597 432 408 352"), 1.0)   # и без очистки
        self.assertEqual(server.shape_of("1 2\n3 4\n5 6", 25), {"type": "grid", "rows": 10, "cols": 2})
        self.assertEqual(server.shape_of("100\n200\n300", 25), {"type": "grid", "rows": 10, "cols": 2})   # №25 — всегда 10 × 2

    def test_legal_consent(self):
        # без галочек не зарегистрироваться; при регистрации согласие записывается
        st, d = self.req("POST", "/api/login", {"mode": "register", "code": "1234", "name": "Согласнов Семён", "new_password": "secret1"})
        self.assertEqual(st, 400)
        tok = self.login("Согласнов Семён")
        me = self.req("GET", "/api/me", token=tok)[1]
        self.assertFalse(me["consent_needed"])
        sid = me["sid"]
        st, c = self.admin("GET", f"/api/admin/student?id={sid}")
        self.assertEqual((c["student"]["consent_ver"], c["student"]["consent_ok"]), (server.LEGAL_VERSION, True))
        # уже зарегистрированный до документов — подтверждает при входе
        server.APP.db.x("UPDATE students SET consent_ver=NULL WHERE id=?", (sid,))
        self.assertTrue(self.req("GET", "/api/me", token=tok)[1]["consent_needed"])
        self.assertEqual(self.req("POST", "/api/consent", {}, tok)[0], 400)
        self.assertEqual(self.req("POST", "/api/consent", {"accept": True}, tok)[0], 200)
        self.assertFalse(self.req("GET", "/api/me", token=tok)[1]["consent_needed"])
        for page in ("terms.html", "privacy.html", "consent.html", "legal.css"):
            repo = Path(__file__).resolve().parent.parent
            target = server.site_asset(page)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(repo / ("min/" + page if page in server.MIN_FILES else page), target)
            c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
            c.request("GET", "/" + page)
            r = c.getresponse()
            self.assertEqual(r.status, 200, page)
            r.read(); c.close()
        # учитель тоже принимает документы
        db = server.APP.db
        db.x("UPDATE teachers SET consent_ver=NULL")
        self.assertTrue(self.admin("GET", "/api/admin/me")[1]["consent_needed"])
        self.assertEqual(self.admin("POST", "/api/admin/consent", {})[0], 400)
        self.assertEqual(self.admin("POST", "/api/admin/consent", {"accept": True})[0], 200)
        self.assertFalse(self.admin("GET", "/api/admin/me")[1]["consent_needed"])
        # удаление ученика стирает все его данные
        self.req("POST", "/api/support", {"text": "удалите меня", "kind": "other"}, tok)
        db.x("INSERT INTO awards(student_id, kind, week, info) VALUES(?, 'x', 'w', 1)", (sid,))
        db.x("INSERT INTO xp_adjust(student_id, ts, delta, reason) VALUES(?, 1, 5, 'x')", (sid,))
        self.assertEqual(self.admin("POST", "/api/admin/student/delete", {"id": sid})[0], 200)
        for table in ("students", "support", "awards", "xp_adjust", "attempts", "leagues", "assignments"):
            col = "id" if table == "students" else "student_id"
            self.assertIsNone(db.q(f"SELECT 1 FROM {table} WHERE {col}=?", (sid,), one=True), table)

    def test_fire_freezes_and_restore(self):
        db = server.APP.db
        tok = self.login("Морозов Матвей")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        # купить нельзя без опыта; с опытом — не больше FREEZE_MAX, опыт списывается
        self.assertEqual(self.req("POST", "/api/freeze/buy", {}, tok)[0], 400)
        db.x("INSERT INTO xp_adjust(student_id, ts, delta, reason) VALUES(?,?,?, 'duel:1')", (sid, time.time() - 30 * 86400, 2600))
        xp0 = server.game_summary(db, sid)["xp"]
        for _ in range(server.FREEZE_MAX):
            self.assertEqual(self.req("POST", "/api/freeze/buy", {}, tok)[0], 200)
        st, d = self.req("POST", "/api/freeze/buy", {}, tok)
        self.assertEqual(st, 409)
        g = server.game_summary(db, sid)
        self.assertEqual((g["freezes"], g["xp"]), (server.FREEZE_MAX, xp0 - server.FREEZE_MAX * server.FREEZE_PRICE))
        # огонёк два дня назад и три дня назад, вчера пропуск — заморозка закрывает вчера сама
        today = datetime.datetime.now().date()
        ids = [t["id"] for t in BANK["tasks"]]
        k = 0
        for back in (3, 2):
            day = today - datetime.timedelta(days=back)
            noon = time.mktime(day.timetuple()) + 12 * 3600
            for j in range(3):
                db.x("INSERT INTO attempts(student_id, ts, task_id, n, score) VALUES(?,?,?,5,1)", (sid, noon + j, ids[k % len(ids)] + f"#{k}"))
                k += 1
        g = server.game_summary(db, sid)
        # заморозка сохраняет огонёк, но не прибавляет: было 2 — осталось 2 (а не 3)
        self.assertEqual((g["fire"], g["froze"], g["freezes"]), (2, 1, server.FREEZE_MAX - 1))
        self.assertEqual(g["cover"][(today - datetime.timedelta(days=1)).isoformat()], "freeze")
        self.assertEqual(server.game_summary(db, sid)["froze"], 0)      # второй раз не тратится
        dawn = time.mktime(today.timetuple()) + 1                      # начало сегодняшнего дня — всегда уже в прошлом
        for j in range(3):                                             # сегодня решил — огонёк +1 за сегодня
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score) VALUES(?,?,?,5,1)", (sid, dawn + j, ids[k % len(ids)] + f"#{k}"))
            k += 1
        self.assertEqual(server.game_summary(db, sid)["fire"], 3)
        # восстановление учителем через замороженный день: замороженный день не считается, восстановленные — считаются
        st, d = self.admin("POST", "/api/admin/student/fire", {"id": sid, "days": 5})
        self.assertEqual((st, d["fire"], d["added"]), (200, 5, 2))
        # учитель восстанавливает огонёк ученику без истории
        tok2 = self.login("Огоньков Олег")
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        st, d = self.admin("POST", "/api/admin/student/fire", {"id": sid2, "days": 5})
        self.assertEqual((st, d["fire"], d["added"]), (200, 5, 5))
        self.assertEqual(server.game_summary(db, sid2)["fire"], 5)
        self.assertEqual(self.admin("POST", "/api/admin/student/fire", {"id": sid2, "days": 3})[1]["added"], 0)

    def test_notices(self):
        db = server.APP.db
        tok = self.login("Уведомлялкин Ульян")
        me = self.req("GET", "/api/me", token=tok)[1]
        sid = me["sid"]
        tok2 = self.login("Дарителев Денис")
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        now = time.time()
        db.x("INSERT INTO gifts(student_id, gift, ts, from_sid, note) VALUES(?, 'teddy', ?, ?, 'Привет!')", (sid, now - 30, sid2))
        db.x("INSERT INTO gifts(student_id, gift, ts, from_sid) VALUES(?, 'cookie', ?, ?)", (sid, now - 20, sid))      # купил себе — не уведомление
        db.x("INSERT INTO coins(student_id, ts, delta, reason, note, seen) VALUES(?,?,?, 'grant', 'за олимпиаду', 0)", (sid, now - 10, 30))
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'gift')", (sid, now - 5, -10))                   # своя покупка — нет
        pid = db.x("INSERT INTO support(student_id, ts, kind, text) VALUES(?,?, 'bug', 'Не грузится')", (sid, now - 100))
        db.x("INSERT INTO support_msgs(support_id, ts, who, text) VALUES(?,?, 'teacher', 'Починили')", (pid, now - 1))
        st, d = self.req("GET", "/api/notices", token=tok)
        self.assertEqual(st, 200, d)
        self.assertEqual([x["k"] for x in d["items"]][:3], ["support", "coins", "gift"])
        self.assertEqual(d["items"][2]["note"], "Привет!")
        self.assertEqual(sum(1 for x in d["items"] if x["k"] == "gift"), 1)
        self.assertEqual(d["read"], 0)
        self.assertEqual(self.req("POST", "/api/notices/read", {}, tok)[0], 200)
        self.assertGreater(self.req("GET", "/api/notices", token=tok)[1]["read"], now - 5)
        self.assertEqual(self.req("GET", "/api/notices")[0], 401)
        # чужие уведомления не видны
        self.assertFalse(any(x.get("note") == "Привет!" for x in self.req("GET", "/api/notices", token=tok2)[1]["items"]))

    def test_profile_look(self):
        db = server.APP.db
        tok = self.login("Оформлялкин Остап")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        tok2 = self.login("Соседов Семён")
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        prof = self.req("GET", "/api/profile", token=tok)[1]
        bn = {b["k"]: b for b in prof["banners"]}
        self.assertTrue(bn["sky"]["open"])
        self.assertFalse(bn["galaxy"]["open"])                         # 12-й уровень — пока закрыт
        self.assertEqual(prof["look"], {"banner": None, "ava": None, "show": []})
        self.assertIsNone(self.req("GET", f"/api/profile?sid={sid}", token=tok2)[1]["banners"])   # чужим — не нужно
        now = time.time()
        g1 = db.x("INSERT INTO gifts(student_id, gift, ts) VALUES(?, 'teddy', ?)", (sid, now))
        g2 = db.x("INSERT INTO gifts(student_id, gift, ts) VALUES(?, 'cookie', ?)", (sid, now))
        alien = db.x("INSERT INTO gifts(student_id, gift, ts) VALUES(?, 'rocket', ?)", (sid2, now))
        self.assertEqual(self.req("POST", "/api/profile/look", {"banner": "galaxy"}, tok)[0], 400)
        self.assertEqual(self.req("POST", "/api/profile/look", {"ava": alien}, tok)[0], 400)
        self.assertEqual(self.req("POST", "/api/profile/look", {"show": [g1, g2, g1, g2, 1, 2]}, tok)[0], 400)
        st, r = self.req("POST", "/api/profile/look", {"banner": "sunset", "ava": g1, "show": [g2, g1]}, tok)
        self.assertEqual(st, 200, r)
        self.assertEqual(r["look"], {"banner": "sunset", "ava": g1, "show": [g2, g1]})
        other = self.req("GET", f"/api/profile?sid={sid}", token=tok2)[1]
        self.assertEqual(other["look"]["banner"], "sunset")
        lb = self.req("GET", "/api/leaderboard", token=tok2)[1]
        row = next((x for t in lb.values() if isinstance(t, dict) for x in t.get("rows", []) if x.get("sid") == sid), None)
        if row:
            self.assertEqual(row["ava"]["i"], server.GIFT_BY["teddy"][1])
        # подарок продан — из аватарки и витрины выпадает сам
        db.x("UPDATE gifts SET sold=? WHERE id=?", (now, g1))
        self.assertEqual(server.look_of(db, sid), {"banner": "sunset", "ava": None, "show": [g2]})

    def test_gift_note(self):
        db = server.APP.db
        tok = self.login("Записков Захар")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        tok2 = self.login("Открывайкин Олег")
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time() - 600, 3000))
        msg = "С днём   рождения!  " + "!" * 200
        st, r = self.req("POST", "/api/gifts/buy", {"gift": "cookie", "to": sid2, "note": msg}, tok)
        self.assertEqual(st, 200, r)
        new = self.req("GET", "/api/me", token=tok2)[1]["gifts_new"]
        note = new[0]["note"]
        self.assertTrue(note.startswith("С днём рождения!"))           # пробелы схлопнуты
        self.assertEqual(len(note), server.GIFT_NOTE_MAX)
        # себе — без сообщения; в профиле получателя чужим сообщение не видно
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": "cookie", "note": "себе"}, tok)[0], 200)
        self.assertIsNone(db.q("SELECT note FROM gifts WHERE student_id=? ORDER BY id DESC LIMIT 1", (sid,), one=True)["note"])
        gid = new[0]["id"]
        st, prof = self.req("GET", f"/api/profile?sid={sid2}", token=tok)
        if st == 200:
            self.assertTrue(all("note" not in g for g in prof.get("gift_list", [])))
        # перепродали на рынке — новый владелец сообщения не видит
        row = db.q("SELECT * FROM gifts WHERE id=?", (gid,), one=True)
        db.x("UPDATE gifts SET listed=10, listed_ts=? WHERE id=?", (time.time(), gid))
        row = db.q("SELECT * FROM gifts WHERE id=?", (gid,), one=True)
        db.x("INSERT INTO coins(student_id,ts,delta,reason,gift_id) VALUES(?,?,-10,'bid',?)", (sid, time.time(), gid))
        server.auc_deal(db, row, sid, 10, time.time(), server.econ(db))
        self.assertIsNone(db.q("SELECT note FROM gifts WHERE id=?", (gid,), one=True)["note"])

    def test_coins_and_gifts(self):
        db = server.APP.db
        tok = self.login("Монеткин Михаил")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        tok2 = self.login("Подарков Пётр")
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        # монеты: 1 за каждые COIN_XP опыта; покупка заморозки монет не отнимает
        db.x("INSERT INTO xp_adjust(student_id, ts, delta, reason) VALUES(?,?,?, 'duel:1')", (sid, time.time() - 86400, 1000))
        st, d = self.req("GET", "/api/gifts", token=tok)
        self.assertEqual(d["coins"], 1000 // server.COIN_XP)
        self.assertIn(sid2, [m["sid"] for m in d["mates"]])
        self.assertEqual(self.req("POST", "/api/freeze/buy", {}, tok)[0], 200)
        self.assertEqual(self.req("GET", "/api/gifts", token=tok)[1]["coins"], 1000 // server.COIN_XP)
        # купить подарок однокласснику: монеты списаны, у него — подарок у ника и уведомление
        price = next(c["price"] for c in self.req("GET", "/api/gifts", token=tok)[1]["catalog"] if c["id"] == "teddy")   # со спросом
        st, r = self.req("POST", "/api/gifts/buy", {"gift": "teddy", "to": sid2}, tok)
        self.assertEqual(st, 200, r)
        self.assertEqual(r["game"]["coins"], 1000 // server.COIN_XP - price)
        me2 = self.req("GET", "/api/me", token=tok2)[1]
        self.assertEqual([(g["gift"], g["from"]) for g in me2["gifts_new"]], [("teddy", "Монеткин М.")])
        self.req("POST", "/api/gifts/seen", {"ids": [g["id"] for g in me2["gifts_new"]]}, tok2)
        self.assertEqual(self.req("GET", "/api/me", token=tok2)[1]["gifts_new"], [])
        self.assertEqual(server.gift_icons(db, sid2), [{"i": "🧸", "t": "Подарок: Мишка · Редкий", "n": 0}])
        # не хватает монет, нет такого подарка, чужой ученик
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": "dragon"}, tok)[0], 400)
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": "nope"}, tok)[0], 400)
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": "cookie", "to": 999999}, tok)[0], 404)
        # у второго монет нет — купить нельзя
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": "cookie"}, tok2)[0], 400)
        # учитель: монеты и случайный подарок всем; один подарок ученику с подписью (банку хватит при любом числе учеников)
        need = 50 * db.q("SELECT COUNT(*) c FROM students", one=True)["c"] - server.bank_balance(db)
        if need > 0:
            db.x("INSERT INTO bank(ts, delta, reason, note) VALUES(?, ?, 'mint', 'тест')", (time.time(), need))
        st, r = self.admin("POST", "/api/admin/gifts/give", {"all": True, "gift": "random", "coins": 50})
        self.assertEqual(st, 200, r)
        self.assertGreaterEqual(r["count"], 2)
        self.assertEqual(self.req("GET", "/api/gifts", token=tok2)[1]["coins"], 50)
        st, r = self.admin("POST", "/api/admin/gifts/give", {"student_id": sid2, "gift": "rocket", "note": "За №27!"})
        self.assertEqual((st, r["count"]), (200, 1))
        mine = self.req("GET", "/api/gifts", token=tok2)[1]["mine"]
        self.assertEqual((mine[0]["gift"], mine[0]["from"], mine[0]["note"]), ("rocket", "учитель", "За №27!"))
        self.assertEqual(len(mine), 3)
        self.assertEqual(self.admin("POST", "/api/admin/gifts/give", {"student_id": sid2})[0], 400)          # ни подарка, ни монет
        self.assertEqual(self.admin("POST", "/api/admin/gifts/give", {"student_id": sid2, "coins": 5000})[0], 400)
        self.assertEqual(self.admin("GET", "/api/admin/gifts")[1]["recent"][0]["t"], "Ракета")
        # подарки видны у ника в рейтинге
        # Этот тест проверяет значок, а не место в top-N: другие сценарии оставляют
        # учеников с опытом в общей fixture и могут вытеснить получателя из top-N.
        with mock.patch.object(server, 'LEAGUE_SHOW', db.q('SELECT COUNT(*) AS n FROM students', one=True)['n']):
            rows = self.req("GET", "/api/leaderboard", token=tok)[1]["boards"]["league"]["top"]
        self.assertIn("🧸", [g["i"] for g in next(r for r in rows if r["sid"] == sid2)["gifts"]])
        # «случайный подарок» — выпадает подарок из каталога за GIFT_BOX_PRICE
        have = self.req("GET", "/api/gifts", token=tok)[1]["coins"]
        st, r = self.req("POST", "/api/gifts/buy", {"gift": "box"}, tok)
        self.assertEqual(st, 200, r)
        self.assertIn(r["got"], server.GIFT_BY)
        self.assertEqual(r["game"]["coins"], have - server.GIFT_BOX_PRICE)
        # улучшение: подарок становится уникальным — номер, фон, узор, эффект с редкостью; второй раз нельзя
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid2, time.time(), 500))
        teddy = next(g for g in self.req("GET", "/api/gifts", token=tok2)[1]["mine"] if g["gift"] == "teddy")
        self.assertIsNone(teddy["uniq"])
        self.assertEqual(teddy["rar"]["t"], "Редкий")                                                   # шанс в 🎲 ~3%
        have2 = self.req("GET", "/api/gifts", token=tok2)[1]["coins"]
        st, r = self.req("POST", "/api/gifts/upgrade", {"id": teddy["id"]}, tok2)
        self.assertEqual(st, 200, r)
        self.assertEqual(r["game"]["coins"], have2 - teddy["up"])                                       # улучшение — по цене на карточке
        u = r["gift"]["uniq"]
        self.assertEqual(u["n"], 1)
        self.assertIn(u["rar"]["t"], ["Редкий", "Эпический", "Легендарный", "Мифический"])
        raw = json.loads(db.q("SELECT uniq FROM gifts WHERE id=?", (teddy["id"],), one=True)["uniq"])
        prod = 1                                                                                       # точный шанс: проценты на экране округлены
        for key, xs, w in (("bg", server.UNIQ_BG, 4), ("sym", server.UNIQ_SYM, 3), ("fx", server.UNIQ_FX, 2), ("pose", server.UNIQ_POSE, 2)):
            prod *= next(x[w] for x in xs if x[0] == raw[key]) / sum(x[w] for x in xs)
        self.assertEqual(u["rar"]["one_in"], round(1 / prod))                                          # 1 из N = фон × узор × эффект × поза
        self.assertEqual([x["k"] for x in u["props"]], ["Фон", "Узор", "Эффект", "Поза"])
        self.assertTrue(all(0 < x["p"] <= 100 for x in u["props"]))
        self.assertEqual(self.req("POST", "/api/gifts/upgrade", {"id": teddy["id"]}, tok2)[0], 409)
        self.assertEqual([server.gift_rarity(k)["t"] for k in ("cookie", "tulip", "teddy", "dino", "dragon")],
                         ["Обычный", "Необычный", "Редкий", "Эпический", "Легендарный"])
        self.assertEqual(self.req("POST", "/api/gifts/upgrade", {"id": teddy["id"]}, tok)[0], 404)       # чужой подарок
        self.assertTrue(server.gift_icons(db, sid2)[0]["u"])                                            # уникальный — первым у ника
        # учитель дарит сразу уникальные: номера идут подряд, сочетания свойств не повторяются
        self.admin("POST", "/api/admin/gifts/give", {"all": True, "gift": "teddy", "unique": True})
        combos = [json.loads(r["uniq"]) for r in db.q("SELECT uniq FROM gifts WHERE gift='teddy' AND uniq IS NOT NULL")]
        self.assertEqual(sorted(c["n"] for c in combos), list(range(1, len(combos) + 1)))
        self.assertEqual(len({(c["bg"], c["sym"], c["fx"], c.get("pose", "stand")) for c in combos}), len(combos))   # с позой — как в gift_uniq

    def test_gift_catalog_and_rarity(self):
        # 70 подарков: ключи и значки не повторяются и не путаются с наградами профиля
        self.assertEqual(len(server.GIFTS), 70)
        self.assertEqual(len({g[0] for g in server.GIFTS}), 70)
        self.assertEqual(len({g[1] for g in server.GIFTS}), 70)
        self.assertEqual({g[1] for g in server.GIFTS} & {a[1] for a in server.AWARDS}, {"🚀"})   # «Ракета» была раньше наград — оставлена
        tiers = {}
        for g in server.GIFTS:
            k = server.gift_rarity(g[0])["k"]
            tiers[k] = tiers.get(k, 0) + 1
        self.assertEqual(set(tiers), {"common", "uncommon", "rare", "epic", "legend"})
        self.assertTrue(all(n >= 5 for n in tiers.values()), tiers)
        # уникальные: при улучшении примерно 58 / 30 / 10 / 2 %
        import itertools
        tot = [sum(x[i] for x in xs) for xs, i in ((server.UNIQ_BG, 4), (server.UNIQ_SYM, 3), (server.UNIQ_FX, 2), (server.UNIQ_POSE, 2))]
        acc = {}
        for b, sy, f, po in itertools.product(server.UNIQ_BG, server.UNIQ_SYM, server.UNIQ_FX, server.UNIQ_POSE):
            c = b[4] / tot[0] * sy[3] / tot[1] * f[2] / tot[2] * po[2] / tot[3]
            k = server.rarity_tier(c, server.UNIQ_RARITY)[0]
            acc[k] = acc.get(k, 0) + c
        self.assertAlmostEqual(acc["myth"], 0.02, delta=0.01)
        self.assertAlmostEqual(acc["legend"], 0.10, delta=0.02)
        self.assertAlmostEqual(acc["epic"], 0.30, delta=0.03)

    def test_btc_rate_demand_site(self):
        db = server.APP.db
        # курс: много верно решающих сейчас — монета дороже (но не дороже BTC_RATE_MAX XP); прошлое не пересчитывается
        tok = self.login("Курсов Кирилл")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        db.x("INSERT INTO xp_adjust(student_id, ts, delta, reason) VALUES(?,?,?, 'duel:1')", (sid, time.time() - 7200, 1000))
        self.assertEqual(server.game_summary(db, sid)["mined"], 100)
        free, step = server.BTC_RATE_FREE, server.BTC_RATE_STEP
        try:
            server.BTC_RATE_FREE, server.BTC_RATE_STEP = 0, 1
            other = self.req("GET", "/api/me", token=self.login("Онлайнов Олег"))[1]["sid"]
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,5,1,?)",
                 (other, time.time() - 600, BANK["tasks"][0]["id"] + "#rate", 120000))       # сейчас занимается хотя бы один
            server._BTC_RATES["tick"] = 0
            k, active = server.btc_rate_now(db)
            self.assertEqual(k, min(server.BTC_RATE_MAX, server.COIN_XP + active))
            self.assertGreater(k, server.COIN_XP)
            time.sleep(0.01)
            db.x("INSERT INTO xp_adjust(student_id, ts, delta, reason) VALUES(?,?,?, 'duel:1')", (sid, time.time(), 200))
            self.assertEqual(server.game_summary(db, sid)["mined"], 100 + 200 // k)          # старые 1000 XP — по 10, новые — по k
            server.BTC_RATE_FREE = 10 ** 9
            server._BTC_RATES["tick"] = 0
            self.assertEqual(server.btc_rate_now(db)[0], server.COIN_XP)                    # народ разошёлся — курс обычный
            self.assertEqual(server.game_summary(db, sid)["mined"], 100 + 200 // k)
        finally:
            server.BTC_RATE_FREE, server.BTC_RATE_STEP = free, step
            server._BTC_RATES["tick"] = 0
        # спрос: покупают чаще других — дорожает; «случайный подарок» — 60 ₿; цены каталога выше на 10 %
        self.assertEqual((server.GIFT_BOX_PRICE, server.GIFT_BY["cookie"][3], server.GIFT_BY["dragon"][3]), (60, 11, 770))
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 2000))
        for _ in range(6):
            self.req("POST", "/api/gifts/buy", {"gift": "donut"}, tok)
        d = self.req("GET", "/api/gifts", token=tok)[1]
        donut = next(c for c in d["catalog"] if c["id"] == "donut")
        self.assertGreater(donut["demand"], 1)
        self.assertGreater(donut["price"], donut["base"])
        self.assertEqual(d["box"], 60)
        self.assertEqual([c["base"] for c in d["catalog"]], sorted(c["base"] for c in d["catalog"]))   # витрина — по цене
        # статистика всего сайта — главному учителю
        st, e = self.admin("GET", "/api/admin/econ")
        site = e["site"]
        self.assertGreaterEqual(site["gifts"]["bought"], 6)
        self.assertEqual(site["popular"][0]["t"], "Пончик") if site["popular"][0]["n"] >= 6 else None
        self.assertGreater(site["spent"], 0)
        self.assertGreaterEqual(site["coins"]["mined"], 100)

    def test_gift_economy(self):
        # инфляция, тираж уникальных, продажа (подарок сгорает), подарки за труд
        db = server.APP.db
        server._ECON.update(t=0, v=None)
        tok = self.login("Экономов Эдуард")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 5000))
        d = self.req("GET", "/api/gifts", token=tok)[1]
        self.assertEqual(d["econ"]["idx"], 1.0)
        ck = next(c for c in d["catalog"] if c["id"] == "cookie")
        self.assertEqual(ck["price"], math.ceil(11 * ck["demand"]))                               # каталог × инфляция (×1) × спрос
        # продажа обычного — за 90 % цены покупки (10 % — в банк); спрос после покупки вырос, но дороже купленного не продать;
        # второй раз — нельзя: подарок сгорел
        paid = next(c["price"] for c in d["catalog"] if c["id"] == "cat")
        self.req("POST", "/api/gifts/buy", {"gift": "cat"}, tok)
        cat = next(g for g in self.req("GET", "/api/gifts", token=tok)[1]["mine"] if g["gift"] == "cat")
        self.assertEqual(db.q("SELECT paid FROM gifts WHERE id=?", (cat["id"],), one=True)["paid"], paid)
        shop = next(c["price"] for c in self.req("GET", "/api/gifts", token=tok)[1]["catalog"] if c["id"] == "cat")
        self.assertGreaterEqual(shop, paid)
        half = min(paid - server.op_cut(paid, server.econ(db)), server.GIFT_BY["cat"][3]) * 90 // 100
        self.assertEqual((cat["sell"], cat["up"]), (half, server.gift_up_price("cat", {"idx": 1.0}, server.uniq_issued(db))))
        coins = self.req("GET", "/api/gifts", token=tok)[1]["coins"]
        st, r = self.req("POST", "/api/gifts/sell", {"id": cat["id"]}, tok)
        self.assertEqual((st, r["price"], r["game"]["coins"]), (200, half, coins + half))
        self.assertEqual(self.req("POST", "/api/gifts/sell", {"id": cat["id"]}, tok)[0], 404)
        self.assertNotIn(cat["id"], [g["id"] for g in self.req("GET", "/api/gifts", token=tok)[1]["mine"]])
        # уникальный: цена продажи — по редкости, сочетание проданного больше не выдаётся
        self.req("POST", "/api/gifts/buy", {"gift": "robot"}, tok)
        robot = next(g for g in self.req("GET", "/api/gifts", token=tok)[1]["mine"] if g["gift"] == "robot")
        st, r = self.req("POST", "/api/gifts/upgrade", {"id": robot["id"]}, tok)
        self.assertEqual(st, 200, r)
        u = r["gift"]["uniq"]
        paid = db.q("SELECT paid FROM gifts WHERE id=?", (robot["id"],), one=True)["paid"]
        e, dem = server.econ(db), server.gift_demand(db)
        basis = paid - server.op_cut(paid, e) + r["price"] - r["fee"]
        self.assertEqual(db.q("SELECT redeem_basis FROM gifts WHERE id=?", (robot["id"],), one=True)[0], basis)
        for tier, multiplier in server.SELL_UNIQ.items():
            with self.subTest(tier=tier):
                variant = {"rar": {"k": tier}}
                gross = min(paid, server.gift_price("robot", e, dem)) + math.floor(r["price"] * multiplier)
                expected = min(basis, gross, server.market_ref("robot", variant, e, dem)) * 90 // 100
                payout = server.gift_sell_price("robot", variant, e, {}, dem, paid, mv=server.market_vals(db), basis=basis, owner_upgrade=r["price"])
                self.assertEqual(payout, expected)
                if tier == u["rar"]["k"]:
                    self.assertEqual(r["gift"]["sell"], expected)
        self.req("POST", "/api/gifts/sell", {"id": robot["id"]}, tok)
        burned = json.loads(db.q("SELECT uniq FROM gifts WHERE id=?", (robot["id"],), one=True)["uniq"])
        with server._GIFT_LOCK:
            for _ in range(30):
                n = server.gift_uniq(db, "robot")
                look = lambda u: (u["bg"], u["sym"], u["fx"], u.get("pose", "stand"))   # неповторимо сочетание всех четырёх: с позой
                self.assertNotEqual(look(n), look(burned))
                self.assertGreater(n["n"], burned["n"])
        # тираж: кончился — улучшить нельзя
        cap = server.UNIQ_CAP
        try:
            server.UNIQ_CAP = server.uniq_issued(db).get("robot", 0)
            self.req("POST", "/api/gifts/buy", {"gift": "robot"}, tok)
            robot2 = next(g for g in self.req("GET", "/api/gifts", token=tok)[1]["mine"] if g["gift"] == "robot")
            self.assertIsNone(robot2["up"])
            self.assertEqual(self.req("POST", "/api/gifts/upgrade", {"id": robot2["id"]}, tok)[0], 409)
        finally:
            server.UNIQ_CAP = cap
        for gid, fee in (("cookie", 10), ("cake", 50), ("dragon", 385), ("castle", 550)):
            for idx, issued, demand in ((1, 0, 1), (3, 8, 1.4), (2.5, 99, 4)):
                with mock.patch.object(server, "up_mult", return_value=demand):
                    self.assertEqual(server.gift_up_price(gid, {"idx": idx}, {gid: issued}), fee)
            self.assertIsNone(server.gift_up_price(gid, {"idx": 1}, {gid: server.UNIQ_CAP}))
        # термостат: копят все (норма — 1 ₿) — через сутки цены выше, заработок ниже
        target = server.ECON_TARGET
        try:
            server.ECON_TARGET = 1
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score) VALUES(?,?,?,5,1)", (sid, time.time() - 60, "econ:1"))
            idx0 = server.econ(db, fresh=True)["idx"]
            self.thermo_day_passed(db)
            e = server.econ(db, fresh=True)
            self.assertEqual((e["idx"], e["earn"], e["fee"]), (round(idx0 + 0.1 * (2.5 - idx0), 2), round(1 + 0.1 * (0.5 - 1), 3), 0.2))
            c0 = self.req("GET", "/api/gifts", token=tok)[1]["catalog"][0]
            self.assertGreater(c0["price"], math.ceil(c0["base"] * c0["demand"]))
        finally:
            server.ECON_TARGET = target
            self.thermo_reset(db)
        # за труд: каждые WORK_GIFT_EVERY впервые решённых — случайный подарок, один раз за рубеж
        tok2 = self.login("Трудов Тимур")
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        ids = [t["id"] for t in BANK["tasks"]]
        base = time.time() - 7200
        for j in range(server.WORK_GIFT_EVERY):
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,5,1,90000)",
                 (sid2, base + j * 100, f"{ids[j % len(ids)]}#w{j}"))
        g = server.game_summary(db, sid2)
        self.assertEqual(g["gift_drop"], 1)
        me2 = self.req("GET", "/api/me", token=tok2)[1]
        self.assertEqual([(x["from"], x["note"]) for x in me2["gifts_new"]], [("труд", f"За труд: {server.WORK_GIFT_EVERY} решённых заданий")])
        self.assertEqual(server.game_summary(db, sid2)["gift_drop"], 0)

    def test_btc_fine_take_and_remove(self):
        db = server.APP.db
        tok = self.login("Спешкин Семён")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        ids = [t["id"] for t in BANK["tasks"]]
        # быстрее 30 секунд — минус монета (как «быстрее минуты — минус опыт»)
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time() - 600, 100))
        g0 = server.game_summary(db, sid)
        db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,5,1,?)", (sid, time.time(), ids[0] + "#f1", 9000))
        g1 = server.game_summary(db, sid)
        self.assertEqual((g1["btc_fast"], g1["coins"]), (1, g0["coins"] - 1))
        db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,5,1,?)", (sid, time.time() + 0.001, ids[1] + "#f2", 45000))
        self.assertEqual(server.game_summary(db, sid)["btc_fast"], 1)          # 45 секунд: минус опыт, но не монета
        self.assertEqual(self.req("GET", "/api/gifts", token=tok)[1]["fines"], 1)
        # учитель снимает: не больше, чем есть; ученик видит уведомление с причиной
        have = server.game_summary(db, sid)["coins"]
        st, r = self.admin("POST", "/api/admin/gifts/give", {"student_id": sid, "coins": -(have + 50), "note": "Нечестные ответы"})
        self.assertEqual((st, r["taken"]), (200, have))
        self.assertEqual(server.game_summary(db, sid)["coins"], 0)
        news = self.req("GET", "/api/me", token=tok)[1]["coin_news"]
        self.assertEqual([(c["delta"], c["note"]) for c in news], [(-have, "Нечестные ответы")])
        self.req("POST", "/api/gifts/seen", {"coin_ids": [c["id"] for c in news]}, tok)
        self.assertEqual(self.req("GET", "/api/me", token=tok)[1]["coin_news"], [])
        self.assertEqual(self.req("GET", "/api/gifts", token=tok)[1]["ledger"][0]["reason"], "take")
        self.assertEqual(self.admin("POST", "/api/admin/gifts/give", {"student_id": sid, "coins": -5, "gift": "cat"})[0], 400)
        # учитель удаляет подарок из профиля: сгорает, у ника пропадает
        self.admin("POST", "/api/admin/gifts/give", {"student_id": sid, "gift": "teddy"})
        st, d = self.admin("GET", f"/api/admin/gifts/student?id={sid}")
        gid = next(g["id"] for g in d["gifts"] if g["gift"] == "teddy")
        self.assertEqual(self.admin("POST", "/api/admin/gifts/remove", {"id": gid})[0], 200)
        self.assertNotIn(gid, [g["id"] for g in self.admin("GET", f"/api/admin/gifts/student?id={sid}")[1]["gifts"]])
        self.assertNotIn("🧸", [g["i"] for g in server.gift_icons(db, sid)])
        self.assertEqual(self.admin("POST", "/api/admin/gifts/remove", {"id": gid})[0], 404)

    def test_econ_overview_and_feed(self):
        db = server.APP.db
        tok = self.login("Журналов Жора")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        tok2 = self.login("Получаев Пётр")
        sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        db.x("INSERT INTO xp_adjust(student_id, ts, delta, reason) VALUES(?,?,?, 'duel:1')", (sid, time.time() - 3600, 10000))
        teddy_price = next(c["price"] for c in self.req("GET", "/api/gifts", token=tok)[1]["catalog"] if c["id"] == "teddy")
        self.req("POST", "/api/gifts/buy", {"gift": "teddy", "to": sid2}, tok)                       # подарок однокласснику
        self.req("POST", "/api/gifts/buy", {"gift": "cat"}, tok)
        cat = next(g for g in self.req("GET", "/api/gifts", token=tok)[1]["mine"] if g["gift"] == "cat")
        self.req("POST", "/api/gifts/upgrade", {"id": cat["id"]}, tok)
        self.req("POST", "/api/gifts/sell", {"id": cat["id"]}, tok)
        self.admin("POST", "/api/admin/gifts/give", {"student_id": sid, "coins": 30, "note": "Молодец"})
        self.admin("POST", "/api/admin/gifts/give", {"student_id": sid2, "gift": "rocket", "note": "Так держать"})
        teddy = next(g["id"] for g in self.admin("GET", f"/api/admin/gifts/student?id={sid2}")[1]["gifts"] if g["gift"] == "teddy")
        self.admin("POST", "/api/admin/gifts/remove", {"id": teddy})
        st, d = self.admin("GET", "/api/admin/econ")
        self.assertEqual(st, 200, d)
        mine = [e for e in d["feed"] if e["sid"] in (sid, sid2)]
        kinds = [e["kind"] for e in sorted(mine, key=lambda e: e["ts"])]
        for k in ("gift", "upgrade", "sell", "grant", "teacher_gift", "removed"):
            self.assertIn(k, kinds)
        buy = next(e for e in mine if e["kind"] == "gift" and e["gift"]["t"] == "Мишка")
        self.assertEqual((buy["to"], buy["delta"]), ("Получаев П.", -teddy_price))
        up = next(e for e in mine if e["kind"] == "upgrade")
        self.assertTrue(up["gift"]["uniq"]["n"] >= 1)
        self.assertGreaterEqual(d["total"]["mined"], 1000)
        self.assertGreater(d["total"]["upgrade"], 0)
        # кошелёк и история одного ученика
        st, s1 = self.admin("GET", f"/api/admin/gifts/student?id={sid}")
        w = s1["wallet"]
        self.assertEqual((w["mined"], w["grant"]), (1000, 30))
        self.assertEqual(w["balance"], w["mined"] + w["exam"] + w["task"] + w["grant"] + w["sell"] - w["gift"] - w["upgrade"] - w["take"] - w["fines"])
        self.assertTrue(all(e["sid"] == sid for e in s1["feed"]))

    def test_hard_min_time(self):
        db = server.APP.db
        tok = self.login("Торопыгин Тимофей")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        now = time.time()
        since = now - 3600                                                # правило и бонусы «вышли» час назад
        for key in ("hard_min_since", "task_btc_since"):
            self.addCleanup(db.setting, key, db.setting(key))
            db.setting(key, str(since))
        server._SINCE.clear()
        self.addCleanup(server._SINCE.clear)
        seq = iter(range(100))

        def att(tid, n, minutes, ts=None):
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms, reason) VALUES(?,?,?,?,1,?,'')",
                 (sid, ts or time.time() + next(seq) / 1000, tid, n, int(minutes * 60000)))
        att("h:24a", 24, 9)                    # №24 быстрее 10 минут — −1 XP и −1 ₿, не засчитано
        att("h:24b", 24, 11)                   # дольше 10 минут — опыт и бонус
        att("h:25", 25, 3)                     # №25 — ровно 3 минуты уже засчитываются
        att("h:26", 26, 19)                    # №26 быстрее 20 минут — штраф
        att("h:27", 27, 5, ts=since - 60)      # до выхода правила — по-старому (от минуты), задним числом не отнимаем
        g = server.game_summary(db, sid)
        whys = [x["why"] for x in g["xplog"]]
        self.assertIn("№24 — решено быстрее 10 минут", whys)
        self.assertIn("№26 — решено быстрее 20 минут", whys)
        self.assertNotIn("№27 — решено быстрее 25 минут", whys)
        self.assertEqual((g["btc_fast"], g["task_coins"]), (2, math.floor(server.TASK_BTC[24] + server.TASK_BTC[25])))
        att("h:24a", 24, 12)                   # то же задание потом вдумчиво — засчитано
        self.assertEqual(server.game_summary(db, sid)["task_coins"], math.floor(2 * server.TASK_BTC[24] + server.TASK_BTC[25]))
        # ответ сразу после открытия — в ответе сервера «быстро» и сколько минут нужно
        pid27 = self.pupil_code(tok, "b:27")
        self.req("POST", "/api/open", {"task": pid27}, tok)
        st, r = self.check(tok, pid27, answer="10 20", spent_ms=120000)          # 2 минуты на №27
        self.assertEqual((st, r["correct"], r["fast"], r["fast_min"]), (200, True, True, 25))
        self.assertEqual(self.req("GET", "/api/gifts", token=tok)[1]["hard_min"], {"24": 10, "25": 3, "26": 20, "27": 25})
        for spent_ms, expected in ((179999, True), (180000, False), (180001, False)):
            with self.subTest(spent_ms=spent_ms):
                self.assertEqual(server.too_fast({"n": 25, "ts": now, "spent_ms": spent_ms}, since), expected)

    def test_rank_score(self):
        # очки рейтинга: (XP + ₿) / 2 × доля заданий без ошибок
        self.assertEqual(server.rank_score(300, 40, 10, 1)["score"], 153)
        self.assertEqual(server.rank_score(300, 40, 0, 0)["score"], 170)                 # заданий нет — без поправки
        self.assertEqual(server.rank_score(-5, 0, 2, 2)["score"], 0)
        self.assertEqual(server.rank_score(100, 12.7, 4, 1)["btc"], 12)                   # ₿ — целые
        # больше опыта, но ошибки в половине заданий — ниже того, кто решает чисто
        db = server.APP.db
        toks = [self.login("Ляпсусов Лев"), self.login("Безупречнов Борис")]
        sids = [self.req("GET", "/api/me", token=t)[1]["sid"] for t in toks]
        seq = iter(range(1000))

        def att(sid, k, score):
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms, reason) VALUES(?,?,?,5,?,120000,'')",
                 (sid, time.time() + next(seq) / 1000, f"rk:{sid}:{k}", score))
        for k in range(10):
            att(sids[0], k, 1.0)
            att(sids[0], 100 + k, 0.0)
        for k in range(7):
            att(sids[1], k, 1.0)
        server._LB_PEOPLE.clear()  # New synthetic pupils and attempts were seeded directly into SQLite.
        da, db_ = (self.req("GET", "/api/leaderboard", token=t)[1]["boards"] for t in toks)   # своё место видно всегда
        a, b = da["day"]["me"], db_["day"]["me"]
        self.assertGreater(a["xp"], b["xp"])
        self.assertEqual((a["tasks"], a["err"], a["acc"]), (20, 10, 50))
        self.assertEqual((b["err"], b["acc"]), (0, 100))
        for key in ("day", "week", "month", "league"):
            with self.subTest(board=key):
                more_xp, more_accurate = da[key]["me"], db_[key]["me"]
                self.assertEqual(da[key]["metric"], "score")
                self.assertGreater(more_xp["xp"], more_accurate["xp"])
                self.assertEqual(more_xp["value"], round((more_xp["xp"] + more_xp["btc"]) / 2 * 0.5))
                self.assertLess(more_accurate["place"], more_xp["place"])

    def test_gift_market_and_charts(self):
        db = server.APP.db
        tokA, tokB = self.login("Продавцов Павел"), self.login("Покупаев Борис")
        sidA = self.req("GET", "/api/me", token=tokA)[1]["sid"]
        sidB = self.req("GET", "/api/me", token=tokB)[1]["sid"]
        for sid in (sidA, sidB):
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 2000))
        self.req("POST", "/api/gifts/buy", {"gift": "cake"}, tokA)
        cat = next(g for g in self.req("GET", "/api/gifts", token=tokA)[1]["mine"] if g["gift"] == "cake")
        # Старое поле price задаёт цену выкупа, даже если она меньше оценки сайта.
        status, cheap = self.req("POST", "/api/gifts/list", {"id": cat["id"], "price": 3}, tokA)
        self.assertEqual((status, cheap["start"], cheap["buy_now"]), (200, 3, 3))
        self.assertEqual(self.req("POST", "/api/gifts/list", {"id": cat["id"], "price": 200}, tokB)[0], 404)       # чужой
        st, r = self.req("POST", "/api/gifts/list", {"id": cat["id"], "price": 200}, tokA)
        F = server.market_fee_amt(200, server.MARKET_FEE_SELL, cat["mk_ref"])   # с части выше 1,5 рыночных цен — комиссия больше
        self.assertGreater(F, math.ceil(200 * server.MARKET_FEE_SELL))
        BF = server.buy_fee(200)                                                    # сбор с покупателя — сверху цены
        self.assertEqual((st, r["get"]), (200, 200 - F))
        self.assertEqual(self.req("POST", "/api/gifts/upgrade", {"id": cat["id"]}, tokA)[0], 409)
        self.assertEqual(self.req("POST", "/api/gifts/sell", {"id": cat["id"]}, tokA)[0], 409)
        # одноклассник видит предложение, продавец — как своё
        mk = next(x for x in self.req("GET", "/api/gifts", token=tokB)[1]["market"] if x["id"] == cat["id"])
        self.assertEqual((mk["buy_now"], mk["seller"], mk["mine"]), (200, "Продавцов П.", False))
        self.assertTrue(next(x for x in self.req("GET", "/api/gifts", token=tokA)[1]["market"] if x["id"] == cat["id"])["mine"])
        self.assertEqual(self.req("POST", "/api/gifts/mbuy", {"id": cat["id"], "price": 200}, tokA)[0], 404)   # у себя не купить
        self.assertEqual(self.req("POST", "/api/gifts/mbuy", {"id": cat["id"], "price": 150}, tokB)[0], 409)   # цена поменялась
        # покупка: у покупателя −200 и сбор, у продавца +200 минус его комиссия и уведомление, подарок переходит
        coinsA, coinsB = (self.req("GET", "/api/gifts", token=t)[1]["coins"] for t in (tokA, tokB))
        st, r = self.req("POST", "/api/gifts/mbuy", {"id": cat["id"], "price": 200}, tokB)
        self.assertEqual((st, r["fee"], r["game"]["coins"]), (200, F + BF, coinsB - 200 - BF))
        self.assertEqual(self.req("GET", "/api/gifts", token=tokA)[1]["coins"], coinsA + 200 - F)
        news = self.req("GET", "/api/me", token=tokA)[1]["coin_news"]
        self.assertEqual([(c["reason"], c["delta"], c["note"]) for c in news], [("msell", 200 - F, "Покупаев Б.")])
        mineB = next(g for g in self.req("GET", "/api/gifts", token=tokB)[1]["mine"] if g["id"] == cat["id"])
        self.assertEqual((mineB["market"], mineB["listed"]), ("Продавцов П.", None))
        self.assertNotIn(cat["id"], [g["id"] for g in self.req("GET", "/api/gifts", token=tokA)[1]["mine"]])
        self.assertEqual(self.req("POST", "/api/gifts/mbuy", {"id": cat["id"]}, tokB)[0], 404)                  # уже не на рынке
        # снять с продажи
        db.x("UPDATE gifts SET market_ts=? WHERE id=?", (time.time() - 49 * 3600, cat["id"]))     # купленный — снова через 48 ч
        self.req("POST", "/api/gifts/list", {"id": cat["id"], "price": 220}, tokB)
        self.req("POST", "/api/gifts/unlist", {"id": cat["id"]}, tokB)
        self.assertNotIn(cat["id"], [x["id"] for x in self.req("GET", "/api/gifts", token=tokA)[1]["market"]])
        # кошельки и журнал учителя
        wA = self.admin("GET", f"/api/admin/gifts/student?id={sidA}")[1]
        wB = self.admin("GET", f"/api/admin/gifts/student?id={sidB}")[1]
        self.assertEqual((wA["wallet"]["mkt_in"], wB["wallet"]["mkt_out"]), (200 - F, 200 + BF))
        self.assertIn(("msell", "Покупаев Б."), [(e["kind"], e.get("to")) for e in wA["feed"]])
        self.assertIn(("mbuy", "Продавцов П."), [(e["kind"], e.get("to")) for e in wB["feed"]])
        # подарок за труд считается по первому владельцу: продал на рынке — нового не выдадут
        wid = db.x("INSERT INTO gifts(student_id, gift, ts, kind) VALUES(?, 'cookie', ?, 'work')", (sidA, time.time()))
        self.req("POST", "/api/gifts/list", {"id": wid, "price": 10}, tokA)
        self.assertEqual(self.req("POST", "/api/gifts/mbuy", {"id": wid, "price": 10}, tokB)[0], 200)
        self.assertEqual(server.work_gifts(db, sidA, server.WORK_GIFT_EVERY), 0)
        # графики «Экономики»: 30 дней, на руках к концу сегодня = сумма кошельков
        st, d = self.admin("GET", "/api/admin/econ")
        C = d["charts"]
        self.assertEqual(len(C["days"]), server.ECON_DAYS)
        self.assertEqual(C["days"][-1]["d"], datetime.date.today().isoformat())
        self.assertEqual(C["days"][-1]["balance"], d["total"]["balance"])
        self.assertGreaterEqual(C["days"][-1]["n_market"], 2)
        self.assertTrue(all(10 <= x["rate"] <= server.BTC_RATE_MAX for x in C["days"]))

    def test_thermostat_and_bank(self):
        db = server.APP.db
        self.thermo_reset(db)
        try:
            self._thermostat_and_bank(db)
        finally:
            self.thermo_reset(db)

    def _thermostat_and_bank(self, db):
        tokA, tokB = self.login("Банкиров Богдан"), self.login("Термостатов Тарас")
        sidA = self.req("GET", "/api/me", token=tokA)[1]["sid"]
        sidB = self.req("GET", "/api/me", token=tokB)[1]["sid"]
        for sid in (sidA, sidB):
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time() - 30, 3000))
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score) VALUES(?,?,?,5,1)", (sid, time.time() - 30, f"bank:{sid}"))
        e = server.econ(db, fresh=True)                                   # первый запуск: рычаги с прежних правил
        self.assertEqual((e["earn"], e["fee"], e["tax"], e["mode"], e["who"]), (1.0, server.MARKET_FEE, server.TAX_RATE, "auto", "start"))
        self.assertEqual(db.q("SELECT COUNT(*) c FROM bank WHERE reason='start'", one=True)["c"], 1)
        # комиссия рынка — в банк
        self.req("POST", "/api/gifts/buy", {"gift": "cake"}, tokA)
        cat = next(g for g in self.req("GET", "/api/gifts", token=tokA)[1]["mine"] if g["gift"] == "cake")
        self.assertEqual(self.req("POST", "/api/gifts/list", {"id": cat["id"], "price": 230}, tokA)[0], 200)
        b0 = server.bank_balance(db)
        st, r = self.req("POST", "/api/gifts/mbuy", {"id": cat["id"], "price": 230}, tokB)
        self.assertEqual((st, r["fee"]), (200, server.market_fee_amt(230, server.MARKET_FEE_SELL, cat["mk_ref"]) + server.buy_fee(230)))
        self.assertEqual(server.bank_balance(db), b0 + r["fee"])
        # начисление учителя — из банка; больше, чем в банке, — нельзя; снятое — в банк
        b1 = server.bank_balance(db)
        self.assertEqual(self.admin("POST", "/api/admin/gifts/give", {"student_id": sidA, "coins": 40, "note": "за олимпиаду"})[0], 200)
        self.assertEqual(server.bank_balance(db), b1 - 40)
        self.admin("POST", "/api/admin/gifts/give", {"student_id": sidA, "coins": -15})
        self.assertEqual(server.bank_balance(db), b1 - 25)
        st, d = self.admin("POST", "/api/admin/bank", {"delta": -(b1 - 25 - 10), "note": "тест"})       # оставим в банке 10 ₿
        self.assertEqual((st, server.bank_balance(db)), (200, 10))
        st, d = self.admin("POST", "/api/admin/gifts/give", {"student_id": sidA, "coins": 11})
        self.assertEqual(st, 409)
        self.assertIn("В банке рынка 10 ₿", d["error"])
        self.assertEqual(self.admin("POST", "/api/admin/bank", {"delta": -11})[0], 409)
        self.admin("POST", "/api/admin/bank", {"delta": b1 - 35})
        self.assertEqual(server.bank_balance(db), b1 - 25)
        st, d = self.admin("GET", "/api/admin/econ")
        log = d["thermo"]["bank"]["log"]
        self.assertEqual([x["kind"] for x in log[:5]], ["mint", "burn", "take", "grant", "fee"])
        self.assertEqual((log[3]["delta"], log[3]["student"]), (-40, "Банкиров Б."))
        # ручной режим: рычаги ставит главный учитель; заработок ×0,5 — опыт после этого приносит вдвое меньше
        self.assertEqual(self.admin("POST", "/api/admin/thermo", {"earn": 0.5})[0], 409)            # в авто-режиме — нельзя
        self.assertEqual(self.admin("POST", "/api/admin/thermo", {"mode": "manual", "earn": 9})[0], 400)
        st, d = self.admin("POST", "/api/admin/thermo", {"mode": "manual", "earn": 0.5, "fee": 0.15, "idx": 1.2})
        self.assertEqual(st, 200, d)
        self.assertEqual((d["thermo"]["econ"]["earn"], d["thermo"]["econ"]["fee"], d["thermo"]["econ"]["mode"]), (0.5, 0.15, "manual"))
        self.assertEqual(d["thermo"]["levers"][0]["who"], "главный учитель")
        g0 = server.game_summary(db, sidA)
        db.x("INSERT INTO xp_adjust(student_id, ts, delta, reason) VALUES(?,?,?, 'duel')", (sidA, time.time() + 1, 200))
        g1 = server.game_summary(db, sidA)
        rate = server.btc_rate_at(db, time.time() + 1)
        self.assertAlmostEqual(g1["mined"] - g0["mined"], 200 / rate * 0.5, delta=1)
        # в ручном режиме сутки ничего не меняют; авто — снова тянет к цели
        self.thermo_day_passed(db)
        self.assertEqual(server.econ(db, fresh=True)["earn"], 0.5)
        e = self.admin("POST", "/api/admin/thermo", {"mode": "auto"})[1]["thermo"]["econ"]     # рычаги — суточной давности
        goal = server.thermo_goal(e["avg"], e["med"], e["target"])
        self.assertAlmostEqual(e["earn"], 0.5 + 0.1 * (goal["earn"] - 0.5), delta=0.002)
        self.assertEqual(e["who"], "auto")
        # раз в неделю: плата за хранение (3 % сверх 800 ₿) — в банк, и лимитка, когда денег у всех много
        balA = server.game_summary(db, sidA)["coins"]
        b2 = server.bank_balance(db)
        db.setting("thermo_week", str(server.week_start() - 7 * 86400))
        server.ECON_TARGET, target = 1, server.ECON_TARGET
        try:
            e = server.econ(db, fresh=True)
        finally:
            server.ECON_TARGET = target
        tax = db.q("SELECT delta, note, seen FROM coins WHERE student_id=? AND reason='storage'", (sidA,), one=True)
        self.assertEqual(tax["delta"], -math.floor((balA - 2) * server.TAX_RATE))      # норма 1 ₿ — хранение сверх 2 ₿
        self.assertEqual(tax["seen"], 0)
        self.assertGreater(server.bank_balance(db), b2)
        self.assertEqual(server.econ(db, fresh=True)["bank"], server.bank_balance(db))
        self.assertIn("storage", [c["reason"] for c in self.req("GET", "/api/me", token=tokA)[1]["coin_news"]])
        L = e["limited"]
        self.assertEqual((L["cap"], L["left"], L["gift"] in server.LIMITED_BY), (server.LIMITED_CAP, server.LIMITED_CAP, True))
        # лимитка: в каталоге её нет, купить — по своей цене, тираж ограничен; улучшить нельзя
        G = self.req("GET", "/api/gifts", token=tokB)[1]
        self.assertNotIn(L["gift"], [c["id"] for c in G["catalog"]])
        self.assertEqual(G["limited"]["gift"], L["gift"])
        coins = G["coins"]
        st, r = self.req("POST", "/api/gifts/buy", {"gift": L["gift"]}, tokB)
        self.assertEqual((st, r["game"]["coins"]), (200, coins - L["price"]))
        mine = next(g for g in self.req("GET", "/api/gifts", token=tokB)[1]["mine"] if g["gift"] == L["gift"])
        self.assertEqual((mine["rar"]["k"], mine["up"], mine["limited"]), ("limited", None, True))
        self.assertEqual(self.req("POST", "/api/gifts/upgrade", {"id": mine["id"]}, tokB)[0], 409)
        self.assertEqual(self.req("GET", "/api/gifts", token=tokB)[1]["limited"]["left"], server.LIMITED_CAP - 1)
        db.x("UPDATE limited SET cap=1")
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": L["gift"]}, tokB)[0], 409)              # раскупили
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": "lim_nope"}, tokB)[0], 400)
        other = next(k for k in server.LIMITED_BY if k != L["gift"])
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": other}, tokB)[0], 409)                 # не эта неделя
        self.assertEqual(self.admin("POST", "/api/admin/gifts/give", {"student_id": sidA, "gift": other})[0], 400)
        # учитель останавливает лимитку и запускает снова
        st, d = self.admin("POST", "/api/admin/thermo", {"limited": "stop"})
        self.assertIsNone(d["thermo"]["limited"])
        st, d = self.admin("POST", "/api/admin/thermo", {"limited": "start"})
        self.assertEqual(d["thermo"]["limited"]["gift"], other)                       # следующей — та, что выходила реже
        self.assertEqual(self.admin("POST", "/api/admin/thermo", {"limited": "start"})[0], 409)
        # стипендия: денег у учеников мало (норма огромная) — старательным из банка
        for j in range(server.STIPEND_TASKS):
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score) VALUES(?,?,?,5,1)", (sidB, time.time() - 100 + j, f"stip:{j}"))
        db.setting("thermo_week", str(server.week_start() - 7 * 86400))
        server.ECON_TARGET = 10 ** 6
        try:
            b3, t3 = server.bank_balance(db), time.time()
            server.econ(db, fresh=True)
        finally:
            server.ECON_TARGET = target
        labor = db.q("SELECT COALESCE(SUM(delta), 0) s FROM bank WHERE reason='labor' AND ts >= ?", (t3,), one=True)["s"]
        st_rows = db.q("SELECT student_id, delta FROM coins WHERE reason='stipend'")
        self.assertIn(sidB, [x["student_id"] for x in st_rows])
        self.assertNotIn(sidA, [x["student_id"] for x in st_rows])                    # решал мало
        each = st_rows[0]["delta"]
        self.assertTrue(1 <= each <= server.STIPEND_MAX)
        self.assertEqual(server.bank_balance(db), b3 - each * len(st_rows) + labor)        # + половина заработка за решённые
        # норма кошелька — главный учитель; другим учителям — нельзя
        self.assertEqual(self.admin("POST", "/api/admin/thermo", {"target": 50})[0], 400)
        self.assertEqual(self.admin("POST", "/api/admin/thermo", {"target": 700})[0], 200)
        self.assertEqual(server.econ(db, fresh=True)["target"], 700)
        # графики рынка: по дням и по неделям, сегодня — средний кошелёк, банк и события
        M = self.admin("GET", "/api/admin/econ")[1]["market"]
        self.assertEqual((len(M["day"]), len(M["week"])), (server.ECON_DAYS, server.HIST_DAYS // 7))
        today = M["day"][-1]
        self.assertEqual(today["d"], datetime.date.today().isoformat())
        self.assertEqual(today["bank"], server.bank_balance(db))
        self.assertGreater(today["n"], 0)
        self.assertTrue(any("стипендия" in x for x in today["ev"]))
        self.assertEqual(M["week"][-1]["to"], today["d"])
        self.assertEqual(M["band"], [560, 840])

    def test_labor_bank(self):
        # банку — половина заработка учеников трудом за день; у учеников ничего не списывается
        db = server.APP.db
        tok = self.login("Трудягин Тихон")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        ids = [t["id"] for t in BANK["tasks"]]
        today = datetime.date.today().isoformat()

        def labor_today():
            return db.q("SELECT COALESCE(SUM(delta), 0) s FROM bank WHERE reason='labor' AND note=?", (today,), one=True)["s"]

        def want():
            sids = [r["student_id"] for r in db.q("""SELECT DISTINCT a.student_id FROM attempts a JOIN students s ON s.id = a.student_id
                                                     WHERE a.ts > ? AND COALESCE(s.is_teacher, 0) = 0""", (time.time() - 30 * 86400,))]
            return math.floor(0.5 * sum(server.game_summary(db, x, brief=True)["btc_days"].get(today, [0])[0] for x in sids))

        server.econ(db, fresh=True)
        self.assertEqual(labor_today(), want())
        attempt_ts = time.time()
        today = datetime.datetime.fromtimestamp(attempt_ts).date().isoformat()
        for j in range(6):
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,7,1,90000)",
                 (sid, attempt_ts, f"{ids[j % len(ids)]}#lab{j}"))  # один день, в том числе в первые минуты после полуночи
        coins = server.game_summary(db, sid)["coins"]
        self.assertGreater(server.game_summary(db, sid, brief=True)["btc_days"][today][0], 0)
        server.econ(db, fresh=True)
        self.assertEqual(labor_today(), want())
        self.assertEqual(server.game_summary(db, sid)["coins"], coins)                       # у ученика ничего не списано
        t = time.time()
        server.econ(db, fresh=True)                                                         # ничего нового — ничего не добавлено
        self.assertEqual(db.q("SELECT COUNT(*) c FROM bank WHERE reason='labor' AND ts >= ?", (t,), one=True)["c"], 0)
        log = self.admin("GET", "/api/admin/econ")[1]["thermo"]["bank"]["log"]
        row = next(x for x in log if x["kind"] == "labor" and x["note"].startswith(f"за {today[8:10]}.{today[5:7]}"))
        self.assertEqual(row["delta"], labor_today())

    def test_forbes(self):
        # Forbes класса: состояние = монеты + оценка подарков; дорогой подарок, коллекция, редкость, рост за неделю
        db = server.APP.db
        tokA, tokB = self.login("Форбсов Филипп"), self.login("Богатеева Белла")
        sidA = self.req("GET", "/api/me", token=tokA)[1]["sid"]
        sidB = self.req("GET", "/api/me", token=tokB)[1]["sid"]
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sidA, time.time(), 90000))
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sidB, time.time(), 80000))
        self.req("POST", "/api/gifts/buy", {"gift": "castle"}, tokB)          # у Беллы — дорогой Замок
        self.req("POST", "/api/gifts/buy", {"gift": "cookie"}, tokA)
        cookie = next(g for g in self.req("GET", "/api/gifts", token=tokA)[1]["mine"] if g["gift"] == "cookie")
        self.assertEqual(self.req("POST", "/api/gifts/upgrade", {"id": cookie["id"]}, tokA)[0], 200)   # у Филиппа — уникальная Печенька
        today = datetime.date.today()
        db.x("INSERT OR REPLACE INTO forbes_hist(day,student_id,total) VALUES(?,?,?)",
             ((today - datetime.timedelta(days=3)).isoformat(), sidB, 400000))
        db.x("INSERT OR REPLACE INTO forbes_hist(day, student_id, total, model) VALUES(?,?,?,1)",
             ((today - datetime.timedelta(days=1)).isoformat(), sidB, 310000))
        db.x("INSERT OR REPLACE INTO forbes_hist(day, student_id, total, model) VALUES(?,?,?,?)",
             ((today - datetime.timedelta(days=7)).isoformat(), sidA, 1000, server.FORBES_MODEL))
        server._FORBES.clear()
        st, F = self.req("GET", "/api/forbes", token=tokA)
        self.assertEqual(st, 200)
        rich = {r["sid"]: r for r in F["rich"]}
        A, B = rich[sidA], rich[sidB]
        gA = server.game_summary(db, sidA)["coins"]
        self.assertEqual((A["wallet"], A["total"]), (gA, gA + A["value"]))
        self.assertTrue(A["me"] and not B["me"])
        self.assertTrue(A["new"])                                              # только что зарегистрировался
        self.assertEqual(A["week"], A["total"] - 1000)                          # снимок недельной давности
        self.assertIsNone(B["week"])
        self.assertTrue(A["rocket"])
        self.assertLess(F["rich"].index(A), F["rich"].index(B))                  # 90 000 + ... больше 80 000 − Замок + Замок/2
        self.assertEqual(A["avatar"]["gift"], "cookie")                         # аватар — уникальный подарок
        # самый дорогой подарок — тот, что дороже при продаже (Замок Беллы или уникальная Печенька — смотря какая выпала редкость);
        # коллекция дороже — у кого подарки дороже; редкость выше у Филиппа (уникальный)
        mine = {sid: self.req("GET", "/api/gifts", token=t)[1]["mine"] for sid, t in ((sidA, tokA), (sidB, tokB))}
        best = max(((g["worth"], g["gift"], sid) for sid, gs in mine.items() for g in gs))   # по рыночной цене
        top = next(g for g in F["gifts"] if g["sid"] in (sidA, sidB))
        self.assertEqual((top["sell"], top["gift"], top["sid"]), best)
        coll = [r["sid"] for r in F["coll"] if r["sid"] in (sidA, sidB)]
        rare = [r["sid"] for r in F["rare"] if r["sid"] in (sidA, sidB)]
        self.assertEqual(coll, [sidB, sidA] if B["value"] > A["value"] else [sidA, sidB])
        sc = {r["sid"]: r["score"] for r in F["rare"]}
        self.assertEqual(rare, sorted(rare, key=lambda x: -sc[x]))                  # по очкам редкости
        ck = next(g for g in mine[sidA] if g["uniq"])                           # уникальная печенька: очки уровня × √(11 / средняя цена)
        self.assertAlmostEqual(server.rare_score(ck), server.RARE_SCORE["u:" + ck["uniq"]["rar"]["k"]] * (11 / server.AVG_GIFT) ** 0.5)
        self.assertEqual(sc[sidA], round(sum(server.rare_score(g) for g in mine[sidA]), 1))
        castle = dict(ck, gift="castle")
        self.assertGreater(server.rare_score(castle), server.rare_score(ck) * 9)          # мифический замок весит в 10 раз больше
        self.assertEqual(db.q("SELECT total FROM forbes_hist WHERE model=? AND day=? AND student_id=?",
                              (server.FORBES_MODEL, today.isoformat(), sidA), one=True)["total"], A["total"])
        self.assertEqual(self.req("GET", "/api/forbes")[0], 401)

    # ------------------------------------------------------------ учитель сам: регистрация, пробный период, гость
    def approve_fixture_teacher(self, tid):
        """Synthetic active teacher for tests unrelated to onboarding; never called by request helpers."""
        db = server.APP.db
        db.x("UPDATE teachers SET email=COALESCE(email, ?), email_ok=1, moderation='approved' WHERE id=?",
             (f'fixture{tid}@example.invalid', tid))
        server.activate_teacher_trial(db, tid)

    def legacy_guest(self):
        """A pre-migration guest account, to exercise conversion and cleanup without reopening signup."""
        db = server.APP.db
        key = server.secrets.token_hex(10)
        now = time.time()
        tid = db.x("INSERT INTO teachers(name,login,pw,invite,created,guest,until) VALUES('Гость',?,?,?,?,1,?)",
                   (key, server.hash_pw('synthetic-pass'), key, now, now+server.GUEST_SECONDS))
        db.x('INSERT INTO admin_sessions(token,expires,teacher_id) VALUES(?,?,?)', (key, now+86400, tid))
        server.seed_demo(db, tid)
        return dict(db.q('SELECT * FROM teachers WHERE id=?', (tid,), one=True)), 'egeadm=' + key

    def creq(self, method, path, body=None, cookie=None, ip="203.0.113.9"):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        h = {"Content-Type": "application/json", "X-Forwarded-For": ip}
        if cookie:
            h["Cookie"] = cookie
        c.request(method, path, body=json.dumps(body) if body is not None else None, headers=h)
        r = c.getresponse()
        raw = r.read()
        c.close()
        try:
            data = json.loads(raw or b"null")
        except ValueError:
            data = raw.decode("utf-8", "replace")
        ck = (r.getheader("Set-Cookie") or "").split(";")[0]
        return r.status, data, ck

    def test_teacher_signup_trial_readonly_and_extend(self):
        db = server.APP.db
        st, d, _ = self.creq("POST", "/api/teacher/signup", {"name": "Учитель", "email": "x@y.ru", "password": "longpass1", "accept": True})
        self.assertEqual(st, 400)                                    # нужны фамилия и имя
        st, d, _ = self.creq("POST", "/api/teacher/signup", {"name": "Новикова Ольга", "email": "bad", "password": "longpass1", "accept": True})
        self.assertEqual(st, 400)
        st, d, ck = self.creq("POST", "/api/teacher/signup", {"name": "Новикова  Ольга Петровна", "email": "Olga@Example.ru",
                                                              "password": "longpass1", "accept": True})
        self.assertEqual(st, 200, d)
        self.assertTrue(ck.startswith("egeadm="))
        st, me, _ = self.creq("GET", "/api/admin/me", cookie=ck)
        self.assertFalse(me['onboarding']['ready'])
        self.assertEqual(self.creq('GET', '/api/admin/classes', cookie=ck)[0], 403)
        self.approve_fixture_teacher(me['id'])
        st, me, _ = self.creq('GET', '/api/admin/me', cookie=ck)
        self.assertEqual(me["access"]["state"], "trial")
        self.assertAlmostEqual(me["access"]["left"], server.TRIAL_DAYS * 86400, delta=60)
        self.assertEqual(me["steps"], {"class": False, "students": 0, "asg": False})
        self.assertFalse(me["consent_needed"])                      # согласие дано при регистрации
        self.assertEqual(me["email"], "olga@example.ru")
        st, d, _ = self.creq("POST", "/api/teacher/signup", {"name": "Другая Ольга", "email": "olga@example.ru",
                                                             "password": "longpass1", "accept": True}, ip="203.0.113.10")
        self.assertEqual(st, 409)
        st, d, ck2 = self.creq("POST", "/api/admin/login", {"login": "OLGA@example.ru", "password": "longpass1"})
        self.assertEqual(st, 200, d)                                 # вход по почте
        st, d, _ = self.creq("POST", "/api/admin/class/save", {"name": "10 Б"}, cookie=ck)
        self.assertEqual(st, 200, d)
        st, me, _ = self.creq("GET", "/api/admin/me", cookie=ck)
        self.assertTrue(me["steps"]["class"])
        tid = me["id"]
        db.x("UPDATE teachers SET until=? WHERE id=?", (time.time() - 5, tid))
        st, d, _ = self.creq("POST", "/api/admin/class/save", {"name": "10 В"}, cookie=ck)
        self.assertEqual(st, 402)                                    # срок вышел — только чтение
        self.assertTrue(d["expired"])
        st, d, _ = self.creq("GET", "/api/admin/classes", cookie=ck)
        self.assertEqual(st, 200)                                    # смотреть можно
        st, d, _ = self.creq("POST", "/api/admin/renew", {"note": "оплачу картой"}, cookie=ck)
        self.assertEqual(st, 200, d)
        st, d = self.admin("GET", "/api/admin/teachers")
        row = next(t for t in d["teachers"] if t["id"] == tid)
        self.assertTrue(row["renew_ts"] and row["access"]["expired"])
        self.assertEqual(row["renew_note"], "оплачу картой")
        st, d = self.admin("POST", "/api/admin/teacher/extend", {"id": tid, "days": 30})
        self.assertEqual(st, 200, d)
        st, me, _ = self.creq("GET", "/api/admin/me", cookie=ck)
        self.assertEqual(me["access"]["state"], "paid")
        self.assertAlmostEqual(me["access"]["left"], 30 * 86400, delta=60)
        st, d, _ = self.creq("POST", "/api/admin/class/save", {"name": "10 В"}, cookie=ck)
        self.assertEqual(st, 200, d)
        st, d = self.admin("POST", "/api/admin/teacher/extend", {"id": tid, "days": 0})
        st, me, _ = self.creq("GET", "/api/admin/me", cookie=ck)
        self.assertEqual(me["access"]["state"], "full")
        st, d, _ = self.creq("GET", "/api/public/offer")
        self.assertEqual(d["trial_days"], server.TRIAL_DAYS)
        self.assertTrue(d["tariffs"])
        st, d = self.admin("POST", "/api/admin/offer", {"tariffs": [{"name": "Учитель", "price": "990 ₽", "per": "месяц", "items": "всё"}],
                                                        "contacts": {"email": "sale@egeshka.test"}})
        self.assertEqual(st, 200, d)
        st, d, _ = self.creq("GET", "/api/public/offer")
        self.assertEqual(d["tariffs"][0]["price"], "990 ₽")
        self.assertEqual(d["contacts"]["email"], "sale@egeshka.test")
        for c in db.q("SELECT id FROM classes WHERE teacher_id=?", (tid,)):
            server.drop_class(db, c["id"])
        db.x("DELETE FROM teachers WHERE id=?", (tid,))
        db.x("DELETE FROM settings WHERE key='offer'")

    def test_guest_teacher_demo_and_signup_keeps_account(self):
        db = server.APP.db
        self.assertEqual(self.creq('POST', '/api/teacher/guest', {})[0], 403)
        legacy, ck = self.legacy_guest()
        tid = legacy['id']
        self.assertTrue(self.creq('GET', '/api/admin/me', cookie=ck)[1]['onboarding']['registration_required'])
        self.assertEqual(self.creq('GET', '/api/admin/classes', cookie=ck)[0], 403)
        demo = db.q('SELECT * FROM classes WHERE teacher_id=? AND is_demo=1', (tid,), one=True)
        self.assertTrue(demo)
        pupils = db.q('SELECT * FROM students WHERE teacher_id=?', (tid,))
        self.assertEqual(len(pupils), len(server.DEMO_NAMES))
        self.assertTrue(all(s['no_rank'] for s in pupils))
        self.assertFalse(server.teacher_steps(db, tid)['class'])
        status, _ = self.req('POST', '/api/login', {'mode':'register', 'consent':True,
            'code':legacy['invite'], 'name':'Гостевой Ученик', 'new_password':'secret1'})
        self.assertEqual(status, 403)
        server._RATES['ts'] = 0
        demo_ids = {r['task_id'] for r in db.q('SELECT task_id FROM attempts a JOIN students s ON s.id=a.student_id WHERE s.teacher_id=?', (tid,))}
        real_ids = {r['task_id'] for r in db.q("SELECT task_id FROM attempts a JOIN students s ON s.id=a.student_id WHERE s.name_key NOT LIKE 'demo:%'")}
        self.assertFalse((demo_ids-real_ids) & set(server.task_rates(db)))
        status, stats = self.admin('GET', '/api/admin/site-stats')
        self.assertFalse(any(t['name'] == 'Гость' for t in stats['by_teacher']))
        status, data, ck2 = self.creq('POST', '/api/teacher/signup', {'name':'Гостев Глеб',
            'email':'gleb@example.ru', 'password':'longpass1', 'accept':True}, cookie=ck)
        self.assertEqual(status, 200, data)
        me = self.creq('GET', '/api/admin/me', cookie=ck2)[1]
        self.assertEqual((me['id'], me['guest'], me['onboarding']['moderation']), (tid, False, 'pending'))
        self.assertFalse(me['onboarding']['ready'])
        self.assertFalse(db.q('SELECT 1 FROM students WHERE teacher_id=?', (tid,)))
        self.assertFalse(db.q('SELECT 1 FROM classes WHERE teacher_id=?', (tid,)))
        old, _ = self.legacy_guest()
        db.x('UPDATE teachers SET until=? WHERE id=?', (time.time()-server.GUEST_KEEP_SECONDS-10, old['id']))
        server.purge_guests(db)
        self.assertFalse(db.q('SELECT 1 FROM teachers WHERE id=?', (old['id'],)))
        self.assertFalse(db.q('SELECT 1 FROM students WHERE teacher_id=?', (old['id'],)))
        db.x('DELETE FROM teachers WHERE id=?', (tid,))

    def test_weekly_report_mail(self):
        db = server.APP.db
        main = server.main_teacher()
        cid = db.x("INSERT INTO classes(name, created, teacher_id) VALUES('Отчётный', ?, ?)", (time.time(), main["id"]))
        tok = self.login("Отчётов Олег")
        sid = db.q("SELECT id FROM students WHERE token=? OR id=(SELECT MAX(id) FROM students)", (tok,), one=True)["id"]
        db.x("UPDATE students SET class_id=? WHERE id=?", (cid, sid))
        st, d = self.admin("POST", "/api/admin/report", {"email": "main@example.ru", "on": True})
        self.assertEqual(st, 200, d)
        sent = []
        since = time.time() - 100                                   # «понедельник, 8:00» — только что
        with mock.patch.object(server, "smtp_conf", lambda: {"SMTP_HOST": "x"}), \
             mock.patch.object(server, "report_due_since", lambda now=None: since), \
             mock.patch.object(server, "send_mail", lambda to, subj, h, t: sent.append((to, subj, h, t)) or True):
            db.x("UPDATE teachers SET report_ts=NULL")
            self.assertEqual(server.report_tick(db, "https://egeshka.test"), 1)
            self.assertEqual(server.report_tick(db, "https://egeshka.test"), 0)      # второй раз за неделю — нет
        to, subj, h, t = sent[0]
        self.assertEqual(to, "main@example.ru")
        self.assertIn("Отчётный", t)
        self.assertIn("Не занимались за неделю: Отчётов Олег", t)
        self.assertIn("https://egeshka.test/admin", h)
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        server.APP.db.x("INSERT OR IGNORE INTO admin_sessions(token, expires) VALUES('admtest', ?)", (time.time() + 3600,))
        c.request("GET", "/api/admin/report/preview", headers={"Cookie": "egeadm=admtest"})
        r = c.getresponse()
        self.assertIn("Отчётный", r.read().decode())
        c.close()
        db.x("UPDATE teachers SET email=NULL, report_ts=NULL WHERE id=?", (main["id"],))
        server.drop_class(db, cid)

    def test_parent_link_and_class_import(self):
        db = server.APP.db
        main = server.main_teacher()
        cid = db.x("INSERT INTO classes(name, created, teacher_id) VALUES('Импорт', ?, ?)", (time.time(), main["id"]))
        tok = self.login("Занятов Захар")                       # уже есть у главного — перенесётся в класс
        st, d = self.admin("POST", "/api/admin/class/import", {"class_id": cid, "names": [
            "Новикова\tАнна", "  петров   пётр ", "Занятов Захар", "петров пётр", "123", "Х"]})
        self.assertEqual(st, 200, d)
        by = {r["name"]: r for r in d["rows"]}
        self.assertEqual(by["Новикова Анна"]["status"], "new")
        self.assertRegex(by["Новикова Анна"]["password"], r"^[a-z]{3}[2-9]{3}$")
        self.assertEqual(by["Петров Пётр"]["status"], "new")
        self.assertEqual(by["Занятов Захар"]["status"], "mine")
        self.assertEqual(sum(1 for r in d["rows"] if r["name"] == "Петров Пётр"), 1)          # повтор в списке — один раз
        self.assertEqual(sum(1 for r in d["rows"] if r["status"] == "bad"), 2)
        st, lg = self.req("POST", "/api/login", {"mode": "login", "name": "Новикова Анна", "password": by["Новикова Анна"]["password"]})
        self.assertEqual(st, 200, lg)                            # входит по карточке
        self.assertTrue(lg["consent_needed"])                    # документы принимает при первом входе
        sid = by["Новикова Анна"]["id"]
        self.assertEqual(db.q("SELECT class_id FROM students WHERE id=?", (sid,), one=True)["class_id"], cid)
        st, np = self.admin("POST", "/api/admin/student/newpw", {"id": sid})
        self.assertEqual(st, 200)
        st, _ = self.req("POST", "/api/login", {"mode": "login", "name": "Новикова Анна", "password": by["Новикова Анна"]["password"]})
        self.assertEqual(st, 403)                                # старый пароль больше не подходит
        st, _ = self.req("POST", "/api/login", {"mode": "login", "name": "Новикова Анна", "password": np["password"]})
        self.assertEqual(st, 200)
        # ссылка для родителей
        st, p = self.admin("POST", "/api/admin/student/parent", {"id": sid, "email": "mama@example.ru"})
        self.assertEqual((st, p["email"]), (200, "mama@example.ru"))
        st, r = self.req("GET", "/api/parent?t=" + p["token"])
        self.assertEqual(st, 200, r)
        self.assertEqual(r["name"], "Новикова Анна")
        self.assertEqual(r["class"], "Импорт")
        self.assertEqual(len(r["days"]), 28)
        self.assertNotIn("Занятов", json.dumps(r, ensure_ascii=False))     # одноклассников родитель не видит
        st, p2 = self.admin("POST", "/api/admin/student/parent", {"id": sid, "new": True})
        self.assertNotEqual(p2["token"], p["token"])
        self.assertEqual(self.req("GET", "/api/parent?t=" + p["token"])[0], 404)   # старая ссылка не работает
        self.assertEqual(self.req("GET", "/api/parent?t=x")[0], 404)
        st, cl = self.admin("GET", f"/api/admin/class/parents?class_id={cid}")
        self.assertEqual({x["name"] for x in cl["students"]}, {"Новикова Анна", "Петров Пётр", "Занятов Захар"})
        # письмо родителю раз в неделю
        sent = []
        with mock.patch.object(server, "smtp_conf", lambda: {"SMTP_HOST": "x"}), \
             mock.patch.object(server, "report_due_since", lambda now=None: time.time() - 100), \
             mock.patch.object(server, "send_mail", lambda to, subj, h, t: sent.append((to, subj, t)) or True):
            self.assertEqual(server.parent_tick(db, "https://egeshka.test"), 1)
            self.assertEqual(server.parent_tick(db, "https://egeshka.test"), 0)
        self.assertEqual(sent[0][0], "mama@example.ru")
        self.assertIn("https://egeshka.test/parent?t=" + p2["token"], sent[0][2])
        for x in d["rows"]:
            if x.get("id") and x["status"] == "new":
                server.delete_student(db, x["id"])
        server.drop_class(db, cid)

    def test_step_hints(self):
        db = server.APP.db
        tok = self.login("Подсказкин Пётр")
        p5 = self.pupil_code(tok, "b:5")
        self.req("POST", "/api/open", {"task": p5}, tok)
        self.assertEqual(self.req("POST", "/api/hint", {"task": p5}, tok)[0], 403)        # учитель не включил
        self.assertEqual(self.admin("POST", "/api/admin/hints", {"on": True})[1]["on"], True)
        self.assertTrue(self.req("GET", "/api/me", token=tok)[1]["rules"]["hints"])
        st, h1 = self.req("POST", "/api/hint", {"task": p5}, tok)
        self.assertEqual((st, h1["step"], h1["title"]), (200, 1, "Идея"))
        st, h2 = self.req("POST", "/api/hint", {"task": p5}, tok)
        self.assertEqual(h2["step"], 2)
        self.assertNotIn("12", h1["text"] + h2["text"])                                  # ответ подсказка не выдаёт
        self.assertEqual(self.req("POST", "/api/hint", {"task": p5}, tok)[1]["step"], 2) # дальше — только «Показать ответ»
        st, d = self.check(tok, p5, answer="12")
        self.assertEqual((st, d["correct"], d["score"]), (200, True, 0.5))                # с подсказкой — как со 2-й попытки
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        row = db.q("SELECT flags, score FROM attempts WHERE student_id=? ORDER BY id DESC LIMIT 1", (sid,), one=True)
        self.assertEqual((row["flags"], row["score"]), ("hint", 0.5))
        self.assertEqual(self.req("POST", "/api/hint", {"task": p5}, tok)[0], 409)       # уже решено
        self.assertTrue(all(server.hints_mod.hint(n, k) for n in list(range(1, 20)) + list(range(22, 28)) for k in (1, 2)))
        self.admin("POST", "/api/admin/hints", {"on": False})

    def test_self_registration_login_and_password_reset(self):
        db = server.APP.db
        reg = lambda **kw: self.req("POST", "/api/login", dict({"mode": "register", "consent": True, "new_password": "secret1"}, **kw))
        st, d = reg(name="Самов Сергей", login="samov")
        self.assertEqual(st, 400)                                        # без кода учителя нужна почта
        st, d = reg(name="Самов Сергей", login="Плохой логин", email="s@example.ru")
        self.assertEqual(st, 400)
        st, d = reg(name="Самов Сергей", login="samov", email="Sam@Example.ru")
        self.assertEqual(st, 200, d)
        self.assertEqual((d["login"], d["email"], d["self_reg"]), ("samov", "sam@example.ru", True))
        row = db.q("SELECT * FROM students WHERE login='samov'", one=True)
        self.assertEqual(row["teacher_id"], server.main_teacher()["id"])         # без кода — у главного учителя
        self.assertEqual(reg(name="Другов Дмитрий", login="SAMOV", email="d@example.ru")[0], 409)   # логин занят
        st, d = self.req("POST", "/api/login", {"mode": "login", "name": "samov", "password": "secret1"})
        self.assertEqual(st, 200, d)                                     # вход по логину
        tok = d["token"]
        st, d = self.req("POST", "/api/login", {"mode": "login", "name": "Самов Сергей", "password": "secret1"})
        self.assertEqual(st, 200)                                        # и по ФИО, как раньше
        # с кодом учителя логин можно не указывать — придумывается из фамилии
        st, d = reg(name="Кодов Кирилл", code="1234")
        self.assertEqual(st, 200, d)
        self.assertRegex(d["login"], r"^kodov\d*$")
        logins = [d["login"]]
        st, d = reg(name="Кодова Ксения", code="1234")
        self.assertRegex(d["login"], r"^kodova\d*$")
        logins.append(d["login"])
        # присоединиться к учителю по коду
        tid = db.x("INSERT INTO teachers(name, login, pw, invite, is_main, created) VALUES('Второй Учитель', 'second', 'x', 'JOIN42', 0, ?)",
                   (time.time(),))
        self.assertEqual(self.req("POST", "/api/account", {"code": "BAD"}, tok)[0], 403)
        self.assertNotEqual(self.req("POST", "/api/account", {"code": "JOIN42", "email": "new@example.ru"}, tok)[0], 200)   # не допущенный учитель
        db.x("UPDATE teachers SET email='second@example.ru', email_ok=1, moderation='approved' WHERE id=?", (tid,))
        st, d = self.req("POST", "/api/account", {"code": "JOIN42", "email": "new@example.ru"}, tok)
        self.assertEqual((st, d["teacher"], d["self_reg"], d["email"]), (200, "Второй Учитель", False, "new@example.ru"))
        self.assertEqual(self.req("POST", "/api/account", {"code": "1234"}, tok)[0], 403)   # дальше учителя меняет только учитель
        # восстановление пароля по почте
        sent = []
        with mock.patch.object(server, "smtp_conf", lambda: {"SMTP_HOST": "x"}), \
             mock.patch.object(server, "SITE_URL", "https://trainer.example.test"), \
             mock.patch.object(server, "send_mail", lambda to, subj, h, t: sent.append((to, t)) or True):
            st, d = self.req("POST", "/api/pw/forgot", {"who": "new@example.ru"})
            self.assertEqual(st, 200)
            st, d = self.req("POST", "/api/pw/forgot", {"who": "nobody@example.ru"})
            self.assertEqual((st, d), (200, {"ok": True}))                # ответ тот же — аккаунты не перебрать
            for _ in range(50):
                if sent:
                    break
                time.sleep(0.05)
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0][0], "new@example.ru")
        link = re.search(r"/reset\?t=(\S+)", sent[0][1]).group(1)
        self.assertEqual(self.req("POST", "/api/pw/reset", {"t": link, "password": "123"})[0], 400)
        st, d = self.req("POST", "/api/pw/reset", {"t": link, "password": "newpass1"})
        self.assertEqual((st, d["kind"]), (200, "s"))
        self.assertEqual(self.req("POST", "/api/pw/reset", {"t": link, "password": "newpass2"})[0], 404)   # ссылка одноразовая
        self.assertEqual(self.req("GET", "/api/me", token=tok)[0], 401)  # входы закрыты
        self.assertEqual(self.req("POST", "/api/login", {"mode": "login", "name": "samov", "password": "newpass1"})[0], 200)
        with mock.patch.object(server, "smtp_conf", lambda: None):
            self.assertEqual(self.req("POST", "/api/pw/forgot", {"who": "samov"})[0], 503)   # без почты — честно говорим
        for lg in ["samov"] + logins:
            server.delete_student(db, db.q("SELECT id FROM students WHERE login=?", (lg,), one=True)["id"])
        db.x("DELETE FROM teachers WHERE id=?", (tid,))

    def test_guest_end_and_switch_to_main(self):
        db = server.APP.db
        legacy, ck = self.legacy_guest()
        st, me, _ = self.creq("GET", "/api/admin/me", cookie=ck)
        gid = me["id"]
        st, d, ck2 = self.creq("POST", "/api/admin/login", {"login": "", "password": "wrong"}, cookie=ck, ip="203.0.113.91")
        self.assertEqual(st, 403)
        st, d, _ = self.creq("POST", "/api/admin/logout", {"end": True}, cookie=ck)
        self.assertEqual(st, 200)
        self.assertFalse(db.q("SELECT 1 FROM teachers WHERE id=?", (gid,)))                     # гость и демо-класс стёрты сразу
        self.assertFalse(db.q("SELECT 1 FROM students WHERE name_key LIKE ?", (f"demo:{gid}:%",)))
        self.assertEqual(self.creq("GET", "/api/admin/me", cookie=ck)[0], 401)

    def test_email_confirmation_soft_for_students_strict_for_teachers(self):
        db = server.APP.db
        sent = []
        wait_mail = lambda n: [time.sleep(0.05) for _ in range(60) if len(sent) < n]
        link_of = lambda text: re.search(r"/confirm\?t=(\S+)", text).group(1)
        server._CONFIRM_SENT.clear()
        server.THROTTLE.fails.clear()
        with mock.patch.object(server, "smtp_conf", lambda: {"SMTP_HOST": "x"}), \
             mock.patch.object(server, "SITE_URL", "https://trainer.example.test"), \
             mock.patch.object(server, "send_mail", lambda to, subj, h, t: sent.append((to, t)) or True):
            # ---- ученик: аккаунт работает сразу, почта помечена как неподтверждённая
            st, d = self.req("POST", "/api/login", {"mode": "register", "consent": True, "new_password": "secret1",
                                                    "name": "Почтин Павел", "login": "pochtin", "email": "pochtin@example.ru"})
            self.assertEqual((st, d["email_need"]), (200, True), d)
            tok = d["token"]
            wait_mail(1)
            self.assertEqual(sent[0][0], "pochtin@example.ru")
            self.assertEqual(self.req("GET", "/api/me", token=tok)[0], 200)                       # сайт открыт и без подтверждения
            self.assertEqual(self.req("POST", "/api/email/resend", {}, tok)[0], 429)             # не чаще раза в минуту
            s_link = link_of(sent[0][1])
            self.assertEqual(self.req("POST", "/api/pw/reset", {"t": s_link, "password": "hacked123"})[0], 404)   # это не ссылка сброса пароля
            self.assertEqual(self.req("POST", "/api/email/confirm", {"t": "bad"})[0], 404)
            st, d = self.req("POST", "/api/email/confirm", {"t": s_link})
            self.assertEqual((st, d["kind"], d["email"]), (200, "s", "pochtin@example.ru"))
            self.assertEqual(self.req("POST", "/api/email/confirm", {"t": s_link})[0], 404)       # ссылка одноразовая
            self.assertFalse(self.req("GET", "/api/me", token=tok)[1]["email_need"])
            # сменил адрес — подтверждается заново, старая ссылка к новому адресу не подходит
            server._CONFIRM_SENT.clear()
            st, d = self.req("POST", "/api/account", {"email": "pochtin2@example.ru"}, tok)
            self.assertEqual((st, d["email_need"]), (200, True), d)
            wait_mail(2)
            self.assertEqual(sent[1][0], "pochtin2@example.ru")
            self.req("POST", "/api/account", {"email": "pochtin3@example.ru"}, tok)               # письмо не успело (минута), но адрес другой
            self.assertEqual(self.req("POST", "/api/email/confirm", {"t": link_of(sent[1][1])})[0], 404)
            # ---- учитель: панель закрыта, пока не открыл ссылку
            server.THROTTLE.fails.clear()
            st, d, ck = self.creq("POST", "/api/teacher/signup", {"name": "Письмова Ирина", "email": "pismova@example.ru",
                                                                  "password": "secret123", "accept": True}, ip="203.0.113.77")
            self.assertEqual((st, d["email_need"]), (200, True), d)
            wait_mail(3)
            self.assertEqual(sent[-1][0], "pismova@example.ru")
            st, me, _ = self.creq("GET", "/api/admin/me", cookie=ck)
            self.assertEqual((st, me["email_need"]), (200, True))
            for method, path, body in (("GET", "/api/admin/classes", None), ("GET", "/api/admin/students", None),
                                       ("POST", "/api/admin/class/save", {"name": "11А"})):
                st, d, _ = self.creq(method, path, body, cookie=ck)
                self.assertEqual((st, d.get("need_email")), (403, True), path)
            self.assertEqual(self.creq("POST", "/api/admin/email/resend", {}, cookie=ck)[0], 429)
            # ошибся в адресе — исправил, письмо ушло на новый, старая ссылка больше не работает
            old_link = link_of(sent[-1][1])
            self.assertEqual(self.creq("POST", "/api/admin/email/change", {"email": "плохо"}, cookie=ck)[0], 400)
            st, d, _ = self.creq("POST", "/api/admin/email/change", {"email": "Pismova.I@example.ru"}, cookie=ck)
            self.assertEqual((st, d["email"]), (200, "pismova.i@example.ru"))
            wait_mail(4)
            self.assertEqual(sent[-1][0], "pismova.i@example.ru")
            self.assertEqual(self.req("POST", "/api/email/confirm", {"t": old_link})[0], 404)
            st, d = self.req("POST", "/api/email/confirm", {"t": link_of(sent[-1][1])})
            self.assertEqual((st, d["kind"]), (200, "t"))
            self.assertFalse(self.creq("GET", "/api/admin/me", cookie=ck)[1]["email_need"])
            self.assertEqual(self.creq("GET", "/api/admin/classes", cookie=ck)[0], 403)
            self.assertEqual(self.admin('POST', '/api/admin/teacher/moderate', {'id': me['id'], 'decision': 'approved'})[0], 200)
            self.assertEqual(self.creq("GET", "/api/admin/classes", cookie=ck)[0], 200)           # обе проверки пройдены
            self.assertEqual(self.creq("POST", "/api/admin/email/change", {"email": "x@example.ru"}, cookie=ck)[0], 409)
            # главный учитель сохраняет доступ для модерации
            self.assertFalse(self.admin("GET", "/api/admin/me")[1]["email_need"])
        # отсутствие SMTP не снимает обязательное подтверждение
        server.THROTTLE.fails.clear()
        st, d, ck2 = self.creq("POST", "/api/teacher/signup", {"name": "Безпочтова Анна", "email": "nomail@example.ru",
                                                               "password": "secret123", "accept": True}, ip="203.0.113.78")
        self.assertEqual((st, d["email_need"]), (200, True), d)
        self.assertEqual(self.creq("GET", "/api/admin/classes", cookie=ck2)[0], 403)
        server.delete_student(db, db.q("SELECT id FROM students WHERE login='pochtin'", one=True)["id"])
        db.x("DELETE FROM teachers WHERE email IN ('pismova.i@example.ru', 'nomail@example.ru')")
        server._CONFIRM_SENT.clear()

    def test_teacher_funnel_in_site_stats(self):
        db = server.APP.db
        db.x("DELETE FROM funnel")
        before = self.admin("GET", "/api/admin/site-stats")[1]["funnel"]["7"]
        for ip in ("198.51.100.1", "198.51.100.2", "198.51.100.3"):          # трое открыли главную
            c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
            c.request("GET", "/welcome", headers={"X-Forwarded-For": ip, "User-Agent": "funnel-test"})
            c.getresponse().read(); c.close()
        for ip in ("198.51.100.1", "198.51.100.2"):
            self.assertEqual(self.creq("POST", "/api/funnel", {"step": "teacher"}, ip=ip)[0], 200)
        self.creq("POST", "/api/funnel", {"step": "teacher"}, ip="198.51.100.1")              # повтор того же — не считается
        self.creq("POST", "/api/funnel", {"step": "student"}, ip="198.51.100.3")
        self.assertEqual(self.creq("POST", "/api/funnel", {"step": "hack"})[0], 400)
        server.THROTTLE.fails.clear()
        st, d, ck = self.creq("POST", "/api/teacher/signup", {"name": "Воронкова Анна", "email": "funnel@example.ru",
                                                              "password": "secret123", "accept": True}, ip="198.51.100.1")
        self.assertEqual(st, 200, d)
        f = self.admin("GET", "/api/admin/site-stats")[1]["funnel"]["7"]
        self.assertEqual((f["welcome"], f["teacher"], f["student"]), (3, 2, 1))
        self.assertEqual(f["signup"], before["signup"] + 1)
        self.assertEqual(f["confirmed"], before["confirmed"])       # регистрация не подтверждает почту
        db.x("DELETE FROM teachers WHERE email='funnel@example.ru'")
        db.x("DELETE FROM funnel")

    def test_economy_and_gifts_only_for_main_teacher(self):
        st, d = self.admin("POST", "/api/admin/teacher/save", {"name": "Экономова Ольга", "login": "econ2",
                                                                "password": "secret77", "invite": "ECON22"})
        self.assertEqual(st, 200, d)
        self.approve_fixture_teacher(d["id"])
        server.THROTTLE.fails.clear()
        st, d, ck = self.teacher_req("", "POST", "/api/admin/login", {"login": "econ2", "password": "secret77"})
        self.assertEqual(st, 200, d)
        cookie = ck.split(";")[0]
        self.teacher_req(cookie, "POST", "/api/admin/consent", {"accept": True})
        for method, path, body in (("GET", "/api/admin/gifts", None), ("GET", "/api/admin/econ", None), ("GET", "/api/admin/supply", None),
                                   ("GET", "/api/admin/gifts/student?id=1", None), ("POST", "/api/admin/gifts/give", {"all": True, "coins": 5}),
                                   ("POST", "/api/admin/gifts/remove", {"id": 1}), ("POST", "/api/admin/gifts/box", {"reset": True}),
                                   ("POST", "/api/admin/promo", {"stop": True}), ("POST", "/api/admin/thermo", {"mode": "auto"}),
                                   ("POST", "/api/admin/bank", {"delta": 5})):
            st, d, _ = self.teacher_req(cookie, method, path, body)
            self.assertEqual(st, 403, (path, d))
        self.assertEqual(self.admin("GET", "/api/admin/gifts")[0], 200)                      # главному — можно
        self.assertEqual(self.admin("GET", "/api/admin/econ")[0], 200)

    def test_visitors_seen_by_main_while_present(self):
        server.VISITS.rows.clear()
        self.assertEqual(self.creq("POST", "/api/visit", {"vid": "short", "role": "student", "stage": "login"})[0], 400)
        self.assertEqual(self.creq("POST", "/api/visit", {"vid": "a" * 16, "role": "student", "stage": "panel"})[0], 400)
        self.assertEqual(self.creq("POST", "/api/visit", {"vid": "b" * 16, "role": "guest", "stage": "panel"})[0], 403)  # не гость
        self.assertEqual(self.creq("POST", "/api/visit", {"vid": "s" * 16, "role": "student", "stage": "reg"})[0], 200)
        self.assertEqual(self.creq("POST", "/api/visit", {"vid": "t" * 16, "role": "teacher", "stage": "signup"})[0], 200)
        legacy, ck = self.legacy_guest()
        self.assertEqual(self.creq("POST", "/api/visit", {"vid": "g" * 16, "role": "guest", "stage": "panel"}, cookie=ck)[0], 200)
        st, v = self.admin("GET", "/api/admin/visitors")
        self.assertEqual(st, 200)
        self.assertEqual(sorted((x["role"], x["stage"]) for x in v["visitors"]),
                         [("guest", "panel"), ("student", "reg"), ("teacher", "signup")])
        self.assertTrue(next(x for x in v["visitors"] if x["role"] == "guest")["guest"])
        self.assertEqual(self.creq("GET", "/api/admin/visitors", cookie=ck)[0], 403)            # только главному
        self.creq("POST", "/api/visit", {"vid": "s" * 16, "role": "student", "stage": "reg", "leave": True})   # ушёл
        server.VISITS.rows["t" * 16]["last"] -= server.VISIT_TTL + 1                                         # замолчал
        self.assertEqual([x["role"] for x in self.admin("GET", "/api/admin/visitors")[1]["visitors"]], ["guest"])
        server.VISITS.rows.clear()

    def test_admin_ui_theme(self):
        self.assertEqual(self.admin("GET", "/api/admin/me")[1]["ui_theme"], "blue")
        self.assertEqual(self.admin("POST", "/api/admin/ui", {"theme": "nope"})[0], 400)
        st, d = self.admin("POST", "/api/admin/ui", {"theme": "violet"})
        self.assertEqual((st, d["theme"]), (200, "violet"))
        self.assertEqual(self.admin("GET", "/api/admin/me")[1]["ui_theme"], "violet")
        self.admin("POST", "/api/admin/ui", {"theme": "blue"})

    def test_assignment_archive_resend_and_together_sets(self):
        db = server.APP.db
        main = server.main_teacher()
        c1 = db.x("INSERT INTO classes(name, created, teacher_id) VALUES('Архив А', ?, ?)", (time.time(), main["id"]))
        c2 = db.x("INSERT INTO classes(name, created, teacher_id) VALUES('Архив Б', ?, ?)", (time.time(), main["id"]))
        a1 = db.x("INSERT INTO assignments(class_id,title,tasks,created,kind) VALUES(?,?,?,?,?)",
                  (c1, "Контрольная по пятым", json.dumps(["b:5", "b:6"]), time.time() - 100, "self"))
        tok = self.login("Архивов Андрей")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        db.x("INSERT INTO assignments(class_id,title,tasks,created,kind,student_id,batch) VALUES(?,?,?,?,?,?,?)",
             (c2, "Персональная: повтор", json.dumps(["b:6"]), time.time(), "practice", sid, "own:1"))
        st, d = self.admin("GET", "/api/admin/asg/all")
        self.assertEqual(st, 200, d)
        titles = [x["title"] for x in d["items"]]
        self.assertIn("Контрольная по пятым", titles)
        self.assertTrue(any(x["personal"] and x["class_name"] == "Архив Б" for x in d["items"]))
        self.assertEqual([x["title"] for x in self.admin("GET", "/api/admin/asg/all?q=" + quote("пятым"))[1]["items"]], ["Контрольная по пятым"])
        self.assertTrue(all(x["class_id"] == c2 for x in self.admin("GET", f"/api/admin/asg/all?class_id={c2}")[1]["items"]))
        st, t = self.admin("GET", f"/api/admin/asg/tasks?id={a1}")
        self.assertEqual((st, t["title"], [x["id"] for x in t["tasks"]]), (200, "Контрольная по пятым", ["b:5", "b:6"]))
        # отправить снова — другому классу
        st, r = self.admin("POST", "/api/admin/assignment/save", {"class_id": c2, "title": t["title"], "tasks": ["b:5", "b:6"], "kind": "self"})
        self.assertEqual(st, 200, r)
        self.assertEqual(db.q("SELECT COUNT(*) c FROM assignments WHERE class_id=? AND title=?", (c2, "Контрольная по пятым"), one=True)["c"], 1)
        # «Вместе»: подборки и их задания
        st, s = self.admin("POST", "/api/admin/together/new", {"students": [], "mode": "both"})
        self.assertEqual(st, 200, s)
        st, sets = self.admin("GET", f"/api/admin/together/tasks?id={s['id']}&kind=sets")
        self.assertTrue(any(x["id"] == a1 for x in sets["sets"]))
        st, ts = self.admin("GET", f"/api/admin/together/tasks?id={s['id']}&kind=sets&asg={a1}")
        self.assertEqual([x["id"] for x in ts["tasks"]], ["b:5", "b:6"])
        other = db.x("INSERT INTO teachers(name, login, pw, invite, is_main, created) VALUES('Чужой', 'alien', 'x', 'ALIEN1', 0, ?)", (time.time(),))
        c3 = db.x("INSERT INTO classes(name, created, teacher_id) VALUES('Чужой класс', ?, ?)", (time.time(), other))
        a3 = db.x("INSERT INTO assignments(class_id,title,tasks,created,kind) VALUES(?,?,?,?,?)", (c3, "Чужая", "[]", time.time(), "self"))
        self.assertEqual(self.admin("GET", f"/api/admin/asg/tasks?id={a3}")[0], 404)          # чужие подборки не видны
        self.assertNotIn("Чужая", [x["title"] for x in self.admin("GET", "/api/admin/asg/all")[1]["items"]])
        for cid in (c1, c2, c3):
            server.drop_class(db, cid)
        db.x("DELETE FROM teachers WHERE id=?", (other,))

    def test_forbes_all_teachers(self):
        # Forbes общий на весь сайт: ученики разных учителей видят друг друга и могут открыть профиль;
        # убранный из рейтингов в Forbes не попадает
        db = server.APP.db
        tokA, tokB = self.login("Общефорбсов Олег"), self.login("Чужефорбсова Чара")
        sidA = self.req("GET", "/api/me", token=tokA)[1]["sid"]
        sidB = self.req("GET", "/api/me", token=tokB)[1]["sid"]
        tid = db.x("INSERT INTO teachers(name, login, invite, created) VALUES('Второй учитель', 'second_forbes', 'inv-forbes-2', ?)",
                   (time.time(),))
        db.x("UPDATE students SET teacher_id=? WHERE id=?", (tid, sidB))      # Чара — у другого учителя
        for sid in (sidA, sidB):
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 5000))
        server._FORBES.clear()
        F = self.req("GET", "/api/forbes", token=tokA)[1]
        self.assertTrue({sidA, sidB} <= {r["sid"] for r in F["rich"]})
        st, prof = self.req("GET", f"/api/profile?sid={sidB}", token=tokA)
        self.assertEqual(st, 200, prof)
        db.x("UPDATE students SET no_rank=1 WHERE id=?", (sidB,))
        server._FORBES.clear()
        self.assertNotIn(sidB, {r["sid"] for r in self.req("GET", "/api/forbes", token=tokA)[1]["rich"]})
        self.assertEqual(self.req("GET", f"/api/profile?sid={sidB}", token=tokA)[0], 404)
        db.x("UPDATE students SET no_rank=0 WHERE id=?", (sidB,))
        server._FORBES.clear()

    def test_gift_ops_fee(self):
        # с покупки, улучшения и продажи сразу — комиссия до 5 % в банк (четверть комиссии рынка, вниз до целого)
        db = server.APP.db
        tok = self.login("Комиссаров Кузьма")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 5000))
        e = server.econ(db)
        self.assertEqual(e["op_fee"], min(0.05, round(e["fee"] / 4, 4)))
        self.assertEqual((server.op_fee({"fee": 0.2}), server.op_fee({"fee": 0.5}), server.op_cut(11, {"fee": 0.1})), (0.05, 0.05, 0))
        G = self.req("GET", "/api/gifts", token=tok)[1]
        price = next(c["price"] for c in G["catalog"] if c["id"] == "dragon")
        b0 = server.bank_balance(db)
        st, r = self.req("POST", "/api/gifts/buy", {"gift": "dragon"}, tok)
        self.assertEqual((st, r["game"]["coins"]), (200, G["coins"] - price))                    # цена для ученика та же
        self.assertEqual(server.bank_balance(db), b0 + server.op_cut(price, e))
        dragon = next(g for g in self.req("GET", "/api/gifts", token=tok)[1]["mine"] if g["gift"] == "dragon")
        b1 = server.bank_balance(db)
        st, r = self.req("POST", "/api/gifts/upgrade", {"id": dragon["id"]}, tok)
        self.assertEqual((st, r.get("fee")), (200, server.op_cut(dragon["up"], e)), r)
        self.assertEqual(server.bank_balance(db), b1 + r["fee"])
        sell = r["gift"]["sell"]
        coins, b2 = r["game"]["coins"], server.bank_balance(db)
        st, r = self.req("POST", "/api/gifts/sell", {"id": dragon["id"]}, tok)
        self.assertEqual((st, r["price"], r["game"]["coins"]), (200, sell, coins + sell))
        self.assertGreater(r["fee"], 0)
        self.assertEqual(server.bank_balance(db), b2 + r["fee"])
        # в журнале банка — одной строкой за день
        log = self.admin("GET", "/api/admin/econ")[1]["thermo"]["bank"]["log"]
        ops = [x for x in log if x["kind"] == "ops"]
        self.assertEqual(len([x for x in ops if fmt_day(x["ts"]) == fmt_day(time.time())]), 1)

    def test_sell_not_above_paid(self):
        # продажа сразу — не дороже, чем подарок достался: скупить одинаковые, поднять спрос и сдать дороже нельзя;
        # купленный на рынке дёшево — тоже от цены покупки; подешевел в магазине — от нынешней
        db = server.APP.db
        tokA, tokB = self.login("Скупов Семён"), self.login("Дешёвкин Данила")
        for t in (tokA, tokB):
            sid = self.req("GET", "/api/me", token=t)[1]["sid"]
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 3000))
        spent, seen = 0, []
        for _ in range(8):
            price = next(c["price"] for c in self.req("GET", "/api/gifts", token=tokA)[1]["catalog"] if c["id"] == "tea")
            self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": "tea"}, tokA)[0], 200)
            spent += price
            seen.append(price)
        self.assertGreaterEqual(seen[-1], seen[0])                                              # распроданность не дешевит
        teas = [g for g in self.req("GET", "/api/gifts", token=tokA)[1]["mine"] if g["gift"] == "tea"]
        paid = {r["id"]: r["paid"] for r in db.q("SELECT id, paid FROM gifts WHERE gift='tea' AND id IN (%s)" % ",".join(str(g["id"]) for g in teas))}
        self.assertEqual(sorted(paid.values()), sorted(seen))
        for g in teas:
            self.assertEqual(g["sell"], min(paid[g["id"]] - server.op_cut(paid[g["id"]], server.econ(db)), server.GIFT_BY["tea"][3]) * 90 // 100)
            nominal = server.GIFT_BY["tea"][3]
            self.assertEqual(g["mk_typ"], (max(paid[g["id"]], nominal) * g["guide"] + nominal // 2) // nominal)
        self.assertLess(sum(g["sell"] for g in teas), spent)
        # куплен на рынке дёшево — продать сразу можно только от цены покупки
        low = min(teas, key=lambda g: g["mk_start"])
        cheap, bn = low["id"], low["mk_start"] + 1
        self.assertEqual(self.req("POST", "/api/gifts/list", {"id": cheap, "buy_now": bn}, tokA)[0], 200)
        self.assertEqual(self.req("POST", "/api/gifts/mbuy", {"id": cheap}, tokB)[0], 200)
        gross = min(bn, next(c["price"] for c in self.req("GET", "/api/gifts", token=tokB)[1]["catalog"] if c["id"] == "tea"))
        mine = next(g for g in self.req("GET", "/api/gifts", token=tokB)[1]["mine"] if g["id"] == cheap)
        self.assertEqual(mine["sell"], math.floor(gross * 0.9))
        st, r = self.req("POST", "/api/gifts/sell", {"id": cheap}, tokB)
        self.assertEqual((st, r["price"], r["fee"]), (200, math.floor(gross * 0.9), gross - math.floor(gross * 0.9)))
        # подешевел в магазине — от нынешней цены; без цены покупки (от учителя, за труд) — не выше цены без спроса
        e1 = {"idx": 1.0}
        self.assertEqual(server.gift_sell_price("castle", None, e1, {}, {"castle": 0.8}, 1100), math.floor(880 * 0.9))
        self.assertEqual(server.gift_sell_price("castle", None, e1, {}, {"castle": 1.5}, None), math.floor(1100 * 0.9))
        self.assertEqual(server.gift_sell_price("castle", None, e1, {}, {"castle": 0.8}, None), math.floor(880 * 0.9))

    def test_no_rank(self):
        # учитель убирает ученика из рейтингов: нет его в ТОПах, лиге, Forbes и Эло, сам он смотрит как зритель;
        # вернуть — снова везде
        db = server.APP.db
        tokA, tokB = self.login("Рейтингов Рустам"), self.login("Невидимов Назар")
        sidA = self.req("GET", "/api/me", token=tokA)[1]["sid"]
        sidB = self.req("GET", "/api/me", token=tokB)[1]["sid"]
        now = time.time()
        for sid, k in ((sidA, 1), (sidB, 2)):
            for j in range(3):
                db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,?,1,?)",
                     (sid, now - 600 + j, f"nr:{sid}:{j}", 5 + k, 30 * 60000))
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, now, 500 * k))
            db.x("INSERT OR REPLACE INTO duel_elo(student_id, elo, games) VALUES(?,?,?)", (sid, 1000 + 50 * k, 3))
        server._LB_PEOPLE.clear()
        server._FORBES.clear()

        def seen(tok):                                         # сколько людей в рейтингах и есть ли у меня место
            lb = self.req("GET", "/api/leaderboard", token=tok)[1]
            fb = self.req("GET", "/api/forbes", token=tok)[1]
            B = lb["boards"]
            return {"week": B["week"]["total"], "league": B["league"]["total"], "forbes": len(fb["rich"]) if len(fb["rich"]) < 10 else None,
                    "me": B["week"]["me"] is not None, "spectator": lb["spectator"],
                    "ids": {p["sid"] for k in ("day", "week", "month") for p in B[k]["top"]} | {r["sid"] for r in fb["rich"]}}
        a0, b0 = seen(tokA), seen(tokB)
        self.assertTrue(b0["me"] and not b0["spectator"])
        st, d = self.admin("POST", "/api/admin/student/norank", {"id": sidB, "on": True})
        self.assertEqual((st, d["no_rank"]), (200, True))
        self.assertEqual(self.admin("GET", f"/api/admin/student?id={sidB}&from=0")[1]["student"]["no_rank"], 1)
        a1, b1 = seen(tokA), seen(tokB)
        self.assertEqual((a1["week"], a1["league"]), (a0["week"] - 1, a0["league"] - 1))   # в ТОПах и лиге — на одного меньше
        self.assertNotIn(sidB, a1["ids"] | b1["ids"])
        self.assertTrue(b1["spectator"] and not b1["me"])                               # сам — зритель: видит, но мест не занимает
        self.assertNotIn(sidB, [r["sid"] for r in server.forbes_data(db, server.main_teacher()["id"])["rows"]])   # и в Forbes
        self.assertNotIn(sidB, [r["sid"] for r in server.elo_board(db, server.main_teacher()["id"], sidA)["top"]])   # и в Эло
        self.assertEqual(self.admin("POST", "/api/admin/student/norank", {"id": sidB, "on": False})[0], 200)
        a2, b2 = seen(tokA), seen(tokB)
        self.assertEqual((a2["week"], b2["me"], b2["spectator"]), (a0["week"], True, False))
        self.assertIn(sidB, [r["sid"] for r in server.forbes_data(db, server.main_teacher()["id"])["rows"]])
        self.assertEqual(self.admin("POST", "/api/admin/student/norank", {"id": 999999, "on": True})[0], 404)

    def test_void_attempts(self):
        # в аккаунт зашёл кто-то другой: учитель отменяет ответы за промежуток (предпросмотр → в корзину), статистика
        # пересчитывается; «Вернуть» — всё как было; чужого ученика — нельзя
        db = server.APP.db
        tok = self.login("Взломов Валентин")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        now = time.time()
        def att(tid, n, score, ts):
            return db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms, answers) VALUES(?,?,?,?,?,?,?)",
                        (sid, ts, tid, n, score, 30 * 60000, json.dumps(["42"])))
        att("v:5", 5, 1, now - 7200)                                                    # сам решил раньше
        bad = [att(f"v:x{k}", 7, 0, now - 1500 + k * 30) for k in range(6)]            # чужие ошибки за 3 минуты
        att("v:8", 8, 1, now - 600)                                                     # снова сам
        g0 = server.game_summary(db, sid)
        st, P = self.admin("POST", "/api/admin/student/void", {"id": sid, "from": now - 1600, "to": now - 1300, "preview": True})
        self.assertEqual(st, 200, P)
        self.assertEqual((P["n"], P["ok"], P["bad"], P["nums"]), (6, 0, 6, [7]))
        self.assertEqual(db.q("SELECT COUNT(*) c FROM attempts WHERE student_id=?", (sid,), one=True)["c"], 8)  # предпросмотр ничего не трогает
        st, r = self.admin("POST", "/api/admin/student/void", {"id": sid, "from": now - 1600, "to": now - 1300})
        self.assertEqual((st, r["voided"]), (200, 6))
        left = [x["task_id"] for x in db.q("SELECT task_id FROM attempts WHERE student_id=? ORDER BY ts", (sid,))]
        self.assertEqual(left, ["v:5", "v:8"])
        d = self.admin("GET", f"/api/admin/student?id={sid}&from=0")[1]
        self.assertEqual([(v["n"], v["batch"]) for v in d["voids"]], [(6, r["batch"])])
        self.assertEqual(len(d["attempts"]), 2)
        self.assertEqual(len(self.req("GET", "/api/history", token=tok)[1]["h"]), 2)     # у ученика — тоже без них
        g1 = server.game_summary(db, sid)
        # пересчитано по журналу: «5 ошибок подряд, потом верно» было из-за чужих ошибок — достижение и его опыт ушли
        got = lambda g: {a["id"] for a in g["ach"] if a["got"]}
        self.assertIn("bug", got(g0))
        self.assertNotIn("bug", got(g1))
        self.assertLess(g1["xp"], g0["xp"])
        # вернуть — всё как было, с теми же id
        self.assertEqual(self.admin("POST", "/api/admin/student/void-undo", {"id": sid, "batch": r["batch"]})[1]["restored"], 6)
        self.assertEqual(sorted(x["id"] for x in db.q("SELECT id FROM attempts WHERE student_id=? AND n=7", (sid,))), sorted(bad))
        self.assertEqual(self.admin("GET", f"/api/admin/student?id={sid}&from=0")[1]["voids"], [])
        self.assertEqual(self.admin("POST", "/api/admin/student/void-undo", {"id": sid, "batch": r["batch"]})[0], 404)
        # ошибки ввода и чужой ученик
        self.assertEqual(self.admin("POST", "/api/admin/student/void", {"id": sid, "from": now, "to": now - 10})[0], 400)
        self.assertEqual(self.admin("POST", "/api/admin/student/void", {"id": sid, "from": now - 30 * 86400, "to": now})[0], 400)
        self.assertEqual(self.admin("POST", "/api/admin/student/void", {"id": sid, "from": now - 60, "to": now})[0], 400)  # пусто
        self.assertEqual(self.admin("POST", "/api/admin/student/void", {"id": 999999, "from": now - 60, "to": now})[0], 404)

    def test_js_errors(self):
        # ошибки JavaScript из браузера: без входа тоже; одна строка на ошибку, случаи — кто и на каком устройстве;
        # строка app.js — модулем src/app; лимит с адреса; главный учитель видит, отмечает «исправлено», повтор — «снова»
        db = server.APP.db
        server._JSERR_IP.clear()
        self.addCleanup(server._JSERR_IP.clear)
        appjs = server.HERE / "app.js"                                                  # сервер в тестах — во временной папке
        if not appjs.exists():
            shutil.copy(Path(__file__).resolve().parent.parent / "app.js", appjs)
            self.addCleanup(appjs.unlink)
        lines = appjs.read_text(encoding="utf-8").splitlines()
        mark = next(k for k, l in enumerate(lines, 1) if l.endswith("src/app/12c-gifts.js"))
        iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1"
        err = {"app": "site", "msg": "TypeError: x is undefined", "src": f"https://egeshka.ru/app.js?v=7:{mark + 10}:5",
               "stack": "TypeError\n at f (app.js:1:1)", "page": "/", "ver": "2.7.1"}
        self.assertEqual(self.req("POST", "/api/jserr", err, ua=iphone)[0], 200)
        tok = self.login("Сбойкин Степан")
        self.assertEqual(self.req("POST", "/api/jserr", err, tok)[1], {"ok": True})
        self.req("POST", "/api/jserr", {"app": "site", "msg": "Promise: boom", "stack": "Error: boom\n    at g (https://egeshka.ru/app.js?v=7:5:9)"})
        st, d = self.admin("GET", "/api/admin/jserr")
        self.assertEqual(st, 200, d)
        e = next(x for x in d["errors"] if x["msg"] == "TypeError: x is undefined")
        self.assertEqual((e["n"], e["src"], e["people"], e["fixed"]), (2, "src/app/12c-gifts.js:10", 1, False))
        self.assertIn(("Safari · iPhone", 1), [tuple(x) for x in e["devices"]])
        self.assertEqual([h["who"] for h in e["hits"]], ["Сбойкин С.", "не вошёл"])
        self.assertEqual(next(x for x in d["errors"] if x["msg"] == "Promise: boom")["src"], "src/app/01-core.js:4")
        self.assertEqual(self.admin("GET", "/api/admin/me")[1]["jserr_new"], 2)
        # просмотрел — новых нет; «исправлено», а потом снова — вернулась с пометкой
        self.assertEqual(self.admin("POST", "/api/admin/jserr", {"seen": True})[1]["new"], 0)
        d = self.admin("POST", "/api/admin/jserr", {"id": e["id"], "fixed": True})[1]
        self.assertTrue(next(x for x in d["errors"] if x["id"] == e["id"])["fixed"])
        self.req("POST", "/api/jserr", err)
        d = self.admin("GET", "/api/admin/jserr")[1]
        again = next(x for x in d["errors"] if x["id"] == e["id"])
        self.assertEqual((again["fixed"], again["again"], again["n"], d["new"]), (False, True, 3, 1))
        # не больше JSERR_PER_IP с одного адреса за 10 минут
        for k in range(server.JSERR_PER_IP):
            self.req("POST", "/api/jserr", dict(err, msg=f"spam {k}"), ip="10.9.9.9")
        self.assertEqual(self.req("POST", "/api/jserr", dict(err, msg="spam last"), ip="10.9.9.9")[1], {"ok": False})
        self.assertIsNone(db.q("SELECT id FROM js_errors WHERE msg='spam last'", one=True))

    def test_supply_model(self):
        # тиражи: по умолчанию 22000 / цена (круглым шагом); цена × дефицит × распроданность; редкость — по живому тиражу;
        # одному ученику — не больше 10 % тиража (не меньше 2)
        self.assertEqual([server.supply_cap0(k) for k in ("castle", "ufo", "dragon", "unicorn", "cake", "tea", "cookie")],
                         [20, 25, 30, 50, 220, 1000, 2000])
        self.assertEqual(server.supply_mult(20, 0, 20), 1.0)
        self.assertAlmostEqual(server.supply_mult(20, 10, 17), math.sqrt(20 / 17) * (1 + 0.5 * 10 / 17), places=3)   # замок ≈ ×1,4
        self.assertEqual(round(1100 * server.supply_mult(20, 10, 17)), 1544)
        self.assertEqual(server.supply_mult(20, 20, 1), server.SUPPLY_MULT)                                      # не больше ×4
        self.assertEqual([server.rarity_tier(v, server.SUPPLY_TIERS)[1] for v in (2000, 1000, 999, 220, 90, 39)],
                         ["Обычный", "Обычный", "Необычный", "Редкий", "Эпический", "Легендарный"])
        self.assertEqual((server.own_max(20), server.own_max(30), server.own_max(220), server.own_max(2000)), (2, 3, 22, 200))

    def test_supply_limits(self):
        # тираж кончился — в магазине не купить, в «🎲» не выпадает; одному ученику — не больше own_max; проданный сразу
        # сгорает: живой тираж меньше — цена выше; всё — в журнале и во вкладке «Тиражи»
        db = server.APP.db
        tokA, tokB = self.login("Тиражов Тимофей"), self.login("Лимитов Лука")
        sids = [self.req("GET", "/api/me", token=t)[1]["sid"] for t in (tokA, tokB)]
        self.addCleanup(lambda: [db.x("UPDATE students SET no_rank=1 WHERE id=?", (x,)) for x in sids])
        for sid in sids:
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 20000))
        gid = "telescope"
        before = server.gift_supply(db, fresh=True)[gid]
        old_cap = before["cap"]
        self.addCleanup(lambda: (db.x("UPDATE gift_supply SET cap=? WHERE gift=?", (old_cap, gid)), server._SUPPLY.update(t=0)))
        db.x("UPDATE gift_supply SET cap=? WHERE gift=?", (before["issued"] + 3, gid))
        sup = server.gift_supply(db, fresh=True)[gid]
        self.assertEqual((sup["left"], sup["own_max"]), (3, 2))
        p1 = next(c["price"] for c in self.req("GET", "/api/gifts", token=tokA)[1]["catalog"] if c["id"] == gid)
        for _ in range(2):
            self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": gid}, tokA)[0], 200)
        st, r = self.req("POST", "/api/gifts/buy", {"gift": gid}, tokA)
        self.assertEqual(st, 409)
        self.assertIn("больше одному ученику нельзя", r["error"])
        st, r = self.req("POST", "/api/gifts/buy", {"gift": gid, "to": sids[0]}, tokB)       # и подарить ему — тоже
        self.assertEqual(st, 409)
        p2 = next(c["price"] for c in self.req("GET", "/api/gifts", token=tokA)[1]["catalog"] if c["id"] == gid)
        self.assertGreater(p2, p1)                                                            # распроданность — дороже
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": gid}, tokB)[0], 200)
        st, r = self.req("POST", "/api/gifts/buy", {"gift": gid}, tokB)
        self.assertEqual(st, 409)
        self.assertIn("распродан", r["error"])
        self.assertEqual(self.admin("POST", "/api/admin/gifts/give", {"student_id": sids[1], "gift": gid})[0], 409)
        self.assertNotIn(gid, {server.gift_random(None, db)[0] for _ in range(400)})          # в «🎲» не выпадает
        # продал сразу — сгорел: живой тираж меньше, цена выше
        G = self.req("GET", "/api/gifts", token=tokA)[1]
        p3 = next(c["price"] for c in G["catalog"] if c["id"] == gid)
        self.assertEqual(G["supply"][gid]["left"], 0)
        mine = next(g for g in G["mine"] if g["gift"] == gid)
        self.assertEqual(self.req("POST", "/api/gifts/sell", {"id": mine["id"]}, tokA)[0], 200)
        G = self.req("GET", "/api/gifts", token=tokA)[1]
        self.assertGreater(next(c["price"] for c in G["catalog"] if c["id"] == gid), p3)
        self.assertEqual(G["supply"][gid]["live"], sup["live"] - 1)
        ev = [r["event"] for r in db.q("SELECT event FROM gift_log WHERE gift=? AND sid IN (?, ?) ORDER BY id", (gid, *sids))]
        self.assertEqual(ev, ["issue", "issue", "issue", "sell"])
        # вкладка «Тиражи»: по виду и по дням
        st, d = self.admin("GET", "/api/admin/supply?gift=" + gid)
        self.assertEqual(st, 200, d)
        row = next(x for x in d["rows"] if x["id"] == gid)
        self.assertEqual((row["cap"], row["left"], row["issued"] - before["issued"], row["burned"] - before["burned"]), (before["issued"] + 3, 0, 3, 1))
        self.assertGreaterEqual(row["sold"], 1)
        self.assertEqual(row["top"]["c"] >= 1, True)
        self.assertEqual(d["daily"][-1]["issue"] >= 3 and d["daily"][-1]["burn"] >= 1, True)
        self.assertIsNotNone(d["daily"][-1]["price"])

    def test_halloween_limited(self):
        # лимитки Хеллоуина: в магазине — только во время ивента, ровно HW_PRICE, одному — не больше own_max; улучшение за HW_UP —
        # наряд с картинкой и номером; в «🎲» — с шансом hw_box_chance (главный учитель меняет), учитель их не дарит
        db = server.APP.db
        tok = self.login("Тыквин Тихон")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        self.addCleanup(lambda: db.x("UPDATE students SET no_rank=1 WHERE id=?", (sid,)))
        self.addCleanup(lambda: db.setting("hw_box_chance", ""))
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 30000))
        gid = "hw_pumpkin"
        self.assertEqual({s["id"] for s in server.hw_skins(gid)} >= {"witch", "ghost", "frank", "king"}, True)
        with mock.patch.object(server, "HW_START", "2000-01-01"), mock.patch.object(server, "HW_END", "2000-01-02"):
            G = self.req("GET", "/api/gifts", token=tok)[1]
            self.assertEqual([x for x in G["hw"] if x["gift"].startswith("hw_")], [])
            st, r = self.req("POST", "/api/gifts/buy", {"gift": gid}, tok)
            self.assertEqual(st, 409)
            self.assertIn("больше не продаётся", r["error"])
        with mock.patch.object(server, "HW_START", "2000-01-01"), mock.patch.object(server, "HW_END", "2100-01-01"):
            G = self.req("GET", "/api/gifts", token=tok)[1]
            offer = next(x for x in G["hw"] if x["gift"] == gid)
            self.assertEqual((offer["price"], offer["up"], offer["cap"], offer["own_max"]), (server.HW_PRICE, server.HW_UP, 15, 2))
            self.assertTrue(offer["img"].endswith("gift_pumpkin.webp"))
            self.assertNotIn(gid, {c["id"] for c in G["catalog"]})                       # не в обычном каталоге
            coins = G["coins"]
            st, r = self.req("POST", "/api/gifts/buy", {"gift": gid}, tok)
            self.assertEqual(st, 200, r)
            self.assertEqual(r["game"]["coins"], coins - server.HW_PRICE)                 # без индекса цен
            G = self.req("GET", "/api/gifts", token=tok)[1]
            mine = next(g for g in G["mine"] if g["gift"] == gid)
            self.assertEqual((mine["hw"], mine["rar"]["k"], mine["up"], mine["sell"]), (True, "limited", server.HW_UP, (server.HW_PRICE - server.op_cut(server.HW_PRICE, server.econ(db))) * 90 // 100))
            self.assertEqual(self.req("GET", "/api/gifts/price?gift=" + gid, token=tok)[0], 404)
            # улучшение — наряд с картинкой
            st, r = self.req("POST", "/api/gifts/upgrade", {"id": mine["id"]}, tok)
            self.assertEqual(st, 200, r)
            self.assertEqual(r["price"], server.HW_UP)
            u = r["gift"]["uniq"]
            self.assertIn(u["skin"], {s["id"] for s in server.hw_skins(gid)})
            self.assertTrue(u["img"].startswith(server.HW_DIR) and u["st"] and u["n"] >= 1)
            self.assertIn(u["rar"]["k"], ("rare", "epic", "legend", "myth"))
            self.assertEqual(u["props"][0]["k"], "Наряд")
            self.assertGreater(r["gift"]["sell"], math.floor(server.HW_PRICE * server.SELL_SHARE))   # наряд добавляет цены
            # лимитка — «главная»: выше любого уникального, её наряд — ещё выше; у ника — первой
            self.assertGreater(server.gift_rank(gid), server.gift_rank("castle", "myth"))
            self.assertGreater(server.gift_rank(gid, "rare"), server.gift_rank(gid))
            first = server.gift_icons(db, sid)[0]
            self.assertTrue((first.get("u") or first).get("img"))
            # одному — не больше двух (10 % тиража, не меньше OWN_MIN)
            self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": gid}, tok)[0], 200)
            st, r = self.req("POST", "/api/gifts/buy", {"gift": gid}, tok)
            self.assertEqual(st, 409)
            self.assertIn("больше одному ученику нельзя", r["error"])
            # «🎲»: шанс по умолчанию; тыква — первой «полосой» шанса, маска — второй, у кого предел — не выпадает
            self.assertEqual(server.hw_box_chance(db), server.HW_BOX_CHANCE)
            self.assertEqual(server.hw_box_ev(0.1), 9.0)

            class Rng:
                def __init__(self, v):
                    self.v = v

                def random(self):
                    return self.v

                def choices(self, *a, **k):
                    return __import__("random").choices(*a, **k)
            ch = server.HW_BOX_CHANCE / 100
            tok2 = self.login("Масков Мирон")
            sid2 = self.req("GET", "/api/me", token=tok2)[1]["sid"]
            self.addCleanup(lambda: db.x("UPDATE students SET no_rank=1 WHERE id=?", (sid2,)))
            self.assertEqual(server.gift_random(Rng(ch * 0.5), db, hw_sid=sid2)[0], "hw_pumpkin")
            self.assertEqual(server.gift_random(Rng(ch * 1.5), db, hw_sid=sid2)[0], "hw_clown")
            self.assertNotIn(server.gift_random(Rng(ch * 2.5), db, hw_sid=sid2)[0], server.HW_BY)
            self.assertNotEqual(server.gift_random(Rng(ch * 0.5), db, hw_sid=sid)[0], "hw_pumpkin")   # у него уже две
            self.assertNotIn(server.gift_random(Rng(0), db)[0], server.HW_BY)                        # за труд — не выпадают
            # пока «🎲» крутился, маску раскупили — выпадает обычный подарок, тираж не превышен
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid2, time.time(), 1000))
            server._SUPPLY.update(t=0)
            with mock.patch.object(server, "HW_CAP", 0), \
                    mock.patch.object(server, "gift_random", side_effect=[server.GIFT_BY["hw_clown"], server.GIFT_BY["cookie"]]):
                st, r = self.req("POST", "/api/gifts/buy", {"gift": "box"}, tok2)
            server._SUPPLY.update(t=0)
            self.assertEqual((st, r.get("got")), (200, "cookie"), r)
            # главный учитель меняет шанс; учитель лимитки не дарит
            self.assertEqual(self.admin("POST", "/api/admin/gifts/box", {"hw_chance": 5})[0], 400)
            st, d = self.admin("POST", "/api/admin/gifts/box", {"hw_chance": 0.5})
            self.assertEqual((st, d["hw_chance"]), (200, 0.5))
            st, d = self.admin("GET", "/api/admin/gifts")
            self.assertEqual((d["box"]["hw"]["chance"], d["box"]["hw"]["set"], d["box"]["hw"]["ev"]), (0.5, True, 45.0))
            st, d = self.admin("POST", "/api/admin/gifts/box", {"hw_chance": 0, "reset": True})
            self.assertEqual(d["hw_chance"], server.HW_BOX_CHANCE)
            self.assertEqual(self.admin("POST", "/api/admin/gifts/give", {"student_id": sid2, "gift": gid})[0], 400)
            st, d = self.admin("GET", "/api/admin/supply")
            row = next(x for x in d["rows"] if x["id"] == gid)
            self.assertEqual((row["limited"], row["cap"]), (True, server.HW_CAP))
            # сожжённые и улучшенные лимитки делают оставшиеся дороже: √(тираж / живых)
            sup = server.gift_supply(server.APP.db, fresh=True)[gid]
            self.assertLess(sup["live"], server.HW_CAP)
            self.assertGreater(row["price"], server.HW_PRICE)

    def test_gift_price_chart(self):
        # график цены подарка: 30 точек (по дням и сейчас), в точке — цена на конец дня и покупки за неделю до неё
        db = server.APP.db
        tok = self.login("Графиков Гордей")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        self.assertEqual(self.req("GET", "/api/gifts/price?gift=ufo")[0], 401)
        self.assertEqual(self.req("GET", "/api/gifts/price?gift=nope", token=tok)[0], 404)
        self.assertEqual(self.req("GET", "/api/gifts/price?gift=" + server.LIMITED[0][0], token=tok)[0], 404)
        gid = db.x("INSERT INTO gifts(student_id, gift, ts, from_sid) VALUES(?, 'cookie', ?, ?)", (sid, time.time() - 20 * 86400, sid))
        server.glog(db, "issue", gid, "cookie", sid, 11, "shop", time.time() - 20 * 86400)
        ago = time.time() - 10 * 86400                                                  # 5 НЛО куплены 10 дней назад
        for _ in range(5):
            gid = db.x("INSERT INTO gifts(student_id, gift, ts, from_sid) VALUES(?, 'ufo', ?, ?)", (sid, ago, sid))
            server.glog(db, "issue", gid, "ufo", sid, 880, "shop", ago)
        server._PRICE_HIST.update(t=0)
        st, r = self.req("GET", "/api/gifts/price?gift=ufo", token=tok)
        self.assertEqual(st, 200, r)
        pts = r["pts"]
        # график — с открытия магазина (первой покупки), не дольше PRICE_DAYS дней
        opened = db.q("SELECT MIN(ts) t FROM gift_log WHERE event='issue'", one=True)["t"]
        self.assertLessEqual(len(pts), server.PRICE_DAYS)
        self.assertEqual(pts[0]["d"], max(time.strftime("%Y-%m-%d", time.localtime(opened)),
                                          (datetime.date.today() - datetime.timedelta(days=server.PRICE_DAYS - 1)).isoformat()))
        shop = next(c["price"] for c in self.req("GET", "/api/gifts", token=tok)[1]["catalog"] if c["id"] == "ufo")
        self.assertEqual(pts[-1]["p"], shop)                                            # последняя точка — цена сейчас
        k = len(pts) - 1 - 10                                                           # день покупки…
        self.assertEqual(pts[k]["n"] - pts[k - 1]["n"], 5)
        self.assertGreater(pts[k]["p"], pts[k - 1]["p"])                                # …с него НЛО дороже
        self.assertEqual(pts[k + 7]["n"], pts[k]["n"])                                  # выпущенные считаются навсегда
        self.assertGreaterEqual(pts[k + 7]["p"], pts[k]["p"])

    def test_market_rules(self):
        # Старт и выкуп свободные. Лот без ставок снимается по истечении выбранного срока.
        db = server.APP.db
        tokA, tokB = self.login("Рыночный Роман"), self.login("Лотов Лев")
        for t in (tokA, tokB):
            sid = self.req("GET", "/api/me", token=t)[1]["sid"]
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 3000))
        for _ in range(3):
            self.req("POST", "/api/gifts/buy", {"gift": "tulip"}, tokA)
        G = self.req("GET", "/api/gifts", token=tokA)[1]
        tl = [g for g in G["mine"] if g["gift"] == "tulip"]
        self.assertIsNotNone(tl[0]["mk_typ"])
        self.assertEqual((G["auc_hours"], G["auc_hours_set"]), (24, [1, 6, 24]))
        offer = tl[0]
        for fields in ({"start": 0}, {"start": -1}, {"buy_now": -3}, {"start": 1.5}, {"buy_now": "1.5"},
                       {"start": True}, {"buy_now": 2**63}, {"start": 10, "buy_now": 9}):
            with self.subTest(fields=fields):
                self.assertEqual(self.req("POST", "/api/gifts/list", {"id": offer["id"], **fields}, tokA)[0], 400)
        opening = 50_001
        status, lot = self.req("POST", "/api/gifts/list", {"id": offer["id"], "start": opening, "buy_now": opening}, tokA)
        self.assertEqual((status, lot["start"], lot["buy_now"]), (200, opening, opening))
        st, err = self.req("POST", "/api/gifts/mbuy", {"id": offer["id"], "price": opening}, tokB)
        self.assertEqual(st, 400)
        self.assertIn("Не хватает монет", err["error"])
        self.assertEqual(db.q("SELECT listed, bid_n FROM gifts WHERE id=?", (offer["id"],), one=True)[:], (opening, 0))
        inv = self.req("GET", "/api/gifts", token=tokA)[1]
        self.assertEqual(next(g["worth"] for g in inv["mine"] if g["id"] == offer["id"]), offer["worth"])
        self.assertEqual(self.req("POST", "/api/gifts/unlist", {"id": offer["id"]}, tokA)[0], 200)

        for g, p in ((tl[0], 1), (tl[1], 60)):
            self.assertEqual(self.req("POST", "/api/gifts/list", {"id": g["id"], "start": p, "buy_now": p}, tokA)[0], 200)
            status, sale = self.req("POST", "/api/gifts/mbuy", {"id": g["id"], "price": p}, tokB)
            self.assertEqual((status, sale["bought"], sale["price"]), (200, True, p))
        server._MKT_TYP.update(day=None)
        G = self.req("GET", "/api/gifts", token=tokA)[1]
        last = next(g for g in G["mine"] if g["id"] == tl[2]["id"])
        self.assertIsNotNone(last["mk_typ"])
        # торги на час (можно 1, 6 или 24 ч, другое — сутки); кончились без ставок — лот снят сам, подарок у продавца
        self.req("POST", "/api/gifts/list", {"id": last["id"], "price": 45, "hours": 1}, tokA)
        mk = next(x for x in self.req("GET", "/api/gifts", token=tokB)[1]["market"] if x["id"] == last["id"])
        self.assertEqual(round(mk["until"] - mk["ts"]), 3600)
        db.x("UPDATE gifts SET auc_end=? WHERE id=?", (time.time() - 1, last["id"]))
        G = self.req("GET", "/api/gifts", token=tokB)[1]
        self.assertNotIn(last["id"], [x["id"] for x in G["market"]])
        self.assertIsNone(db.q("SELECT listed FROM gifts WHERE id=?", (last["id"],), one=True)["listed"])
        self.assertEqual(self.req("POST", "/api/gifts/mbuy", {"id": last["id"], "price": 45}, tokB)[0], 404)
        self.assertIn(last["id"], [g["id"] for g in self.req("GET", "/api/gifts", token=tokA)[1]["mine"]])

    def test_auction(self):
        # Аукцион со стартом по умолчанию. Перебитую ставку возвращают вместе со сбором.
        # итог — подарок лидеру, продавцу — ставка минус 2,5 %, с покупателя — ставка плюс 2,5 % (замораживается вместе со ставкой)
        db = server.APP.db
        toks = [self.login(n) for n in ("Аукционов Артём", "Ставкин Семён", "Торгов Тимур")]
        sids = [self.req("GET", "/api/me", token=t)[1]["sid"] for t in toks]
        self.addCleanup(lambda: [db.x("UPDATE students SET no_rank=1 WHERE id=?", (x,)) for x in sids])   # не теснить чужие тесты в рейтинге
        for sid in sids:
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 3000))
        tA, tB, tC = toks
        self.req("POST", "/api/gifts/buy", {"gift": "cake"}, tA)
        g = next(x for x in self.req("GET", "/api/gifts", token=tA)[1]["mine"] if x["gift"] == "cake")
        st, r = self.req("POST", "/api/gifts/list", {"id": g["id"]}, tA)
        self.assertEqual((st, r["start"], r["buy_now"], r["hours"]), (200, g["sell"], None, 24))
        start = r["start"]
        coins = {t: self.req("GET", "/api/gifts", token=t)[1]["coins"] for t in toks}
        mk = next(x for x in self.req("GET", "/api/gifts", token=tB)[1]["market"] if x["id"] == g["id"])
        self.assertEqual((mk["start"], mk["bid"], mk["next"], mk["bids"]), (start, None, start, 0))
        self.assertEqual(self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": start - 1}, tB)[0], 409)
        self.assertEqual(self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": start}, tA)[0], 404)       # свой лот
        st, r = self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": start}, tB)
        bf = server.buy_fee
        self.assertEqual((st, r["bought"], r["game"]["coins"]), (200, False, coins[tB] - start - bf(start)))     # заморожено со сбором
        self.assertEqual(self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": start * 2}, tB)[0], 409)   # и так выше всех
        self.assertEqual(self.req("POST", "/api/gifts/unlist", {"id": g["id"]}, tA)[0], 409)                     # есть ставки
        need = start + 1
        mk = next(x for x in self.req("GET", "/api/gifts", token=tC)[1]["market"] if x["id"] == g["id"])
        self.assertEqual((mk["next"], mk["lead"]), (need, False))
        self.assertEqual(self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": need - 1}, tC)[0], 409)
        # за 2 минуты до конца — торги продлеваются до 5 минут
        db.x("UPDATE gifts SET auc_end=? WHERE id=?", (time.time() + 120, g["id"]))
        st, r = self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": need}, tC)
        self.assertEqual(st, 200)
        self.assertGreater(db.q("SELECT auc_end FROM gifts WHERE id=?", (g["id"],), one=True)["auc_end"], time.time() + 290)
        # перебитому — ₿ вернулись и уведомление
        self.assertEqual(self.req("GET", "/api/gifts", token=tB)[1]["coins"], coins[tB])
        news = self.req("GET", "/api/me", token=tB)[1]["coin_news"]
        self.assertEqual([(c["reason"], c["delta"]) for c in news], [("bidback", start + bf(start))])
        self.assertIn("перебили", news[0]["note"])
        # торги кончились — подарок у лидера, продавцу ставка минус комиссия, комиссия — в банк
        b0, fee = server.bank_balance(db), math.ceil(need * server.MARKET_FEE_SELL)
        db.x("UPDATE gifts SET auc_end=? WHERE id=?", (time.time() - 1, g["id"]))
        server.market_expire(db)
        self.assertEqual(server.bank_balance(db), b0 + fee + bf(need))
        self.assertEqual(self.req("GET", "/api/gifts", token=tA)[1]["coins"], coins[tA] + need - fee)
        GC = self.req("GET", "/api/gifts", token=tC)[1]
        won = next(x for x in GC["mine"] if x["id"] == g["id"])
        self.assertEqual((won["market"], won["listed"], GC["coins"]), ("Аукционов А.", None, coins[tC] - need - bf(need)))
        self.assertEqual([x for x in GC["ledger"] if x["reason"] in ("bid", "mbuy")][0]["reason"], "mbuy")
        self.assertEqual(db.q("SELECT seen FROM gifts WHERE id=?", (g["id"],), one=True)["seen"], 0)            # победителю — уведомление
        # «купить сразу»: ставка лидера возвращается, сделка тут же; ставка не выше «купить сразу»
        self.req("POST", "/api/gifts/buy", {"gift": "cake"}, tA)
        h = next(x for x in self.req("GET", "/api/gifts", token=tA)[1]["mine"] if x["gift"] == "cake" and x["id"] != g["id"])
        bn = h["mk_start"] + 50
        self.assertEqual(self.req("POST", "/api/gifts/list", {"id": h["id"], "buy_now": bn}, tA)[0], 200)
        self.req("POST", "/api/gifts/bid", {"id": h["id"], "amount": h["mk_start"]}, tB)
        cB = self.req("GET", "/api/gifts", token=tB)[1]["coins"]
        st, r = self.req("POST", "/api/gifts/bid", {"id": h["id"], "amount": bn + 100}, tC)
        self.assertEqual((st, r["bought"], r["price"]), (200, True, bn))
        self.assertEqual(self.req("GET", "/api/gifts", token=tB)[1]["coins"], cB + h["mk_start"] + bf(h["mk_start"]))
        self.assertEqual(db.q("SELECT student_id FROM gifts WHERE id=?", (h["id"],), one=True)["student_id"], sids[2])
        # В журнале конкуренции фиксируется вторая ставка плюс один шаг.
        deals = db.q("SELECT price, signal, bidders FROM market_deals WHERE gift_id IN (?, ?) ORDER BY id", (g["id"], h["id"]))
        self.assertEqual([tuple(d) for d in deals], [(need, need, 2), (bn, h["mk_start"] + 1, 2)])
        # перепродать сразу нельзя, выкупить свой проданный — тоже
        self.assertEqual(self.req("POST", "/api/gifts/list", {"id": g["id"]}, tC)[0], 409)
        db.x("UPDATE gifts SET market_ts=? WHERE id=?", (time.time() - 49 * 3600, g["id"]))
        self.assertEqual(self.req("POST", "/api/gifts/list", {"id": g["id"]}, tC)[0], 200)
        st, r = self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": 10 ** 4}, tA)
        self.assertEqual(st, 409)
        self.assertIn("недавно продал", r["error"])
        for invalid in (0, -4, 1.5, True, 2**63):
            self.assertEqual(self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": invalid}, tB)[0], 400)
        status, err = self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": 50_001}, tB)
        self.assertEqual(status, 400)
        self.assertIn("Не хватает монет", err["error"])
        self.assertEqual(self.req("POST", "/api/gifts/bid", {"id": g["id"], "amount": 2000}, tB)[0], 200)

    def test_auction_leader_applies_held_balance_at_checkout(self):
        db = server.APP.db
        seller, buyer = self.login("Ценин Продавец"), self.login("Ценин Покупатель")
        sa, sb = [self.req("GET", "/api/me", token=t)[1]["sid"] for t in (seller, buyer)]
        self.assertEqual(self.admin("POST", "/api/admin/gifts/give", {"student_id": sa, "gift": "cake"})[0], 200)
        gift = self.req("GET", "/api/gifts", token=seller)[1]["mine"][0]
        gid, bid = gift["id"], 25_001
        price = 50_001
        total = price + server.buy_fee(price)
        db.x("INSERT INTO coins(student_id,ts,delta,reason) VALUES(?,?,?,'grant')", (sb, time.time(), total))
        self.assertEqual(self.req("POST", "/api/gifts/list", {"id": gid, "buy_now": price}, seller)[0], 200)
        self.assertEqual(self.req("POST", "/api/gifts/bid", {"id": gid, "amount": bid}, buyer)[0], 200)
        wallet = self.req("GET", "/api/gifts", token=buyer)[1]
        lot = next(m for m in wallet["market"] if m["id"] == gid)
        held = bid + server.buy_fee(bid)
        self.assertEqual((lot["reserved"], wallet["coins"]), (held, total - held))
        self.assertEqual(self.req("POST", "/api/gifts/mbuy", {"id": gid, "price": price + 1}, buyer)[0], 409)
        status, bought = self.req("POST", "/api/gifts/mbuy", {"id": gid, "price": price}, buyer)
        self.assertEqual((status, bought["price"], bought["game"]["coins"]), (200, price, 0))
        payments = db.q("SELECT reason,delta FROM coins WHERE gift_id=? AND student_id=? ORDER BY id", (gid, sb))
        self.assertEqual([tuple(r) for r in payments], [("mbuy", -total)])
        self.assertEqual(db.q("SELECT price FROM market_deals WHERE gift_id=?", (gid,), one=True)["price"], price)
        self.assertEqual(self.req("POST", "/api/gifts/mbuy", {"id": gid, "price": price}, buyer)[0], 404)

    def test_market_valuation(self):
        db = server.APP.db
        saved = {table: [tuple(r) for r in db.q("SELECT * FROM " + table)]
                 for table in ("market_deals", "gift_quote_history", "gift_market_cover")}
        def restore():
            for table, rows in saved.items():
                db.x("DELETE FROM " + table)
                for row in rows:
                    db.x("INSERT INTO " + table + " VALUES(" + ",".join("?" * len(row)) + ")", row)
            server.invalidate_economy()
        self.addCleanup(restore)
        for table in saved:
            db.x("DELETE FROM " + table)
        now = time.time()
        # комиссия продавца с переплаты: до 1,5 рыночных цен — обычная, выше — не меньше 30 %; с покупателя — 2,5 % сверху
        self.assertEqual(server.market_fee_amt(150, 0.1, 100), 15)
        self.assertEqual(server.market_fee_amt(250, 0.1, 100), 15 + 30)
        self.assertEqual((server.buy_fee(200), server.buy_fee(201)), (5, 6))
        big_price = 9_000_000_000_000_001
        self.assertEqual(server.buy_fee(big_price), (big_price + 39) // 40)
        self.assertEqual(server.market_fee_amt(big_price, 0.025, 100), 4 + ((big_price - 150) * 3 + 9) // 10)

        # Используем цены исполненных сделок, в том числе старых выкупов без конкурентов.
        token = self.login("Оценкин Ученик")
        gid = "cake"
        def sale(gift_id, seller, buyer, price, days, key=gid):
            db.x("""INSERT INTO market_deals(gift_id, ts, gift, mkey, tier, price, signal, ref, seller, buyer, bidders)
                    VALUES(?,?,?,?,?,?,10,100,?,?,1)""",
                 (gift_id, now - days * 86400, gid, key, "u:rare" if ":" in key else server.gift_rarity(gid)["k"],
                  price, seller, buyer))
        url = "/api/gifts/price?market=1&gift=" + gid
        db.x("DELETE FROM market_deals")
        db.x("DELETE FROM gift_quote_history")
        server._MKT_TYP.update(day=None)
        self.assertEqual(self.req("GET", url)[0], 401)
        self.assertEqual(self.req("GET", url, token=token)[1]["source"], "catalog")
        self.assertEqual(self.req("GET", url + "&tier=unknown", token=token)[0], 404)
        self.assertEqual(self.req("GET", "/api/gifts/price?market=1&gift=" + next(iter(server.HW_BY)), token=token)[0], 200)
        sale(11, 1, 2, 90, 31)                         # вне окна
        sale(12, 1, 3, 900, 5)                         # эта пара потом поменялась местами
        sale(13, 4, 5, 110, 9)
        sale(14, 6, 7, 130, 9)
        sale(15, 3, 1, 180, 1)
        sale(16, 8, 9, 200, 1)
        sale(17, 3, 1, 500, 0, gid + ":rare")         # другой вид оценки
        server._MKT_TYP.update(day=None)
        st, stats = self.req("GET", url, token=token)
        self.assertEqual((st, stats["source"], stats["count"], stats["last"]["p"]), (200, "sales", 4, 200))
        self.assertEqual([(p["p"], p["n"]) for p in stats["pts"]], [(120, 2), (190, 2)])
        self.assertEqual(stats["week"], {"previous": 120, "current": 190})
        self.assertEqual(self.req("GET", url + "&tier=rare", token=token)[1]["last"]["p"], 500)
        mv = server.market_vals(db)
        self.assertEqual(mv["prices"][gid], 123)  # каталог 99, дневной шаг 24
        self.assertEqual(server.market_chg(gid, None, mv), round(190 / 120, 4))
        # Котировка не меняется от покупок в магазине, цены объявления и покупок одного участника.
        self.assertEqual(server.market_est(gid, None, {"idx": 3}, {gid: 4}, None, mv), 123)
        for k in range(7):
            sale(100 + k, 200 + k, 300, 280, 0, gid + ":epic")
        server._MKT_TYP.update(day=None)
        mv = server.market_vals(db)
        self.assertNotIn(gid + ":epic", mv["prices"])
        # Старый дешёвый экземпляр и недавняя покупка оцениваются одинаково, а защита действует при выкупе.
        sid = self.req("GET", "/api/me", token=token)[1]["sid"]
        old_id = db.x("INSERT INTO gifts(student_id, gift, ts, from_sid, paid) VALUES(?,?,?,?,?)",
                      (sid, gid, now - 3 * 86400, sid, 40))
        new_id = db.x("INSERT INTO gifts(student_id, gift, ts, from_sid, paid) VALUES(?,?,?,?,?)", (sid, gid, now, sid, 40))
        server.invalidate_economy()
        unpaid = self.req("GET", "/api/gifts", token=token)[1]
        self.assertEqual(next(g["sell"] for g in unpaid["mine"] if g["id"] == old_id), 36)
        alive = server.gift_supply(db)[gid]["alive"]
        db.x("INSERT INTO gift_market_cover VALUES(?,?)", (gid, 83 * alive))
        server.invalidate_economy()
        inv = self.req("GET", "/api/gifts", token=token)[1]
        rows = {g["id"]: g for g in inv["mine"]}
        self.assertEqual((rows[old_id]["mk_typ"], rows[new_id]["mk_typ"]), (123, 123))
        self.assertEqual((rows[old_id]["sell"], rows[new_id]["sell"]), (110, 36))
        self.assertEqual(rows[old_id]["paid"], 40)
        self.assertIsNone(rows[old_id]["market_payout_at"])
        self.assertEqual(rows[new_id]["market_payout_at"], now + 48 * 3600)
        # При перепродаже уже уникального подарка редкость не добавляется к цене покупки дважды.
        unique = {"rar": {"k": "rare"}}
        quotes = {"prices": {gid + ":rare": 250}, "confirmed": {gid + ":rare"}, "premium": {gid: 210}}
        for acquired, expected in ((now, 36), (now - 3 * 86400, 225)):
            self.assertEqual(server.gift_sell_price(gid, unique, {"idx": 1}, {}, {}, 40, None, quotes,
                                                   now - 60 * 86400, acquired), expected)
        self.assertEqual(inv["value"]["worth"], rows[new_id]["worth"] * 2)
        self.assertEqual(self.req("GET", f"/api/profile?sid={sid}", token=token)[1]["gift_value"]["worth"], inv["value"]["worth"])
        self.assertGreaterEqual(next(g["price"] for g in inv["catalog"] if g["id"] == gid), 123)
        self.assertEqual(self.req("POST", "/api/gifts/sell", {"id": old_id, "price": 36}, token=token)[0], 409)
        st, sale_result = self.req("POST", "/api/gifts/sell", {"id": old_id, "price": 110}, token=token)
        self.assertEqual((st, sale_result["price"], sale_result["game"]["coins"]), (200, 110, inv["coins"] + 110))
        tomorrow = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()
        tomorrow_price = server.market_vals(db, tomorrow)["prices"][gid]
        self.assertEqual(tomorrow_price, 123)
        self.assertEqual(db.q("SELECT amount FROM gift_market_cover WHERE gift=?", (gid,), one=True)["amount"], 83 * (alive - 1))
        self.assertEqual(db.q("SELECT delta FROM bank WHERE reason='redeem' ORDER BY id DESC LIMIT 1", one=True)["delta"], -83)
        sale(151, 201, 202, 190, -1)
        server.invalidate_economy()
        next_quote = server.market_vals(db, tomorrow)["prices"][gid]
        self.assertTrue(tomorrow_price < next_quote <= 153)
        later = (datetime.date.today() + datetime.timedelta(days=40)).isoformat()
        self.assertEqual(server.market_vals(db, later)["prices"][gid], next_quote)

    def test_box_gift_market_fee(self):
        # выпавший в «🎲» подарок продаётся на рынке с той же комиссией, что и остальные: 2,5 % с продавца и 2,5 % с покупателя
        db = server.APP.db
        tokA, tokB = self.login("Коробкин Кирилл"), self.login("Перекупов Пётр")
        sidA = self.req("GET", "/api/me", token=tokA)[1]["sid"]
        sidB = self.req("GET", "/api/me", token=tokB)[1]["sid"]
        for sid in (sidA, sidB):
            db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 3000))
        price, b00 = self.req("GET", "/api/gifts", token=tokA)[1]["box"], server.bank_balance(db)
        st, r = self.req("POST", "/api/gifts/buy", {"gift": "box"}, tokA)
        self.assertEqual(st, 200, r)
        box_fee = server.op_cut(price, server.econ(db))
        self.assertEqual(server.bank_balance(db), b00 + box_fee)
        self.assertEqual(db.q("SELECT delta FROM bank WHERE reason='box' ORDER BY id DESC LIMIT 1", one=True)["delta"], box_fee)
        self.req("POST", "/api/gifts/buy", {"gift": "cake"}, tokA)
        G = self.req("GET", "/api/gifts", token=tokA)[1]
        box = next(g for g in G["mine"] if g["box"])
        cake = next(g for g in G["mine"] if g["gift"] == "cake" and not g["box"])
        self.assertEqual((box["fee"], cake["fee"], G["market_fee"], G["buy_fee"]), (0.025, 0.025, 0.025, 0.025))
        p1 = box["mk_start"] + 7
        st, r = self.req("POST", "/api/gifts/list", {"id": box["id"], "price": p1}, tokA)
        sf = server.market_fee_amt(p1, server.MARKET_FEE_SELL, box["mk_ref"])
        self.assertEqual((st, r["get"]), (200, p1 - sf))
        b0 = server.bank_balance(db)
        st, r = self.req("POST", "/api/gifts/mbuy", {"id": box["id"], "price": p1}, tokB)
        self.assertEqual((st, r["fee"]), (200, sf + server.buy_fee(p1)))
        self.assertEqual(server.bank_balance(db), b0 + sf + server.buy_fee(p1))
        # «🎲 Случайный» от учителя — тоже из «🎲»; выбранный учителем — нет
        self.admin("POST", "/api/admin/gifts/give", {"student_id": sidA, "gift": "random"})
        self.admin("POST", "/api/admin/gifts/give", {"student_id": sidA, "gift": "tea"})
        kinds = [r["kind"] for r in db.q("SELECT kind FROM gifts WHERE student_id=? AND from_teacher IS NOT NULL ORDER BY id", (sidA,))]
        self.assertEqual(kinds, ["box", None])

    def test_fire_bonus(self):
        # огонёк — коэффициент: +1 % за день к опыту и ₿ за задания — по огоньку в момент решения; до версии — без бонуса
        db = server.APP.db
        tok = self.login("Жаров Женя")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        today = datetime.datetime.combine(datetime.date.today(), datetime.time()).timestamp() + 3600
        old = db.setting("fire_bonus_since")
        db.setting("fire_bonus_since", str(today - 10 * 86400))
        server._SINCE.clear()
        self.addCleanup(server._SINCE.clear)
        self.addCleanup(db.setting, "fire_bonus_since", old)
        seq = iter(range(1000))

        def att(n, ts):
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,?,1,?)",
                 (sid, ts, f"f:{next(seq)}", n, 30 * 60000))
        for d in (3, 2, 1):                                     # три дня подряд по три задания — огонёк 3
            for k in range(3):
                att(10, today - d * 86400 + k * 60)
        att(27, today)                                          # сегодня первое: огонёк ещё 3 — +3 %
        att(10, today + 60)
        att(27, today + 120)                                    # третье за день: день засчитан, огонёк 4 — +4 %
        g = server.game_summary(db, sid)
        self.assertEqual((g["fire"], g["fire_bonus"]), (4, 4))
        log = {(x["v"], x["why"]) for x in g["xplog"]}
        xp27 = server.task_xp(27, None)
        self.assertIn((math.floor(xp27 * 1.03 + 0.5), "№27 — решено · 🔥+3%"), log)
        self.assertIn((math.floor(xp27 * 1.04 + 0.5), "№27 — решено · 🔥+4%"), log)
        self.assertTrue(any(w == "№10 — решено" for v, w in log))          # в первый день огонька ещё нет — без бонуса
        # до версии бонуса — без него; огонёк больше 30 дней — не больше +30 %
        db.setting("fire_bonus_since", str(today + 86400))
        server._SINCE.clear()
        self.assertFalse(any("🔥" in x["why"] for x in server.game_summary(db, sid)["xplog"]))
        tok2 = self.login("Пламенев Пётр")
        sid = self.req("GET", "/api/me", token=tok2)[1]["sid"]
        for d in range(40, 0, -1):
            for k in range(3):
                att(1, today - d * 86400 + k * 60)
        g = server.game_summary(db, sid)
        self.assertEqual((g["fire"], g["fire_bonus"]), (40, 0))                 # версия ещё «не вышла»
        db.setting("fire_bonus_since", str(today - 50 * 86400))
        server._SINCE.clear()
        self.assertEqual(server.game_summary(db, sid)["fire_bonus"], 30)

    def test_task_and_work_btc(self):
        db = server.APP.db
        tok = self.login("Бонусный Борис")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        now = time.time()
        since, old = now - 3600, db.setting("task_btc_since")     # «версия вышла» час назад
        db.setting("task_btc_since", str(since))
        old_fire = db.setting("fire_bonus_since")                  # бонус огонька здесь не нужен — проверяется отдельно
        db.setting("fire_bonus_since", str(now + 86400))
        server._SINCE.clear()
        self.addCleanup(server._SINCE.clear)
        self.addCleanup(db.setting, "task_btc_since", old)
        self.addCleanup(db.setting, "fire_bonus_since", old_fire)
        seq = iter(range(100))

        def att(tid, n, score=1.0, spent=30 * 60000, reason="", grp=None, exam=None, ts=None):     # полчаса — дольше любого минимума
            db.x("""INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms, reason, grp, exam)
                    VALUES(?,?,?,?,?,?,?,?,?)""", (sid, ts or time.time() + next(seq) / 1000, tid, n, score, spent, reason, grp, exam))
        att("x:22", 22, ts=since - 60)                 # решено до обновления — без бонуса
        att("x:10", 10)                                # №10 — 25 % от номера: 2,5 ₿
        att("x:10", 10)                                # повтор решённого — ничего
        att("x:26", 26)                                # 50 ₿
        att("x:27", 27, score=0.5)                     # со 2-й попытки — половина от 40
        for k, n in ((1, 19), (2, 20), (3, 21)):       # игра 19–21 — 5 ₿ за все три вопроса
            att(f"x:g{k}", n, grp="x:g")
        att("x:24", 24, spent=5000)                    # быстрее минуты — не засчитано
        att("x:25", 25, reason="work")                 # из самостоятельной — она считается целиком
        att("x:23", 23, exam="e1")                     # из варианта — у варианта свой бонус
        g = server.game_summary(db, sid)
        self.assertEqual(g["task_coins"], math.floor(server.TASK_BTC[10] + server.TASK_BTC[26] + server.TASK_BTC[27] / 2 + sum(server.TASK_BTC[n] for n in (19, 20, 21))))
        self.assertEqual(g["btc_fast"], 1)                              # ответ быстрее 30 секунд — ещё и −1 ₿
        self.assertEqual((g["coins"], g["exam_coins"]), (g["mined"] + g["task_coins"] - 1, 0))
        # самостоятельная — как вариант: полный вариант по тестовому баллу, короче — по проценту и пропорционально
        self.assertEqual(server.work_btc([(n, 1) for n in range(1, 28)]), 100)               # 29 первичных — 100 баллов
        self.assertEqual(server.work_btc([(n, 1 if n <= 14 else 0) for n in range(1, 28)]), 30)   # 14 первичных — 62 балла
        self.assertEqual(server.work_btc([(5, 1)] * 10), math.floor(100 * 10 / 27))
        self.assertEqual(server.work_btc([]), 0)
        aid = db.x("INSERT INTO assignments(class_id, title, tasks, created, kind, strict) VALUES(0, 'Самостоятельная', '[]', ?, 'self', 1)", (now,))
        db.x("INSERT INTO asg_runs(asg_id, student_id, started, finished, result) VALUES(?,?,?,?,?)",
             (aid, sid, now - 900, now, json.dumps({"b:5": 1, "fip:02143E": 1, "b:6": 0, "b:27": 0.5})))
        g = server.game_summary(db, sid)
        self.assertEqual(g["exam_coins"], math.floor(30 * 4 / 27))      # 62,5 % → уровень 60+, 4 задания из 27
        w = self.admin("GET", f"/api/admin/gifts/student?id={sid}")[1]["wallet"]
        self.assertEqual((w["task"], w["exam"]), (g["task_coins"], g["exam_coins"]))
        d = self.req("GET", "/api/gifts", token=tok)[1]
        self.assertEqual(d["task_coins"], g["task_coins"])
        self.assertNotIn("task_btc", json.dumps(d))                    # таблицу бонусов ученику не отдаём

    def test_self_work_pays_once_per_task_and_survives_deletion(self):
        # одна и та же подборка, сданная повторно по ответам из разбора, монет не приносит;
        # удаление работы или класса не отнимает уже заработанное
        db = server.APP.db
        tok = self.login("Повторов Павел")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        now = time.time()
        for key in ("task_btc_since", "work_new_tasks_since"):
            self.addCleanup(db.setting, key, db.setting(key))
            db.setting(key, str(now - 7200))
        server._SINCE.clear()
        self.addCleanup(server._SINCE.clear)
        cid = db.x("INSERT INTO classes(name, teacher_id) VALUES('Повторный', ?)", (server.main_teacher()["id"],))
        db.x("UPDATE students SET class_id=? WHERE id=?", (cid, sid))
        tasks = {"b:5": 1, "b:6": 1}
        runs = []
        for k, start in enumerate((now - 3600, now - 1800)):
            aid = db.x("INSERT INTO assignments(class_id, title, tasks, created, kind, strict) VALUES(?, 'Сам', ?, ?, 'self', 1)",
                       (cid, json.dumps(list(tasks)), start))
            for tid in tasks:
                db.x("""INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms, reason) VALUES(?,?,?,?,1,?, 'work')""",
                     (sid, start + 60, tid, 5, 30 * 60000))
            db.x("INSERT INTO asg_runs(asg_id, student_id, started, finished, result) VALUES(?,?,?,?,?)",
                 (aid, sid, start, start + 120, json.dumps(tasks)))
            runs.append(aid)
        once = server.work_btc([(5, 1), (5, 1)])
        self.assertGreater(once, 0)
        self.assertEqual(server.game_summary(db, sid)["exam_coins"], once)       # вторая сдача — 0 ₿
        coins = server.game_summary(db, sid)["coins"]
        self.assertEqual(self.admin("POST", "/api/admin/assignment/delete", {"id": runs[0]})[0], 200)
        g = server.game_summary(db, sid)
        self.assertEqual((g["coins"], g["exam_coins"]), (coins, 0))
        self.assertEqual(db.q("SELECT delta FROM coins WHERE student_id=? AND reason='work'", (sid,), one=True)["delta"], once)
        self.assertEqual(self.admin("POST", "/api/admin/class/delete", {"id": cid})[0], 200)
        self.assertEqual(server.game_summary(db, sid)["coins"], coins)

    def test_merge_by_rename_keeps_duel_xp_and_fire_days(self):
        db = server.APP.db
        main = self.req("GET", "/api/me", token=self.login("Основной Олег"))[1]["sid"]
        dup = self.req("GET", "/api/me", token=self.login("Дубликатов Олег"))[1]["sid"]
        now = time.time()
        db.x("INSERT INTO xp_adjust(student_id, ts, delta, reason) VALUES(?,?,300,'dwin:77')", (dup, now))
        db.x("INSERT INTO fire_cover(student_id, day, kind) VALUES(?, '2026-11-01', 'freeze')", (dup,))
        db.x("INSERT INTO fire_cover(student_id, day, kind) VALUES(?, '2026-11-02', 'restored')", (dup,))
        db.x("INSERT INTO fire_cover(student_id, day, kind) VALUES(?, '2026-11-02', 'freeze')", (main,))
        st, d = self.admin("POST", "/api/admin/student/rename", {"id": dup, "name": "Основной Олег"})
        self.assertEqual((st, d.get("merged_into")), (200, main))
        self.assertEqual(db.q("SELECT SUM(delta) s FROM xp_adjust WHERE student_id=?", (main,), one=True)["s"], 300)
        self.assertEqual([r["day"] for r in db.q("SELECT day FROM fire_cover WHERE student_id=? ORDER BY day", (main,))],
                         ["2026-11-01", "2026-11-02"])
        for table in ("xp_adjust", "fire_cover"):
            self.assertIsNone(db.q(f"SELECT 1 FROM {table} WHERE student_id=?", (dup,), one=True))

    def test_promo(self):
        # акция: монеты за задания ×1,5, за вариант ×2 — за заработанное во время акции; ученик видит акцию, учитель меняет
        P = self.seeded_promo                                                   # при первом запуске — сама, до конца 24 октября
        self.assertEqual((P["task"], P["exam"], P["to"]), (1.5, 2.0, server.day_end("2026-10-24")))
        self.assertEqual(time.strftime("%H:%M:%S", time.localtime(P["to"])), "23:59:59")
        db = server.APP.db
        self.addCleanup(server.promo_set, db, None)
        tok = self.login("Акционный Аркадий")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        now = time.time()
        since = now - 7200                                                      # бонусы за задания и вариант — с «выхода версии»
        for key in ("task_btc_since", "exam_btc_since"):
            self.addCleanup(db.setting, key, db.setting(key))
            db.setting(key, str(since))
        server._SINCE.clear()
        self.addCleanup(server._SINCE.clear)
        for k, (tid, n, ts) in enumerate((("p:26", 26, now - 5000), ("p:25", 25, now - 600))):   # до акции и во время
            db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,?,1,?)", (sid, ts, tid, n, 30 * 60000))
        db.x("INSERT INTO exams(student_id, started, finished, primary_score, test_score) VALUES(?,?,?,?,?)",
             (sid, now - 3 * 3600, now - 300, 20, 76))
        g0 = server.game_summary(db, sid)
        self.assertIsNone(self.req("GET", "/api/me", token=tok)[1]["promo"])
        st, d = self.admin("POST", "/api/admin/promo", {"task": 1.5, "exam": 2, "to": "2099-01-01", "title": "Перед пробником"})
        self.assertEqual(st, 200, d)
        promo = server.promo_get(db)
        promo["from"] = now - 1800                                              # акция началась полчаса назад
        server.promo_set(db, promo)
        g1 = server.game_summary(db, sid)
        bonus = {n: server.TASK_BTC[n] for n in (25, 26)}
        self.assertEqual(g1["task_coins"], math.floor(bonus[26] + bonus[25] * 1.5))   # до акции — как обычно
        self.assertGreater(g0["exam_coins"], 0)
        self.assertEqual(g1["exam_coins"], 2 * g0["exam_coins"])
        self.assertGreater(g1["mined"], g0["mined"])
        me = self.req("GET", "/api/me", token=tok)[1]
        self.assertEqual((me["promo"]["title"], me["promo"]["task"], me["promo"]["exam"], me["promo"]["day"]), ("Перед пробником", 1.5, 2, "2099-01-01"))
        self.assertEqual(self.req("GET", "/api/gifts", token=tok)[1]["promo"]["exam"], 2)
        self.assertEqual(self.admin("GET", "/api/admin/econ")[1]["thermo"]["promo_now"]["task"], 1.5)
        # ошибки ввода; закончить — заработанное во время акции остаётся с бонусом
        for bad in ({"task": 5, "exam": 1, "to": "2099-01-01"}, {"task": 1, "exam": 1, "to": "2099-01-01"},
                    {"task": 2, "exam": 2, "to": "2001-01-01"}, {"task": 2, "exam": 2, "to": "завтра"}):
            self.assertEqual(self.admin("POST", "/api/admin/promo", bad)[0], 400, bad)
        self.assertEqual(self.admin("POST", "/api/admin/promo", {"stop": True})[0], 200)
        self.assertIsNone(self.req("GET", "/api/me", token=tok)[1]["promo"])
        db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,?,1,?)", (sid, time.time() + 1, "p:24", 24, 30 * 60000))
        g2 = server.game_summary(db, sid)
        self.assertEqual(g2["task_coins"], math.floor(bonus[26] + bonus[25] * 1.5 + server.TASK_BTC[24]))

    def test_promo_history(self):
        # новая акция (×3) и смена множителей не трогают заработанное раньше: каждый период — со своими множителями;
        # акция «перед пробником», затёртая новой до истории периодов, восстанавливается
        db = server.APP.db
        self.addCleanup(server.promo_set, db, None)
        tok = self.login("Периодов Платон")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        now = time.time()
        for key in ("task_btc_since", "exam_btc_since"):
            self.addCleanup(db.setting, key, db.setting(key))
            db.setting(key, str(now - 90000))
        server._SINCE.clear()
        self.addCleanup(server._SINCE.clear)
        db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,?,1,?)", (sid, now - 7200, "ph:25", 25, 30 * 60000))
        server.promo_set(db, {"title": "Первая", "task": 1.5, "exam": 2, "from": now - 10000, "to": now - 3600})
        b = server.TASK_BTC[25]
        g1 = server.game_summary(db, sid)
        self.assertEqual(g1["task_coins"], math.floor(b * 1.5))
        st, d = self.admin("POST", "/api/admin/promo", {"task": 3, "exam": 3, "to": "2099-01-01", "title": "Хеллоуин"})
        self.assertEqual(st, 200, d)
        self.assertEqual(server.game_summary(db, sid)["task_coins"], g1["task_coins"])      # прежняя акция не стёрлась
        self.assertEqual([p["title"] for p in server.promo_hist(db)], ["Первая", "Хеллоуин"])
        # смена множителей идущей акции: новый период с этой минуты
        time.sleep(.02)
        db.x("INSERT INTO attempts(student_id, ts, task_id, n, score, spent_ms) VALUES(?,?,?,?,1,?)", (sid, time.time(), "ph:24", 24, 30 * 60000))
        g2 = server.game_summary(db, sid)
        self.assertEqual(g2["task_coins"], math.floor(b * 1.5 + server.TASK_BTC[24] * 3))
        time.sleep(.01)
        self.assertEqual(self.admin("POST", "/api/admin/promo", {"task": 2, "exam": 2, "to": "2099-01-01", "title": "Хеллоуин"})[0], 200)
        self.assertEqual(server.game_summary(db, sid)["task_coins"], g2["task_coins"])
        self.assertEqual([(p["task"], p["to"] < time.time() + 5) for p in server.promo_hist(db)], [(1.5, True), (3, True), (2, False)])
        self.assertEqual(self.req("GET", "/api/me", token=tok)[1]["promo"]["task"], 2)
        # восстановление: истории ещё нет, текущая — новая акция, а «перед пробником» была (promo_seeded)
        cur = server.promo_get(db)
        db.x("DELETE FROM settings WHERE key='promo_hist'")
        db.setting("promo", json.dumps({k: v for k, v in cur.items() if k != "id"}))
        server._PROMO["db"] = None
        h = server.promo_hist(db)
        self.assertEqual((h[0]["title"], h[0]["task"], h[0]["exam"], h[0]["from"]), ("Бонус перед пробником", 1.5, 2.0, server.PROMO_SEED_FROM))
        self.assertEqual(h[-1]["task"], 2)

    def test_gift_value(self):
        db = server.APP.db
        tok = self.login("Ценников Цезарь")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        self.assertEqual(self.req("GET", "/api/gifts", token=tok)[1]["value"]["n"], 0)
        db.x("INSERT INTO xp_adjust(student_id, ts, delta, reason) VALUES(?,?,?, 'duel:1')", (sid, time.time() - 3600, 10000))
        for g in ("cat", "cookie"):
            self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": g}, tok)[0], 200)
        cat = next(g for g in self.req("GET", "/api/gifts", token=tok)[1]["mine"] if g["gift"] == "cat")
        self.assertEqual(self.req("POST", "/api/gifts/upgrade", {"id": cat["id"]}, tok)[0], 200)
        # оценка: сколько дадут за всё при продаже, сколько такие стоят в магазине (уникальный — плюс улучшение), самые ценные
        d = self.req("GET", "/api/gifts", token=tok)[1]
        V, price = d["value"], {c["id"]: c["price"] for c in d["catalog"]}
        self.assertEqual((V["n"], V["sell"]), (2, sum(g["sell"] for g in d["mine"])))
        self.assertEqual(V["shop"], price["cat"] + server.upgrade_tariff("cat") + price["cookie"])
        self.assertEqual([(g["gift"], bool(g["uniq"])) for g in V["top"]], [("cat", True), ("cookie", False)])
        # та же оценка — в профиле, и своём, и у одноклассника; там же прогресс до следующего уровня (кольцо в шапке)
        me = self.req("GET", "/api/profile", token=tok)[1]
        self.assertEqual(me["gift_value"]["sell"], V["sell"])
        self.assertEqual((me["level"], me["cur"], me["need"]), server.level_of(me["xp"])[:1] + server.level_of(me["xp"])[2:])
        st, pr = self.req("GET", f"/api/profile?sid={sid}", token=self.login("Соседкин Савва"))
        self.assertEqual((st, pr["gift_value"]["n"], pr["gift_value"]["sell"]), (200, 2, V["sell"]))

    def test_exam_btc_and_box_price(self):
        db = server.APP.db
        tok = self.login("Бонусов Богдан")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        self.assertEqual([server.exam_btc(t) for t in (None, 0, 39, 40, 59, 60, 79, 80, 89, 90, 100)],
                         [0, 0, 0, 15, 15, 30, 30, 50, 50, 100, 100])
        now = time.time()
        since, old = now - 3600, db.setting("exam_btc_since")     # «версия вышла» час назад
        db.setting("exam_btc_since", str(since))
        server._SINCE.clear()
        self.addCleanup(server._SINCE.clear)
        self.addCleanup(db.setting, "exam_btc_since", old)
        self.assertEqual(server.exam_btc_since(db), since)

        def exam(n, test, dur=25 * 60, fin=None):
            fin = fin or now - 100 * n
            db.x("""INSERT INTO exams(id, student_id, ip, started, finished, items, primary_score, test_score, result)
                    VALUES(?,?,?,?,?,?,?,?,?)""", (f"exb{sid}-{n}", sid, "", fin - dur, fin, 27, 10, test, "{}"))
        # бонус за вариант по тестовому баллу: 45 → 15, 65 → 30, 85 → 50, 95 → 100, 39 — ничего
        for n, t in enumerate((45, 65, 85, 95, 39), 1):
            exam(n, t)
        exam(6, 99, dur=10 * 60)                 # быстрее 20 минут — ни опыта, ни бонуса
        exam(7, 99, fin=since - 60)              # сдан до выхода версии — задним числом не начисляем
        g = server.game_summary(db, sid, brief=True)
        self.assertEqual(g["exam_coins"], 15 + 30 + 50 + 100)
        self.assertEqual(g["coins"], g["mined"] + g["exam_coins"])
        d = self.req("GET", "/api/gifts", token=tok)[1]
        self.assertEqual((d["exam_coins"], d["coins"]), (195, g["coins"]))
        self.assertEqual(d["exam_btc"][0], [90, 100])
        w = self.admin("GET", f"/api/admin/gifts/student?id={sid}")[1]["wallet"]
        self.assertEqual((w["exam"], w["balance"]), (195, g["coins"]))
        # цена «🎲 Случайного подарка»: стандартная — 60 ₿ × инфляция; главный учитель задаёт свою
        self.addCleanup(db.setting, "gift_box_price", "")
        st, a = self.admin("GET", "/api/admin/gifts")
        self.assertTrue(a["is_main"])
        self.assertEqual((a["box"]["set"], a["box"]["default"]), (None, server.GIFT_BOX_PRICE))
        self.assertEqual(a["box"]["now"], server.price_now(server.GIFT_BOX_PRICE, a["econ"]))
        for bad in (0, 4, 5001, "x", None):
            self.assertEqual(self.admin("POST", "/api/admin/gifts/box", {"price": bad})[0], 400)
        st, r = self.admin("POST", "/api/admin/gifts/box", {"price": 7})
        self.assertEqual((st, r["now"], r["set"]), (200, 7, 7))
        self.assertEqual(self.admin("GET", "/api/admin/gifts")[1]["box"]["set"], 7)
        self.assertEqual(self.req("GET", "/api/gifts", token=tok)[1]["box"], 7)
        st, r = self.req("POST", "/api/gifts/buy", {"gift": "box"}, tok)
        self.assertEqual(st, 200, r)
        self.assertEqual(r["game"]["coins"], g["coins"] - 7)
        # обычный учитель цену не меняет
        self.admin("POST", "/api/admin/teacher/save", {"name": "Ольга Петровна", "login": "olga", "password": "secret77", "invite": "OLGA01"})
        server.THROTTLE.fails.clear()
        ck = self.teacher_req("", "POST", "/api/admin/login", {"login": "olga", "password": "secret77"})[2].split(";")[0]
        self.assertEqual(self.teacher_req(ck, "GET", "/api/admin/gifts")[0], 403)       # подарки — только главный учитель
        self.assertEqual(self.teacher_req(ck, "POST", "/api/admin/gifts/box", {"price": 9})[0], 403)
        st, r = self.admin("POST", "/api/admin/gifts/box", {"reset": True})
        self.assertEqual((st, r["set"]), (200, None))
        self.assertEqual(r["now"], server.price_now(server.GIFT_BOX_PRICE, server.econ(db)))

    def test_answer_fix(self):
        # исправленный вручную ответ банка подменяется при загрузке: верный засчитывается, ответ из банка — нет
        bank = server.APP.bank
        tid = BANK["tasks"][0]["id"]
        server.ANS_FIX[tid] = "011"
        try:
            bank.mtime = None
            bank.ensure()
            self.assertEqual(bank.tasks[tid]["ans"], "011")
            self.assertEqual(server.answer_credit(4, bank.tasks[tid]["ans"], "011"), 1.0)
            self.assertEqual(server.answer_credit(4, bank.tasks[tid]["ans"], "11"), 0.0)
        finally:
            del server.ANS_FIX[tid]
            bank.mtime = None
            bank.ensure()
        self.assertNotEqual(bank.tasks[tid]["ans"], "011")

    def test_csv_cell(self):
        self.assertEqual(server.csv_cell("=HYPERLINK(1)"), "'=HYPERLINK(1)")
        self.assertEqual(server.csv_cell("-5"), "-5")
        self.assertEqual(server.csv_cell("Иванов"), "Иванов")

    def test_bad_content_length(self):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        c.putrequest("POST", "/api/ping")
        c.putheader("Content-Length", "-1")
        c.endheaders()
        r = c.getresponse()
        self.assertEqual(r.status, 400)
        r.read()
        c.close()

    def test_tours_closed_and_box_weights(self):
        server.TOURS_ON = False
        tok = self.login("Дуэлев Дмитрий")
        st, d = self.req("GET", "/api/tour", token=tok)
        self.assertEqual((st, d["lobbies"], d["tours"]), (200, [], False))
        self.assertEqual(self.req("POST", "/api/tour/join", {"id": 1}, tok)[0], 410)
        # дуэль без ставки: победителю +300 XP, проигравшему за участие +50 XP; монеты дуэль не печатает (опыт дуэли ₿ не «добывает»)
        db = server.APP.db
        ta, tb = self.login("Наградов Алексей"), self.login("Наградов Борис")
        sa, sb = (self.req("GET", "/api/me", token=t)[1]["sid"] for t in (ta, tb))
        before = {x: (server.game_summary(db, x)["coins"], server.game_summary(db, x)["xp"]) for x in (sa, sb)}
        now = time.time()
        task = next(t["id"] for t in BANK["tasks"] if t.get("ans") and not t.get("parts"))
        did = db.x("""INSERT INTO duels(a, b, tasks, created, status, accepted, a_start, b_start, a_done, b_done)
                      VALUES(?,?,?,?, 'active', ?, ?, ?, ?, ?)""", (sa, sb, json.dumps([task]), now, now, now - 50, now - 50, now - 5, now - 5))
        db.x("INSERT INTO attempts(student_id,ts,task_id,n,answers,correct,score) VALUES(?,?,?,?,?,?,?)", (sa, now - 20, task, 5, "[]", "1", 1.0))
        server.duel_settle(db, db.q("SELECT * FROM duels WHERE id=?", (did,), one=True))
        after = {x: (server.game_summary(db, x)["coins"], server.game_summary(db, x)["xp"]) for x in (sa, sb)}
        wa = after[sa][1] - before[sa][1]
        self.assertGreaterEqual(wa, server.DUEL_STAKE)                         # + опыт за само решённое задание
        self.assertIsNone(db.q("SELECT SUM(delta) s FROM coins WHERE student_id=? AND reason='duel'", (sa,), one=True)["s"])
        # проигравший ничего не решил — за участие опыта нет (против накрутки ничьими со вторым аккаунтом)
        self.assertEqual(after[sb][1] - before[sb][1], 0)
        self.assertEqual(after[sb][0] - before[sb][0], 0)
        st, d = self.req("GET", "/api/duels", token=tb)
        x = next(y for y in d["duels"] if y["id"] == did)
        self.assertEqual((x["result"], x["got_xp"], x["got_btc"]), ("lose", 0, 0))
        # 🎲: редкие, эпические и легендарные — вдвое реже обычного веса «1 / цена»
        sup = server.gift_supply(server.APP.db, fresh=True)
        for g in server.GIFTS:
            k = server.rarity_tier(sup[g[0]]["live"], server.SUPPLY_TIERS)[0]
            want = (1 / g[3]) * (0.5 if k in ("rare", "epic", "legend") else 1)
            self.assertAlmostEqual(server.box_w(g[0], sup), want)

    def test_lightsabers(self):
        # световые мечи: по 5 штук за ₿ 10 000, в магазине — свой срок, не улучшаются, в «🎲» не выпадают
        db = server.APP.db
        tok = self.login("Мечников Марк")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        self.addCleanup(lambda: db.x("UPDATE students SET no_rank=1 WHERE id=?", (sid,)))
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 25000))
        self.assertNotIn("sw_blue", server.HW_BOXABLE)
        with mock.patch.dict(server.IMG_LIM["sw_blue"], start="2000-01-01", end="2100-01-01"):
            G = self.req("GET", "/api/gifts", token=tok)[1]
            o = next(x for x in G["hw"] if x["gift"] == "sw_blue")
            self.assertEqual((o["price"], o["cap"], o["up"], o["box"]), (10000, 5, None, False))
            st, r = self.req("POST", "/api/gifts/buy", {"gift": "sw_blue"}, tok)
            self.assertEqual(st, 200, r)
            g = next(x for x in self.req("GET", "/api/gifts", token=tok)[1]["mine"] if x["gift"] == "sw_blue")
            self.assertTrue(g["limited"])
            self.assertEqual(self.req("POST", "/api/gifts/upgrade", {"id": g["id"]}, tok)[0], 409)
        with mock.patch.dict(server.IMG_LIM["sw_blue"], start="2000-01-01", end="2000-01-02"):
            self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": "sw_blue"}, tok)[0], 409)

    def test_vi_sunset_daily_limited(self):
        # «GTA EGESHKA VI»: 30 штук по ₿ 2000, в магазине 7 дней с первого запуска (24 ч + 6 дней), не улучшается, в «🎲» не выпадает
        db = server.APP.db
        tok = self.login("Закатов Захар")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        self.addCleanup(lambda: db.x("UPDATE students SET no_rank=1 WHERE id=?", (sid,)))
        db.x("INSERT INTO coins(student_id, ts, delta, reason) VALUES(?,?,?, 'grant')", (sid, time.time(), 5000))
        self.assertNotIn("vi_sunset", server.HW_BOXABLE)
        db.x("DELETE FROM settings WHERE key='lim_start:vi_sunset'")
        G = self.req("GET", "/api/gifts", token=tok)[1]
        o = next(x for x in G["hw"] if x["gift"] == "vi_sunset")
        start = float(db.setting("lim_start:vi_sunset"))
        self.assertEqual((o["t"], o["price"], o["cap"], o["up"], o["box"], o["img"]), ("GTA EGESHKA VI", 2000, 30, None, False, "vendor/gifts/gift_vi.webp"))
        self.assertAlmostEqual(o["until_ts"], start + 7 * 24 * 3600)
        repo = Path(__file__).resolve().parents[1]
        for f in (o["img"], o["img"].replace(".webp", "_t.webp")):                 # и картинка, и уменьшенная для плиток
            self.assertTrue((repo / f).is_file(), f)
        st, r = self.req("POST", "/api/gifts/buy", {"gift": "vi_sunset"}, tok)
        self.assertEqual(st, 200, r)
        g = next(x for x in self.req("GET", "/api/gifts", token=tok)[1]["mine"] if x["gift"] == "vi_sunset")
        self.assertEqual(self.req("POST", "/api/gifts/upgrade", {"id": g["id"]}, tok)[0], 409)
        self.assertEqual(next(x for x in self.req("GET", "/api/gifts", token=tok)[1]["hw"] if x["gift"] == "vi_sunset")["left"], 29)
        # прошли сутки — в магазине больше нет
        db.setting("lim_start:vi_sunset", str(time.time() - 7 * 24 * 3600 - 5))
        self.assertFalse(any(x["gift"] == "vi_sunset" for x in self.req("GET", "/api/gifts", token=tok)[1]["hw"]))
        self.assertEqual(self.req("POST", "/api/gifts/buy", {"gift": "vi_sunset"}, tok)[0], 409)

    def test_page_assets_versioned_and_snippet_tex(self):
        # страница отдаёт скрипты с версией в адресе — новая версия сайта не застрянет в кэше браузера
        (server.HERE / "index.html").write_text('<script src="app.js"></script><link rel="stylesheet" href="style.css">', encoding="utf-8")
        (server.HERE / "min").mkdir(exist_ok=True)
        (server.HERE / "min" / "app.js").write_text("1", encoding="utf-8")
        c = __import__("http.client").client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", "/")
        r = c.getresponse()
        html = r.read().decode()
        c.close()
        self.assertEqual(r.status, 200)
        self.assertEqual(r.getheader("X-Frame-Options"), "DENY")
        self.assertRegex(html, r'src="app\.js\?v=[0-9a-f]+"')
        # формулы KaTeX в коротком описании — один раз и читаемо
        h = ('<p>Дано <span data-math="4163x1_y = 247393_{10}"><span class="katex"><span class="katex-mathml"><math><semantics>'
             '<mrow><mn>4163</mn></mrow><annotation encoding="application/x-tex">4163x1_y = 247393_{10}</annotation></semantics>'
             '</math></span><span>4163</span><span>x</span><span>10</span></span></span></span> и \\(x^2 \\le 5\\)</p>')
        self.assertEqual(" ".join(server.html_text(h).split()), "Дано 4163x1_y = 247393₁₀ и x² ≤ 5")

    # ------------------------------------------------------------ совместный сеанс

    def ws(self, sid, token=None, teacher=False, origin=None):
        import base64, os, socket
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        key = base64.b64encode(os.urandom(16)).decode()
        hdr = [f"GET /api/together/ws?id={sid}{'&as=t' if teacher else ''} HTTP/1.1", f"Host: 127.0.0.1:{self.port}",
               "Upgrade: websocket", "Connection: Upgrade", f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Version: 13"]
        if token:
            hdr.append(f"X-Token: {token}")
        if teacher:
            hdr.append("Cookie: egeadm=admtest")
        if origin:
            hdr.append(f"Origin: {origin}")
        s.sendall(("\r\n".join(hdr) + "\r\n\r\n").encode())
        rf = s.makefile("rb")
        status = rf.readline().decode()
        while rf.readline() not in (b"\r\n", b""):
            pass
        return s, rf, status

    def send(self, s, msg):
        import os, struct
        data = json.dumps(msg).encode()
        mask = os.urandom(4)
        n = len(data)
        head = struct.pack(">BB", 0x81, 0x80 | n) if n < 126 else struct.pack(">BBH", 0x81, 0x80 | 126, n)
        s.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self, rf, want, limit=50):
        for _ in range(limit):
            op, data = server.together.ws_read(rf)
            m = json.loads(data)
            if m.get("t") == want:
                return m
        self.fail(f"нет сообщения {want}")

    def rawreq(self, method, path, body=b"", headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        c.request(method, path, body=body, headers=headers or {})
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, data, r

    def test_together_teacher_attaches_file(self):
        a, stranger = self.login("Прикрепов Пров"), self.login("Неприкрепов Нил")
        db = server.APP.db
        ida = db.q("SELECT id FROM students WHERE name LIKE 'Прикрепов П%'", one=True)["id"]
        sid = self.admin("POST", "/api/admin/together/new", {"students": [ida], "task": "b:5", "mode": "both"})[1]["id"]
        server.APP.db.x("INSERT OR IGNORE INTO admin_sessions(token, expires) VALUES('admtest', ?)", (time.time() + 3600,))
        adm = {"Cookie": "egeadm=admtest"}
        up = lambda body, name, h=adm: self.rawreq("POST", f"/api/together/upload?s={sid}",
                                               body, dict(h, **{"X-File-Name": quote(name), "Content-Type": "application/octet-stream"}))
        # ученик и посторонний прикрепить не могут
        self.assertEqual(up(b"1 2 3", "9.txt", {"X-Token": a})[0], 403)
        st, d, _ = up("10 20\n30 40\n".encode(), "../27 B.txt")
        self.assertEqual(st, 200, d)
        f = json.loads(d)["file"]
        self.assertEqual((f["name"], f["size"]), ("_27 B.txt", 12))
        # в странице занятия у всех — файл учителя
        page = server.TOG.get(sid).pages[server.TOG.get(sid).cur]
        self.assertEqual([x["name"] for x in page.files], ["_27 B.txt"])
        # скачивает приглашённый ученик; чужой — нет
        st, body, r = self.rawreq("GET", f"/api/together/file?s={sid}&f={f['id']}", headers={"X-Token": a})
        self.assertEqual((st, body), (200, b"10 20\n30 40\n"))
        self.assertIn("attachment", r.getheader("Content-Disposition"))
        self.assertEqual(self.rawreq("GET", f"/api/together/file?s={sid}&f={f['id']}", headers={"X-Token": stranger})[0], 403)
        self.assertEqual(self.rawreq("GET", f"/api/together/file?s={sid}&f={f['id']}&as=t", headers=adm)[1], b"10 20\n30 40\n")
        # то же имя — новая версия, старый файл удалён с диска
        st, d, _ = up(b"new", "../27 B.txt")
        f2 = json.loads(d)["file"]
        self.assertEqual([x["id"] for x in page.files], [f2["id"]])
        self.assertEqual(sorted(p.name for p in server.tog_files_dir(sid).iterdir()), [f2["id"]])
        # не больше TOG_FILES_PER_PAGE файлов на странице, но новая версия уже прикреплённого файла — можно
        with mock.patch.object(server, "TOG_FILES_PER_PAGE", 2):
            self.assertEqual(up(b"a", "a.txt")[0], 200)
            self.assertEqual(up(b"b", "b.txt")[0], 409)
            self.assertEqual(up(b"a2", "a.txt")[0], 200)
            self.assertEqual(sorted(x["name"] for x in page.files), ["_27 B.txt", "a.txt"])
        # слишком большой — нет
        with mock.patch.object(server, "TOG_FILE_MAX", 4):
            self.assertEqual(up(b"12345", "big.txt")[0], 413)
        # открепить может только учитель
        self.assertEqual(self.req("POST", "/api/together/file/delete", {"s": sid, "f": f2["id"]}, a)[0], 403)
        st, _, _ = self.rawreq("POST", "/api/together/file/delete", json.dumps({"s": sid, "f": f2["id"]}).encode(),
                            dict(adm, **{"Content-Type": "application/json"}))
        self.assertEqual(st, 200)
        self.assertEqual([x["name"] for x in page.files], ["a.txt"])
        self.assertFalse((server.tog_files_dir(sid) / f2["id"]).exists())
        # удалить занятие — и его папка с файлами уходит
        up(b"x", "1.txt")
        self.admin("POST", "/api/admin/together/delete", {"id": sid})
        self.assertFalse(server.tog_files_dir(sid).exists())

    def test_together_board_images(self):
        """Картинки на доске «Вместе»: вставляют участники занятия, только PNG/JPEG/GIF/WebP по сигнатуре, отдаются участникам."""
        a, stranger = self.login("Картинкин Карп"), self.login("Некартинкин Нил")
        ida = server.APP.db.q("SELECT id FROM students WHERE name LIKE 'Картинкин К%'", one=True)["id"]
        sid = self.admin("POST", "/api/admin/together/new", {"students": [ida], "mode": "both"})[1]["id"]
        server.APP.db.x("INSERT OR IGNORE INTO admin_sessions(token, expires) VALUES('admtest', ?)", (time.time() + 3600,))
        adm = {"Cookie": "egeadm=admtest"}
        png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 40
        up = lambda body, h, q="": self.rawreq("POST", f"/api/together/image/upload?s={sid}{q}", body,
                                               dict(h, **{"Content-Type": "image/png"}))
        self.assertEqual(up(png, {"X-Token": stranger})[0], 403)
        self.assertEqual(up(b"<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>", adm, "&as=t")[0], 415)
        with mock.patch.object(server, "TOG_IMG_MAX", 20):
            self.assertEqual(up(png, adm, "&as=t")[0], 413)
        st, d, _ = up(png, {"X-Token": a})                       # ученик занятия тоже вставляет
        self.assertEqual(st, 200, d)
        src = json.loads(d)["src"]
        self.assertRegex(src, r"^[0-9a-f]{16}\.png$")
        st, body, r = self.rawreq("GET", f"/api/together/image?s={sid}&i={src}&as=t", headers=adm)
        self.assertEqual((st, body, r.getheader("Content-Type"), r.getheader("X-Content-Type-Options")),
                         (200, png, "image/png", "nosniff"))
        self.assertEqual(self.rawreq("GET", f"/api/together/image?s={sid}&i={src}", headers={"X-Token": a})[0], 200)
        self.assertEqual(self.rawreq("GET", f"/api/together/image?s={sid}&i={src}", headers={"X-Token": stranger})[0], 403)
        self.assertEqual(self.rawreq("GET", f"/api/together/image?s={sid}&i=..%2F..%2Ftrainer.db&as=t", headers=adm)[0], 404)
        # объект на доске: только картинка, выданная сервером, и рамка не меньше 16 точек
        st = server.together._stroke({"id": "i1", "k": "i", "src": src, "p": [[10, 10], [210, 110]], "txt": "x"})
        self.assertEqual((st["k"], st["src"], st["p"]), ("i", src, [[10, 10], [210, 110]]))
        self.assertNotIn("txt", st)
        self.assertIsNone(server.together._stroke({"id": "i2", "k": "i", "src": "../a.png", "p": [[0, 0], [50, 50]]}))
        self.assertIsNone(server.together._stroke({"id": "i3", "k": "i", "src": src, "p": [[0, 0], [5, 5]]}))
        self.assertIsNone(server.together._stroke({"id": "i4", "k": "i", "src": src, "p": [[0, 0], [50, 50]], "L": "c"}))
        # удалили занятие — картинки удалены с диска
        self.assertTrue(server.tog_images_dir(sid).is_dir())

    def test_together_session(self):
        a, b = self.login("Совместов Сава"), self.login("Совместова Света")
        stranger = self.login("Чужаков Чип")
        db = server.APP.db
        ida = db.q("SELECT id FROM students WHERE name LIKE 'Совместов С%'", one=True)["id"]
        idb = db.q("SELECT id FROM students WHERE name LIKE 'Совместова%'", one=True)["id"]
        st, d = self.admin("GET", "/api/admin/together/students")
        self.assertEqual(st, 200)
        self.assertIn(ida, [x["id"] for x in d["students"]])
        st, d = self.admin("POST", "/api/admin/together/new", {"students": [ida, idb], "task": "b:5", "mode": "both"})
        self.assertEqual(st, 200, d)
        sid = d["id"]
        # приглашение видят только приглашённые
        st, d = self.req("GET", "/api/together/mine", token=a)
        self.assertEqual([x["id"] for x in d["sessions"]], [sid])
        self.assertEqual(d["sessions"][0]["task"], "№ 5")
        st, d = self.req("GET", "/api/together/mine", token=stranger)
        self.assertEqual(d["sessions"], [])
        # учитель закрыл вкладку, не нажав «Завершить», и сеанс давно не менялся — приглашение больше не всплывает
        row = db.q("SELECT created, updated FROM together WHERE id=?", (sid,), one=True)
        old = time.time() - server.TOG_INVITE_IDLE_SEC - 60
        db.x("UPDATE together SET created=?, updated=? WHERE id=?", (old, old, sid))
        self.assertEqual(self.req("GET", "/api/together/mine", token=a)[1]["sessions"], [])
        db.x("UPDATE together SET created=?, updated=? WHERE id=?", (row["created"], row["updated"], sid))
        # чужой ученик и чужой сайт не подключатся
        self.assertIn(" 403", self.ws(sid, stranger)[2])
        self.assertIn(" 403", self.ws(sid, a, origin="https://evil.example")[2])
        self.assertIn(" 403", self.ws(sid)[2])
        # учитель и ученик подключаются
        ts, trf, status = self.ws(sid, teacher=True)
        self.assertIn(" 101", status)
        snap = self.recv(trf, "snap")
        self.assertTrue(snap["me"]["teacher"])
        self.assertEqual(snap["page"]["task"]["ans"], "12")              # учителю — ответ
        # учитель в сеансе — зовём, даже если давно ничего не менялось
        db.x("UPDATE together SET created=?, updated=? WHERE id=?", (old, old, sid))
        self.assertEqual([x["id"] for x in self.req("GET", "/api/together/mine", token=a)[1]["sessions"]], [sid])
        db.x("UPDATE together SET created=?, updated=? WHERE id=?", (row["created"], row["updated"], sid))
        ss, srf, status = self.ws(sid, a)
        self.assertIn(" 101", status)
        snap = self.recv(srf, "snap")
        self.assertNotIn("ans", snap["page"]["task"])                    # ученику ответа нет
        self.assertNotIn("id", snap["page"]["task"])
        self.assertIn("Пять", snap["page"]["task"]["html"])
        # одновременная правка кода с одной ревизии: сервер сводит обе
        self.send(ts, {"t": "op", "rev": 0, "ops": ["print(1)"]})
        self.assertEqual(self.recv(trf, "ack")["rev"], 1)
        self.send(ss, {"t": "op", "rev": 0, "ops": ["# x\n"]})              # ученик ещё не видел правку учителя
        got = self.recv(srf, "op")
        self.recv(srf, "ack")
        page = server.TOG.get(sid).pages["p1"]
        self.assertEqual(page.rev, 2)
        self.assertIn(page.code, ("print(1)# x\n", "# x\nprint(1)"))
        # ученик применяет правку учителя, сдвинутую поверх своей — тексты совпадают
        mine = server.together.op_apply("", ["# x\n"])
        their = server.together.op_transform(["# x\n"], got["ops"])[1]
        self.assertEqual(server.together.op_apply(mine, their), page.code)
        # доска: штрих и продолжение доходят до соседа
        self.send(ts, {"t": "s+", "page": "p1", "s": {"id": "t1", "c": "#ff0000", "w": 2, "k": "p", "p": [[10, 10]]}})
        self.assertEqual(self.recv(srf, "s+")["s"]["id"], "t1")
        self.send(ts, {"t": "s.", "page": "p1", "id": "t1", "p": [[20, 20], [30, 25]]})
        self.assertEqual(self.recv(srf, "s.")["p"], [[20, 20], [30, 25]])
        # только смотреть: правки ученика не принимаются
        self.send(ts, {"t": "ro", "on": True})
        self.recv(srf, "ro")
        self.send(ss, {"t": "s+", "page": "p1", "s": {"id": "s1", "p": [[1, 1]]}})
        self.send(ss, {"t": "op", "rev": 2, "ops": [len(page.code), "!"]})
        self.recv(srf, "resync")
        self.assertNotIn("s1", page.strokes)
        self.send(ts, {"t": "ro", "on": False})
        self.recv(srf, "ro")
        # ответ: неверный, затем верный — итог видят все
        self.send(ss, {"t": "chk", "page": "p1", "v": "11"})
        self.assertFalse(self.recv(trf, "res")["ok"])
        self.send(ss, {"t": "chk", "page": "p1", "v": "12"})
        self.assertTrue(self.recv(trf, "res")["ok"])
        # ответы, которые ученик сдал сам, — в его журнал с пометкой «решено с учителем» (опыт и ₿ — по ним)
        rows = db.q("SELECT score, reason FROM attempts WHERE student_id=? AND task_id='b:5' ORDER BY id", (ida,))
        self.assertEqual([(r["score"], r["reason"]) for r in rows], [(0, "tog"), (1, "tog")])
        # после верного — больше не пишем; ответ, сданный учителем, в журнал никому не идёт
        self.send(ss, {"t": "chk", "page": "p1", "v": "12"})
        self.assertEqual(self.recv(trf, "res").get("mine"), None)
        self.send(ts, {"t": "chk", "page": "p1", "v": "12"})
        self.recv(srf, "res")
        self.assertEqual(db.q("SELECT COUNT(*) c FROM attempts WHERE task_id='b:5' AND student_id IN (?, ?)",
                              (ida, idb), one=True)["c"], 2)
        self.assertGreater(server.game_summary(db, ida)["xp"], 0)
        # новое задание — новая страница у всех; прежняя сохранена
        self.send(ts, {"t": "task", "task": "b:6"})
        pg = self.recv(srf, "page")
        self.assertEqual(pg["task"]["n"], 6)
        self.assertEqual(pg["code"], "")
        self.assertEqual(len(pg["pages"]), 2)
        # сохранение в базу и завершение
        server.TOG.flush()
        state = json.loads(db.q("SELECT state FROM together WHERE id=?", (sid,), one=True)["state"])
        self.assertEqual(state["pages"]["p1"]["code"], page.code)
        st, d = self.admin("GET", "/api/admin/together/list")
        self.assertEqual(d["sessions"][0]["id"], sid)
        self.assertTrue(any(x["on"] for x in d["sessions"][0]["students"]))
        # вывод программы: итог — весь текст целиком у всех (и сохраняется со страницей)
        self.send(ss, {"t": "run", "page": "p2"})
        self.send(ss, {"t": "out", "page": "p2", "text": "1\n"})
        self.send(ss, {"t": "done", "page": "p2", "ok": True, "ms": 5, "full": "1\n2\n3\n"})
        self.assertEqual(self.recv(trf, "done")["full"], "1\n2\n3\n")
        # выделение: в коде (a…pos) и в условии (a…b) — доходит до остальных
        self.send(ts, {"t": "cur", "where": "cond", "a": 3, "b": 9})
        x = self.recv(srf, "cur")
        self.assertEqual((x["where"], x["a"], x["b"]), ("cond", 3, 9))
        # ученик идущее занятие по страницам не листает — только учитель
        self.send(ss, {"t": "peek", "key": "p1"})
        self.send(ts, {"t": "peek", "key": "p1"})
        self.assertEqual(self.recv(trf, "page")["page"], "p1")
        st, d = self.admin("POST", "/api/admin/together/end", {"id": sid})
        self.assertEqual(st, 200)
        self.recv(srf, "end")
        # завершённое занятие — запись: соединение живо, любую страницу можно посмотреть
        self.send(ss, {"t": "peek", "key": "p1"})
        pg = self.recv(srf, "page")
        self.assertEqual((pg["page"], pg["peek"], pg["code"]), ("p1", True, page.code))
        server.TOG.flush()
        st, d = self.req("GET", "/api/together/history", token=a)
        h = next(x for x in d["sessions"] if x["id"] == sid)
        self.assertTrue(h["ended"])
        self.assertEqual(h["labels"], ["№ 5", "№ 6"])
        self.assertEqual(server.TOG.get(sid).pages["p2"].out, "1\n2\n3\n")
        st, d = self.req("GET", "/api/together/mine", token=a)
        self.assertEqual(d["sessions"], [])
        for s in (ts, ss):
            s.close()
        # чужого ученика позвать нельзя
        st, d = self.admin("POST", "/api/admin/together/new", {"students": [999999]})
        self.assertEqual(st, 400)
        # подбор заданий: по номеру ЕГЭ и последние задания учеников сеанса
        st, d = self.admin("GET", f"/api/admin/together/tasks?id={sid}&q=5")
        self.assertTrue(all(x["n"] == 5 for x in d["tasks"]))
        st, d = self.admin("POST", "/api/admin/together/delete", {"id": sid})
        self.assertEqual(st, 200)
        self.assertIsNone(db.q("SELECT 1 FROM together WHERE id=?", (sid,), one=True))

    def test_ot_converges(self):
        import random
        T = server.together
        rnd = random.Random(7)

        def op(doc):
            ops, i = [], 0
            while i < len(doc):
                k = rnd.randint(1, len(doc) - i)
                r = rnd.random()
                if r < 0.3:
                    T._push(ops, rnd.choice(["a", "бв", "\n"]))
                    continue
                T._push(ops, k if r < 0.65 else -k)
                i += k
            if rnd.random() < 0.5:
                T._push(ops, "Z")
            return ops
        for _ in range(3000):
            doc = "".join(rnd.choice("xy\n ") for _ in range(rnd.randint(0, 10)))
            a, b = op(doc), op(doc)
            a1, b1 = T.op_transform(a, b)
            self.assertEqual(T.op_apply(T.op_apply(doc, a), b1), T.op_apply(T.op_apply(doc, b), a1))


    # ------------------------------------------------------------ МЦКО
    def test_mcko_bank_and_scoring(self):
        import mcko
        self.assertEqual((len(mcko.QUESTIONS), mcko.TYPES, len(mcko.VARIANTS), mcko.MAX_SCORE), (520, list(range(1, 14)), 40, 14))
        q = mcko.BY_ID["inf10-t01-v01"]
        self.assertEqual(mcko.score(q, q["key"]), q["points"])
        self.assertEqual(mcko.score(q, ["неверно"] * len(q["key"])), 0)
        f = mcko.BY_ID["inf10-t13-v01"]                      # тип 13: по баллу за поле, файл строится из seed
        self.assertEqual(mcko.score(f, [f["key"][0], "x"]), 1)
        self.assertEqual(mcko.max_points(f), 2)
        self.assertEqual(len(mcko.file_text(f).split()), 10000)
        self.assertNotIn("key", mcko.public(q))
        self.assertEqual(mcko.norm(" 3,5 "), "3.5")
        c = mcko.custom_question({"id": 7, "num": 2, "topic": "", "text": "<b>x</b>\n\nвторой", "key": '["да|yes", "5"]',
                                  "points": 2, "partial": 0, "solution": ""})
        self.assertIn("&lt;b&gt;", c["html"])
        self.assertEqual((mcko.score(c, ["YES", "5"]), mcko.score(c, ["да", "4"])), (2, 0))

    def test_mcko_work_flow(self):
        import mcko
        tok = self.login("Мцков Михаил")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        other = self.login("Чужов Олег")
        self.assertEqual(self.req("GET", "/api/mcko", token=tok)[1]["works"], [])          # пустая главная
        self.assertFalse(self.req("GET", "/api/mcko", token=tok)[1]["has_class"])
        cid = self.admin("POST", "/api/admin/class/save", {"name": "10М"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [sid]})
        st, d = self.admin("POST", "/api/admin/mcko/work", {"class_id": cid, "mode": "fixed", "variant": 3, "minutes": 45, "tries": 1})
        self.assertEqual(st, 200, d)
        wid = d["id"]
        rid = self.admin("POST", "/api/admin/mcko/work", {"class_id": cid, "mode": "random", "hide_result": True})[1]["id"]
        d = self.req("GET", "/api/mcko", token=tok)[1]
        self.assertEqual(d["me"], {"last_name": "Мцков", "first_name": "Михаил", "middle_name": "", "klass": "10М"})
        w = next(x for x in d["works"] if x["id"] == wid)
        self.assertEqual((w["tasks"], w["max"], w["minutes"], w["active"]), (13, 14, 45, None))
        self.assertEqual(self.req("GET", "/api/mcko", token=other)[1]["works"], [])        # другой класс работ не видит
        self.assertEqual(self.req("POST", "/api/mcko/start", {"work": wid, "last_name": "Чужов", "first_name": "О", "klass": "9"}, other)[0], 404)
        self.assertEqual(self.req("POST", "/api/mcko/start", {"work": wid, "last_name": "Мцков", "first_name": "", "klass": "10М"}, tok)[0], 400)
        st, d = self.req("POST", "/api/mcko/start", {"work": wid, "last_name": "Мцков", "first_name": "Михаил", "klass": "10М"}, tok)
        self.assertEqual(st, 200, d)
        run = d["run"]
        self.assertEqual(self.req("POST", "/api/mcko/start", {"work": wid}, tok)[1]["run"], run)    # повторный вход — та же попытка
        v = self.req("GET", f"/api/mcko/run?run={run}", token=tok)[1]
        self.assertEqual([t["id"] for t in v["tasks"]], [f"inf10-t{t:02d}-v03" for t in range(1, 14)])
        self.assertNotIn("key", json.dumps(v, ensure_ascii=False).replace('"keys', ""))
        self.assertNotIn("solution", v["tasks"][0])
        self.assertEqual(self.req("GET", f"/api/mcko/run?run={run}", token=other)[0], 404)
        f = self.req("GET", f"/api/mcko/file?run={run}&q=inf10-t13-v03", token=tok)
        self.assertEqual((f[0], len(f[1].decode().split())), (200, 10000))
        self.assertEqual(self.req("GET", f"/api/mcko/file?run={run}&q=inf10-t13-v04", token=tok)[0], 404)
        q1, q13 = mcko.BY_ID["inf10-t01-v03"], mcko.BY_ID["inf10-t13-v03"]
        self.assertEqual(self.req("POST", "/api/mcko/save", {"run": run, "q": q1["id"], "values": q1["key"]}, tok)[1]["saved"], 1)
        self.req("POST", "/api/mcko/save", {"run": run, "q": q13["id"], "values": [q13["key"][0], "0"]}, tok)
        self.assertEqual(self.req("POST", "/api/mcko/save", {"run": run, "q": "inf10-t02-v04", "values": ["1"]}, tok)[0], 404)
        d = self.req("POST", "/api/mcko/finish", {"run": run}, tok)[1]
        self.assertEqual((d["score"], d["max"], d["reason"]), (q1["points"] + 1, 14, "student"))
        self.assertEqual([(x["n"], x["answered"], x["points"]) for x in d["rows"] if x["answered"]], [(1, True, q1["points"]), (13, True, 1)])
        self.assertEqual((d["answered"], len(d["rows"])), (2, 13))
        self.assertEqual(self.req("POST", "/api/mcko/save", {"run": run, "q": q1["id"], "values": ["x"]}, tok)[0], 409)
        self.assertEqual(self.req("POST", "/api/mcko/start", {"work": wid, "last_name": "М", "first_name": "М", "klass": "10"}, tok)[0], 409)
        # случайный вариант: по заданию каждого типа; баллы скрыты
        run2 = self.req("POST", "/api/mcko/start", {"work": rid, "last_name": "Мцков", "first_name": "Михаил", "klass": "10М"}, tok)[1]["run"]
        v = self.req("GET", f"/api/mcko/run?run={run2}", token=tok)[1]
        self.assertEqual([t["type"] for t in v["tasks"]], list(range(1, 14)))
        self.assertNotIn("score", self.req("POST", "/api/mcko/finish", {"run": run2}, tok)[1])
        # учитель: результаты и CSV
        st, d = self.admin("GET", f"/api/admin/mcko/results?id={wid}")
        self.assertEqual((st, len(d["rows"]), d["rows"][0]["score"], d["rows"][0]["fio"]), (200, 1, q1["points"] + 1, "Мцков Михаил"))
        self.assertEqual(d["rows"][0]["tasks"][12]["points"], 1)
        server.APP.db.x("INSERT OR IGNORE INTO admin_sessions(token, expires) VALUES('admtest', ?)", (time.time() + 3600,))
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", f"/api/admin/mcko/results.csv?id={wid}", headers={"Cookie": "egeadm=admtest"})
        body = c.getresponse().read().decode("utf-8")
        c.close()
        self.assertTrue(body.startswith("\ufeff") and "Мцков Михаил" in body)
        works = self.admin("GET", "/api/admin/mcko/works")[1]["works"]
        self.assertEqual(next(x for x in works if x["id"] == wid)["finished"], 1)
        # закрытая работа без попыток не видна; удалённая — тоже
        self.admin("POST", "/api/admin/mcko/work/status", {"id": rid, "open": False})
        self.assertEqual(self.req("POST", "/api/mcko/start", {"work": rid, "last_name": "М", "first_name": "М", "klass": "1"}, tok)[0], 409)
        self.admin("POST", "/api/admin/mcko/work/delete", {"id": wid})
        self.assertNotIn(wid, [x["id"] for x in self.req("GET", "/api/mcko", token=tok)[1]["works"]])
        self.admin("POST", "/api/admin/mcko/work/delete", {"id": rid})
        self.admin("POST", "/api/admin/class/delete", {"id": cid})

    def mcko_reward_work(self, name, hidden=False):
        token = self.login(name)
        sid = self.req("GET", "/api/me", token=token)[1]["sid"]
        cid = self.admin("POST", "/api/admin/class/save", {"name": name})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [sid]})
        w = self.admin("POST", "/api/admin/mcko/work", {"class_id": cid, "title": "Проверка МЦКО", "mode": "fixed",
                                                        "variant": 1, "tries": 6, "hide_result": hidden})[1]["id"]
        return token, sid, cid, w

    def mcko_attempt(self, token, work, correct):
        start = {"work": work, "last_name": "Учебный", "first_name": "Ученик", "klass": "10"}
        status, result = self.req("POST", "/api/mcko/start", start, token)
        self.assertEqual(status, 200, result)
        run = result["run"]
        for n in range(1, correct + 1):
            q = server.mcko.BY_ID[f"inf10-t{n:02d}-v01"]
            self.assertEqual(self.req("POST", "/api/mcko/save", {"run": run, "q": q["id"], "values": q["key"]}, token)[0], 200)
        return run

    def test_mcko_rewards_retries_and_journal(self):
        from concurrent.futures import ThreadPoolExecutor
        tok, sid, cid, wid = self.mcko_reward_work("Пересдачев Максим")
        journal_path = f"/api/admin/class/journal?class_id={cid}"
        before = self.admin("GET", journal_path)[1]["students"][0]
        wallet = lambda: self.req("GET", "/api/gifts", token=tok)[1]
        initial = wallet()["coins"]
        for correct, reward in [(11, 14), (12, 10), (12, 0), (7, 0)]:
            run = self.mcko_attempt(tok, wid, correct)
            with ThreadPoolExecutor(2) as pool:
                results = list(pool.map(lambda _: self.req("POST", "/api/mcko/finish", {"run": run}, tok), range(2)))
            for status, d in results:
                self.assertEqual((status, d["score"], d["max"], d["reward_btc"]), (200, correct, 14, reward))
        money = wallet()
        self.assertEqual((money["coins"] - initial, money["mcko_coins"], money["exam_coins"]), (24, 24, 0))
        self.assertCountEqual([r["delta"] for r in money["ledger"] if r["reason"] == "mcko"], [14, 10])
        w = self.req("GET", "/api/mcko", token=tok)[1]["works"][0]
        self.assertEqual((w["best"]["score"], w["reward_btc"], w["results"][-1]["score"]), (12, 24, 7))
        j = self.admin("GET", journal_path)[1]
        key = f"mcko:{wid}"
        self.assertEqual([(a["id"], a["kind"]) for a in j["assignments"]], [(key, "mcko")])
        pupil = j["students"][0]
        self.assertEqual((pupil["exam"], pupil["fc"], pupil["nums"]), (before["exam"], before["fc"], before["nums"]))
        self.assertEqual(pupil["cells"][key], {"st": "done", "score": 12, "max": 14, "pct": 86, "try": 2})
        report = next(w for w in self.admin("GET", "/api/admin/mcko/works")[1]["works"] if w["id"] == wid)
        self.assertEqual((report["started"], report["finished"], report["avg"]), (1, 1, 12))
        self.assertEqual(len(self.admin("GET", f"/api/admin/mcko/results?id={wid}")[1]["rows"]), 4)
        # тот же вариант новой работой: планка — лучший результат по этому набору вопросов, разбор уже видели
        again = self.admin("POST", "/api/admin/mcko/work", {"class_id": cid, "title": "Тот же вариант", "mode": "fixed",
                                                            "variant": 1, "tries": 2})[1]["id"]
        run = self.mcko_attempt(tok, again, 12)
        self.assertEqual(self.req("POST", "/api/mcko/finish", {"run": run}, tok)[1]["reward_btc"], 0)
        run = self.mcko_attempt(tok, again, 13)        # улучшение — только разница уровней (с множителем курса)
        level = lambda c: server.scaled_work_btc(100 * c / 14, 14)
        got = self.req("POST", "/api/mcko/finish", {"run": run}, tok)[1]["reward_btc"]
        self.assertTrue(0 < got <= level(13) - level(12), got)

    def test_mcko_hidden_rewards_publication_and_old_timeout(self):
        from concurrent.futures import ThreadPoolExecutor
        db = server.APP.db
        tok, sid, cid, wid = self.mcko_reward_work("Публикациев Максим", hidden=True)
        past = self.mcko_attempt(tok, wid, 11)
        cutoff = float(db.setting("mcko_btc_since"))
        db.x("UPDATE mcko_runs SET started=?, deadline=? WHERE id=?", (cutoff - 4000, cutoff - 100, past))
        # An old timed attempt first opened through the teacher report must retain the pupil's name and score.
        rows = self.admin("GET", f"/api/admin/mcko/results?id={wid}")[1]["rows"]
        self.assertEqual((rows[0]["reason"], rows[0]["score"], rows[0]["student"]), ("time", 11, "Публикациев Максим"))
        cell = self.admin("GET", f"/api/admin/class/journal?class_id={cid}")[1]["students"][0]["cells"][f"mcko:{wid}"]
        self.assertEqual((cell["st"], cell["score"]), ("done", 11))
        self.assertIsNone(db.q("SELECT reward_base FROM mcko_runs WHERE id=?", (past,), one=True)["reward_base"])
        run = self.mcko_attempt(tok, wid, 12)
        hidden = self.req("POST", "/api/mcko/finish", {"run": run}, tok)[1]
        self.assertTrue({"score", "reward_btc", "rows"}.isdisjoint(hidden))
        w = self.req("GET", "/api/mcko", token=tok)[1]["works"][0]
        self.assertEqual((w["best"], w["reward_btc"], w["results"][-1]["score"]), (None, None, None))
        coins = lambda: self.req("GET", "/api/gifts", token=tok)[1]["mcko_coins"]
        self.assertEqual(coins(), 0)
        publish = "/api/admin/mcko/work/publish"
        self.assertIn(self.req("POST", publish, {"id": wid}, tok)[0], (401, 403))
        other = self.admin("POST", "/api/admin/teacher/save", {"name": "Другой учитель", "login": "mckoother",
                                                               "password": "secret77", "invite": "MCKOOTHER"})[1]["id"]
        self.approve_fixture_teacher(other)
        status, _, cookie = self.teacher_req("", "POST", "/api/admin/login", {"login": "mckoother", "password": "secret77"})
        self.assertEqual(status, 200)
        self.assertEqual(self.teacher_req(cookie.split(";")[0], "POST", publish, {"id": wid})[0], 404)
        self.assertEqual(coins(), 0)
        expired = self.mcko_attempt(tok, wid, 12)
        db.x("UPDATE mcko_runs SET deadline=? WHERE id=?", (time.time() - server.MCKO_GRACE - 0.001, expired))
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(list(pool.map(lambda _: self.admin("POST", publish, {"id": wid})[0], range(2))), [200, 200])
        self.assertEqual(db.q("SELECT reason FROM mcko_runs WHERE id=?", (expired,), one=True)["reason"], "time")
        self.assertEqual(coins(), 10)
        view = self.req("GET", f"/api/mcko/run?run={run}", token=tok)[1]
        self.assertEqual((view["score"], view["reward_btc"]), (12, 10))
        self.assertNotIn("reward_btc", self.req("GET", f"/api/mcko/run?run={past}", token=tok)[1])
        run = self.mcko_attempt(tok, wid, 13)
        db.x("UPDATE mcko_runs SET deadline=? WHERE id=?", (time.time() - server.MCKO_GRACE - 0.001, run))
        view = self.req("GET", f"/api/mcko/run?run={run}", token=tok)[1]
        self.assertEqual((view["reason"], view["score"], view["reward_btc"], coins()), ("time", 14, 24, 34))
        self.assertEqual(self.admin("POST", publish, {"id": wid})[0], 200)
        self.admin("POST", "/api/admin/mcko/work/delete", {"id": wid})
        self.assertEqual(coins(), 34)

    def test_mcko_time_limit_and_teacher_bank(self):
        tok = self.login("Временов Тимур")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        cid = self.admin("POST", "/api/admin/class/save", {"name": "10Т"})[1]["id"]
        self.admin("POST", "/api/admin/class/members", {"class_id": cid, "students": [sid]})
        # своё задание учителя и отключённые задания банка: случайный вариант №1 берёт только своё
        st, d = self.admin("POST", "/api/admin/mcko/task", {"num": 1, "text": "Сколько будет 2+2?", "key": "4\nчетыре|4", "points": 1})
        self.assertEqual(st, 200, d)
        cq = d["id"]
        for v in range(1, 41):
            self.admin("POST", "/api/admin/mcko/off", {"q": f"inf10-t01-v{v:02d}", "off": True})
        bank = self.admin("GET", "/api/admin/mcko/bank")[1]
        self.assertEqual((len(bank["bank"]), len(bank["own"]), bank["own"][0]["db_id"]), (520, 1, cq))
        self.assertTrue(all(q["off"] for q in bank["bank"] if q["type"] == 1))
        wid = self.admin("POST", "/api/admin/mcko/work", {"class_id": cid, "mode": "random", "minutes": 5})[1]["id"]
        run = self.req("POST", "/api/mcko/start", {"work": wid, "last_name": "Временов", "first_name": "Тимур", "klass": "10Т"}, tok)[1]["run"]
        v = self.req("GET", f"/api/mcko/run?run={run}", token=tok)[1]
        self.assertEqual(v["tasks"][0]["id"], f"c{cq}")
        self.assertNotIn("четыре", json.dumps(v, ensure_ascii=False))
        self.req("POST", "/api/mcko/save", {"run": run, "q": f"c{cq}", "values": ["4", "4"]}, tok)
        # время вышло: работа сдаётся сама при следующем обращении, сохранить ответ уже нельзя
        server.APP.db.x("UPDATE mcko_runs SET deadline=? WHERE id=?", (time.time() - 60, run))
        self.assertEqual(self.req("POST", "/api/mcko/save", {"run": run, "q": f"c{cq}", "values": ["1"]}, tok)[0], 409)
        v = self.req("GET", f"/api/mcko/run?run={run}", token=tok)[1]
        self.assertEqual((v["reason"], v["score"]), ("time", 1))
        # учитель-ученик в разделе не участвует; чужая работа учителю не видна
        st, d = self.admin("POST", "/api/admin/teacher/save", {"name": "Другая Учительница", "login": "mkother", "password": "secret77", "invite": "MKOTH1"})
        self.assertEqual(st, 200, d)
        self.approve_fixture_teacher(d["id"])
        server.APP.db.x("INSERT INTO admin_sessions(token, expires, teacher_id) VALUES('mkoth', ?, ?)", (time.time() + 3600, d["id"]))
        self.assertEqual(self.teacher_req("egeadm=mkoth", "GET", f"/api/admin/mcko/results?id={wid}")[0], 404)
        self.assertEqual(self.teacher_req("egeadm=mkoth", "POST", "/api/admin/mcko/work", {"class_id": cid})[0], 404)
        self.assertEqual(self.teacher_req("egeadm=mkoth", "GET", "/api/admin/mcko/bank")[1]["own"], [])
        self.admin("POST", "/api/admin/teacher/delete", {"id": d["id"]})
        self.admin("POST", "/api/admin/mcko/task/delete", {"id": cq})
        server.APP.db.x("DELETE FROM mcko_off")
        self.admin("POST", "/api/admin/mcko/work/delete", {"id": wid})
        self.admin("POST", "/api/admin/class/delete", {"id": cid})
    # ------------------------------------------------------------ код сайта для посетителей
    def raw(self, path, cookie=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", path, headers={"Cookie": cookie} if cookie else {})
        r = c.getresponse()
        body = r.read().decode("utf-8", "replace")
        c.close()
        return r.status, body, r.getheader("Cache-Control") or ""

    def test_site_code_for_visitors(self):
        import shutil
        repo = Path(__file__).resolve().parent.parent
        for name in ("admin.html", "admin.js", "admin-login.js", "app.js"):
            shutil.copy(repo / name, self.tmp / name)
        (self.tmp / "min").mkdir(exist_ok=True)
        (self.tmp / "min" / "app.js").write_text("/* © Egeshka */(function(){})();", encoding="utf-8")
        shutil.copy(repo / "min" / "admin.js", self.tmp / "min" / "admin.js")
        (self.tmp / "maps").mkdir(exist_ok=True)                 # таблицы мест для «Ошибок» — только на сервере
        (self.tmp / "maps" / "app.js.json").write_text('{"version":1,"lines":[]}', encoding="utf-8")
        try:
            self._site_code_checks()
        finally:
            shutil.rmtree(self.tmp / "min")
            shutil.rmtree(self.tmp / "maps")
            for name in ("admin.html", "admin.js", "admin-login.js", "app.js"):
                (self.tmp / name).unlink()

    def _site_code_checks(self):
        # панель учителя: без входа — только форма входа, с входом — код панели; ни то ни другое не кэшируется надолго
        st, body, cc = self.raw("/admin.js?v=1")
        self.assertEqual(st, 200)
        self.assertIn("api/admin/login", body)
        self.assertNotIn("mkBank", body)
        self.assertIn("private", cc)
        server.APP.db.x("INSERT OR IGNORE INTO admin_sessions(token, expires) VALUES('admtest', ?)", (time.time() + 3600,))
        st, body, cc = self.raw("/admin.js?v=1", "egeadm=admtest")
        self.assertEqual(st, 200)
        self.assertGreater(len(body), 100000)
        self.assertIn("private", cc)
        # посетителю уходит сжатая копия (если min/ собран), а исходные модули и сервер не отдаются
        st, body, _ = self.raw("/app.js")
        self.assertEqual(st, 200)
        self.assertTrue(body.startswith("/* © Egeshka"))
        for path in ("/src/app/01-core.js", "/server.py", "/data/mcko_bank.json", "/tools/minify.py", "/min/app.js", "/maps/app.js.json"):
            self.assertEqual(self.raw(path)[0], 404, path)
        page = self.raw("/admin")[1]
        self.assertRegex(page, r'admin\.js\?v=[0-9a-f]+')
        # приложение Arduino и его исходники — только с доступом к лабораториям
        self.assertEqual(self.raw("/arduino/app.js")[0], 403)
        self.assertEqual(self.raw("/arduino/source/src/app.js")[0], 403)

    # ------------------------------------------------------------ прогресс лаборатории Arduino
    def test_arduino_progress_for_teacher(self):
        tok = self.login("Ардуинов Артём")
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        junior = [["first-light", "Первый свет", 1, 1, 1], ["blink", "Мигание", 1, 0, 0]] + [[f"l{i}", f"Урок {i}", 0, 0, 0] for i in range(3, 37)]
        body = {"tracks": {"junior": junior, "senior": []}}
        # без пароля лаборатории Arduino прогресс не принимается
        self.assertTrue(self.req("POST", "/api/arduino/progress", body, tok)[1].get("skipped"))
        server.APP.db.x("UPDATE students SET ard=1 WHERE id=?", (sid,))
        pw = server.APP.db.setting("ard_pw")
        if not pw:
            server.APP.db.x("INSERT OR REPLACE INTO settings(key, value) VALUES('ard_pw', 'x')")
        try:
            self.assertEqual(self.req("POST", "/api/arduino/progress", {"tracks": {"junior": [["Bad id!", "", 1, 1, 1]]}}, tok)[0], 400)
            self.assertEqual(self.req("POST", "/api/arduino/progress", {"tracks": "x"}, tok)[0], 400)
            self.assertEqual(self.req("POST", "/api/arduino/progress", body, tok), (200, {"ok": True}))
            st, d = self.admin("GET", "/api/admin/arduino")
            self.assertEqual(st, 200, d)
            me = next(x for x in d["students"] if x["id"] == sid)
            self.assertEqual((me["junior"]["done"], me["junior"]["started"], me["senior"]["done"], me["junior"]["steps"][:3]), (1, 1, 0, [3, 1, 0]))
            self.assertEqual([t["total"] for t in d["tracks"]], [36, 36])
            self.assertIsNotNone(me["last"])
            st, d = self.admin("GET", f"/api/admin/arduino/student?id={sid}")
            self.assertEqual(d["tracks"]["junior"][1], {"id": "blink", "title": "Мигание", "theory": True, "circuit": False, "run": False})
            # новый компьютер / очищенный браузер: пустая сводка не стирает пройденное, а страница забирает его с сервера
            empty = {"tracks": {"junior": [[x[0], x[1], 0, 0, 0] for x in junior], "senior": []}}
            self.assertEqual(self.req("POST", "/api/arduino/progress", empty, tok)[0], 200)
            st, got = self.req("GET", "/api/arduino/progress", token=tok)
            self.assertEqual(got["tracks"]["junior"][:2], [["first-light", "Первый свет", 1, 1, 1], ["blink", "Мигание", 1, 0, 0]])
            more = {"tracks": {"junior": [["blink", "Мигание", 0, 1, 0]], "senior": []}}
            self.req("POST", "/api/arduino/progress", more, tok)
            got = self.req("GET", "/api/arduino/progress", token=tok)[1]["tracks"]["junior"]
            self.assertIn(["blink", "Мигание", 1, 1, 0], got)
            self.assertIn(["first-light", "Первый свет", 1, 1, 1], got)     # урока нет в сводке — остаётся с сервера
            self.req("POST", "/api/arduino/progress", body, tok)            # вернуть порядок уроков для проверок ниже
            server.APP.db.x("UPDATE arduino_progress SET data=?, updated=? WHERE student_id=?",
                            (server.json.dumps(server.arduino_merge({}, server.arduino_clean(body["tracks"])), ensure_ascii=False, separators=(",", ":")), me["last"], sid))
            # тот же прогресс ещё раз — время активности не двигается
            last = me["last"]
            time.sleep(0.01)
            self.req("POST", "/api/arduino/progress", body, tok)
            self.assertEqual(server.APP.db.q("SELECT updated FROM arduino_progress WHERE student_id=?", (sid,), one=True)["updated"], last)
            # чужой учитель ученика не видит
            st, t = self.admin("POST", "/api/admin/teacher/save", {"name": "Учитель Ардуино", "login": "ardt", "password": "secret77", "invite": "ARDT11"})
            self.approve_fixture_teacher(t["id"])
            server.APP.db.x("INSERT INTO admin_sessions(token, expires, teacher_id) VALUES('ardtok', ?, ?)", (time.time() + 3600, t["id"]))
            self.assertNotIn(sid, [x["id"] for x in self.teacher_req("egeadm=ardtok", "GET", "/api/admin/arduino")[1]["students"]])
            self.assertEqual(self.teacher_req("egeadm=ardtok", "GET", f"/api/admin/arduino/student?id={sid}")[0], 404)
            self.admin("POST", "/api/admin/teacher/delete", {"id": t["id"]})
        finally:
            server.APP.db.x("DELETE FROM arduino_progress WHERE student_id=?", (sid,))
            self.admin("POST", "/api/admin/student/delete", {"id": sid})      # лишний ученик не должен менять рейтинги других тестов
            if not pw:
                server.APP.db.x("DELETE FROM settings WHERE key='ard_pw'")


    def test_teacher_logins_and_actions_are_logged_with_ip(self):
        # учитель: неудачная попытка и вход с адреса, создание класса — всё в журнале у главного с IP и устройством
        st, d = self.admin("POST", "/api/admin/teacher/save", {"name": "Журналова Жанна", "login": "zhanna",
                                                                "password": "secret77", "invite": "ZHAN1"})
        self.assertEqual(st, 200, d)
        tid = d["id"]
        self.approve_fixture_teacher(tid)
        server.THROTTLE.fails.clear()
        self.assertEqual(self.creq("POST", "/api/admin/login", {"login": "zhanna", "password": "Zq7-wrong-pass"}, ip="198.51.100.7")[0], 403)
        self.assertEqual(self.creq("POST", "/api/admin/login", {"login": "nobody", "password": "Zq7-wrong-pass"}, ip="198.51.100.8")[0], 403)
        server.THROTTLE.fails.clear()
        st, _, ck = self.creq("POST", "/api/admin/login", {"login": "zhanna", "password": "secret77"}, ip="198.51.100.7")
        self.assertEqual(st, 200)
        st, d, _ = self.creq("POST", "/api/admin/class/save", {"name": "Чужой 11Б"}, cookie=ck, ip="198.51.100.9")
        self.assertEqual(st, 200, d)
        # обычный учитель журнал не видит
        self.assertEqual(self.creq("GET", "/api/admin/security", cookie=ck, ip="198.51.100.9")[0], 403)
        st, d = self.admin("GET", f"/api/admin/security?teacher_id={tid}")
        self.assertEqual(st, 200, d)
        log = d["log"]
        ok_login = next(r for r in log if r["event"] == "login" and r["ok"])
        self.assertEqual((ok_login["ip"], ok_login["teacher"], ok_login["new_ip"]), ("198.51.100.7", "Журналова Жанна", True))
        self.assertTrue(any(r["event"] == "login" and not r["ok"] and r["ip"] == "198.51.100.7" for r in log))
        act = next(r for r in log if r["event"] == "action")
        self.assertEqual((act["what"], act["ip"], act["sess"]), ("создал или переименовал класс", "198.51.100.9", ok_login["sess"]))
        self.assertIn("Чужой 11Б", act["detail"])
        self.assertTrue(any(c["name"] == "Чужой 11Б" for c in d["classes"]))
        sess = [r for r in d["sessions"] if r["sess"] == ok_login["sess"]]
        self.assertEqual((len(sess), sess[0]["ip"], sess[0]["last_ip"]), (1, "198.51.100.7", "198.51.100.9"))
        # пароли в журнал не попадают; попытка с несуществующим логином — в общей сводке
        st, d = self.admin("GET", "/api/admin/security")
        self.assertNotIn("secret77", json.dumps(d, ensure_ascii=False))
        self.assertNotIn("Zq7-wrong-pass", json.dumps(d, ensure_ascii=False))
        self.assertGreaterEqual(d["unknown_fails"], 1)
        # главный завершает чужой вход — панель на том устройстве закрывается
        st, r = self.admin("POST", "/api/admin/security/end", {"sess": sess[0]["sess"]})
        self.assertEqual((st, r["ended"]), (200, 1))
        self.assertEqual(self.creq("GET", "/api/admin/me", cookie=ck)[0], 401)
        st, d = self.admin("GET", f"/api/admin/security?teacher_id={tid}")
        self.assertFalse(any(r["sess"] == ok_login["sess"] for r in d["sessions"]))
        self.assertEqual(d["log"][0]["event"], "end")


    def test_main_teacher_logs_in_with_code_from_email(self):
        db = server.APP.db
        old = db.q("SELECT pw, email FROM teachers WHERE is_main=1", one=True)
        old_policy = db.setting("main_login_code")
        db.x("DELETE FROM settings WHERE key='main_login_code'")
        db.x("UPDATE teachers SET pw=?, email=? WHERE is_main=1", (server.hash_pw("Main-Pass-91"), "owner@example.ru"))
        db.x("DELETE FROM admin_codes")
        sent = []
        try:
            with mock.patch.object(server, "smtp_conf", lambda: {"SMTP_HOST": "x"}), \
                 mock.patch.object(server, "LOGIN_CODE_RETRY_SEC", 0), \
                 mock.patch.object(server, "send_mail", lambda to, subj, h, t: sent.append((to, subj, t)) or True):
                server.THROTTLE.fails.clear()
                # верный пароль — сессии нет, на почту ушёл код
                st, d, ck = self.creq("POST", "/api/admin/login", {"login": "owner@example.ru", "password": "Main-Pass-91"}, ip="198.51.100.20")
                self.assertEqual(st, 200, d)
                self.assertEqual((d.get("need_code"), d["to"], ck), (True, "o•••@example.ru", ""))
                for _ in range(30):
                    if sent:
                        break
                    time.sleep(0.05)
                to, subj, text = sent[0]
                code = re.search(r"\b(\d{6})\b", subj).group(1)
                self.assertEqual(to, "owner@example.ru")
                self.assertIn("198.51.100.20", text)
                self.assertNotIn(code, json.dumps(d))                        # код только в письме, не в ответе
                # неверный код — нет входа; верный — вход; второй раз тот же код не работает
                st, d2, ck = self.creq("POST", "/api/admin/login", {"ticket": d["ticket"], "code": "000000" if code != "000000" else "111111"})
                self.assertEqual((st, ck), (403, ""))
                self.assertIn("осталось попыток: 4", d2["error"])
                server.THROTTLE.fails.clear()
                st, _, ck = self.creq("POST", "/api/admin/login", {"ticket": d["ticket"], "code": code})
                self.assertEqual(st, 200)
                self.assertTrue(ck.startswith("egeadm="))
                self.assertEqual(self.creq("GET", "/api/admin/me", cookie=ck)[1]["is_main"], 1)
                self.assertEqual(self.creq("POST", "/api/admin/login", {"ticket": d["ticket"], "code": code})[0], 410)
                # подобрать код нельзя: после 5 ошибок билет сгорает
                st, d, _ = self.creq("POST", "/api/admin/login", {"login": "owner@example.ru", "password": "Main-Pass-91"})
                for _ in range(5):
                    self.creq("POST", "/api/admin/login", {"ticket": d["ticket"], "code": "12345x"})
                    server.THROTTLE.fails.clear()
                self.assertEqual(self.creq("POST", "/api/admin/login", {"ticket": d["ticket"], "code": "123456"})[0], 410)
                # журнал: код отправлен, неудачный код, вход
                st, sec = self.admin("GET", "/api/admin/security")
                self.assertTrue(sec["code_login"]["on"])
                events = [(r["event"], r["ok"], r["detail"]) for r in sec["log"]]
                self.assertIn(("code", True, "пароль верный, письмо с кодом принято SMTP"), events)
                self.assertIn(("login", False, "неверный код из письма"), events)
            # Once required, SMTP loss cannot downgrade the principal to password-only login.
            with mock.patch.object(server, "smtp_conf", lambda: None):
                st, d, ck = self.creq("POST", "/api/admin/login", {"login": "owner@example.ru", "password": "Main-Pass-91"})
                self.assertEqual((st, ck), (503, ""))
        finally:
            db.x("UPDATE teachers SET pw=?, email=? WHERE is_main=1", (old["pw"], old["email"]))
            db.x("DELETE FROM settings WHERE key='main_login_code'")
            if old_policy is not None:
                db.setting("main_login_code", old_policy)
            server.THROTTLE.fails.clear()


    def test_teacher_logs_in_with_code_from_email(self):
        db = server.APP.db
        tid = db.x("""INSERT INTO teachers(name, login, pw, invite, is_main, created, email, email_ok, moderation)
                      VALUES('Кодов Учитель', 'kodteach', ?, 'KODT77', 0, ?, 'kod@example.ru', 1, 'approved')""",
                   (server.hash_pw("Teach-Pass-42"), time.time()))
        sent = []
        try:
            with mock.patch.object(server, "smtp_conf", lambda: {"SMTP_HOST": "x"}), \
                 mock.patch.object(server, "LOGIN_CODE_RETRY_SEC", 0), \
                 mock.patch.object(server, "send_mail", lambda to, subj, h, t: sent.append((to, subj, t)) or True):
                server.THROTTLE.fails.clear()
                # верный пароль — сессии нет, код ушёл на почту учителя
                st, d, ck = self.creq("POST", "/api/admin/login", {"login": "kodteach", "password": "Teach-Pass-42"})
                self.assertEqual(st, 200, d)
                self.assertEqual((d.get("need_code"), d["to"], d["backup"], ck), (True, "k•••@example.ru", False, ""))
                to, subj, text = sent[-1]
                code = re.search(r"\b(\d{6})\b", subj).group(1)
                self.assertEqual(to, "kod@example.ru")
                self.assertIn("панель учителя", text)
                self.assertNotIn("главного", text)
                # неверный код — нет входа; верный — вход своим аккаунтом; повтор того же кода не работает
                st, d2, ck = self.creq("POST", "/api/admin/login", {"ticket": d["ticket"], "code": "000000" if code != "000000" else "111111"})
                self.assertEqual((st, ck), (403, ""))
                server.THROTTLE.fails.clear()
                st, _, ck = self.creq("POST", "/api/admin/login", {"ticket": d["ticket"], "code": code})
                self.assertEqual(st, 200)
                me = self.creq("GET", "/api/admin/me", cookie=ck)[1]
                self.assertEqual((me["id"], me["is_main"]), (tid, 0))
                self.assertEqual(self.creq("POST", "/api/admin/login", {"ticket": d["ticket"], "code": code})[0], 410)
                # почта не подтверждена — подтверждать нечем: вход по паролю (панель всё равно закрыта до подтверждения)
                db.x("UPDATE teachers SET email_ok=0 WHERE id=?", (tid,))
                server.THROTTLE.fails.clear()
                st, d, ck = self.creq("POST", "/api/admin/login", {"login": "kodteach", "password": "Teach-Pass-42"})
                self.assertEqual((st, d.get("need_code")), (200, None))
                self.assertTrue(ck.startswith("egeadm="))
                db.x("UPDATE teachers SET email_ok=1 WHERE id=?", (tid,))
            # на сервере не настроена почта — код отправить некуда, вход по паролю
            with mock.patch.object(server, "smtp_conf", lambda: None):
                server.THROTTLE.fails.clear()
                st, d, ck = self.creq("POST", "/api/admin/login", {"login": "kodteach", "password": "Teach-Pass-42"})
                self.assertEqual((st, d.get("need_code")), (200, None))
            # почта настроена, но письмо не ушло — не пускаем без кода
            with mock.patch.object(server, "smtp_conf", lambda: {"SMTP_HOST": "x"}), \
                 mock.patch.object(server, "LOGIN_CODE_RETRY_SEC", 0), \
                 mock.patch.object(server, "send_mail", lambda *a: False):
                server.THROTTLE.fails.clear()
                st, d, ck = self.creq("POST", "/api/admin/login", {"login": "kodteach", "password": "Teach-Pass-42"})
                self.assertEqual((st, ck), (503, ""))
        finally:
            db.x("DELETE FROM admin_sessions WHERE teacher_id=?", (tid,))
            db.x("DELETE FROM admin_codes WHERE teacher_id=?", (tid,))
            db.x("DELETE FROM teacher_log WHERE teacher_id=?", (tid,))
            db.x("DELETE FROM teachers WHERE id=?", (tid,))
            server.THROTTLE.fails.clear()


    def test_intellectual_megapolis_section(self):
        import im
        tok = self.login("Мегаполисов Марк")
        db = server.APP.db
        sid = self.req("GET", "/api/me", token=tok)[1]["sid"]
        # раздел закрыт, пока главный учитель не задал пароль
        self.assertEqual(self.req("GET", "/api/im", token=tok)[1], {"access": False, "pw_set": False})
        self.assertEqual(self.req("POST", "/api/im/unlock", {"password": "x"}, tok)[0], 403)
        self.assertEqual(self.req("GET", "/api/im/task?slot=1", token=tok)[0], 403)
        st, d = self.admin("POST", "/api/admin/access", {"kind": "im", "password": "mega-2027"})
        self.assertEqual(st, 200, d)
        self.assertTrue(d["im"]["set"])
        # общий пароль разделов «Мегаполис» не открывает
        self.admin("POST", "/api/admin/access", {"all": "common-pw-1"})
        self.assertEqual(self.req("POST", "/api/im/unlock", {"password": "common-pw-1"}, tok)[0], 403)
        for kind in ("course", "pyc", "lab"):                          # общий пароль другим тестам не нужен
            self.admin("POST", "/api/admin/access", {"kind": kind, "off": True})
        self.assertEqual(self.req("POST", "/api/im/unlock", {"password": "mega-2027"}, tok)[1], {"access": True})
        self.assertTrue(self.req("GET", "/api/me", token=tok)[1]["im"])
        st, d = self.req("GET", "/api/im", token=tok)
        self.assertEqual((len(d["slots"]), sum(s["points"] for s in d["slots"]), d["minutes"], d["max"]), (10, 60, 120, 60))
        self.assertEqual([s["demo"]["ans"] for s in d["slots"]], ["2", "4", "8", "500", "5, 2", "3", "85", "7", "0,34", "1236; 2400"])
        # тренировка: задание без ответа; ответ проверяет сервер и показывает решение
        t = self.req("GET", "/api/im/task?slot=7", token=tok)[1]["task"]
        self.assertEqual(set(t), {"id", "slot", "kind", "html"})
        real = im.task(t["id"])
        st, r = self.req("POST", "/api/im/check", {"id": t["id"], "answer": "-1"}, tok)
        self.assertEqual((r["ok"], r["ans"]), (False, real["ans"]))
        self.assertIn("<p>", r["sol"])
        st, r = self.req("POST", "/api/im/check", {"id": t["id"], "answer": real["ans"]}, tok)
        self.assertTrue(r["ok"])
        self.assertEqual(r["stats"]["7"], {"tries": 2, "ok": 1, "last": [0, 1]})
        # пробный вариант: по одному заданию каждого номера, ответов нет; сдача — баллы по номерам
        st, tr = self.req("POST", "/api/im/trial/start", {}, tok)
        self.assertEqual(sorted(x["slot"] for x in tr["items"]), list(range(1, 11)))
        self.assertNotIn("ans", json.dumps(tr["items"]))
        self.assertEqual(self.req("POST", "/api/im/trial/start", {}, tok)[1]["id"], tr["id"])     # идущий вариант не плодится
        right = {x["id"]: im.task(x["id"])["ans"] for x in tr["items"] if x["slot"] in (1, 7, 10)}
        self.assertEqual(self.req("POST", "/api/im/trial/save", {"id": tr["id"], "answers": right}, tok)[0], 200)
        st, res = self.req("POST", "/api/im/trial/finish", {"id": tr["id"]}, tok)
        self.assertEqual((res["score"], res["max"]), (3 + 8 + 9, 60))
        self.assertEqual(sum(r["got"] for r in res["rows"]), 20)
        self.assertEqual(self.req("POST", "/api/im/trial/save", {"id": tr["id"], "answers": {}}, tok)[0], 409)
        self.assertEqual(self.req("GET", "/api/im", token=tok)[1]["trials"][0]["score"], 20)
        # время вышло — вариант сдаётся сам по сохранённым ответам
        st, tr2 = self.req("POST", "/api/im/trial/start", {}, tok)
        self.assertNotEqual(tr2["id"], tr["id"])
        db.x("UPDATE im_trials SET deadline=? WHERE id=?", (time.time() - 3600, tr2["id"]))
        self.assertIsNone(self.req("GET", "/api/im", token=tok)[1]["active"])
        self.assertIsNotNone(db.q("SELECT finished FROM im_trials WHERE id=?", (tr2["id"],), one=True)["finished"])
        # учитель видит ученика по номерам и пробным вариантам; банк — с ответами
        st, a = self.admin("GET", "/api/admin/im")
        me = next(x for x in a["students"] if x["id"] == sid)
        self.assertEqual((me["unlocked"], me["best"], me["trials"]), (True, 20, 2))
        b = self.admin("GET", "/api/admin/im/bank?slot=3")[1]["tasks"]
        self.assertEqual(len(b), 12)
        self.assertTrue(all(x["ans"] and x["sol"] for x in b))
        # закрыть доступ всем
        self.admin("POST", "/api/admin/access", {"kind": "im", "revoke": True})
        self.assertFalse(self.req("GET", "/api/im", token=tok)[1]["access"])
        self.admin("POST", "/api/admin/access", {"kind": "im", "off": True})

    def test_megapolis_answer_check(self):
        import im
        c = lambda kind, ans, a, val=None: im.check(dict(kind=kind, ans=ans, **({"val": val} if val else {})), a)
        self.assertTrue(c("choice", "2", "2") and c("choice", "2", "Б") and c("choice", "2", "8", "8") and c("choice", "2", " 2. "))
        self.assertFalse(c("choice", "2", "3") or c("choice", "2", ""))
        self.assertTrue(c("num", "0,34", "0.34") and c("num", "0,40", "0,4") and c("num", "85", " 85 "))
        self.assertFalse(c("num", "85", "84"))
        self.assertTrue(c("pair", "5, 2", "5,2") and c("pair", "1236; 2400", "1236;2400") and c("pair", "1236; 2400", "1236 2400"))
        self.assertFalse(c("pair", "5, 2", "2, 5") or c("pair", "5, 2", "5"))
        # каждое задание банка принимает свой эталонный ответ
        for t in im.bank()["tasks"]:
            self.assertTrue(im.check(t, t["ans"]), t["id"])
        # вариант сдан дважды (двойное нажатие) — ответы в журнале один раз, баллы те же
        db = server.APP.db
        self.login("Двойнов Дмитрий")
        sid = db.q("SELECT id FROM students WHERE name LIKE 'Двойнов%'", one=True)["id"]
        r = im.trial_start(db, sid)
        items = json.loads(r["items"])
        ans = {items[0]: im.task(items[0])["ans"]}
        import threading
        out = []
        ths = [threading.Thread(target=lambda: out.append(im.trial_finish(db, sid, r, ans))) for _ in range(4)]
        [t.start() for t in ths]
        [t.join() for t in ths]
        self.assertEqual(len({x["score"] for x in out}), 1)
        self.assertEqual(db.q("SELECT COUNT(*) c FROM im_attempts WHERE trial_id=?", (r["id"],), one=True)["c"], len(items))


class MailHeadersTest(unittest.TestCase):
    def test_mail_has_date_message_id_and_both_parts(self):
        """Письма сайта: дата, Message-ID на домене отправителя, текст и HTML — без них почта чаще уходит в спам."""
        sent = []

        class FakeSMTP:
            def __init__(self, *a, **kw): pass
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def login(self, *a): pass
            def send_message(self, msg): sent.append(msg)

        conf = {"SMTP_HOST": "smtp.test", "SMTP_PORT": "465", "SMTP_USER": "", "SMTP_PASS": "",
                "SMTP_FROM": "Egeshka <noreply@egeshka.online>"}
        with mock.patch.object(server, "smtp_conf", return_value=conf), mock.patch("smtplib.SMTP_SSL", FakeSMTP):
            self.assertTrue(server.send_mail("pupil@example.com", "Тема", "<p>Привет</p>", "Привет"))
        msg = sent[0]
        self.assertTrue(msg["Date"])
        self.assertRegex(msg["Message-ID"], r"^<[^@>]+@egeshka\.online>$")
        self.assertEqual(msg["Auto-Submitted"], "auto-generated")
        self.assertEqual([p.get_content_type() for p in msg.iter_parts()], ["text/plain", "text/html"])


class NumberFixTest(unittest.TestCase):
    def test_turtle_moves_to_6(self):
        import clusters
        tasks = [{"id": "x:1", "n": 2, "html": "<p>Исполнитель Черепаха действует на плоскости… Повтори 7 [Вперёд 5 Направо 90]</p>"},
                 {"id": "x:2", "n": 3, "html": "<p>Магазины района Черепахино: сколько плинтуса продано?</p>"},
                 {"id": "x:3", "n": 6, "html": "<p>Черепаха: Повтори 4 [Вперёд 10 Направо 90]</p>"}]
        self.assertEqual(clusters.fix_numbers(tasks), [("x:1", 2, 6)])
        self.assertEqual([t["n"] for t in tasks], [6, 3, 6])


class AppBuildTest(unittest.TestCase):
    def test_app_js_built_from_modules(self):
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
        import build_app
        self.assertEqual(build_app.OUT.read_text(encoding="utf-8"), build_app.build(),
                         "app.js не собран из src/app/*.js — запустите python3 tools/build_app.py")


if __name__ == "__main__":
    unittest.main()
