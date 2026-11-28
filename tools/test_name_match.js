/**
 * 氏名照合のレグレッション（node で実行）
 * node tools/test_name_match.js
 */

function normalizeNameForMatch_(s) {
  var t = String(s == null ? '' : s);
  t = t
    .replace(/\uFA11/g, '\u5D0E') // 﨑 → 崎
    .replace(/\u9AD9/g, '\u9AD8') // 髙 → 高
    .replace(/\uFA10/g, '\u585A'); // 塚 → 塚
  if (typeof t.normalize === 'function') t = t.normalize('NFKC');
  return t.replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim();
}

function compactNameForMatch_(s) {
  return normalizeNameForMatch_(s).replace(/[\s\u3000]/g, '');
}

function extractNameFromFormHeader_(header) {
  var s = String(header == null ? '' : header).trim();
  var m = s.match(/^生徒名\s*[\[［]\s*(.+?)\s*[\]］]\s*$/);
  if (m) return normalizeNameForMatch_(m[1]);
  return normalizeNameForMatch_(s);
}

function buildFormHeaderToIndex_(headers) {
  var map = {};
  function put(key, colIdx) {
    var k = normalizeNameForMatch_(key);
    if (!k) return;
    if (map[k] === undefined) map[k] = colIdx;
    var compact = compactNameForMatch_(k);
    if (compact && map[compact] === undefined) map[compact] = colIdx;
  }
  for (var c = 0; c < headers.length; c++) {
    var raw = String(headers[c] == null ? '' : headers[c]).trim();
    if (!raw) continue;
    put(raw, c);
    var inner = extractNameFromFormHeader_(raw);
    if (inner) put(inner, c);
  }
  return map;
}

function findStudentColumnInFormHeaders_(headerToIndex, studentName) {
  var name = String(studentName || '').trim();
  if (headerToIndex[name] !== undefined) return headerToIndex[name];
  var n = normalizeNameForMatch_(name);
  if (n && headerToIndex[n] !== undefined) return headerToIndex[n];
  var compact = compactNameForMatch_(name);
  if (compact && headerToIndex[compact] !== undefined) return headerToIndex[compact];
  return undefined;
}

var failed = 0;
function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    console.error('FAIL:', msg);
  } else {
    console.log('OK:', msg);
  }
}

var headers = [
  'タイムスタンプ',
  '今日の日付',
  '生徒名 [松川　晋次郎]',
  '生徒名 [川﨑　祥真]',
  '生徒名 [西百花]'
];
var map = buildFormHeaderToIndex_(headers);

assert(findStudentColumnInFormHeaders_(map, '松川　晋次郎') === 2, '全角スペース一致');
assert(findStudentColumnInFormHeaders_(map, '松川晋次郎') === 2, 'スペース無しマスタ → スペース有りフォーム');
assert(findStudentColumnInFormHeaders_(map, '松川 晋次郎') === 2, '半角スペース一致');
assert(findStudentColumnInFormHeaders_(map, '川崎　祥真') === 3, 'NFKC: 崎 と 﨑');
assert(findStudentColumnInFormHeaders_(map, '川﨑　祥真') === 3, '互換漢字のまま一致');
assert(findStudentColumnInFormHeaders_(map, '西　百花') === 4, 'マスタにスペース・フォームは無し');
assert(findStudentColumnInFormHeaders_(map, '存在しない') === undefined, '不一致は undefined');

if (failed > 0) {
  console.error('\n' + failed + ' test(s) failed');
  process.exit(1);
}
console.log('\nAll tests passed');
