'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox } = require('./harness');

function load() {
  return createSandbox({}).Muse;
}

function plan(Muse, input) {
  const caret = input.indexOf('|');
  const text = input.replace('|', '');
  return Muse.listContinuation.planListContinuation(text, caret);
}

const plain = (value) => JSON.parse(JSON.stringify(value));

const cases = [
  ['- 買い物|', { type: 'continue', insert: '\n- ' }],
  ['1. 手順|', { type: 'continue', insert: '\n2. ' }],
  ['9) 手順|', { type: 'continue', insert: '\n10) ' }],
  ['  - 子項目|', { type: 'continue', insert: '\n  - ' }],
  ['- [x] 完了|', { type: 'continue', insert: '\n- [ ] ' }],
  ['- [X] 完了|', { type: 'continue', insert: '\n- [ ] ' }],
  ['- |', { type: 'continue', insert: '\n' }],
  ['- あ|い', { type: 'continue', insert: '\n- ' }],
  ['---|', null],
  ['***|', null],
  ['- - -|', null],
  ['```\n- コード|', null],
  ['01. 手順|', { type: 'continue', insert: '\n02. ' }],
  ['99) 手順|', { type: 'continue', insert: '\n100) ' }],
  ['* 項目|', { type: 'continue', insert: '\n* ' }],
  ['+ 項目|', { type: 'continue', insert: '\n+ ' }],
  ['1. [ ] やる|', { type: 'continue', insert: '\n2. [ ] ' }],
  ['-　項目|', { type: 'continue', insert: '\n- ' }],
  ['> - 引用|', null],
  ['# 見出し|', null],
  ['通常の行|', null],
  ['```\ncode\n```\n- 項目|', { type: 'continue', insert: '\n- ' }],
  ['```\n~~~\n- コード|', null],
  ['~~~\ncode\n~~~~\n1. 項目|', { type: 'continue', insert: '\n2. ' }],
  ['-| 項目', null],
  ['- |項目', { type: 'continue', insert: '\n- ' }],
  ['- | ', null],
  ['-  |', { type: 'continue', insert: '\n' }],
  ['\t- 項目|', null],
  ['  3. 子|', { type: 'continue', insert: '\n  4. ' }],
  ['- a\n- b|', { type: 'continue', insert: '\n- ' }],
  ['- [x]　完了|', { type: 'continue', insert: '\n- [ ] ' }],
  ['- |', { type: 'continue', insert: '\n' }],
  ['1. |', { type: 'continue', insert: '\n' }],
  ['1) |', { type: 'continue', insert: '\n' }],
  ['- [ ] |', { type: 'continue', insert: '\n' }],
  ['前文\n- |', { type: 'continue', insert: '\n' }],
  ['前文\n1. |', { type: 'continue', insert: '\n' }],
  ['- a\n- |', { type: 'exit', deleteBefore: 2 }],
  ['- a\n- b\n- |', { type: 'exit', deleteBefore: 2 }],
  ['1. a\n2. |', { type: 'exit', deleteBefore: 3 }],
  ['- [ ]|', { type: 'continue', insert: '\n' }],
  ['- [x]|', { type: 'continue', insert: '\n' }],
  ['- \u200b|', { type: 'continue', insert: '\n' }],
  ['- - |', { type: 'continue', insert: '\n' }],
  ['- a\n  - |', { type: 'continue', insert: '\n' }],
  ['- a\n* |', { type: 'continue', insert: '\n' }],
  ['- a\n- [ ] |', { type: 'continue', insert: '\n' }],
  ['1. a\n2) |', { type: 'continue', insert: '\n' }],
  ['- a\n1. |', { type: 'continue', insert: '\n' }],
  ['- \n- |', { type: 'continue', insert: '\n' }],
  ['- [ ]\n- |', { type: 'continue', insert: '\n' }],
  ['- [x]\n- |', { type: 'continue', insert: '\n' }],
  ['- - \n- |', { type: 'continue', insert: '\n' }],
  ['- \u200b\n- |', { type: 'continue', insert: '\n' }],
  ['- [ ]\u200b|', { type: 'continue', insert: '\n' }],
  ['- [x]\u200b|', { type: 'continue', insert: '\n' }],
  ['1. [ ]\u200b|', { type: 'continue', insert: '\n' }],
  ['- [ ]\u200b\n- |', { type: 'continue', insert: '\n' }],
  ['1. [ ]\u200b\n2. |', { type: 'continue', insert: '\n' }],
  ['- [ ]\u200b 本文|', { type: 'continue', insert: '\n- [ ] ' }],
  ['1. [ ]\u200b 本文|', { type: 'continue', insert: '\n2. [ ] ' }],
  ['- [ ] [ ]|', { type: 'continue', insert: '\n- [ ] ' }],
  ['- [x] [ ]|', { type: 'continue', insert: '\n- [ ] ' }],
  ['1. [ ] [ ]|', { type: 'continue', insert: '\n2. [ ] ' }],
  ['  - [ ] [ ]|', { type: 'continue', insert: '\n  - [ ] ' }],
  ['- [ ] [ ]\n- [ ] |', { type: 'exit', deleteBefore: 6 }],
  ['- [ ]\u200b[ ]|', { type: 'continue', insert: '\n- [ ] ' }],
  ['1. [ ]\u200b[ ]|', { type: 'continue', insert: '\n2. [ ] ' }]
];

test('list continuation planning follows the case table', () => {
  const Muse = load();
  for (const [input, expected] of cases) {
    assert.deepEqual(plain(plan(Muse, input)), expected, input);
  }
});

test('list continuation planning rejects invalid inputs without throwing', () => {
  const Muse = load();
  assert.equal(Muse.listContinuation.planListContinuation('', 0), null);
  assert.equal(Muse.listContinuation.planListContinuation('- item', -1), null);
  assert.equal(Muse.listContinuation.planListContinuation('- item', 7), null);
  assert.equal(Muse.listContinuation.planListContinuation('- item', 1.5), null);
  assert.equal(Muse.listContinuation.planListContinuation(null, 0), null);
  assert.equal(Muse.listContinuation.planListContinuation(undefined, undefined), null);
});
