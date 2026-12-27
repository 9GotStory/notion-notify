/**
 * JSON API ของหน้าตั้งค่าผู้ดูแล — UI อยู่บน GitHub Pages (web/admin/) เรียกผ่าน fetch
 *
 * โมเดล: deployment นี้เป็น API ล้วน deploy แบบ "Execute as: Me + Anyone (anonymous)"
 * ทุกคำขอต้องมี token ตรงกับ Script Property ADMIN_TOKEN (fail-closed — ยังไม่ตั้งหรือสั้นกว่า 32 ตัวอักษร = ใช้รหัสกลางไม่ได้)
 * หน้าเว็บเรียก deployment นี้โดยตรงด้วย POST (body เป็น JSON)
 * เปิด URL นี้ด้วย browser เอง (ไม่มี apiAction) =  meta-refresh ไปหน้า admin บน GitHub Pages
 *
 * ทำไมต้องเป็นโปรเจกต์แยกจากโปรเจกต์หลัก: doGet/doPost เป็น entry point ระดับโปรเจกต์ การแยกไว้ทำให้
 * webhook หลัก (ต้อง anonymous ให้ LINE ยิงเข้า) กับ API นี้ (มี token คุมทุกคำขอ) แยกระดับ deployment กันได้
 * โปรเจกต์นี้ไม่มี LINE_CHANNEL_ACCESS_TOKEN (ตั้งใจ — แม้ ADMIN_TOKEN รั่ว เสียเพียงสิทธิ์แก้ชีต config)
 */

const ADMIN_PAGE_URL = 'https://9gotstory.github.io/notion-notify/web/admin/';
// Apps Script ไม่เห็น IP ผู้เรียก จึงจำกัดการเดารายคนไม่ได้ และการล็อกรหัสกลางจะเปิดช่องให้คนนอกแกล้งล็อก
// ใช้ความยาวรหัสกันการเดาแทน (ค่าเดียวกับ ADMIN_TOKEN_MIN_LENGTH ใน apps/main/Security.gs)
const ADMIN_TOKEN_MIN_LENGTH = 32;
const MAX_JSON_PARAM_LENGTH = 5000; // จำกัด JSON ซ้อนในคำขอ admin — payload จริง (settings/approvers) < 2KB
const REPORT_DATA_SOURCE_CACHE_ = {};

// ---------- Router ----------

function doGet(e) {
  const params = (e && e.parameter) || {};
  if (params.apiAction) {
    const result = handleAdminApiRequest_(params);
    // JSONP สำรองกรณี CORS โดนบล็อก — รูปแบบเดียวกับ Webhook.gs ของโปรเจกต์หลัก
    if (params.callback && /^[A-Za-z0-9_.]{1,64}$/.test(params.callback)) {
      return ContentService
        .createTextOutput(params.callback + '(' + JSON.stringify(result) + ');')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return jsonOutput_(result);
  }
  // เปิดด้วย browser เอง — หน้า UI ย้ายไป GitHub Pages แล้ว พาตามไป (ลิงก์ที่คน bookmark ไว้ไม่ตาย)
  return HtmlService.createHtmlOutput(
    '<!DOCTYPE html><html lang="th"><head><meta charset="utf-8">' +
    '<meta http-equiv="refresh" content="0; url=' + ADMIN_PAGE_URL + '">' +
    '<title>ระบบแจ้งเตือนปฏิทิน — หน้าตั้งค่า</title></head>' +
    '<body style="font-family:sans-serif;padding:48px 24px;text-align:center;color:#333;line-height:1.8">' +
    '<p style="font-size:16px;font-weight:600">หน้าตั้งค่าย้ายไปที่ใหม่แล้ว — กำลังพาไป</p>' +
    '<p style="font-size:14px"><a href="' + ADMIN_PAGE_URL + '" style="color:#0F6E56">' + ADMIN_PAGE_URL + '</a></p>' +
    '<p style="font-size:12px;color:#999">URL นี้เป็น endpoint ของ API (เรียกพร้อม apiAction + token)</p>' +
    '</body></html>'
  );
}

function doPost(e) {
  try {
    const params = JSON.parse(e.postData.contents) || {};
    return jsonOutput_(handleAdminApiRequest_(params));
  } catch (err) {
    console.error(err);
    return jsonOutput_({ ok: false, code: 'INVALID_REQUEST', error: 'คำขอไม่ถูกต้องหรือหมดอายุแล้ว' });
  }
}

function jsonOutput_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function adminSpreadsheetId_() {
  const id = String(PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || '').trim();
  if (!/^[A-Za-z0-9_-]{20,}$/.test(id)) {
    throw new Error('ยังไม่ได้ตั้งค่า SPREADSHEET_ID ใน Script Properties');
  }
  return id;
}

// ข้อความที่ขึ้นต้นด้วย = ถูกชีตตีความเป็นสูตร ค่าจากภายนอก (เช่น ชื่อ LINE) จึงสั่งให้ชีตของเราทำงานได้
// เติม ' นำหน้าเพื่อบังคับเป็นข้อความ (ชีตไม่แสดงและไม่คืน ' ตอนอ่าน) — อ่านแล้วเขียนกลับจึงต้องผ่านที่นี่ซ้ำ
// ตัวเลขติดลบ/มีเครื่องหมายบวกยังเป็นตัวเลขตามเดิม (คู่กับ sheetText_ ใน apps/main/Security.gs)
function adminSheetText_(value) {
  return typeof value === 'string' && /^[=+\-@]/.test(value) && isNaN(Number(value)) ? "'" + value : value;
}

/** ใช้กับทุกแถวที่เขียนลงชีต (มี contract ใน scripts/check-syntax.js บังคับ) */
function adminSheetRow_(values) {
  return values.map(value => adminSheetText_(value));
}

function adminSecureEqual_(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- ล็อกอินผู้ดูแลด้วย LINE (ทางเลือกที่ยืดหยุ่นกว่าการแจกรหัส ADMIN_TOKEN) ----------
// เพิ่ม/ถอดสิทธิ์ = แก้คีย์ admin_staff ในชีต Settings (ชื่อต้นคั่นลูกน้ำ) — ไม่ต้องเปลี่ยนรหัสกลาง
// ADMIN_TOKEN ยังใช้ได้เป็นทางกู้ฉุกเฉินเมื่อ LINE/การผูกบัญชีมีปัญหา

// ตรวจ LINE access token กับ LINE โดยตรง — แบบเดียวกับ verifyLineToken_ ของโปรเจกต์หลัก
// (ใช้เฉพาะ token ผู้ใช้ ไม่ต้องถือ LINE_CHANNEL_ACCESS_TOKEN — คุณสมบัติเดิมของโปรเจกต์นี้คงเดิม)
// แคชผลตรวจราย token 120 วินาที — หน้าผู้ดูแลยิงต่อเนื่องหลาย action ไม่ต้องจ่าย 2 round-trip ทุกครั้ง

// LINE ขัดข้องชั่วคราว (เน็ตหลุด/5xx จาก api.line.me) — ต่างจาก token ตาย: ไม่ใช่ความผิดของผู้ใช้
// ผู้ใช้ลองใหม่ได้ทันที ห้ามเคลียร์เซสชันหรือชวนให้ล็อกอินใหม่
function lineUnavailableError_() {
  const err = new Error('ระบบ LINE ขัดข้องชั่วคราว กรุณาลองอีกครั้ง');
  err.publicCode = 'LINE_UNAVAILABLE';
  return err;
}

// คีย์แคชผลตรวจ token — hash ของ token ผสม channel id (เปลี่ยน LOGIN_CHANNEL_ID แคชเก่าต้องตายไปด้วย)
// ไม่มี token ดิบในคีย์/ค่าแคช (ข้อมูลรับรองไม่ควรนอนรอในที่ที่ log/ดีบักจับได้)
function adminLineTokenCacheKey_(accessToken, channelId) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, accessToken, Utilities.Charset.UTF_8);
  return 'lineauth_' + channelId + '_' + Utilities.base64EncodeWebSafe(digest).replace(/=+$/, '');
}

function verifyAdminLineToken_(accessToken) {
  // อ่าน LOGIN_CHANNEL_ID ก่อนทุกอย่าง — ค่าหายต้องแจ้งก่อนเรื่องอื่น และใช้ scope คีย์แคชด้วย
  const expectedChannelId = String(PropertiesService.getScriptProperties().getProperty('LOGIN_CHANNEL_ID') || '').trim();
  if (!expectedChannelId) {
    const err = new Error('ยังไม่ได้ตั้งค่า LOGIN_CHANNEL_ID ใน Script Properties ของโปรเจกต์นี้');
    err.publicCode = 'UNCONFIGURED';
    throw err;
  }
  // token ตัวเดิมผ่านไปแล้วในรอบ 120 วินาที ไม่ต้องยิง LINE ใหม่ — ผลล้มเหลวไม่แคช (token หมุนเวียนเร็ว)
  // ส่วนการถอนสิทธิ์ admin_staff/ทำเนียบ ตรวจทุกครั้งอยู่แล้วไม่ผ่านแคชนี้
  const cacheKey = adminLineTokenCacheKey_(accessToken, expectedChannelId);
  try {
    const cached = CacheService.getScriptCache().get(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.userId) return { userId: parsed.userId, displayName: parsed.displayName || '' };
    }
  } catch (err) { /* แคชอ่านไม่ได้ = ไปตรวจกับ LINE ตามปกติ */ }
  let verifyResp;
  try {
    verifyResp = UrlFetchApp.fetch(
      'https://api.line.me/oauth2/v2.1/verify?access_token=' + encodeURIComponent(accessToken),
      { muteHttpExceptions: true }
    );
  } catch (err) {
    throw lineUnavailableError_(); // เน็ตหลุด/ไปถึง api.line.me ไม่ได้เลย
  }
  if (verifyResp.getResponseCode() >= 500) throw lineUnavailableError_();
  if (verifyResp.getResponseCode() >= 300) {
    throw new Error('เซสชัน LINE หมดอายุ กรุณาเข้าสู่ระบบใหม่'); // 400 = หมดอายุ/ถูกเพิกถอน/format ผิด
  }
  let verified;
  try {
    verified = JSON.parse(verifyResp.getContentText());
  } catch (err) {
    throw lineUnavailableError_();
  }
  if (!verified.expires_in || verified.expires_in <= 0) throw new Error('เซสชัน LINE หมดอายุ กรุณาเข้าสู่ระบบใหม่');
  // กัน token ที่ออกจากแอปคนละตัว — LOGIN_CHANNEL_ID ต้องตรงกับ channel ของเรา
  if (String(verified.client_id || '') !== expectedChannelId) {
    throw new Error('ไม่สามารถยืนยันตัวตนได้ กรุณาติดต่อผู้ดูแลระบบ');
  }
  let profileResp;
  try {
    profileResp = UrlFetchApp.fetch('https://api.line.me/v2/profile', {
      headers: { Authorization: 'Bearer ' + accessToken },
      muteHttpExceptions: true,
    });
  } catch (err) {
    throw lineUnavailableError_();
  }
  if (profileResp.getResponseCode() >= 500) throw lineUnavailableError_();
  if (profileResp.getResponseCode() >= 300) throw new Error('อ่านข้อมูลโปรไฟล์ LINE ไม่สำเร็จ ลองอีกครั้ง');
  let profile;
  try {
    profile = JSON.parse(profileResp.getContentText());
  } catch (err) {
    throw lineUnavailableError_();
  }
  const verifiedProfile = { userId: String(profile.userId || ''), displayName: String(profile.displayName || '') };
  try {
    CacheService.getScriptCache().put(cacheKey, JSON.stringify(verifiedProfile),
      Math.min(120, verified.expires_in)); // ไม่เกินอายุจริงของ token
  } catch (err) { /* เขียนแคชไม่ได้ = ตรวจทุกครั้งตามเดิม ไม่เป็นไร */ }
  return verifiedProfile;
}

