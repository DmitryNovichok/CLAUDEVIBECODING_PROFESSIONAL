"""Small shortcuts for the two olympiad tracks; use the standard course exercises and grader."""
from html import escape
from _dsl import p, practice, task, txt


def reading(heading, paragraphs, label, url):
    link = f'<a href="{escape(url, quote=True)}" target="_blank" rel="noopener noreferrer">{escape(label)} ↗</a>'
    return txt(heading, p(*paragraphs, link))


def question(key, title, prompt, solution, hint):
    return task(key, title, p(prompt), solution, hint=hint)


def program(key, title, prompt, solution, cases, hint):
    return practice(key, title, p(*prompt), solution, cases, hint, graded=True)


def cpp(title, explanation, source):
    return txt(title, p(explanation) + '<pre><code>' + escape(source.strip()) + '</code></pre>', k='C++17')
