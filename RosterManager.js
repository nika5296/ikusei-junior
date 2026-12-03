/**
 * 月別出欠名簿 自動生成・管理
 *
 * 依存: Config.gs / Utils.gs / Master.gs
 *
 * 設計思想:
 *   出欠ログを唯一の正とし、名簿は表示専用として自動生成する。
 *   直接セル編集は行わず、フォーム → ログ → 名簿反映 のフローを守る。
 */

// =============================================
// 定数
// =============================================

var ROSTER = {
  /** 表示ステータス変換（ログ値 → 名簿表示文字） */
  STATUS_DISPLAY: {
    '出席':    '○',
    '振替出席': '振',
    '欠席':    '欠',
    '休会':    '休'
  },

  /** 背景色 */
  COLOR: {
    GRAY:         '#b7b7b7', // レギュラー外（入力不可）
    LEAVE_GRAY:   '#6f6f6f', // 休会中。レギュラー外より濃いグレー
    WHITE:        '#ffffff', // レギュラー日（入力対象）
    LIGHT_YELLOW: '#fff2cc', // 振替出席
    LIGHT_RED:    '#ffd6d6', // 未入力アラート
    TITLE_BG:     '#e8f0fe', // タイトル行
    HEADER_BG:    '#4a86e8', // ヘッダー行（日付列）
    HEADER_FG:    '#ffffff',
    DATE_BG:      '#c9daf8', // 日付行
    SUMMARY_BG:   '#f6b26b', // 集計ヘッダー
    SUMMARY_DATE_BG: '#fce5cd', // 集計日付行
    SIBLING_SHORT: '#e6cff2' // 兄弟融通後も不足（未入力の薄赤とは別）
  },

  /** 固定列数（名前・学年・レギュラー曜日） */
  FIXED_COLS: 3,

  /** 集計列数（欠席・振替使用・振替残・未入力）。振替残は融通後の累計 */
  SUMMARY_COL_COUNT: 4,
  SUMMARY_HEADERS: ['欠席数', '振替使用', '振替残', '未入力'],

  /** シート名の接尾辞 */
  SHEET_SUFFIX: '出欠名簿',

  /** 設定キー: 名簿自動作成開始日（月末何日以降に翌月シートを作るか） */
  SETTINGS_KEY_AUTO_DAY: '名簿自動作成開始日'
};

// =============================================
// ユーティリティ
// =============================================

/**
 * シート名を生成する
 * @param {number} year
 * @param {number} month
 * @returns {string} 例: "2026年5月 出欠名簿"
 */
function getRosterSheetName_(year, month) {
  return year + '年' + month + '月 ' + ROSTER.SHEET_SUFFIX;
}

/**
 * 現在の日本時間の年・月・日を返す
 */
function getNowJST_() {
  var tz = String(getSetting_(CONFIG.SETTINGS_KEYS.TIMEZONE, CONFIG.TIMEZONE) || CONFIG.TIMEZONE);
  var now = new Date();
  return {
    year:  Number(Utilities.formatDate(now, tz, 'yyyy')),
    month: Number(Utilities.formatDate(now, tz, 'M')),
    day:   Number(Utilities.formatDate(now, tz, 'd'))
  };
}

// =============================================
// 生徒ソート
// =============================================

/**
 * 学年文字列を数値に変換する（大きい = 上の学年）
 *
 * 変換ルール:
 *   中3 → 9, 中2 → 8, 中1 → 7
 *   小6 or 6 → 6, 小5 or 5 → 5, ..., 小1 or 1 → 1
 *
 * @param {string} grade
 * @returns {number} ソート用数値（大きいほど上の学年）
 */
function gradeToSortKey_(grade) {
  var s = String(grade || '').trim();
  // 中X (中1=7, 中2=8, 中3=9)
  var mMatch = s.match(/^中(\d)$/);
  if (mMatch) return 6 + parseInt(mMatch[1], 10);
  // 小X or 数字のみ
  var eMatch = s.match(/^(?:小)?(\d+)$/);
  if (eMatch) return parseInt(eMatch[1], 10);
  return 0; // 不明 → 最後に配置
}

/**
 * 生徒リストを並び替える
 *
 * ソート優先順:
 *   1. 学年（降順）: 中3 → 中2 → 中1 → 小6(6) → 小5(5) → ... → 小1(1)
 *   2. コース（昇順）: 週1 → 週2 → 週3
 *   3. レギュラー曜日の先頭（昇順）: 月 → 火 → 木 → 金
 *
 * @param {Array} students  getStudentsForMonth_ の戻り値
 * @returns {Array} ソート済みの新配列
 */
function sortStudents_(students) {
  var WEEKDAY_ORDER = { '月': 1, '火': 2, '木': 3, '金': 4 };

  // コース文字列から数値を抽出（'週1'/'週1回'/'1回/週' など形式を問わず対応）
  function getCourseNum(course) {
    var m = String(course || '').match(/(\d+)/);
    return m ? parseInt(m[1], 10) : 99;
  }

  return students.slice().sort(function(a, b) {
    // 1. コース（昇順）: 週1 → 週2 → 週3
    var ca = getCourseNum(a.course);
    var cb = getCourseNum(b.course);
    if (ca !== cb) return ca - cb;

    // 2. レギュラー曜日の先頭（昇順）: 月 → 火 → 木 → 金
    var wa = (a.regularWeekdays && a.regularWeekdays.length > 0)
             ? (WEEKDAY_ORDER[a.regularWeekdays[0]] || 99)
             : 99;
    var wb = (b.regularWeekdays && b.regularWeekdays.length > 0)
             ? (WEEKDAY_ORDER[b.regularWeekdays[0]] || 99)
             : 99;
    if (wa !== wb) return wa - wb;

    // 3. 学年（降順）: 中3 → 中2 → 中1 → 小6(6) → ...
    var ga = gradeToSortKey_(a.grade);
    var gb = gradeToSortKey_(b.grade);
    return gb - ga;  // 降順
  });
}