// รายชื่อผู้ดูแลจาก Settings คีย์ admin_staff — เก็บแบบ "ชื่อ สกุล" คั่นลูกน้ำ/ไปป์/บรรทัด
// (ตาม convention เดียวกับ second_approvers; ใช้ชื่อเต็มเพราะชื่อต้นซ้ำกันได้ = คนละคนได้สิทธิ์กันมั่ว)
// ยุบช่องว่างซ้ำในแต่ละรายชื่อให้เหลือช่องเดียวเหมือน staffKey_ ฝั่ง main — เซมแนติก isAdminStaffKey_
function adminStaffNameSet_(raw) {
  return new Set(String(raw || '').split(/[,|\n]/)
    .map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean));
}

// หาเจ้าของ LINE userId ในทำเนียบ Staff: ต้องผูกแล้ว (APPROVED) และยัง ACTIVE
// คืนคีย์ตัวตน "ชื่อ สกุล" ของคนนั้น หรือ null
// (layout คอลัมน์เดียวกับ readReportStaff_ / readStaffRoster_ ฝั่ง main: คำนำหน้า=1, ชื่อต้น=2, สกุล=3,
//  userId=6, สถานะบุคลากร=11, สถานะการผูก=12 — นับแบบ 1-based)
function findAdminStaffByLineUserId_(userId) {
  const sheet = getSheet_('Staff');
  const lastRow = sheet.getLastRow();
  const data = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 12).getDisplayValues() : [];
  const row = data.find(r =>
    String(r[5]).trim() === String(userId || '').trim() &&
    String(r[10] || '').trim().toUpperCase() === 'ACTIVE' &&
    String(r[11] || '').trim().toUpperCase() === 'APPROVED' &&
    String(r[1]).trim() && String(r[2]).trim());
  return row ? (String(row[1]).trim() + ' ' + String(row[2]).trim()).replace(/\s+/g, ' ') : null;
}

// apiAction: admin_login — ล็อกอินด้วย LINE token (ไม่ผ่านด่าน authenticateAdmin_)
// คืนชื่อ-สกุลผู้ใช้ให้หน้าเว็บแสดงว่าล็อกอินเป็นใคร
function api_adminLogin_(params) {
  const accessToken = String((params && params.accessToken) || '').trim();
  if (!accessToken) return { ok: false, code: 'INVALID_REQUEST', error: 'ไม่ได้แนบข้อมูลยืนยันจาก LINE' };
  let profile;
  try {
    profile = verifyAdminLineToken_(accessToken);
  } catch (err) {
    return { ok: false, code: err.publicCode || 'UNAUTHORIZED', error: err.message };
  }
  const actor = adminActorFromLineProfile_(profile);
  if (!actor) return { ok: false, code: 'UNAUTHORIZED', error: 'บัญชี LINE นี้ยังไม่ได้รับสิทธิ์ผู้ดูแลระบบ' };
  return { ok: true, actor: actor.label, via: 'line' };
}

// ผู้ทำรายการ: id ลง AuditLog, label ลงช่องที่คนอ่านในชีต
// รหัสกลางใช้ร่วมกันหลายคน จึงระบุได้แค่ว่าเป็น "ผู้ดูแลระบบ" — ต้องล็อกอินด้วย LINE จึงรู้ว่าใคร
const SHARED_TOKEN_ACTOR = { id: 'admin', label: 'ผู้ดูแลระบบ' };

/** คืนผู้ทำรายการเมื่อบัญชี LINE นี้มีสิทธิ์ผู้ดูแล ไม่มีสิทธิ์ = จดความพยายามแล้วคืน null */
function adminActorFromLineProfile_(profile) {
  const staffKey = findAdminStaffByLineUserId_(profile.userId);
  if (staffKey && adminStaffNameSet_(api_getSettings().admin_staff).has(staffKey)) {
    return { id: profile.userId + ' (' + staffKey + ')', label: staffKey };
  }
  recordAdminAuthFailure_(profile.userId);
  return null;
}

// ตรวจสิทธิ์ทุกคำขอ — fail-closed ทุกกรณี (คืน { actor } ถ้าผ่าน, { error } ถ้าไม่ผ่าน)
// สองทาง: รหัสกลาง ADMIN_TOKEN (ต้องยาวพอ) หรือ LINE token ของผู้ได้รับสิทธิ์
function authenticateAdmin_(params) {
  const accessToken = String(params.accessToken || '').trim();
  if (accessToken) {
    try {
      const profile = verifyAdminLineToken_(accessToken);
      const actor = adminActorFromLineProfile_(profile);
      if (actor) return { actor: actor };
    } catch (err) {
      // LINE ขัดข้องชั่วคราว ≠ ไม่มีสิทธิ์ — คืน code ต่างออกไป ให้หน้าเว็บโชว์ "ลองอีกครั้ง"
      // โดยไม่ล้างเซสชัน (api.js ล้างเฉพาะ UNAUTHORIZED/UNCONFIGURED)
      if (err && err.publicCode === 'LINE_UNAVAILABLE') {
        return { error: { ok: false, code: 'LINE_UNAVAILABLE', error: err.message } };
      }
      /* ตกไปที่ปฏิเสธด้านล่าง */
    }
    return { error: { ok: false, code: 'UNAUTHORIZED', error: 'เซสชัน LINE หมดอายุหรือไม่มีสิทธิ์ผู้ดูแล — กรุณาเข้าสู่ระบบใหม่' } };
  }
  const expected = String(PropertiesService.getScriptProperties().getProperty('ADMIN_TOKEN') || '').trim();
  if (expected.length < ADMIN_TOKEN_MIN_LENGTH) {
    return { error: {
      ok: false, code: 'UNCONFIGURED',
      error: 'ยังไม่ได้ตั้ง ADMIN_TOKEN หรือตั้งไว้สั้นกว่า ' + ADMIN_TOKEN_MIN_LENGTH + ' ตัวอักษร — เปิดโปรเจกต์ Apps Script นี้ > Project Settings > Script Properties > ตั้ง ADMIN_TOKEN ใหม่ แล้วลองอีกครั้ง',
    } };
  }
  const given = String(params.token || '');
  if (!adminSecureEqual_(given, expected)) {
    if (given) recordAdminAuthFailure_(''); // ไม่ส่งรหัสมาเลย = ยังไม่ล็อกอิน ไม่ใช่การเดารหัส
    return { error: { ok: false, code: 'UNAUTHORIZED', error: 'รหัสผู้ดูแลไม่ถูกต้อง — กรุณาตรวจสอบอีกครั้งหรือติดต่อผู้ดูแลระบบ' } };
  }
  return { actor: SHARED_TOKEN_ACTOR };
}

// ---------- AuditLog (ชีตเดียวกับโปรเจกต์หลัก ดู appendAuditEvent_ ใน apps/main/Security.gs) ----------

const ADMIN_AUDIT_SHEET = 'AuditLog';
const ADMIN_AUDIT_VALUE_MAX = 5000;
const ADMIN_AUTH_FAILURE_WINDOW_SECONDS = 600;

function adminAuditSheet_() {
  const ss = SpreadsheetApp.openById(adminSpreadsheetId_());
  let sheet = ss.getSheetByName(ADMIN_AUDIT_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(ADMIN_AUDIT_SHEET);
    sheet.getRange(1, 1, 2, 7).setValues([
      ['ประวัติการเปลี่ยนแปลงระบบลา', '', '', '', '', '', ''],
      ['เวลา', 'Request ID', 'ผู้ดำเนินการ', 'การกระทำ', 'รายการ', 'ก่อน', 'หลัง'],
    ]);
    sheet.hideSheet();
  }
  return sheet;
}

/** before/after เป็น object (จดเป็น JSON จึงไม่ถูกตีความเป็นสูตร) หรือ null เมื่อเป็นการเพิ่ม/ลบ */
function appendAdminAudit_(actor, action, entity, before, after, requestId) {
  const encode = value => (value ? JSON.stringify(value).substring(0, ADMIN_AUDIT_VALUE_MAX) : '');
  adminAuditSheet_().appendRow(adminSheetRow_([
    new Date(), String(requestId || ''), actor.id, 'admin.' + action, entity, encode(before), encode(after),
  ]));
}

/** จับคู่ค่าของแถวกับชื่อคอลัมน์ ให้อ่าน AuditLog ได้โดยไม่ต้องเปิดชีตต้นทางเทียบ */
function auditRow_(columns, values) {
  return columns.reduce((record, column, i) => Object.assign(record, { [column]: String(values[i] == null ? '' : values[i]) }), {});
}

/**
 * จดการเข้าหน้าผู้ดูแลที่ไม่ผ่าน — userId ว่าง = รหัสกลางผิด (ห้ามจดรหัสที่พิมพ์มา)
 * จดเฉพาะครั้งแรกของช่วง และครั้งที่ 5, 50, 500... เพื่อไม่ให้คนเดารหัสทำให้ชีตบวม
 * แถว login.alert ถูกโปรเจกต์หลักอ่านไปแจ้งผู้ดูแลทาง LINE (โปรเจกต์นี้ไม่มีสิทธิ์ส่ง LINE)
 */
function recordAdminAuthFailure_(userId) {
  try {
    const cache = CacheService.getScriptCache();
    const key = 'adminfail_' + (userId || 'token');
    const attempts = (Number(cache.get(key)) || 0) + 1;
    cache.put(key, String(attempts), ADMIN_AUTH_FAILURE_WINDOW_SECONDS);
    const alert = /^50*$/.test(String(attempts));
    if (attempts !== 1 && !alert) return;
    appendAdminAudit_({ id: userId || 'unknown' }, alert ? 'login.alert' : 'login.failed', 'webapp', null,
      { via: userId ? 'line' : 'token', attempts: attempts });
  } catch (err) {
    console.error('จดการเข้าระบบผู้ดูแลที่ไม่ผ่านไม่สำเร็จ: ' + err); // ห้ามกระทบผลการตรวจสิทธิ์
  }
}

// แปลง param ที่เป็น JSON string (object/array ผ่าน GET ได้) — throw เป็นข้อความไทยให้ router ครอบเป็น {ok:false}
function parseJsonParam_(raw, shape) {
  const text = String(raw || '');
  if (!text) throw new Error('ขาดข้อมูล (พารามิเตอร์ data)');
  if (text.length > MAX_JSON_PARAM_LENGTH) throw new Error('ข้อมูลยาวเกินกำหนด');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error('รูปแบบข้อมูล (JSON) ไม่ถูกต้อง');
  }
  if (shape === 'array' && !Array.isArray(parsed)) throw new Error('ต้องส่งข้อมูลเป็นรายการ (array)');
  if (shape === 'object' && (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null)) {
    throw new Error('ต้องส่งข้อมูลเป็น object');
  }
  return parsed;
}

// api_get* แบบหลายฟิลด์ (balances/quota_profiles) เดิมไม่มี ok เพราะ google.script.run แยก success/failure เอง
// — ตอนเป็น JSON API ต้องมี ok ทุก response จึงห่อให้ตรงนี้
function withOk_(result) {
  return Object.assign({ ok: true }, result || {});
}

