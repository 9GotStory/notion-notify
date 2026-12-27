/** เครื่องมือความปลอดภัยร่วม: เทียบค่าลับ, กันเหตุการณ์ซ้ำ (SecurityEvents) และบันทึก AuditLog */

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

function secureEqual_(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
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
    sheet.appendRow([new Date(now), type, eventId, new Date(now + ttlMs)]);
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
  sheet.appendRow([
    new Date(), String(requestId || ''), String(actorId || ''), String(action || ''), String(entityId || ''),
    String(beforeState || '').substring(0, 500), String(afterState || '').substring(0, 500),
  ]);
}
