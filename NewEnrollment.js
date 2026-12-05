/**
 * 新規入会受付シート
 *
 * 流れ（1行＝1人、二重登録しない）:
 *   1. 必須項目を入力し、I列「登録・訂正確定」にチェックして確定（入力中は登録しない）
 *   2. 同名が生徒マスタにあればその ID を紐づけるだけ（新規行は作らない）
 *   3. いなければ生徒マスタへ1行追加し、処理状況を「✅ 処理済み (ID:…)」にする
 *   4. URLリストにその生徒がいなければ閲覧URLを追加（既存行は変更しない）
 *
 * 入力必須: 氏名 / レギュラー曜日 / 入会日
 * 入力任意: 学年 / コース / メモ
 */

var NEW_ENROLLMENT_SHEET_NAME = '新規入会受付';

var NE_COL = {
  STATUS:       1, // 処理状況（自動入力）
  NAME:         2, // 氏名（必須）
  GRADE:        3, // 学年
  REGULAR_DAYS: 4, // レギュラー曜日（必須）カンマ区切り
  COURSE:       5, // コース
  START_DATE:   6, // 入会日（必須）例: 2026/5/1
  STUDENT_ID:   7, // 生徒ID（自動入力）
  NOTE:         8, // メモ
  CONFIRM:      9  // 登録・訂正確定（チェックボックス）
};

var NE_STATUS_DONE       = '✅ 処理済み';
var NE_STATUS_PROCESSING = '⏳ 処理中';
var NE_STATUS_ERROR      = '⚠️ エラー';
var NE_STATUS_LINKED     = '✅ 処理済み（既存マスタ）';

/** 実データ開始行（1=ヘッダー、2=説明行、3以降=実データ） */
var NE_DATA_START_ROW = 3;

/**
 * onEdit で入会処理を起動してよい列（処理状況・生徒IDの変更では起動しない）
 */
var NE_TRIGGER_COLS = {
  2: true, // 氏名
  3: true, // 学年
  4: true, // レギュラー曜日
  5: true, // コース
  6: true, // 入会日
  8: true  // メモ
};

/**
 * 処理済み／処理中か（「✅ 処理済み (ID:S024)」形式も対象）
 * ※ 以前は完全一致だけ見ており、ID付きステータスで二重登録されていた
 */
function isEnrollmentProcessedStatus_(status) {
  var s = String(status || '').trim();
  if (!s) return false;
  return (
    s.indexOf(NE_STATUS_DONE) === 0 ||
    s.indexOf(NE_STATUS_PROCESSING) === 0
  );
}

/**
 * マスタ上の同名行を探す（スペースゆれ吸収）。なければ null
 * @returns {{row:number, studentId:string, name:string, viewToken:string}|null}
 */
function findMasterRowByName_(name) {
  var key = compactNameForMatch_(name);
  if (!key) return null;

  var ss = getSpreadsheet_();
  var masterSh = ss.getSheetByName(CONFIG.SHEET.MASTER);
  if (!masterSh || masterSh.getLastRow() < 2) return null;

  var lastRow = masterSh.getLastRow();
  var width = Math.max(masterSh.getLastColumn(), CONFIG.MASTER_COL.VIEW_TOKEN);
  var data = masterSh.getRange(2, 1, lastRow - 1, width).getValues();
  var best = null;

  for (var i = 0; i < data.length; i++) {
    var sid = String(data[i][CONFIG.MASTER_COL.STUDENT_ID - 1] || '').trim();
    var nm = String(data[i][CONFIG.MASTER_COL.NAME - 1] || '').trim();
    if (!sid || !nm) continue;
    if (compactNameForMatch_(nm) !== key) continue;

    var token = String(data[i][CONFIG.MASTER_COL.VIEW_TOKEN - 1] || '').trim();
    var cand = { row: i + 2, studentId: sid, name: nm, viewToken: token };
    if (!best) {
      best = cand;
      continue;
    }
    // viewToken ありを優先、なければ若い ID
    if (token && !best.viewToken) {
      best = cand;
    } else if (!!token === !!best.viewToken && sid < best.studentId) {
      best = cand;
    }
  }
  return best;
}

