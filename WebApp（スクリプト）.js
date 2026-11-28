/**
 * 保護者向け閲覧（トークンURL）
 * ・HTML: 従来どおり ?token=…
 * ・JSON API（Next.js 等）: ?token=…&format=json
 */

function doGet(e) {
  try {
    return doGetMain_(e);
  } catch (err) {
    if (e && e.parameter && String(e.parameter.format || '').toLowerCase() === 'json') {
      return renderJsonError_(String(err));
    }
    return HtmlService.createHtmlOutput(
      '<h2 style="color:red">エラーが発生しました</h2><pre>' +
        String(err) +
        '\n' +
        (err.stack || '') +
        '</pre>'
    )
      .setTitle('エラー')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
}

function isJsonRequest_(e) {
  if (!e || !e.parameter) return false;
  return String(e.parameter.format || '').toLowerCase() === 'json';
}

function doGetMain_(e) {
  var model = buildStudentViewModel_(e);
  if (isJsonRequest_(e)) {
    return renderJsonFromModel_(model);
  }
  return renderHtmlFromModel_(model);
}

/**
 * 画面テンプレート・JSON API 共通のデータ組み立て（計算ロジックは従来どおり）
 */
function buildStudentViewModel_(e) {
  var rawKey = '';
  if (e && e.parameter && e.parameter.token) {
    rawKey = String(e.parameter.token);
  }

  var reservationUrl = resolveReservationUrl_();
  var logoUrl = getSurgeAssetUrl_('kamakura-green-logo.png');
  var bearLeftUrl = getSurgeAssetUrl_('bear-left.png');
  var bearRightUrl = getSurgeAssetUrl_('bear-right.png');

  var base = {
    error: '',
    name: '',
    remainingMain: '',
    remainingSuffix: '',
    remainingHasUnit: false,
    updated: '',
    reservationUrl: reservationUrl,
    definitionHtml: '',
    logoUrl: logoUrl,
    bearLeftUrl: bearLeftUrl,
    bearRightUrl: bearRightUrl,
    members: []
  };

  if (!String(rawKey).trim()) {
    base.error = 'token が指定されていません。';
    return base;
  }

  var master = loadMasterRecords_();
  var st = findStudentByPublicKey_(master, rawKey);
  if (!st) {
    base.error = '無効なURLです。';
    return base;
  }

  var packed = buildSiblingViewForStudent_(st.studentId);
  var remParts = buildRemainingParts_(packed.remaining);

  base.error = '';
  base.name = packed.name;
  base.displayName = packed.displayName;
  base.remainingMain = remParts.main;
  base.remainingSuffix = remParts.suffix;
  base.remainingHasUnit = remParts.hasUnit;
  base.updated = packed.updated;
  base.definitionHtml = getMakeupDefinitionHtml_();
  base.members = packed.members;
  return base;
}

/**
 * 兄弟グループなら全員の保護者向け残数。単独なら本人の残（マイナスもそのまま）。
 */
function buildSiblingViewForStudent_(studentId) {
  var books = computeSiblingShareFromBooks_();
  var master = books.master;
  var share = books.share.byId;
  var info = share[studentId];
  var ids = info && info.groupIds && info.groupIds.length ? info.groupIds : [studentId];
  var byMasterId = {};
  for (var i = 0; i < master.length; i++) byMasterId[master[i].studentId] = master[i];

  var members = [];
  var names = [];
  for (var j = 0; j < ids.length; j++) {
    var id = ids[j];
    var st = byMasterId[id];
    var memberInfo = share[id];
    if (!st || !memberInfo) continue;
    var show = memberInfo.inGroup ? memberInfo.parentRemaining : memberInfo.adjusted;
    var parts = buildRemainingParts_(show);
    names.push(st.name);
    var raw = books.rawById[id];
    members.push({
      name: st.name,
      remainingMain: parts.main,
      remainingSuffix: parts.suffix,
      remainingHasUnit: parts.hasUnit,
      updated: raw && raw.updated instanceof Date ? formatDateTimeDisplay_(raw.updated) : ''
    });
  }

  var self = share[studentId];
  var selfShow = self ? (self.inGroup ? self.parentRemaining : self.adjusted) : null;
  var selfRaw = books.rawById[studentId];
  var updated = '—';
  if (selfRaw) {
    updated =
      selfRaw.updated instanceof Date
        ? formatDateTimeDisplay_(selfRaw.updated)
        : String(selfRaw.updated || '—');
  }
  var selfName = byMasterId[studentId] ? byMasterId[studentId].name : names[0] || '';
  return {
    name: selfName,
    displayName: names.length > 1 ? names.join('・') : selfName,
    remaining: selfShow,
    updated: updated,
    members: members
  };
}

function renderJsonFromModel_(m) {
  var payload = {
    ok: !m.error,
    error: m.error || '',
    name: m.name,
    remainingMain: m.remainingMain,
    remainingSuffix: m.remainingSuffix,
    remainingHasUnit: m.remainingHasUnit,
    updated: m.updated,
    reservationUrl: m.reservationUrl,
    definitionHtml: m.definitionHtml,
    assets: {
      logoUrl: m.logoUrl,
      bearLeftUrl: m.bearLeftUrl,
      bearRightUrl: m.bearRightUrl
    },
    members: m.members || []
  };
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

function renderJsonError_(message) {
  var payload = {
    ok: false,
    error: message,
    name: '',
    remainingMain: '',
    remainingSuffix: '',
    remainingHasUnit: false,
    updated: '',
    reservationUrl: '',
    definitionHtml: '',
    assets: { logoUrl: '', bearLeftUrl: '', bearRightUrl: '' },
    members: []
  };
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

function renderHtmlFromModel_(m) {
  var tpl = getWebTemplate_();
  var headerName = m.members && m.members.length > 1 ? m.displayName || m.name : m.name;
  tpl.data = {
    error: m.error,
    name: headerName,
    remainingMain: m.remainingMain,
    remainingSuffix: m.remainingSuffix,
    remainingHasUnit: m.remainingHasUnit,
    updated: m.updated,
    reservationUrl: m.reservationUrl,
    definitionHtml: m.definitionHtml,
    members: m.members || []
  };
  tpl.logoUrl = m.logoUrl;
  tpl.bearLeftUrl = m.bearLeftUrl;
  tpl.bearRightUrl = m.bearRightUrl;
  return tpl
    .evaluate()
    .setTitle('鎌倉グリーン｜振替残数')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * 振替残数表示：数値なら「大きい数字＋小さい回」、それ以外は1要素のみ
 */
function buildRemainingParts_(remaining) {
  var raw = remaining;
  if (raw === null || raw === undefined || raw === '') {
    return { main: '—', suffix: '', hasUnit: false };
  }
  if (typeof raw === 'number' && !isNaN(raw)) {
    var s = raw % 1 === 0 ? String(raw) : String(raw);
    return { main: s, suffix: '回', hasUnit: true };
  }
  var str = String(raw).trim();
  if (str === '—' || str === '未集計') {
    return { main: str, suffix: '', hasUnit: false };
  }
  if (/^-?\d+(\.\d+)?$/.test(str)) {
    return { main: str, suffix: '回', hasUnit: true };
  }
  return { main: str, suffix: '', hasUnit: false };
}

/**
 * 設定シートの「予約ページURL」優先。未設定なら鎌倉グリーンの振替予約（reserva.be）
 */
function resolveReservationUrl_() {
  var u = String(getSetting_(CONFIG.SETTINGS_KEYS.RESERVATION_URL, '') || '').trim();
  if (u) {
    return u;
  }
  return CONFIG.DEFAULT_RESERVATION_URL;
}

/** 振替残数の定義（HTML。format=json 用・改行付き・左揃え想定） */
function getMakeupDefinitionHtml_() {
  return (
    '<p class="mb-3 leading-relaxed">レギュラーレッスンを欠席した場合、<br>または雨天などでレッスンが中止になった場合に、<br>振替がたまります。</p>' +
    '<p class="mb-3 leading-relaxed">振替予約した日に<strong>出席した時点</strong>で、<br>残数が<span class="whitespace-nowrap">1つ</span>減ります。</p>' +
    '<p class="mb-0 leading-relaxed font-medium text-emerald-900">※ 予約しただけでは減りません。<br>必ずレッスンへ出席してください。</p>'
  );
}

function formatDateTimeDisplay_(d) {
  /** H:mm … 時は先頭ゼロなし（例: 2026-04-11 8:00） */
  return Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM-dd H:mm');
}

function getWebTemplate_() {
  return HtmlService.createTemplateFromFile('WebApp');
}

/**
 * Surge のベースURL（設定の styles.css のパスから算出）
 */
function getSurgeBaseUrl_() {
  var fromSheet = getSetting_(CONFIG.SETTINGS_KEYS.SURGE_STYLESHEET, '');
  var css = fromSheet && String(fromSheet).trim() ? String(fromSheet).trim() : CONFIG.SURGE_STYLESHEET_URL;
  if (/styles\.css\s*$/i.test(css)) {
    return css.replace(/styles\.css\s*$/i, '');
  }
  var slash = css.lastIndexOf('/');
  if (slash >= 0) {
    return css.substring(0, slash + 1);
  }
  return css;
}

/**
 * Surge に置いた画像など（ロゴ・ベア）
 */
function getSurgeAssetUrl_(filename) {
  var base = getSurgeBaseUrl_();
  if (base.slice(-1) !== '/') {
    base += '/';
  }
  return base + filename;
}