// =============================================
// レッスン日生成
// =============================================

/**
 * 指定月のレッスン日を返す（月火木金 × 各4回まで、時系列順）
 *
 * @param {number} year
 * @param {number} month
 * @returns {Date[]} 時系列順の Date 配列
 */
function getLessonDates(year, month) {
  var counts = {};
  CONFIG.TARGET_WEEKDAYS.forEach(function(wd) { counts[wd] = 0; });

  var results = [];
  var lastDay = new Date(year, month, 0).getDate(); // 月末日

  for (var d = 1; d <= lastDay; d++) {
    var date = new Date(year, month - 1, d);
    var wd = weekdayOfDate_(date);
    if (CONFIG.TARGET_WEEKDAYS.indexOf(wd) >= 0 && counts[wd] < 4) {
      counts[wd]++;
      results.push(date);
    }
  }

  // 時系列順
  results.sort(function(a, b) { return a.getTime() - b.getTime(); });
  return results;
}

// =============================================
// シート作成
// =============================================

/**
 * 月別出欠名簿シートを作成する
 *
 * @param {number} year
 * @param {number} month
 * @param {{rebuildLayout?: boolean}=} opt
 *        既存シート時: true（既定）で生徒行を作り直す（退会で名前列から消える）。
 *        false は背景のみ（日次トリガー用）
 * @returns {GoogleAppsScript.Spreadsheet.Sheet}
 */
function createSheetForMonth(year, month, opt) {
  var rebuildLayout = !opt || opt.rebuildLayout !== false;

  var ss = getSpreadsheet_();
  var name = getRosterSheetName_(year, month);

  var existing = ss.getSheetByName(name);
  if (existing) {
    if (rebuildLayout) {
      Logger.log('シート「' + name + '」既存: レイアウト＋背景を更新します。');
      applyLayout(existing, year, month);
    } else {
      Logger.log('シート「' + name + '」既存: 背景のみ更新します。');
    }
    applyBackground(existing, year, month);
    return existing;
  }

  var sheet = ss.insertSheet(name);
  applyLayout(sheet, year, month);
  applyBackground(sheet, year, month);
  Logger.log('シート「' + name + '」を作成しました。');
  return sheet;
}

// =============================================
// レイアウト適用
// =============================================

/**
 * 名簿シートにレイアウト（ヘッダー・生徒行・書式）を適用する
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number} year
 * @param {number} month
 */
