const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Storage {
  getItem(key) { return Object.hasOwn(this, key) ? this[key] : null; }
  setItem(key, value) { this[key] = String(value); }
}

test('rollout restores only this pupil’s draft, drawings, exam and preferences without rewriting their contents', () => {
  const old = 'taaaaaaaaaaaaaa', newer = 'p' + 'b'.repeat(24);
  const local = new Storage(), temporary = new Storage();
  const readJSON = key => JSON.parse(local.getItem(key));
  const writeJSON = (key, value) => local.setItem(key, JSON.stringify(value));
  const ctx = vm.createContext({localStorage: local, sessionStorage: temporary, readJSON, writeJSON,
    examKey: () => 'exam.3', prefsKey: () => 'prefs.3', ui: {currentId: old}, UI_STORE: 'ui'});
  const source = fs.readFileSync('src/app/06-server-sync.js', 'utf8');
  vm.runInContext(source.slice(source.indexOf('  function upgradeTaskCodes'), source.indexOf('  function applyMe')), ctx);
  const draft = 'print("' + old + '")';
  temporary.setItem('egeshka.code.3.training:' + old, draft);
  local.setItem('egeshka.code.4.training:' + old, 'another pupil');
  local.setItem('egeTrainer.board.3:training:' + old, 'board');
  local.setItem('egeTrainer.mark.3:training:' + old, 'marker');
  writeJSON('egeTrainer.boards.3', ['3:training:' + old]);
  writeJSON('exam.3', {items: [{id: old, n: 5}], ans: {[old]: {answer: old}}});
  writeJSON('prefs.3', {fav: [old], notes: {[old]: old}});
  ctx.upgradeTaskCodes(3, {[old]: newer});
  assert.equal(temporary.getItem('egeshka.code.3.training:' + newer), draft);
  assert.equal(local.getItem('egeshka.code.4.training:' + newer), null);
  assert.equal(local.getItem('egeTrainer.board.3:training:' + newer), 'board');
  assert.equal(local.getItem('egeTrainer.mark.3:training:' + newer), 'marker');
  assert.deepEqual(readJSON('egeTrainer.boards.3'), ['3:training:' + newer]);
  assert.deepEqual(readJSON('exam.3'), {items: [{id: newer, n: 5}], ans: {[newer]: {answer: old}}});
  assert.deepEqual(readJSON('prefs.3'), {fav: [newer], notes: {[newer]: old}});
  assert.equal(readJSON('ui').currentId, newer);
  temporary.setItem('egeshka.code.3.training:' + newer, 'new work');
  ctx.upgradeTaskCodes(3, {[old]: newer});
  assert.equal(temporary.getItem('egeshka.code.3.training:' + newer), 'new work');
});
