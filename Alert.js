/**
 * 未入力アラート（フォーム回答の有無・前日基準）
 */

/** Legacy trigger compatibility. Email alerts have been retired. */
function dailyAttendanceAlert_() {
  Logger.log('未入力メール通知は廃止済み');
}

/**
 * フォーム回答に、該当実施日・所属曜日の行があるか
 */
function hasAttendanceSubmissionFor_(lessonDate, classWeekday) {
  var sh = getFormAnswersSheet_();
  if (!sh || sh.getLastRow() < 2) {
    return false;
  }

  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var headerToIndex = buildFormHeaderToIndex_(headers);

  var lessonHeader = getSetting_(CONFIG.SETTINGS_KEYS.FORM_HEADER_LESSON_DATE, '実施日');
  var weekdayHeader = getSetting_(CONFIG.SETTINGS_KEYS.FORM_HEADER_CLASS_WEEKDAY, '所属曜日');
  var lessonCol = findStudentColumnInFormHeaders_(headerToIndex, lessonHeader);
  var weekdayCol = findStudentColumnInFormHeaders_(headerToIndex, weekdayHeader);
  var deriveWeekday = settingIsTrue_(CONFIG.SETTINGS_KEYS.FORM_DERIVE_WEEKDAY_FROM_LESSON_DATE, true);

  if (lessonCol === undefined) {
    return false;
  }
  if (weekdayCol === undefined && !deriveWeekday) {
    return false;
  }

  var targetIso = formatDateIso_(lessonDate);
  var wantWd = normalizeWeekdayLabel_(classWeekday);

  var last = sh.getLastRow();
  var vals = sh.getRange(2, 1, last, sh.getLastColumn()).getValues();
  for (var r = 0; r < vals.length; r++) {
    var row = vals[r];
    var d = row[lessonCol];
    var iso = parseFormLessonDateToIso_(d);
    var wd;
    if (weekdayCol !== undefined) {
      wd = normalizeWeekdayLabel_(row[weekdayCol]);
    } else {
      var lessonD = toDateOnly_(d);
      if (!lessonD && d instanceof Date) lessonD = toDateOnly_(d);
      if (!lessonD && typeof d === 'string') {
        var tryDt = new Date(d);
        if (!isNaN(tryDt.getTime())) lessonD = toDateOnly_(tryDt);
      }
      wd = lessonD ? weekdayOfDate_(lessonD) : '';
    }
    if (iso === targetIso && wd === wantWd) {
      return true;
    }
  }
  return false;
}