function applyLayout(sheet, year, month, snapshot) {
  var students = snapshot ? snapshot.students : sortStudents_(getStudentsForMonth_(year, month));
  var dates = snapshot ? snapshot.dates : getLessonDates(year, month);
  var fc = ROSTER.FIXED_COLS;
  var sc = ROSTER.SUMMARY_COL_COUNT;
  var totalCols = fc + dates.length + sc;
  var dataRows = students.length;

  // ── クリア（結合・旧列「日曜参加」など残留体裁も除去）──
  resetRosterSheetCanvas_(sheet);
  ensureRosterColumnCount_(sheet, totalCols);

  // ── 1行目: タイトル ────────────────────────────────────
  // ※ 全列結合 + 列固定の組み合わせは Google Sheets で禁止されているため、
  //    固定列（名前・学年・レギュラー）のみ結合してタイトルを表示する。
  //    日付列以降は背景色のみ設定して視覚的に統一する。
  sheet.getRange(1, 1).setValue(year + '年' + month + '月 育成クラス出欠名簿');
  if (ROSTER.FIXED_COLS > 1) {
    sheet.getRange(1, 1, 1, ROSTER.FIXED_COLS).merge();
  }
  sheet.getRange(1, 1)
    .setFontSize(14)
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setBackground(ROSTER.COLOR.TITLE_BG)
    .setFontColor('#1a1a1a');
  // タイトル行の残り（日付列 + 集計列）も同じ背景色に揃える
  if (totalCols > ROSTER.FIXED_COLS) {
    sheet.getRange(1, ROSTER.FIXED_COLS + 1, 1, totalCols - ROSTER.FIXED_COLS)
      .setBackground(ROSTER.COLOR.TITLE_BG)
      .setValue('');
  }
  sheet.setRowHeight(1, 38);

  // ── 2行目: 曜日ヘッダー + 集計ヘッダー ────────────────
  var row2Values = ['名前', '学年', 'レギュラー'];
  for (var i = 0; i < dates.length; i++) {
    row2Values.push(weekdayOfDate_(dates[i]));
  }
  ROSTER.SUMMARY_HEADERS.forEach(function(h) { row2Values.push(h); });
  sheet.getRange(2, 1, 1, row2Values.length).setValues([row2Values]);

  // ── 3行目: 日付 ────────────────────────────────────────
  var row3Values = ['', '', ''];
  for (var j = 0; j < dates.length; j++) {
    var d = dates[j];
    row3Values.push((d.getMonth() + 1) + '/' + d.getDate());
  }
  for (var k = 0; k < sc; k++) { row3Values.push(''); }
  sheet.getRange(3, 1, 1, row3Values.length).setValues([row3Values]);

  // ── 4行目以降: 生徒データ ──────────────────────────────
  if (dataRows > 0) {
    var studentData = students.map(function(st) {
      // 休会中の生徒は名前に "(休会)" を付けて視覚的に区別
      var displayName = st.name + (st.enrollmentStatus === '休会' ? ' (休会)' : '');
      var row = [displayName, st.grade || '', st.regularWeekdays.join(',')];
      for (var d = 0; d < dates.length + sc; d++) { row.push(''); }
      return row;
    });
    sheet.getRange(4, 1, dataRows, totalCols).setValues(studentData);
  }

  // ── 書式 ───────────────────────────────────────────────

  // タイトル行（1行目）は上記で設定済み

  // 2行目: 曜日ヘッダー
  sheet.getRange(2, 1, 1, totalCols)
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setBackground(ROSTER.COLOR.HEADER_BG)
    .setFontColor(ROSTER.COLOR.HEADER_FG);
  // 集計ヘッダー列を橙色で区別
  sheet.getRange(2, fc + dates.length + 1, 1, sc)
    .setBackground(ROSTER.COLOR.SUMMARY_BG)
    .setFontColor('#1a1a1a');

  // 3行目: 日付行
  sheet.getRange(3, 1, 1, totalCols)
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setBackground(ROSTER.COLOR.DATE_BG)
    .setFontColor('#1a1a1a');
  sheet.getRange(3, fc + dates.length + 1, 1, sc)
    .setBackground(ROSTER.COLOR.SUMMARY_DATE_BG);

  // データ行
  if (dataRows > 0) {
    sheet.getRange(4, 1, dataRows, totalCols)
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle')
      .setFontSize(10);
    // 名前列のみ左揃え
    sheet.getRange(4, 1, dataRows, 1).setHorizontalAlignment('left');
    // 集計列を薄橙背景
    sheet.getRange(4, fc + dates.length + 1, dataRows, sc)
      .setBackground(ROSTER.COLOR.SUMMARY_DATE_BG);
  }

  // 罫線（全データ範囲）
  if (totalCols > 0 && dataRows + 2 > 0) {
    sheet.getRange(2, 1, dataRows + 2, totalCols)
      .setBorder(true, true, true, true, true, true,
        '#aaaaaa', SpreadsheetApp.BorderStyle.SOLID);
  }

  // ── 列幅 ───────────────────────────────────────────────
  sheet.setColumnWidth(1, 155); // 名前（長い名前が切れないよう広め）
  sheet.setColumnWidth(2, 48);  // 学年
  sheet.setColumnWidth(3, 95);  // レギュラー曜日
  for (var ci = 1; ci <= dates.length; ci++) {
    sheet.setColumnWidth(fc + ci, 42);
  }
  for (var cj = 1; cj <= sc; cj++) {
    sheet.setColumnWidth(fc + dates.length + cj, 65);
  }


  // ── 行高 ───────────────────────────────────────────────
  sheet.setRowHeight(2, 24);
  sheet.setRowHeight(3, 24);
  for (var r = 4; r < 4 + dataRows; r++) {
    sheet.setRowHeight(r, 22);
  }

  // 余り列（旧レイアウトの「日曜参加」など）を削除してから固定
  trimRosterExtraColumns_(sheet, totalCols);

  // ── 行・列固定 ──────────────────────────────────────────
  sheet.setFrozenRows(3);
  sheet.setFrozenColumns(ROSTER.FIXED_COLS);

  // ── 曜日別人数サマリー ──────────────────────────────────
  clearRosterBelowStudents_(sheet, year, month, dataRows);
  buildDaySummary_(sheet, year, month, students);

  // ── 変更点メモ欄 ────────────────────────────────────────
  buildMemo_(sheet, year, month, students.length);

  // ── 条件付き書式: 「振」＝薄黄色（スクリプト実行順に依存しないようシート側ルールも同期）
  ensureRosterMakeupConditionalFormat_(sheet, year, month);
}

/**
 * 日付列エリアに「セル値が 振 なら背景 #fff2cc」の条件付き書式を1本だけ置く
 * （applyLayout のたびに古い同一ルールを除去して差し替え）
 */
function ensureRosterMakeupConditionalFormat_(sheet, year, month) {
  var fc = ROSTER.FIXED_COLS;
  var dates = getLessonDates(year, month);
  if (dates.length === 0) return;
  var lastDateCol = fc + dates.length;
  var maxRow = 500;

  var rules = sheet.getConditionalFormatRules();
  var kept = [];
  for (var i = 0; i < rules.length; i++) {
    if (isRosterMakeupYellowCfRule_(rules[i], fc, lastDateCol)) continue;
    kept.push(rules[i]);
  }

  var rng = sheet.getRange(4, fc + 1, maxRow, lastDateCol);
  kept.push(
    SpreadsheetApp.newConditionalFormatRule()
      .setRanges([rng])
      .whenTextEqualTo('振')
      .setBackground(ROSTER.COLOR.LIGHT_YELLOW)
      .build()
  );
  sheet.setConditionalFormatRules(kept);
}

/**
 * 名簿シート全体の結合・書式・内容をリセットする
 * （clearFormats だけでは結合が残り、見出し二重化の原因になる）
 */
function resetRosterSheetCanvas_(sheet) {
  sheet.setFrozenRows(0);
  sheet.setFrozenColumns(0);
  var whole = sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns());
  try { whole.breakApart(); } catch (e) {}
  whole.clearContent();
  whole.clearFormat();
  sheet.setConditionalFormatRules([]);
}

/** 日付＋集計列が足りないときは列を足す */
function ensureRosterColumnCount_(sheet, totalCols) {
  var maxC = sheet.getMaxColumns();
  if (maxC < totalCols) {
    sheet.insertColumnsAfter(maxC, totalCols - maxC);
  }
}

/** 旧レイアウトの余り列（例: 日曜参加）を削除 */
function trimRosterExtraColumns_(sheet, totalCols) {
  var maxC = sheet.getMaxColumns();
  if (maxC > totalCols) {
    sheet.deleteColumns(totalCols + 1, maxC - totalCols);
  }
}

/**
 * 生徒行の直下〜フッター周辺を空ける。
 * 退会で人数が減ったあとに残る「名前なし出欠行」と旧見出しを消す。
 */
