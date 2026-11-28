const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const master = [{studentId:'S001',name:'Test',course:'週1',regularWeekdays:['月'],openingBalance:7,viewToken:'fixture-token',enrollMonth:'2026/1'}];
const changes = [
  {studentId:'S001',applyYear:2026,applyMonth:10,regularDays:['火','木'],course:'週2',status:'在籍'},
  {studentId:'S001',applyYear:2026,applyMonth:11,regularDays:null,course:null,status:'休会'},
  {studentId:'S001',applyYear:2027,applyMonth:1,regularDays:null,course:null,status:'復会'},
  {studentId:'S001',applyYear:2027,applyMonth:3,regularDays:['金'],course:'週1',status:null}
];
const ctx=vm.createContext({loadMasterRecords_:()=>master});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../MemberChanges.js'),'utf8'),ctx);
ctx.loadScheduledChanges_=()=>changes;
const get=(y,m)=>ctx.getStudentsForMonth_(y,m)[0];
test('before leave, prior course retained',()=>assert.equal(get(2026,10).course,'週2'));
test('leave continues until explicit return',()=>{for(const m of [11,12]){const s=get(2026,m);assert.equal(s.enrollmentStatus,'休会');assert.equal(ctx.isAttendanceActiveMember_(s),false);}});
test('return preserves ID, token, initial balance, most recent course and days',()=>{const s=get(2027,1);assert.equal(s.enrollmentStatus,'在籍');assert.equal(s.studentId,'S001');assert.equal(s.viewToken,'fixture-token');assert.equal(s.openingBalance,7);assert.equal(s.course,'週2');assert.deepEqual(Array.from(s.regularWeekdays),['火','木']);assert.equal(ctx.isAttendanceActiveMember_(s),true);});
test('return stays active in later months and course changes still apply',()=>{assert.equal(get(2027,2).enrollmentStatus,'在籍');assert.equal(get(2027,3).course,'週1');assert.equal(get(2027,3).enrollmentStatus,'在籍');});
test('legacy 在籍 is compatible with return',()=>assert.equal(ctx.effectiveEnrollmentStatus_('在籍'),'在籍'));
test('same-month later entry wins',()=>{const map=ctx.mergedChangesThroughMonth_([...changes,{studentId:'S001',applyYear:2026,applyMonth:11,regularDays:null,course:null,status:'復会'}],2026,11);assert.equal(map.S001.status,'在籍');});
test('single student and roster use same effective state',()=>assert.equal(ctx.getEffectiveMemberStateForMonth_('S001',2027,1).enrollmentStatus,get(2027,1).enrollmentStatus));