// แผนที่ action → adapter: แปลง HTTP payload เป็น signature ของ api_*
// คำสั่งที่เขียนข้อมูลต้องรับ actor และเรียก appendAdminAudit_ ทุกตัว (มี test บังคับ)
const ADMIN_API = {
  get_overview: () => api_getOverview_(),
  get_settings: () => withOk_({ settings: api_getSettings() }),
  // validateSettings_ ตอบ {ok:false, errors:[...]} — พับเป็น error เดียวให้ client แสดงตรงๆ
  save_settings: (p, actor) => {
    const r = api_saveSettings(parseJsonParam_(p.data, 'object'), actor);
    return r.ok ? r : { ok: false, error: (r.errors || []).join(' · ') || 'บันทึกไม่สำเร็จ' };
  },
  get_holidays: () => withOk_({ holidays: api_getHolidays() }),
  add_holiday: (p, actor) => api_addHoliday(p.date, p.name, p.type, actor),
  delete_holiday: (p, actor) => api_deleteHoliday(p.row, p.version, actor),
  // รองรับ client รุ่นเดิมที่ยังส่ง limit และ client ใหม่ที่ส่ง page/pageSize
  get_logs: p => withOk_(api_getLogsPage(p.page, p.pageSize || p.limit)),
  get_leave_report: p => api_getLeaveReport(p.year, p.month),
  get_balances: () => withOk_(api_getBalances()),
  add_balance: (p, actor) => api_addBalance(p.yearBE, p.name, p.leaveType, p.carryIn, p.usedExtra, p.reason, p.requestId, actor),
  update_balance: (p, actor) => api_updateBalance(p.row, p.version, p.yearBE, p.name, p.leaveType, p.carryIn, p.usedExtra, p.reason, actor),
  delete_balance: (p, actor) => api_deleteBalance(p.row, p.version, actor),
  get_quota_profiles: () => withOk_(api_getQuotaProfiles()),
  add_quota_profile: (p, actor) => api_addQuotaProfile(p.yearBE, p.employmentType, p.leaveType, p.quota, p.note, actor),
  update_quota_profile: (p, actor) => api_updateQuotaProfile(p.row, p.version, p.yearBE, p.employmentType, p.leaveType, p.quota, p.note, actor),
  delete_quota_profile: (p, actor) => api_deleteQuotaProfile(p.row, p.version, actor),
  set_staff_position: (p, actor) => api_setStaffPosition(p.staffKey, p.position, actor),
  set_staff_employment_type: (p, actor) => api_setStaffEmploymentType(p.staffKey, p.employmentType, actor),
  approve_staff_binding: (p, actor) => api_reviewStaffBinding_(p.row, p.version, 'APPROVE', p.reason, actor),
  reject_staff_binding: (p, actor) => api_reviewStaffBinding_(p.row, p.version, 'REJECT', p.reason, actor),
  get_approvers: () => api_getApprovers_(),
  save_approvers: (p, actor) => api_saveApprovers_(parseJsonParam_(p.data, 'array'), p.version, actor),
};

function handleAdminApiRequest_(params) {
  // admin_login คือการล็อกอินเอง — ไม่ต้องผ่านด่าน authenticateAdmin_ (ตรวจภายในแล้ว)
  if (params.apiAction === 'admin_login') return api_adminLogin_(params);
  const auth = authenticateAdmin_(params);
  if (auth.error) return auth.error;
  const handler = ADMIN_API[params.apiAction];
  if (!handler) return { ok: false, error: 'ไม่รู้จัก action: ' + params.apiAction };
  try {
    return handler(params, auth.actor);
  } catch (err) {
    const publicError = publicAdminApiError_(err);
    console.error('Admin API ' + String(params.apiAction || '') + ' failed: ' + String(err && (err.stack || err)));
    return { ok: false, code: publicError.code, error: publicError.message };
  }
}

function publicAdminApiError_(err) {
  const message = String(err && err.message ? err.message : '');
  if (/^ยังไม่ได้ตั้งค่า (?:SPREADSHEET_ID|leave_database_id|NOTION_TOKEN_READONLY)/.test(message) ||
      /^ข้อมูล Notion มีมากกว่าเพดาน/.test(message)) {
    return { code: 'CONFIGURATION_REQUIRED', message: message.substring(0, 300) };
  }
  const unsafe = /Notion|UrlFetch|Exception|HTTP\s*\d|\{[\s\S]*\}|data[_ -]?source|database/i;
  if (!message || unsafe.test(message)) {
    return { code: 'UPSTREAM_ERROR', message: 'เชื่อมต่อระบบภายในไม่สำเร็จ กรุณาลองอีกครั้ง' };
  }
  return { code: 'INVALID_REQUEST', message: message.substring(0, 300) };
}

function getSheet_(name) {
  const ss = SpreadsheetApp.openById(adminSpreadsheetId_());
  const sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('ไม่พบชีตชื่อ ' + name + ' — โปรดตรวจสอบว่า SPREADSHEET_ID ถูกต้อง');
  return sheet;
}

function formatCell_(cell) {
  if (!cell) return '';
  return cell instanceof Date
    ? Utilities.formatDate(cell, 'Asia/Bangkok', 'yyyy-MM-dd')
    : String(cell).trim();
}

function rowVersion_(values) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify((values || []).map(v => String(v == null ? '' : v))),
    Utilities.Charset.UTF_8
  );
  return Utilities.base64EncodeWebSafe(digest).replace(/=+$/, '');
}

function requireCurrentRow_(sheet, rowNumber, width, expectedVersion) {
  const row = Number(rowNumber);
  if (!row || row < 3 || row > sheet.getLastRow()) throw new Error('ไม่พบรายการนี้แล้ว กรุณาโหลดข้อมูลใหม่');
  if (!expectedVersion) throw new Error('ข้อมูลรายการไม่มีเวอร์ชัน กรุณาโหลดข้อมูลใหม่');
  const values = sheet.getRange(row, 1, 1, width).getDisplayValues()[0];
  if (rowVersion_(values) !== String(expectedVersion)) {
    throw new Error('รายการนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดข้อมูลใหม่ก่อนบันทึก');
  }
  return row;
}

/** ลบแถวที่ยังตรงกับ version ที่ผู้ใช้เห็น พร้อมจดค่าที่หายไป — ต้องเรียกภายใน withAdminWriteLock_ */
function deleteAuditedRow_(sheet, rowNumber, version, columns, actor, action, entity) {
  const row = requireCurrentRow_(sheet, rowNumber, columns.length, version);
  const before = auditRow_(columns, sheet.getRange(row, 1, 1, columns.length).getDisplayValues()[0]);
  sheet.deleteRow(row);
  appendAdminAudit_(actor, action, entity, before, null);
}

function withAdminWriteLock_(callback) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('ระบบกำลังบันทึกข้อมูลอื่นอยู่ กรุณาลองอีกครั้ง');
  try { return callback(); } finally {
    try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
  }
}

// ---------- Settings ----------

const ADMIN_NOTIFY_LEAD_HOURS_DEFAULT = 2;
const ADMIN_NOTIFY_LEAD_HOURS_MIN = 0;
const ADMIN_NOTIFY_LEAD_HOURS_MAX = 12;
const ADMIN_NOTIFY_EARLIEST_TIME_DEFAULT = '04:00';
const ADMIN_SETTING_DESCRIPTIONS = {
  enabled: 'เปิด/ปิดระบบแจ้งเตือน (TRUE หรือ FALSE)',
  notify_time: 'เวลาส่งข้อความเช้าปกติ (เวลาไทย 24 ชม. HH:mm) — เพดานล่าสุดของวันเมื่อไม่มีงานเช้ามาดึงเวลาขึ้น',
  notify_lead_hours: 'ดึงเวลาส่งข้อความเช้าขึ้นก่อนงานแรกที่มีเวลาระบุกี่ชั่วโมง (จำนวนเต็ม 0-12; 0 หรือเว้นว่าง = ปิดการเลื่อนเวลา)',
  notify_earliest_time: 'เวลาส่งเช้าสุดที่ยอมให้ดึงเวลาขึ้นได้ในวันเดียวกัน (เวลาไทย 24 ชม. HH:mm, ต้องไม่เกิน notify_time)',
  notion_database_id: 'Database ID ของ "ปฏิทินการปฏิบัติงาน" ใน Notion',
  line_group_id: 'Group ID ที่ผู้ดูแลยืนยันแล้ว — จับคู่ด้วยรหัสใช้ครั้งเดียวจากเมนู ห้ามรับทุกข้อความใน webhook',
  message_format: 'รูปแบบข้อความเช้า: text หรือ flex',
  logs_retention_days: 'จำนวนวันที่เก็บชีต Logs: 30-3650 วัน (ค่าเริ่มต้น 90) — ลบอัตโนมัติวันละครั้ง ไม่กระทบ AuditLog/SecurityEvents',
  admin_staff: 'รายชื่อผู้ดูแลระบบ — "ชื่อ สกุล" คั่นลูกน้ำ (เช่น สมชาย ใจดี, สมหญิง มีสุข)',
};

function normalizeNotifyTime_(value) {
  const text = String(value == null ? '' : value).trim();
  const match = text.match(/^(\d{1,2}):([0-5]\d)(?::[0-5]\d(?:\.\d{1,3})?)?$/);
  if (!match || Number(match[1]) > 23) return text;
  return String(Number(match[1])).padStart(2, '0') + ':' + match[2];
}

function isStrictScheduleTime_(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || '').trim());
}

function scheduleTimeToMinutes_(hhmm) {
  const parts = String(hhmm).split(':');
  return Number(parts[0]) * 60 + Number(parts[1]);
}

function defaultEarliestNotifyTime_(defaultNotifyTime) {
  const normalized = normalizeNotifyTime_(defaultNotifyTime);
  if (isStrictScheduleTime_(normalized) &&
      scheduleTimeToMinutes_(normalized) < scheduleTimeToMinutes_(ADMIN_NOTIFY_EARLIEST_TIME_DEFAULT)) {
    return normalized;
  }
  return ADMIN_NOTIFY_EARLIEST_TIME_DEFAULT;
}

function api_getSettings() {
  const sheet = getSheet_('Settings');
  const lastRow = sheet.getLastRow();
  // google.script.run cannot send Date objects back to the browser. Time-formatted
  // notify_time / notify_earliest_time cells are returned by getValues() as Date objects,
  // so read display strings and normalize them into zero-padded 24-hour HH:mm.
  const data = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 2).getDisplayValues() : [];
  const settings = {};
  data.forEach(([key, value]) => {
    const normalizedKey = String(key).trim();
    if (!normalizedKey) return;
    settings[normalizedKey] = (normalizedKey === 'notify_time' || normalizedKey === 'notify_earliest_time')
      ? normalizeNotifyTime_(value)
      : String(value).trim();
  });
  if (!Object.prototype.hasOwnProperty.call(settings, 'notify_lead_hours')) {
    settings.notify_lead_hours = String(ADMIN_NOTIFY_LEAD_HOURS_DEFAULT);
  }
  if (!Object.prototype.hasOwnProperty.call(settings, 'notify_earliest_time')) {
    settings.notify_earliest_time = defaultEarliestNotifyTime_(settings.notify_time);
  }
  settings._version = rowVersion_(data.reduce((all, row) => all.concat(row), []));
  return settings;
}