function clearRosterBelowStudents_(sheet, year, month, numStudents) {
  var dates = getLessonDates(year, month);
  var totalCols = ROSTER.FIXED_COLS + dates.length + ROSTER.SUMMARY_COL_COUNT;
  var startRow = 4 + numStudents;
  var lastRow = sheet.getMaxRows();
  if (startRow > lastRow) return;

  var numRows = Math.min(24, lastRow - startRow + 1);
  var cols = Math.min(
    Math.max(totalCols, sheet.getLastColumn() || totalCols),
    sheet.getMaxColumns()
  );
  if (cols < 1 || numRows < 1) return;

  var rng = sheet.getRange(startRow, 1, numRows, cols);
  try { rng.breakApart(); } catch (e) {}
  rng.clearContent().clearFormat().setBackground('#ffffff');
}

/** メンバーが以前同期した「振＝黄色」条件付き書式か（差し替え用に除去） */
function isRosterMakeupYellowCfRule_(rule, fc, lastDateCol) {
  var bc = rule.getBooleanCondition();
  if (!bc) return false;
  if (bc.getCriteriaType() !== SpreadsheetApp.BooleanCriteria.TEXT_EQ) return false;
  var vals = bc.getCriteriaValues();
  if (!vals || String(vals[0]).trim() !== '振') return false;
  var ranges = rule.getRanges();
  if (!ranges.length) return false;
  var r = ranges[0];
  return r.getRow() >= 4 && r.getColumn() >= fc + 1 && r.getLastColumn() <= lastDateCol;
}

// =============================================
// 背景色適用（レギュラー曜日判定）
// =============================================

/**
 * 生徒ごとのレギュラー曜日と日付列を照合して背景色を一括設定する
 * ・一致 → 白（入力対象）
 * ・不一致 → グレー（入力不可）
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number} year
 * @param {number} month
 */
function applyBackground(sheet, year, month) {
  var students = sortStudents_(getStudentsForMonth_(year, month));
  var dates = getLessonDates(year, month);
  var fc = ROSTER.FIXED_COLS;

  if (students.length === 0 || dates.length === 0) return;

  var valueMatrix = sheet.getRange(4, fc + 1, students.length, dates.length).getValues();

  // 全学生 × 全日付 の背景色を配列で一括構築し、1回のAPI呼び出しで設定
  // 休会中の生徒は全セルをグレー（在籍はしているが出席不可）
  // ※既に「振」が入っているセルはレギュラー外でも黄色を維持（振替出席の見た目を統一）
  var backgrounds = students.map(function(st, si) {
    var isOnLeave = st.enrollmentStatus === '休会';
    return dates.map(function(date, di) {
      var cellVal = String(valueMatrix[si][di] || '').trim();
      if (cellVal === '振') return ROSTER.COLOR.LIGHT_YELLOW;
      if (isOnLeave) return ROSTER.COLOR.LEAVE_GRAY;
      var wd = weekdayOfDate_(date);
      return arrayContainsWeekday_(st.regularWeekdays, wd)
        ? ROSTER.COLOR.WHITE
        : ROSTER.COLOR.GRAY;
    });
  });

  sheet.getRange(4, fc + 1, students.length, dates.length)
    .setBackgrounds(backgrounds);
}

// =============================================
// ログ → 名簿反映
// =============================================

/**
 * 出欠ログを名簿へ描く。名簿の日付欄はログの写しで、手入力は残さない。
 * 同じ生徒×日付が複数行残っていても、集計と同じ強さ（振替出席 > 出席 > 欠席）で1つを採用する。
 */
function updateFromLog(opt) {
  var ss = getSpreadsheet_();
  var logSh = ss.getSheetByName(CONFIG.SHEET.ATTENDANCE_LOG);
  if (!logSh) return;

  var latestMap = {};
  if (logSh.getLastRow() >= 2) {
    var logData = logSh.getDataRange().getValues();
    var lc = CONFIG.LOG_COL;
    for (var i = 1; i < logData.length; i++) {
      var row = logData[i];
      var sid = String(row[lc.STUDENT_ID - 1] || '').trim();
      var dateVal = row[lc.LESSON_DATE - 1];
      if (!sid || !dateVal) continue;
      var d = toDateOnly_(dateVal);
      if (!d) continue;
      var dateKey = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
      var key = sid + '_' + dateKey;
      var ts = row[lc.FORM_TIMESTAMP - 1];
      var rawStatus = String(row[lc.STATUS - 1] || '').trim();
      var candidate = {
        tsMs: ts instanceof Date ? ts.getTime() : 0,
        studentId: sid,
        date: d,
        status: rawStatus,
        display: ROSTER.STATUS_DISPLAY[rawStatus] || rawStatus
      };
      if (logEntryShouldReplace_(candidate, latestMap[key])) latestMap[key] = candidate;
    }
  }

  var shareById = null;
  try {
    shareById = computeSiblingShareFromBooks_().share.byId;
  } catch (shareErr) {
    Logger.log('振替残の参照に失敗: ' + shareErr);
  }

  ss.getSheets().forEach(function(sheet) {
    var name = sheet.getName();
    if (name.indexOf(ROSTER.SHEET_SUFFIX) < 0) return;
    var m = name.match(/^(\d{4})年(\d{1,2})月/);
    if (!m) return;
    var year = Number(m[1]);
    var month = Number(m[2]);
    if (opt && opt.year && opt.month && (year !== Number(opt.year) || month !== Number(opt.month))) return;
    updateSheetFromLogMap_(sheet, year, month, latestMap, shareById);
    ensureRosterMakeupConditionalFormat_(sheet, year, month);
  });
}

