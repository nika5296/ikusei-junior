/**
 * 兄弟融通のレグレッション（node で実行）
 * node tools/test_sibling_share.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const context = { console, Math, Number, String, Object, isNaN, Array };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'Utils.js'), 'utf8'), context, { filename: 'Utils.js' });
vm.runInContext(fs.readFileSync(path.join(root, 'SiblingShare.js'), 'utf8'), context, {
  filename: 'SiblingShare.js'
});

const buildSiblingShare_ = context.buildSiblingShare_;

let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  } else {
    console.log('OK:', msg);
  }
}

function member(id, name, row, remaining, siblingField) {
  return { studentId: id, name: name, rowIndex: row, remaining: remaining, siblingField: siblingField || '' };
}

// 兄 -2、弟 +1。マスタは兄が上。弟から1回。保護者はどちらも 0。
{
  const share = buildSiblingShare_([
    member('A', '船山 渓太', 2, -2, '船山 梓'),
    member('B', '船山 梓', 3, 1, '船山　渓太')
  ]).byId;
  assert(share.A.inGroup && share.B.inGroup, 'スペース違いでも相互で1グループ');
  assert(share.A.adjusted === -1 && share.B.adjusted === 0, '兄 -1・弟 0');
  assert(share.A.parentRemaining === 0 && share.B.parentRemaining === 0, '保護者表示はどちらも 0');
  assert(share.A.shortage === 1 && share.B.shortage === 0, '不足は兄の1回');
  assert(share.A.shareText.indexOf('船山 梓から1回') >= 0, '兄の内訳');
  assert(share.B.shareText.indexOf('船山 渓太へ1回') >= 0, '弟の内訳');
}

// 片方だけだとつながない
{
  const share = buildSiblingShare_([
    member('A', '船山 渓太', 2, -2, '船山 梓'),
    member('B', '船山 梓', 3, 1, '')
  ]).byId;
  assert(!share.A.inGroup && share.A.adjusted === -2, '片側だけでは融通しない');
  assert(share.A.shareText.indexOf('相互未記載') >= 0, '片側は相互未記載');
  assert(share.A.parentRemaining === -2, 'グループ外のマイナスは保護者にもそのまま');
}

// 3人。兄が上。弟の1回は兄へ。妹は -1 のまま。
{
  const share = buildSiblingShare_([
    member('A', '兄', 2, -1, '弟'),
    member('B', '弟', 3, 1, '兄,妹'),
    member('C', '妹', 4, -1, '弟')
  ]).byId;
  assert(share.A.inGroup && share.C.inGroup && share.A.groupIds.length === 3, '線でつながった3人は1グループ');
  assert(share.A.adjusted === 0 && share.B.adjusted === 0 && share.C.adjusted === -1, '上の不足者から埋める');
  assert(share.C.shortage === 1 && share.C.parentRemaining === 0, '妹の不足は保護者には 0');
}

// マスタにいない名前
{
  const share = buildSiblingShare_([
    member('A', '兄', 2, 1, '弟,山田'),
    member('B', '弟', 3, 1, '兄')
  ]).byId;
  assert(share.A.shareText.indexOf('該当なし: 山田') >= 0, 'マスタにいない名前');
}

// 同姓だけではつながない
{
  const share = buildSiblingShare_([
    member('A', '山下 正太郎', 2, -1, ''),
    member('B', '山下 次郎', 3, 2, '')
  ]).byId;
  assert(!share.A.inGroup && share.A.adjusted === -1, '兄弟列が空なら同姓でも融通しない');
}

// プラスが足りて両方 0 以上なら不足なし
{
  const share = buildSiblingShare_([
    member('A', '兄', 2, -1, '弟'),
    member('B', '弟', 3, 3, '兄')
  ]).byId;
  assert(share.A.adjusted === 0 && share.B.adjusted === 2 && share.A.shortage === 0, 'カバーできれば不足 0');
  assert(share.A.parentRemaining === 0 && share.B.parentRemaining === 2, '保護者は融通後の 0 以上');
}

if (failed) {
  console.error(failed + ' failed');
  process.exit(1);
}
console.log('all passed');