function validateSettings_(s) {
  const errors = [];
  if (s.enabled !== undefined && !['TRUE', 'FALSE'].includes(String(s.enabled).toUpperCase())) {
    errors.push('enabled ต้องเป็น TRUE หรือ FALSE');
  }
  const notifyTime = String(s.notify_time == null ? '' : s.notify_time).trim();
  if (notifyTime && !isStrictScheduleTime_(notifyTime)) {
    errors.push('เวลาแจ้งเตือนต้องเป็นรูปแบบ 24 ชั่วโมง HH:mm เช่น 08:30');
  }
  const leadRaw = s.notify_lead_hours === undefined || s.notify_lead_hours === null
    ? ''
    : String(s.notify_lead_hours).trim();
  const leadValid = leadRaw === '' ||
    (/^\d+$/.test(leadRaw) &&
      Number(leadRaw) >= ADMIN_NOTIFY_LEAD_HOURS_MIN &&
      Number(leadRaw) <= ADMIN_NOTIFY_LEAD_HOURS_MAX);
  if (!leadValid) {
    errors.push('เวลาดึงขึ้นล่วงหน้า (Lead Time) ต้องเป็นจำนวนเต็ม 0-12 ชั่วโมง (หรือเว้นว่างเพื่อปิด)');
  }
  const earliestTime = String(s.notify_earliest_time == null ? '' : s.notify_earliest_time).trim();
  if (earliestTime && !isStrictScheduleTime_(earliestTime)) {
    errors.push('เวลาส่งเช้าสุด (Earliest Notify Time) ต้องเป็นรูปแบบ 24 ชั่วโมง HH:mm เช่น 04:00');
  }
  const dynamicActive = leadValid && leadRaw !== '' && Number(leadRaw) > 0;
  if (dynamicActive) {
    if (!earliestTime) {
      errors.push('เมื่อเปิดดึงเวลาส่งข้อความขึ้น ต้องกำหนดเวลาส่งเช้าสุด (HH:mm)');
    } else if (isStrictScheduleTime_(earliestTime) && isStrictScheduleTime_(notifyTime) &&
        scheduleTimeToMinutes_(earliestTime) > scheduleTimeToMinutes_(notifyTime)) {
      errors.push('เวลาส่งเช้าสุดต้องไม่เกินเวลาส่งข้อความเช้าปกติ');
    }
  }
  const retention = String(s.logs_retention_days == null ? '' : s.logs_retention_days).trim();
  if (retention && (!/^\d+$/.test(retention) || Number(retention) < 30 || Number(retention) > 3650)) {
    errors.push('จำนวนวันที่เก็บ Logs ต้องเป็นจำนวนเต็ม 30-3650 วัน');
  }
  if (s.message_format !== undefined && !['text', 'flex'].includes(String(s.message_format).toLowerCase())) {
    errors.push('รูปแบบข้อความต้องเป็น text หรือ flex');
  }
  if (String(s.enabled || '').toUpperCase() === 'TRUE') {
    if (!notifyTime) errors.push('เมื่อเปิดระบบ ต้องกำหนดเวลาแจ้งเตือน');
    const notionId = String(s.notion_database_id || '').trim().replace(/-/g, '');
    if (!/^[0-9a-f]{32}$/i.test(notionId)) errors.push('Notion Database ID ไม่ถูกต้อง');
    if (!/^C[0-9a-f]{32}$/i.test(String(s.line_group_id || '').trim())) errors.push('LINE Group ID ไม่ถูกต้อง');
  }
  return errors;
}

function formatSettingValueForSave_(key, value) {
  if (key === 'notify_time' || key === 'notify_lead_hours' || key === 'notify_earliest_time') {
    return String(value == null ? '' : value).trim();
  }
  return value;
}

function api_saveSettings(newSettings, actor) {
  const sheet = getSheet_('Settings');
  return withAdminWriteLock_(function () {
    const currentSettings = api_getSettings();
    if (!newSettings || !newSettings._version || newSettings._version !== currentSettings._version) {
      throw new Error('การตั้งค่าถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดข้อมูลใหม่ก่อนบันทึก');
    }
    const mergedSettings = Object.assign({}, currentSettings, newSettings);
    const errors = validateSettings_(mergedSettings);
    if (errors.length) return { ok: false, errors: errors };
    const lastRow = sheet.getLastRow();
    const rowCount = Math.max(0, lastRow - 2);
    const existingKeys = new Set();
    if (rowCount) {
      const keys = sheet.getRange(3, 1, rowCount, 1).getValues();
      const valueRange = sheet.getRange(3, 2, rowCount, 1);
      const currentValues = valueRange.getValues();
      const currentFormulas = valueRange.getFormulas();
      valueRange.setValues(keys.map(([key], i) => {
        const k = String(key).trim();
        if (k) existingKeys.add(k);
        if (k && Object.prototype.hasOwnProperty.call(newSettings, k)) {
          return [adminSheetText_(formatSettingValueForSave_(k, newSettings[k]))];
        }
        // รักษาชนิด Date/Number และสูตรของค่าที่หน้า admin ไม่ได้แก้
        return [currentFormulas[i][0] || adminSheetText_(currentValues[i][0])];
      }));
    }
    Object.keys(newSettings).forEach(rawKey => {
      const k = String(rawKey || '').trim();
      if (!k || k.indexOf('_') === 0 || existingKeys.has(k)) return;
      if (!Object.prototype.hasOwnProperty.call(ADMIN_SETTING_DESCRIPTIONS, k)) return;
      sheet.appendRow(adminSheetRow_([k, formatSettingValueForSave_(k, newSettings[rawKey]), ADMIN_SETTING_DESCRIPTIONS[k]]));
      existingKeys.add(k);
    });
    // จดเฉพาะคีย์ที่เขียนลงชีตจริงและค่าเปลี่ยน — หน้าเว็บส่งมาทั้งฟอร์มทุกครั้ง
    const before = {};
    const after = {};
    Object.keys(newSettings).filter(k => existingKeys.has(k)).forEach(k => {
      const oldValue = String(currentSettings[k] == null ? '' : currentSettings[k]).trim();
      const newValue = String(newSettings[k] == null ? '' : newSettings[k]).trim();
      if (oldValue === newValue) return;
      before[k] = oldValue;
      after[k] = newValue;
    });
    if (Object.keys(after).length) appendAdminAudit_(actor, 'save_settings', 'Settings', before, after);
    return { ok: true };
  });
}

// ---------- Holidays ----------

function isValidDateInput_(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
  if (!match) return false;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.getUTCFullYear() === Number(match[1]) &&
    parsed.getUTCMonth() === Number(match[2]) - 1 && parsed.getUTCDate() === Number(match[3]);
}

function api_getHolidays() {
  const sheet = getSheet_('Holidays');
  const lastRow = sheet.getLastRow();
  if (lastRow < 3) return [];
  const data = sheet.getRange(3, 1, lastRow - 2, 3).getDisplayValues();
  return data
    .map((row, i) => ({ row: 3 + i, version: rowVersion_(row), date: String(row[0]), name: row[1], type: row[2] }))
    .filter(h => h.date);
}

const HOLIDAY_AUDIT_COLUMNS = ['date', 'name', 'type'];

function api_addHoliday(date, name, type, actor) {
  if (!isValidDateInput_(date)) {
    return { ok: false, error: 'วันที่ไม่ถูกต้อง กรุณาเลือกวันที่จริงในรูปแบบ yyyy-MM-dd' };
  }
  if (!String(name).trim()) {
    return { ok: false, error: 'กรุณาใส่ชื่อวันหยุด' };
  }
  if (String(name).trim().length > 200) return { ok: false, error: 'ชื่อวันหยุดยาวเกิน 200 ตัวอักษร' };
  const allowedTypes = ['ราชการปกติ', 'ชดเชย', 'กรณีพิเศษ'];
  if (!allowedTypes.includes(type)) return { ok: false, error: 'ประเภทวันหยุดไม่ถูกต้อง' };
  const sheet = getSheet_('Holidays');
  withAdminWriteLock_(function () {
    const lastRow = sheet.getLastRow();
    const dates = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 1).getDisplayValues().flat() : [];
    if (dates.some(value => String(value).trim() === String(date).trim())) {
      throw new Error('วันที่นี้มีอยู่ในรายการวันหยุดแล้ว กรุณาแก้ไขรายการเดิม');
    }
    const values = [String(date).trim(), String(name).trim(), type];
    sheet.appendRow(adminSheetRow_(values));
    appendAdminAudit_(actor, 'add_holiday', 'Holidays', null, auditRow_(HOLIDAY_AUDIT_COLUMNS, values));
  });
  return { ok: true };
}

function api_deleteHoliday(rowNumber, version, actor) {
  const sheet = getSheet_('Holidays');
  withAdminWriteLock_(function () {
    deleteAuditedRow_(sheet, rowNumber, version, HOLIDAY_AUDIT_COLUMNS, actor, 'delete_holiday', 'Holidays');
  });
  return { ok: true };
}

// ---------- Logs (อ่านอย่างเดียว) ----------

function api_getLogs(limit) {
  return api_getLogsPage(1, limit).logs;
}

function logPageWindow_(page, pageSize, totalItems) {
  const sizeValue = Number(pageSize);
  const size = Number.isInteger(sizeValue) ? Math.min(Math.max(sizeValue, 1), 50) : 15;
  const total = Math.max(0, Number(totalItems) || 0);
  const totalPages = Math.max(1, Math.ceil(total / size));
  const pageValue = Number(page);
  const currentPage = Number.isInteger(pageValue) ? Math.min(Math.max(pageValue, 1), totalPages) : 1;
  const newestOffset = (currentPage - 1) * size;
  const count = Math.max(0, Math.min(size, total - newestOffset));
  return {
    page: currentPage,
    pageSize: size,
    totalItems: total,
    totalPages: totalPages,
    startRow: 3 + total - newestOffset - count,
    count: count,
  };
}

function api_getLogsPage(page, pageSize) {
  const sheet = getSheet_('Logs');
  const lastRow = sheet.getLastRow();
  const window = logPageWindow_(page, pageSize, Math.max(0, lastRow - 2));
  const data = window.count ? sheet.getRange(window.startRow, 1, window.count, 4).getValues() : [];
  const logs = data.reverse().map(row => ({
    timestamp: row[0] instanceof Date ? Utilities.formatDate(row[0], 'Asia/Bangkok', 'yyyy-MM-dd HH:mm:ss') : String(row[0]),
    date: formatCell_(row[1]),
    status: String(row[2]),
    detail: String(row[3]),
  }));
  return {
    logs: logs,
    pagination: {
      page: window.page,
      pageSize: window.pageSize,
      totalItems: window.totalItems,
      totalPages: window.totalPages,
    },
  };
}

// ---------- รายงานวันลา (แท็บ "รายงานวันลา" — อ่านใบลาจาก Notion ด้วย token แบบอ่านอย่างเดียว) ----------
//
// โปรเจกต์นี้ไม่เก็บ LINE token ตามเหตุผลที่ header ของไฟล์อธิบายไว้ แต่แท็บรายงานต้องอ่านใบลาจาก
// Notion จึงใช้ token ของ integration "แยกต่างหาก" ที่ตั้ง capability เป็นอ่านอย่างเดียว (read content
// only) เท่านั้น — แม้หน้านี้จะมีช่องโหว่ในอนาคต ผู้ไม่ประสงค์ดีก็แอบมา "อ่าน" ได้แค่ใบลา
// แก้/ส่งข้อความแทนใครไม่ได้ ตั้งค่าที่ Script Properties คีย์ NOTION_TOKEN_READONLY (ดู SETUP.md §10)

// subset ของชื่อ property ที่รายงานใช้ (ชื่อเดียวกับ PROPS_LEAVE ใน Leave.gs — คัดเฉพาะที่ต้องอ่าน)
const REPORT_PROPS = {
  title: 'ผู้ลา',
  groupName: 'กลุ่มงาน',
  submitter: 'ผู้ยื่น (ระบบ)',
  type: 'ประเภทการลา',
  date: 'วันที่ลา',
  status: 'สถานะ',
  workDays: 'จำนวนวันทำการ',
};
const REPORT_LEAVE_STATUS_APPROVED = 'อนุมัติ';
const REPORT_NOTION_VERSION = '2025-09-03';
const REPORT_THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];

function reportFiscalYearCEForDate_(date) {
  const dateStr = Utilities.formatDate(date, 'Asia/Bangkok', 'yyyy-MM-dd');
  const parts = dateStr.split('-').map(Number);
  return parts[1] >= 10 ? parts[0] + 1 : parts[0];
}