/**
 * その月の日付欄をログからまとめて描き、右端の集計列も更新する。
 * ログに無いセルは空にする。振替残は集計シートの融通後残だけを書く。
 */
// Compare the complete visible roster identity and calendar before writing by row.
function rosterLayoutMatches_(sheet, students, dates) {
  var totalCols = ROSTER.FIXED_COLS + dates.length + ROSTER.SUMMARY_COL_COUNT;
  if (sheet.getMaxColumns() !== totalCols || sheet.getMaxRows() < students.length + 4) return false;
  var actual = sheet.getRange(4, 1, students.length + 1, 3).getDisplayValues();
  for (var i = 0; i < students.length; i++) {
    var st = students[i];
    var expected = [st.name + (st.enrollmentStatus === '休会' ? ' (休会)' : ''), String(st.grade || ''), st.regularWeekdays.join(',')];
    for (var j = 0; j < 3; j++) if (String(actual[i][j]).trim() !== String(expected[j]).trim()) return false;
  }
  if (actual[students.length].some(function(v) { return String(v).trim() !== ''; })) return false;
  var headers = sheet.getRange(2, 1, 2, totalCols).getDisplayValues();
  if (headers[0].slice(0, 3).join('|') !== '名前|学年|レギュラー') return false;
  for (var d = 0; d < dates.length; d++) {
    if (headers[0][3 + d] !== weekdayOfDate_(dates[d]) || headers[1][3 + d] !== (dates[d].getMonth() + 1) + '/' + dates[d].getDate()) return false;
  }
  return headers[0].slice(3 + dates.length).join('|') === ROSTER.SUMMARY_HEADERS.join('|');
}

function updateSheetFromLogMap_(sheet, year, month, latestMap, shareById) {
  var students = sortStudents_(getStudentsForMonth_(year, month));
  var dates = getLessonDates(year, month);
  var fc = ROSTER.FIXED_COLS;
  // Names, dates, attendance and summary use exactly the same snapshot.
  var snapshot = {students: students, dates: dates};
  if (!rosterLayoutMatches_(sheet, students, dates)) applyLayout(sheet, year, month, snapshot);
  if (students.length === 0 || dates.length === 0) return;

  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var makeupMark = ROSTER.STATUS_DISPLAY['振替出席'];
  var absentMark = ROSTER.STATUS_DISPLAY['欠席'];
  var presentMark = ROSTER.STATUS_DISPLAY['出席'];
  var leaveMark = ROSTER.STATUS_DISPLAY['休会'];

  var values = [];
  var bgs = [];
  var colors = [];
  var sizes = [];

  for (var s = 0; s < students.length; s++) {
    var st = students[s];
    var isLeave = st.enrollmentStatus === '休会';
    var rowV = [];
    var rowB = [];
    var rowC = [];
    var rowS = [];
    for (var c = 0; c < dates.length; c++) {
      var day = weekdayOfDate_(dates[c]);
      var isRegular = !isLeave && arrayContainsWeekday_(st.regularWeekdays, day);
      var dateKey = dates[c].getFullYear() + '-' + (dates[c].getMonth() + 1) + '-' + dates[c].getDate();
      var hit = latestMap[st.studentId + '_' + dateKey];
      var display = '';
      if (hit && (isRegular || hit.display === makeupMark)) display = hit.display;

      var dateOnly = new Date(dates[c].getFullYear(), dates[c].getMonth(), dates[c].getDate());
      var bg = ROSTER.COLOR.WHITE;
      var fontColor = '#000000';
      var fontSize = 10;
      if (display === makeupMark) {
        bg = ROSTER.COLOR.LIGHT_YELLOW;
      } else if (isLeave) {
        bg = ROSTER.COLOR.LEAVE_GRAY;
        fontColor = '#f5f5f5';
      } else if (display === leaveMark || !isRegular) {
        bg = ROSTER.COLOR.GRAY;
        fontColor = '#666666';
      } else if (display === absentMark) {
        fontColor = '#cc0000';
      } else if (display === presentMark) {
        fontSize = 14;
      } else if (isRegular && dateOnly <= today) {
        bg = ROSTER.COLOR.LIGHT_RED;
      }
      rowV.push(display);
      rowB.push(bg);
      rowC.push(fontColor);
      rowS.push(fontSize);
    }
    values.push(rowV);
    bgs.push(rowB);
    colors.push(rowC);
    sizes.push(rowS);
  }

  var range = sheet.getRange(4, fc + 1, students.length, dates.length);
  range.setValues(values);
  range.setBackgrounds(bgs);
  range.setFontColors(colors);
  range.setFontSizes(sizes);
  updateSummaryForSheet_(sheet, year, month, shareById, values, snapshot);
}

// =============================================
// 集計更新
// =============================================

/**
 * 振替残を再計算し、名簿へ描き直す。
 */
function updateSummary() {
  refreshAttendance_();
}

/**
 * 特定月の名簿シートの集計列（欠席・振替使用・振替残・未入力）を更新する
 *
 * 振替残は shareById の融通後残。月内の欠席−振替には落とさない。
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number} year
 * @param {number} month
 * @param {Object=} shareById
 * @param {Array<Array<string>>=} valueMatrix
 */