/**
 * 入会受付行を「処理済み」表示にする
 */
/**
 * 処理状況の (ID:Sxxx) と生徒ID列が食い違っている行だけ、表記を生徒ID列に合わせる。
 * 生徒ID列の値そのものは変えない。
 * @returns {string[]} 直した生徒ID
 */
function repairEnrollmentStatusIdMismatch_() {
  var fixed = [];
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(NEW_ENROLLMENT_SHEET_NAME);
  if (!sh || sh.getLastRow() < NE_DATA_START_ROW) return fixed;

  for (var r = NE_DATA_START_ROW; r <= sh.getLastRow(); r++) {
    var status = String(sh.getRange(r, NE_COL.STATUS).getValue() || '');
    var colId = String(sh.getRange(r, NE_COL.STUDENT_ID).getValue() || '').trim();
    var m = status.match(/\(ID:(S\d+)\)/);
    if (!m || !colId || m[1] === colId) continue;
    if (!/^S\d+$/.test(colId)) continue;
    sh.getRange(r, NE_COL.STATUS).setValue(status.split(m[1]).join(colId));
    fixed.push(colId + '（' + m[1] + '→' + colId + '）');
  }
  return fixed;
}

function markEnrollmentRowDone_(sheet, row, studentId, linkedExisting) {
  var label = linkedExisting
    ? NE_STATUS_LINKED + ' (ID:' + studentId + ')'
    : NE_STATUS_DONE + ' (ID:' + studentId + ')';
  sheet.getRange(row, NE_COL.STATUS)
    .setValue(label)
    .setBackground('#d9ead3')
    .setFontColor('#274e13')
    .setFontStyle('normal');
  sheet.getRange(row, NE_COL.STUDENT_ID).setValue(studentId);
  sheet.getRange(row, NE_COL.CONFIRM).setValue(false);
}

// =============================================
// シート初期化
// =============================================

/**
 * 「新規入会受付」シートを作成し、書式・プルダウンを設定する
 */
// Non-destructive migration for existing reception sheets.
function ensureEnrollmentConfirmationColumn_(sh) {
  if (!sh) return;
  if (sh.getMaxColumns() < NE_COL.CONFIRM) sh.insertColumnAfter(NE_COL.NOTE);
  var header = sh.getRange(1, NE_COL.CONFIRM);
  var existing = String(header.getValue() || '').trim();
  if (existing && existing !== '登録・訂正確定') throw new Error('入会受付I列に別のデータがあります');
  header.setValue('登録・訂正確定').setBackground('#34a853').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
  sh.getRange(2, NE_COL.CONFIRM).setValue('確認後にチェック').setBackground('#ceead6');
  var rule = SpreadsheetApp.newDataValidation().requireCheckbox().setAllowInvalid(false).build();
  sh.getRange(NE_DATA_START_ROW, NE_COL.CONFIRM, sh.getMaxRows() - NE_DATA_START_ROW + 1, 1).setDataValidation(rule);
  sh.setColumnWidth(NE_COL.CONFIRM, 140);
}

