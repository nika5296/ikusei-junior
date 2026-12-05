/**
 * Googleフォーム回答 → 出欠ログ
 *
 * 同じ生徒・同じ実施日の行が複数あるときは、振替出席 > 出席 > 欠席 の強い方を1行残す。
 * 同じ強さなら、フォーム受信時刻が新しい行を残す。空欄の再送で出席を欠席に戻さないため。
 */

function attendanceDisplayPriority_(status) {
  var s = String(status || '').trim();
  if (s === CONFIG.STATUS.MAKEUP) return 3;
  if (s === CONFIG.STATUS.PRESENT) return 2;
  if (s === CONFIG.STATUS.ABSENT) return 1;
  return 0;
}

/** candidate を current の代わりに残すなら true。各要素は { status, tsMs } */
function logEntryShouldReplace_(candidate, current) {
  if (!current) return true;
  var nextPriority = attendanceDisplayPriority_(candidate.status);
  var prevPriority = attendanceDisplayPriority_(current.status);
  if (nextPriority !== prevPriority) return nextPriority > prevPriority;
  return (candidate.tsMs || 0) >= (current.tsMs || 0);
}

/**
 * フォームの1セルを出欠ログに書く内容。
 * 休会中の空欄・欠席は書かない（振替は発生しない）。出席した日だけ振替出席にする。
 * 在籍へ戻した月（復会）以降は、通常の出席・欠席に戻る。
 * @returns {null|{internal:string, display:string, eligible:boolean, consumed:boolean, note:string}}
 */
function formLogDecision_(enrollmentStatus, internal, isRegularWeekday) {
  var status = String(enrollmentStatus || '').trim();
  var kind = String(internal || '').trim();
  if (status === '休会') {
    if (kind !== 'PRESENT' && kind !== 'MAKEUP') return null;
    return {
      internal: 'MAKEUP',
      display: CONFIG.STATUS.MAKEUP,
      eligible: false,
      consumed: true,
      note: '休会中の振替出席'
    };
  }
  if (!kind) kind = 'ABSENT';
  if (kind === 'ABSENT') {
    return {
      internal: 'ABSENT',
      display: CONFIG.STATUS.ABSENT,
      eligible: !!isRegularWeekday,
      consumed: false,
      note: ''
    };
  }
  if (kind === 'MAKEUP') {
    return {
      internal: 'MAKEUP',
      display: CONFIG.STATUS.MAKEUP,
      eligible: false,
      consumed: true,
      note: ''
    };
  }
  return {
    internal: 'PRESENT',
    display: CONFIG.STATUS.PRESENT,
    eligible: false,
    consumed: false,
    note: ''
  };
}

/**
 * 出欠ログを「生徒 × 実施日」の1行に畳む。集計はこの1行だけを数える。
 * @returns {{before:number, after:number}}
 */
function compactAttendanceLog_() {
  var logSh = getSpreadsheet_().getSheetByName(CONFIG.SHEET.ATTENDANCE_LOG);
  if (!logSh || logSh.getLastRow() < 2) return { before: 0, after: 0 };

  var lastRow = logSh.getLastRow();
  var lastCol = Math.max(logSh.getLastColumn(), CONFIG.LOG_COL.NOTE);
  var values = logSh.getRange(2, 1, lastRow - 1, lastCol).getValues();
  var lc = CONFIG.LOG_COL;
  var best = {};
  var order = [];

  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var sid = String(row[lc.STUDENT_ID - 1] || '').trim();
    var dateVal = row[lc.LESSON_DATE - 1];
    if (!sid || dateVal === '' || dateVal === null) continue;
    var d = toDateOnly_(dateVal);
    if (!d) continue;
    var dateKey = Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM-dd');
    var key = sid + '|' + dateKey;
    var ts = row[lc.FORM_TIMESTAMP - 1];
    var entry = {
      row: row,
      status: String(row[lc.STATUS - 1] || '').trim(),
      tsMs: ts instanceof Date ? ts.getTime() : 0
    };
    if (!best[key]) {
      best[key] = entry;
      order.push(key);
    } else if (logEntryShouldReplace_(entry, best[key])) {
      best[key] = entry;
    }
  }

  var kept = [];
  for (var k = 0; k < order.length; k++) kept.push(best[order[k]].row);
  if (kept.length === values.length) return { before: values.length, after: kept.length };

  logSh.getRange(2, 1, lastRow - 1, lastCol).clearContent();
  if (kept.length) {
    var padded = kept.map(function(src) {
      var copy = src.slice(0, lastCol);
      while (copy.length < lastCol) copy.push('');
      return copy;
    });
    logSh.getRange(2, 1, padded.length, lastCol).setValues(padded);
  }
  Logger.log('出欠ログを1行に整理: ' + values.length + ' → ' + kept.length);
  return { before: values.length, after: kept.length };
}

