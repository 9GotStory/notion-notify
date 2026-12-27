/** เครื่องมือความปลอดภัยร่วม: เทียบค่าลับ, เซ็นปุ่มอนุมัติ, กันเหตุการณ์ซ้ำ (SecurityEvents) และบันทึก AuditLog */

const SECURITY_EVENTS_SHEET = 'SecurityEvents';
const AUDIT_LOG_SHEET = 'AuditLog';

function securityEventsSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(SECURITY_EVENTS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(SECURITY_EVENTS_SHEET);
    sheet.getRange(1, 1, 1, 4).setValues([['บันทึกความปลอดภัย', '', '', '']]);
    sheet.getRange(2, 1, 1, 4).setValues([['เวลา', 'ประเภท', 'รหัส', 'หมดอายุ']]);
    sheet.hideSheet();
  }
  return sheet;
}

// ข้อความที่ขึ้นต้นด้วย = ถูกชีตตีความเป็นสูตร ค่าจากภายนอก (เช่น ชื่อ LINE) จึงสั่งให้ชีตของเราทำงานได้
// เติม ' นำหน้าเพื่อบังคับเป็นข้อความ (ชีตไม่แสดงและไม่คืน ' ตอนอ่าน) — อ่านแล้วเขียนกลับจึงต้องผ่านที่นี่ซ้ำ
// ตัวเลขติดลบ/มีเครื่องหมายบวกยังเป็นตัวเลขตามเดิม (คู่กับ adminSheetText_ ใน apps/webapp/WebApp.gs)
function sheetText_(value) {
  return typeof value === 'string' && /^[=+\-@]/.test(value) && isNaN(Number(value)) ? "'" + value : value;
}

/** ใช้กับทุกแถวที่เขียนลงชีต (มี contract ใน scripts/check-syntax.js บังคับ) */
function sheetRow_(values) {
  return values.map(value => sheetText_(value));
}

function secureEqual_(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- ลายเซ็นปุ่มอนุมัติใบลา ----------

const LEAVE_POSTBACK_SECRET_PROPERTY = 'LEAVE_POSTBACK_SECRET';

/** อ่านกุญแจเซ็นปุ่มอนุมัติ — สร้างให้เองครั้งแรกที่ออกการ์ด (ลบ property ทิ้ง = ยกเลิกการ์ดทุกใบที่ค้างอยู่) */
function leavePostbackSecret_() {
  const props = PropertiesService.getScriptProperties();
  const existing = props.getProperty(LEAVE_POSTBACK_SECRET_PROPERTY);
  if (existing) return existing;
  // ใช้ document lock เพราะผู้เรียกส่วนใหญ่ถือ script lock อยู่แล้ว
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(10000)) throw new Error('ระบบกำลังเตรียมกุญแจปุ่มอนุมัติ กรุณาลองอีกครั้ง');
  try {
    const created = props.getProperty(LEAVE_POSTBACK_SECRET_PROPERTY);
    if (created) return created;
    const secret = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty(LEAVE_POSTBACK_SECRET_PROPERTY, secret);
    return secret;
  } finally {
    lock.releaseLock();
  }
}

function leavePostbackSignature_(action, pageId, assignmentRef, secret) {
  const value = JSON.stringify(['leave-postback-v1', action, pageId, assignmentRef]);
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(value, secret)).replace(/=+$/, '');
}

/** ตัวระบุ "รอบมอบหมายผู้อนุมัติ" ของใบ — ใบรุ่นเก่าที่ไม่มี assignmentId ใช้ digest ของรายชื่อผู้อนุมัติแทน */
function leaveAssignmentRef_(approverInfo) {
  if (approverInfo && approverInfo.assignmentId) return String(approverInfo.assignmentId);
  const userIds = approverInfo && Array.isArray(approverInfo.userIds) ? approverInfo.userIds.join(',') : '';
  return Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, userIds)).replace(/=+$/, '');
}

function signedLeavePostbackData_(action, leavePage) {
  const ref = leaveAssignmentRef_(leavePage.currentApprover);
  return JSON.stringify({ t: 'leave', a: action, p: leavePage.pageId, n: ref,
    s: leavePostbackSignature_(action, leavePage.pageId, ref, leavePostbackSecret_()) });
}

/** ตรวจว่าข้อมูลปุ่มมาจากการ์ดที่ระบบนี้ออกจริง โดยไม่อ่าน Notion/ชีต — ไม่มีกุญแจหรือไม่มีลายเซ็น = ไม่ผ่าน */
function isAuthenticLeavePostback_(data) {
  const secret = PropertiesService.getScriptProperties().getProperty(LEAVE_POSTBACK_SECRET_PROPERTY);
  if (!secret || !data || ![data.a, data.p, data.n, data.s].every(v => typeof v === 'string' && v)) return false;
  return secureEqual_(data.s, leavePostbackSignature_(data.a, data.p, data.n, secret));
}

function claimSecurityEventOnce_(type, id, ttlMs) {
  const eventId = String(id || '').trim();
  if (!eventId) return false;
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(10000)) throw new Error('ระบบกำลังตรวจคำขออื่นอยู่ กรุณาลองอีกครั้ง');
  try {
    // สร้างชีตภายใน lock ด้วย เพื่อไม่ให้คำขอแรกสองรายการแข่งกัน insert sheet ชื่อเดียวกัน
    const sheet = securityEventsSheet_();
    const now = Date.now();
    const lastRow = sheet.getLastRow();
    const rows = lastRow >= 3 ? sheet.getRange(3, 1, lastRow - 2, 4).getValues() : [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const expiresAt = rows[i][3] instanceof Date ? rows[i][3].getTime() : Number(rows[i][3]);
      if (expiresAt && expiresAt < now) sheet.deleteRow(3 + i);
      else if (String(rows[i][1]) === type && String(rows[i][2]) === eventId) return false;
    }
    sheet.appendRow(sheetRow_([new Date(now), type, eventId, new Date(now + ttlMs)]));
    return true;
  } finally {
    lock.releaseLock();
  }
}

