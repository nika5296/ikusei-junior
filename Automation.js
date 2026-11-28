/**
 * 自動化トリガー・マスタ／変更シート編集後の名簿同期
 *
 * installScheduledAutomationTriggers_ を1回実行すると次が登録されます:
 *   - フォーム送信時 → onFormSubmit（ログ・集計シート・名簿・名簿集計列）
 *   - 毎朝9時（東京）→ morningBatch9am_（月末の翌月シート作成・ログ反映・集計・前日未入力メール）
 */

/** 一本化時に削除する既存トリガーのハンドラ名（手動で別用途に付けた同名は消えます） */
var AUTOMATION_TRIGGER_HANDLERS = [
  'onFormSubmit',
  'onEditInstalled_',
  'runPendingMemberSync_',
  'morningBatch9am_',
  'morningBatch8am_',
  'dailyAttendanceAlert_',
  'recomputeSummary_',
  'autoCreateNextMonths',
  'rosterDailyUpdate_'
];

/** Store a digest only after successful sync. Edits during a sync are detected next run. */
var MEMBER_SYNC_DIGEST_KEY = 'MEMBER_SYNC_DIGEST_V2';

/**
 * 推奨: 自動化用トリガーを一式で登録し直す（既存の上記ハンドラは削除してから再作成）
 */
function installScheduledAutomationTriggers_() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    var t = existing[i];
    if (AUTOMATION_TRIGGER_HANDLERS.indexOf(t.getHandlerFunction()) >= 0) {
      ScriptApp.deleteTrigger(t);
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

  ScriptApp.newTrigger('onEditInstalled_').forSpreadsheet(ssId).onEdit().create();
  ScriptApp.newTrigger('runPendingMemberSync_').timeBased().everyMinutes(5).create();
  scheduleAttendanceSyncAfterMemberEdit_();

  SpreadsheetApp.getUi().alert(
    '自動化トリガーを登録しました（' +
      CONFIG.TIMEZONE +
      '）。\n\n' +
      '【フォーム送信のたび】\n' +
      '出欠ログ → 集計シート（振替残など）→ 各月名簿へ反映 → 名簿の欠席・振替列も更新\n\n' +
      '【毎朝9時】\n' +
      '（期末のみ）翌月名簿シート作成 → ログを名簿へ → 集計更新 → 前日の名簿未入力があればメール（名簿で送らない場合のみフォーム未回答アラート）\n\n' +
      '【メンバー変更予定・新規入会】\n' +
      '入力変更を検知し、5分ごとに名簿を同期します（失敗時・連続入力時も再試行）。\n\n' +
      '※旧「毎朝7時・8時」トリガーは削除済みです。再登録が必要なら本メニューを再実行してください。'
  );
}

/**
 * 毎朝9時・時間主導トリガーから実行
 */
function morningBatch9am_() {
  runPendingMemberSync_();
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
    autoCreateNextMonths();
    ensureSheets_internal_({ rebuildLayout: false });
    updateFromLog();
    recomputeSummaryCore_();
    updateSummary();
    var rosterMailSent = checkMissing();
    if (!rosterMailSent) {
      dailyAttendanceAlert_();
    }
  } catch (err) {
    Logger.log('morningBatch9am_: ' + err);
    try {
      logErrorToSheet_('朝バッチ9時', String(err));
    } catch (e2) {}
  } finally {
    lock.releaseLock();
  }
}

/** @deprecated 旧8時トリガー互換（morningBatch9am_ へ委譲） */
function morningBatch8am_() {
  morningBatch9am_();
}

/**
 * 生徒マスタ／変更予定／新規入会の反映後に名簿・集計を揃える
 */
function syncAttendanceBooksAfterMemberChange_() {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
    ensureSheets_internal_({ rebuildLayout: false });
    updateFromLog();
    recomputeSummaryCore_();
    updateSummary();
  } finally {
    lock.releaseLock();
  }
}

/**
 * メンバー変更予定シートの編集に反応（連打時はスロットル）
 */
function scheduleAttendanceSyncAfterMemberEdit_() {
  PropertiesService.getScriptProperties().deleteProperty(MEMBER_SYNC_DIGEST_KEY);
}

function memberSyncDigest_() {
  var ss = getSpreadsheet_();
  var master = ss.getSheetByName(CONFIG.SHEET.MASTER);
  var changes = ss.getSheetByName(CHANGES_SHEET_NAME);
  if (!master || !changes) throw new Error('同期に必要なシートがありません');
  var masterRows = master.getRange(1, 1, Math.max(1, master.getLastRow()), 10).getDisplayValues()
    .map(function(r) { return [r[0], r[1], r[2], r[3], r[4], r[8], r[9]]; });
  var changeRows = changes.getRange(1, 1, Math.max(1, changes.getLastRow()), 8).getDisplayValues();
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, JSON.stringify([masterRows, changeRows])));
}

/** Poll input values even if an onEdit was missed or an edit came from an API. */
function runPendingMemberSync_() {
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) return;
  try {
    SpreadsheetApp.flush();
    var digest = memberSyncDigest_();
    if (props.getProperty(MEMBER_SYNC_DIGEST_KEY) === digest) return;
    ensureSheets_internal_({ rebuildLayout: false });
    updateFromLog();
    recomputeSummaryCore_();
    updateSummary();
    SpreadsheetApp.flush();
    props.setProperty(MEMBER_SYNC_DIGEST_KEY, digest);
    props.setProperty('MEMBER_SYNC_LAST_SUCCESS', new Date().toISOString());
    props.deleteProperty('MEMBER_SYNC_LAST_ERROR');
  } catch (err) {
    props.setProperty('MEMBER_SYNC_LAST_ERROR', String(err).slice(0, 1000));
    Logger.log('メンバー同期: ' + err);
    throw err;
  } finally {
    lock.releaseLock();
  }
}
