/**
 * シート初期化・メニュー・トリガー登録ヘルパー
 */

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('育成出欠')
    .addItem('今すぐ同期', 'syncFromMenu_')
    .addItem('全月名簿を修復（ログ保持）', 'rebuildAllRosterLayouts')
    .addItem('入会整合性・修正バッチ', 'repairEnrollmentIntegrityBatch')
    .addItem('新規入会受付を開く', 'openEnrollmentFromMenu_')
    .addItem('メンバー変更予定を開く', 'openMemberChangesFromMenu_')
    .addItem('同期状況を確認', 'showSyncStatusFromMenu_')
    .addSeparator()
    .addSubMenu(ui.createMenu('管理者向け')
      .addItem('フォームに不足生徒を追加', 'syncAttendanceFormStudentsFromMenu_')
      .addItem('自動化トリガーを再登録', 'registerAutomationFromMenu_'))
    .addToUi();
}

function syncFromMenu_() {
  runPendingMemberSync_(true);
  showSyncStatusFromMenu_();
}

function openEnrollmentFromMenu_() {
  ensureEnrollmentConfirmationColumn_(getSpreadsheet_().getSheetByName(NEW_ENROLLMENT_SHEET_NAME));
  openAttendanceSheetFromMenu_(NEW_ENROLLMENT_SHEET_NAME);
}

function openMemberChangesFromMenu_() {
  openAttendanceSheetFromMenu_(CHANGES_SHEET_NAME);
}

function openAttendanceSheetFromMenu_(name) {
  var sh = getSpreadsheet_().getSheetByName(name);
  if (!sh) {
    SpreadsheetApp.getUi().alert('対象シートが見つかりません。');
    return;
  }
  sh.getParent().setActiveSheet(sh);
}

function showSyncStatusFromMenu_() {
  var props = PropertiesService.getScriptProperties();
  var stamp = props.getProperty('MEMBER_SYNC_LAST_SUCCESS');
  var error = props.getProperty('MEMBER_SYNC_LAST_ERROR');
  var success = stamp ? Utilities.formatDate(new Date(stamp), CONFIG.TIMEZONE, 'yyyy/MM/dd HH:mm:ss') : '未記録';
  var status = error
    ? 'エラーあり（Apps Scriptの実行履歴を確認）'
    : props.getProperty('MEMBER_SYNC_DIGEST_V2')
      ? '前回のメンバー同期は成功'
      : '同期待ち';
  SpreadsheetApp.getUi().alert('メンバー同期状況\n\n最終成功日時: ' + success + '\n状態: ' + status);
}

function registerAutomationFromMenu_() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('確認', '自動化トリガーを再登録します。通常運用では不要です。実行しますか？', ui.ButtonSet.YES_NO) !== ui.Button.YES) {
    return;
  }
  ensureEnrollmentConfirmationColumn_(getSpreadsheet_().getSheetByName(NEW_ENROLLMENT_SHEET_NAME));
  installScheduledAutomationTriggersHeadless_();
  ui.alert('自動化トリガーを登録しました。未入力メールは送りません。');
}

/**
 * 不足シートだけを追加する（既存シートのデータは一切変更しない）
 * 誤って出欠ログ等を消した場合の復旧用。
 */
function repairMissingSheets_() {
  var ss = getSpreadsheet_();
  var created = [];
  var skipped = [];

  var checks = [
    { name: CONFIG.SHEET.SETTINGS,        builder: buildSettingsTemplate_,       label: '設定' },
    { name: CONFIG.SHEET.MASTER,          builder: buildMasterHeaders_,          label: '生徒マスタ' },
    { name: CONFIG.SHEET.FORM_ANSWERS,    builder: null,                         label: 'フォーム回答' },
    { name: CONFIG.SHEET.ATTENDANCE_LOG,  builder: buildLogHeaders_,             label: '出欠ログ' },
    { name: CONFIG.SHEET.SUMMARY,         builder: buildSummaryHeaders_,         label: '集計' },
    { name: CONFIG.SHEET.NOTIFICATIONS,   builder: buildNotificationHeaders_,    label: '通知管理' }
  ];

  checks.forEach(function(c) {
    var sh = ss.getSheetByName(c.name);
    if (!sh) {
      if (c.name === CONFIG.SHEET.FORM_ANSWERS) {
        ensureFormAnswersSheet_(ss);
      } else {
        var rows = c.builder();
        var maxCols = rows.reduce(function(m, r) { return Math.max(m, r.length); }, 1);
        var padded = rows.map(function(r) {
          var row = r.slice();
          while (row.length < maxCols) row.push('');
          return row;
        });
        sh = ss.insertSheet(c.name);
        sh.getRange(1, 1, padded.length, maxCols).setValues(padded);
      }
      created.push(c.label + '（' + c.name + '）');
    } else {
      skipped.push(c.label);
    }
  });

  var msg = created.length > 0
    ? '✅ 以下のシートを新規作成しました：\n・' + created.join('\n・')
    : '✅ 不足シートはありませんでした。';

  if (skipped.length > 0) {
    msg += '\n\n（既存シートは変更していません：' + skipped.join('・') + '）';
  }

  SpreadsheetApp.getUi().alert(msg);
}

