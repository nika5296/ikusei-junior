/**
 * 集計：残振替 = 初期残振替 + レギュラー欠席による発生 − 振替出席消化
 */

function recomputeSummary_() {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
    compactAttendanceLog_();
    recomputeSummaryCore_();
  } finally {
    lock.releaseLock();
  }
}

function recomputeSummaryCore_() {
  var ss = getSpreadsheet_();
  ensureMasterSiblingColumn_();
  var master = loadMasterRecords_();
  var logSh = ss.getSheetByName(CONFIG.SHEET.ATTENDANCE_LOG);
  if (!logSh) throw new Error('出欠ログがありません。');

  var logs = logSh.getDataRange().getValues();
  if (logs.length < 2) {
    writeSummaryRows_(master, {});
    return;
  }

  var lc = CONFIG.LOG_COL;
  var agg = {};

  for (var i = 1; i < logs.length; i++) {
    var row = logs[i];
    var sid = String(row[lc.STUDENT_ID - 1] || '').trim();
    if (!sid) continue;
    if (!agg[sid]) {
      agg[sid] = { gen: 0, use: 0 };
    }
    var genCell = row[lc.ABSENT_CREDIT_ELIGIBLE - 1];
    var useCell = row[lc.MAKEUP_CONSUMED - 1];
    var isGen = genCell === true || String(genCell).toLowerCase() === 'true' || genCell === 1;
    var isUse = useCell === true || String(useCell).toLowerCase() === 'true' || useCell === 1;
    if (isGen) agg[sid].gen += 1;
    if (isUse) agg[sid].use += 1;
  }

  writeSummaryRows_(master, agg);
}

function writeSummaryRows_(master, agg) {
  var sh = getSpreadsheet_().getSheetByName(CONFIG.SHEET.SUMMARY);
  var now = new Date();
  var members = [];
  var base = [];
  for (var i = 0; i < master.length; i++) {
    var m = master[i];
    var a = agg[m.studentId] || { gen: 0, use: 0 };
    var rem = m.openingBalance + a.gen - a.use;
    base.push({ student: m, gen: a.gen, use: a.use, rem: rem });
    members.push({
      studentId: m.studentId,
      name: m.name,
      rowIndex: m.rowIndex,
      remaining: rem,
      siblingField: m.siblingField || ''
    });
  }
  var share = buildSiblingShare_(members).byId;
  var rows = [];
  for (var r = 0; r < base.length; r++) {
    var row = base[r];
    var info = share[row.student.studentId] || {
      shareText: '',
      shortage: 0,
      adjusted: row.rem
    };
    rows.push([
      row.student.studentId,
      row.student.name,
      row.gen,
      row.use,
      row.rem,
      now,
      info.shareText || '',
      info.shortage || 0,
      info.adjusted
    ]);
  }
  var headers = summaryShareHeaders_();
  sh.clearContents();
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (rows.length) {
    sh.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
    sh.getRange(2, CONFIG.SUMMARY_COL.SIBLING_SHORTAGE, rows.length, 2).setNumberFormat('0.##');
  }
}
