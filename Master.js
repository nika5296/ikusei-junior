/**
 * 生徒マスタ読み込み・トークン発行
 */

function loadMasterRecords_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(CONFIG.SHEET.MASTER);
  if (!sh) throw new Error('生徒マスタシートがありません。初期化を実行してください。');
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  var c = CONFIG.MASTER_COL;
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var id = String(row[c.STUDENT_ID - 1] || '').trim();
    if (!id || id === 'studentId') continue;
    var name = String(row[c.NAME - 1] || '').trim();
    var course = String(row[c.COURSE - 1] || '').trim();
    var reg = parseRegularWeekdays_(row[c.REGULAR_WEEKDAYS - 1]);
    var opening = Number(row[c.OPENING_BALANCE - 1]) || 0;
    var token = normalizeToken_(row[c.VIEW_TOKEN - 1]);
    var disabledBool = isTokenDisabledValue_(row[c.TOKEN_DISABLED - 1]);
    var grade = c.GRADE ? String(row[c.GRADE - 1] || '').trim() : '';
    var siblingField = '';
    if (c.SIBLINGS && row.length >= c.SIBLINGS) {
      siblingField = String(row[c.SIBLINGS - 1] == null ? '' : row[c.SIBLINGS - 1]).trim();
    }

    // 入会月: Google Sheets が "2026/5" を Date に自動変換する場合があるため
    // Date オブジェクトは直接年月を取り出し、文字列経由の変換を避ける
    var enrollMonth = '';
    if (c.ENROLL_MONTH) {
      var emRaw = row[c.ENROLL_MONTH - 1];
      if (emRaw instanceof Date && !isNaN(emRaw.getTime())) {
        enrollMonth = emRaw.getFullYear() + '/' + (emRaw.getMonth() + 1);
      } else if (emRaw) {
        enrollMonth = String(emRaw).trim();
      }
    }
    out.push({
      rowIndex: i + 1,
      studentId: id,
      name: name,
      course: course,
      regularWeekdays: reg,
      openingBalance: opening,
      viewToken: token,
      tokenDisabled: disabledBool,
      grade: grade,              // 学年（列9: 例 中1 / 中3）
      enrollMonth: enrollMonth,  // 入会月（列10: 例 2026/5）。空なら全月対象
      siblingField: siblingField // 兄弟の氏名（列11）。相互記載の人だけ融通
    });
  }
  return out;
}

function findStudentsForClassWeekday_(records, classWeekday) {
  var wd = normalizeWeekdayLabel_(classWeekday);
  var list = [];
  for (var i = 0; i < records.length; i++) {
    if (arrayContainsWeekday_(records[i].regularWeekdays, wd)) {
      list.push(records[i]);
    }
  }
  return list;
}

function findStudentByToken_(records, token) {
  if (!token) return null;
  var needle = normalizeToken_(token);
  if (!needle) return null;
  var matched = null;
  for (var i = 0; i < records.length; i++) {
    var candidate = normalizeToken_(records[i].viewToken);
    if (candidate === needle && !records[i].tokenDisabled) {
      if (matched) {
        // 同一token重複時は誤表示を避けるため無効扱い
        return null;
      }
      matched = records[i];
    }
  }
  return matched;
}

/**
 * 閲覧URLのキー。40桁トークン、または URLリストにある8文字コード。
 * 生徒ID（S026 など）では開かない。トークン無効の生徒は返さない。
 */
function findStudentByPublicKey_(records, raw) {
  var token = normalizeToken_(raw);
  if (token) return findStudentByToken_(records, token);

  var code = String(raw || '').trim().toLowerCase();
  if (!/^[a-z0-9]{8}$/.test(code)) return null;
  if (typeof lookupStudentIdByShortCode_ !== 'function') return null;
  var studentId = lookupStudentIdByShortCode_(code);
  if (!studentId) return null;
  var st = findStudentById_(records, studentId);
  if (!st || st.tokenDisabled) return null;
  return st;
}