function initNewEnrollmentSheet_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(NEW_ENROLLMENT_SHEET_NAME);
  var isNew = !sh;

  if (!isNew) {
    var ui = SpreadsheetApp.getUi();
    var res = ui.alert('確認',
      '「' + NEW_ENROLLMENT_SHEET_NAME + '」シートは既に存在します。\n' +
      'ヘッダーと書式を再設定しますか？（既存データは残します）',
      ui.ButtonSet.YES_NO);
    if (res !== ui.Button.YES) return;
  } else {
    sh = ss.insertSheet(NEW_ENROLLMENT_SHEET_NAME);
  }

  // ── ヘッダー（1行目）────────────────────────────────────
  var headers = [
    '処理状況', '氏名（必須）', '学年',
    'レギュラー曜日（必須）', 'コース', '入会日（必須）',
    '生徒ID（自動）', 'メモ'
  ];
  sh.getRange(1, 1, 1, headers.length)
    .setValues([headers])
    .setFontWeight('bold')
    .setBackground('#34a853')
    .setFontColor('#ffffff')
    .setHorizontalAlignment('center');

  // ── 説明行（2行目）──────────────────────────────────────
  // ※ 入会日の例は「コピー用の実日付」に見えないよう「例:」付きにする
  var desc = [[
    '← 自動入力されます', '山田 太郎', '中1',
    '月,木（カンマ区切り）', '週2', '例: 2026/8/4',
    '← 自動入力', '備考など'
  ]];
  sh.getRange(2, 1, 1, headers.length)
    .setValues(desc)
    .setBackground('#ceead6')
    .setFontColor('#666666')
    .setFontStyle('italic');

  // ── 実データ行（3行目〜）の初期スタイル ───────────────
  sh.getRange(NE_DATA_START_ROW, 1, 200, headers.length)
    .setBackground('#ffffff')
    .setFontColor('#000000')
    .setFontStyle('normal');

  // ── コース列にプルダウン ───────────────────────────────
  var courseRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['週1', '週2', '週3'], true)
    .setAllowInvalid(true)
    .build();
  sh.getRange(NE_DATA_START_ROW, NE_COL.COURSE, 200, 1)
    .setDataValidation(courseRule);

  // ── 入会日列の書式を文字列に（日付の自動変換を防ぐ）────
  sh.getRange(NE_DATA_START_ROW, NE_COL.START_DATE, 200, 1)
    .setNumberFormat('@STRING@');

  // ── 列幅 ──────────────────────────────────────────────
  sh.setColumnWidth(NE_COL.STATUS,       135);
  sh.setColumnWidth(NE_COL.NAME,         145);
  sh.setColumnWidth(NE_COL.GRADE,         65);
  sh.setColumnWidth(NE_COL.REGULAR_DAYS, 160);
  sh.setColumnWidth(NE_COL.COURSE,        80);
  sh.setColumnWidth(NE_COL.START_DATE,   120);
  sh.setColumnWidth(NE_COL.STUDENT_ID,   100);
  sh.setColumnWidth(NE_COL.NOTE,         200);

  ensureEnrollmentConfirmationColumn_(sh);
  sh.setFrozenRows(1);
  sh.setRowHeight(1, 24);
  sh.setRowHeight(2, 22);

  SpreadsheetApp.getUi().alert(
    '「' + NEW_ENROLLMENT_SHEET_NAME + '」シートを設定しました。\n\n' +
    '【入力手順】\n' +
    '① B列（氏名）に名前を入力\n' +
    '② C列（学年）に学年を入力（省略可）\n' +
    '③ D列（レギュラー曜日）を入力 例: 月  /  月,木\n' +
    '④ E列（コース）を入力（省略可）\n' +
    '⑤ F列（入会日）を入力 例: 2026/8/4（※2行目の説明はコピーしない）\n\n' +
    '⑥ 入力内容を確認し、I列にチェックして登録・訂正を確定\n' +
    '　 チェックするまで生徒マスタには反映されません。\n' +
    '　 マスタの「入会月」は、入会日の年月だけが入ります。\n\n' +
    '処理状況が「✅ 処理済み」になれば完了です。'
  );
}

// =============================================
// 入会処理（1行分）
// =============================================

/**
 * 指定行を読み取り、入会処理（マスタ追加 or 既存紐づけ）を実行する
 *
 * 二重登録防止:
 *   - 処理済み／処理中／生徒ID済み → スキップ
 *   - マスタに同名あり → 既存 ID を紐づけるだけ（行は増やさない）
 *   - ロック＋先に「処理中」を書いてから追加
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number} row
 * @returns {boolean} 処理が実行されたか
 */
