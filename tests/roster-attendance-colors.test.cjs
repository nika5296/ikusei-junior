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
  ['',false,true,c.GRAY,'nonregular or on leave'],
  ['',true,false,c.WHITE,'future regular'],
  ['休',true,true,c.GRAY,'recorded leave']
];
for (const [value, regular, due, expected, title] of cases) {
  test(title, () => assert.equal(ctx.rosterAttendanceBackground_(value,regular,due),expected));
}
