/**
 * 兄弟の振替融通
 *
 * 残の正は生徒ごと（初期残 + 発生 − 消化）。
 * 生徒マスタ「兄弟」列に、お互いの氏名がある人だけを線でつなぐ。
 * 線でつながった全員を1グループにし、プラスの残をマスタで上にいる不足者から埋める。
 * 保護者に見せる数は 0 未満にしない。不足と内訳は集計シートに残す。
 */

function parseSiblingNameList_(raw) {
  return String(raw == null ? '' : raw)
    .split(/[,、，\n]/)
    .map(function (s) {
      return String(s || '').trim();
    })
    .filter(function (s) {
      return !!s;
    });
}

function formatShareCount_(n) {
  var num = Number(n);
  if (isNaN(num)) return String(n);
  if (num % 1 === 0) return String(num);
  return String(Math.round(num * 1000) / 1000);
}

function toRemainingNumber_(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && !isNaN(value)) return value;
  var s = String(value).trim();
  if (!s || s === '—' || s === '未集計') return null;
  var n = Number(s);
  return isNaN(n) ? null : n;
}

/**
 * @param {Array<{studentId:string,name:string,rowIndex:number,remaining:number,siblingField:string}>} members
 * @returns {{byId: Object}}
 */
function buildSiblingShare_(members) {
  var list = [];
  for (var i = 0; i < members.length; i++) {
    var src = members[i];
    var rem = toRemainingNumber_(src.remaining);
    list.push({
      studentId: String(src.studentId),
      name: String(src.name || ''),
      rowIndex: Number(src.rowIndex) || 0,
      remaining: rem === null ? 0 : rem,
      siblingField: src.siblingField || ''
    });
  }

  var byCompact = {};
  for (var j = 0; j < list.length; j++) {
    var key = compactNameForMatch_(list[j].name);
    if (!key) continue;
    if (!byCompact[key]) byCompact[key] = [];
    byCompact[key].push(list[j]);
  }

  var directed = {};
  for (var a = 0; a < list.length; a++) {
    directed[list[a].studentId] = { targets: {}, unmatched: [], oneSided: [] };
  }

  for (var b = 0; b < list.length; b++) {
    var self = list[b];
    var names = parseSiblingNameList_(self.siblingField);
    var seen = {};
    var selfKey = compactNameForMatch_(self.name);
    for (var n = 0; n < names.length; n++) {
      var rawName = names[n];
      var ck = compactNameForMatch_(rawName);
      if (!ck || seen[ck]) continue;
      seen[ck] = true;
      if (ck === selfKey) continue;
      var hits = byCompact[ck] || [];
      if (hits.length === 1) {
        directed[self.studentId].targets[hits[0].studentId] = hits[0].name;
      } else if (hits.length === 0) {
        directed[self.studentId].unmatched.push(normalizeNameForMatch_(rawName));
      } else {
        directed[self.studentId].unmatched.push(normalizeNameForMatch_(rawName) + '（同名が複数）');
      }
    }
  }

  var parent = {};
  for (var p = 0; p < list.length; p++) parent[list[p].studentId] = list[p].studentId;

  function findRoot_(id) {
    while (parent[id] !== id) {
      parent[id] = parent[parent[id]];
      id = parent[id];
    }
    return id;
  }

  function unite_(left, right) {
    var pl = findRoot_(left);
    var pr = findRoot_(right);
    if (pl !== pr) parent[pr] = pl;
  }

  for (var s = 0; s < list.length; s++) {
    var sid = list[s].studentId;
    var targets = directed[sid].targets;
    for (var tid in targets) {
      if (!Object.prototype.hasOwnProperty.call(targets, tid)) continue;
      if (directed[tid] && directed[tid].targets[sid]) unite_(sid, tid);
      else directed[sid].oneSided.push(targets[tid]);
    }
  }

  var groups = {};
  for (var g = 0; g < list.length; g++) {
    var root = findRoot_(list[g].studentId);
    if (!groups[root]) groups[root] = [];
    groups[root].push(list[g]);
  }

  var byId = {};
  for (var rootId in groups) {
    if (!Object.prototype.hasOwnProperty.call(groups, rootId)) continue;
    var group = groups[rootId];
    group.sort(function (x, y) {
      if (x.rowIndex !== y.rowIndex) return x.rowIndex - y.rowIndex;
      if (x.studentId < y.studentId) return -1;
      if (x.studentId > y.studentId) return 1;
      return 0;
    });

    var inGroup = group.length >= 2;
    var working = {};
    var received = {};
    var given = {};
    for (var gi = 0; gi < group.length; gi++) {
      var gm = group[gi];
      working[gm.studentId] = gm.remaining;
      received[gm.studentId] = [];
      given[gm.studentId] = [];
    }

    if (inGroup) {
      for (var r = 0; r < group.length; r++) {
        var recv = group[r];
        if (working[recv.studentId] >= 0) continue;
        var need = -working[recv.studentId];
        for (var d = 0; d < group.length && need > 0; d++) {
          var donor = group[d];
          if (donor.studentId === recv.studentId) continue;
          if (working[donor.studentId] <= 0) continue;
          var give = Math.min(need, working[donor.studentId]);
          working[donor.studentId] -= give;
          working[recv.studentId] += give;
          need -= give;
          received[recv.studentId].push({ name: donor.name, count: give });
          given[donor.studentId].push({ name: recv.name, count: give });
        }
      }
    }

    var groupIds = [];
    for (var idn = 0; idn < group.length; idn++) groupIds.push(group[idn].studentId);

    for (var k = 0; k < group.length; k++) {
      var person = group[k];
      var adjusted = working[person.studentId];
      var shortage = inGroup && adjusted < 0 ? -adjusted : 0;
      var notes = [];
      var recList = received[person.studentId];
      var givList = given[person.studentId];
      if (recList.length) {
        notes.push(
          recList
            .map(function (t) {
              return t.name + 'から' + formatShareCount_(t.count) + '回';
            })
            .join('、')
        );
      }
      if (givList.length) {
        notes.push(
          givList
            .map(function (t) {
              return t.name + 'へ' + formatShareCount_(t.count) + '回';
            })
            .join('、')
        );
      }
      var oneSided = directed[person.studentId].oneSided;
      if (oneSided.length) notes.push('相互未記載: ' + oneSided.join('、'));
      var unmatched = directed[person.studentId].unmatched;
      if (unmatched.length) notes.push('該当なし: ' + unmatched.join('、'));

      byId[person.studentId] = {
        adjusted: adjusted,
        parentRemaining: inGroup ? Math.max(0, adjusted) : adjusted,
        shortage: shortage,
        inGroup: inGroup,
        shareText: notes.join(' / '),
        groupIds: inGroup ? groupIds : [person.studentId]
      };
    }
  }

  return { byId: byId };
}