function updateSummaryForSheet_(sheet, year, month, shareById, valueMatrix, snapshot) {
  var students = snapshot ? snapshot.students : sortStudents_(getStudentsForMonth_(year, month));
  var dates    = snapshot ? snapshot.dates : getLessonDates(year, month);
  var fc       = ROSTER.FIXED_COLS;
  var sc       = ROSTER.SUMMARY_COL_COUNT;

  if (students.length === 0 || dates.length === 0) return;

  var today = new Date();
  today.setHours(0, 0, 0, 0);

  var numRows = students.length;
  var numCols = dates.length;
  var shareOk = !!shareById;

  var values = valueMatrix || sheet.getRange(4, fc + 1, numRows, numCols).getValues();

  var summaryData = [];
  var shortBgs = [];
  for (var s = 0; s < numRows; s++) {
    var st2      = students[s];
    var isLeave2 = (st2.enrollmentStatus === '休会');
    var absent = 0, makeup = 0, missing = 0;
    for (var d = 0; d < numCols; d++) {
      var isRegular2 = !isLeave2 &&
                       arrayContainsWeekday_(st2.regularWeekdays, weekdayOfDate_(dates[d]));

      var val      = String(values[s][d] || '').trim();
      var dateOnly = new Date(dates[d].getFullYear(), dates[d].getMonth(), dates[d].getDate());

      if (!isRegular2) {
        // 非レギュラー日でも「振」は振替使用としてカウントする
        if (val === '振') makeup++;
        continue;
      }

      if (val === '欠') absent++;
      if (val === '振') makeup++;  // レギュラー日に「振替出席」と記録された場合も対応
      if (val === '' && dateOnly <= today) missing++;
    }
    var info = shareOk ? shareById[st2.studentId] : null;
    var balance = info ? info.adjusted : '';
    var shortColor =
      info && info.inGroup && info.shortage > 0 ? ROSTER.COLOR.SIBLING_SHORT : '#ffffff';
    summaryData.push([absent, makeup, balance, missing]);
    shortBgs.push([shortColor]);
  }

  if (shareOk) {
    sheet.getRange(4, fc + dates.length + 1, numRows, sc).setValues(summaryData);
    sheet.getRange(4, fc + dates.length + 3, numRows, 1).setBackgrounds(shortBgs);
  } else {
    var left = summaryData.map(function(row) { return [row[0], row[1]]; });
    var missingOnly = summaryData.map(function(row) { return [row[3]]; });
    sheet.getRange(4, fc + dates.length + 1, numRows, 2).setValues(left);
    sheet.getRange(4, fc + dates.length + 4, numRows, 1).setValues(missingOnly);
  }

  // 曜日別人数サマリーを更新（退会後の残留行・旧見出しも除去）
  clearRosterBelowStudents_(sheet, year, month, students.length);
  buildDaySummary_(sheet, year, month, students);

  // 変更点メモ欄を更新
  buildMemo_(sheet, year, month, students.length);
}

// =============================================
// 変更点メモ欄
// =============================================

/** メモ用: コース + レギュラー曜日を1行に（例: 週1 火,木曜） */
function formatMemoCourseDaysLine_(course, weekdays) {
  var wStr =
    weekdays && weekdays.length ? weekdays.join(',') + '曜' : '';
  var cStr = String(course || '').trim();
  if (cStr && wStr) return cStr + ' ' + wStr;
  if (cStr) return cStr;
  if (wStr) return wStr;
  return '';
}

/**
 * 名簿の右下（曜日別人数サマリーと同じ行・集計列エリア）に
 * 当月の変更点サマリーをメモとして描画する
 *
 * 表示内容:
 *   - 新規入会（生徒マスタの enrollMonth が当月）
 *   - 退会 / 休会 / コース変更 / レギュラー曜日変更
 *     （メンバー変更予定シートの当月エントリから生成）
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number} year
 * @param {number} month
 * @param {number} numStudents 生徒行数（行位置の計算用）
 */
