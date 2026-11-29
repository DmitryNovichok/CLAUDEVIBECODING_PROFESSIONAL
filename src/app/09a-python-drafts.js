  // The local copy is synchronous. A server draft is private to this exercise and work;
  // only autoAttach submits a solution to the teacher.
  const pyDocuments = new Map();
  function pyDraftDocument(task, key) {
    if (!SERVER || !student || !key || task.pyc || key.startsWith('training-scope:')) return null;
    if (pyDocuments.has(key)) return pyDocuments.get(key);
    const target = { task: task.id, assignment: 0 };
    if (examShown && EX) {
      if (String(EX.id).startsWith('local-')) return null;
      target.exam = EX.id;
      const slot = EX.items[EX.cur]?.slot;
      if (Number.isInteger(slot)) target.slot = slot;
    } else if (cur?.pyAssignment) {
      target.assignment = cur.pyAssignment;
      const work = cur.why?.a;
      if (work?.started || work?.created) target.generation = work.started || work.created;
    }
    const code = readCode(key);
    let saved;
    try { saved = JSON.parse(codeStore().getItem(codeKey('draft-sync:' + key))); } catch (_) { /* unavailable */ }
    const doc = { key, target, sid: student.sid, code, base: saved?.base, dirty: saved?.dirty ?? (code !== null) };
    pyDocuments.set(key, doc);
    return doc;
  }

  function pyOwnDraft(doc) { return student?.sid === doc.sid && pyDocuments.get(doc.key) === doc; }

  function pyRememberDraft(doc) {
    if (readCode(doc.key) !== doc.code) return;
    try { codeStore().setItem(codeKey('draft-sync:' + doc.key), JSON.stringify({ base: doc.base, dirty: doc.dirty })); }
    catch (_) { /* keep in memory */ }
  }

  function pyDraftStatus(doc) {
    const el = $('#pyDraftStatus');
    if (doc && (!pyOwnDraft(doc) || editorDraft() !== doc.key)) return;
    el.hidden = !doc;
    if (!doc) return;
    if (doc.conflict) {
      el.innerHTML = 'На сервере другая версия. <button type="button" class="link-btn" data-draft-choice="local">Сохранить мой код</button> · <button type="button" class="link-btn" data-draft-choice="remote">Открыть серверный</button>';
    } else if (doc.failed) {
      const local = doc.code !== null && readCode(doc.key) === doc.code;
      const status = local ? 'Черновик на устройстве' : 'Нет связи с сервером';
      el.innerHTML = status + ' · <button type="button" class="link-btn" data-draft-choice="retry">Повторить синхронизацию</button>';
    } else {
      el.textContent = doc.dirty ? 'Сохраняю черновик…' : doc.base != null ? 'Черновик сохранён' : '';
      el.hidden = !el.textContent;
    }
  }

  function pyAdoptDraft(doc, remote) {
    doc.base = remote.ts;
    doc.dirty = false;
    if (remote.ts !== null || remote === doc.conflict) {
      doc.code = remote.code;
      writeCode(doc.key, doc.code);
      if (editorDraft() === doc.key && $('#pyCode').value !== doc.code) {
        ++PY.revision;
        $('#pyCode').value = doc.code;
        updateGutter();
      }
    }
    pyRememberDraft(doc);
    if (remote.attached && doc.code) {
      PY.sent[doc.key] = doc.code;
      if (editorDraft() === doc.key) pyAttState('ok');
    } else if (editorDraft() === doc.key && PY.sent[doc.key] !== doc.code) {
      pyAttState('wait');
    }
  }

  async function pyRestoreDraft(doc) {
    if (!pyOwnDraft(doc)) return;
    if (doc.loading || doc.sending) return doc.loading || doc.sending;
    if (doc.conflict) { pyDraftStatus(doc); return; }
    const query = new URLSearchParams({ ...doc.target, draft: 1 });
    doc.loading = (async () => {
      try {
        const remote = await api('solution?' + query);
        if (!pyOwnDraft(doc)) return;
        if (typeof remote.code !== 'string' || !(remote.ts === null || Number.isFinite(remote.ts))) throw Error();
        doc.failed = false;
        if (!doc.dirty || doc.code === remote.code && remote.ts !== null) pyAdoptDraft(doc, remote);
        else if (remote.ts !== null && doc.base !== remote.ts) doc.conflict = remote;
        else doc.base = remote.ts;
      } catch (_) { if (pyOwnDraft(doc)) doc.failed = true; }
      finally { doc.loading = null; }
    })();
    await doc.loading;
    if (!pyOwnDraft(doc)) return;
    pyDraftStatus(doc);
    if (doc.dirty && !doc.failed && !doc.conflict) return pySendDraft(doc);
  }

  async function pySendDraft(doc, keepalive = false) {
    clearTimeout(doc.timer);
    if (!pyOwnDraft(doc) || !doc.dirty || doc.conflict || doc.failed) return;
    if (doc.sending || doc.loading) return doc.sending || doc.loading;
    if (doc.base === undefined) return pyRestoreDraft(doc);
    const code = doc.code;
    doc.sending = (async () => {
      try {
        const result = await api('solution', { ...doc.target, draft: true, base_ts: doc.base, code }, 'POST', keepalive);
        if (!pyOwnDraft(doc)) return;
        if (!result.ok || !Number.isFinite(result.ts)) throw Error();
        doc.base = result.ts;
        doc.dirty = doc.code !== code;
        pyRememberDraft(doc);
      } catch (error) {
        if (!pyOwnDraft(doc)) return;
        if (typeof error.draft?.code === 'string' && (Number.isFinite(error.draft.ts) || error.draft.ts === null)) doc.conflict = error.draft;
        else doc.failed = true;
      } finally { doc.sending = null; }
    })();
    await doc.sending;
    if (!pyOwnDraft(doc)) return;
    pyDraftStatus(doc);
    if (doc.dirty && !doc.failed && !doc.conflict) return pySendDraft(doc, keepalive);
  }

  function pyEditDraft(doc, code) {
    doc.code = code;
    doc.dirty = true;
    doc.failed = false;
    pyRememberDraft(doc);
    pyDraftStatus(doc);
    clearTimeout(doc.timer);
    doc.timer = setTimeout(() => pySendDraft(doc), 650);
  }

  async function pyFlushDrafts(keepalive = false) {
    const pending = Array.from(pyDocuments.values()).filter(doc => doc.dirty);
    await Promise.all(pending.map(async doc => {
      while (pyOwnDraft(doc) && doc.dirty && !doc.failed && !doc.conflict) {
        await pySendDraft(doc, keepalive);
      }
    }));
  }

  async function pyFlushBeforeFinish(deadline) {
    const saving = pyFlushDrafts(true);
    const wait = deadline ? Math.min(1200, deadline - Date.now() - 2000) : 1200;
    if (wait <= 0) return;
    let timer;
    try {
      await Promise.race([saving, new Promise(resolve => { timer = setTimeout(resolve, wait); })]);
    } finally { clearTimeout(timer); }
  }

  function pyResetDraftSync() {
    pyFlushDrafts(true);
    for (const doc of pyDocuments.values()) clearTimeout(doc.timer);
    pyDocuments.clear();
    pyDraftStatus(null);
  }

  $('#pyDraftStatus').addEventListener('click', e => {
    const choice = e.target.closest('[data-draft-choice]')?.dataset.draftChoice;
    const doc = pyDocuments.get(editorDraft());
    if (!choice || !doc) return;
    doc.failed = false;
    if (choice === 'retry') { pyRestoreDraft(doc); return; }
    const remote = doc.conflict;
    if (!remote) return;
    if (choice === 'remote') pyAdoptDraft(doc, remote);
    doc.conflict = null;
    if (choice === 'local') { doc.base = remote.ts; pyRememberDraft(doc); pySendDraft(doc); }
    pyDraftStatus(doc);
  });
  window.addEventListener('online', () => {
    for (const doc of pyDocuments.values()) if (doc.failed) { doc.failed = false; pyRestoreDraft(doc); }
  });
  window.addEventListener('pagehide', () => pyFlushDrafts(true));
  document.addEventListener('visibilitychange', () => { if (document.hidden) pyFlushDrafts(true); });
