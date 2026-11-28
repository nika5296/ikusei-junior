const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../RosterManager.js'), 'utf8'), ctx);
const c = ctx.ROSTER.COLOR;
const cases = [
  ['',true,true,c.LIGHT_RED,'missing due regular'],
  ['○',true,true,c.WHITE,'present resolves pink'],
  ['欠',true,true,c.WHITE,'absence resolves pink'],
  ['振',true,true,c.LIGHT_YELLOW,'makeup resolves pink'],
  ['振',false,true,c.LIGHT_YELLOW,'nonregular makeup'],
  ['',false,true,c.GRAY,'nonregular'],
  ['',true,false,c.WHITE,'future regular'],
  ['休',true,true,c.LEAVE_GRAY,'recorded leave']
];
for (const [value, regular, due, expected, title] of cases) {
  test(title, () => assert.equal(ctx.rosterAttendanceBackground_(value,regular,due),expected));
}

test('leave background is darker than nonregular', () => assert.notEqual(c.LEAVE_GRAY,c.GRAY));
test('on-leave blank is dark gray for past and future dates', () => { for (const due of [true,false]) assert.equal(ctx.rosterAttendanceBackground_('',false,due,true),c.LEAVE_GRAY); });
test('existing makeup is preserved during leave', () => assert.equal(ctx.rosterAttendanceBackground_('振',false,true,true),c.LIGHT_YELLOW));
test('return restores usual weekday colors', () => { assert.equal(ctx.rosterAttendanceBackground_('',true,false,false),c.WHITE); assert.equal(ctx.rosterAttendanceBackground_('',false,false,false),c.GRAY); });