function summaryShareHeaders_() {
  return [
    'studentId',
    '氏名',
    '振替発生回数',
    '振替消化回数',
    '残振替回数',
    '最終集計日時',
    '兄弟融通',
    '兄弟不足',
    '融通後残'
  ];
}

function ensureMasterSiblingColumn_() {
  var sh = getSpreadsheet_().getSheetByName(CONFIG.SHEET.MASTER);
  if (!sh) return;
  var col = CONFIG.MASTER_COL.SIBLINGS;
  var header = String(sh.getRange(1, col).getValue() || '').trim();
  if (!header) sh.getRange(1, col).setValue('兄弟');
}

function loadSummaryRawByStudentId_() {
  var sh = getSpreadsheet_().getSheetByName(CONFIG.SHEET.SUMMARY);
  var map = {};
  if (!sh) return map;
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return map;
  var header = values[0].map(function (h) {
    return String(h || '').trim();
  });
  var remCol = header.indexOf('残振替回数');
  if (remCol < 0) remCol = CONFIG.SUMMARY_COL.REMAINING - 1;
  var updatedCol = header.indexOf('最終集計日時');
  if (updatedCol < 0) updatedCol = CONFIG.SUMMARY_COL.UPDATED_AT - 1;
  for (var i = 1; i < values.length; i++) {
    var id = String(values[i][0] || '').trim();
    if (!id) continue;
    map[id] = {
      remaining: values[i][remCol],
      updated: values[i][updatedCol]
    };
  }
  return map;
}

function computeSiblingShareFromBooks_() {
  var master = loadMasterRecords_();
  var rawById = loadSummaryRawByStudentId_();
  var members = [];
  for (var i = 0; i < master.length; i++) {
    var m = master[i];
    var raw = rawById[m.studentId];
    var rem = raw ? toRemainingNumber_(raw.remaining) : null;
    if (rem === null) rem = Number(m.openingBalance) || 0;
    members.push({
      studentId: m.studentId,
      name: m.name,
      rowIndex: m.rowIndex,
      remaining: rem,
      siblingField: m.siblingField || ''
    });
  }
  return { master: master, rawById: rawById, share: buildSiblingShare_(members) };
}

/**
 * 苗字がちょうど2人のときだけ、空欄（または相手の名前だけ）の兄弟列を相互に入れる。
 * 3人以上・0人・1人のときは書かない。
 * @returns {string[]}
 */
function seedSiblingFamilyPair_(familyName) {
  ensureMasterSiblingColumn_();
  var master = loadMasterRecords_();
  var hits = [];
  for (var i = 0; i < master.length; i++) {
    var normalized = normalizeNameForMatch_(master[i].name);
    var first = normalized.split(' ')[0];
    var compact = compactNameForMatch_(master[i].name);
    if (first === familyName || compact.indexOf(familyName) === 0) hits.push(master[i]);
  }
  if (hits.length !== 2) {
    return [familyName + ': ' + hits.length + '人のため未登録'];
  }

  var sh = getSpreadsheet_().getSheetByName(CONFIG.SHEET.MASTER);
  var col = CONFIG.MASTER_COL.SIBLINGS;
  var notes = [];
  var pair = [
    { self: hits[0], partner: hits[1] },
    { self: hits[1], partner: hits[0] }
  ];
  for (var p = 0; p < pair.length; p++) {
    var current = String(pair[p].self.siblingField || '').trim();
    var partnerName = pair[p].partner.name;
    if (!current) {
      sh.getRange(pair[p].self.rowIndex, col).setValue(partnerName);
      notes.push(pair[p].self.name + ' ← ' + partnerName);
      continue;
    }
    if (compactNameForMatch_(current) === compactNameForMatch_(partnerName)) {
      notes.push(pair[p].self.name + ': 登録済み');
      continue;
    }
    notes.push(pair[p].self.name + ': 兄弟列に別の記載があるため未変更');
  }
  return notes;
}

function seedKnownSiblingPairs_() {
  var lines = [];
  var families = ['船山', '山下'];
  for (var i = 0; i < families.length; i++) {
    var part = seedSiblingFamilyPair_(families[i]);
    for (var j = 0; j < part.length; j++) lines.push(part[j]);
  }
  return lines.join('\n');
}

function seedKnownSiblingPairsMenu_() {
  var msg = seedKnownSiblingPairs_();
  try {
    refreshAttendance_();
    msg += '\n\n振替残と名簿を更新しました。';
  } catch (e) {
    msg += '\n\n集計の更新に失敗しました: ' + (e && e.message ? e.message : e);
  }
  SpreadsheetApp.getUi().alert(msg);
}
