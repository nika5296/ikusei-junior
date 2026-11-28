/**
 * 休会中は欠席をログに残さず、出席した日だけ振替出席にする。
 * node tools/test_form_decision.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const context = { console, Math, Number, String, Object, isNaN, Array, Date };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'Config.js'), 'utf8'), context, { filename: 'Config.js' });
vm.runInContext(fs.readFileSync(path.join(root, 'FormHandler.js'), 'utf8'), context, { filename: 'FormHandler.js' });

const decide = context.formLogDecision_;
let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  } else {
    console.log('OK:', msg);
  }
}

assert(decide('休会', 'ABSENT', true) === null, '休会中の欠席は記録しない');
assert(decide('休会', '', true) === null, '休会中の空欄は記録しない');
const makeup = decide('休会', 'PRESENT', true);
assert(makeup && makeup.internal === 'MAKEUP' && makeup.consumed === true && makeup.eligible === false, '休会中の出席は振替消化');
const back = decide('在籍', 'ABSENT', true);
assert(back && back.internal === 'ABSENT' && back.eligible === true, '復会後の欠席は振替発生');
const present = decide('在籍', 'PRESENT', true);
assert(present && present.internal === 'PRESENT' && present.eligible === false && present.consumed === false, '在籍の出席は残数を動かさない');

if (failed) {
  console.error(failed + ' failed');
  process.exit(1);
}
console.log('form decision tests passed');