function appendAuditEvent_(requestId, actorId, action, entityId, beforeState, afterState) {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(AUDIT_LOG_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(AUDIT_LOG_SHEET);
    sheet.getRange(1, 1, 2, 7).setValues([
      ['ประวัติการเปลี่ยนแปลงระบบลา', '', '', '', '', '', ''],
      ['เวลา', 'Request ID', 'ผู้ดำเนินการ', 'การกระทำ', 'รายการ', 'ก่อน', 'หลัง'],
    ]);
    sheet.hideSheet();
  }
  sheet.appendRow(sheetRow_([
    new Date(), String(requestId || ''), String(actorId || ''), String(action || ''), String(entityId || ''),
    String(beforeState || '').substring(0, 500), String(afterState || '').substring(0, 500),
  ]));
}

// ---------- การเข้าหน้าผู้ดูแลที่ไม่ผ่าน ----------

// ความยาวขั้นต่ำของรหัสกลาง — ค่าเดียวกับใน apps/webapp/WebApp.gs (เหตุผลอยู่ที่นั่น)
const ADMIN_TOKEN_MIN_LENGTH = 32;
const ADMIN_LOGIN_ALERT_ACTION = 'admin.login.alert';
const ADMIN_LOGIN_ALERT_CHECKED_PROPERTY = 'ADMIN_LOGIN_ALERT_CHECKED_AT';
const ADMIN_LOGIN_ALERT_SCAN_ROWS = 500;
const ADMIN_AUTH_FAILURE_WINDOW_SECONDS = 600;

/**
 * จดการเข้าหน้าผู้ดูแลที่ไม่ผ่าน — userId ว่าง = รหัสกลางผิด (ห้ามจดรหัสที่พิมพ์มา)
 * จดเฉพาะครั้งแรกของช่วง และครั้งที่ 5, 50, 500... เพื่อไม่ให้คนเดารหัสทำให้ชีตบวม
 * เกณฑ์ต้องตรงกับ recordAdminAuthFailure_ ใน apps/webapp/WebApp.gs
 */
function recordAdminAuthFailure_(userId) {
  try {
    const cache = CacheService.getScriptCache();
    const key = 'adminfail_' + (userId || 'token');
    const attempts = (Number(cache.get(key)) || 0) + 1;
    cache.put(key, String(attempts), ADMIN_AUTH_FAILURE_WINDOW_SECONDS);
    const alert = /^50*$/.test(String(attempts));
    if (attempts !== 1 && !alert) return;
    appendAuditEvent_('', userId || 'unknown', alert ? ADMIN_LOGIN_ALERT_ACTION : 'admin.login.failed', 'main', '',
      JSON.stringify({ via: userId ? 'line' : 'token', attempts: attempts }));
  } catch (err) {
    console.error('จดการเข้าระบบผู้ดูแลที่ไม่ผ่านไม่สำเร็จ: ' + err); // ห้ามกระทบผลการตรวจสิทธิ์
  }
}

/** แจ้งผู้ดูแลทาง LINE เมื่อ AuditLog มีแถว login.alert ใหม่ (จากโปรเจกต์นี้หรือ webapp) — รวมเป็นข้อความเดียวต่อรอบ */
function notifyAdminLoginAlerts_(settings) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(AUDIT_LOG_SHEET);
  const lastRow = sheet ? sheet.getLastRow() : 0;
  if (lastRow < 3) return 0;
  const props = PropertiesService.getScriptProperties();
  const checkedAt = Number(props.getProperty(ADMIN_LOGIN_ALERT_CHECKED_PROPERTY)) || 0;
  const firstRow = Math.max(3, lastRow - ADMIN_LOGIN_ALERT_SCAN_ROWS + 1);
  const alertTimes = sheet.getRange(firstRow, 1, lastRow - firstRow + 1, 4).getValues()
    .filter(row => row[3] === ADMIN_LOGIN_ALERT_ACTION)
    .map(row => new Date(row[0]).getTime())
    .filter(time => time > checkedAt);
  if (!alertTimes.length) return 0;
  props.setProperty(ADMIN_LOGIN_ALERT_CHECKED_PROPERTY, String(Math.max.apply(null, alertTimes)));

  logResult_(new Date(), 'security', 'มีการเข้าหน้าผู้ดูแลไม่สำเร็จหลายครั้งติดกัน — ดูแถว ' +
    ADMIN_LOGIN_ALERT_ACTION + ' ในชีต ' + AUDIT_LOG_SHEET);
  const admins = readStaffRoster_()
    .filter(staff => isApprovedStaffBinding_(staff) && isAdminStaffKey_(staffKey_(staff), settings));
  admins.forEach(staff => pushPrivateMessage_(staff.lineUserId, {
    type: 'text',
    text: '🔐 มีการเข้าหน้าผู้ดูแลไม่สำเร็จหลายครั้งติดกัน\n' +
      'ถ้าไม่ใช่ทีมงานของคุณ ให้เปลี่ยน ADMIN_TOKEN ทั้งสองโปรเจกต์ แล้วตรวจชีต ' + AUDIT_LOG_SHEET,
  }));
  return admins.length;
}
