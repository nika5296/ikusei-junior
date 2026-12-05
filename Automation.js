/**
 * 自動化トリガー
 *
 * installScheduledAutomationTriggers_ を1回実行すると次が登録されます:
 *   - フォーム送信時 → onFormSubmit（ログを1行に整理 → 集計 → 名簿）
 *   - 毎朝9時（東京）→ morningBatch9am_（足りない名簿の作成と、同じ更新）
 * 未入力メールは送らない。
 */

/** 一本化時に削除する既存トリガーのハンドラ名 */
var AUTOMATION_TRIGGER_HANDLERS = [
  'onFormSubmit',
  'onEditAuthorized_',
  'runPendingMemberSync_',
  'morningBatch9am_',
  'morningBatch8am_',
  'dailyAttendanceAlert_',
  'recomputeSummary_',
  'autoCreateNextMonths',
  'rosterDailyUpdate_'
];

/**
 * 推奨: 自動化用トリガーを一式で登録し直す（既存の上記ハンドラは削除してから再作成）
 */
function listAutomationTriggers_() {
  return ScriptApp.getProjectTriggers().map(function(t) {
    return {
      handler: t.getHandlerFunction(),
      eventType: String(t.getEventType())
    };
  });
}

/**
 * 画面なしでトリガーを揃える。同じハンドラは消してから1つだけ作る。
 * フォーム送信、毎朝9時、メンバー編集時のURL補完。未入力メールは登録しない。
 */
function installScheduledAutomationTriggersHeadless_() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    var handler = existing[i].getHandlerFunction();
    if (AUTOMATION_TRIGGER_HANDLERS.indexOf(handler) >= 0 || handler === 'onEditAuthorized_') {
      ScriptApp.deleteTrigger(existing[i]);
    }
  }

  ScriptApp.newTrigger('morningBatch9am_')
    .timeBased()
    .atHour(9)
    .everyDays(1)
    .inTimezone(CONFIG.TIMEZONE)
    .create();

  var ssId = getSpreadsheet_().getId();
  ScriptApp.newTrigger('onFormSubmit')
    .forSpreadsheet(ssId)
    .onFormSubmit()
    .create();

  ScriptApp.newTrigger('onEditAuthorized_')
    .forSpreadsheet(ssId)
    .onEdit()
    .create();

  ScriptApp.newTrigger('runPendingMemberSync_')
    .timeBased()
    .everyMinutes(5)
    .create();

  return listAutomationTriggers_();
}

function installScheduledAutomationTriggers_() {
  var listed = installScheduledAutomationTriggersHeadless_();
  try {
    SpreadsheetApp.getUi().alert(
      '自動化トリガーを登録しました（' +
        CONFIG.TIMEZONE +
        '）。\n\n' +
        '【フォーム送信のたび】\n' +
        'その月の名簿と振替残を更新します。\n\n' +
        '【毎朝9時】\n' +
        '今月・来月・再来月の名簿が無ければ作成し、全体を更新します。\n' +
        '未入力メールは送りません。\n\n' +
        '【メンバー変更予定・新規入会】\n' +
        '編集を検知し、5分ごとに名簿と振替残を同期します。'
    );
  } catch (uiErr) {
    Logger.log(uiErr);
  }
  return listed;
}

/**
 * 読み取り専用。生徒ID・初期残・振替残と、登録中のトリガーを返す。
 * トークンとURLは返さない。
 */
function exportOpsSnapshot_() {
  var summarySh = getSpreadsheet_().getSheetByName(CONFIG.SHEET.SUMMARY);
  var summaryValues = summarySh ? summarySh.getDataRange().getValues() : [];
  var summary = [];
  for (var i = 1; i < summaryValues.length; i++) {
    var id = String(summaryValues[i][CONFIG.SUMMARY_COL.STUDENT_ID - 1] || '').trim();
    if (!id) continue;
    summary.push({
      id: id,
      gen: Number(summaryValues[i][CONFIG.SUMMARY_COL.GENERATED - 1]) || 0,
      use: Number(summaryValues[i][CONFIG.SUMMARY_COL.CONSUMED - 1]) || 0,
      rem: Number(summaryValues[i][CONFIG.SUMMARY_COL.REMAINING - 1]) || 0,
      adj: Number(summaryValues[i][CONFIG.SUMMARY_COL.SIBLING_ADJUSTED - 1]) || 0
    });
  }
  var master = loadMasterRecords_();
  return {
    triggers: listAutomationTriggers_(),
    students: master.map(function(m) {
      return {
        id: m.studentId,
        opening: m.openingBalance,
        tokenLength: String(m.viewToken || '').length
      };
    }),
    summary: summary
  };
}

