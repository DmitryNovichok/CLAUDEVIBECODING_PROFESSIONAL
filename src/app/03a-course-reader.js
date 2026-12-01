  // Course adapters provide text, checked action attributes and the rendered content of one step.
  function courseReader({courseTitle, progressLabel, progressPercent, groups, lessonTitle, steps, index,
                         body, previous, next, backAttrs, lessonMeta}) {
    const old = trainerEl.querySelector('.course-reader');
    const sameCourse = old?.querySelector('.course-reader-title')?.textContent === courseTitle;
    const opened = new Set(sameCourse ? [...old.querySelectorAll('.course-reader-group[open]')].map(g => g.dataset.group) : []);
    const oldOutline = sameCourse && old.querySelector('.course-reader-outline');
    const outlineTop = oldOutline?.scrollTop || 0;
    const active = document.activeElement;
    const focusTarget = sameCourse && active?.matches(':focus-visible') && old.contains(active)
      ? ['[data-reader-next]', '[data-reader-prev]', '.course-reader-steps button', '.course-reader-item']
        .find(s => active.matches(s)) : null;
    const outline = groups.map((group, i) => {
      const current = group.items.some(item => item.active);
      return `<details class="course-reader-group" data-group="${i}"${current || opened.has(String(i)) ? ' open' : ''}>
        <summary>${esc(group.title)}</summary>
        <div>${group.items.map(item => `<button type="button" class="course-reader-item" ${item.attrs || ''}
          ${item.active ? 'aria-current="page"' : ''}${item.disabled ? ' disabled' : ''}>
          <span class="course-reader-status" aria-hidden="true">${item.done ? '✓' : item.disabled ? '−' : ''}</span>
          <span>${esc(item.title)}${item.done ? '<span class="course-reader-sr"> · пройдено</span>' : ''}</span></button>`).join('')}</div>
      </details>`;
    }).join('');
    const stepBar = steps.map((step, i) => {
      const practice = step.kind === 'practice', caption = `${i + 1}. ${practice ? 'Практика' : 'Теория'} · ${step.title}${step.done ? ' · пройдено' : ''}`;
      return `<button type="button" class="course-reader-step${practice ? ' practice' : ''}${step.done ? ' done' : ''}" ${step.attrs || ''}
        ${i === index ? 'aria-current="step"' : ''} title="${esc(caption)}" aria-label="${esc(caption)}">
        <span aria-hidden="true">${step.done ? '✓' : practice ? '✎' : '≡'}</span>${i + 1}</button>`;
    }).join('');
    const navButton = (target, forward) => target ? `<button type="button" class="btn ${forward ? 'primary' : 'ghost'}" data-reader-${forward ? 'next' : 'prev'} ${target.attrs}>${esc(target.label)}</button>` : '';
    requestAnimationFrame(() => {
      const root = trainerEl.querySelector('.course-reader');
      if (!root || root.querySelector('.course-reader-title').textContent !== courseTitle) return;
      const nav = root.querySelector('.course-reader-outline');
      nav.scrollTop = outlineTop;
      const item = nav.querySelector('[aria-current="page"]');
      const current = root.querySelector('[aria-current="step"]');
      if (item && nav.clientHeight && (item.offsetTop < nav.scrollTop || item.offsetTop + item.offsetHeight > nav.scrollTop + nav.clientHeight)) {
        nav.scrollTop = item.offsetTop - nav.clientHeight / 3;
      }
      if (current) current.parentElement.scrollLeft = current.offsetLeft - (current.parentElement.clientWidth - current.offsetWidth) / 2;
      if (focusTarget && document.activeElement === document.body) {
        const target = focusTarget === '.course-reader-item' ? item : focusTarget.startsWith('.') ? current : root.querySelector(focusTarget) || current;
        if (target?.getClientRects().length) target.focus({preventScroll: true});
      }
    });
    return `<div class="course-reader">
      <aside class="course-reader-side">
        <button type="button" class="course-reader-back" ${backAttrs}><span aria-hidden="true">‹</span> К плану курса</button>
        <h2 class="course-reader-title">${esc(courseTitle)}</h2>
        <div class="course-reader-progress"><span>${esc(progressLabel)}</span>
          <progress aria-label="${esc(progressLabel)}" max="100" value="${Math.min(100, Math.max(0, Number(progressPercent) || 0))}"></progress></div>
        <button type="button" class="course-reader-toggle" data-reader-outline-toggle aria-expanded="false" aria-controls="courseReaderOutline">Оглавление</button>
        <nav id="courseReaderOutline" class="course-reader-outline" aria-label="Оглавление курса">${outline}</nav>
      </aside>
      <section class="course-reader-main">
        <header class="course-reader-head"><div class="course-reader-context">
          <h2>${esc(lessonTitle)}</h2>${lessonMeta ? `<small>${esc(lessonMeta)}</small>` : ''}</div>
          ${steps.length ? `<div class="course-reader-track"><span>Шаг ${index + 1} из ${steps.length} · ${steps[index]?.kind === 'practice' ? 'Практика' : 'Теория'}</span>
            <nav class="course-reader-steps" aria-label="Шаги урока">${stepBar}</nav></div>` : ''}</header>
        <div class="course-reader-body">${body}</div>
        ${previous || next ? `<footer class="course-reader-pager">${navButton(previous, false)}${navButton(next, true)}</footer>` : ''}
      </section>
    </div>`;
  }
  trainerEl.addEventListener('click', event => {
    const toggle = event.target.closest('[data-reader-outline-toggle]');
    if (toggle) toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
  });