/**
 * フォーム送信時（インストール型トリガー必須）
 * ※エディタの「実行」では e が無いので失敗します。テストは reprocessLastFormRow_ を使う。
 */
function onFormSubmit(e) {
  if (!e || !e.range) {
    throw new Error(
      'onFormSubmit は「フォームが送信されたとき」にだけ動きます。エディタから直接実行しないでください。\n' +
        '・動作確認：メニュー「育成出欠V1 → 管理・保守 → フォーム回答の最終行を再処理」\n' +
        '・またはフォームからテスト送信し、トリガーが登録されていることを確認してください。'
    );
  }
  var sheet = e.range.getSheet();
  var row = e.range.getRow();
  // 名簿の全月更新でロックが数十秒残る。連続送信だと 30 秒待ちでは落ちる（2026-11-02 の欠落）。
  var attempts = 3;
  var waitMs = 90000;
  var lastErr = null;
  for (var attempt = 1; attempt <= attempts; attempt++) {
    var lock = LockService.getScriptLock();
    var locked = false;
    try {
      lock.waitLock(waitMs);
      locked = true;
      processFormRow_(sheet, row);
      return;
    } catch (err) {
      lastErr = err;
      var msg = String(err);
      var isLock = msg.indexOf('ロック') >= 0 || msg.indexOf('Lock') >= 0 || msg.indexOf('lock') >= 0;
      logErrorToSheet_(
        'フォーム処理',
        '行' + row + (isLock ? ' ロック待ち ' + attempt + '/' + attempts + ' ' : ' ') + msg
      );
      if (!isLock || attempt === attempts) throw err;
    } finally {
      if (locked) {
        try { lock.releaseLock(); } catch (releaseErr) {}
      }
    }
    Utilities.sleep(3000);
  }
  throw lastErr;
}

/**
 * 出欠ログに残っていないフォーム回答行だけを取り込む。
 * 連続送信でロックが切れた行（例: 2026-11-02）を、翌朝バッチとメニューから救済する。
 * 全行の作り直しはしない。
 */
function backfillUnprocessedFormRows_() {
  var lock = LockService.getScriptLock();
  var locked = false;
  var result = { processed: [], errors: [] };
  try {
    lock.waitLock(120000);
    locked = true;
    result = backfillUnprocessedFormRowsCore_();
    if (result.processed.length) refreshAttendanceCore_();
  } finally {
    if (locked) lock.releaseLock();
  }
  var msg = result.processed.length
    ? '未処理だったフォーム回答を取り込みました。行: ' + result.processed.join(', ')
    : '未処理のフォーム回答はありません。';
  if (result.errors.length) msg += '\n\n失敗:\n' + result.errors.join('\n');
  try {
    SpreadsheetApp.getUi().alert(msg);
  } catch (e) {
    Logger.log(msg);
  }
  return msg;
}

function backfillUnprocessedFormRowsCore_() {
  var sh = getFormAnswersSheet_();
  var result = { processed: [], errors: [] };
  if (!sh || sh.getLastRow() < 2) return result;

  var logSh = getSpreadsheet_().getSheetByName(CONFIG.SHEET.ATTENDANCE_LOG);
  var seen = {};
  var positive = {};
  if (logSh && logSh.getLastRow() >= 2) {
    var lc = CONFIG.LOG_COL;
    var src = logSh.getRange(2, 1, logSh.getLastRow() - 1, lc.SOURCE_FORM_ROW).getValues();
    for (var i = 0; i < src.length; i++) {
      var n = Number(src[i][lc.SOURCE_FORM_ROW - 1]);
      if (n) seen[n] = true;
      var d = toDateOnly_(src[i][lc.LESSON_DATE - 1]);
      var st = String(src[i][lc.STATUS - 1] || '').trim();
      if (d && (st === CONFIG.STATUS.PRESENT || st === CONFIG.STATUS.MAKEUP)) {
        positive[String(src[i][lc.STUDENT_ID - 1]).trim() + '|' + formatDateIso_(d)] = true;
      }
    }
  }

  var statusCache = {};
  var form = sh.getDataRange().getValues();
  var headerMap = buildFormHeaderToIndex_(form[0]);
  var dateCol = findStudentColumnInFormHeaders_(headerMap, getSetting_(CONFIG.SETTINGS_KEYS.FORM_HEADER_LESSON_DATE, '実施日'));
  var monthCache = {};
  for (var row = 2; row <= form.length; row++) {
    var values = form[row - 1];
    if (values[0] === '' || values[0] === null) continue;
    try {
      var only = null;
      var d = toDateOnly_(values[dateCol]);
      if (seen[row]) {
        if (!d) continue;
        var ym = d.getFullYear() + '/' + (d.getMonth() + 1);
        if (!monthCache[ym]) monthCache[ym] = getStudentsForMonth_(d.getFullYear(), d.getMonth() + 1).concat(getWithdrawnStudentsForMonth_(d.getFullYear(), d.getMonth() + 1));
        only = missingExplicitAttendanceIds_(values, headerMap, monthCache[ym], formatDateIso_(d), positive);
        if (!Object.keys(only).length) continue;
      }
      processFormRow_(sh, row, true, statusCache, only);
      if (only && d) Object.keys(only).forEach(function(id) { positive[id + '|' + formatDateIso_(d)] = true; });
      result.processed.push(row);
    } catch (e) {
      result.errors.push('行' + row + ': ' + e.message);
      logErrorToSheet_('フォーム未処理の取り込み', '行' + row + ': ' + e.message);
    }
  }
  return result;
}