function buildMemo_(sheet, year, month, numStudents) {
  var fc    = ROSTER.FIXED_COLS;
  var dates = getLessonDates(year, month);
  var sc    = ROSTER.SUMMARY_COL_COUNT;

  // 配置: 曜日別サマリーと同じ開始行
  // 終端列 = 最終集計列（W列相当）、開始列 = W列から10列遡ったM列相当
  var startRow   = 4 + numStudents + 2;
  var memoEndCol = fc + dates.length + sc; // 最終集計列（W列相当）
  var colSpan    = 11;                     // M列〜W列 = 11列分
  var startCol   = memoEndCol - colSpan + 1; // M列相当から開始

  var memoLines = [];

  // ── 1. 新規入会（マスタの enrollMonth が当月） ───────────
  try {
    var allStudents = loadMasterRecords_();
    allStudents.forEach(function(st) {
      if (!st.enrollMonth) return;
      var em = parseApplyMonth_(st.enrollMonth);
      if (em && em.year === year && em.month === month) {
        memoLines.push('★ 新規入会: ' + st.name + '（' + month + '月〜）');
      }
    });
  } catch (e) { /* マスタ読み込み失敗は無視 */ }

  // ── 2. 当月の変更予定（変更予定シート） ──────────────────
  try {
    var changes = loadScheduledChanges_();
    changes.forEach(function(ch) {
      if (ch.applyYear !== year || ch.applyMonth !== month) return;

      var suffix = '（' + month + '月〜）';
      var pm = prevYearMonth_(year, month);
      var beforeState = getEffectiveMemberStateForMonth_(ch.studentId, pm.year, pm.month);
      var beforeTxt = beforeState
        ? formatMemoCourseDaysLine_(beforeState.course, beforeState.regularWeekdays)
        : '';

      if (isWithdrawnEnrollmentStatus_(ch.status)) {
        memoLines.push(
          '■ 退会: ' +
            ch.name +
            (beforeTxt ? ' ' + beforeTxt + ' → 退会' : '') +
            suffix
        );
      } else if (String(ch.status || '').trim() === '休会') {
        memoLines.push(
          '▲ 休会: ' +
            ch.name +
            (beforeTxt ? ' ' + beforeTxt + ' → 休会' : '') +
            suffix
        );
      } else {
        var afterCourse = ch.course
          ? ch.course
          : beforeState
          ? beforeState.course
          : '';
        var afterDays =
          ch.regularDays !== null
            ? ch.regularDays
            : beforeState
            ? beforeState.regularWeekdays
            : [];
        var afterTxt = formatMemoCourseDaysLine_(afterCourse, afterDays);
        if (beforeTxt && afterTxt) {
          memoLines.push(
            '◆ 変更: ' + ch.name + ' ' + beforeTxt + ' → ' + afterTxt + suffix
          );
        } else if (afterTxt) {
          memoLines.push('◆ 変更: ' + ch.name + ' → ' + afterTxt + suffix);
        }
      }
    });
  } catch (e) { /* 変更予定読み込み失敗は無視 */ }

  // ── メモ欄を描画 ──────────────────────────────────────────
  var contentRows = Math.max(memoLines.length, 1);
  var totalRows   = 1 + contentRows; // ヘッダー + 内容行

  // 既存内容を広めにクリア（旧結合が残ると見出しが二重に見える）
  var memoClear = sheet.getRange(startRow, startCol, totalRows + 4, colSpan);
  try { memoClear.breakApart(); } catch (e) {}
  memoClear.clearContent()
    .clearFormat()
    .setBackground('#ffffff');

  // ヘッダー
  sheet.getRange(startRow, startCol, 1, colSpan).merge()
    .setValue('【メモ】' + year + '年' + month + '月の変更点')
    .setBackground('#34a853')
    .setFontColor('#ffffff')
    .setFontWeight('bold')
    .setFontSize(9)
    .setHorizontalAlignment('left')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(startRow, 20);

  // 内容行（1情報1行、折り返しなし・フォント9pt）
  if (memoLines.length === 0) {
    sheet.getRange(startRow + 1, startCol, 1, colSpan).merge()
      .setValue('この月の変更はありません')
      .setBackground('#f8f8f8')
      .setFontColor('#999999')
      .setFontSize(9)
      .setWrap(false)
      .setHorizontalAlignment('left')
      .setVerticalAlignment('middle');
    sheet.setRowHeight(startRow + 1, 20);
  } else {
    for (var i = 0; i < memoLines.length; i++) {
      sheet.getRange(startRow + 1 + i, startCol, 1, colSpan).merge()
        .setValue(memoLines[i])
        .setBackground('#ffffff')
        .setFontSize(9)
        .setWrap(false)          // 折り返しなし = 1行に収める
        .setHorizontalAlignment('left')
        .setVerticalAlignment('middle');
      sheet.setRowHeight(startRow + 1 + i, 20);
    }
  }

  // 枠線
  sheet.getRange(startRow, startCol, totalRows, colSpan)
    .setBorder(true, true, true, true, false, false,
               '#aaaaaa', SpreadsheetApp.BorderStyle.SOLID);
}

// =============================================
// 未入力チェック・アラート
// =============================================

/**
 * 当月の名簿を走査し、今日以前の未入力セルに薄赤を設定する。
 * メールは送らない。
 * @returns {boolean} 常に false
 */
function checkMissing() {
  var jst = getNowJST_();
  var ss  = getSpreadsheet_();
  var sheetName = getRosterSheetName_(jst.year, jst.month);
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return false;

  var students = sortStudents_(getStudentsForMonth_(jst.year, jst.month));
  var dates    = getLessonDates(jst.year, jst.month);
  var fc       = ROSTER.FIXED_COLS;

  if (students.length === 0 || dates.length === 0) return false;

  var today = new Date(jst.year, jst.month - 1, jst.day);
  today.setHours(0, 0, 0, 0);

  var numRows = students.length;
  var numCols = dates.length;

  var values  = sheet.getRange(4, fc + 1, numRows, numCols).getValues();
  var newBGs  = [];
  var missingList = [];

  for (var s = 0; s < numRows; s++) {
    var st     = students[s];
    var isLeave = (st.enrollmentStatus === '休会');
    var rowBGs  = [];

    for (var d = 0; d < numCols; d++) {
      var val      = String(values[s][d] || '').trim();
      var dateOnly = new Date(dates[d].getFullYear(), dates[d].getMonth(), dates[d].getDate());
      // 背景色ではなくレギュラー曜日で判定（過去の色設定に依存しない）
      var isRegular = !isLeave &&
                      arrayContainsWeekday_(st.regularWeekdays, weekdayOfDate_(dates[d]));

      if (val === '振') {
        rowBGs.push(ROSTER.COLOR.LIGHT_YELLOW);
      } else if (isLeave) {
        rowBGs.push(ROSTER.COLOR.LEAVE_GRAY);
      } else if (!isRegular) {
        rowBGs.push(ROSTER.COLOR.GRAY);
      } else if (val === '' && dateOnly <= today) {
        // 過去の未入力 → ピンクでアラート
        rowBGs.push(ROSTER.COLOR.LIGHT_RED);
        missingList.push({
          name: st.name,
          date: (dates[d].getMonth() + 1) + '/' + dates[d].getDate(),
          day:  weekdayOfDate_(dates[d]),
          iso: formatDateIso_(dateOnly)
        });
      } else {
        // 出席・欠席・未来の空白 → 白
        rowBGs.push(ROSTER.COLOR.WHITE);
      }
    }
    newBGs.push(rowBGs);
  }

  sheet.getRange(4, fc + 1, numRows, numCols).setBackgrounds(newBGs);
  Logger.log('未入力の色付け完了: ' + missingList.length + '件');
  return false;
}

// =============================================
// シート自動生成・保証
// =============================================

/**
 * 今月・翌月の名簿シートを確認し、存在しなければ作成する（UI向け）
 */
/**
 * 指定月に対して +N ヶ月を計算する
 * @param {number} year
 * @param {number} month
 * @param {number} addMonths
 * @returns {{year: number, month: number}}
 */
function addMonths_(year, month, addMonths) {
  var total = (month - 1) + addMonths;
  return {
    year:  year + Math.floor(total / 12),
    month: (total % 12) + 1
  };
}