/**
 * 初回セットアップ：全シート作成とヘッダー行
 * ⚠️ 既存シートのデータをすべてクリアします。通常は「不足シートを追加」を使ってください。
 */
function initializeSheets_() {
  var ss = getSpreadsheet_();
  ensureSheet_(ss, CONFIG.SHEET.SETTINGS, buildSettingsTemplate_());
  ensureSheet_(ss, CONFIG.SHEET.MASTER, buildMasterHeaders_());
  ensureFormAnswersSheet_(ss);
  ensureSheet_(ss, CONFIG.SHEET.ATTENDANCE_LOG, buildLogHeaders_());
  ensureSheet_(ss, CONFIG.SHEET.SUMMARY, buildSummaryHeaders_());
  ensureSheet_(ss, CONFIG.SHEET.NOTIFICATIONS, buildNotificationHeaders_());
  SpreadsheetApp.getUi().alert(
    '初期化が完了しました。Googleフォームは手作業で作成し回答先を接続してください。「設定」シートの予約URL・メールも確認してください。'
  );
}

/** コードを貼り付けた直後の空ブック用：名前付きで新規ファイルを作りURLを表示 */
function createNewSpreadsheetForProject_() {
  var name = '育成クラス出欠管理_' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmm');
  var ss = SpreadsheetApp.create(name);
  SpreadsheetApp.getUi().alert(
    '新しいスプレッドシートを作成しました。\n\n① 次のURLを開く\n' +
      ss.getUrl() +
      '\n\n② メニュー「拡張機能」→「Apps Script」で、元のブックと同じ .gs / HTML をコピーして保存\n③ スプレッドシートに戻り、本メニュー「シートを初期化」を実行\n\n※この操作を実行したブックとは別ファイルです。'
  );
}

/** フォーム連携済みの回答を消さないよう、無いときだけ作成 */
function ensureFormAnswersSheet_(ss) {
  var sh = ss.getSheetByName(CONFIG.SHEET.FORM_ANSWERS);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.SHEET.FORM_ANSWERS);
    sh.getRange(1, 1).setValue('※Googleフォームをこのスプレッドシートに接続すると、1行目に質問見出しが入ります');
  }
  return sh;
}

function ensureSheet_(ss, name, rows) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
  }
  if (rows && rows.length) {
    sh.clear();
    sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  }
  return sh;
}