function reportFiscalYearBounds_(fiscalYearCE) {
  return { from: (fiscalYearCE - 1) + '-10-01', to: fiscalYearCE + '-10-01' };
}

function reportFiscalYearCEForMonth_(monthKey) {
  const parts = String(monthKey).split('-').map(Number);
  return parts[1] >= 10 ? parts[0] + 1 : parts[0];
}

function notionHeadersReadOnly_() {
  const token = PropertiesService.getScriptProperties().getProperty('NOTION_TOKEN_READONLY');
  if (!token) {
    throw new Error('ยังไม่ได้ตั้งค่า NOTION_TOKEN_READONLY ใน Script Properties ของโปรเจกต์นี้ — สร้าง Notion integration แบบอ่านอย่างเดียวแล้ววาง token ตาม SETUP.md หัวข้อ 10');
  }
  return { Authorization: 'Bearer ' + token, 'Notion-Version': REPORT_NOTION_VERSION };
}

function reportNotionFetch_(url, options) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = UrlFetchApp.fetch(url, options);
      const code = response.getResponseCode();
      if (!(code === 429 || code === 529 || (code >= 500 && code <= 599)) || attempt === 3) return response;
      const headers = typeof response.getHeaders === 'function' ? response.getHeaders() : {};
      const retryAfter = Number(headers['Retry-After'] || headers['retry-after']);
      const delay = Number.isFinite(retryAfter) && retryAfter >= 0
        ? Math.min(10000, retryAfter * 1000)
        : Math.min(4000, 500 * Math.pow(2, attempt));
      Utilities.sleep(delay + Math.floor(Math.random() * 250));
    } catch (err) {
      if (attempt === 3) throw err;
      Utilities.sleep(Math.min(4000, 500 * Math.pow(2, attempt)) + Math.floor(Math.random() * 250));
    }
  }
  throw new Error('เรียก Notion ไม่สำเร็จ');
}

// resolve data source เหมือน resolveDataSourceId_ ใน Notion.gs (โปรเจกต์หลัก) แต่ใช้ token อ่านอย่างเดียวของโปรเจกต์นี้
function resolveReportDataSourceId_(databaseId) {
  if (!databaseId || String(databaseId).trim() === 'your_leave_database_id') {
    throw new Error('ยังไม่ได้ตั้งค่า leave_database_id ในชีต Settings');
  }
  const cacheKey = String(databaseId).trim();
  if (REPORT_DATA_SOURCE_CACHE_[cacheKey]) return REPORT_DATA_SOURCE_CACHE_[cacheKey];
  const response = reportNotionFetch_('https://api.notion.com/v1/databases/' + encodeURIComponent(cacheKey), {
    method: 'get',
    headers: notionHeadersReadOnly_(),
    muteHttpExceptions: true,
  });
  if (response.getResponseCode() >= 300) {
    throw new Error('เปิด Notion database "ใบลา" ไม่ได้ (' + response.getResponseCode() + '): ' +
      response.getContentText().substring(0, 200));
  }
  const data = JSON.parse(response.getContentText());
  if (!data.data_sources || !data.data_sources.length) {
    throw new Error('database ใบลาไม่มี data source ที่เข้าถึงได้ — โปรดตรวจสอบว่าแชร์ database ให้ integration แบบอ่านอย่างเดียวแล้วหรือยัง (Connections ในเมนู "...")');
  }
  REPORT_DATA_SOURCE_CACHE_[cacheKey] = data.data_sources[0].id;
  return REPORT_DATA_SOURCE_CACHE_[cacheKey];
}

// query วนตาม next_cursor เหมือน queryNotionPages_ ใน Notion.gs (โปรเจกต์หลัก) (เผื่อเดือนที่มีใบลาเกิน 100 ใบ)
function queryReportNotionPages_(dataSourceId, payload, maxPages) {
  const limit = maxPages || 20;
  const results = [];
  let cursor = null;
  for (let i = 0; i < limit; i++) {
    const queryPayload = cursor ? Object.assign({}, payload, { start_cursor: cursor }) : payload;
    const response = reportNotionFetch_('https://api.notion.com/v1/data_sources/' + encodeURIComponent(dataSourceId) + '/query', {
      method: 'post',
      contentType: 'application/json',
      headers: notionHeadersReadOnly_(),
      payload: JSON.stringify(queryPayload),
      muteHttpExceptions: true,
    });
    if (response.getResponseCode() >= 300) {
      throw new Error('ดึงใบลาจาก Notion ไม่สำเร็จ (' + response.getResponseCode() + '): ' +
        response.getContentText().substring(0, 200));
    }
    const data = JSON.parse(response.getContentText());
    results.push.apply(results, data.results || []);
    if (!data.has_more || !data.next_cursor) return results;
    cursor = data.next_cursor;
  }
  throw new Error('ข้อมูล Notion มีมากกว่าเพดาน ' + limit * 100 + ' รายการ จึงหยุดเพื่อไม่คืนรายงานที่ไม่ครบ');
}

function plainReportText_(richTextArray) {
  return (richTextArray || []).map(t => t.plain_text).join('').trim();
}

// slim ของ parseLeavePage_ ใน LeaveApproval.gs (โปรเจกต์หลัก) — เอาเฉพาะฟิลด์ที่รายงานใช้
function parseReportLeavePage_(page) {
  const props = (page && page.properties) || {};
  const dateProp = (props[REPORT_PROPS.date] && props[REPORT_PROPS.date].date) || {};
  return {
    fullName: plainReportText_(props[REPORT_PROPS.title] && props[REPORT_PROPS.title].title),
    groupName: plainReportText_(props[REPORT_PROPS.groupName] && props[REPORT_PROPS.groupName].rich_text),
    submitterUserId: plainReportText_(props[REPORT_PROPS.submitter] && props[REPORT_PROPS.submitter].rich_text),
    leaveType: adminNormalizeLeaveType_(((props[REPORT_PROPS.type] && props[REPORT_PROPS.type].select) || {}).name),
    start: dateProp.start || '',
    workDays: (props[REPORT_PROPS.workDays] && props[REPORT_PROPS.workDays].number) || 0,
  };
}

// ทำเนียบ Staff รวมสถานะบุคลากร/การผูก LINE สำหรับหน้า Admin
// แถวไม่มีชื่อหรือสกุลไม่นับ ตาม readStaffRoster_ ของโปรเจกต์หลัก
function readReportStaff_() {
  const sheet = getSheet_('Staff');
  const lastRow = sheet.getLastRow();
  const data = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 18).getDisplayValues() : [];
  return data
    .map((row, index) => ({
      row: 3 + index,
      version: rowVersion_(row),
      name: [String(row[0]).trim(), String(row[1]).trim(), String(row[2]).trim()].filter(Boolean).join(' '),
      key: (String(row[1]).trim() + ' ' + String(row[2]).trim()).replace(/\s+/g, ' '),
      group: String(row[3]).trim(),
      position: String(row[4]).trim(),
      lineUserId: String(row[5]).trim(),
      employmentType: String(row[8] || '').trim(),
      employeeId: String(row[9] || '').trim(),
      employmentStatus: String(row[10] || '').trim().toUpperCase(),
      bindingStatus: String(row[11] || '').trim().toUpperCase(),
      pendingLineUserId: String(row[12] || '').trim(),
      pendingLineDisplayName: String(row[13] || '').trim(),
      bindingRequestedAt: String(row[14] || '').trim(),
      bindingApprovedBy: String(row[15] || '').trim(),
      bindingApprovedAt: String(row[16] || '').trim(),
      bindingRequestId: String(row[17] || '').trim(),
    }))
    .filter(staff => staff.key);
}

// ---------- สมุดรายการปรับยอดวันลา (แท็บ "ยอดวันลา") ----------
// โครงสร้างคอลัมน์ตรงกับ BALANCE_SHEET_COLUMNS ของโปรเจกต์หลัก: ปีงบประมาณ (พ.ศ.) | ชื่อ สกุล | ประเภทการลา
// | ยกมา (วันใช้สิทธิ์) | ใช้เพิ่ม (วันใช้สิทธิ์) | เหตุผล | บันทึกเมื่อ | Request ID | ผู้ดำเนินการ
// ความหมาย: "ยกมา" เพิ่มเข้าสิทธิ์ของปีนั้น (เช่น พักร้อนสะสม) / "ใช้เพิ่ม" เพิ่มเข้ายอดใช้ (เช่น ลาก่อนมีระบบ)

function adminNormalizeLeaveType_(value) {
  const name = String(value || '').trim();
  const legacyNames = {
    'ลาอุปสมบถ/ลาบวช': 'ลาอุปสมบท/ลาบวช',
    'ลาช่วยเหลือภริยาคลอดบุตร': 'ลาช่วยเหลือภรรยาคลอดบุตร',
  };
  return legacyNames[name] || name;
}

function adminLeaveTypes_(settings) {
  return Array.from(new Set(String((settings && settings.leave_type_options) || '')
    .split(',').map(adminNormalizeLeaveType_).filter(Boolean)));
}

function validateBalanceInput_(yearBE, name, leaveType, carryIn, usedExtra, reason) {
  if (!/^(25|26)\d{2}$/.test(String(yearBE || '').trim())) return 'ปีงบประมาณ (พ.ศ.) ต้องเป็น 4 หลัก เช่น 2570';
  if (!String(name || '').trim()) return 'กรุณาเลือกชื่อ สกุล';
  if (!String(leaveType || '').trim()) return 'กรุณาเลือกประเภทการลา';
  if (String(name).trim().length > 150) return 'ชื่อ สกุลยาวเกิน 150 ตัวอักษร';
  if (String(leaveType).trim().length > 100) return 'ประเภทการลายาวเกิน 100 ตัวอักษร';
  const carry = Number(String(carryIn || '').trim()) || 0;
  const extra = Number(String(usedExtra || '').trim()) || 0;
  if ((String(carryIn || '').trim() && !Number.isFinite(Number(carryIn))) ||
      (String(usedExtra || '').trim() && !Number.isFinite(Number(usedExtra)))) return 'กรุณากรอกตัวเลขที่ถูกต้อง';
  if (carry < 0 || extra < 0) return 'ตัวเลขต้องไม่ติดลบ';
  if (carry > 366 || extra > 366) return 'จำนวนวันต้องไม่เกิน 366 วัน';
  if (carry * 2 % 1 !== 0 || extra * 2 % 1 !== 0) return 'จำนวนวันต้องเป็นจำนวนเต็มหรือครึ่งวัน (.5)';
  if (carry === 0 && extra === 0) return 'กรอก "ยกมา" หรือ "ใช้เพิ่ม" อย่างน้อยหนึ่งค่า (> 0)';
  const reasonText = String(reason || '').trim();
  if (reasonText.length < 5) return 'กรุณาระบุเหตุผลอย่างน้อย 5 ตัวอักษร';
  if (reasonText.length > 500) return 'เหตุผลยาวเกิน 500 ตัวอักษร';
  return null;
}

function balanceRowValues_(yearBE, name, leaveType, carryIn, usedExtra, reason, requestId, actor) {
  return [
    String(yearBE).trim(),
    String(name).trim().replace(/\s+/g, ' '),
    adminNormalizeLeaveType_(leaveType),
    Number(String(carryIn || '').trim()) || '',
    Number(String(usedExtra || '').trim()) || '',
    String(reason || '').trim(),
    Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd HH:mm'),
    String(requestId || '').trim(),
    String(actor || 'ผู้ดูแลระบบ').trim(),
  ];
}