function normalizeToken_(token) {
  var s = String(token || '').trim().toLowerCase();
  if (!s) return '';
  var n = CONFIG.TOKEN_LENGTH || 40;

  if (new RegExp('^[a-z0-9]{' + n + '}$').test(s)) return s;

  var fromParam = s.match(new RegExp('[?&]token=([a-z0-9]{' + n + '})'));
  if (fromParam) return fromParam[1];

  var compact = s.replace(/[^a-z0-9]/g, '');
  if (new RegExp('^[a-z0-9]{' + n + '}$').test(compact)) return compact;

  return '';
}

function isTokenDisabledValue_(value) {
  var s = String(value == null ? '' : value).trim().toLowerCase();
  return value === true || value === 1 || s === 'true' || s === '1' || s === 'yes' || s === 'はい';
}

function buildReservedTokenMap_(sh, lastRow, cId, cTok) {
  var reserved = {};
  for (var r = 2; r <= lastRow; r++) {
    var id = String(sh.getRange(r, cId).getValue() || '').trim();
    if (!id) continue;
    var t = normalizeToken_(sh.getRange(r, cTok).getValue());
    if (t) reserved[t] = true;
  }
  return reserved;
}

function generateUniqueToken_(usedMap) {
  while (true) {
    var t = normalizeToken_(generateToken_());
    if (t && !usedMap[t]) {
      usedMap[t] = true;
      return t;
    }
  }
}

/**
 * 生徒マスタの有効tokenを重複・空欄なしに補正する
 * @return {{regenerated: number, duplicated: number}} 変更件数
 */
function ensureUniqueActiveTokens_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(CONFIG.SHEET.MASTER);
  if (!sh) return { regenerated: 0, duplicated: 0 };

  var lastRow = sh.getLastRow();
  if (lastRow < 2) return { regenerated: 0, duplicated: 0 };

  var cId = CONFIG.MASTER_COL.STUDENT_ID;
  var cTok = CONFIG.MASTER_COL.VIEW_TOKEN;
  var cDisabled = CONFIG.MASTER_COL.TOKEN_DISABLED;
  var reserved = buildReservedTokenMap_(sh, lastRow, cId, cTok);
  var used = {};
  var regen = 0;
  var dup = 0;

  for (var r = 2; r <= lastRow; r++) {
    var id = String(sh.getRange(r, cId).getValue() || '').trim();
    if (!id) continue;

    var disabledCell = sh.getRange(r, cDisabled).getValue();
    var isDisabled = isTokenDisabledValue_(disabledCell);
    if (isDisabled) continue;

    var raw = sh.getRange(r, cTok).getValue();
    var token = normalizeToken_(raw);

    if (!token || used[token]) {
      if (token && used[token]) dup++;
      token = generateUniqueToken_(reserved);
      used[token] = true;
      sh.getRange(r, cTok).setValue(token);
      regen++;
    } else {
      used[token] = true;
      if (String(raw || '').trim() !== token) {
        sh.getRange(r, cTok).setValue(token);
      }
    }
  }
  return { regenerated: regen, duplicated: dup };
}

/** clasp / 手動で確定させた exec のベース URL（getUrl より優先。複製ブックで古い AKfy が返る問題の対策） */
var SCRIPT_PROP_CANONICAL_WEB_APP_EXEC_URL = 'CANONICAL_WEB_APP_EXEC_URL';

function normalizeWebAppExecUrl_(raw) {
  var u = String(raw == null ? '' : raw).trim().replace(/\/+\s*$/, '');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/?#]+\/exec$/i.test(u)) return '';
  return u;
}

function saveCanonicalWebAppExec_(normalizedUrl) {
  var u = normalizeWebAppExecUrl_(normalizedUrl);
  if (!u) throw new Error('無効な exec URL です');
  PropertiesService.getScriptProperties().setProperty(SCRIPT_PROP_CANONICAL_WEB_APP_EXEC_URL, u);
  try {
    setSettingValue_(CONFIG.SETTINGS_KEYS.WEBAPP_BASE_URL, u);
  } catch (e2) {}
}