function reprocessLastFormRow_() {
  var sh = getFormAnswersSheet_();
  if (!sh) {
    SpreadsheetApp.getUi().alert('フォーム回答シートがありません（「フォーム回答」または「フォームの回答」）。');
    return;
  }
  var last = sh.getLastRow();
  if (last < 2) {
    SpreadsheetApp.getUi().alert('処理する回答がありません。\nフォームから回答が送信されると自動的に処理されます。');
    return;
  }
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
    processFormRow_(sh, last);
  } finally {
    lock.releaseLock();
  }
  SpreadsheetApp.getUi().alert('最終行を再処理しました。');
}

/**
 * フォーム回答の全行を再処理（出欠ログをクリアしてから再計算）
 * 過去のフォーム回答をまとめて取り込むときに使用
 */
function reprocessAllFormRows_() {
  var ui = SpreadsheetApp.getUi();
  var confirm = ui.alert(
    '確認',
    '出欠ログを一度クリアして、フォーム回答の全行を再処理します。\nよろしいですか？',
    ui.ButtonSet.YES_NO
  );
  if (confirm !== ui.Button.YES) return;

  var sh = getFormAnswersSheet_();
  if (!sh) {
    ui.alert('フォーム回答シートがありません（「フォーム回答」または「フォームの回答」）。');
    return;
  }
  var last = sh.getLastRow();
  if (last < 2) {
    ui.alert('処理する回答がありません。\nフォームから回答が送信されると自動的に処理されます。');
    return;
  }

  var ss = getSpreadsheet_();
  var logSh = ss.getSheetByName(CONFIG.SHEET.ATTENDANCE_LOG);
  if (logSh && logSh.getLastRow() > 1) {
    logSh.getRange(2, 1, logSh.getLastRow() - 1, logSh.getLastColumn()).clearContent();
  }

  // 同一日に複数回フォームが送信された場合に備え、
  // "studentId|dateStr" → 記録済み最良ステータス のキャッシュを全行で共有する
  // 優先度: 振替出席 > 出席 > 欠席
  var statusCache = {};

  var errors = [];
  for (var row = 2; row <= last; row++) {
    try {
      processFormRow_(sh, row, true, statusCache);
    } catch (e) {
      errors.push('行' + row + ': ' + e.message);
    }
  }

  refreshAttendance_();

  if (errors.length > 0) {
    ui.alert('一部の行でエラーが発生しました:\n\n' + errors.join('\n'));
  } else {
    ui.alert('全 ' + (last - 1) + ' 行の再処理が完了しました。名簿も更新しました。');
  }
}

/**
 * 1行分をパースして出欠ログへ追記し、集計更新
 * @param {Sheet}   sheet          フォーム回答シート
 * @param {number}  row            処理対象行番号
 * @param {boolean} skipRecompute  true のとき集計再計算をスキップ（一括処理用）
 * @param {Object}  statusCache    同一日複数回送信の重複防止キャッシュ
 *                                 キー: "studentId|yyyy-MM-dd"  値: 'PRESENT'|'ABSENT'|'MAKEUP'
 *                                 未指定時は都度ログを参照して重複チェック
 */
// Reconcile explicit attendance only for partially processed historical submissions.
// Never synthesize past absences just because a student was added later.
function missingExplicitAttendanceIds_(values, headerMap, students, dateIso, positive) {
  var missing = {};
  students.forEach(function(st) {
    var col = findStudentColumnInFormHeaders_(headerMap, st.name);
    if (col === undefined) return;
    var status = toInternalStatus_(values[col]);
    if ((status === 'PRESENT' || status === 'MAKEUP') && !positive[st.studentId + '|' + dateIso]) missing[st.studentId] = true;
  });
  return missing;
}