function balanceRequestMatches_(row, yearBE, name, leaveType, carryIn, usedExtra, reason) {
  return String(row[0] || '').trim() === String(yearBE || '').trim() &&
    String(row[1] || '').trim().replace(/\s+/g, ' ') === String(name || '').trim().replace(/\s+/g, ' ') &&
    adminNormalizeLeaveType_(row[2]) === adminNormalizeLeaveType_(leaveType) &&
    (Number(String(row[3] || '').trim()) || 0) === (Number(String(carryIn || '').trim()) || 0) &&
    (Number(String(row[4] || '').trim()) || 0) === (Number(String(usedExtra || '').trim()) || 0) &&
    String(row[5] || '').trim() === String(reason || '').trim();
}

function validateBalanceReferences_(name, leaveType) {
  const settings = api_getSettings();
  const leaveTypes = adminLeaveTypes_(settings);
  if (!leaveTypes.includes(adminNormalizeLeaveType_(leaveType))) return 'ประเภทการลาไม่อยู่ในรายการที่อนุญาต';
  const staffKeys = readReportStaff_().map(staff => staff.key);
  if (!staffKeys.includes(String(name).trim().replace(/\s+/g, ' '))) return 'ไม่พบชื่อ สกุลในชีต Staff';
  return null;
}

function api_getBalances() {
  const sheet = getSheet_('LeaveBalances');
  const lastRow = sheet.getLastRow();
  const data = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 9).getDisplayValues() : [];
  const rows = [];
  data.forEach((row, i) => {
    if (!String(row[0]).trim() && !String(row[1]).trim()) return; // แถวว่าง
    rows.push({
      row: 3 + i,
      version: rowVersion_(row),
      yearBE: String(row[0]).trim(),
      name: String(row[1]).trim(),
      leaveType: adminNormalizeLeaveType_(row[2]),
      carryIn: String(row[3]).trim(),
      usedExtra: String(row[4]).trim(),
      reason: String(row[5]).trim(),
      recordedAt: String(row[6]).trim(),
      requestId: String(row[7]).trim(),
      actor: String(row[8]).trim(),
    });
  });
  rows.reverse(); // ใหม่สุดอยู่บน
  const settings = api_getSettings();
  return {
    balances: rows,
    staffKeys: readReportStaff_().map(s => s.key).sort((a, b) => a.localeCompare(b, 'th')),
    leaveTypes: adminLeaveTypes_(settings),
  };
}

const BALANCE_AUDIT_COLUMNS = ['yearBE', 'name', 'leaveType', 'carryIn', 'usedExtra', 'reason', 'recordedAt', 'requestId', 'actor'];

function api_addBalance(yearBE, name, leaveType, carryIn, usedExtra, reason, requestId, actor) {
  const id = String(requestId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return { ok: false, error: 'รหัสคำขอไม่ถูกต้อง กรุณาโหลดหน้าใหม่แล้วลองอีกครั้ง' };
  }
  const err = validateBalanceInput_(yearBE, name, leaveType, carryIn, usedExtra, reason);
  if (err) return { ok: false, error: err };
  return withAdminWriteLock_(function () {
    const referenceError = validateBalanceReferences_(name, leaveType);
    if (referenceError) throw new Error(referenceError);
    const sheet = getSheet_('LeaveBalances');
    const lastRow = sheet.getLastRow();
    const requestIds = lastRow >= 3 ? sheet.getRange(3, 8, lastRow - 2, 1).getDisplayValues() : [];
    const duplicateIndex = requestIds.findIndex(row => String(row[0]).trim() === id);
    if (duplicateIndex >= 0) {
      const existing = sheet.getRange(3 + duplicateIndex, 1, 1, 9).getDisplayValues()[0];
      if (!balanceRequestMatches_(existing, yearBE, name, leaveType, carryIn, usedExtra, reason)) {
        throw new Error('Request ID นี้ถูกใช้กับรายการอื่นแล้ว กรุณาโหลดหน้าใหม่');
      }
      return { ok: true, duplicate: true, requestId: id };
    }
    const values = balanceRowValues_(yearBE, name, leaveType, carryIn, usedExtra, reason, id, actor.label);
    sheet.appendRow(adminSheetRow_(values));
    appendAdminAudit_(actor, 'add_balance', 'LeaveBalances', null, auditRow_(BALANCE_AUDIT_COLUMNS, values), id);
    return { ok: true, requestId: id };
  });
}

function api_updateBalance(rowNumber, version, yearBE, name, leaveType, carryIn, usedExtra, reason, actor) {
  const err = validateBalanceInput_(yearBE, name, leaveType, carryIn, usedExtra, reason);
  if (err) return { ok: false, error: err };
  const sheet = getSheet_('LeaveBalances');
  withAdminWriteLock_(function () {
    const referenceError = validateBalanceReferences_(name, leaveType);
    if (referenceError) throw new Error(referenceError);
    const row = requireCurrentRow_(sheet, rowNumber, 9, version);
    const existing = sheet.getRange(row, 1, 1, 9).getDisplayValues()[0];
    // เวลาบันทึกเปลี่ยนเป็นตอนแก้ ช่องผู้บันทึกจึงต้องเป็นผู้แก้ด้วย (ผู้บันทึกเดิมอยู่ใน AuditLog)
    const values = balanceRowValues_(yearBE, name, leaveType, carryIn, usedExtra, reason, existing[7], actor.label);
    sheet.getRange(row, 1, 1, 9).setValues([adminSheetRow_(values)]);
    appendAdminAudit_(actor, 'update_balance', 'LeaveBalances', auditRow_(BALANCE_AUDIT_COLUMNS, existing),
      auditRow_(BALANCE_AUDIT_COLUMNS, values));
  });
  return { ok: true };
}

function api_deleteBalance(rowNumber, version, actor) {
  const sheet = getSheet_('LeaveBalances');
  withAdminWriteLock_(function () {
    deleteAuditedRow_(sheet, rowNumber, version, BALANCE_AUDIT_COLUMNS, actor, 'delete_balance', 'LeaveBalances');
  });
  return { ok: true };
}

// ---------- โควตาตามประเภทบุคลากร (แท็บ "โควตา") ----------
// โครงสร้างตรงกับ QUOTA_PROFILE_COLUMNS ของโปรเจกต์หลัก:
//   ปีงบประมาณ (พ.ศ. เว้นว่าง = ทุกปี) | ประเภทบุคลากร | ประเภทการลา | เกณฑ์วันใช้สิทธิ์ | หมายเหตุ
// ไม่มีแถว = ใช้ค่าเริ่มต้นของระบบ (ตามระเบียบข้าราชการ) — ใส่แถวเฉพาะประเภทที่ต่างจากนั้น / โควตา 0 = ไม่มีสิทธิ์

function validateQuotaProfileInput_(yearBE, employmentType, leaveType, quota) {
  const year = String(yearBE || '').trim();
  if (year && !/^(25|26)\d{2}$/.test(year)) return 'ปีงบประมาณ (พ.ศ.) ต้องเป็น 4 หลัก เช่น 2570 หรือเว้นว่าง = ทุกปี';
  if (!String(employmentType || '').trim()) return 'กรุณาระบุประเภทบุคลากร';
  if (!String(leaveType || '').trim()) return 'กรุณาเลือกประเภทการลา';
  if (String(employmentType).trim().length > 100) return 'ประเภทบุคลากรยาวเกิน 100 ตัวอักษร';
  if (String(leaveType).trim().length > 100) return 'ประเภทการลายาวเกิน 100 ตัวอักษร';
  const rawQuota = String(quota == null ? '' : quota).trim();
  if (!rawQuota) return 'กรุณากรอกโควตา (ใส่ 0 เมื่อไม่มีสิทธิ์)';
  const q = Number(rawQuota);
  if (!Number.isFinite(q) || q < 0 || q > 366) return 'โควตาต้องเป็นตัวเลข 0–366 วัน';
  if (q * 2 % 1 !== 0) return 'โควตาต้องเป็นจำนวนเต็มหรือครึ่งวัน (.5)';
  return null;
}

function quotaProfileRowValues_(yearBE, employmentType, leaveType, quota, note) {
  return [
    String(yearBE || '').trim(),
    String(employmentType).trim(),
    adminNormalizeLeaveType_(leaveType),
    Number(String(quota || '').trim()) || 0,
    String(note || '').trim(),
  ];
}

function validateQuotaReferences_(employmentType, leaveType) {
  const settings = api_getSettings();
  const employmentTypes = String(settings.employment_type_options || '').split(',').map(s => s.trim()).filter(Boolean);
  const leaveTypes = adminLeaveTypes_(settings);
  if (!employmentTypes.includes(String(employmentType).trim())) return 'ประเภทบุคลากรไม่อยู่ในรายการที่อนุญาต';
  if (!leaveTypes.includes(adminNormalizeLeaveType_(leaveType))) return 'ประเภทการลาไม่อยู่ในรายการที่อนุญาต';
  return null;
}

function requireUniqueQuotaProfile_(sheet, values, excludedRow) {
  const lastRow = sheet.getLastRow();
  const rows = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 3).getDisplayValues() : [];
  const wanted = values.slice(0, 3).map(value => String(value).trim()).join('|');
  const duplicate = rows.some((row, index) => {
    const normalized = [String(row[0]).trim(), String(row[1]).trim(), adminNormalizeLeaveType_(row[2])];
    return 3 + index !== Number(excludedRow) && normalized.join('|') === wanted;
  });
  if (duplicate) throw new Error('มีโควตาสำหรับปี ประเภทบุคลากร และประเภทการลานี้แล้ว กรุณาแก้ไขรายการเดิม');
}

function api_getQuotaProfiles() {
  const sheet = getSheet_('QuotaProfiles');
  const lastRow = sheet.getLastRow();
  const data = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 5).getDisplayValues() : [];
  const rows = [];
  data.forEach((row, i) => {
    if (!String(row[1]).trim() && !String(row[2]).trim()) return; // แถวว่าง
    rows.push({
      row: 3 + i,
      version: rowVersion_(row),
      yearBE: String(row[0]).trim(),
      employmentType: String(row[1]).trim(),
      leaveType: adminNormalizeLeaveType_(row[2]),
      quota: String(row[3]).trim(),
      note: String(row[4]).trim(),
    });
  });
  rows.reverse(); // ใหม่สุดอยู่บน
  const settings = api_getSettings();
  const roster = readReportStaff_();
  return {
    profiles: rows,
    positionOptions: String(settings.position_options || '')
      .split(',').map(s => s.trim()).filter(Boolean),
    employmentTypes: String(settings.employment_type_options || '')
      .split(',').map(s => s.trim()).filter(Boolean),
    leaveTypes: adminLeaveTypes_(settings),
    staff: roster.map(s => ({
      row: s.row, version: s.version, name: s.name, key: s.key, group: s.group,
      position: s.position, employmentType: s.employmentType, employeeId: s.employeeId,
      employmentStatus: s.employmentStatus, bindingStatus: s.bindingStatus,
      lineUserId: s.lineUserId, pendingLineDisplayName: s.pendingLineDisplayName,
      bindingRequestedAt: s.bindingRequestedAt,
      registered: !!s.lineUserId && s.employmentStatus === 'ACTIVE' && s.bindingStatus === 'APPROVED',
      bindingLabel: (s.employmentStatus && s.employmentStatus !== 'ACTIVE' ? 'หยุดใช้งาน · ' : '') +
        (s.bindingStatus === 'PENDING'
          ? 'รออนุมัติ' + (s.pendingLineDisplayName ? ' · ' + s.pendingLineDisplayName : '')
          : (s.bindingStatus === 'APPROVED' ? 'อนุมัติแล้ว' :
            (s.lineUserId ? 'บัญชีเดิมรอตรวจ' : (s.bindingStatus || 'ยังไม่ผูก')))),
    })).sort((a, b) => a.name.localeCompare(b.name, 'th')),
  };
}

const QUOTA_AUDIT_COLUMNS = ['yearBE', 'employmentType', 'leaveType', 'quota', 'note'];

