/**
 * Registration integrity repair. Existing attendance and IDs are never rewritten here.
 * Receipt is an enrollment request, not the current membership source of truth.
 */
function enrollmentDriftFields_(receipt, master) {
  var fields = [];
  if (!master) return ['生徒ID未照合'];
  if (compactNameForMatch_(receipt.name) !== compactNameForMatch_(master.name)) fields.push('氏名');
  if (receipt.month && receipt.month !== master.month) fields.push('入会月');
  if (receipt.days && receipt.days !== master.days) fields.push('曜日');
  if (receipt.course && receipt.course !== master.course) fields.push('コース');
  if (receipt.grade && receipt.grade !== master.grade) fields.push('学年');
  return fields;
}

function auditEnrollmentIntegrity_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(NEW_ENROLLMENT_SHEET_NAME);
  var records = loadMasterRecords_();
  var byId = {};
  records.forEach(function(st) { (byId[st.studentId] || (byId[st.studentId] = [])).push(st); });
  var issues = [];
  if (sh && sh.getLastRow() >= NE_DATA_START_ROW) {
    var rows = sh.getRange(NE_DATA_START_ROW, 1, sh.getLastRow() - NE_DATA_START_ROW + 1, NE_COL.NOTE).getDisplayValues();
    rows.forEach(function(r, i) {
      var id = String(r[NE_COL.STUDENT_ID - 1] || '').trim();
      if (!id) return;
      var matches = byId[id] || [];
      var st = matches.length === 1 ? matches[0] : null;
      var d = parseStartDate_(r[NE_COL.START_DATE - 1]);
      var em = st && parseApplyMonth_(st.enrollMonth);
      var receipt = {name:r[NE_COL.NAME-1],month:d ? d.getFullYear()+'/'+(d.getMonth()+1):'',days:parseRegularWeekdays_(r[NE_COL.REGULAR_DAYS-1]).slice().sort().join(','),course:String(r[NE_COL.COURSE-1]||'').trim(),grade:String(r[NE_COL.GRADE-1]||'').trim()};
      var master = st ? {name:st.name,month:em ? em.year+'/'+em.month:'',days:st.regularWeekdays.slice().sort().join(','),course:st.course,grade:String(st.grade||'')} : null;
      var fields = enrollmentDriftFields_(receipt, master);
      if (!d) fields.push('入会日不正');
      if (fields.length) issues.push('受付'+(i+NE_DATA_START_ROW)+'行 '+id+': '+fields.join('・'));
    });
  }
  var formSh = getFormAnswersSheet_();
  if (formSh && formSh.getLastColumn()) {
    var headers = buildFormHeaderToIndex_(formSh.getRange(1,1,1,formSh.getLastColumn()).getValues()[0]);
    var now = getNowJST_();
    getStudentsForMonth_(now.year,now.month).forEach(function(st) {
      if (findStudentColumnInFormHeaders_(headers,st.name) === undefined) issues.push(st.studentId+': フォーム回答列なし（フォーム本体も要確認）');
    });
  }
  return issues;
}

function recordEnrollmentAudit_() {
  var issues = auditEnrollmentIntegrity_();
  var props = PropertiesService.getScriptProperties();
  var signature = JSON.stringify(issues);
  if (props.getProperty('ENROLLMENT_AUDIT_V1') !== signature) {
    if (issues.length) logErrorToSheet_('入会整合性監査',issues.join(' / '));
    props.setProperty('ENROLLMENT_AUDIT_V1', signature);
  }
  return issues;
}

/** Explicitly checked rows only. Daily and five-minute paths both use this same batch. */
function repairEnrollmentIntegrityBatch() {
  var ss = getSpreadsheet_();
  ensureEnrollmentConfirmationColumn_(ss.getSheetByName(NEW_ENROLLMENT_SHEET_NAME));
  var result = runPendingMemberSync_(true);
  var issues = recordEnrollmentAudit_();
  var msg = '同期: '+result+'\n要確認: '+issues.length+'件\n'+issues.join('\n');
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
  return {result:result,issues:issues};
}

/**
 * Add a missing row to the actual linked attendance grid, without deleting/reordering existing rows.
 * Run explicitly from the administrator menu; Forms authorization is required.
 */
function syncAttendanceFormStudents_() {
  var ss = getSpreadsheet_();
  var sh = getFormAnswersSheet_();
  var url = (sh && sh.getFormUrl()) || ss.getFormUrl();
  if (!url) throw new Error('リンク先Googleフォームを特定できません');
  var lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    var form = FormApp.openByUrl(url);
    var items = form.getItems().filter(function(item) {
      return String(item.getTitle()).trim() === '生徒名' &&
        (item.getType() === FormApp.ItemType.GRID || item.getType() === FormApp.ItemType.CHECKBOX_GRID);
    });
    if (items.length !== 1) throw new Error('生徒名グリッドを一意に特定できません');
    var grid = items[0].getType() === FormApp.ItemType.GRID ? items[0].asGridItem() : items[0].asCheckboxGridItem();
    var existing = grid.getRows();
    var present = {};
    existing.forEach(function(n){present[compactNameForMatch_(n)] = true;});
    var now = getNowJST_();
    var additions = [];
    var props = PropertiesService.getScriptProperties();
    getStudentsForMonth_(now.year,now.month).forEach(function(st){
      var key = compactNameForMatch_(st.name);
      if (!key || present[key]) return;
      present[key] = true;
      additions.push(st.name);
      // Old blank form responses must not become retroactive absences for a newly added row.
      props.setProperty('FORM_ROW_ADDED_'+st.studentId, new Date().toISOString());
    });
    if (additions.length) grid.setRows(existing.concat(additions));
    return additions;
  } finally { lock.releaseLock(); }
}
function syncAttendanceFormStudentsFromMenu_() {
  var added = syncAttendanceFormStudents_();
  SpreadsheetApp.getUi().alert('フォーム追加: '+added.length+'名\n'+added.join('\n')+'\n回答列は次回の送信後に確認してください。');
}