function buildSettingsTemplate_() {
  var k = CONFIG.SETTINGS_KEYS;
  return [
    ['キー', '値', '説明'],
    [k.RESERVATION_URL, 'https://reserva.be/kamakuragreen', '保護者向け「振替予約」ボタンの遷移先'],
    [k.ALERT_EMAIL, 'vnika0305@gmail.com', '未入力アラートの送信先'],
    [k.ATTENDANCE_FORM_URL, CONFIG.DEFAULT_ATTENDANCE_FORM_URL, '未入力アラート本文に載せる育成クラス出欠フォームのURL'],
    [k.TIMEZONE, CONFIG.TIMEZONE, '日付・曜日判定の基準'],
    [k.SKIP_ALERT_DATES, '', 'カンマ区切り yyyy-MM-dd。学校都合で実施なしの日はここに入れると前日アラートを抑止'],
    [k.FORM_HEADER_LESSON_DATE, '実施日', 'フォームの実施日列の見出しと完全一致（例: 実施日・今日の日付）'],
    [k.FORM_HEADER_CLASS_WEEKDAY, '所属曜日', '「所属曜日」列見出し。列が無い場合は下の「実施日から」を TRUE'],
    [k.FORM_DERIVE_WEEKDAY_FROM_LESSON_DATE, 'TRUE', 'TRUE: 所属曜日列が無くても実施日の暦曜日で判定'],
    [k.FORM_EMPTY_MEANS_ABSENT, 'FALSE', 'TRUE: 出席のみフォームで空欄を欠席としてログに残す'],
    [k.FORM_HEADER_COACH, 'コーチ名', '任意。列が無ければ空でも可'],
    [
      k.SURGE_STYLESHEET,
      CONFIG.SURGE_STYLESHEET_URL,
      'surge フォルダの styles.css を公開したURL（末尾 /styles.css）。Config.gs の既定値も要確認'
    ],
    [k.WEBAPP_BASE_URL, '', 'デプロイ後のウェブアプリURL（https://script.google.com/macros/s/xxx/exec）。GAS画面のまま使う場合'],
    [
      k.PARENT_PORTAL_BASE_URL,
      '',
      'Vercel の保護者画面のオリジン（例: https://xxx.vercel.app）。入力すると URLリストの閲覧URLが /student/トークン 形式になる'
    ],
    [
      k.WEB_APP_DATA_SPREADSHEET_NOTE,
      '',
      'ウェブアプリが読むブックはメニュー「複製ブック用: Webアプリのデータ参照先をこのブックに」でスクリプトプロパティに保存します（複製のみ共有する運用で必要）'
    ],
    ['名簿自動作成開始日', '25', '月の何日以降に翌月・翌々月の出欠名簿シートを自動作成するか（既定: 25）'],
    ['1クラス定員', '10', '1クラスあたりの定員人数（曜日別人数サマリーの「空き」算出に使用）']
  ];
}

function buildMasterHeaders_() {
  return [
    [
      'studentId',
      '氏名',
      'コース',
      'レギュラー曜日',
      '初期残振替',
      'viewToken',
      'token無効',
      'メモ',
      '学年',    // 列9: 例 中1 / 5 / 中3（出欠名簿の「学年」列に表示）
      '入会月',  // 列10: 例 2026/5（入会受付シートで自動入力。空なら全月対象）
      '兄弟'     // 列11: 相手の氏名。お互いの行に書いた人だけ振替を融通する
    ],
    [
      'S001',
      'サンプル太郎',
      '週2',
      '月,木',
      '0',
      '',
      '',
      '初期行は削除してOK。コースは週1/週2/週3。レギュラー曜日はカンマ区切り（月,木）',
      '中1',
      '', // 既存生徒は入会月空欄でOK（全月対象）
      ''  // 兄弟がいなければ空欄
    ]
  ];
}

function buildLogHeaders_() {
  return [
    [
      'logId',
      'studentId',
      '氏名',
      '実施日',
      '所属曜日',
      '出欠',
      '欠席による振替発生',
      '振替消化',
      '元フォーム行',
      'フォーム受信時刻',
      'メモ'
    ]
  ];
}

function buildSummaryHeaders_() {
  return [summaryShareHeaders_()];
}

function buildNotificationHeaders_() {
  return [['送信日時', '種別', '内容', '結果']];
}

/**
 * 毎朝9時に集計を自動更新するトリガーを登録（手動で1回実行）
 */
function installDailyAggregation9am_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'recomputeSummary_') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  SpreadsheetApp.getUi().alert(
    '集計だけの9時トリガーは外しました。朝の更新は「自動化トリガーを登録（推奨・一式）」を使ってください。'
  );
}

/**
 * フォーム送信トリガー（手動で1回実行）
 */
function installFormSubmitTrigger_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'onFormSubmit') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  var ssId = getSpreadsheet_().getId();
  ScriptApp.newTrigger('onFormSubmit')
    .forSpreadsheet(ssId)
    .onFormSubmit()
    .create();
  SpreadsheetApp.getUi().alert('フォーム送信トリガーを登録しました。');
}

/**
 * 毎朝9時（東京）フォーム未入力アラート（単体トリガー用・推奨は自動化一式）
 */
function installDailyTrigger7am_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'dailyAttendanceAlert_') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  SpreadsheetApp.getUi().alert('未入力メールのトリガーを外しました。メールは送りません。');
}