/**
 * clasp deploy / PowerShell が表示した …/exec を貼り付けて登録（設定シート・スクリプトプロパティの両方）
 */
function registerCanonicalWebAppExecUrl_() {
  var ui = SpreadsheetApp.getUi();
  var hint = '';
  try {
    var g = normalizeWebAppExecUrl_(ScriptApp.getService().getUrl());
    if (g) {
      hint =
        '\n\n※ ScriptApp.getService().getUrl() の値（参考です。複製ブックでは誤った古いデプロイになることがあります）:\n' +
        g;
    }
  } catch (e) {}
  var resp = ui.prompt(
    '正しい Web アプリ exec URL の登録',
    'clasp-demo.ps1 -Deploy の出力にある …/exec の URL をそのまま貼ってください。' + hint,
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  var pasted = normalizeWebAppExecUrl_(resp.getResponseText());
  if (!pasted) {
    ui.alert('URL が無効です。\n例: https://script.google.com/macros/s/AKfyxxxxxxxx/exec');
    return;
  }
  saveCanonicalWebAppExec_(pasted);
  ui.alert(
    '登録しました（この値が URL 生成で最優先になります）。\n\n次に「URLリスト出力」または「ベースURL差し替え」を実行してください。\n\n' +
      pasted
  );
}

/**
 * URL生成に使う exec のベース（末尾 /exec、クエリなし）
 * 優先順: スクリプトプロパティ CANONICAL → 設定シート → getUrl（※ getUrl だけでは自動で設定シートを上書きしない）
 */
function resolveWebAppBaseUrl_() {
  var propUrl = normalizeWebAppExecUrl_(
    PropertiesService.getScriptProperties().getProperty(SCRIPT_PROP_CANONICAL_WEB_APP_EXEC_URL)
  );
  if (propUrl) return propUrl;

  var settingsUrl = normalizeWebAppExecUrl_(getSetting_(CONFIG.SETTINGS_KEYS.WEBAPP_BASE_URL, ''));
  if (settingsUrl) return settingsUrl;

  var deployed = '';
  try {
    deployed = normalizeWebAppExecUrl_(ScriptApp.getService().getUrl());
  } catch (e) {}

  return deployed || '';
}

/** 保護者ポータル（Next.js / Vercel）のオリジン。末尾スラッシュは除去 */
function resolveParentPortalBaseUrl_() {
  var u = String(getSetting_(CONFIG.SETTINGS_KEYS.PARENT_PORTAL_BASE_URL, '') || '').trim();
  if (!u) return '';
  return u.replace(/\/+$/, '');
}

/**
 * 保護者向け閲覧URL（保護者ポータルURL が設定されていればそちらを優先）
 */
function buildStudentPublicViewUrl_(token, parentPortalBase, webAppUrl) {
  if (parentPortalBase) {
    return parentPortalBase + '/student/' + encodeURIComponent(token);
  }
  if (webAppUrl) {
    return webAppUrl + '?token=' + token;
  }
  return '（デプロイ後に取得）?token=' + token;
}

function findStudentById_(records, studentId) {
  for (var i = 0; i < records.length; i++) {
    if (records[i].studentId === studentId) return records[i];
  }
  return null;
}

/**
 * ランダムトークン生成（英小文字・数字）
 */
function generateToken_() {
  var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  var len = CONFIG.TOKEN_LENGTH;
  var out = '';
  for (var i = 0; i < len; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

/**
 * viewToken が空の生徒だけ発行する（既存トークンは一切変更しない）
 * 新規入会ですでにマスタにいる未発行者の一括埋めにも使う
 * @returns {number} 発行件数
 */
function issueMissingViewTokensOnly_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(CONFIG.SHEET.MASTER);
  if (!sh || sh.getLastRow() < 2) return 0;

  var lastRow = sh.getLastRow();
  var cId = CONFIG.MASTER_COL.STUDENT_ID;
  var cTok = CONFIG.MASTER_COL.VIEW_TOKEN;
  var cDisabled = CONFIG.MASTER_COL.TOKEN_DISABLED;
  var reserved = buildReservedTokenMap_(sh, lastRow, cId, cTok);
  var issued = 0;

  for (var r = 2; r <= lastRow; r++) {
    var id = String(sh.getRange(r, cId).getValue() || '').trim();
    if (!id) continue;
    if (isTokenDisabledValue_(sh.getRange(r, cDisabled).getValue())) continue;
    if (normalizeToken_(sh.getRange(r, cTok).getValue())) continue;

    sh.getRange(r, cTok).setValue(generateUniqueToken_(reserved));
    issued++;
  }
  return issued;
}

/**
 * メニュー用: 未発行の viewToken だけ埋める
 */
function fillMissingViewTokensMenu_() {
  var n = issueMissingViewTokensOnly_();
  SpreadsheetApp.getUi().alert(
    n > 0
      ? 'viewToken 未発行の生徒に ' + n + ' 件発行しました。\n既存のトークンは変更していません。'
      : '未発行の生徒はいませんでした（既存トークンはそのままです）。'
  );
}

/**
 * 選択したマスタ行にトークンを新規付与（未選択ならデータ行すべて）
 * ※ 既存トークンも上書きする（明示的な再生成用）
 */
function regenerateTokensForSelection_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(CONFIG.SHEET.MASTER);
  var range = sh.getActiveRange();
  var start = range ? range.getRow() : 2;
  var end = range ? range.getLastRow() : sh.getLastRow();
  if (start < 2) start = 2;
  var cTok = CONFIG.MASTER_COL.VIEW_TOKEN;
  var reserved = buildReservedTokenMap_(sh, sh.getLastRow(), CONFIG.MASTER_COL.STUDENT_ID, cTok);
  var cDisabled = CONFIG.MASTER_COL.TOKEN_DISABLED;
  for (var r = start; r <= end; r++) {
    var id = sh.getRange(r, CONFIG.MASTER_COL.STUDENT_ID).getValue();
    if (!id) continue;
    var disabled = sh.getRange(r, cDisabled).getValue();
    if (isTokenDisabledValue_(disabled)) continue;
    sh.getRange(r, cTok).setValue(generateUniqueToken_(reserved));
  }
  SpreadsheetApp.getUi().alert('トークンを更新しました（選択範囲）。');
}

/**
 * 「URLリスト」シートを取得。無ければヘッダーだけ作る（既存行は消さない）
 */
function getOrCreateUrlListSheet_() {
  var ss = getSpreadsheet_();
  var name = typeof URL_LIST_SHEET_NAME !== 'undefined' ? URL_LIST_SHEET_NAME : 'URLリスト';
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
  }
  var h1 = String(sh.getRange(1, 1).getValue() || '').trim();
  if (!h1) {
    sh.getRange(1, 1, 1, 4).setValues([['studentId', '氏名', '閲覧URL', '短縮URL']]);
  }
  return sh;
}

