"""Build the pupil-facing contents of a printable assignment, independently of grade reports."""
import json
import re
from urllib.parse import quote

import assignment_pdf_content as content


class HandoutError(ValueError):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def issued_sets(db, teacher_id, main_teacher_id, query, batch_title):
    # Scope the whole lookup to this teacher. A mixed or deleted batch must never
    # quietly become a different handout containing just the accessible rows.
    raw = query.get('ids') or query.get('id') or ''
    if not re.fullmatch(r'[1-9][0-9]{0,17}(?:,[1-9][0-9]{0,17})*', raw):
        raise HandoutError(400, 'Укажите номер подборки.')
    ids = list(dict.fromkeys(map(int, raw.split(','))))
    rows = {}
    for start in range(0, len(ids), 500):
        chunk = ids[start:start + 500]
        marks = ','.join('?' * len(chunk))
        for row in db.q(f"""SELECT a.id,a.title,a.kind,a.batch,a.created,a.tasks
                             FROM assignments a JOIN classes c ON c.id=a.class_id
                             WHERE a.id IN ({marks}) AND COALESCE(c.teacher_id,?)=?""",
                        (*chunk, main_teacher_id, teacher_id)):
            rows[row['id']] = row
    if any(i not in rows for i in ids):
        raise HandoutError(404, 'Подборка не найдена.')
    ordered = [rows[i] for i in ids]
    if any(row['kind'] == 'lab13' for row in ordered):
        raise HandoutError(400, 'Эта лаборатория выполняется на сайте.')
    # A fix batch already stores its original title. Do not look up a source
    # assignment that may since have been deleted or transferred.
    titles = {batch_title(row) if (row['batch'] or '').startswith('weak:') else row['title'] for row in ordered}
    title = titles.pop() if len(titles) == 1 else 'Подборки заданий'
    try:
        tasks = [json.loads(row['tasks']) for row in ordered]
    except (TypeError, ValueError) as err:
        raise HandoutError(409, 'Не удалось прочитать список заданий этой подборки.') from err
    return title, tasks


def build_variants(bank, sets, site_origin, *, authored=True):
    if not bank.ensure():
        raise HandoutError(503, 'Банк заданий пока недоступен.')
    variants, seen, prepared = [], set(), {}
    for ids in sets:
        if not isinstance(ids, list) or not ids:
            raise HandoutError(400, 'Добавьте задания в подборку.')
        order = {}
        for task_id in ids:
            if not isinstance(task_id, str):
                raise HandoutError(400, 'Некорректный список заданий.')
            real = bank.real(task_id)
            parent = bank.tasks.get(real, {}).get('group') or real
            published = bank.pubs.get(parent)
            if not published or (published.get('au') and not authored):
                raise HandoutError(409, 'Одно из заданий недоступно. Проверьте состав подборки.')
            order[parent] = None  # parts 19, 20, 21 point to a single complete condition
        key = tuple(order)
        if key in seen:
            continue
        seen.add(key)
        for task_id in key:
            if task_id in prepared:
                continue
            # bank.pubs contains the same anonymised condition delivered to the pupil.
            # Only these three whitelisted fields reach the renderer.
            task = bank.pubs[task_id]
            numbers = [p['n'] for p in task.get('parts', [])]
            label = f'{numbers[0]}–{numbers[-1]}' if len(numbers) > 1 else str(task['n'])
            html = content.clean_condition(task['html'], bank, site_origin)
            attachments = content.public_attachments(task.get('att', []), bank, site_origin)
            if not html.strip() and not attachments:
                raise HandoutError(409, 'У одного из заданий отсутствует условие.')
            prepared[task_id] = {'n': label, 'html': html, 'attachments': attachments}
        variants.append([prepared[task_id] for task_id in key])
    return variants


def download_name(title):
    name = re.sub(r'[\x00-\x1f\x7f/\\:*?"<>|\u202a-\u202e\u2066-\u2069]+', ' ', title)
    name = ' '.join(name.split()).strip('. ')[:100] or 'Подборка заданий'
    return "attachment; filename=\"egeshka.pdf\"; filename*=UTF-8''" + quote(name + '.pdf', safe='')


def render_handout(title, variants, bank):
    # PDF generation is an optional runtime dependency of this route only.
    from assignment_pdf import PdfRenderError, render_pdf
    try:
        return render_pdf(title, variants, content.image_loader(bank))
    except PdfRenderError as error:
        raise HandoutError(error.status, str(error)) from error
