'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

// A fixed Bangkok business date keeps boundary and cancellation assertions deterministic.
const FIXED_NOW = '2026-08-29T12:00:00+07:00';
const NativeDate = Date;
class FixedDate extends NativeDate {
  constructor(...args) {
    super(...(args.length ? args : [FIXED_NOW]));
  }
  static now() { return new NativeDate(FIXED_NOW).getTime(); }
}

function dateParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new NativeDate(date));
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function formatDate(date, timeZone, format) {
  const p = dateParts(date, timeZone);
  const replacements = {
    yyyy: p.year, yy: p.year.slice(-2), MM: p.month, dd: p.day,
    HH: p.hour, mm: p.minute, ss: p.second,
  };
  return format.replace(/yyyy|yy|MM|dd|HH|mm|ss/g, token => replacements[token]);
}

const state = {
  nextPage: 1,
  pages: new Map(),
  messages: [],
  replies: [],
  pageReads: 0,
  audits: [],
  auditRows: [],
  cache: new Map(),
  logs: [],
  expectedErrors: [],
  scriptProperties: { ADMIN_TOKEN: 'e2e-only-admin-token-0123456789abcdef' },
  settings: {
    leave_database_id: 'leave-db',
    line_group_id: 'group-main',
    leave_system_enabled: 'TRUE',
    leave_approval_enabled: 'TRUE',
    leave_type_options: 'ลาป่วย,ลากิจ,ลาพักร้อน,ลาคลอด,ลาอุปสมบท/ลาบวช,ลาช่วยเหลือภรรยาคลอดบุตร,อื่นๆ',
    second_approvers: 'ชาญ ชำนาญ',
  },
  profiles: {
    'token-owner': { userId: 'U-owner', displayName: 'Owner LINE' },
    'token-other': { userId: 'U-other', displayName: 'Other LINE' },
    'token-first': { userId: 'U-first', displayName: 'First Approver' },
    'token-chief': { userId: 'U-chief', displayName: 'Chief Approver' },
    'token-backup': { userId: 'U-backup', displayName: 'Backup Approver' },
    'token-unknown': { userId: 'U-unknown', displayName: 'Unknown LINE' },
  },
  roster: [
    { prefix: 'นาย', firstName: 'สมชาย', lastName: 'ทดสอบ', groupName: 'งานบริการ', position: 'เจ้าหน้าที่', lineUserId: 'U-owner', employmentType: 'ข้าราชการ' },
    { prefix: 'นางสาว', firstName: 'สมหญิง', lastName: 'ผู้อื่น', groupName: 'งานบริการ', position: 'เจ้าหน้าที่', lineUserId: 'U-other', employmentType: 'ข้าราชการ' },
    { prefix: 'นาย', firstName: 'อนุมัติ', lastName: 'ขั้นแรก', groupName: 'งานบริหาร', position: 'หัวหน้างาน', lineUserId: 'U-first', employmentType: 'ข้าราชการ' },
    { prefix: 'นาย', firstName: 'ชาญ', lastName: 'ชำนาญ', groupName: 'งานบริหาร', position: 'หัวหน้า สสอ.', lineUserId: 'U-chief', employmentType: 'ข้าราชการ' },
    { prefix: 'นางสาว', firstName: 'สำรอง', lastName: 'พร้อมงาน', groupName: 'งานบริหาร', position: 'เจ้าหน้าที่', lineUserId: 'U-backup', employmentType: 'ข้าราชการ' },
    { prefix: 'นาย', firstName: 'รอ', lastName: 'ผูกบัญชี', groupName: 'งานบริการ', position: 'เจ้าหน้าที่', lineUserId: '', employmentType: 'ข้าราชการ', employmentStatus: '', bindingStatus: '' },
  ],
  approvers: [
    { groupName: 'งานบริการ', approverNames: ['อนุมัติ ขั้นแรก'], forward: true },
    { groupName: 'งานบริหาร', approverNames: ['ชาญ ชำนาญ'], forward: false },
  ],
  quotaProfiles: [
    { yearBE: null, employmentType: 'ข้าราชการ', leaveType: 'ลาป่วย', quota: 120 },
  ],
};

state.roster = state.roster.map((staff, index) => Object.assign({
  row: 3 + index, employeeId: 'EMP' + (index + 1), employmentStatus: 'ACTIVE', bindingStatus: 'APPROVED',
  pendingLineUserId: '',
}, staff));

