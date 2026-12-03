// Node regression tests for the pure functions used by the GAS repair.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
function load(file, name, prelude = '') {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  return new Function(prelude + '\n' + source + '\nreturn ' + name + ';')();
}
const parse = load('NewEnrollment.js', 'parseStartDate_');
assert.equal(parse('2026/12/1').getMonth(), 11);
assert.equal(parse('2026/12').getMonth(), 11);
assert.equal(parse('2026/2/30'), null);
assert.equal(parse('2026/13'), null);
assert.equal(parse('例: 2026/10'), null);
const layout = load('RosterManager.js', 'rosterLayoutMatches_', 'function weekdayOfDate_(d){return ["日","月","火","水","木","金","土"][d.getDay()]}');
const students = [{name:'A',grade:'6',regularWeekdays:['火'],enrollmentStatus:'在籍'},{name:'B',grade:'4',regularWeekdays:['木'],enrollmentStatus:'休会'}];
const dates = [new Date(2026,11,1),new Date(2026,11,3)];
const good = [['A','6','火'],['B (休会)','4','木'],['','','']];
function sheet(rows, headers=[['名前','学年','レギュラー','火','木','欠席数','振替使用','振替残','未入力'],['','','','12/1','12/3','','','','']]) {
  return {getMaxColumns:()=>9,getMaxRows:()=>50,getRange:r=>({getDisplayValues:()=>r===4?rows:headers})};
}
assert.equal(layout(sheet(good),students,dates), true);
assert.equal(layout(sheet([good[1],good[0],good[2]]),students,dates), false);
assert.equal(layout(sheet([good[0],good[2],good[2]]),students,dates), false);
assert.equal(layout(sheet([['A','6','木'],good[1],good[2]]),students,dates), false);
assert.equal(layout(sheet([good[0],good[1],['C','','']]),students,dates), false);
const missing = load('FormHandler.js','missingExplicitAttendanceIds_', 'function findStudentColumnInFormHeaders_(h,n){return h[n]} function toInternalStatus_(s){return {"出席":"PRESENT","振替出席":"MAKEUP","欠席":"ABSENT"}[s]}');
const people=[{name:'A',studentId:'S1'},{name:'B',studentId:'S2'},{name:'C',studentId:'S3'}], headers={A:0,B:1,C:2}, date='2026-12-01', positive={'S1|2026-12-01':true};
assert.deepEqual(missing(['出席','出席',''],headers,people,date,positive),{S2:true});
assert.deepEqual(missing(['出席','欠席',''],headers,people,date,positive),{});
console.log('12 enrollment/roster/form regression assertions passed.');
