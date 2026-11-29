"""Пользовательские черновики и явно прикреплённые решения к заданиям банка."""
import json
import time


def index_value(value):
    if type(value) not in (int, str):
        return None
    text = str(value)
    if not text.isascii() or not text.isdigit() or len(text) > 18 or text != str(int(text)):
        return None
    return int(text)


def handle_solution(handler, method, qs, data, *, db, bank, asg_code, max_length, exam_limit):
    if method not in ('GET', 'POST'):
        return handler.err(405, 'Нужен GET или POST')
    pupil = handler.student(data)
    if not pupil:
        return handler.err(401, 'нужно войти')
    if not bank.ensure():
        return handler.err(503, 'банк заданий не собран')
    source = data if method == 'POST' else qs
    tid = bank.real(str(source.get('task') or ''))
    if tid not in bank.tasks:
        return handler.err(404, 'задание не найдено — обновите страницу')
    draft = 'draft' in source
    if draft and source['draft'] not in (True, '1'):
        return handler.err(400, 'Неверный режим черновика')
    aid = index_value(source['assignment']) if 'assignment' in source else None
    if 'assignment' in source and aid is None:
        return handler.err(400, 'Неверный номер работы')
    exam_id = source.get('exam')
    if ('exam' in source and (not isinstance(exam_id, str) or not exam_id or aid)
            or 'slot' in source and not exam_id or 'generation' in source and not aid
            or draft and aid is None and not exam_id):
        return handler.err(400, 'Нужно указать контекст решения')
    if draft and method == 'POST' and 'code' not in source:
        return handler.err(400, 'Нужно передать текст черновика')
    code = source.get('code', '') if method == 'POST' else ''
    if not isinstance(code, str):
        return handler.err(400, 'Код должен быть строкой')
    if len(code) > max_length:
        return handler.err(413, 'Решение слишком длинное (больше 50 000 символов)')
    base = source.get('base_ts')
    if 'base_ts' in source and base is not None and (type(base) not in (int, float) or not 0 <= base < 1e15):
        return handler.err(400, 'Неверная версия черновика')

    sid = pupil['id']
    status = 200
    # Проверка назначения и запись выполняются под одним замком с завершением работы.
    with db.transaction() if method == 'POST' else db.lock:
        now = time.time()
        scope = 'training'
        slot = None
        if aid:
            work = db.q('''SELECT * FROM assignments WHERE id=? AND class_id=?
                           AND (student_id IS NULL OR student_id=?)''', (aid, pupil['class_id'], sid), one=True)
            if not work or tid not in json.loads(work['tasks'] or '[]'):
                return handler.err(404, 'Задание этой работы не найдено')
            run = db.q('SELECT * FROM asg_runs WHERE asg_id=? AND student_id=?', (aid, sid), one=True) if work['strict'] else None
            if work['strict'] and not run:
                return handler.err(409, 'Сначала начните самостоятельную')
            generation = run['started'] if run else work['created']
            if 'generation' in source:
                try:
                    same_work = float(source['generation']) == generation
                except (ValueError, TypeError, OverflowError):
                    same_work = False
                if not same_work:
                    return handler.err(409, 'Эта попытка больше не доступна')
            scope = f'work:{aid}:{generation}'
            if method == 'POST' and (work['closed'] or work['due'] and now > work['due'] or run and run['finished']):
                return handler.err(409, 'Работа уже завершена')
        elif exam_id:
            exam = db.q('SELECT * FROM exams WHERE id=? AND student_id=?', (exam_id, sid), one=True)
            items = json.loads(exam['tasks'] or '[]') if exam else []
            if tid not in items:
                return handler.err(404, 'Задание этого варианта не найдено')
            if 'slot' in source:
                slot = index_value(source['slot'])
                if slot is None or slot >= len(items) or items[slot] != tid:
                    return handler.err(400, 'Неверная позиция задания в варианте')
            elif items.count(tid) == 1:
                slot = items.index(tid)
            else:
                return handler.err(400, 'Нужно указать позицию задания в варианте')
            if method == 'POST' and (exam['finished'] or now > exam['started'] + exam_limit):
                return handler.err(409, 'Вариант уже завершён')
            scope = f'exam:{exam_id}:{slot}'

        if method == 'POST' and not draft:
            db.x('INSERT INTO solution_history(student_id,task_id,code,ts,assignment_id,exam_id,exam_slot) VALUES(?,?,?,?,?,?,?)',
                 (sid, tid, code, now, 0 if exam_id else aid, exam_id, slot))
            if code.strip():
                db.x('''INSERT INTO solutions(student_id,task_id,code,ts) VALUES(?,?,?,?)
                        ON CONFLICT(student_id,task_id) DO UPDATE SET code=excluded.code, ts=excluded.ts''',
                     (sid, tid, code, now))
            else:
                db.x('DELETE FROM solutions WHERE student_id=? AND task_id=?', (sid, tid))
            result = {'ok': True}
        else:
            if aid:
                attached = asg_code(db, work, sid, tid, run, legacy=False)
            elif exam_id:
                attached = db.q('''SELECT code,ts FROM solution_history WHERE student_id=? AND task_id=?
                                   AND exam_id=? AND exam_slot=? ORDER BY ts DESC,id DESC LIMIT 1''',
                                (sid, tid, exam_id, slot), one=True)
            elif aid == 0:
                attached = db.q('''SELECT code,ts FROM solution_history WHERE student_id=? AND task_id=?
                                   AND assignment_id=0 AND exam_id IS NULL ORDER BY ts DESC,id DESC LIMIT 1''',
                                (sid, tid), one=True)
            else:
                # Старый клиент без контекста запрашивает последнее прикрепление.
                attached = db.q('SELECT code,ts FROM solutions WHERE student_id=? AND task_id=?', (sid, tid), one=True)
            if draft:
                row = db.q('SELECT code,ts FROM solution_drafts WHERE student_id=? AND task_id=? AND scope=?',
                           (sid, tid, scope), one=True) or attached
                if method == 'POST':
                    if row and row['code'] == code:
                        result = {'ok': True, 'ts': row['ts']}
                    elif 'base_ts' in source and (row['ts'] if row else None) != base:
                        status = 409
                        result = {'error': 'Черновик изменён на другом устройстве',
                                  'ts': row['ts'] if row else None, 'code': row['code'] if row else ''}
                    else:
                        db.x('''INSERT INTO solution_drafts(student_id,task_id,scope,code,ts) VALUES(?,?,?,?,?)
                                ON CONFLICT(student_id,task_id,scope) DO UPDATE SET code=excluded.code, ts=excluded.ts''',
                             (sid, tid, scope, code, now))
                        result = {'ok': True, 'ts': now}
                else:
                    result = {'code': row['code'] if row else '', 'ts': row['ts'] if row else None,
                              'attached': bool(attached and attached['code'] and attached['code'] == row['code'])}
            else:
                result = {'code': attached['code'] if attached else '', 'ts': attached['ts'] if attached else None}
    return handler.send_json(result, status)