const context = vm.createContext({
  console: {
    log: (...args) => console.log(...args),
    warn: (...args) => console.warn(...args),
    error: (...args) => state.expectedErrors.push(args.map(String).join(' ')),
  },
  Date: FixedDate,
  Intl,
  Set,
  Map,
  JSON,
  Math,
  __e2e: state,
  Utilities: {
    formatDate,
    getUuid: () => 'assignment-' + String(state.nextPage) + '-' + String(state.audits.length),
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    computeDigest: (algorithm, value) => crypto.createHash('sha256').update(String(value), 'utf8').digest(),
    computeHmacSha256Signature: (value, key) =>
      crypto.createHmac('sha256', String(key)).update(String(value), 'utf8').digest(),
    // Apps Script keeps the "=" padding, unlike Node's base64url.
    base64EncodeWebSafe: value =>
      Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
  },
  PropertiesService: {
    getScriptProperties() {
      return {
        getProperty: key => state.scriptProperties[key] || null,
        setProperty: (key, value) => { state.scriptProperties[key] = String(value); },
        deleteProperty: key => { delete state.scriptProperties[key]; },
      };
    },
  },
  CacheService: {
    getScriptCache: () => ({ get: key => state.cache.get(key) || null, put: (key, value) => state.cache.set(key, value) }),
  },
  LockService: {
    getScriptLock() { return { tryLock: () => true, releaseLock() {} }; },
    getDocumentLock() { return { tryLock: () => true, releaseLock() {} }; },
  },
  SpreadsheetApp: {
    getActive() {
      return {
        getSheetByName(name) {
          if (name === 'AuditLog') {
            return {
              getLastRow: () => 2 + state.auditRows.length,
              getRange: (row, column, count) => ({ getValues: () => state.auditRows.slice(row - 3, row - 3 + count) }),
            };
          }
          return {
            getRange(row, column) {
              return {
                setValues(values) {
                  if (column !== 12) throw new Error('unexpected Staff write column ' + column);
                  const staff = state.roster.find(item => item.row === row);
                  if (!staff) throw new Error('unexpected Staff write row ' + row);
                  [staff.bindingStatus, staff.pendingLineUserId, staff.pendingLineDisplayName,
                    staff.bindingRequestedAt, staff.bindingApprovedBy, staff.bindingApprovedAt,
                    staff.bindingRequestId] = values[0].map(value => (/^=/.test(value) ? '#FORMULA:' + value : String(value).replace(/^'/, '')));
                },
              };
            },
          };
        },
      };
    },
    flush() {},
  },
});

const sourceDir = path.resolve(__dirname, '../apps/main');
fs.readdirSync(sourceDir)
  .filter(name => name.endsWith('.gs'))
  .sort()
  .forEach(name => vm.runInContext(
    fs.readFileSync(path.join(sourceDir, name), 'utf8'), context, { filename: name }));

// Replace only external boundaries. Production authentication and application code remain unchanged.
vm.runInContext(`
  verifyLineToken_ = function(token) {
    var profile = __e2e.profiles[String(token || '')];
    if (!profile) throw new Error('เซสชันหมดอายุ กรุณาปิดแล้วเปิดหน้านี้ใหม่');
    return Object.assign({}, profile);
  };
  getSettings_ = function() { return Object.assign({}, __e2e.settings); };
  readStaffRoster_ = function() { return __e2e.roster.map(function(row) { return Object.assign({}, row); }); };
  readApproversConfig_ = function() { return __e2e.approvers.map(function(row) {
    return { groupName: row.groupName, approverNames: row.approverNames.slice(), forward: row.forward };
  }); };
  readHolidaySet_ = function() { return new Set(); };
  readLeaveBalances_ = function() { return []; };
  readQuotaProfiles_ = function() { return __e2e.quotaProfiles.map(function(row) { return Object.assign({}, row); }); };
  appendAssigneeConflictWarning_ = function() {};
  resolveLeaveDataSourceId_ = function(value) { return value; };
  ensureLeaveSubstituteProperty_ = function() { return false; };
  recordLeaveNotificationFailure_ = function() { return 1; };
  clearLeaveNotificationFailure_ = function() {};
  claimSecurityEventOnce_ = function(source, id) { __e2e.audits.push({ type: 'claim', source: source, id: id }); return true; };
  appendAuditEvent_ = function(id, actor, action, target, before, after) {
    __e2e.audits.push({ id: id, actor: actor, action: action, target: target, before: before, after: after });
  };
  logResult_ = function(when, kind, message) { __e2e.logs.push({ kind: kind, message: String(message) }); };
  sendLineMessage_ = function(target, message) { __e2e.messages.push({ target: target, message: message }); };
  replyLineMessage_ = function(replyToken, message) {
    __e2e.replies.push({ replyToken: replyToken, message: message });
    return true;
  };
  sendLineMulticast_ = function(targets, message) {
    targets.forEach(function(target) { __e2e.messages.push({ target: target, message: message }); });
  };

  hydrateNotionText_ = function(page) {
    Object.keys(page.properties || {}).forEach(function(key) {
      var property = page.properties[key] || {};
      ['title', 'rich_text'].forEach(function(field) {
        (property[field] || []).forEach(function(item) {
          if (item.plain_text == null) item.plain_text = String(item.text && item.text.content || '');
        });
      });
    });
    return page;
  };

  createNotionLeavePage_ = function(payload) {
    var id = String(__e2e.nextPage++).padStart(32, '0');
    var page = hydrateNotionText_({
      id: id, url: 'memory://' + id, created_time: new Date().toISOString(), last_edited_time: new Date().toISOString(),
      properties: JSON.parse(JSON.stringify(payload.properties))
    });
    __e2e.pages.set(id, page);
    return JSON.parse(JSON.stringify(page));
  };
  getLeavePage_ = function(pageId) {
    __e2e.pageReads++;
    var page = __e2e.pages.get(String(pageId));
    if (!page) throw new Error('ไม่พบใบลา');
    return JSON.parse(JSON.stringify(page));
  };
  updateLeavePage_ = function(pageId, properties) {
    var page = __e2e.pages.get(String(pageId));
    if (!page) throw new Error('ไม่พบใบลา');
    Object.keys(properties).forEach(function(key) {
      page.properties[key] = JSON.parse(JSON.stringify(properties[key]));
    });
    hydrateNotionText_(page);
    page.last_edited_time = new Date().toISOString();
    return JSON.parse(JSON.stringify(page));
  };
  findLeaveByRequestId_ = function(leaveDatabaseId, requestId) {
    var matches = Array.from(__e2e.pages.values()).map(parseLeavePage_)
      .filter(function(leave) { return leave.requestId === requestId; });
    if (matches.length > 1) throw new Error('พบ Request ID ซ้ำใน Notion กรุณาติดต่อผู้ดูแลระบบ');
    return matches.length ? matches[0] : null;
  };
  getLeaveUsageForYear_ = function(leaveDatabaseId, userId, now) {
    var year = fiscalYearCEForDate_(now);
    var usage = {};
    Array.from(__e2e.pages.values()).map(parseLeavePage_).forEach(function(leave) {
      if (leave.submitterUserId !== userId || !isValidDateStr_(leave.start) ||
          fiscalYearCEForDateStr_(leave.start) !== year ||
          ![LEAVE_STATUS.approved, LEAVE_STATUS.pendingApprover, LEAVE_STATUS.pendingChiefOffice].includes(leave.status)) return;
      usage[leave.leaveType] = (usage[leave.leaveType] || 0) + leaveQuotaDays_(leave);
    });
    return usage;
  };
  getMyLeavesForYears_ = function(leaveDatabaseId, userId) {
    return Array.from(__e2e.pages.values()).map(parseLeavePage_)
      .filter(function(leave) { return leave.submitterUserId === userId; });
  };
  queryPendingLeaves_ = function() {
    return Array.from(__e2e.pages.values()).map(parseLeavePage_).filter(isPendingLeave_);
  };
  queryAdministrativeLeaves_ = function() {
    return Array.from(__e2e.pages.values()).map(parseLeavePage_);
  };
`, context);

function call(expression) {
  return vm.runInContext(expression, context);
}

function api(body) {
  context.__body = body;
  return vm.runInContext('handleApiRequest_(__body)', context);
}

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS ' + name);
  } catch (err) {
    failed++;
    console.error('FAIL ' + name + ': ' + (err && err.stack ? err.stack : err));
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message || 'assertion failed');
}
function requestId(n) {
  return '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
}
function submit(token, n, overrides) {
  return api(Object.assign({
    apiAction: 'submit', accessToken: token, requestId: requestId(n),
    leaveType: 'ลากิจ', reason: 'ทดสอบระบบ', start: '2026-09-01', end: '2026-09-02', period: 'เต็มวัน',
  }, overrides || {}));
}
function parsed(pageId) {
  context.__pageId = pageId;
  return call('parseLeavePage_(getLeavePage_(__pageId))');
}
/** Button data from the cards the system really sent, newest first; one that userId can see wins. */
function cardData(userId, pageId, action) {
  const found = [];
  state.messages.forEach(item => {
    if (item.message.type !== 'flex') return;
    const buttons = ((item.message.contents.footer || {}).contents || []).filter(part => part.action);
    buttons.forEach(button => {
      const data = JSON.parse(button.action.data);
      if (data.p === pageId && data.a === action) found.unshift({ target: item.target, data: button.action.data });
    });
  });
  const card = found.find(item => [userId, 'group-main'].includes(item.target)) || found[0];
  if (!card) throw new Error('no approval card was delivered for ' + pageId);
  return card.data;
}
function postback(userId, pageId, action, eventId) {
  return postbackRaw(userId, cardData(userId, pageId, action), eventId);
}
function postbackRaw(userId, data, eventId) {
  context.__event = { source: { userId }, replyToken: 'reply-' + eventId, postback: { data } };
  context.__eventId = eventId;
  return call('handleLeavePostback_(__event, __eventId)');
}

test('session requires a valid synthetic LINE token', () => {
  const missing = api({ apiAction: 'session' });
  const invalid = api({ apiAction: 'session', accessToken: 'bad-token' });
  assert(!missing.ok && /ไม่พบข้อมูลการเข้าสู่ระบบ/.test(missing.error), 'missing token was accepted');
  assert(!invalid.ok && /เซสชันหมดอายุ/.test(invalid.error), 'invalid token was accepted');
});

test('session distinguishes registered and unregistered users', () => {
  const registered = api({ apiAction: 'session', accessToken: 'token-owner' });
  const unregistered = api({ apiAction: 'session', accessToken: 'token-unknown' });
  assert(registered.ok && registered.registered && registered.name.includes('สมชาย'), 'registered session mismatch');
  assert(unregistered.ok && !unregistered.registered, 'unregistered session mismatch');
  assert(!unregistered.staffOptions && !unregistered.options.staffOptions,
    'unregistered session exposed the registered staff directory');
});

test('a LINE display name that looks like a formula is stored as text', () => {
  const staff = state.roster.find(item => item.employeeId === 'EMP6');
  const before = Object.assign({}, staff);
  const profile = state.profiles['token-unknown'];
  const displayName = profile.displayName;
  profile.displayName = '=HYPERLINK("https://example.com","x")';
  const result = api({ apiAction: 'bind', accessToken: 'token-unknown', employeeId: 'EMP6', requestId: requestId(97) });
  assert(result.ok && staff.pendingLineDisplayName === profile.displayName, 'stored: ' + staff.pendingLineDisplayName);
  profile.displayName = displayName;
  Object.assign(staff, before);
});

test('blank system statuses become PENDING only after a valid bind request', () => {
  const result = api({
    apiAction: 'bind', accessToken: 'token-unknown', employeeId: 'EMP6', requestId: requestId(90),
  });
  const staff = state.roster.find(item => item.employeeId === 'EMP6');
  assert(result.ok && result.pendingApproval, 'blank roster status could not request binding');
  assert(staff.employmentStatus === '', 'binding request set ACTIVE before admin approval');
  assert(staff.bindingStatus === 'PENDING' && staff.pendingLineUserId === 'U-unknown',
    'binding request did not persist PENDING candidate');
});

test('leave submission rejects a missing day period', () => {
  const result = submit('token-owner', 0, { period: '' });
  assert(!result.ok && /กรุณาเลือกช่วงวัน/.test(result.error), 'missing period was accepted');
  assert(state.pages.size === 0, 'missing period created a leave record');
});

let approvalPageId;
test('two-stage leave submission persists pending state and notifies first approver', () => {
  const result = submit('token-owner', 1);
  assert(result.ok && result.needsSecond && !result.autoApproved, 'submission result mismatch');
  approvalPageId = result.pageId;
  const leave = parsed(approvalPageId);
  assert(leave.status === 'รอผู้อนุมัติ', 'wrong initial status');
  assert(leave.currentApprover.userIds.includes('U-first'), 'wrong first approver');
  assert(state.messages.some(item => item.target === 'U-first'), 'first approver was not notified');
});

test('request id is idempotent for owner and rejected for another user', () => {
  const duplicate = submit('token-owner', 1);
  const collision = submit('token-other', 1);
  assert(duplicate.ok && duplicate.duplicate && duplicate.pageId === approvalPageId, 'owner retry created a duplicate');
  assert(!collision.ok && /รหัสคำขอนี้ถูกใช้แล้ว/.test(collision.error), 'cross-user request id collision passed');
  assert(state.pages.size === 1, 'idempotency changed page count');
});

test('unauthorized approver cannot mutate a pending leave', () => {
  postback('U-other', approvalPageId, 'approve', 'evt-wrong');
  assert(parsed(approvalPageId).status === 'รอผู้อนุมัติ', 'unauthorized approval changed status');
  assert(state.messages.some(item => item.target === 'U-other' && /ไม่ใช่ผู้อนุมัติ/.test(item.message.text)),
    'unauthorized approver did not receive a rejection');
});

test('approval follows the submitted snapshot even after config changes', () => {
  state.approvers[0].forward = false;
  postback('U-first', approvalPageId, 'approve', 'evt-first');
  let leave = parsed(approvalPageId);
  assert(leave.status === 'รอหัวหน้า สสอ.อนุมัติ', 'first approval did not advance stage');
  assert(leave.currentApprover.userIds.includes('U-chief'), 'chief was not assigned');
  state.approvers[0].forward = true;
  postback('U-chief', approvalPageId, 'approve', 'evt-final');
  leave = parsed(approvalPageId);
  assert(leave.status === 'อนุมัติ' && leave.currentApprover === null, 'final approval did not complete');
  postback('U-chief', approvalPageId, 'approve', 'evt-repeat');
  assert(parsed(approvalPageId).status === 'อนุมัติ', 'repeat postback changed final status');
});

test('approved future leave can be cancelled by owner but not another user', () => {
  const wrong = api({ apiAction: 'cancel', accessToken: 'token-other', pageId: approvalPageId, requestId: requestId(20) });
  assert(!wrong.ok && /ไม่ใช่เจ้าของ/.test(wrong.error), 'non-owner cancellation passed');
  const own = api({ apiAction: 'cancel', accessToken: 'token-owner', pageId: approvalPageId, requestId: requestId(21) });
  const auditCount = state.audits.filter(item => item.action === 'leave.cancel').length;
  const retry = api({ apiAction: 'cancel', accessToken: 'token-owner', pageId: approvalPageId, requestId: requestId(21) });
  assert(own.ok && parsed(approvalPageId).status === 'ยกเลิก', 'owner cancellation failed');
  assert(retry.ok && retry.duplicate, 'cancel retry was not idempotent');
  assert(state.audits.filter(item => item.action === 'leave.cancel').length === auditCount,
    'cancel retry appended another audit event');
});

test('overlapping leave is blocked per owner while cancelled leave no longer blocks', () => {
  const replacement = submit('token-owner', 30);
  assert(replacement.ok, 'cancelled leave still blocked a replacement request');
  const pageCount = state.pages.size;

  const exact = submit('token-owner', 31);
  const containing = submit('token-owner', 32, { start: '2026-09-01', end: '2026-09-03' });
  assert(!exact.ok && /ทับซ้อน/.test(exact.error), 'exact duplicate leave was accepted');
  assert(!containing.ok && /ทับซ้อน/.test(containing.error), 'containing leave range was accepted');
  assert(state.pages.size === pageCount, 'overlap rejection created a leave record');

  const otherOwner = submit('token-other', 33);
  assert(otherOwner.ok, 'another employee was incorrectly blocked by the same dates');

  const cancelled = api({ apiAction: 'cancel', accessToken: 'token-owner', pageId: replacement.pageId,
    requestId: requestId(34) });
  const afterCancellation = submit('token-owner', 35);
  assert(cancelled.ok && afterCancellation.ok, 'cancelled leave continued to block the date range');
});

let editablePageId;
test('pending leave can be edited by owner and is recalculated', () => {
  const created = submit('token-owner', 2, { start: '2026-09-07', end: '2026-09-07' });
  editablePageId = created.pageId;
  const wrong = api({ apiAction: 'update', accessToken: 'token-other', pageId: editablePageId,
    requestId: requestId(41), leaveType: 'ลาป่วย', reason: 'แก้โดยคนอื่น',
    start: '2026-09-08', end: '2026-09-08', period: 'เต็มวัน' });
  assert(!wrong.ok && /ไม่ใช่เจ้าของ/.test(wrong.error), 'non-owner edit passed');
  const ownBody = { apiAction: 'update', accessToken: 'token-owner', pageId: editablePageId,
    requestId: requestId(42),
    leaveType: 'ลาป่วย', reason: 'แก้ไขแล้ว', start: '2026-09-08', end: '2026-09-08', period: 'ครึ่งวันเช้า' };
  const own = api(ownBody);
  const leave = parsed(editablePageId);
  assert(own.ok && own.workDays === 0.5 && leave.leaveType === 'ลาป่วย' && leave.period === 'ครึ่งวันเช้า',
    'owner edit was not recalculated');
  const auditCount = state.audits.filter(item => item.action === 'leave.update').length;
  const retry = api(ownBody);
  assert(retry.ok && retry.duplicate && retry.workDays === 0.5, 'update retry was not idempotent');
  assert(state.audits.filter(item => item.action === 'leave.update').length === auditCount,
    'update retry appended another audit event');

  const blocker = submit('token-owner', 36, { start: '2026-09-09', end: '2026-09-09' });
  const conflictingEdit = api({ apiAction: 'update', accessToken: 'token-owner', pageId: editablePageId,
    requestId: requestId(43), leaveType: 'ลาป่วย', reason: 'ย้ายไปวันซ้ำ',
    start: '2026-09-09', end: '2026-09-09', period: 'เต็มวัน' });
  const unchanged = parsed(editablePageId);
  assert(blocker.ok && !conflictingEdit.ok && /ทับซ้อน/.test(conflictingEdit.error),
    'edit into another active leave was accepted');
  assert(unchanged.start === '2026-09-08' && unchanged.period === 'ครึ่งวันเช้า',
    'rejected edit mutated the original leave');
});

test('morning and afternoon can coexist but the same half-day or full day is blocked', () => {
  const morning = submit('token-owner', 44, {
    leaveType: 'ลาป่วย', start: '2026-09-10', end: '2026-09-10', period: 'ครึ่งวันเช้า',
  });
  const afternoon = submit('token-owner', 45, {
    leaveType: 'ลาป่วย', start: '2026-09-10', end: '2026-09-10', period: 'ครึ่งวันบ่าย',
  });
  const sameHalf = submit('token-owner', 46, {
    leaveType: 'ลาป่วย', start: '2026-09-10', end: '2026-09-10', period: 'ครึ่งวันเช้า',
  });
  const fullDay = submit('token-owner', 47, {
    leaveType: 'ลาป่วย', start: '2026-09-10', end: '2026-09-10', period: 'เต็มวัน',
  });
  assert(morning.ok && afternoon.ok, 'complementary half-days were blocked');
  assert(!sameHalf.ok && /ทับซ้อน/.test(sameHalf.error), 'duplicate morning leave was accepted');
  assert(!fullDay.ok && /ทับซ้อน/.test(fullDay.error), 'full-day leave was accepted over a half-day');
});

test('fiscal-year crossing and no-workday ranges are rejected', () => {
  const crossing = submit('token-owner', 3, { start: '2026-09-30', end: '2026-10-01' });
  const weekend = submit('token-owner', 4, { start: '2026-08-30', end: '2026-08-30' });
  assert(!crossing.ok && /ปีงบประมาณเดียวกัน/.test(crossing.error), 'fiscal crossing passed');
  assert(!weekend.ok && /ไม่มีวันทำการ/.test(weekend.error), 'weekend-only leave passed');
});

test('rejection is final and blocks editing', () => {
  const created = submit('token-owner', 5, { start: '2026-09-14', end: '2026-09-14' });
  postback('U-first', created.pageId, 'reject', 'evt-reject');
  assert(parsed(created.pageId).status === 'ไม่อนุมัติ', 'rejection did not persist');
  const edit = api({ apiAction: 'update', accessToken: 'token-owner', pageId: created.pageId,
    requestId: requestId(48), leaveType: 'ลากิจ', reason: 'ลองแก้',
    start: '2026-09-15', end: '2026-09-15', period: 'เต็มวัน' });
  assert(!edit.ok && /แก้ไขได้เฉพาะ/.test(edit.error), 'rejected leave could be edited');
  const replacement = submit('token-owner', 37, { start: '2026-09-14', end: '2026-09-14' });
  assert(replacement.ok, 'rejected leave still blocked a replacement request');
});

test('system closure blocks submit and edit but still allows cancellation', () => {
  const created = submit('token-owner', 6, { start: '2026-09-16', end: '2026-09-16' });
  state.settings.leave_system_enabled = 'FALSE';
  const blocked = submit('token-owner', 7, { start: '2026-09-17', end: '2026-09-17' });
  const blockedEdit = api({ apiAction: 'update', accessToken: 'token-owner', pageId: created.pageId,
    requestId: requestId(49), leaveType: 'ลาป่วย', reason: 'แก้',
    start: '2026-09-18', end: '2026-09-18', period: 'เต็มวัน' });
  const cancelled = api({ apiAction: 'cancel', accessToken: 'token-owner', pageId: created.pageId, requestId: requestId(22) });
  assert(!blocked.ok && /ปิดรับคำขอ/.test(blocked.error), 'closed system accepted submit');
  assert(!blockedEdit.ok && /ปิดรับคำขอ/.test(blockedEdit.error), 'closed system accepted edit');
  assert(cancelled.ok && parsed(created.pageId).status === 'ยกเลิก', 'closed system blocked cancellation');
  state.settings.leave_system_enabled = 'TRUE';
});

test('approval-disabled mode auto-approves and sends a notice without approval buttons', () => {
  state.settings.leave_system_enabled = 'TRUE';
  state.settings.leave_approval_enabled = 'FALSE';
  const result = submit('token-owner', 8, { start: '2026-09-21', end: '2026-09-21' });
  const leave = parsed(result.pageId);
  const groupNotice = state.messages.find(item => item.target === 'group-main' &&
    item.message && item.message.type === 'flex' && /แจ้งลาอัตโนมัติ/.test(item.message.altText || ''));
  assert(result.ok && result.autoApproved && leave.status === 'อนุมัติ', 'auto approval failed');
  assert(groupNotice && groupNotice.message.contents.footer.contents.length === 1,
    'auto-approved notice still contains approval controls');
  state.settings.leave_approval_enabled = 'TRUE';
});

test('submit-group-notice switch silences auto-mode submit and edit but keeps 1:1 replies', () => {
  state.settings.leave_system_enabled = 'TRUE';
  // ยื่นในโหมดอัตโนมัติที่ปิดการ์ดตอนยื่น: เงียบทั้งกลุ่ม แต่ยังยืนยัน 1:1 และจด "งดแจ้ง" ตั้งแต่สร้าง
  state.settings.leave_approval_enabled = 'FALSE';
  state.settings.leave_submit_group_notice_enabled = 'FALSE';
  const before = state.messages.length;
  const result = submit('token-owner', 12, { start: '2026-09-11', end: '2026-09-11' });
  const leave = parsed(result.pageId);
  const newMessages = state.messages.slice(before);
  assert(result.ok && result.autoApproved && result.groupNotice === false,
    'quiet submission result flags mismatch');
  assert(!newMessages.some(item => item.target === 'group-main'),
    'quiet mode still messaged the main group');
  assert(leave.status === 'อนุมัติ' && leave.notificationState === 'งดแจ้ง',
    'quiet mode left the notification state pending or lied as delivered');
  assert(newMessages.some(item => item.target === 'U-owner' && /บันทึกการลาแล้ว/.test(item.message.text || '')),
    'quiet mode dropped the submitter confirmation');
  const duplicate = submit('token-owner', 12, { start: '2026-09-11', end: '2026-09-11' });
  assert(duplicate.ok && duplicate.duplicate && duplicate.groupNotice === false,
    'quiet duplicate retry still claimed a group notice');

  // แก้ไข: ใบที่ยื่นตอนเปิดอนุมัติไว้ (ยังรออนุมัติ) แล้วองค์กรปิดอนุมัติ+ปิดการ์ดภายหลัง → แก้แล้วเงียบเหมือนกัน
  state.settings.leave_approval_enabled = 'TRUE';
  state.settings.leave_submit_group_notice_enabled = 'TRUE';
  const pending = submit('token-owner', 13, { start: '2026-09-04', end: '2026-09-04' });
  assert(pending.ok && parsed(pending.pageId).status === 'รอผู้อนุมัติ', 'baseline pending leave mismatch');
  const beforeEdit = state.messages.length;
  state.settings.leave_approval_enabled = 'FALSE';
  state.settings.leave_submit_group_notice_enabled = 'FALSE';
  const edit = api({ apiAction: 'update', accessToken: 'token-owner', pageId: pending.pageId,
    requestId: requestId(51), leaveType: 'ลากิจ', reason: 'แก้ไขเหตุผลขอลา',
    start: '2026-09-04', end: '2026-09-04', period: 'เต็มวัน' });
  assert(edit.ok && edit.autoApproved && edit.groupNotice === false, 'quiet edit result flags mismatch');
  assert(!state.messages.slice(beforeEdit).some(item => item.target === 'group-main'),
    'quiet mode still messaged the main group on edit');
  assert(parsed(pending.pageId).notificationState === 'งดแจ้ง',
    'quiet edit left the notification state pending or lied as delivered');
  state.settings.leave_submit_group_notice_enabled = 'TRUE';
  state.settings.leave_approval_enabled = 'TRUE';
});

test('notification retry respects mode: quiet pages suppressed truthfully, approval pages compensated', () => {
  const quietPage = Array.from(state.pages.values())
    .map(p => parsed(p.id))
    .find(l => l.status === 'อนุมัติ' && l.notificationState === 'งดแจ้ง');
  assert(quietPage, 'quiet-mode approved page fixture missing');

  // โหมดอัตโนมัติ + ปิดการ์ด: ใบอนุมัติในคิว retry ต้องถูกงดและรายงาน suppressed (ไม่ปลอมเป็นส่งสำเร็จ)
  state.settings.leave_approval_enabled = 'FALSE';
  state.settings.leave_submit_group_notice_enabled = 'FALSE';
  const beforeQuiet = state.messages.length;
  context.__quietPage = quietPage;
  assert(call('sendStoredLeaveNotification_(__quietPage, getSettings_())') === 'งดแจ้ง',
    'quiet-mode retry should report suppressed');
  assert(state.messages.length === beforeQuiet, 'quiet-mode retry still sent a message');

  // โหมดอนุมัติ + สวิตช์ปิด: ใบอนุมัติที่การ์ดเคยพังต้องได้การ์ดชดเชยเข้ากลุ่ม ห้ามงดเงียบ
  state.settings.leave_approval_enabled = 'TRUE';
  const beforeComp = state.messages.length;
  assert(call('sendStoredLeaveNotification_(__quietPage, getSettings_())') === 'แจ้งแล้ว',
    'approval-mode retry must not suppress approved pages');
  assert(state.messages.length === beforeComp + 1 &&
    state.messages[state.messages.length - 1].target === 'group-main',
    'approval-mode compensation card missing from the main group');
  state.settings.leave_submit_group_notice_enabled = 'TRUE';
});

test('short-notice personal leave warning stays out of the LINE group card', () => {
  state.settings.leave_approval_enabled = 'FALSE';
  const result = submit('token-owner', 10, { start: '2026-08-31', end: '2026-08-31' });
  const groupNotice = state.messages.filter(item => item.target === 'group-main' &&
    item.message && item.message.type === 'flex').pop();
  assert(result.ok && result.warnings.some(warning => /แจ้งล่วงหน้าไม่ถึง 3 วันทำการ/.test(warning)),
    'submitter did not receive the short-notice warning');
  assert(groupNotice && !/แจ้งล่วงหน้าไม่ถึง 3 วันทำการ/.test(JSON.stringify(groupNotice.message)),
    'short-notice warning cluttered the LINE group card');
  state.settings.leave_approval_enabled = 'TRUE';
});

test('first sick leave shows the personnel quota in the LINE group card', () => {
  state.settings.leave_approval_enabled = 'FALSE';
  const result = submit('token-owner', 11, {
    leaveType: 'ลาป่วย', start: '2026-09-22', end: '2026-09-22',
  });
  const groupNotice = state.messages.filter(item => item.target === 'group-main' &&
    item.message && item.message.type === 'flex').pop();
  const cardText = groupNotice ? JSON.stringify(groupNotice.message) : '';
  assert(result.ok && /ตรวจสอบสิทธิ์/.test(cardText) && /120 วันทำการ/.test(cardText),
    'first sick leave omitted its personnel quota from the LINE group card');
  state.settings.leave_approval_enabled = 'TRUE';
});

test('leave at or before today cannot be cancelled by self-service', () => {
  state.settings.leave_system_enabled = 'TRUE';
  state.settings.leave_approval_enabled = 'TRUE';
  const created = submit('token-owner', 9, { start: '2026-08-28', end: '2026-08-28', leaveType: 'ลาป่วย' });
  assert(created.ok, 'backdated sick leave could not be submitted');
  const cancel = api({ apiAction: 'cancel', accessToken: 'token-owner', pageId: created.pageId, requestId: requestId(23) });
  assert(!cancel.ok && /ถึงวันเริ่มแล้ว/.test(cancel.error), 'past leave cancellation passed');
});

test('myLeaves returns only the authenticated owner records and current fiscal usage', () => {
  const mine = api({ apiAction: 'myLeaves', accessToken: 'token-owner' });
  const other = api({ apiAction: 'myLeaves', accessToken: 'token-other' });
  const ownerCount = Array.from(state.pages.values()).map(page => parsed(page.id))
    .filter(leave => leave.submitterUserId === 'U-owner').length;
  const otherCount = Array.from(state.pages.values()).map(page => parsed(page.id))
    .filter(leave => leave.submitterUserId === 'U-other').length;
  assert(mine.ok && mine.leaves.length === ownerCount, 'owner leave history mismatch');
  assert(other.ok && other.leaves.length === otherCount, 'other user leave history mismatch');
  assert(mine.usage && mine.usage['ลาป่วย'], 'usage summary was not built');
});

test('registered session exposes all other registered staff without LINE ids', () => {
  const owner = api({ apiAction: 'session', accessToken: 'token-owner' });
  const chief = api({ apiAction: 'session', accessToken: 'token-chief' });
  assert(owner.ok && owner.staffOptions.some(item => item.key === 'สำรอง พร้อมงาน'),
    'registered substitute was missing');
  assert(!owner.staffOptions.some(item => item.key === 'สมชาย ทดสอบ'), 'session included the submitter');
  assert(owner.staffOptions.every(item => !Object.prototype.hasOwnProperty.call(item, 'userId')),
    'LINE user id leaked to the browser');
  assert(chief.canManageApprovals === true && owner.canManageApprovals === false,
    'chief management role mismatch');
});

test('substitute is validated, persisted, and shown in owner records', () => {
  const invalidSelf = submit('token-owner', 60, { start: '2026-09-23', end: '2026-09-23',
    substituteKey: 'สมชาย ทดสอบ' });
  assert(!invalidSelf.ok && /บุคคลอื่น/.test(invalidSelf.error), 'submitter could select self as substitute');
  const result = submit('token-owner', 61, { start: '2026-09-23', end: '2026-09-23',
    substituteKey: 'สำรอง พร้อมงาน' });
  const leave = parsed(result.pageId);
  const mine = api({ apiAction: 'myLeaves', accessToken: 'token-owner' });
  const row = mine.leaves.find(item => item.pageId === result.pageId);
  assert(result.ok && leave.substitute && leave.substitute.userId === 'U-backup', 'substitute was not persisted');
  assert(row && /สำรอง พร้อมงาน/.test(row.substituteName), 'owner row omitted substitute');
  context.__substituteLeave = leave;
  assert(/ผู้ปฏิบัติงานแทน/.test(call('JSON.stringify(buildLeaveApprovalBubble_(__substituteLeave))')),
    'approval card omitted substitute');
});

test('chief can reassign one pending leave to any registered staff and old card becomes invalid', () => {
  const result = submit('token-owner', 62, { start: '2026-09-24', end: '2026-09-24' });
  const denied = api({ apiAction: 'reassignApprover', accessToken: 'token-first', pageId: result.pageId,
    targetStaffKey: 'สำรอง พร้อมงาน', reason: 'ผู้อนุมัติเดิมไม่สะดวก', requestId: requestId(63) });
  assert(!denied.ok && /หัวหน้า สสอ/.test(denied.error), 'ordinary approver could reassign');
  const changed = api({ apiAction: 'reassignApprover', accessToken: 'token-chief', pageId: result.pageId,
    targetStaffKey: 'สำรอง พร้อมงาน', reason: 'ผู้อนุมัติเดิมไม่สะดวก', requestId: requestId(64) });
  const leave = parsed(result.pageId);
  assert(changed.ok && leave.currentApprover.userIds.join(',') === 'U-backup', 'reassignment was not persisted');
  const before = leave.status;
  postback('U-first', result.pageId, 'approve', 'old-card-event');
  assert(parsed(result.pageId).status === before, 'old approval card still mutated the leave');
  assert(state.messages.some(item => item.target === 'U-backup' && item.message.type === 'flex'),
    'backup approver did not receive a new card');
});

test('admin leave actions require the shared token and can adjust actual usage with audit', () => {
  const listDenied = api({ apiAction: 'adminLeaveList', token: 'wrong' });
  const list = api({ apiAction: 'adminLeaveList', token: state.scriptProperties.ADMIN_TOKEN });
  const registeredCount = state.roster.filter(staff =>
    staff.lineUserId && staff.employmentStatus === 'ACTIVE' && staff.bindingStatus === 'APPROVED').length;
  assert(!listDenied.ok && listDenied.code === 'UNAUTHORIZED', 'admin list accepted a bad token');
  assert(list.ok && list.staffOptions.length === registeredCount, 'admin list did not include registered staff');

  const result = submit('token-other', 65, { start: '2026-09-25', end: '2026-09-25' });
  postback('U-first', result.pageId, 'approve', 'adjust-first');
  postback('U-chief', result.pageId, 'approve', 'adjust-final');
  const adjusted = api({ apiAction: 'adminAdjustLeave', token: state.scriptProperties.ADMIN_TOKEN, pageId: result.pageId,
    requestId: requestId(66), resultStatus: 'อนุมัติ', leaveType: 'ลาป่วย',
    start: '2026-09-25', end: '2026-09-25', period: 'ครึ่งวันเช้า', reason: 'ป่วยจริง',
    substituteKey: 'สำรอง พร้อมงาน', adjustmentReason: 'ปรับตามเวลาที่ลาใช้จริง' });
  const leave = parsed(result.pageId);
  assert(adjusted.ok && leave.leaveType === 'ลาป่วย' && leave.workDays === 0.5,
    'actual leave adjustment was not recalculated');
  assert(/admin-adjust/.test(leave.audit) && state.audits.some(item => item.action === 'leave.admin-adjust'),
    'actual leave adjustment was not audited');
});

test('pending reminder notifies current approver at 24h and chief at 48h only once', () => {
  const result = submit('token-owner', 67, { start: '2026-09-28', end: '2026-09-28' });
  const page = state.pages.get(result.pageId);
  const info = JSON.parse(page.properties['ผู้อนุมัติปัจจุบัน'].rich_text[0].plain_text);
  info.assignedAt = new NativeDate(FIXED_NOW).getTime() - 49 * 3600000;
  info.assignedAt = new NativeDate(info.assignedAt).toISOString();
  info.assignmentId = 'aged-assignment';
  page.properties['ผู้อนุมัติปัจจุบัน'].rich_text[0].plain_text = JSON.stringify(info);
  page.properties['ผู้อนุมัติปัจจุบัน'].rich_text[0].text.content = JSON.stringify(info);
  const before = state.messages.length;
  call('pendingLeaveReminderJob()');
  const firstRun = state.messages.length;
  call('pendingLeaveReminderJob()');
  const leave = parsed(result.pageId);
  assert(firstRun > before && state.messages.some(item => item.target === 'U-first' && /24 ชั่วโมง/.test(item.message.text || '')),
    '24-hour approver reminder was missing');
  assert(state.messages.some(item => item.target === 'U-chief' && /48 ชั่วโมง/.test(item.message.text || '')),
    '48-hour chief notification was missing');
  assert(state.messages.length === firstRun, 'reminders were sent twice for the same assignment');
  assert(/approval-reminder:aged-assignment:24h/.test(leave.audit) &&
    /approval-reminder:aged-assignment:48h/.test(leave.audit), 'reminder audit markers were missing');
});

test('every outgoing LINE message uses a message type that LINE accepts', () => {
  const invalid = state.messages.filter(item => !['flex', 'text'].includes(item.message.type));
  assert(invalid.length === 0, invalid.length + ' card(s) were sent without a flex message wrapper');
  assert(state.messages.filter(item => item.message.type === 'flex').every(item => item.message.altText),
    'flex message without altText');
});

test('unsigned, altered, or borrowed button data is refused before any read, write, or push', () => {
  const target = submit('token-owner', 80, { start: '2026-10-05', end: '2026-10-05' });
  const other = submit('token-owner', 81, { start: '2026-10-06', end: '2026-10-06' });
  assert(target.ok && other.ok, 'setup leave was not created');
  const genuine = JSON.parse(cardData('U-first', target.pageId, 'approve'));
  const otherCard = JSON.parse(cardData('U-first', other.pageId, 'approve'));
  const variants = {
    'legacy card': { t: 'leave', a: 'approve', p: target.pageId },
    'blank signature': Object.assign({}, genuine, { s: '' }),
    'wrong signature': Object.assign({}, genuine, { s: 'A'.repeat(genuine.s.length) }),
    'swapped action': Object.assign({}, genuine, { a: 'reject' }),
    'other leave': Object.assign({}, otherCard, { p: target.pageId }),
    'other assignment': Object.assign({}, genuine, { n: 'assignment-forged' }),
  };
  Object.keys(variants).forEach(name => {
    const before = { page: JSON.stringify(state.pages.get(target.pageId)), messages: state.messages.length,
      audits: state.audits.length, logs: state.logs.length, reads: state.pageReads, replies: state.replies.length };
    postbackRaw('U-first', JSON.stringify(variants[name]), 'evt-forged');
    assert(JSON.stringify(state.pages.get(target.pageId)) === before.page, name + ' changed the leave');
    assert(state.messages.length === before.messages, name + ' triggered a push message');
    assert(state.audits.length === before.audits && state.logs.length === before.logs, name + ' wrote a sheet row');
    assert(state.pageReads === before.reads, name + ' reached Notion');
    assert(state.replies.length === before.replies + 1 && /ใช้ไม่ได้แล้ว/.test(state.replies[before.replies].message.text),
      name + ' did not tell the tapper that the card is unusable');
  });
  ['not-json', 'null', '{"t":"other"}'].forEach(data => postbackRaw('U-first', data, 'evt-noise'));
  assert(state.pageReads > 0 && parsed(target.pageId).status === 'รอผู้อนุมัติ', 'noise changed the leave');
  postback('U-first', target.pageId, 'approve', 'evt-genuine');
  assert(parsed(target.pageId).status === 'รอหัวหน้า สสอ.อนุมัติ', 'genuine card stopped working');
});

test('a card issued before the leave was edited cannot approve the edited leave', () => {
  const created = submit('token-owner', 82, { start: '2026-10-07', end: '2026-10-07' });
  const oldCard = cardData('U-first', created.pageId, 'approve');
  const edited = api({ apiAction: 'update', accessToken: 'token-owner', pageId: created.pageId,
    requestId: requestId(83), leaveType: 'ลากิจ', reason: 'เลื่อนวัน',
    start: '2026-10-08', end: '2026-10-08', period: 'เต็มวัน' });
  assert(created.ok && edited.ok, 'setup edit failed');
  postbackRaw('U-first', oldCard, 'evt-stale');
  assert(parsed(created.pageId).status === 'รอผู้อนุมัติ', 'stale card approved the edited leave');
  assert(/การ์ดล่าสุด/.test(state.messages[state.messages.length - 1].message.text || ''), 'stale card was not explained');
  postback('U-first', created.pageId, 'approve', 'evt-fresh');
  assert(parsed(created.pageId).status === 'รอหัวหน้า สสอ.อนุมัติ', 'latest card did not work');
});

test('an approver who is no longer active and approved cannot decide a leave', () => {
  const approver = state.roster.find(item => item.lineUserId === 'U-first');
  const created = submit('token-owner', 84, { start: '2026-10-09', end: '2026-10-09' });
  const cases = [{ employmentStatus: 'INACTIVE' }, { bindingStatus: 'REVOKED' }, { lineUserId: 'U-first-new' }];
  cases.forEach(change => ['approve', 'reject'].forEach(action => {
    const original = Object.assign({}, approver);
    const logs = state.logs.length;
    Object.assign(approver, change);
    postback('U-first', created.pageId, action, 'evt-inactive');
    Object.assign(approver, original);
    const label = JSON.stringify(change) + ' ' + action;
    assert(parsed(created.pageId).status === 'รอผู้อนุมัติ', label + ' changed the status');
    assert(state.logs.length === logs + 1 && /เปลี่ยนผู้อนุมัติ/.test(state.logs[logs].message), label + ' was not logged');
  }));
  postback('U-first', created.pageId, 'reject', 'evt-active-again');
  assert(parsed(created.pageId).status === 'ไม่อนุมัติ', 'active approver was blocked');
});

test('pending leaves from before signing can be re-sent with a working card', () => {
  const created = submit('token-other', 85, { start: '2026-10-12', end: '2026-10-12' });
  const orphan = submit('token-other', 86, { start: '2026-10-14', end: '2026-10-14' });
  const property = pageId => state.pages.get(pageId).properties['ผู้อนุมัติปัจจุบัน'].rich_text[0];
  const rewrite = (pageId, change) => {
    const info = JSON.parse(property(pageId).plain_text);
    change(info);
    property(pageId).plain_text = JSON.stringify(info);
  };
  rewrite(created.pageId, info => { delete info.assignmentId; delete info.assignedAt; });
  rewrite(orphan.pageId, info => { info.userIds = ['U-left-office']; });
  const pending = call('queryPendingLeaves_()').length;
  const before = state.messages.length;
  const result = call('resendPendingLeaveCards_(getSettings_())');
  assert(result.sent === pending - 1 && result.failed === 0, 'unexpected resend result ' + JSON.stringify(result));
  assert(result.needsReassign.length === 1 && /2569/.test(result.needsReassign[0]), 'orphaned leave was not reported');
  assert(state.messages.length === before + pending - 1, 'resend sent an unexpected number of messages');
  postback('U-first', created.pageId, 'approve', 'evt-resent');
  assert(parsed(created.pageId).status === 'รอหัวหน้า สสอ.อนุมัติ', 're-sent card did not work');
});

test('admin leave changes name the LINE admin, and failed admin logins are recorded and alerted', () => {
  state.settings.admin_staff = 'สำรอง พร้อมงาน';
  const created = submit('token-other', 95, { start: '2026-10-19', end: '2026-10-19' });
  const change = { pageId: created.pageId, targetStaffKey: 'ชาญ ชำนาญ', reason: 'ผู้อนุมัติไม่อยู่', requestId: requestId(96) };
  const reassigned = api(Object.assign({ apiAction: 'adminReassignApprover', accessToken: 'token-backup' }, change));
  const audit = state.audits.filter(item => item.action === 'leave.reassign').pop();
  assert(reassigned.ok && /U-backup/.test(audit.actor) && /สำรอง พร้อมงาน/.test(audit.actor), 'audit log did not name the admin');
  assert(/สำรอง พร้อมงาน \(ผู้ดูแลระบบ\) เปลี่ยนผู้อนุมัติ/.test(parsed(created.pageId).audit), 'leave audit did not name the admin');
  assert(!state.messages.slice(-4).some(item => /สำรอง พร้อมงาน/.test(item.message.text || '')), 'admin name leaked into LINE messages');

  ['evt-admin-named-1', 'evt-admin-named-2'].forEach(eventId => {
    const current = parsed(created.pageId).currentApprover;
    if (current) postback(current.userIds[0], created.pageId, 'approve', eventId);
  });
  const adjusted = api({ apiAction: 'adminAdjustLeave', accessToken: 'token-backup', pageId: created.pageId,
    requestId: requestId(97), resultStatus: 'ยกเลิก', leaveType: 'ลากิจ', start: '2026-10-19', end: '2026-10-19',
    period: 'เต็มวัน', reason: 'ไม่ได้ลา', adjustmentReason: 'มาปฏิบัติงานตามปกติ' });
  assert(adjusted.ok, 'adjustment failed: ' + adjusted.error);
  assert(/U-backup/.test(state.audits.filter(item => item.action === 'leave.admin-adjust').pop().actor), 'adjust audit has no actor');
  assert(/สำรอง พร้อมงาน.*ผู้ดูแลปรับผล/.test(parsed(created.pageId).audit), 'adjusted leave did not name the admin');

  const count = state.audits.length;
  for (let i = 0; i < 6; i++) assert(!api({ apiAction: 'adminLeaveList', token: 'wrong-guess' }).ok, 'bad token accepted');
  api({ apiAction: 'adminLeaveList', token: '' });
  const recorded = state.audits.slice(count).map(item => item.action);
  assert(recorded.filter(action => action === 'admin.login.alert').length === 1 && recorded.length <= 2,
    'unexpected login failure rows ' + recorded);
  assert(!JSON.stringify(state.audits).includes('wrong-guess'), 'attempted token was stored');

  state.auditRows = [
    [new NativeDate(FIXED_NOW), '', 'admin', 'admin.save_settings', 'Settings', '', ''],
    [new NativeDate(FIXED_NOW), '', 'unknown', 'admin.login.alert', 'main', '', '{"attempts":5}'],
  ];
  const alerts = () => state.messages.filter(item => /หน้าผู้ดูแลไม่สำเร็จ/.test(item.message.text || ''));
  call('pendingLeaveReminderJob()');
  assert(alerts().length === 1 && alerts()[0].target === 'U-backup', 'admin was not alerted');
  call('pendingLeaveReminderJob()');
  assert(alerts().length === 1, 'the same alert was sent twice');
  state.settings.admin_staff = '';
});

test('a short shared admin token is refused without blocking LINE admins', () => {
  const original = state.scriptProperties.ADMIN_TOKEN;
  state.settings.admin_staff = 'สำรอง พร้อมงาน';
  ['short-token', 'x'.repeat(31), ''].forEach(token => {
    state.scriptProperties.ADMIN_TOKEN = token;
    const shared = api({ apiAction: 'adminLeaveList', token });
    assert(!shared.ok && shared.code === 'UNCONFIGURED' && /32/.test(shared.error), 'short token result: ' + JSON.stringify(shared));
    assert(api({ apiAction: 'adminLeaveList', token: '', accessToken: 'token-backup' }).ok, 'LINE admin was blocked');
    const expired = api({ apiAction: 'adminLeaveList', token: '', accessToken: 'expired-line-token' });
    assert(expired.code === 'UNAUTHORIZED', 'an expired LINE session was reported as ' + expired.code);
  });
  state.scriptProperties.ADMIN_TOKEN = 'x'.repeat(32);
  assert(api({ apiAction: 'adminLeaveList', token: 'x'.repeat(32) }).ok, 'a 32-character token was refused');
  state.scriptProperties.ADMIN_TOKEN = original;
  state.settings.admin_staff = '';
});

// Must stay last: it inspects every card the scenarios above sent.
test('leave reasons reach approvers privately and never the group', () => {
  const alerts = [];
  context.SpreadsheetApp.getUi = () => ({ alert: message => alerts.push(message) });
  call('testLeaveCardNow()');
  assert(/ส่งการ์ดตัวอย่างแล้ว/.test(alerts[0]), 'the sample card was not sent: ' + alerts[0]);

  const cards = state.messages.filter(item => item.message.type === 'flex');
  const reasonOf = item => {
    const row = item.message.contents.body.contents[1].contents.find(line => line.contents[0].text === 'เหตุผล:');
    return row ? row.contents[1].text : null;
  };
  const isNotice = item => item.message.contents.header.contents[0].text === 'แจ้งการลา';
  const group = cards.filter(item => item.target === 'group-main');
  const approvals = group.filter(item => !isNotice(item));
  const notices = group.filter(isNotice);
  assert(approvals.length > 1 && notices.length, 'the scenarios no longer send both kinds of group card');
  assert(approvals.every(item => reasonOf(item) === 'ไม่แสดงในกลุ่ม'), 'a group approval card shows: ' +
    approvals.map(reasonOf).join(' | '));
  assert(notices.every(item => reasonOf(item) === null), 'a group notice shows: ' + notices.map(reasonOf).join(' | '));
  assert(cards.some(item => item.target !== 'group-main' && reasonOf(item) === 'ทดสอบระบบ'),
    'private approval cards lost the reason');
  const groupText = JSON.stringify(state.messages.filter(item => item.target === 'group-main'));
  ['ทดสอบระบบ', 'แก้ไขแล้ว', 'แก้ไขเหตุผลขอลา', 'เลื่อนวัน', 'ป่วยจริง'].forEach(reason =>
    assert(!groupText.includes(reason), 'the group received a leave reason: ' + reason));
});

console.log('Synthetic leave E2E: ' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