function api_addQuotaProfile(yearBE, employmentType, leaveType, quota, note, actor) {
  if (String(note || '').trim().length > 500) return { ok: false, error: 'หมายเหตุยาวเกิน 500 ตัวอักษร' };
  const err = validateQuotaProfileInput_(yearBE, employmentType, leaveType, quota);
  if (err) return { ok: false, error: err };
  withAdminWriteLock_(function () {
    const referenceError = validateQuotaReferences_(employmentType, leaveType);
    if (referenceError) throw new Error(referenceError);
    const sheet = getSheet_('QuotaProfiles');
    const values = quotaProfileRowValues_(yearBE, employmentType, leaveType, quota, note);
    requireUniqueQuotaProfile_(sheet, values, 0);
    sheet.appendRow(adminSheetRow_(values));
    appendAdminAudit_(actor, 'add_quota_profile', 'QuotaProfiles', null, auditRow_(QUOTA_AUDIT_COLUMNS, values));
  });
  return { ok: true };
}

function api_updateQuotaProfile(rowNumber, version, yearBE, employmentType, leaveType, quota, note, actor) {
  if (String(note || '').trim().length > 500) return { ok: false, error: 'หมายเหตุยาวเกิน 500 ตัวอักษร' };
  const err = validateQuotaProfileInput_(yearBE, employmentType, leaveType, quota);
  if (err) return { ok: false, error: err };
  const sheet = getSheet_('QuotaProfiles');
  withAdminWriteLock_(function () {
    const referenceError = validateQuotaReferences_(employmentType, leaveType);
    if (referenceError) throw new Error(referenceError);
    const row = requireCurrentRow_(sheet, rowNumber, 5, version);
    const values = quotaProfileRowValues_(yearBE, employmentType, leaveType, quota, note);
    requireUniqueQuotaProfile_(sheet, values, row);
    const existing = sheet.getRange(row, 1, 1, 5).getDisplayValues()[0];
    sheet.getRange(row, 1, 1, 5).setValues([adminSheetRow_(values)]);
    appendAdminAudit_(actor, 'update_quota_profile', 'QuotaProfiles', auditRow_(QUOTA_AUDIT_COLUMNS, existing),
      auditRow_(QUOTA_AUDIT_COLUMNS, values));
  });
  return { ok: true };
}

function api_deleteQuotaProfile(rowNumber, version, actor) {
  const sheet = getSheet_('QuotaProfiles');
  withAdminWriteLock_(function () {
    deleteAuditedRow_(sheet, rowNumber, version, QUOTA_AUDIT_COLUMNS, actor, 'delete_quota_profile', 'QuotaProfiles');
  });
  return { ok: true };
}

/** แก้ "ตำแหน่ง" ของเจ้าหน้าที่คนหนึ่ง (คอลัมน์ที่ 5 ของชีต Staff) จากรายการ Settings.position_options */
function api_setStaffPosition(staffKey, position, actor) {
  const key = String(staffKey || '').trim().replace(/\s+/g, ' ');
  const value = String(position || '').trim();
  if (!key) return { ok: false, error: 'กรุณาระบุชื่อ สกุล' };
  if (!value) return { ok: false, error: 'กรุณาเลือกตำแหน่ง' };
  const allowedPositions = String(api_getSettings().position_options || '')
    .split(',').map(item => item.trim()).filter(Boolean);
  if (!allowedPositions.includes(value)) return { ok: false, error: 'ตำแหน่งไม่อยู่ในรายการที่อนุญาต' };
  return withAdminWriteLock_(function () {
    const sheet = getSheet_('Staff');
    const lastRow = sheet.getLastRow();
    const data = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 3).getDisplayValues() : [];
    for (let i = 0; i < data.length; i++) {
      const rowKey = (String(data[i][1]).trim() + ' ' + String(data[i][2]).trim()).replace(/\s+/g, ' ');
      if (rowKey === key) {
        const before = sheet.getRange(3 + i, 5).getDisplayValue();
        sheet.getRange(3 + i, 5).setValue(adminSheetText_(value));
        appendAdminAudit_(actor, 'set_staff_position', 'Staff:' + key, { position: before }, { position: value });
        return { ok: true };
      }
    }
    return { ok: false, error: 'ไม่พบชื่อนี้ในชีต Staff' };
  });
}

/** แก้ "ประเภทบุคลากร" ของเจ้าหน้าที่คนหนึ่ง (คอลัมน์ที่ 9 ของชีต Staff) ตาม "ชื่อ สกุล"
 *  ใช้หลัง migration — คนที่ลงทะเบียนไว้ก่อนหน้ายังไม่มีสถานะ ผู้ดูแลเติมให้จากหน้าเว็บ */
function api_setStaffEmploymentType(staffKey, employmentType, actor) {
  const key = String(staffKey || '').trim().replace(/\s+/g, ' ');
  const type = String(employmentType || '').trim();
  if (!key) return { ok: false, error: 'กรุณาระบุชื่อ สกุล' };
  if (!type) return { ok: false, error: 'กรุณาเลือกประเภทบุคลากร' };
  const allowedTypes = String(api_getSettings().employment_type_options || '')
    .split(',').map(value => value.trim()).filter(Boolean);
  if (!allowedTypes.includes(type)) return { ok: false, error: 'ประเภทบุคลากรไม่อยู่ในรายการที่อนุญาต' };
  return withAdminWriteLock_(function () {
    const sheet = getSheet_('Staff');
    const lastRow = sheet.getLastRow();
    const data = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 3).getDisplayValues() : [];
    for (let i = 0; i < data.length; i++) {
      const rowKey = (String(data[i][1]).trim() + ' ' + String(data[i][2]).trim()).replace(/\s+/g, ' ');
      if (rowKey === key) {
        const before = sheet.getRange(3 + i, 9).getDisplayValue();
        sheet.getRange(3 + i, 9).setValue(adminSheetText_(type));
        appendAdminAudit_(actor, 'set_staff_employment_type', 'Staff:' + key,
          { employmentType: before }, { employmentType: type });
        return { ok: true };
      }
    }
    return { ok: false, error: 'ไม่พบชื่อนี้ในชีต Staff' };
  });
}

function adminStaffRosterComplete_(values) {
  return [0, 1, 2, 3, 4, 8, 9].every(function (index) {
    return !!String(values[index] || '').trim();
  });
}

/** อนุมัติ/ปฏิเสธการผูก LINE กับ record ในทำเนียบ — ใช้ row version กันผู้ดูแลสองคนเขียนทับกัน */
function api_reviewStaffBinding_(rowNumber, version, decision, reason, actor) {
  const action = String(decision || '').toUpperCase();
  const reviewReason = String(reason || '').trim();
  if (!['APPROVE', 'REJECT'].includes(action)) return { ok: false, error: 'คำสั่งตรวจการผูกบัญชีไม่ถูกต้อง' };
  if (reviewReason.length < 5 || reviewReason.length > 500) {
    return { ok: false, error: 'กรุณาระบุเหตุผลการตรวจสอบ 5–500 ตัวอักษร' };
  }
  const sheet = getSheet_('Staff');
  return withAdminWriteLock_(function () {
    const row = requireCurrentRow_(sheet, rowNumber, 18, version);
    const values = sheet.getRange(row, 1, 1, 18).getDisplayValues()[0];
    const employmentStatus = String(values[10] || '').trim().toUpperCase();
    const candidateId = String(values[12] || values[5] || '').trim();
    const candidateName = String(values[13] || values[6] || '').trim();
    if (action === 'APPROVE') {
      if (!adminStaffRosterComplete_(values)) {
        throw new Error('ข้อมูลทำเนียบบุคลากรไม่ครบ กรุณาตรวจคำนำหน้า ชื่อ สกุล กลุ่มงาน ตำแหน่ง ประเภทบุคลากร และรหัสบุคลากร');
      }
      if (employmentStatus && employmentStatus !== 'ACTIVE') {
        throw new Error('อนุมัติไม่ได้เพราะสถานะบุคลากรเป็น ' + employmentStatus);
      }
      if (!candidateId) throw new Error('ไม่พบ LINE User ID ที่รออนุมัติหรือบัญชีเดิมให้ตรวจสอบ');
      const lastRow = sheet.getLastRow();
      const all = lastRow >= 3 ? sheet.getRange(3, 6, lastRow - 2, 8).getDisplayValues() : [];
      const duplicate = all.some((other, index) => 3 + index !== row &&
        (String(other[0] || '').trim() === candidateId || String(other[7] || '').trim() === candidateId));
      if (duplicate) throw new Error('LINE User ID นี้ถูกใช้ใน record อื่นแล้ว');
      const approvedValues = values.slice(5, 17); // F:Q — เขียนสถานะบุคลากรและสถานะผูกพร้อมกัน
      approvedValues[0] = candidateId;
      approvedValues[1] = candidateName;
      approvedValues[2] = values[7] || Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd');
      approvedValues[5] = 'ACTIVE';
      approvedValues[6] = 'APPROVED';
      approvedValues[7] = '';
      approvedValues[8] = '';
      approvedValues[9] = '';
      approvedValues[10] = actor.label + ': ' + reviewReason;
      approvedValues[11] = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd HH:mm');
      sheet.getRange(row, 6, 1, 12).setValues([adminSheetRow_(approvedValues)]);
    } else {
      sheet.getRange(row, 6, 1, 3).setValues([['', '', '']]);
      sheet.getRange(row, 12, 1, 6).setValues([adminSheetRow_([
        'REJECTED', '', '', '', actor.label + ': ' + reviewReason,
        Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd HH:mm'),
      ])]);
    }
    const staffKey = (values[1] + ' ' + values[2]).trim().replace(/\s+/g, ' ');
    appendAdminAudit_(actor, action === 'APPROVE' ? 'approve_staff_binding' : 'reject_staff_binding', 'Staff:' + staffKey,
      { employmentStatus: values[10], bindingStatus: values[11], lineUserId: values[5], pendingLineUserId: values[12] },
      action === 'APPROVE'
        ? { employmentStatus: 'ACTIVE', bindingStatus: 'APPROVED', lineUserId: candidateId, reason: reviewReason }
        : { employmentStatus: values[10], bindingStatus: 'REJECTED', lineUserId: '', reason: reviewReason });
    SpreadsheetApp.flush();
    return { ok: true, status: action === 'APPROVE' ? 'APPROVED' : 'REJECTED' };
  });
}

// ---------- ภาพรวม + ผู้อนุมัติ (endpoint ใหม่ของหน้า admin) ----------

// จำนวนแถวข้อมูลของชีต (ข้อมูลเริ่มแถว 3 เหมือนกันทุกชีต) — ใช้ทำตัวเลขสรุปหน้าภาพรวม
function countDataRows_(name) {
  return Math.max(0, getSheet_(name).getLastRow() - 2);
}

/** ข้อมูลหน้า "ภาพรวม" — ใช้เป็นการตรวจ token ตอน login ฝั่ง client ด้วย (เรียกผ่าน = token ถูก) */
function api_getOverview_() {
  const logs = api_getLogs(1);
  const settings = api_getSettings();
  const staff = readReportStaff_();
  const today = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd');
  const upcomingHolidays = api_getHolidays().filter(h => String(h.date) >= today).length;
  return withOk_({
    log: logs.length ? logs[0] : null,
    counts: {
      staff: staff.length,
      registered: staff.filter(s => s.lineUserId && s.employmentStatus === 'ACTIVE' &&
        s.bindingStatus === 'APPROVED').length,
      groups: countDataRows_('Approvers'),
      upcomingHolidays: upcomingHolidays,
      quotaProfiles: countDataRows_('QuotaProfiles'),
      balances: countDataRows_('LeaveBalances'),
    },
    settings: {
      enabled: settings.enabled,
      notify_time: settings.notify_time,
      notify_lead_hours: settings.notify_lead_hours,
      notify_earliest_time: settings.notify_earliest_time,
      message_format: settings.message_format,
    },
  });
}

