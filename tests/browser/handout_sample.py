"""Synthetic conditions and private canaries for the teacher PDF browser test."""


def handout_tasks():
    timetable = []
    for i in range(62):
        start = 8 * 60 + i * 9
        end = start + (20, 30, 45, 15)[i % 4]
        timetable.append(f'<tr><td>{i + 1}</td><td>{start // 60:02}:{start % 60:02}</td>'
                         f'<td>{end // 60:02}:{end % 60:02}</td></tr>')
    tasks = [
        ('roads', 1, '<p>На схеме показаны дороги между пятью посёлками. По каждой дороге можно двигаться '
         'в обоих направлениях.</p><img src="media/b/assets/handout-network.png" alt="Схема дорог">'
         '<p>В таблице указана длина дорог в километрах.</p>'
         '<table><thead><tr><th>Дорога</th><th>Длина, км</th></tr></thead><tbody>'
         '<tr><td>A–B</td><td>14</td></tr><tr><td>A–C</td><td>11</td></tr>'
         '<tr><td>B–D</td><td>8</td></tr><tr><td>C–D</td><td>13</td></tr>'
         '<tr><td>D–E</td><td>9</td></tr></tbody></table>'
         '<p>Найдите длину кратчайшего пути из A в E. В ответе укажите целое число.</p>'),
        ('signal', 7, r'<p>Датчик измеряет скорость передачи данных. Для пакета из '
         r'<span data-math="2^{15}">2^15</span> бит время передачи в секундах вычисляют по формуле '
         r'<span data-math="t=\frac{I}{v}">t = I / v</span>, где I — объём пакета, '
         r'а v — скорость канала в битах в секунду.</p>'
         r'<p>Определите время передачи пакета со скоростью 2048 бит/с.</p>'),
        ('schedule', 26, '<p>Музей планирует расписание экскурсий в одном зале. Ниже приведены заявки '
         'на один день. Зал можно использовать для следующей экскурсии сразу после окончания предыдущей.</p>'
         '<table><thead><tr><th>Заявка</th><th>Начало</th><th>Окончание</th></tr></thead><tbody>'
         + ''.join(timetable) + '</tbody></table>'
         '<p>Сколько экскурсий можно провести за день? Из допустимых наборов выберите тот, '
         'в котором последняя экскурсия заканчивается раньше всего. Запишите число экскурсий и это время.</p>'),
    ]
    return [{'id': 'b:sheet-' + key, 'n': n, 'bank': 'b', 'html': html, 'ans': '71934208',
             'sol': '<p>Секретный разбор из банка</p>', 'att': []} for key, n, html in tasks]