function processEnrollmentRow_(sheet, row) {
  var lock = LockService.getScriptLock();
  var syncedId = '';
  if (!lock.tryLock(10000)) {
    Logger.log('新規入会処理: ロック取得できずスキップ (行' + row + ')');
    return false;
  }

  try {
    var cols = Object.keys(NE_COL).length;
    var vals = sheet.getRange(row, 1, 1, cols).getValues()[0];

    var status   = String(vals[NE_COL.STATUS - 1]       || '').trim();
    var name     = String(vals[NE_COL.NAME - 1]         || '').trim();
    var grade    = String(vals[NE_COL.GRADE - 1]        || '').trim();
    var days     = String(vals[NE_COL.REGULAR_DAYS - 1] || '').trim();
    var course   = String(vals[NE_COL.COURSE - 1]       || '').trim();
    var dateRaw  = vals[NE_COL.START_DATE - 1];
    var note     = String(vals[NE_COL.NOTE - 1]         || '').trim();
    var existingId = String(vals[NE_COL.STUDENT_ID - 1] || '').trim();

    if (vals[NE_COL.CONFIRM - 1] !== true) return false;
    if (status.indexOf(NE_STATUS_PROCESSING) === 0) return false;
    var startDate = parseStartDate_(dateRaw);
    var parsedDays = parseRegularWeekdays_(days);
    var validDays = parsedDays.length > 0 && parsedDays.every(function(day) { return CONFIG.TARGET_WEEKDAYS.indexOf(day) >= 0; });
    if (!name || !days || !startDate || !validDays || (course && !/^週[1-3]$/.test(course))) {
      sheet.getRange(row, NE_COL.STATUS).setValue(NE_STATUS_ERROR + ': 氏名・曜日・入会日・コースを確認');
      sheet.getRange(row, NE_COL.CONFIRM).setValue(false);
      return false;
    }
    if (!existingId && isEnrollmentProcessedStatus_(status)) {
      sheet.getRange(row, NE_COL.STATUS).setValue(NE_STATUS_ERROR + ': 生徒IDがありません');
      sheet.getRange(row, NE_COL.CONFIRM).setValue(false);
      return false;
    }

    var startYear  = startDate.getFullYear();
    var startMonth = startDate.getMonth() + 1;

    // 再入時の二重登録を防ぐため、先に「処理中」を書いてからマスタ操作する
    sheet.getRange(row, NE_COL.STATUS)
      .setValue(NE_STATUS_PROCESSING)
      .setBackground('#fff2cc')
      .setFontColor('#7f6000');
    SpreadsheetApp.flush();

    try {
      var ss = getSpreadsheet_();
      var masterSh = ss.getSheetByName(CONFIG.SHEET.MASTER);
      if (!masterSh) throw new Error('生徒マスタシートが見つかりません');

      // Confirmed correction: retain the stable ID and portal token. Do not replay old rows automatically.
      if (existingId) {
        var records = loadMasterRecords_().filter(function(st) { return st.studentId === existingId; });
        if (records.length !== 1) throw new Error('生徒IDの照合が一意ではありません');
        var old = records[0];
        if (compactNameForMatch_(old.name) !== compactNameForMatch_(name)) throw new Error('氏名変更は生徒マスタとフォームの照合を確認して管理者が実施してください');
        var newMonth = startYear + '/' + startMonth;
        // Moving enrollment past any existing record requires manual review; never leave phantom absences in the balance.
        var logSh = ss.getSheetByName(CONFIG.SHEET.ATTENDANCE_LOG);
        if (logSh && logSh.getLastRow() > 1) {
          var lc = CONFIG.LOG_COL;
          var logRows = logSh.getRange(2, 1, logSh.getLastRow() - 1, lc.STATUS).getValues();
          for (var li = 0; li < logRows.length; li++) {
            var lr = logRows[li];
            var ld = toDateOnly_(lr[lc.LESSON_DATE - 1]);
            if (String(lr[lc.STUDENT_ID - 1]).trim() !== existingId || !ld) continue;
            if (ld.getFullYear() * 12 + ld.getMonth() < startYear * 12 + startMonth - 1) throw new Error('新しい入会月より前の出欠ログがあります。管理者確認が必要です');
            if (parsedDays.slice().sort().join(',') !== old.regularWeekdays.slice().sort().join(',') || (course && course !== old.course)) throw new Error('既存出欠ログがある曜日・コース変更はメンバー変更予定で適用月を指定してください');
          }
        }
        var mc = CONFIG.MASTER_COL;
        masterSh.getRange(old.rowIndex, mc.COURSE, 1, 2).setValues([[course || old.course, parsedDays.join(',')]]);
        masterSh.getRange(old.rowIndex, mc.GRADE).setValue(grade);
        masterSh.getRange(old.rowIndex, mc.ENROLL_MONTH).setValue(newMonth);
        markEnrollmentRowDone_(sheet, row, existingId, false);
        syncedId = existingId;
        return true;
      }

      // 同名が既にあれば新規行は作らず紐づけのみ（トークン未発行なら発行）
      var existing = findMasterRowByName_(name);
      if (existing) {
        if (!normalizeToken_(existing.viewToken)) {
          var reservedLink = buildReservedTokenMap_(
            masterSh,
            masterSh.getLastRow(),
            CONFIG.MASTER_COL.STUDENT_ID,
            CONFIG.MASTER_COL.VIEW_TOKEN
          );
          masterSh
            .getRange(existing.row, CONFIG.MASTER_COL.VIEW_TOKEN)
            .setValue(generateUniqueToken_(reservedLink));
        }
        markEnrollmentRowDone_(sheet, row, existing.studentId, true);
        syncedId = existing.studentId;
        Logger.log(
          '新規入会: 既存マスタに紐づけ ' + name + ' (' + existing.studentId + ')'
        );
        return true;
      }

      var newId = generateNextStudentId_();
      var enrollMonthStr = startYear + '/' + startMonth;
      var reserved = buildReservedTokenMap_(
        masterSh,
        masterSh.getLastRow(),
        CONFIG.MASTER_COL.STUDENT_ID,
        CONFIG.MASTER_COL.VIEW_TOKEN
      );
      var newToken = generateUniqueToken_(reserved);

      // 列順: studentId / 氏名 / コース / レギュラー曜日 / 初期残振替 / viewToken / token無効 / メモ / 学年 / 入会月
      masterSh.appendRow([newId, name, course, days, 0, newToken, '', note, grade, enrollMonthStr]);

      markEnrollmentRowDone_(sheet, row, newId, false);
      syncedId = newId;
      Logger.log('新規入会処理完了: ' + name + ' (' + newId + ') 入会月: ' + enrollMonthStr);
      return true;

    } catch (err) {
      sheet.getRange(row, NE_COL.CONFIRM).setValue(false);
      sheet.getRange(row, NE_COL.STATUS)
        .setValue(NE_STATUS_ERROR + ': ' + err.message)
        .setBackground('#fce8e6')
        .setFontColor('#a61c00');
      Logger.log('新規入会処理エラー (行' + row + '): ' + err.message);
      return false;
    }
  } finally {
    lock.releaseLock();
    if (syncedId) {
      try {
        ensureUrlListEntryForStudent_(syncedId);
      } catch (urlErr) {
        Logger.log('新規入会後のURLリスト追加: ' + urlErr);
      }
    }
  }
}