/**
 * 今月〜翌々月（3ヶ月分）の名簿シートを確認/作成してログを反映する（メニュー用）
 */
function ensureSheets() {
  var jst = getNowJST_();
  ensureSheets_internal_({ rebuildLayout: true });
  refreshAttendance_();

  var m1 = addMonths_(jst.year, jst.month, 1);
  var m2 = addMonths_(jst.year, jst.month, 2);
  SpreadsheetApp.getUi().alert(
    '今月・来月・再来月の名簿を、出欠ログと振替残に合わせて更新しました。\n' +
    '・' + getRosterSheetName_(jst.year, jst.month) + '\n' +
    '・' + getRosterSheetName_(m1.year, m1.month) + '\n' +
    '・' + getRosterSheetName_(m2.year, m2.month)
  );
}

/** 今月〜再来月の名簿が無ければ作る。既存シートの体裁は塗り直さない。 */
function ensureRosterSheetsExist_() {
  var jst = getNowJST_();
  for (var add = 0; add <= 2; add++) {
    var ym = addMonths_(jst.year, jst.month, add);
    var name = getRosterSheetName_(ym.year, ym.month);
    if (!getSpreadsheet_().getSheetByName(name)) {
      createSheetForMonth(ym.year, ym.month);
    }
  }
}

/**
 * 今月〜翌々月（3ヶ月分）シート保証（トリガーから呼び出す内部用）
 * @param {{rebuildLayout?: boolean}=} opt 既定 true（メニューと同じ）。日次バッチは false
 */
function ensureSheets_internal_(opt) {
  var jst = getNowJST_();
  createSheetForMonth(jst.year, jst.month, opt);

  var m1 = addMonths_(jst.year, jst.month, 1);
  createSheetForMonth(m1.year, m1.month, opt);

  var m2 = addMonths_(jst.year, jst.month, 2);
  createSheetForMonth(m2.year, m2.month, opt);
}

/**
 * 月末自動作成（毎日トリガーから呼び出す）
 * 設定の「名簿自動作成開始日」以降の日に翌月・翌々月シートを作成する
 */
function autoCreateNextMonths() {
  ensureRosterSheetsExist_();
}

// =============================================
// 毎日バッチ処理（トリガーから呼び出す）
// =============================================

/**
 * 毎朝9時バッチ:
 * 1. 今月・翌月シートを保証
 * 2. ログを名簿へ反映
 * 3. 集計更新
 */
function rosterDailyUpdate_() {
  morningBatch9am_();
}

// =============================================
// 今月シートの再作成（UI向け）
// =============================================

/**
 * 既存の全月名簿シートの体裁を作り直し、出欠ログを再反映する。
 * 5〜7月のように「人数減のあとフッターだけ動いて残留行が残る」崩れを修復する。
 */
function rebuildAllRosterLayouts() {
  var names = rebuildAllExistingRosterLayouts_();
  refreshAttendance_();
  var msg = names.length
    ? '全月の名簿シートの体裁を修復しました。\n・' + names.join('\n・')
    : '修復対象の名簿シートが見つかりませんでした。';
  try {
    SpreadsheetApp.getUi().alert(msg);
  } catch (e) {
    Logger.log(msg);
  }
}

/** 既存の「◯年◯月 出欠名簿」すべてにレイアウト＋背景を適用する */
function rebuildAllExistingRosterLayouts_() {
  var ss = getSpreadsheet_();
  var pairs = [];
  ss.getSheets().forEach(function(sheet) {
    var name = sheet.getName();
    if (name.indexOf(ROSTER.SHEET_SUFFIX) < 0) return;
    var m = name.match(/^(\d{4})年(\d{1,2})月/);
    if (!m) return;
    pairs.push([Number(m[1]), Number(m[2])]);
  });
  return rebuildRosterLayoutsForYearMonths_(pairs);
}

/**
 * 指定年月の名簿だけ体裁を作り直す
 * @param {Array<Array<number>>} yearMonths [[year, month], ...]
 * @returns {string[]} 更新したシート名
 */
function rebuildRosterLayoutsForYearMonths_(yearMonths) {
  var ss = getSpreadsheet_();
  var names = [];
  yearMonths.forEach(function(ym) {
    var year = ym[0];
    var month = ym[1];
    var name = getRosterSheetName_(year, month);
    var sheet = ss.getSheetByName(name);
    if (!sheet) return;
    applyLayout(sheet, year, month);
    applyBackground(sheet, year, month);
    names.push(name);
  });
  return names;
}

/**
 * 今月の名簿シートを削除して再作成する
 * ※確認ダイアログあり。ログからの再反映も行う
 */
function recreateCurrentMonthRoster_() {
  var jst       = getNowJST_();
  var sheetName = getRosterSheetName_(jst.year, jst.month);
  var ss        = getSpreadsheet_();
  var ui        = SpreadsheetApp.getUi();

  var res = ui.alert(
    '確認',
    '「' + sheetName + '」を再作成します。\n' +
    '既存のセルデータは削除されますが、出欠ログから自動で再反映します。\n\n続けますか？',
    ui.ButtonSet.YES_NO
  );
  if (res !== ui.Button.YES) return;

  var existing = ss.getSheetByName(sheetName);
  if (existing) ss.deleteSheet(existing);

  createSheetForMonth(jst.year, jst.month);
  refreshAttendance_();

  ui.alert('「' + sheetName + '」を再作成しました。');
}

// =============================================
// トリガー登録（初回1回手動実行）
// =============================================

/**
 * @deprecated 代わりに installScheduledAutomationTriggers_（Automation.js）を使用
 */
function installRosterTriggers_() {
  installScheduledAutomationTriggers_();
}
