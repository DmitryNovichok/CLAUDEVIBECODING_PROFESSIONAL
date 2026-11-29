const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const editor = fs.readFileSync('src/app/09-python.js', 'utf8');
const sync = fs.readFileSync('src/app/09a-python-drafts.js', 'utf8');
function store() {
  const items = new Map();
  return { getItem: k => items.get(k) ?? null, setItem: (k,v) => items.set(k,v), removeItem: k => items.delete(k) };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes,no) => { resolve=yes; reject=no; });
  return {promise,resolve,reject};
}
function harness(api, disk = store()) {
  const nodes = new Map();
  const $ = key => {
    if (!nodes.has(key)) nodes.set(key,{value:'', addEventListener() {}});
    return nodes.get(key);
  };
  const c = vm.createContext({ $, student:{sid:7}, PY:{revision:0,sent:{}}, URLSearchParams,
    isTemp:()=>false, localStorage:disk, sessionStorage:store(), SERVER:true, examShown:false,
    cur:{task:{id:'a'}, pyDraft:'training:a'}, window:{addEventListener(){}}, document:{addEventListener(){}},
    setTimeout:()=>1, clearTimeout(){}, updateGutter(){}, pyAttState(){}, api });
  vm.runInContext(editor.slice(editor.indexOf('  const codeKey ='), editor.indexOf('  // Virtual files')),c);
  vm.runInContext(sync,c);
  vm.runInContext('const pyAttachments=new Map(); const pyTaskNow=()=>cur.task;',c);
  vm.runInContext(editor.slice(editor.indexOf('  function pyAttachmentEntry(')),c);
  c.open=(key='training:a')=>{
    c.PY.draft=key;
    c.PY.task=c.cur.task;
    c.$('#pyCode').value=c.readCode(key) ?? '';
    return c.pyDraftDocument(c.cur.task,key);
  };
  c.edit=(doc,code)=>{
    c.$('#pyCode').value=code;
    c.writeCode(doc.key,code);
    c.pyEditDraft(doc,code);
  };
  return c;
}

test('ordinary drafts survive switching tasks, a reload, and repeated opens; work and other accounts are separate', () => {
  const disk=store(), c=harness(async()=>{},disk);
  c.sessionStorage.setItem('egeshka.code.7.training','training:a:previous-attempt');
  c.sessionStorage.setItem('egeshka.code.7.training:a:previous-attempt','legacy training');
  assert.equal(c.readCode(c.trainingDraft('a')),'legacy training');
  c.writeCode(c.trainingDraft('b'),'print("B")');
  const reload=harness(async()=>{},disk);
  assert.equal(reload.readCode(reload.trainingDraft('a')),'legacy training');
  assert.equal(reload.readCode(reload.trainingDraft('b')),'print("B")');
  assert.equal(reload.readCode(reload.trainingDraft('a','duel:1')),null);
  assert.equal(reload.readCode('work:4:100:a'),null);
  reload.student.sid=8;
  assert.equal(reload.readCode(reload.trainingDraft('a')),null);
});

test('late restore cannot replace local typing or inject text after account switch', async () => {
  const read=deferred(), c=harness(()=>read.promise), doc=c.open();
  const restoring=c.pyRestoreDraft(doc);
  c.edit(doc,'my typing');
  read.resolve({code:'older text on another device',ts:1});
  await restoring;
  assert.equal(c.$('#pyCode').value,'my typing');
  assert.equal(doc.conflict.code,'older text on another device');
  const delayed=deferred();
  c.api=()=>delayed.promise;
  c.cur={task:{id:'b'}, pyDraft:'training:b'};
  const second=c.open('training:b'), other=c.pyRestoreDraft(second);
  c.pyResetDraftSync(); c.student.sid=99;
  c.$('#pyCode').value='';
  delayed.resolve({code:'private B',ts:22});
  await other;
  assert.equal(c.$('#pyCode').value,'');
  assert.equal(c.readCode('training:b'),null);
});

test('private saves are serialized with CAS, including a deliberate clear during a slow save', async () => {
  const requests=[], first=deferred();
  const c=harness(async (path,body)=>{
    if (!body) return {code:'',ts:null};
    requests.push(body);
    return requests.length===1 ? first.promise : {ok:true,ts:2};
  });
  const doc=c.open(); await c.pyRestoreDraft(doc);
  c.edit(doc,'one');
  const sending=c.pySendDraft(doc);
  c.edit(doc,'');
  assert.equal(requests.length,1);
  first.resolve({ok:true,ts:1});
  await sending;
  assert.deepEqual(requests.map(x=>[x.task,x.assignment,x.draft,x.code,x.base_ts]),[
    ['a',0,true,'one',null], ['a',0,true,'',1]
  ]);
  assert.equal(c.readCode('training:a'),'');
  assert.equal(doc.dirty,false);
});

test('offline edits restore after reload and keep their original work generation', async () => {
  const disk=store(), c=harness(async()=>{throw Error('offline');},disk);
  c.cur={task:{id:'a'},pyAssignment:3,why:{a:{created:9}}};
  const doc=c.open('work:3:9:a'); await c.pyRestoreDraft(doc);
  c.edit(doc,'saved offline');
  await c.pySendDraft(doc);
  const calls=[], r=harness(async(path,body)=>{
    if (!body) return {code:'',ts:null};
    calls.push(body); return {ok:true,ts:5};
  },disk);
  r.cur=c.cur;
  await r.pyRestoreDraft(r.open('work:3:9:a'));
  assert.equal(r.$('#pyCode').value,'saved offline');
  assert.equal(calls.length,1);
  assert.deepEqual([calls[0].task,calls[0].assignment,calls[0].generation,calls[0].code],['a',3,9,'saved offline']);
});

test('an attachment being submitted cannot overwrite the newer edit even after navigation', async () => {
  const calls=[], first=deferred();
  const c=harness(async(path,payload)=>{
    calls.push(payload);
    return calls.length===1 ? first.promise : {ok:true};
  });
  c.open();
  c.$('#pyCode').value='first';
  const submitting=c.autoAttach('a');
  const entry=c.pyAttachmentEntry('a','training:a');
  entry.code='second';
  c.cur={task:{id:'b'},pyAssignment:9}; c.open('work:9:5:b');
  first.resolve({ok:true});
  assert.equal(await submitting,true);
  assert.deepEqual(calls.map(x=>[x.task,x.assignment,x.code]),[['a',0,'first'],['a',0,'second']]);
  assert.equal(c.$('#pyCode').value,'');
});
