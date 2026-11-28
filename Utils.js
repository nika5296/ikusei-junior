/**
 * 共通ユーティリティ
 */

/** ウェブアプリ・トリガー実行時に参照するブックを明示する（clasp 単一デプロイで複製ブックを読む際に必須） */
var SCRIPT_PROP_WEB_APP_DATA_SPREADSHEET_ID = 'WEB_APP_DATA_SPREADSHEET_ID';

function getSpreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  var overrideId = String(props.getProperty(SCRIPT_PROP_WEB_APP_DATA_SPREADSHEET_ID) || '').trim();
  if (overrideId) {
    try {
      return SpreadsheetApp.openById(overrideId);
    } catch (e) {
      // ID誤り・権限なし・削除済みなどはフォールバック
    }
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

/**
 * 現在開いているスプレッドシートを Web アプリ・バッチのデータ参照先に固定する。
 * ・スプレッドシートを複製したあと、同じデプロイURLで複製ブックのマスタを読ませたいときに実行。
 * ・このプロジェクトが clasp で別ブックにバインドされていない場合でも効く。
 */
function registerWebAppDataSpreadsheetFromActive_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var id = ss.getId();
  PropertiesService.getScriptProperties().setProperty(SCRIPT_PROP_WEB_APP_DATA_SPREADSHEET_ID, id);
  SpreadsheetApp.getUi().alert(
    'Webアプリのデータ参照先をこのブックに設定しました。\n\n' +
      'スプレッドシートID:\n' +
      id +
      '\n\n※ このメニューが動いた「このApps Scriptプロジェクト」のスクリプトプロパティに保存されています。' +
      'clasp で別プロジェクトをデプロイしている場合は、そのプロジェクトのエディタ→プロジェクトの設定→スクリプトのプロパティで、' +
      'キー WEB_APP_DATA_SPREADSHEET_ID に同じIDを手入力してください。\n\n' +
      '※ ウェブアプリを再デプロイ後、「URLリスト」を出力し直してください。'
  );
}

/** 参照先上書きを解除し、コンテナにバインドされたブックだけを参照する（既定動作） */
function clearWebAppDataSpreadsheetOverride_() {
  PropertiesService.getScriptProperties().deleteProperty(SCRIPT_PROP_WEB_APP_DATA_SPREADSHEET_ID);
  SpreadsheetApp.getUi().alert('Webアプリのデータ参照先の上書きを解除しました。');
}

/**
 * 日付のみ（時刻切り捨て）東京基準
 */
function toDateOnly_(d) {
  if (d instanceof Date) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  if (typeof d === 'string') {
    var s = d.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      var p = s.split('-');
      return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    }
    if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(s)) {
      var p2 = s.split('/');
      return new Date(Number(p2[0]), Number(p2[1]) - 1, Number(p2[2]));
    }
  }
  return null;
}

/**
 * 氏名照合用
 * - よくある互換漢字を統一（﨑→崎・髙→高 など）
 * - 可能なら NFKC
 * - 全角スペースを半角に揃え、連続空白を1つに
 */
function normalizeNameForMatch_(s) {
  var t = String(s == null ? '' : s);
  // CJK互換漢字・異体の吸収（氏名でよく衝突する字）
  t = t
    .replace(/\uFA11/g, '\u5D0E') // 﨑 → 崎
    .replace(/\u9AD9/g, '\u9AD8') // 髙 → 高
    .replace(/\uFA10/g, '\u585A') // 塚 → 塚
    .replace(/\u6DF5/g, '\u6E15'); // 淵 → 渕
  try {
    if (typeof t.normalize === 'function') t = t.normalize('NFKC');
  } catch (e) {
    // Apps Script 古いランタイム向けフォールバック（通常は到達しない）
  }
  return t
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * スペースを除いた照合キー（「松川晋次郎」と「松川　晋次郎」を同一視）
 */
function compactNameForMatch_(s) {
  return normalizeNameForMatch_(s).replace(/[\s\u3000]/g, '');
}

/**
 * Googleフォームが作る回答シートのよくある名前（順に検索）
 */
function getFormAnswerSheetAliases_() {
  return [
    CONFIG.SHEET.FORM_ANSWERS,
    'フォームの回答',
    'フォームの回答 1',
    'フォーム回答 1',
    'Form Responses',
    'Form Response',
    'Form_Responses',
    'Form_Response'
  ];
}

/**
 * フォーム回答シート（既定名・Google標準の別名）
 * シート名の前後スペースを無視して照合する
 */
function getFormAnswersSheet_() {
  var ss = getSpreadsheet_();
  var aliases = getFormAnswerSheetAliases_().map(function(a) { return a.trim(); });
  var sheets = ss.getSheets();
  for (var j = 0; j < sheets.length; j++) {
    var name = sheets[j].getName().trim();
    for (var i = 0; i < aliases.length; i++) {
      if (name === aliases[i]) return sheets[j];
    }
  }
  return null;
}

function isFormAnswersSheetName_(name) {
  var n = String(name == null ? '' : name).trim();
  var aliases = getFormAnswerSheetAliases_().map(function(a) { return a.trim(); });
  for (var i = 0; i < aliases.length; i++) {
    if (n === aliases[i]) return true;
  }
  return false;
}

/**
 * 「生徒名 [山田太郎]」形式から括弧内の氏名を取り出す（該当しなければ全体を正規化）
 */
function extractNameFromFormHeader_(header) {
  var s = String(header == null ? '' : header).trim();
  var m = s.match(/^生徒名\s*[\[［]\s*(.+?)\s*[\]］]\s*$/);
  if (m) return normalizeNameForMatch_(m[1]);
  return normalizeNameForMatch_(s);
}

/**
 * 1行目から列インデックスへ（生徒列の別名・空白正規化・スペース無視キー込み）
 */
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

/**
 * フォームの実施日セルの値を yyyy-MM-dd に統一（アラート照合用）
 */
function parseFormLessonDateToIso_(cell) {
  var d = toDateOnly_(cell);
  if (d) return formatDateIso_(d);
  if (cell instanceof Date && !isNaN(cell.getTime())) {
    return formatDateIso_(toDateOnly_(cell));
  }
  var s = String(cell == null ? '' : cell).trim();
  if (!s) return '';
  var tryDate = new Date(s);
  if (!isNaN(tryDate.getTime())) {
    return formatDateIso_(toDateOnly_(tryDate));
  }
  return '';
}

function formatDateIso_(d) {
  if (!d) return '';
  var tz = CONFIG.TIMEZONE;
  return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
}

/**
 * マスタの「レギュラー曜日」文字列を配列へ（例: "月,木" → ["月","木"]）
 */
function parseRegularWeekdays_(cell) {
  if (cell == null || cell === '') return [];
  return String(cell)
    .split(/[,、\s]+/)
    .map(function (x) {
      return normalizeWeekdayLabel_(x);
    })
    .filter(function (x) {
      return x;
    });
}

/**
 * 指定日の曜日（月火木金…）を返す
 */
function weekdayOfDate_(date) {
  var d = toDateOnly_(date);
  if (!d) return '';
  var js = d.getDay();
  return CONFIG.JS_DAY_TO_WEEKDAY[js] || '';
}

/**
 * 配列内に曜日が含まれるか
 */
function arrayContainsWeekday_(arr, wd) {
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] === wd) return true;
  }
  return false;
}

function uuid_() {
  return Utilities.getUuid();
}
