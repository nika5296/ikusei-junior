/**
 * 保護者ポータルの閲覧URL。
 * 新規行は作成時に /student/8文字 を C列へ書く。別の短縮サービスは使わない。
 * すでに配った8文字URLは、C列・D列のどちらからでも生徒を引ける。
 */

var URL_LIST_SHEET_NAME = 'URLリスト';
var SHORT_URL_COL = 4; // D列（過去の短縮URL。新規には書かない）
var LONG_URL_COL = 3; // C列

/** 閲覧URLから8文字コードを取り出す。無ければ空 */
function ownShortCodeFromUrl_(url) {
  var path = String(url || '').trim().split('?')[0].replace(/\/+$/, '');
  var m = path.match(/\/student\/([a-z0-9]{8})$/i);
  return m ? m[1].toLowerCase() : '';
}

function collectUsedShortCodes_(listSh) {
  var used = {};
  var last = listSh.getLastRow();
  if (last < 2) return used;
  var width = Math.max(LONG_URL_COL, SHORT_URL_COL);
  var vals = listSh.getRange(2, 1, last - 1, width).getValues();
  for (var i = 0; i < vals.length; i++) {
    var codeC = ownShortCodeFromUrl_(vals[i][LONG_URL_COL - 1]);
    var codeD = ownShortCodeFromUrl_(vals[i][SHORT_URL_COL - 1]);
    if (codeC) used[codeC] = true;
    if (codeD) used[codeD] = true;
  }
  return used;
}

function generateUniqueShortCode_(used) {
  var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (var n = 0; n < 40; n++) {
    var out = '';
    for (var i = 0; i < 8; i++) {
      out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    if (!/[a-z]/.test(out) || used[out]) continue;
    used[out] = true;
    return out;
  }
  throw new Error('閲覧コードを発行できませんでした');
}

/** URLリストの C列・D列から、8文字コードに対応する studentId を返す */
function lookupStudentIdByShortCode_(code) {
  var c = String(code || '').trim().toLowerCase();
  if (!/^[a-z0-9]{8}$/.test(c)) return '';
  var listSh = getSpreadsheet_().getSheetByName(URL_LIST_SHEET_NAME);
  if (!listSh || listSh.getLastRow() < 2) return '';
  var data = listSh.getRange(2, 1, listSh.getLastRow() - 1, SHORT_URL_COL).getValues();
  var needle = '/student/' + c;
  for (var i = 0; i < data.length; i++) {
    var cols = [LONG_URL_COL - 1, SHORT_URL_COL - 1];
    for (var k = 0; k < cols.length; k++) {
      var url = String(data[i][cols[k]] || '')
        .trim()
        .toLowerCase()
        .split('?')[0]
        .replace(/\/+$/, '');
      if (url.slice(-needle.length) !== needle) continue;
      return String(data[i][0] || '').trim();
    }
  }
  return '';
}

/**
 * 新規行の閲覧URL。保護者ポータルがあるときは8文字コードのURLを返す。
 */
function issuePortalShortViewUrl_(listSh) {
  var base = '';
  try {
    base = resolveParentPortalBaseUrl_();
  } catch (e) {
    base = '';
  }
  if (!base) return '';
  var code = generateUniqueShortCode_(collectUsedShortCodes_(listSh));
  return String(base).replace(/\/+$/, '') + '/student/' + code;
}