/**
 * 毎朝9時・時間主導トリガーから実行
 */
function morningBatch9am_() {
  if (processConfirmedEnrollmentRows_()) scheduleAttendanceSyncAfterMemberEdit_();
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(120000);
    ensureRosterSheetsExist_();
    backfillUnprocessedFormRowsCore_();
    refreshAttendanceCore_();
    recordEnrollmentAudit_();
  } catch (err) {
    Logger.log('morningBatch9am_: ' + err);
    try {
      logErrorToSheet_('朝バッチ9時', String(err));
    } catch (e2) {}
  } finally {
    lock.releaseLock();
  }
}

/** 旧8時トリガーが残っていても、9時と同じ更新だけ行う */
function morningBatch8am_() {
  morningBatch9am_();
}

/**
 * 生徒マスタ／変更予定／新規入会の反映後に、今月〜再来月の名簿と振替残を揃える
 */
function syncAttendanceBooksAfterMemberChange_() {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
    ensureRosterSheetsExist_();
    backfillUnprocessedFormRowsCore_();
    refreshAttendanceCore_();
  } finally {
    lock.releaseLock();
  }
}

/**
 * ログを1行に整理し、振替残を再計算し、名簿へ描く。
 * 呼び出し側がすでにロックを持っているとき用。
 */
function refreshAttendanceCore_(opt) {
  compactAttendanceLog_();
  recomputeSummaryCore_();
  updateFromLog(opt || null);
}

/** メニュー・操作パネル用。ロックを取ってから更新する。 */
function refreshAttendance_() {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
    refreshAttendanceCore_();
  } finally {
    lock.releaseLock();
  }
}

/**
 * メンバー変更予定シートの編集に反応（連打時はスロットル）
 */
function scheduleAttendanceSyncAfterMemberEdit_() {
  PropertiesService.getScriptProperties().deleteProperty('MEMBER_SYNC_DIGEST_V2');
}

function memberSyncDigest_() {
  var ss = getSpreadsheet_();
  var master = ss.getSheetByName(CONFIG.SHEET.MASTER);
  var changes = ss.getSheetByName(CHANGES_SHEET_NAME);
  if (!master || !changes) throw new Error('同期に必要なシートがありません');
  var masterValues = master.getRange(1, 1, Math.max(1, master.getLastRow()), 10).getDisplayValues();
  var masterRows = [];
  for (var i = 0; i < masterValues.length; i++) {
    var r = masterValues[i];
    masterRows.push([r[0], r[1], r[2], r[3], r[4], r[8], r[9]]);
  }
  var changeRows = changes.getRange(1, 1, Math.max(1, changes.getLastRow()), 8).getDisplayValues();
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify([masterRows, changeRows])
  );
  return Utilities.base64EncodeWebSafe(digest);
}

/** メンバー変更があるときだけ、未処理フォームの取り込みと振替残・名簿の更新を行う。 */
function runPendingMemberSync_(force) {
  // Enrollment processing owns its own lock; run before taking the sync lock.
  if (processConfirmedEnrollmentRows_()) scheduleAttendanceSyncAfterMemberEdit_();
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) return 'locked';
  try {
    SpreadsheetApp.flush();
    var digest = memberSyncDigest_();
    recordEnrollmentAudit_();
    if (force !== true && props.getProperty('MEMBER_SYNC_DIGEST_V2') === digest) return 'unchanged';
    ensureRosterSheetsExist_();
    backfillUnprocessedFormRowsCore_();
    refreshAttendanceCore_();
    SpreadsheetApp.flush();
    props.setProperty('MEMBER_SYNC_DIGEST_V2', digest);
    props.setProperty('MEMBER_SYNC_LAST_SUCCESS', new Date().toISOString());
    props.deleteProperty('MEMBER_SYNC_LAST_ERROR');
    return 'synced';
  } catch (err) {
    props.setProperty('MEMBER_SYNC_LAST_ERROR', String(err).slice(0, 1000));
    Logger.log('メンバー同期: ' + err);
    throw err;
  } finally {
    lock.releaseLock();
  }
}