/**
 * 入会日の文字列 / Date を解析して Date オブジェクトを返す
 * @param {*} raw
 * @returns {Date|null}
 */
function parseStartDate_(raw) {
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    return raw;
  }
  var s = String(raw || '').trim()
    .replace(/年/g, '/').replace(/月/g, '/').replace(/日/g, '');
  // YYYY/M/D or YYYY-M-D
  var m = s.match(/^(\d{4})[\/\-](\d{1,2})(?:[\/\-](\d{1,2}))?$/);
  if (!m) return null;
  var y = parseInt(m[1], 10);
  var mo = parseInt(m[2], 10);
  var d  = parseInt(m[3] || '1', 10);
  var dt = new Date(y, mo - 1, d);
  return isNaN(dt.getTime()) || dt.getFullYear() !== y || dt.getMonth() + 1 !== mo || dt.getDate() !== d ? null : dt;
}

// =============================================
// 未処理行の一括処理（メニュー実行用）
// =============================================

/**
 * 新規入会受付シートの未処理行をすべて処理する
 */
// Retry explicit confirmations when an edit trigger was missed or a lock was busy.
function processConfirmedEnrollmentRows_() {
  var sh = getSpreadsheet_().getSheetByName(NEW_ENROLLMENT_SHEET_NAME);
  if (!sh || sh.getLastRow() < NE_DATA_START_ROW || sh.getMaxColumns() < NE_COL.CONFIRM) return 0;
  if (String(sh.getRange(1, NE_COL.CONFIRM).getValue()) !== '登録・訂正確定') return 0;
  var checked = sh.getRange(NE_DATA_START_ROW, NE_COL.CONFIRM, sh.getLastRow() - NE_DATA_START_ROW + 1, 1).getValues();
  var count = 0;
  for (var i = 0; i < checked.length; i++) {
    if (checked[i][0] === true && processEnrollmentRow_(sh, NE_DATA_START_ROW + i)) count++;
  }
  return count;
}

