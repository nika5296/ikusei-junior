/**
 * 同じ日の出欠が複数行あるとき、残す行の規則
 * node tools/test_log_winner.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const context = { console, Math, Number, String, Object, isNaN, Array };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'Config.js'), 'utf8'), context, { filename: 'Config.js' });
vm.runInContext(fs.readFileSync(path.join(root, 'FormHandler.js'), 'utf8'), context, {
  filename: 'FormHandler.js'
});

const shouldReplace = context.logEntryShouldReplace_;
let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  } else {
    console.log('OK:', msg);
  }
}

const absent = { status: '欠席', tsMs: 1 };
const present = { status: '出席', tsMs: 2 };
const makeup = { status: '振替出席', tsMs: 3 };
const absentLater = { status: '欠席', tsMs: 4 };

assert(shouldReplace(present, absent) === true, '出席は欠席より残す');
assert(shouldReplace(absentLater, present) === false, 'あとの空欄欠席では出席を消さない');
assert(shouldReplace(makeup, present) === true, '振替出席は出席より残す');
assert(shouldReplace(absentLater, makeup) === false, 'あとの欠席では振替出席を消さない');
assert(shouldReplace({ status: '出席', tsMs: 10 }, { status: '出席', tsMs: 2 }) === true, '同じ出欠なら新しい行');
assert(shouldReplace(absent, null) === true, '最初の行は残す');

if (failed) {
  console.error(failed + ' failed');
  process.exit(1);
}
console.log('all passed');