/**
 * URLリストで studentId が載っている行番号。無ければ 0
 */
function findUrlListRowByStudentId_(listSh, studentId) {
  var id = String(studentId || '').trim();
  if (!id || !listSh) return 0;
  var last = listSh.getLastRow();
  if (last < 2) return 0;
  var vals = listSh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || '').trim() === id) return i + 2;
  }
  return 0;
}

/**
 * 指定生徒の URLリスト行を「無いときだけ」追加する。
 * 既存行の閲覧URL・短縮URL・トークンは一切変更しない。
 * viewToken が空なら発行する（既存トークンは上書きしない）。
 *
 * @returns {{added:boolean, shortened:boolean, tokenIssued:boolean, skipped:boolean, reason:string}}
 */
function ensureUrlListEntryForStudent_(studentId) {
  var result = {
    added: false,
    shortened: false,
    tokenIssued: false,
    skipped: false,
    reason: ''
  };
  var id = String(studentId || '').trim();
  if (!id) {
    result.reason = 'no-id';
    return result;
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (e) {
    result.reason = 'lock-timeout';
    return result;
  }
  try {
    return ensureUrlListEntryForStudentUnlocked_(id, result);
  } finally {
    lock.releaseLock();
  }
}

function ensureUrlListEntryForStudentUnlocked_(id, result) {
  var ss = getSpreadsheet_();
  var masterSh = ss.getSheetByName(CONFIG.SHEET.MASTER);
  if (!masterSh) {
    result.reason = 'no-master';
    return result;
  }

  var st = findStudentById_(loadMasterRecords_(), id);
  if (!st) {
    result.reason = 'not-in-master';
    return result;
  }
  if (st.tokenDisabled) {
    result.skipped = true;
    result.reason = 'token-disabled';
    return result;
  }

  if (!normalizeToken_(st.viewToken)) {
    var reserved = buildReservedTokenMap_(
      masterSh,
      masterSh.getLastRow(),
      CONFIG.MASTER_COL.STUDENT_ID,
      CONFIG.MASTER_COL.VIEW_TOKEN
    );
    var newTok = generateUniqueToken_(reserved);
    masterSh.getRange(st.rowIndex, CONFIG.MASTER_COL.VIEW_TOKEN).setValue(newTok);
    st.viewToken = newTok;
    result.tokenIssued = true;
  }

  var listSh = getOrCreateUrlListSheet_();
  var existingRow = findUrlListRowByStudentId_(listSh, id);
  if (existingRow) {
    result.skipped = true;
    result.reason = 'already-listed';
    return result;
  }

  var viewUrl = '';
  if (resolveParentPortalBaseUrl_()) {
    viewUrl = issuePortalShortViewUrl_(listSh);
  }
  if (!viewUrl) {
    viewUrl = buildStudentPublicViewUrl_(
      st.viewToken,
      resolveParentPortalBaseUrl_(),
      resolveWebAppBaseUrl_()
    );
  }
  listSh.appendRow([st.studentId, st.name, viewUrl, '']);
  listSh.setColumnWidth(3, 420);
  result.added = true;
  return result;
}

/**
 * マスタにあって URLリストに無い生徒を追加する。
 * 既存の閲覧URL・viewToken は変更しない。
 * @returns {{added:number, shortened:number, skipped:number, disabledCount:number, tokensIssued:number, addedIds:string[]}}
 */
function syncMissingStudentUrls_() {
  var ss = getSpreadsheet_();
  var masterSh = ss.getSheetByName(CONFIG.SHEET.MASTER);
  if (!masterSh) throw new Error('生徒マスタシートがありません。');

  var enrollHeader = String(
    masterSh.getRange(1, CONFIG.MASTER_COL.ENROLL_MONTH).getValue() || ''
  ).trim();
  if (!enrollHeader) {
    masterSh.getRange(1, CONFIG.MASTER_COL.ENROLL_MONTH).setValue('入会月');
  }

  var master = loadMasterRecords_();
  var stats = {
    added: 0,
    shortened: 0,
    skipped: 0,
    disabledCount: 0,
    tokensIssued: 0,
    addedIds: []
  };

  for (var i = 0; i < master.length; i++) {
    var st = master[i];
    if (!st.studentId) continue;
    if (st.tokenDisabled) {
      stats.disabledCount++;
      continue;
    }
    var r = ensureUrlListEntryForStudent_(st.studentId);
    if (r.added) {
      stats.added++;
      stats.addedIds.push(st.studentId + ' ' + st.name);
    }
    if (r.shortened) stats.shortened++;
    if (r.tokenIssued) stats.tokensIssued++;
    if (r.skipped) stats.skipped++;
  }

  sortUrlListByStudentId_();
  return stats;
}

/** URLリストのデータ行を studentId 順に並べる（行ごとのURLはそのまま） */
function sortUrlListByStudentId_() {
  var listSh = getOrCreateUrlListSheet_();
  var last = listSh.getLastRow();
  if (last < 3) return;
  var width = Math.max(listSh.getLastColumn(), 4);
  listSh.getRange(2, 1, last - 1, width).sort({ column: 1, ascending: true });
}

/**
 * メニューなしで不足URLを補完する（clasp run / トリガー用）。
 * 既存の閲覧URL・viewToken は変更しない。
 */
function backfillMissingStudentUrls_() {
  var triggerInstalled = false;
  try {
    if (typeof installAuthorizedOnEditTrigger_ === 'function') {
      triggerInstalled = installAuthorizedOnEditTrigger_();
    }
  } catch (e) {
    Logger.log('編集トリガー登録: ' + e);
  }

  var stats = syncMissingStudentUrls_();
  var statusFixed = [];
  try {
    if (typeof repairEnrollmentStatusIdMismatch_ === 'function') {
      statusFixed = repairEnrollmentStatusIdMismatch_();
    }
  } catch (e2) {
    Logger.log('入会ステータスID補正: ' + e2);
  }

  return {
    added: stats.added,
    addedIds: stats.addedIds,
    shortened: stats.shortened,
    skipped: stats.skipped,
    tokensIssued: stats.tokensIssued,
    statusFixed: statusFixed,
    triggerInstalled: triggerInstalled
  };
}

function exportStudentUrls_() {
  var ss = getSpreadsheet_();
  var triggerInstalled = false;
  try {
    if (typeof installAuthorizedOnEditTrigger_ === 'function') {
      triggerInstalled = installAuthorizedOnEditTrigger_();
    }
  } catch (e) {
    Logger.log('編集トリガー登録: ' + e);
  }
  var statusFixed = [];
  try {
    if (typeof repairEnrollmentStatusIdMismatch_ === 'function') {
      statusFixed = repairEnrollmentStatusIdMismatch_();
    }
  } catch (e2) {
    Logger.log('入会ステータスID補正: ' + e2);
  }
  var stats = syncMissingStudentUrls_();
  var added = stats.added;
  var skipped = stats.skipped;
  var disabledCount = stats.disabledCount;
  var tokensIssued = stats.tokensIssued;

  var listSh = getOrCreateUrlListSheet_();
  ss.setActiveSheet(listSh);

  var webAppUrl = resolveWebAppBaseUrl_();
  var parentPortalBase = resolveParentPortalBaseUrl_();

  if (!webAppUrl && !parentPortalBase) {
    SpreadsheetApp.getUi().alert(
      'URLリストの不足分を確認しました。\n\n' +
        '⚠ 閲覧URLのベースが未登録です。\n\n' +
        '・Vercel の保護者画面を使う場合: 設定シートの「保護者ポータルURL」に https://（あなた）.vercel.app まで入力（末尾スラッシュなし）\n' +
        '・従来の GAS 画面のままにする場合: 「WebアプリURL」に …/exec を登録\n\n' +
        '登録後、本メニューを再実行してください。\n' +
        '※ 既存行のURLは変更していません。'
    );
    return;
  }

  SpreadsheetApp.getUi().alert(
    'URLリストの不足分だけ追加しました。既存の閲覧URLは変更していません。\n\n' +
      '　追加 : ' + added + ' 名\n' +
      (stats.addedIds.length ? '　追加した生徒 : ' + stats.addedIds.join('、') + '\n' : '') +
      '　既存スキップ : ' + skipped + ' 名\n' +
      (tokensIssued ? '　新規トークン発行 : ' + tokensIssued + ' 件\n' : '') +
      (disabledCount ? '　token無効（対象外）: ' + disabledCount + ' 名\n' : '') +
      (statusFixed.length ? '　入会受付のID表記を修正 : ' + statusFixed.join('、') + '\n' : '') +
      (parentPortalBase
        ? '\n新規行の閲覧URLは、保護者ポータルの /student/8文字 です。'
        : '')
  );
}

/**
 * 設定シートの「保護者ポータルURL」に CONFIG.DEFAULT_PARENT_PORTAL_BASE_URL を書き込み、URLリストを再出力する。
 */
function registerDefaultParentPortalUrlAndExportUrls_() {
  var raw = String(CONFIG.DEFAULT_PARENT_PORTAL_BASE_URL || '').trim();
  var base = raw.replace(/\/+$/, '');
  if (!base) {
    SpreadsheetApp.getUi().alert(
      'CONFIG.DEFAULT_PARENT_PORTAL_BASE_URL が空です。\n\n' +
        'Config で本番の https://（あなた）.vercel.app を設定して clasp push するか、' +
        '設定シートの「保護者ポータルURL」を手入力してから「生徒ごとのURLを…出力」を実行してください。'
    );
    return;
  }
  setSettingValue_(CONFIG.SETTINGS_KEYS.PARENT_PORTAL_BASE_URL, base);
  exportStudentUrls_();
}

/** メニュー互換名（旧 getUrl 依存はやめる） */
function syncDeployedWebAppUrlToSettingsSheet_() {
  registerCanonicalWebAppExecUrl_();
}

/**
 * exec が登録済みなら URL リスト出力（未登録なら初期設定メニューへ誘導）。メニューからは外しているがエディタ実行用に残す。
 */
function runDemoVariantSetup_syncUrlAndExportUrls_() {
  var url = resolveWebAppBaseUrl_();
  if (!url) {
    SpreadsheetApp.getUi().alert(
      'Web アプリの exec URL が未登録です。\n\n' +
        '1. clasp-demo.ps1 -Deploy の出力で …/exec をコピー\n' +
        '2. メニュー「⚙️ 初期設定・管理」→「GASのWebアプリURL（…/exec）を設定シートに登録」で貼り付け\n' +
        '3. 「URLリストを出力（設定の保護者ポータルURLどおり）」を実行'
    );
    return;
  }
  exportStudentUrls_();
}

/**
 * URLリストの閲覧URLだけ、古い …/macros/s/別ID/exec を現在デプロイのベースに差し替える（?token= はそのまま）。
 * シート複製後や別デプロイへ clasp したあと、C列だけ過去の AKfy が残っているときに使用。
 */
function repairUrlListBaseUrlToCurrentDeploy_() {
  var base = resolveWebAppBaseUrl_();
  if (!base) {
    SpreadsheetApp.getUi().alert(
      'exec のベース URL が未定義です。\n\n「⚙️ 初期設定・管理」→「GASのWebアプリURL（…/exec）を設定シートに登録」で貼ってから再実行してください。'
    );
    return;
  }

  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName('URLリスト');
  if (!sh) {
    SpreadsheetApp.getUi().alert('「URLリスト」シートがありません。');
    return;
  }

  var rng = sh.getDataRange();
  var vals = rng.getValues();
  var colUrl = 2;
  var colShort = 3;
  var fixed = 0;

  for (var r = 1; r < vals.length; r++) {
    var url = String(vals[r][colUrl] || '').trim();
    if (!url || url.indexOf('token=') === -1) continue;
    var qi = url.indexOf('?');
    if (qi < 0) continue;
    var tail = url.substring(qi);
    if (tail.indexOf('token=') === -1) continue;

    vals[r][colUrl] = base + tail;
    vals[r][colShort] = '';
    fixed++;
  }

  if (fixed > 0) {
    rng.setValues(vals);
    sh.setColumnWidth(colUrl + 1, 500);
    SpreadsheetApp.getUi().alert(
      '閲覧URL のベースを現在のデプロイに差し替えました（' +
        fixed +
        '件）。\n\n' +
        base
    );
  } else {
    SpreadsheetApp.getUi().alert(
      '差し替え対象がありませんでした（C列に ?token= 付きURL が無いか、すでに同じベースの可能性があります）。'
    );
  }
}