function processAllPendingEnrollments_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(NEW_ENROLLMENT_SHEET_NAME);
  if (!sh || sh.getLastRow() < NE_DATA_START_ROW) {
    SpreadsheetApp.getUi().alert('処理対象の行がありません。\n「新規入会受付」シートを先に作成してください。');
    return;
  }

  var processed = 0;
  var skipped   = 0;

  for (var r = NE_DATA_START_ROW; r <= sh.getLastRow(); r++) {
    var status = String(sh.getRange(r, NE_COL.STATUS).getValue() || '').trim();
    var existingId = String(sh.getRange(r, NE_COL.STUDENT_ID).getValue() || '').trim();
    if (sh.getRange(r, NE_COL.CONFIRM).getValue() !== true) {
      skipped++;
      continue;
    }

    var name  = String(sh.getRange(r, NE_COL.NAME).getValue()         || '').trim();
    var days  = String(sh.getRange(r, NE_COL.REGULAR_DAYS).getValue() || '').trim();
    var date  = sh.getRange(r, NE_COL.START_DATE).getValue();
    if (!name || !days || !date) continue; // 必須未入力はスキップ

    if (processEnrollmentRow_(sh, r)) processed++;
  }

  if (processed > 0) {
    try {
      syncAttendanceBooksAfterMemberChange_();
    } catch (syncErr) {
      Logger.log('一括入会後の名簿同期: ' + syncErr);
    }
  }

  SpreadsheetApp.getUi().alert(
    processed +
      '件を処理しました。\n' +
      '（処理済みスキップ: ' +
      skipped +
      '件）\n\n' +
      (processed > 0 ? '名簿・集計へ反映し、未登録の生徒だけ URLリストへ追加しました。' : '')
  );
}

// =============================================
// 同名重複の掃除（番号は振り直さない）
// =============================================

/**
 * 生徒マスタの同名重複を整理する（メニュー用）
 * - 既存の studentId はキープ（連番振り直しなし）
 * - 同名が複数ある場合: viewToken あり優先 → なければ若い ID を残し、他行を削除
 * - 新規入会受付の生徒IDも残した ID に合わせる
 */