function processFormRow_(sheet, row, skipRecompute, statusCache, onlyStudentIds) {
  if (!isFormAnswersSheetName_(sheet.getName())) return;

  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var rowValues = sheet.getRange(row, 1, 1, sheet.getLastColumn()).getValues()[0];

  var headerToIndex = buildFormHeaderToIndex_(headers);

  var lessonHeader = getSetting_(CONFIG.SETTINGS_KEYS.FORM_HEADER_LESSON_DATE, '実施日');
  var weekdayHeader = getSetting_(CONFIG.SETTINGS_KEYS.FORM_HEADER_CLASS_WEEKDAY, '所属曜日');

  var lessonCol = findStudentColumnInFormHeaders_(headerToIndex, lessonHeader);
  var weekdayCol = findStudentColumnInFormHeaders_(headerToIndex, weekdayHeader);
  var deriveWeekday = settingIsTrue_(CONFIG.SETTINGS_KEYS.FORM_DERIVE_WEEKDAY_FROM_LESSON_DATE, true);

  if (lessonCol === undefined) {
    throw new Error(
      'フォームの実施日列が見つかりません。設定の「フォーム_実施日列名」（例: 今日の日付）と、回答シート1行目を一致させてください。行: ' + row
    );
  }
  if (weekdayCol === undefined && !deriveWeekday) {
    throw new Error(
      'フォームの所属曜日列が見つかりません。列を追加するか、設定で「フォーム_所属曜日なしは実施日から」を TRUE にしてください。行: ' + row
    );
  }

  var lessonRaw = rowValues[lessonCol];
  var lessonDate = toDateOnly_(lessonRaw);
  if (!lessonDate && lessonRaw != null && lessonRaw !== '') {
    var tryD = lessonRaw instanceof Date ? lessonRaw : new Date(lessonRaw);
    if (!isNaN(tryD.getTime())) lessonDate = toDateOnly_(tryD);
  }
  if (!lessonDate) {
    throw new Error('実施日が読み取れません。行: ' + row);
  }

  var classWeekday;
  if (weekdayCol !== undefined) {
    classWeekday = normalizeWeekdayLabel_(rowValues[weekdayCol]);
  } else {
    classWeekday = weekdayOfDate_(lessonDate);
  }
  if (!classWeekday) {
    throw new Error('所属曜日が取れません。実施日を確認するか、フォームに所属曜日列を追加してください。行: ' + row);
  }

  var rawTs = rowValues[0];
  var formTs;
  if (rawTs instanceof Date && !isNaN(rawTs.getTime())) {
    formTs = rawTs;
  } else if (typeof rawTs === 'number' && rawTs > 1) {
    // Sheetsの日付シリアル値（1900-01-00 起点）→ JSのDateに変換
    formTs = new Date(Math.round((rawTs - 25569) * 86400000));
  } else if (rawTs) {
    try {
      // "yyyy/MM/dd HH:mm:ss" 形式の文字列をJSTとして解析
      formTs = Utilities.parseDate(String(rawTs), CONFIG.TIMEZONE, 'yyyy/MM/dd HH:mm:ss');
    } catch (e) {
      formTs = new Date();
    }
  } else {
    formTs = new Date();
  }

  // 実施日の年月について、名簿と同じロジックで対象生徒を決める。
  // （マスタ直読みだと入会月前・変更予定未反映のため、未入会者が空白→欠席と誤計上される）
  // 退会者は名簿対象外。残振替消化の特例は③で「明示出席のみ」処理する。
  var lessonYear = lessonDate.getFullYear();
  var lessonMonth = lessonDate.getMonth() + 1;
  var activeStudents = getStudentsForMonth_(lessonYear, lessonMonth);
  var withdrawnStudents = getWithdrawnStudentsForMonth_(lessonYear, lessonMonth);
  var targets = findStudentsForClassWeekday_(activeStudents, classWeekday);

  var logSh = getSpreadsheet_().getSheetByName(CONFIG.SHEET.ATTENDANCE_LOG);
  var newRows = [];
  var priorFormIds = {};
  if (logSh && logSh.getLastRow() > 1) {
    var prior = logSh.getRange(2, 1, logSh.getLastRow() - 1, CONFIG.LOG_COL.SOURCE_FORM_ROW).getValues();
    for (var p = 0; p < prior.length; p++) {
      if (String(prior[p][CONFIG.LOG_COL.SOURCE_FORM_ROW - 1]) === String(row)) {
        priorFormIds[String(prior[p][CONFIG.LOG_COL.STUDENT_ID - 1])] = true;
      }
    }
  }

  // ステータス優先度（数値が高いほど優先）
  var STATUS_PRIORITY = { 'MAKEUP': 3, 'PRESENT': 2, 'ABSENT': 1 };

  // キャッシュのヘルパー: 同日同生徒の既存ステータスを取得
  var dateStr = Utilities.formatDate(lessonDate, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  function getCachedStatus(studentId) {
    var key = studentId + '|' + dateStr;
    if (statusCache && statusCache[key]) return statusCache[key];
    // 未処理行の取り込みでは、既にログにある出席を空欄の欠席で潰さない
    return getExistingLogStatus_(logSh, studentId, lessonDate);
  }
  function updateCache(studentId, internal) {
    if (!statusCache) return;
    var key = studentId + '|' + dateStr;
    var prev = statusCache[key] || null;
    if (!prev || (STATUS_PRIORITY[internal] || 0) > (STATUS_PRIORITY[prev] || 0)) {
      statusCache[key] = internal;
    }
  }

  // ① レギュラー生徒の処理
  var processedIds = {};
  var missingFormColumns = [];
  for (var i = 0; i < targets.length; i++) {
    var st = targets[i];
    if (onlyStudentIds && !onlyStudentIds[st.studentId]) continue;
    var colIdx = findStudentColumnInFormHeaders_(headerToIndex, st.name);
    if (colIdx === undefined) {
      missingFormColumns.push(st.studentId + ' ' + st.name);
      continue;
    }
    processedIds[st.studentId] = true;
    if (priorFormIds[st.studentId] && !onlyStudentIds) continue;

    var rawStatus = rowValues[colIdx];
    var internal = toInternalStatus_(rawStatus);
    if (onlyStudentIds && internal !== 'PRESENT' && internal !== 'MAKEUP') continue;
    if (!internal) {
      var addedAt = PropertiesService.getScriptProperties().getProperty('FORM_ROW_ADDED_' + st.studentId);
      if (addedAt && formTs.getTime() < new Date(addedAt).getTime()) continue;
      internal = 'ABSENT';
    }

    // 同日に既にPRESENT/MAKEUPが記録済みなら ABSENT は書き込まない
    if (internal === 'ABSENT') {
      var cached = getCachedStatus(st.studentId);
      if (cached === 'PRESENT' || cached === 'MAKEUP') continue;
    }

    var decision = formLogDecision_(
      st.enrollmentStatus,
      internal,
      arrayContainsWeekday_(st.regularWeekdays, classWeekday)
    );
    if (!decision) continue;

    updateCache(st.studentId, decision.internal);
    newRows.push([
      uuid_(),
      st.studentId,
      st.name,
      lessonDate,
      classWeekday,
      decision.display,
      decision.eligible,
      decision.consumed,
      row,
      formTs,
      decision.note
    ]);
  }

  // ② 非レギュラー生徒で「出席」と入力されていた場合 → 振替出席として記録
  for (var j = 0; j < activeStudents.length; j++) {
    var mst = activeStudents[j];
    if (onlyStudentIds && !onlyStudentIds[mst.studentId]) continue;
    if (processedIds[mst.studentId] || (priorFormIds[mst.studentId] && !onlyStudentIds)) continue;

    var mColIdx = findStudentColumnInFormHeaders_(headerToIndex, mst.name);
    if (mColIdx === undefined) continue;

    var mRaw = rowValues[mColIdx];
    var mInternal = toInternalStatus_(mRaw);

    if (mInternal === 'PRESENT' || mInternal === 'MAKEUP') {
      // 既にMAKEUPが記録済みなら重複しない
      var mCached = getCachedStatus(mst.studentId);
      if (mCached === 'MAKEUP') continue;

      updateCache(mst.studentId, 'MAKEUP');
      newRows.push([
        uuid_(),
        mst.studentId,
        mst.name,
        lessonDate,
        classWeekday,
        CONFIG.STATUS.MAKEUP,
        false,
        true,
        row,
        formTs,
        '振替（非レギュラー日出席）'
      ]);
      processedIds[mst.studentId] = true;
    }
  }

  // ③ 退会者: 空欄・欠席は記録しない。明示の「出席／振替出席」のみ振替出席として記録（残振替消化の特例）
  for (var w = 0; w < withdrawnStudents.length; w++) {
    var wst = withdrawnStudents[w];
    if (onlyStudentIds && !onlyStudentIds[wst.studentId]) continue;
    if (processedIds[wst.studentId] || (priorFormIds[wst.studentId] && !onlyStudentIds)) continue;

    var wColIdx = findStudentColumnInFormHeaders_(headerToIndex, wst.name);
    if (wColIdx === undefined) continue;

    var wRaw = rowValues[wColIdx];
    var wInternal = toInternalStatus_(wRaw);
    if (wInternal !== 'PRESENT' && wInternal !== 'MAKEUP') continue;

    var wCached = getCachedStatus(wst.studentId);
    if (wCached === 'MAKEUP') continue;

    updateCache(wst.studentId, 'MAKEUP');
    processedIds[wst.studentId] = true;
    newRows.push([
      uuid_(),
      wst.studentId,
      wst.name,
      lessonDate,
      classWeekday,
      CONFIG.STATUS.MAKEUP,
      false,
      true,
      row,
      formTs,
      '退会後の振替出席'
    ]);
  }

  // フォームに出欠が入っているのにマスタと照合できない列を検出（松川漏れなどの早期発見用）
  // 退会者の明示出席は③で処理するため、照合対象に含めて誤警告を防ぐ
  var matchStudents = activeStudents.concat(withdrawnStudents);
  var unmatchedFilled = findUnmatchedFilledStudentColumns_(headers, rowValues, headerToIndex, matchStudents);
  if (missingFormColumns.length > 0 || unmatchedFilled.length > 0) {
    var warnParts = [];
    if (missingFormColumns.length > 0) {
      warnParts.push(
        'レギュラー生徒なのにフォーム列が見つからない: ' + missingFormColumns.join(' / ')
      );
    }
    if (unmatchedFilled.length > 0) {
      warnParts.push(
        'フォームに出欠があるがマスタ氏名と不一致: ' + unmatchedFilled.join(' / ')
      );
    }
    logErrorToSheet_('氏名照合警告', '行' + row + ' ' + warnParts.join(' | '));
  }

  if (newRows.length === 0 && Object.keys(priorFormIds).length) {
    if (!skipRecompute) refreshAttendanceCore_({ year: lessonYear, month: lessonMonth });
    return;
  }
  if (newRows.length === 0) {
    throw new Error(
      '出欠ログに書き込める生徒がありません。該当曜日の生徒について、列見出しがマスタの「氏名」と一致するか確認してください（「生徒名 [氏名]」形式は可）。行: ' +
        row
    );
  }

  var startRow = logSh.getLastRow() + 1;
  logSh.getRange(startRow, 1, newRows.length, newRows[0].length).setValues(newRows);

  if (!skipRecompute) {
    refreshAttendanceCore_({ year: lessonYear, month: lessonMonth });
  }
}

/**
 * デバッグ用：スプレッドシート内の全シート名を表示
 */
function debugListSheetNames_() {
  var ss = getSpreadsheet_();
  var sheets = ss.getSheets();
  var names = sheets.map(function(s) {
    var name = s.getName();
    var codes = [];
    for (var i = 0; i < name.length; i++) {
      codes.push(name.charCodeAt(i));
    }
    return '"' + name + '" [' + codes.join(',') + ']';
  });
  SpreadsheetApp.getUi().alert('シート一覧:\n\n' + names.join('\n'));
}

/**
 * デバッグ用：最終フォーム回答行について、マスタ氏名との列照合結果を表示
 */
function debugFormNameMatchLastRow_() {
  var sh = getFormAnswersSheet_();
  if (!sh) {
    SpreadsheetApp.getUi().alert('フォーム回答シートがありません。');
    return;
  }
  var last = sh.getLastRow();
  if (last < 2) {
    SpreadsheetApp.getUi().alert('フォーム回答がありません。');
    return;
  }
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var rowValues = sh.getRange(last, 1, 1, sh.getLastColumn()).getValues()[0];
  var headerToIndex = buildFormHeaderToIndex_(headers);

  var lessonHeader = getSetting_(CONFIG.SETTINGS_KEYS.FORM_HEADER_LESSON_DATE, '実施日');
  var lessonCol = findStudentColumnInFormHeaders_(headerToIndex, lessonHeader);
  var lessonDate = lessonCol !== undefined ? toDateOnly_(rowValues[lessonCol]) : null;
  if (!lessonDate && lessonCol !== undefined) {
    var tryD = rowValues[lessonCol] instanceof Date ? rowValues[lessonCol] : new Date(rowValues[lessonCol]);
    if (!isNaN(tryD.getTime())) lessonDate = toDateOnly_(tryD);
  }
  if (!lessonDate) {
    SpreadsheetApp.getUi().alert('実施日が読めません（行 ' + last + '）。');
    return;
  }

  var classWeekday = weekdayOfDate_(lessonDate);
  var y = lessonDate.getFullYear();
  var m = lessonDate.getMonth() + 1;
  var activeStudents = getStudentsForMonth_(y, m);
  var withdrawnStudents = getWithdrawnStudentsForMonth_(y, m);
  var targets = findStudentsForClassWeekday_(activeStudents, classWeekday);

  var lines = [];
  lines.push('行: ' + last);
  lines.push('実施日: ' + Utilities.formatDate(lessonDate, CONFIG.TIMEZONE, 'yyyy-MM-dd') + '（' + classWeekday + '）');
  lines.push(
    '当月在籍等: ' +
      activeStudents.length +
      '名 / 当該曜日レギュラー: ' +
      targets.length +
      '名 / 退会（特例対象）: ' +
      withdrawnStudents.length +
      '名'
  );
  lines.push('');
  lines.push('【レギュラー照合】');
  for (var i = 0; i < targets.length; i++) {
    var st = targets[i];
    var col = findStudentColumnInFormHeaders_(headerToIndex, st.name);
    if (col === undefined) {
      lines.push('× ' + st.studentId + ' ' + st.name + ' → 列なし');
    } else {
      var raw = rowValues[col];
      lines.push('○ ' + st.studentId + ' ' + st.name + ' → [' + String(raw == null ? '' : raw).trim() + ']');
    }
  }

  if (withdrawnStudents.length > 0) {
    lines.push('');
    lines.push('【退会者・明示出席のみ振替】');
    for (var wi = 0; wi < withdrawnStudents.length; wi++) {
      var wst = withdrawnStudents[wi];
      var wcol = findStudentColumnInFormHeaders_(headerToIndex, wst.name);
      if (wcol === undefined) {
        lines.push('- ' + wst.studentId + ' ' + wst.name + ' → 列なし');
      } else {
        var wraw = rowValues[wcol];
        var wdisp = String(wraw == null ? '' : wraw).trim();
        var wint = toInternalStatus_(wraw);
        var note =
          wint === 'PRESENT' || wint === 'MAKEUP'
            ? ' → 振替出席として記録'
            : ' → 記録しない（空欄・欠席はカウントなし）';
        lines.push('- ' + wst.studentId + ' ' + wst.name + ' → [' + wdisp + ']' + note);
      }
    }
  }

  var matchStudents = activeStudents.concat(withdrawnStudents);
  var unmatchedFilled = findUnmatchedFilledStudentColumns_(headers, rowValues, headerToIndex, matchStudents);
  if (unmatchedFilled.length > 0) {
    lines.push('');
    lines.push('【フォームに出欠あり・マスタ不一致】');
    for (var u = 0; u < unmatchedFilled.length; u++) {
      lines.push('! ' + unmatchedFilled[u]);
    }
  }

  SpreadsheetApp.getUi().alert(lines.join('\n'));
}

/**
 * 指定生徒・日付の既存ログステータスを返す（ライブ処理時の重複防止用）
 * 戻り値: 'PRESENT' | 'ABSENT' | 'MAKEUP' | null
 */
function getExistingLogStatus_(logSh, studentId, lessonDate) {
  if (!logSh || logSh.getLastRow() < 2) return null;
  var numRows = logSh.getLastRow() - 1;
  var data = logSh.getRange(2, 1, numRows, CONFIG.LOG_COL.STATUS).getValues();
  var targetDateStr = Utilities.formatDate(lessonDate, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  var bestPriority = 0;
  var bestInternal = null;
  var PRIORITY = { '出席': 2, '欠席': 1, '振替出席': 3 };
  var INTERNAL = { '出席': 'PRESENT', '欠席': 'ABSENT', '振替出席': 'MAKEUP' };
  for (var i = 0; i < data.length; i++) {
    var sid = String(data[i][CONFIG.LOG_COL.STUDENT_ID - 1]);
    if (sid !== String(studentId)) continue;
    var d = data[i][CONFIG.LOG_COL.LESSON_DATE - 1];
    var dStr = d instanceof Date
      ? Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM-dd')
      : String(d).substring(0, 10);
    if (dStr !== targetDateStr) continue;
    var statusDisplay = String(data[i][CONFIG.LOG_COL.STATUS - 1]);
    var p = PRIORITY[statusDisplay] || 0;
    if (p > bestPriority) {
      bestPriority = p;
      bestInternal = INTERNAL[statusDisplay] || null;
    }
  }
  return bestInternal;
}

function logErrorToSheet_(kind, message) {
  try {
    var sh = getSpreadsheet_().getSheetByName(CONFIG.SHEET.NOTIFICATIONS);
    if (!sh) return;
    sh.appendRow([new Date(), kind, message, 'ERROR']);
  } catch (e) {
    console.error(e);
  }
}

/**
 * フォーム列に出欠が入っているのに、当月マスタのどの氏名とも照合できない列を列挙する
 */
function findUnmatchedFilledStudentColumns_(headers, rowValues, headerToIndex, activeStudents) {
  var coveredCols = {};
  for (var i = 0; i < activeStudents.length; i++) {
    var col = findStudentColumnInFormHeaders_(headerToIndex, activeStudents[i].name);
    if (col !== undefined) coveredCols[col] = true;
  }
  var unmatched = [];
  for (var c = 0; c < headers.length; c++) {
    if (coveredCols[c]) continue;
    var inner = extractNameFromFormHeader_(headers[c]);
    // 「生徒名 […]」形式だけを対象（実施日などの通常列は無視）
    var rawHeader = String(headers[c] == null ? '' : headers[c]).trim();
    if (!/^生徒名\s*[\[［]/.test(rawHeader)) continue;
    var rawStatus = rowValues[c];
    if (!toInternalStatus_(rawStatus)) continue;
    unmatched.push(inner + '=' + String(rawStatus).trim());
  }
  return unmatched;
}

/**
 * マスタ氏名の照合。完全一致 → 空白無視 → 部分一致（1件だけなら採用）
 */
function findMasterStudentByName_(master, studentName) {
  var want = compactNameForMatch_(studentName);
  var i;
  for (i = 0; i < master.length; i++) {
    if (compactNameForMatch_(master[i].name) === want) return master[i];
  }
  var needle = want;
  var hits = [];
  for (i = 0; i < master.length; i++) {
    var compact = compactNameForMatch_(master[i].name);
    if (compact.indexOf(needle) >= 0 || needle.indexOf(compact) >= 0) {
      hits.push(master[i]);
    }
  }
  if (hits.length === 1) return hits[0];
  return null;
}

/**
 * フォーム送信漏れの欠席を、指定生徒・日付で出欠ログに足す。
 * レギュラー日なら振替発生。同日に既にログがあればスキップ。
 * 対応するフォーム回答行があれば空欄へ「欠席」を書く。
 *
 * @param {string} studentName
 * @param {string[]} dateIsoList yyyy-MM-dd
 * @param {string=} note
 * @returns {string}
 */
function recordManualAbsences_(studentName, dateIsoList, note) {
  var lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    return recordManualAbsencesCore_(studentName, dateIsoList, note);
  } finally {
    lock.releaseLock();
  }
}

function recordManualAbsencesCore_(studentName, dateIsoList, note) {
  var ss = getSpreadsheet_();
  var master = loadMasterRecords_();
  var st = findMasterStudentByName_(master, studentName);
  if (!st) {
    throw new Error('生徒マスタに見つかりません: ' + studentName);
  }

  var logSh = ss.getSheetByName(CONFIG.SHEET.ATTENDANCE_LOG);
  if (!logSh) throw new Error('出欠ログがありません。');

  var formSh = getFormAnswersSheet_();
  var lessonHeader = getSetting_(CONFIG.SETTINGS_KEYS.FORM_HEADER_LESSON_DATE, '実施日');
  var formHeaders = null;
  var headerToIndex = null;
  var formData = null;
  var lessonCol = undefined;
  var studentFormCol = undefined;
  if (formSh && formSh.getLastRow() >= 1) {
    formHeaders = formSh.getRange(1, 1, 1, formSh.getLastColumn()).getValues()[0];
    headerToIndex = buildFormHeaderToIndex_(formHeaders);
    lessonCol = findStudentColumnInFormHeaders_(headerToIndex, lessonHeader);
    studentFormCol = findStudentColumnInFormHeaders_(headerToIndex, st.name);
    if (formSh.getLastRow() >= 2) {
      formData = formSh.getRange(2, 1, formSh.getLastRow() - 1, formSh.getLastColumn()).getValues();
    }
  }

  var lines = [];
  var newRows = [];
  var noteText = note || '手動欠席';
  var dates = dateIsoList || [];

  for (var d = 0; d < dates.length; d++) {
    var dateIso = String(dates[d] || '').trim();
    var lessonDate = toDateOnly_(dateIso);
    if (!lessonDate) {
      lines.push('× 日付が読めない: ' + dateIso);
      continue;
    }
    var classWeekday = weekdayOfDate_(lessonDate);
    var existing = getExistingLogStatus_(logSh, st.studentId, lessonDate);
    if (existing) {
      lines.push('- スキップ（既存ログあり）: ' + dateIso + ' / ' + existing);
      continue;
    }

    var formRowNumber = '';
    var formTs = new Date();
    if (formData && lessonCol !== undefined) {
      var targetIso = Utilities.formatDate(lessonDate, CONFIG.TIMEZONE, 'yyyy-MM-dd');
      for (var r = 0; r < formData.length; r++) {
        var iso = parseFormLessonDateToIso_(formData[r][lessonCol]);
        if (iso !== targetIso) continue;
        formRowNumber = r + 2;
        var rawTs = formData[r][0];
        if (rawTs instanceof Date && !isNaN(rawTs.getTime())) formTs = rawTs;
        if (studentFormCol !== undefined) {
          var cell = formSh.getRange(formRowNumber, studentFormCol + 1);
          var cur = String(cell.getValue() || '').trim();
          if (!cur) cell.setValue(CONFIG.STATUS.ABSENT);
        }
        break;
      }
    }

    var eligible = arrayContainsWeekday_(st.regularWeekdays, classWeekday);
    newRows.push([
      uuid_(),
      st.studentId,
      st.name,
      lessonDate,
      classWeekday,
      CONFIG.STATUS.ABSENT,
      eligible,
      false,
      formRowNumber,
      formTs,
      noteText
    ]);
    lines.push(
      '○ 欠席記録: ' + dateIso + '（' + classWeekday + '）振替発生=' + eligible +
        (formRowNumber ? ' フォーム行' + formRowNumber : '')
    );
  }

  if (newRows.length > 0) {
    var startRow = logSh.getLastRow() + 1;
    logSh.getRange(startRow, 1, newRows.length, newRows[0].length).setValues(newRows);
    refreshAttendanceCore_();
  }

  return [
    '生徒: ' + st.name + ' (' + st.studentId + ')',
    'レギュラー: ' + (st.regularWeekdays || []).join(','),
    ''
  ].concat(lines).join('\n');
}