function adminApproverDirectory_() {
  const roster = readReportStaff_();
  const eligibleStaff = roster.filter(staff => staff.lineUserId &&
    staff.employmentStatus === 'ACTIVE' && staff.bindingStatus === 'APPROVED');
  return {
    groupOptions: Array.from(new Set(roster.map(staff => staff.group).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, 'th')),
    staffKeys: eligibleStaff.map(staff => staff.key).sort((a, b) => a.localeCompare(b, 'th')),
    staffOptions: eligibleStaff.map(staff => ({
      key: staff.key,
      name: staff.name,
      group: staff.group,
      position: staff.position,
    })).sort((a, b) => a.name.localeCompare(b.name, 'th')),
  };
}

/** รายการผู้อนุมัติรายกลุ่มงาน (ชีต Approvers: กลุ่มงาน | รายชื่อคั่นจุลภาค | ส่งต่อ หัวหน้า สสอ. = TRUE) */
function api_getApprovers_() {
  const sheet = getSheet_('Approvers');
  const lastRow = sheet.getLastRow();
  const data = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 3).getDisplayValues() : [];
  const approvers = [];
  data.forEach((row, i) => {
    const group = String(row[0] || '').trim();
    const names = String(row[1] || '').trim();
    if (!group && !names) return;
    approvers.push({
      row: 3 + i,
      group: group,
      names: names,
      forward: String(row[2] || '').trim().toUpperCase() === 'TRUE',
    });
  });
  const directory = adminApproverDirectory_();
  return withOk_(Object.assign({
    approvers: approvers,
    version: rowVersion_(data.reduce((all, row) => all.concat(row), [])),
  }, directory));
}

/** บันทึกตารางผู้อนุมัติทั้งตาราง (replace แถว 3 ลงไป) — เลี่ยงการ track เลขแถวรายแถว
 *  ตารางเล็ก (หลักสิบแถว) validate ครบทุกแถวก่อนเขียน แถวไหนพังจะไม่มีอะไรถูกแตะเลย */
function api_saveApprovers_(rows, expectedVersion, actor) {
  if (!Array.isArray(rows) || rows.length > 50) {
    return { ok: false, error: 'รายการต้องเป็น array ไม่เกิน 50 แถว' };
  }
  const seen = new Set();
  const directory = adminApproverDirectory_();
  const groupOptions = new Set(directory.groupOptions);
  const staffKeys = new Set(directory.staffKeys);
  const values = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {};
    const group = String(r.group || '').trim();
    const names = String(r.names || '').trim();
    if (!group) return { ok: false, error: 'แถวที่ ' + (i + 1) + ': กรุณาเลือกกลุ่มงาน' };
    if (group.length > 100) return { ok: false, error: 'แถวที่ ' + (i + 1) + ': ชื่อกลุ่มงานยาวเกิน 100 ตัวอักษร' };
    if (!groupOptions.has(group)) return { ok: false, error: 'แถวที่ ' + (i + 1) + ': ไม่พบกลุ่มงานในชีต Staff: ' + group };
    if (seen.has(group)) return { ok: false, error: 'ชื่อกลุ่มงานซ้ำกัน: ' + group };
    seen.add(group);
    if (!names) return { ok: false, error: 'แถวที่ ' + (i + 1) + ' (' + group + '): กรุณาเลือกผู้อนุมัติอย่างน้อยหนึ่งคน' };
    if (names.length > 500) return { ok: false, error: 'แถวที่ ' + (i + 1) + ' (' + group + '): รายชื่อยาวเกิน 500 ตัวอักษร' };
    const unknownNames = names.split(/[,，\n]/).map(name => name.trim().replace(/\s+/g, ' ')).filter(Boolean)
      .filter(name => !staffKeys.has(name));
    if (unknownNames.length) {
      return { ok: false, error: 'แถวที่ ' + (i + 1) + ' (' + group + '): ไม่พบรายชื่อในชีต Staff: ' + unknownNames.join(', ') };
    }
    values.push([group, names, r.forward ? 'TRUE' : '']);
  }
  return withAdminWriteLock_(function () {
    const sheet = getSheet_('Approvers');
    const lastRow = sheet.getLastRow();
    const current = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 3).getDisplayValues() : [];
    const currentVersion = rowVersion_(current.reduce((all, row) => all.concat(row), []));
    if (!expectedVersion || String(expectedVersion) !== currentVersion) {
      throw new Error('ตารางผู้อนุมัติถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดข้อมูลใหม่ก่อนบันทึก');
    }
    if (lastRow >= 3) sheet.getRange(3, 1, lastRow - 2, 3).clearContent();
    if (values.length) sheet.getRange(3, 1, values.length, 3).setValues(values.map(adminSheetRow_));
    // เขียนทับทั้งตาราง แต่จดเฉพาะกลุ่มงานที่เพิ่ม/ลบ/เปลี่ยน
    const byGroup = table => table.reduce((all, row) => (String(row[0]).trim() || String(row[1]).trim()
      ? Object.assign(all, { [String(row[0]).trim()]: { names: String(row[1]).trim(),
        forward: String(row[2]).trim().toUpperCase() === 'TRUE' } }) : all), {});
    const before = byGroup(current);
    const after = byGroup(values);
    Object.keys(before).forEach(group => {
      if (JSON.stringify(before[group]) !== JSON.stringify(after[group])) return;
      delete before[group];
      delete after[group];
    });
    if (Object.keys(before).length || Object.keys(after).length) {
      appendAdminAudit_(actor, 'save_approvers', 'Approvers', before, after);
    }
    return { ok: true };
  });
}

/** ตารางสรุปวันลา "อนุมัติแล้ว" รายคน×ประเภท ตามปีงบประมาณ (+เดือนถ้าเลือก) — นับตามวันเริ่มของใบ
 *  ให้ตรงแนวคิดโควตา/สรุปรายเดือนในระบบหลัก (ใบคร่อมเดือนนับเดือนที่เริ่ม)
 *  year เป็นปีงบประมาณ ค.ศ. ที่สิ้นสุด — หน้าเว็บแปลงปี พ.ศ. ให้ตอนแสดงผล
 *  คืน { ok, year, month, monthLabel, types, rows, columnTotals, grandTotal } */
function api_getLeaveReport(year, month) {
  try {
    const rawYear = String(year || '').trim();
    const yearNum = rawYear ? Number(rawYear) : reportFiscalYearCEForDate_(new Date());
    if (!/^\d{4}$/.test(String(yearNum)) || yearNum < 2000 || yearNum > 2200) {
      return { ok: false, error: 'ปีรายงานไม่ถูกต้อง' };
    }
    const monthStr = String(month || '').trim(); // '' = ทั้งปี หรือ 'YYYY-MM'
    if (monthStr && !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthStr)) {
      return { ok: false, error: 'รูปแบบเดือนไม่ถูกต้อง (YYYY-MM)' };
    }
    if (monthStr && reportFiscalYearCEForMonth_(monthStr) !== yearNum) {
      return { ok: false, error: 'เดือนรายงานต้องอยู่ในปีงบประมาณที่เลือก' };
    }

    const settings = api_getSettings();
    const dbId = String(settings.leave_database_id || '').trim();
    if (!dbId || dbId === 'your_leave_database_id') {
      return { ok: false, error: 'ยังไม่ได้ตั้งค่า leave_database_id ในชีต Settings' };
    }

    // หน้าต่างช่วงเวลา: ปี หรือ เดือนเดียว [from, to)
    let from;
    let to;
    let monthLabel;
    if (monthStr) {
      const parts = monthStr.split('-').map(Number);
      from = monthStr + '-01';
      to = parts[1] === 12 ? (parts[0] + 1) + '-01-01' : parts[0] + '-' + String(parts[1] + 1).padStart(2, '0') + '-01';
      monthLabel = REPORT_THAI_MONTHS[parts[1] - 1] + ' ' + (parts[0] + 543);
    } else {
      const bounds = reportFiscalYearBounds_(yearNum);
      from = bounds.from;
      to = bounds.to;
      monthLabel = 'ปีงบประมาณ ' + (yearNum + 543);
    }

    const payload = {
      filter: {
        and: [
          { property: REPORT_PROPS.status, select: { equals: REPORT_LEAVE_STATUS_APPROVED } },
          { property: REPORT_PROPS.date, date: { on_or_after: from + 'T00:00:00+07:00' } },
          { property: REPORT_PROPS.date, date: { before: to + 'T00:00:00+07:00' } },
        ],
      },
      page_size: 100,
    };
    const leaves = queryReportNotionPages_(resolveReportDataSourceId_(dbId), payload)
      .map(parseReportLeavePage_)
      .filter(leave => leave.leaveType);

    // รวมยอดตามคน คีย์ด้วย LINE userId (ใบเก่าไม่มี userId คีย์ด้วยชื่อเต็มแทน)
    const byKey = {};
    leaves.forEach(leave => {
      const key = leave.submitterUserId || 'name:' + leave.fullName;
      if (!byKey[key]) byKey[key] = { name: leave.fullName, group: leave.groupName, byType: {}, total: 0 };
      byKey[key].byType[leave.leaveType] = (byKey[key].byType[leave.leaveType] || 0) + (leave.workDays || 0);
      byKey[key].total += leave.workDays || 0;
    });

    // คอลัมน์ประเภท: เรียงตามลำดับมาตรฐานของระบบก่อน แล้วประเภทพิเศษตามตัวอักษรไทย
    const standardOrder = ['ลาป่วย', 'ลากิจ', 'ลาพักร้อน', 'ลาคลอด', 'ลาอุปสมบท/ลาบวช', 'ลาช่วยเหลือภรรยาคลอดบุตร', 'อื่นๆ'];
    const found = {};
    leaves.forEach(leave => { found[leave.leaveType] = true; });
    const types = standardOrder.filter(t => found[t]);
    Object.keys(found).sort((a, b) => a.localeCompare(b, 'th')).forEach(t => {
      if (!types.includes(t)) types.push(t);
    });

    // แถว = ทุกคนในทำเนียบ (ยอด 0 ก็แสดง เห็นว่าใครยังไม่ได้ใช้) เรียงชื่อ + ใบเก่านอกทำเนียบผนวกท้าย
    const staff = readReportStaff_();
    const makeRow = function (name, group, bucket) {
      return {
        name: name,
        group: group,
        cells: types.map(t => (bucket && bucket.byType[t]) || 0),
        total: bucket ? bucket.total : 0,
      };
    };
    const rows = staff
      .map(s => makeRow(s.name, s.group, byKey[s.lineUserId]))
      .sort((a, b) => a.name.localeCompare(b.name, 'th'));
    Object.keys(byKey).forEach(key => {
      const known = key.indexOf('name:') !== 0 && staff.some(s => s.lineUserId === key);
      if (!known) rows.push(makeRow(byKey[key].name + ' (นอกทำเนียบ)', byKey[key].group, byKey[key]));
    });

    const columnTotals = types.map((t, i) =>
      rows.reduce((sum, row) => sum + (row.cells[i] || 0), 0));
    const grandTotal = rows.reduce((sum, row) => sum + (row.total || 0), 0);

    return {
      ok: true,
      year: String(yearNum),
      month: monthStr,
      monthLabel: monthLabel,
      types: types,
      rows: rows,
      columnTotals: columnTotals,
      grandTotal: grandTotal,
    };
  } catch (err) {
    // ให้ router ส่วนกลางบันทึกรายละเอียดไว้ฝั่งระบบและแปลงเป็นข้อความสาธารณะ
    // ห้ามคืน err.message ตรง ๆ เพราะอาจมี response body/รหัสจาก Notion ปะปนอยู่
    throw err;
  }
}