function cleanupDuplicateMasterNames_() {
  var ui = SpreadsheetApp.getUi();
  var confirm = ui.alert(
    '確認',
    '生徒マスタで同名の余剰行を削除します。\n' +
      '・studentId の振り直しはしません（既存番号を維持）\n' +
      '・残す行: viewToken がある行 → なければ若い ID\n' +
      '・新規入会受付の紐づけも更新します\n\n' +
      '続けますか？',
    ui.ButtonSet.YES_NO
  );
  if (confirm !== ui.Button.YES) return;

  var ss = getSpreadsheet_();
  var masterSh = ss.getSheetByName(CONFIG.SHEET.MASTER);
  if (!masterSh || masterSh.getLastRow() < 2) {
    ui.alert('生徒マスタが空です。');
    return;
  }

  var lastRow = masterSh.getLastRow();
  var width = Math.max(masterSh.getLastColumn(), CONFIG.MASTER_COL.VIEW_TOKEN);
  var data = masterSh.getRange(2, 1, lastRow - 1, width).getValues();

  // compactName → [{sheetRow, studentId, viewToken}]
  var groups = {};
  for (var i = 0; i < data.length; i++) {
    var sid = String(data[i][CONFIG.MASTER_COL.STUDENT_ID - 1] || '').trim();
    var nm = String(data[i][CONFIG.MASTER_COL.NAME - 1] || '').trim();
    if (!sid || !nm) continue;
    var key = compactNameForMatch_(nm);
    if (!key) continue;
    if (!groups[key]) groups[key] = [];
    groups[key].push({
      sheetRow: i + 2,
      studentId: sid,
      name: nm,
      viewToken: String(data[i][CONFIG.MASTER_COL.VIEW_TOKEN - 1] || '').trim()
    });
  }

  var keepByKey = {};
  var rowsToDelete = [];
  var report = [];

  Object.keys(groups).forEach(function(key) {
    var list = groups[key];
    if (list.length < 2) {
      keepByKey[key] = list[0];
      return;
    }
    list.sort(function(a, b) {
      var at = a.viewToken ? 1 : 0;
      var bt = b.viewToken ? 1 : 0;
      if (bt !== at) return bt - at;
      if (a.studentId < b.studentId) return -1;
      if (a.studentId > b.studentId) return 1;
      return 0;
    });
    var keep = list[0];
    keepByKey[key] = keep;
    var removedIds = [];
    for (var j = 1; j < list.length; j++) {
      rowsToDelete.push(list[j].sheetRow);
      removedIds.push(list[j].studentId);
    }
    report.push(
      keep.name + ': 残す ' + keep.studentId + ' / 削除 ' + removedIds.join(', ')
    );
  });

  // 下の行から削除（行番号ずれ防止）
  rowsToDelete.sort(function(a, b) { return b - a; });
  for (var d = 0; d < rowsToDelete.length; d++) {
    masterSh.deleteRow(rowsToDelete[d]);
  }

  // 新規入会受付の紐づけを残した ID に合わせる
  var neSh = ss.getSheetByName(NEW_ENROLLMENT_SHEET_NAME);
  var neFixed = 0;
  if (neSh && neSh.getLastRow() >= NE_DATA_START_ROW) {
    for (var r = NE_DATA_START_ROW; r <= neSh.getLastRow(); r++) {
      var neName = String(neSh.getRange(r, NE_COL.NAME).getValue() || '').trim();
      if (!neName) continue;
      var k = compactNameForMatch_(neName);
      var keep = keepByKey[k];
      if (!keep) continue;
      var curId = String(neSh.getRange(r, NE_COL.STUDENT_ID).getValue() || '').trim();
      if (curId !== keep.studentId) {
        markEnrollmentRowDone_(neSh, r, keep.studentId, true);
        neFixed++;
      } else if (!isEnrollmentProcessedStatus_(String(neSh.getRange(r, NE_COL.STATUS).getValue() || ''))) {
        markEnrollmentRowDone_(neSh, r, keep.studentId, true);
        neFixed++;
      }
    }
  }

  try {
    refreshNameDropdown_();
  } catch (e1) {
    Logger.log('プルダウン更新: ' + e1);
  }
  try {
    syncAttendanceBooksAfterMemberChange_();
  } catch (e2) {
    Logger.log('集計・名簿同期: ' + e2);
  }

  ui.alert(
    '同名重複の整理が完了しました。\n\n' +
      (report.length ? report.join('\n') + '\n\n' : '削除対象の同名はありませんでした。\n\n') +
      '削除行数: ' +
      rowsToDelete.length +
      '\n新規入会受付の更新: ' +
      neFixed +
      ' 行\n\n※ studentId の振り直しはしていません。'
  );
}
