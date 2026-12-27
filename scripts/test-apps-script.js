'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const mainCrypto = require('crypto');

function dateParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZone === 'UTC' ? 'UTC' : timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(date));
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function formatDate(date, timeZone, format) {
  const p = dateParts(date, timeZone);
  const replacements = {
    yyyy: p.year,
    yy: p.year.slice(-2),
    MM: p.month,
    dd: p.day,
    HH: p.hour,
    mm: p.minute,
    ss: p.second,
  };
  return format.replace(/yyyy|yy|MM|dd|HH|mm|ss/g, token => replacements[token]);
}

const scriptProperties = new Map([['LEAVE_POSTBACK_SECRET', 'unit-test-only-postback-secret']]);
const context = vm.createContext({
  console,
  Intl,
  Set,
  Map,
  Utilities: {
    formatDate,

    getUuid: () =>
      '123e4567-e89b-42d3-a456-426614174000',

    Charset: {
      UTF_8: 'UTF_8',
    },

    DigestAlgorithm: {
      SHA_256: 'SHA_256',
    },

    computeDigest: (algorithm, value) => {
      if (algorithm !== 'SHA_256') {
        throw new Error(
          'Unsupported digest algorithm: ' + algorithm
        );
      }

      return mainCrypto
        .createHash('sha256')
        .update(String(value), 'utf8')
        .digest();
    },

    computeHmacSha256Signature: (
      value,
      key
    ) => mainCrypto
      .createHmac(
        'sha256',
        String(key)
      )
      .update(
        String(value),
        'utf8'
      )
      .digest(),

    base64EncodeWebSafe: value =>
      Buffer
        .from(value)
        .toString('base64url'),

    base64Encode: value =>
      Buffer
        .from(value)
        .toString('base64'),
  },
  PropertiesService: {
    getScriptProperties() {
      return { getProperty: name => scriptProperties.get(name) || null };
    },
  },
});

const sourceDir = path.resolve(__dirname, '../apps/main');
fs.readdirSync(sourceDir)
  .filter(name => name.endsWith('.gs'))
  .sort()
  .forEach(name => {
    const source = fs.readFileSync(path.join(sourceDir, name), 'utf8');
    vm.runInContext(source, context, { filename: name });
  });

const result = vm.runInContext('runUnitTests()', context);
if (!result || result.failed !== 0) process.exitCode = 1;

vm.runInContext(`(function () {
  const cache = new Map();
  const formatDate = Utilities.formatDate;
  const stubs = {
    Utilities: { ...Utilities, formatDate: (date, zone, pattern) =>
      pattern === 'yyyy-MM' ? '2026-12' : formatDate(date, zone, pattern) },
    CacheService: { getScriptCache: () => ({ get: key => cache.get(key), put: (key, value) => cache.set(key, value) }) },
    verifyLineToken_: () => ({ userId: 'U_SUBMITTER' }),
    readStaffRoster_: createTestRoster_,
    getSettings_: () => ({ notion_database_id: 'fixture-schedule', leave_database_id: 'fixture-leave' }),
    resolveDataSourceId_: id => id,
    queryNotionPages_: () => [{ properties: {
      [PROPS_NOTION.title]: { title: [{ plain_text: 'ตรวจเยี่ยมหลายวัน' }] },
      [PROPS_NOTION.date]: { date: { start: '2026-12-08T14:00:00+07:00', end: '2026-12-09T16:00:00+07:00' } },
      [PROPS_NOTION.assignee]: { multi_select: [{ name: 'สมศักดิ์' }] },
    } }],
    getApprovedLeavesForRange_: () => [
      { firstName: 'สมศักดิ์', start: '2026-12-08', period: 'ครึ่งวันเช้า', leaveType: 'ลาพักผ่อน' },
    ],
    readHolidaySet_: () => new Set(),
  };
  const originals = Object.fromEntries(Object.keys(stubs).map(key => [key, globalThis[key]]));
  Object.assign(globalThis, stubs);
  try {
    const staff = handleApiRequest_({ apiAction: 'schedule', month: '2026-12', accessToken: 'synthetic-schedule-session' });
    assertTrue_(staff.ok && staff.full, 'Expected the Staff View schedule');
    assertEqual_(staff.items.map(row => row.date).join(','), '2026-12-08,2026-12-09');
    assertEqual_(staff.leaves[0].period, 'ครึ่งวันเช้า');
    assertEqual_(staff.items[0].time, '14:00–16:00');
    assertEqual_((staff.items[0].assigneesOnLeave || []).join(','), 'สมศักดิ์');
    assertFalse_('assigneesOnLeave' in staff.items[1], 'Conflict must stay on the affected Schedule Day');
    const publicView = handleApiRequest_({ apiAction: 'schedule', month: '2026-12' });
    assertTrue_(publicView.ok && !publicView.full, 'Expected the Public View schedule after the authorized read');
    assertEqual_(publicView.items.map(row => row.date).join(','), '2026-12-08,2026-12-09');
    assertFalse_(publicView.items.some(row => 'assigneesOnLeave' in row || 'assignees' in row));
    assertEqual_(publicView.leaves.length, 0);
    console.log('PASS testSchedulePerDayAssigneeLeaveConflictProjection');
  } finally {
    Object.assign(globalThis, originals);
  }
})()`, context);

const webappContext = vm.createContext({ console, Utilities: { formatDate } });
const webappSource = fs.readFileSync(path.resolve(__dirname, '../apps/webapp/WebApp.gs'), 'utf8');
vm.runInContext(webappSource, webappContext, { filename: 'WebApp.gs' });
const normalizedAdminLeaveType = vm.runInContext(
  "adminNormalizeLeaveType_('ลาช่วยเหลือภริยาคลอดบุตร')", webappContext);
if (normalizedAdminLeaveType !== 'ลาช่วยเหลือภรรยาคลอดบุตร') {
  console.error('FAIL testAdminLeaveTypeSpelling');
  process.exitCode = 1;
} else {
  console.log('PASS testAdminLeaveTypeSpelling');
}
const staffRosterLifecycle = vm.runInContext(`({
  complete: adminStaffRosterComplete_(['นาย', 'สมศักดิ์', 'ใจดี', 'บริหาร', 'นักวิชาการ', '', '', '', 'ข้าราชการ', 'EMP001']),
  missingPosition: adminStaffRosterComplete_(['นาย', 'สมศักดิ์', 'ใจดี', 'บริหาร', '', '', '', '', 'ข้าราชการ', 'EMP001']),
})`, webappContext);
if (!staffRosterLifecycle.complete || staffRosterLifecycle.missingPosition) {
  console.error('FAIL testAdminStaffRosterLifecycle');
  process.exitCode = 1;
} else {
  console.log('PASS testAdminStaffRosterLifecycle');
}
const approverDirectory = vm.runInContext(`(function () {
  var original = readReportStaff_;
  readReportStaff_ = function () { return [
    { key: 'อนุมัติ หนึ่ง', name: 'นาย อนุมัติ หนึ่ง', group: 'งานบริการ', position: 'หัวหน้างาน', lineUserId: 'U1', employmentStatus: 'ACTIVE', bindingStatus: 'APPROVED' },
    { key: 'รอ ผูก', name: 'นาย รอ ผูก', group: 'งานบริการ', position: 'เจ้าหน้าที่', lineUserId: '', employmentStatus: '', bindingStatus: '' },
    { key: 'หยุด ใช้', name: 'นาย หยุด ใช้', group: 'งานบริหาร', position: 'เจ้าหน้าที่', lineUserId: 'U2', employmentStatus: 'INACTIVE', bindingStatus: 'APPROVED' },
  ]; };
  try {
    return {
      directory: adminApproverDirectory_(),
      invalidGroup: api_saveApprovers_([{ group: 'งานนอกระบบ', names: 'อนุมัติ หนึ่ง' }], 'version'),
      invalidStaff: api_saveApprovers_([{ group: 'งานบริการ', names: 'รอ ผูก' }], 'version'),
    };
  } finally {
    readReportStaff_ = original;
  }
})()`, webappContext);
if (approverDirectory.directory.groupOptions.join(',') !== 'งานบริการ,งานบริหาร' ||
    approverDirectory.directory.staffKeys.join(',') !== 'อนุมัติ หนึ่ง' ||
    approverDirectory.directory.staffOptions[0].position !== 'หัวหน้างาน' ||
    approverDirectory.invalidGroup.ok !== false || !/ไม่พบกลุ่มงาน/.test(approverDirectory.invalidGroup.error) ||
    approverDirectory.invalidStaff.ok !== false || !/ไม่พบรายชื่อ/.test(approverDirectory.invalidStaff.error)) {
  console.error('FAIL testAdminApproverDirectory');
  process.exitCode = 1;
} else {
  console.log('PASS testAdminApproverDirectory');
}
const validBalanceError = vm.runInContext(
  "validateBalanceInput_('2570', 'สมศักดิ์ ใจดี', 'ลากิจ', '1', '', 'ปรับตามเอกสาร HR')", webappContext);
const shortBalanceReason = vm.runInContext(
  "validateBalanceInput_('2570', 'สมศักดิ์ ใจดี', 'ลากิจ', '1', '', 'สั้น')", webappContext);
const balanceRowWidth = vm.runInContext(
  "balanceRowValues_('2570', 'สมศักดิ์ ใจดี', 'ลากิจ', '1', '', 'ปรับตามเอกสาร HR', 'request-1', 'ผู้ดูแล').length",
  webappContext);
const balanceRequestMatch = vm.runInContext(
  "balanceRequestMatches_(['2570', 'สมศักดิ์  ใจดี', 'ลากิจ', '1.0', '', 'ปรับตามเอกสาร HR'], '2570', 'สมศักดิ์ ใจดี', 'ลากิจ', '1', '', 'ปรับตามเอกสาร HR')",
  webappContext);
if (validBalanceError !== null || !/5 ตัวอักษร/.test(String(shortBalanceReason)) ||
    balanceRowWidth !== 9 || !balanceRequestMatch) {
  console.error('FAIL testAdminBalanceValidation');
  process.exitCode = 1;
} else {
  console.log('PASS testAdminBalanceValidation');
}
const validRetentionErrors = vm.runInContext("validateSettings_({ logs_retention_days: '90' })", webappContext);
const invalidRetentionErrors = vm.runInContext("validateSettings_({ logs_retention_days: '29' })", webappContext);
if (validRetentionErrors.length || !invalidRetentionErrors.some(error => /30-3650/.test(error))) {
  console.error('FAIL testAdminLogRetentionValidation');
  process.exitCode = 1;
} else {
  console.log('PASS testAdminLogRetentionValidation');
}

// ---------- Seam 2: Admin WebApp Settings & Overview API harness ----------
function makeFakeAdminSheet(initialRows, initialFormulas) {
  // Rows 1-2 are title and header; data rows start at row 3.
  const rows = [
    ['Title', '', ''],
    ['Key', 'Value', 'Description'],
  ].concat((initialRows || []).map(row => row.slice()));
  const formulas = [
    ['', '', ''],
    ['', '', ''],
  ].concat((initialFormulas || []).map(row => row.slice()));

  function ensureFormulaRow(index) {
    while (formulas.length <= index) formulas.push([]);
  }

  return {
    rows,
    formulas,
    appendedRows: [],
    getLastRow() {
      return rows.length;
    },
    deleteRow(row) {
      rows.splice(row - 1, 1);
      formulas.splice(row - 1, 1);
    },
    hideSheet() {},
    getRange(startRow, startCol, numRows = 1, numCols = 1) {
      const r0 = startRow - 1;
      const c0 = startCol - 1;
      return {
        getDisplayValue() { return this.getDisplayValues()[0][0]; },
        setValue(value) { this.setValues([[value]]); },
        clearContent() { this.setValues(Array.from({ length: numRows }, () => Array(numCols).fill(''))); },
        getDisplayValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const src = rows[r0 + r] || [];
            const line = [];
            for (let c = 0; c < numCols; c++) {
              const cell = src[c0 + c];
              line.push(cell == null ? '' : String(cell));
            }
            out.push(line);
          }
          return out;
        },
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const src = rows[r0 + r] || [];
            const line = [];
            for (let c = 0; c < numCols; c++) {
              line.push(src[c0 + c] === undefined ? '' : src[c0 + c]);
            }
            out.push(line);
          }
          return out;
        },
        getFormulas() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const src = formulas[r0 + r] || [];
            const line = [];
            for (let c = 0; c < numCols; c++) {
              line.push(src[c0 + c] || '');
            }
            out.push(line);
          }
          return out;
        },
        setValues(newValues) {
          for (let r = 0; r < numRows; r++) {
            while (rows.length <= r0 + r) rows.push([]);
            ensureFormulaRow(r0 + r);
            for (let c = 0; c < numCols; c++) {
              // A leading apostrophe forces text and is not part of the stored value.
              const raw = newValues[r][c];
              const isText = typeof raw === 'string' && raw.startsWith("'");
              const val = isText ? raw.slice(1) : raw;
              if (!isText && typeof val === 'string' && val.startsWith('=')) {
                const preservedEvaluated = formulas[r0 + r][c0 + c] === val ? rows[r0 + r][c0 + c] : val;
                formulas[r0 + r][c0 + c] = val;
                rows[r0 + r][c0 + c] = preservedEvaluated;
              } else {
                formulas[r0 + r][c0 + c] = '';
                rows[r0 + r][c0 + c] = val;
              }
            }
          }
        },
      };
    },
    appendRow(rowValues) {
      const copy = rowValues.map(val => (typeof val === 'string' && val.startsWith("'") ? val.slice(1) : val));
      rows.push(copy);
      formulas.push(rowValues.map(val => (typeof val === 'string' && val.startsWith('=') ? val : '')));
      this.appendedRows.push(copy);
    },
  };
}

function makeWebappApiHarness(sheetMap) {
  const sheets = Object.assign({
    Settings: makeFakeAdminSheet([]),
    Logs: makeFakeAdminSheet([]),
    Staff: makeFakeAdminSheet([]),
    Holidays: makeFakeAdminSheet([]),
    Approvers: makeFakeAdminSheet([]),
    QuotaProfiles: makeFakeAdminSheet([]),
    LeaveBalances: makeFakeAdminSheet([]),
  }, sheetMap || {});

  const props = new Map([
    ['SPREADSHEET_ID', '123456789012345678901234567890'],
    ['ADMIN_TOKEN', 'test-admin-secret-token-12345678'],
  ]);

  let flushCount = 0;
  let locked = false;
  const cache = new Map();

  const ctx = vm.createContext({
    console,
    Intl,
    Set,
    Map,
    Utilities: {
      formatDate,
      Charset: { UTF_8: 'UTF_8' },
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      computeDigest: (algorithm, value) =>
        Array.from(mainCrypto.createHash('sha256').update(String(value), 'utf8').digest()),
      base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url'),
      base64Encode: bytes => Buffer.from(bytes).toString('base64'),
    },
    PropertiesService: {
      getScriptProperties() {
        return { getProperty: name => (props.has(name) ? props.get(name) : null) };
      },
    },
    CacheService: {
      getScriptCache: () => ({ get: key => cache.get(key) || null, put: (key, value) => cache.set(key, value) }),
    },
    LockService: {
      getScriptLock() {
        return {
          tryLock() {
            if (locked) return false;
            locked = true;
            return true;
          },
          releaseLock() {
            locked = false;
          },
        };
      },
    },
    SpreadsheetApp: {
      openById() {
        return {
          getSheetByName(name) {
            return sheets[name] || null;
          },
          insertSheet(name) {
            sheets[name] = makeFakeAdminSheet([]);
            return sheets[name];
          },
        };
      },
      flush() {
        flushCount += 1;
      },
    },
  });

  vm.runInContext(webappSource, ctx, { filename: 'WebApp.gs' });

  function callApi(apiAction, params) {
    const req = Object.assign({
      apiAction,
      token: 'test-admin-secret-token-12345678',
    }, params || {});
    ctx.__req = req;
    return vm.runInContext('handleAdminApiRequest_(__req)', ctx);
  }

  return { ctx, sheets, callApi, cache, props, getFlushCount: () => flushCount };
}

{
  const failures = [];
  const assert = (cond, msg) => { if (!cond) failures.push(msg); };

  // 1) Normalizes notify_time and notify_earliest_time to zero-padded 24-hour HH:mm
  const normalizedHarness = makeWebappApiHarness({
    Settings: makeFakeAdminSheet([
      ['enabled', 'TRUE', ''],
      ['notify_time', '8:30:00', ''],
      ['notify_lead_hours', '2', ''],
      ['notify_earliest_time', '4:05:00', ''],
    ]),
  });
  const normRes = normalizedHarness.callApi('get_settings');
  assert(normRes.ok === true, 'get_settings should succeed');
  assert(normRes.settings.notify_time === '08:30',
    'notify_time should normalize to 08:30; got=' + String(normRes.settings.notify_time));
  assert(normRes.settings.notify_earliest_time === '04:05',
    'notify_earliest_time should normalize to 04:05; got=' + String(normRes.settings.notify_earliest_time));
  assert(normRes.settings.notify_lead_hours === '2',
    'notify_lead_hours should return 2; got=' + String(normRes.settings.notify_lead_hours));

  // 2) Legacy sheet without notify_lead_hours / notify_earliest_time gets safe defaults
  const legacyHarness = makeWebappApiHarness({
    Settings: makeFakeAdminSheet([
      ['enabled', 'TRUE', ''],
      ['notify_time', '8:30', ''],
    ]),
  });
  const legacyRes = legacyHarness.callApi('get_settings');
  assert(legacyRes.settings.notify_time === '08:30',
    'legacy notify_time should normalize to 08:30; got=' + String(legacyRes.settings.notify_time));
  assert(legacyRes.settings.notify_lead_hours === '2',
    'missing notify_lead_hours should default to 2; got=' + String(legacyRes.settings.notify_lead_hours));
  assert(legacyRes.settings.notify_earliest_time === '04:00',
    'missing notify_earliest_time should default to 04:00; got=' + String(legacyRes.settings.notify_earliest_time));

  // 3) Early default notify_time (03:30) clamps defaulted notify_earliest_time to 03:30
  const veryEarlyHarness = makeWebappApiHarness({
    Settings: makeFakeAdminSheet([
      ['enabled', 'TRUE', ''],
      ['notify_time', '3:30', ''],
    ]),
  });
  const veryEarlyRes = veryEarlyHarness.callApi('get_settings');
  assert(veryEarlyRes.settings.notify_earliest_time === '03:30',
    'missing notify_earliest_time with 03:30 default should clamp to 03:30; got=' + String(veryEarlyRes.settings.notify_earliest_time));

  // 4) Explicit disabled values ('0' and '') are preserved, not overwritten by defaults
  const disabledZeroHarness = makeWebappApiHarness({
    Settings: makeFakeAdminSheet([
      ['notify_time', '08:30', ''],
      ['notify_lead_hours', '0', ''],
      ['notify_earliest_time', '04:00', ''],
    ]),
  });
  assert(disabledZeroHarness.callApi('get_settings').settings.notify_lead_hours === '0',
    'explicit notify_lead_hours=0 must be preserved');

  const disabledBlankHarness = makeWebappApiHarness({
    Settings: makeFakeAdminSheet([
      ['notify_time', '08:30', ''],
      ['notify_lead_hours', '', ''],
      ['notify_earliest_time', '', ''],
    ]),
  });
  assert(disabledBlankHarness.callApi('get_settings').settings.notify_lead_hours === '',
    'explicit blank notify_lead_hours must be preserved');

  if (failures.length) {
    console.error('FAIL testAdminSettingsRetrievalNormalizesAndDefaults: ' + failures.join('; '));
    process.exitCode = 1;
  } else {
    console.log('PASS testAdminSettingsRetrievalNormalizesAndDefaults');
  }
}

{
  const failures = [];
  const assert = (cond, msg) => { if (!cond) failures.push(msg); };
  const validBase = [
    ['enabled', 'TRUE', ''],
    ['notify_time', '08:30', ''],
    ['notify_lead_hours', '2', ''],
    ['notify_earliest_time', '04:00', ''],
    ['notion_database_id', '0123456789abcdef0123456789abcdef', ''],
    ['line_group_id', 'C0123456789abcdef0123456789abcdef', ''],
    ['logs_retention_days', '90', ''],
    ['message_format', 'text', ''],
  ];

  function trySave(overrides) {
    const h = makeWebappApiHarness({ Settings: makeFakeAdminSheet(validBase) });
    const current = h.callApi('get_settings').settings;
    const payload = Object.assign({
      enabled: current.enabled,
      notify_time: current.notify_time,
      notify_lead_hours: current.notify_lead_hours,
      notify_earliest_time: current.notify_earliest_time,
      notion_database_id: current.notion_database_id,
      line_group_id: current.line_group_id,
      logs_retention_days: current.logs_retention_days,
      message_format: current.message_format,
      _version: current._version,
    }, overrides);
    return h.callApi('save_settings', { data: JSON.stringify(payload) });
  }

  // Invalid cases must fail validation
  [
    ['single-digit notify_time', { notify_time: '8:30' }],
    ['out-of-range notify_time', { notify_time: '24:00' }],
    ['AM/PM notify_time', { notify_time: '08:30 AM' }],
    ['single-digit notify_earliest_time', { notify_earliest_time: '4:00' }],
    ['out-of-range notify_earliest_time', { notify_earliest_time: '25:00' }],
    ['AM/PM notify_earliest_time', { notify_earliest_time: '04:00 AM' }],
    ['negative lead hours', { notify_lead_hours: '-1' }],
    ['lead hours > 12', { notify_lead_hours: '13' }],
    ['fractional lead hours', { notify_lead_hours: '1.5' }],
    ['non-numeric lead hours', { notify_lead_hours: 'abc' }],
    ['earliest > notify_time when active', { notify_time: '08:00', notify_lead_hours: '2', notify_earliest_time: '08:01' }],
    ['blank earliest when active', { notify_lead_hours: '2', notify_earliest_time: '' }],
  ].forEach(([label, overrides]) => {
    const res = trySave(overrides);
    assert(res.ok === false, label + ' should be rejected; got=' + JSON.stringify(res));
  });

  // Valid boundary cases must succeed
  [
    ['boundary 00:00 and 23:59 with lead 12', { notify_time: '23:59', notify_lead_hours: '12', notify_earliest_time: '00:00' }],
    ['earliest equal to notify_time when active', { notify_time: '08:00', notify_lead_hours: '1', notify_earliest_time: '08:00' }],
    ['lead 0 allows earliest > notify_time', { notify_time: '08:00', notify_lead_hours: '0', notify_earliest_time: '09:00' }],
    ['lead 0 allows blank earliest', { notify_time: '08:00', notify_lead_hours: '0', notify_earliest_time: '' }],
    ['blank lead allows blank earliest', { notify_time: '08:00', notify_lead_hours: '', notify_earliest_time: '' }],
  ].forEach(([label, overrides]) => {
    const res = trySave(overrides);
    assert(res.ok === true, label + ' should succeed; got=' + JSON.stringify(res));
  });

  if (failures.length) {
    console.error('FAIL testAdminSettingsDynamicTimingValidation: ' + failures.join('; '));
    process.exitCode = 1;
  } else {
    console.log('PASS testAdminSettingsDynamicTimingValidation');
  }
}

{
  const failures = [];
  const assert = (cond, msg) => { if (!cond) failures.push(msg); };

  const settingsSheet = makeFakeAdminSheet([
    ['enabled', 'TRUE', 'เปิด/ปิดระบบ'],
    ['notify_time', '8:30:00', 'เวลาส่ง'],
    ['notion_database_id', '0123456789abcdef0123456789abcdef', 'Notion DB'],
    ['line_group_id', 'C0123456789abcdef0123456789abcdef', 'LINE Group'],
    ['logs_retention_days', 90, 'เก็บประวัติ'],
    ['message_format', 'text', 'รูปแบบข้อความ'],
  ], [
    ['', '', ''],
    ['', '', ''],
    ['', '', ''],
    ['', '', ''],
    ['', '', ''],
    ['', '=LOWER("TEXT")', ''],
  ]);
  const h = makeWebappApiHarness({ Settings: settingsSheet });

  const initial = h.callApi('get_settings').settings;
  const oldVersion = initial._version;

  // Invalid save must not mutate or append rows
  const invalidSave = h.callApi('save_settings', {
    data: JSON.stringify({
      notify_time: '08:00',
      notify_lead_hours: '2',
      notify_earliest_time: '09:00',
      _version: oldVersion,
    }),
  });
  assert(invalidSave.ok === false, 'invalid save must fail');
  assert(settingsSheet.appendedRows.length === 0, 'invalid save must not append rows');

  // Valid save upserts missing notify_lead_hours and notify_earliest_time with descriptions
  const firstSave = h.callApi('save_settings', {
    data: JSON.stringify({
      notify_time: '08:00',
      notify_lead_hours: '3',
      notify_earliest_time: '04:30',
      _version: oldVersion,
    }),
  });
  assert(firstSave.ok === true, 'upsert save should succeed; got=' + JSON.stringify(firstSave));

  const afterUpsert = h.callApi('get_settings').settings;
  assert(afterUpsert.notify_time === '08:00', 'updated notify_time should be 08:00; got=' + String(afterUpsert.notify_time));
  assert(afterUpsert.notify_lead_hours === '3', 'upserted notify_lead_hours should be 3; got=' + String(afterUpsert.notify_lead_hours));
  assert(afterUpsert.notify_earliest_time === '04:30', 'upserted notify_earliest_time should be 04:30; got=' + String(afterUpsert.notify_earliest_time));
  assert(afterUpsert._version !== oldVersion, '_version must advance after upsert');

  // Verify descriptions were written and _version was not appended as a row
  const appendedKeys = settingsSheet.appendedRows.map(row => row[0]);
  assert(appendedKeys.includes('notify_lead_hours'), 'notify_lead_hours row must be appended');
  assert(appendedKeys.includes('notify_earliest_time'), 'notify_earliest_time row must be appended');
  assert(!appendedKeys.includes('_version'), '_version must never be appended as a setting row');
  settingsSheet.appendedRows.forEach(row => {
    assert(String(row[2] || '').trim().length > 0, 'appended row ' + row[0] + ' must include description');
  });

  // Untouched rows must keep their original number type and formula
  assert(typeof settingsSheet.rows[6][1] === 'number' && settingsSheet.rows[6][1] === 90,
    'untouched numeric row must keep its number type; got=' + typeof settingsSheet.rows[6][1] + ' ' + settingsSheet.rows[6][1]);
  assert(settingsSheet.formulas[7][1] === '=LOWER("TEXT")',
    'untouched formula row must keep its formula; got=' + String(settingsSheet.formulas[7][1]));

  // Optimistic locking rejects stale version
  const staleSave = h.callApi('save_settings', {
    data: JSON.stringify({
      notify_lead_hours: '1',
      _version: oldVersion,
    }),
  });
  assert(staleSave.ok === false && /แก้ไขโดยผู้อื่น/.test(String(staleSave.error || '')),
    'stale _version save must fail optimistic lock; got=' + JSON.stringify(staleSave));

  // Subsequent save updates in place without duplicating rows
  const rowCountBeforeUpdate = settingsSheet.getLastRow();
  const secondSave = h.callApi('save_settings', {
    data: JSON.stringify({
      notify_lead_hours: '0',
      notify_earliest_time: '05:00',
      _version: afterUpsert._version,
    }),
  });
  assert(secondSave.ok === true, 'in-place update after upsert should succeed; got=' + JSON.stringify(secondSave));
  assert(settingsSheet.getLastRow() === rowCountBeforeUpdate,
    'in-place update must not duplicate rows; before=' + rowCountBeforeUpdate + ', after=' + settingsSheet.getLastRow());
  const afterSecond = h.callApi('get_settings').settings;
  assert(afterSecond.notify_lead_hours === '0', 'updated notify_lead_hours should be 0; got=' + String(afterSecond.notify_lead_hours));
  assert(afterSecond.notify_earliest_time === '05:00', 'updated notify_earliest_time should be 05:00; got=' + String(afterSecond.notify_earliest_time));

  if (failures.length) {
    console.error('FAIL testAdminSettingsSaveUpsertsMissingDynamicKeysSafely: ' + failures.join('; '));
    process.exitCode = 1;
  } else {
    console.log('PASS testAdminSettingsSaveUpsertsMissingDynamicKeysSafely');
  }
}

{
  const failures = [];
  const assert = (cond, msg) => { if (!cond) failures.push(msg); };

  const activeHarness = makeWebappApiHarness({
    Settings: makeFakeAdminSheet([
      ['enabled', 'TRUE', ''],
      ['notify_time', '8:30:00', ''],
      ['notify_lead_hours', '2', ''],
      ['notify_earliest_time', '4:00:00', ''],
      ['message_format', 'flex', ''],
    ]),
  });
  const activeRes = activeHarness.callApi('get_overview');
  assert(activeRes.ok === true, 'get_overview should succeed');
  assert(activeRes.settings.notify_time === '08:30',
    'overview notify_time should be 08:30; got=' + String(activeRes.settings.notify_time));
  assert(activeRes.settings.notify_lead_hours === '2',
    'overview notify_lead_hours should be 2; got=' + String(activeRes.settings.notify_lead_hours));
  assert(activeRes.settings.notify_earliest_time === '04:00',
    'overview notify_earliest_time should be 04:00; got=' + String(activeRes.settings.notify_earliest_time));

  const disabledHarness = makeWebappApiHarness({
    Settings: makeFakeAdminSheet([
      ['enabled', 'TRUE', ''],
      ['notify_time', '08:30', ''],
      ['notify_lead_hours', '0', ''],
      ['notify_earliest_time', '04:00', ''],
      ['message_format', 'text', ''],
    ]),
  });
  const disabledRes = disabledHarness.callApi('get_overview');
  assert(disabledRes.settings.notify_lead_hours === '0',
    'overview disabled notify_lead_hours should be 0; got=' + String(disabledRes.settings.notify_lead_hours));

  const legacyHarness = makeWebappApiHarness({
    Settings: makeFakeAdminSheet([
      ['enabled', 'TRUE', ''],
      ['notify_time', '8:00', ''],
      ['message_format', 'text', ''],
    ]),
  });
  const legacyRes = legacyHarness.callApi('get_overview');
  assert(legacyRes.settings.notify_time === '08:00', 'legacy overview notify_time should be 08:00');
  assert(legacyRes.settings.notify_lead_hours === '2', 'legacy overview notify_lead_hours should default to 2');
  assert(legacyRes.settings.notify_earliest_time === '04:00', 'legacy overview notify_earliest_time should default to 04:00');

  if (failures.length) {
    console.error('FAIL testAdminOverviewReturnsDynamicTiming: ' + failures.join('; '));
    process.exitCode = 1;
  } else {
    console.log('PASS testAdminOverviewReturnsDynamicTiming');
  }
}

// ---------- Admin audit trail: who changed what, and who failed to get in ----------
const AUDIT_STAFF_ROWS = () => [
  ['นาย', 'สมชาย', 'ดูแล', 'บริหาร', 'นักวิชาการ', 'U-admin', 'Admin', '2026-01-01', 'ข้าราชการ', 'E1', 'ACTIVE', 'APPROVED', '', '', '', '', '', ''],
  ['นาง', 'สมศรี', 'รอผูก', 'บริหาร', 'นักวิชาการ', '', '', '', 'ข้าราชการ', 'E2', '', 'PENDING', 'U-new', 'New', '2026-01-02', '', '', 'r1'],
  ['นาย', 'ทั่วไป', 'พนักงาน', 'บริหาร', 'นักวิชาการ', 'U-staff', 'Staff', '2026-01-01', 'ข้าราชการ', 'E3', 'ACTIVE', 'APPROVED', '', '', '', '', '', ''],
];
function makeAuditHarness() {
  const h = makeWebappApiHarness({
    Settings: makeFakeAdminSheet([
      ['enabled', 'TRUE', ''], ['notify_time', '08:30', ''], ['notify_lead_hours', '2', ''],
      ['notify_earliest_time', '04:00', ''], ['notion_database_id', '0123456789abcdef0123456789abcdef', ''],
      ['line_group_id', 'C0123456789abcdef0123456789abcdef', ''], ['logs_retention_days', '90', ''],
      ['message_format', 'text', ''], ['admin_staff', 'สมชาย ดูแล', ''], ['leave_type_options', 'ลากิจ,ลาป่วย', ''],
      ['employment_type_options', 'ข้าราชการ,พนักงานราชการ', ''], ['position_options', 'นักวิชาการ,หัวหน้า', ''],
    ]),
    Staff: makeFakeAdminSheet(AUDIT_STAFF_ROWS()),
    Holidays: makeFakeAdminSheet([['2026-12-05', 'วันพ่อ', 'ราชการปกติ']]),
    Approvers: makeFakeAdminSheet([['บริหาร', 'สมชาย ดูแล', '']]),
    LeaveBalances: makeFakeAdminSheet([['2570', 'ทั่วไป พนักงาน', 'ลากิจ', 1, '', 'ยอดเดิมจาก HR', '2026-01-01 08:00', 'old', 'คนเดิม']]),
    QuotaProfiles: makeFakeAdminSheet([['', 'ข้าราชการ', 'ลากิจ', 45, '']]),
  });
  h.ctx.__profiles = { 'line-admin': { userId: 'U-admin' }, 'line-staff': { userId: 'U-staff' } };
  vm.runInContext(`verifyAdminLineToken_ = token => {
    if (__profiles[token]) return __profiles[token];
    const err = new Error('เซสชัน LINE หมดอายุ กรุณาเข้าสู่ระบบใหม่');
    if (token === 'line-down') err.publicCode = 'LINE_UNAVAILABLE';
    throw err;
  }`, h.ctx);
  h.audit = () => (h.sheets.AuditLog ? h.sheets.AuditLog.rows.slice(2) : []);
  return h;
}

{
  const failures = [];
  const assert = (cond, msg) => { if (!cond) failures.push(msg); };
  const requestId = '00000000-0000-4000-8000-000000000001';
  const find = (h, action, list, row) => h.callApi(action)[list].find(item => item.row === row);
  // action -> request params, plus the text that must appear in the before / after columns.
  const cases = {
    save_settings: h => [{ data: JSON.stringify({ message_format: 'flex', enabled: 'TRUE',
      _version: h.callApi('get_settings').settings._version }) }, '"message_format":"text"', '"message_format":"flex"'],
    add_holiday: () => [{ date: '2026-12-10', name: 'วันรัฐธรรมนูญ', type: 'ราชการปกติ' }, '', 'วันรัฐธรรมนูญ'],
    delete_holiday: h => [find(h, 'get_holidays', 'holidays', 3), 'วันพ่อ', ''],
    add_balance: () => [{ yearBE: '2570', name: 'ทั่วไป พนักงาน', leaveType: 'ลาป่วย', carryIn: '2', usedExtra: '',
      reason: 'ปรับตามเอกสาร', requestId }, '', 'ปรับตามเอกสาร'],
    update_balance: h => [Object.assign(find(h, 'get_balances', 'balances', 3), { carryIn: '3', reason: 'แก้ยอดให้ถูก' }),
      'ยอดเดิมจาก HR', 'แก้ยอดให้ถูก'],
    delete_balance: h => [find(h, 'get_balances', 'balances', 3), 'ยอดเดิมจาก HR', ''],
    add_quota_profile: () => [{ yearBE: '', employmentType: 'พนักงานราชการ', leaveType: 'ลากิจ', quota: '10', note: '' }, '', '10'],
    update_quota_profile: h => [Object.assign(find(h, 'get_quota_profiles', 'profiles', 3), { quota: '30' }), '45', '30'],
    delete_quota_profile: h => [find(h, 'get_quota_profiles', 'profiles', 3), '45', ''],
    set_staff_position: () => [{ staffKey: 'ทั่วไป พนักงาน', position: 'หัวหน้า' }, 'นักวิชาการ', 'หัวหน้า'],
    set_staff_employment_type: () => [{ staffKey: 'ทั่วไป พนักงาน', employmentType: 'พนักงานราชการ' }, 'ข้าราชการ', 'พนักงานราชการ'],
    approve_staff_binding: h => [Object.assign(find(h, 'get_quota_profiles', 'staff', 4), { reason: 'ตรวจบัตรแล้ว' }),
      'PENDING', 'APPROVED'],
    reject_staff_binding: h => [Object.assign(find(h, 'get_quota_profiles', 'staff', 4), { reason: 'ไม่ใช่เจ้าตัว' }),
      'PENDING', 'ไม่ใช่เจ้าตัว'],
    save_approvers: h => [{ version: h.callApi('get_approvers').version,
      data: JSON.stringify([{ group: 'บริหาร', names: 'ทั่วไป พนักงาน', forward: true }]) }, 'สมชาย ดูแล', 'ทั่วไป พนักงาน'],
  };

  // A new write action must be added here, and therefore must be audited.
  const actions = vm.runInContext("Object.keys(ADMIN_API).filter(name => name.indexOf('get_') !== 0)", makeAuditHarness().ctx);
  assert(Array.from(actions).sort().join() === Object.keys(cases).sort().join(), 'write actions without an audit case: ' + actions);

  Object.keys(cases).forEach(action => {
    const h = makeAuditHarness();
    const [params, before, after] = cases[action](h);
    const res = h.callApi(action, Object.assign({}, params, { token: '', accessToken: 'line-admin' }));
    const rows = h.audit();
    assert(res.ok === true, action + ' failed: ' + JSON.stringify(res));
    assert(rows.length === 1, action + ' wrote ' + rows.length + ' audit rows');
    if (rows.length !== 1) return;
    assert(rows[0].length === 7 && rows[0][3] === 'admin.' + action, action + ' has a wrong audit row: ' + rows[0]);
    assert(/U-admin/.test(rows[0][2]) && /สมชาย ดูแล/.test(rows[0][2]), action + ' did not name the actor: ' + rows[0][2]);
    assert(before ? rows[0][5].includes(before) : rows[0][5] === '', action + ' before value: ' + rows[0][5]);
    assert(after ? rows[0][6].includes(after) : rows[0][6] === '', action + ' after value: ' + rows[0][6]);
  });

  const settingsOnly = makeAuditHarness();
  settingsOnly.callApi('save_settings', cases.save_settings(settingsOnly)[0]);
  assert(!/enabled/.test(settingsOnly.audit()[0][5]), 'unchanged settings were written to the audit row');
  assert(settingsOnly.audit()[0][2] === 'admin', 'shared token actor should stay "admin"');
  settingsOnly.callApi('save_settings', cases.save_settings(settingsOnly)[0]);
  assert(settingsOnly.audit().length === 1, 'a save without changes wrote an audit row');

  const named = makeAuditHarness();
  const asLine = params => Object.assign({}, params, { token: '', accessToken: 'line-admin' });
  named.callApi('add_balance', asLine(cases.add_balance(named)[0]));
  const again = named.callApi('add_balance', asLine(cases.add_balance(named)[0]));
  assert(again.duplicate === true && named.audit().length === 1, 'a retried add_balance was audited twice');
  assert(named.audit()[0][1] === requestId, 'add_balance audit row lost its request id');
  assert(named.sheets.LeaveBalances.rows[3][8] === 'สมชาย ดูแล', 'balance row did not name the actor');
  named.callApi('approve_staff_binding', asLine(cases.approve_staff_binding(named)[0]));
  assert(named.sheets.Staff.rows[3][15] === 'สมชาย ดูแล: ตรวจบัตรแล้ว', 'binding did not name the reviewer');

  const rejected = makeAuditHarness();
  rejected.callApi('add_holiday', { date: 'bad', name: 'x', type: 'ชดเชย' });
  rejected.callApi('delete_holiday', { row: 3, version: 'stale' });
  rejected.callApi('get_settings');
  assert(rejected.audit().length === 0, 'a rejected write or a read was audited as a change');

  if (failures.length) {
    console.error('FAIL testAdminWritesAreAudited: ' + failures.join('; '));
    process.exitCode = 1;
  } else {
    console.log('PASS testAdminWritesAreAudited');
  }
}

{
  const failures = [];
  const assert = (cond, msg) => { if (!cond) failures.push(msg); };
  const quiet = { log() {}, warn() {}, error() {} };

  const h = makeAuditHarness();
  h.ctx.console = quiet;
  const guess = 'guessed-secret-value';
  for (let i = 0; i < 60; i++) {
    const res = h.callApi('get_settings', { token: guess });
    assert(res.code === 'UNAUTHORIZED', 'wrong token was not rejected');
  }
  const rows = h.audit();
  assert(rows.map(row => row[3]).join() === 'admin.login.failed,admin.login.alert,admin.login.alert',
    'expected one failed row and alerts at 5 and 50; got ' + rows.map(row => row[3]));
  assert(!JSON.stringify([rows, Array.from(h.cache)]).includes(guess), 'the attempted token was stored');

  const line = makeAuditHarness();
  line.ctx.console = quiet;
  assert(line.callApi('admin_login', { token: '', accessToken: 'line-staff' }).code === 'UNAUTHORIZED', 'staff logged in as admin');
  line.callApi('get_settings', { token: '', accessToken: 'line-staff' });
  assert(line.audit().length === 1 && line.audit()[0][2] === 'U-staff', 'denied LINE account was not recorded once');
  assert(line.callApi('admin_login', { token: '', accessToken: 'line-admin' }).actor === 'สมชาย ดูแล', 'admin login broke');

  const noise = makeAuditHarness();
  noise.ctx.console = quiet;
  noise.callApi('get_settings', { token: '' });
  noise.callApi('get_settings', { token: '', accessToken: 'expired' });
  assert(noise.callApi('get_settings', { token: '', accessToken: 'line-down' }).code === 'LINE_UNAVAILABLE', 'outage code changed');
  assert(noise.audit().length === 0, 'an expired session, blank token, or LINE outage was recorded as an attack');

  const broken = makeAuditHarness();
  broken.ctx.console = quiet;
  vm.runInContext("CacheService.getScriptCache = () => { throw new Error('cache down'); }", broken.ctx);
  assert(broken.callApi('get_settings', { token: guess }).code === 'UNAUTHORIZED', 'recording failure changed the auth result');

  if (failures.length) {
    console.error('FAIL testAdminLoginFailuresAreRecorded: ' + failures.join('; '));
    process.exitCode = 1;
  } else {
    console.log('PASS testAdminLoginFailuresAreRecorded');
  }
}

{
  const failures = [];
  const assert = (cond, msg) => { if (!cond) failures.push(msg); };
  const evil = '=HYPERLINK("https://example.com")';
  const formulasIn = h => Object.keys(h.sheets).flatMap(name =>
    h.sheets[name].formulas.flat().filter(Boolean).map(value => name + ': ' + value));
  // Every reference list and staff name already holds formula-looking text, as a prior safe write would leave it.
  const harness = () => {
    const h = makeAuditHarness();
    const set = (sheet, row, col, value) => { h.sheets[sheet].rows[row - 1][col - 1] = value; };
    ['leave_type_options', 'employment_type_options', 'position_options'].forEach(key => {
      h.sheets.Settings.rows.find(row => row[0] === key)[1] += ',=X1';
    });
    set('Staff', 4, 14, evil);
    set('Staff', 5, 2, '=A1');
    set('Staff', 5, 4, '=G1');
    return h;
  };
  const save = (h, action, params) => {
    const res = h.callApi(action, params);
    assert(res.ok === true, action + ' failed: ' + JSON.stringify(res));
    assert(formulasIn(h).length === 0, action + ' stored a formula: ' + formulasIn(h).join(' | '));
    return h;
  };
  const staffRow = h => h.callApi('get_quota_profiles').staff.find(item => item.row === 4);
  const settings = (h, changes) => ({ data: JSON.stringify(Object.assign(
    { _version: h.callApi('get_settings').settings._version }, changes)) });

  let h = harness();
  save(h, 'save_settings', settings(h, { position_options: evil }));
  assert(h.callApi('get_settings').settings.position_options === evil, 'the saved setting changed');
  // Saving another key rewrites the whole column, so stored text must survive that too.
  save(h, 'save_settings', settings(h, { message_format: 'flex' }));
  assert(h.callApi('get_settings').settings.position_options === evil, 'a later save changed the stored text');

  h = save(harness(), 'add_holiday', { date: '2026-12-10', name: evil, type: 'ชดเชย' });
  assert(h.sheets.Holidays.rows[3][1] === evil, 'holiday name changed');
  const balance = { yearBE: '2570', name: '=A1 พนักงาน', leaveType: '=X1', carryIn: '-2', usedExtra: '', reason: evil };
  h = save(harness(), 'add_balance', Object.assign({ requestId: '00000000-0000-4000-8000-000000000009' }, balance, { carryIn: '2' }));
  assert(h.sheets.LeaveBalances.rows[3][5] === evil, 'balance reason changed');
  assert(h.callApi('add_balance', Object.assign({ requestId: '00000000-0000-4000-8000-000000000009' }, balance, { carryIn: '2' }))
    .duplicate === true, 'escaping broke the duplicate check');
  save(h, 'update_balance', Object.assign({}, h.callApi('get_balances').balances.find(item => item.row === 3), balance, { carryIn: '3' }));
  const quota = { yearBE: '', employmentType: '=X1', leaveType: '=X1', quota: '10', note: evil };
  h = save(harness(), 'add_quota_profile', quota);
  save(h, 'update_quota_profile', Object.assign({}, h.callApi('get_quota_profiles').profiles.find(item => item.row === 4), { quota: '11' }));
  save(harness(), 'set_staff_position', { staffKey: 'สมชาย ดูแล', position: '=X1' });
  save(harness(), 'set_staff_employment_type', { staffKey: 'สมชาย ดูแล', employmentType: '=X1' });
  h = harness();
  save(h, 'approve_staff_binding', Object.assign(staffRow(h), { reason: evil }));
  assert(h.sheets.Staff.rows[3][6] === evil, 'approved LINE name changed: ' + h.sheets.Staff.rows[3][6]);
  h = harness();
  save(h, 'reject_staff_binding', Object.assign(staffRow(h), { reason: evil }));
  h = harness();
  h.sheets.Staff.rows[4][5] = 'U-formula';
  save(h, 'save_approvers', { version: h.callApi('get_approvers').version,
    data: JSON.stringify([{ group: '=G1', names: '=A1 พนักงาน', forward: false }]) });

  const cell = value => { h.ctx.__value = value; return vm.runInContext('adminSheetText_(__value)', h.ctx); };
  const mainCell = value => { context.__value = value; return vm.runInContext('sheetText_(__value)', context); };
  [['=1+1', "'=1+1"], ['+A1', "'+A1"], ['-A1', "'-A1"], ['@x', "'@x"], ['-', "'-"], ['-2', '-2'], ['+1.5', '+1.5'],
    ['', ''], ['สมชาย', 'สมชาย'], ['a=b', 'a=b'], [-2, -2], [true, true], [null, null]].forEach(([input, expected]) => {
    assert(cell(input) === expected && mainCell(input) === expected, 'cell text for ' + JSON.stringify(input) + ': ' +
      cell(input) + ' / ' + mainCell(input));
  });

  if (failures.length) {
    console.error('FAIL testAdminWritesNeverStoreFormulas: ' + failures.join('; '));
    process.exitCode = 1;
  } else {
    console.log('PASS testAdminWritesNeverStoreFormulas');
  }
}

{
  const failures = [];
  const assert = (cond, msg) => { if (!cond) failures.push(msg); };
  const attempt = (configured, given) => {
    const h = makeAuditHarness();
    if (configured === null) h.props.delete('ADMIN_TOKEN');
    else h.props.set('ADMIN_TOKEN', configured);
    return { h, res: h.callApi('get_settings', { token: given }) };
  };
  const strong = 'k7'.repeat(16);
  assert(attempt(strong, strong).res.ok === true, 'a 32-character token was rejected');
  [['31 characters', strong.slice(1)], ['padded with spaces', strong.slice(1) + '   '], ['one character', 'x'], ['blank', '']]
    .forEach(([label, token]) => {
      const { h, res } = attempt(token, token.trim());
      assert(res.ok === false && res.code === 'UNCONFIGURED', label + ' token was accepted: ' + res.code);
      assert(/32/.test(res.error || ''), label + ' error does not state the required length');
      assert(h.callApi('get_settings', { token: '', accessToken: 'line-admin' }).ok === true, label + ' token blocked LINE admins');
    });
  assert(attempt(null, 'anything').res.code === 'UNCONFIGURED', 'a missing token was accepted');

  if (failures.length) {
    console.error('FAIL testAdminTokenMinimumLength: ' + failures.join('; '));
    process.exitCode = 1;
  } else {
    console.log('PASS testAdminTokenMinimumLength');
  }
}

const logPageWindows = vm.runInContext(`({
  first: logPageWindow_(1, 15, 32),
  last: logPageWindow_(3, 15, 32),
  clamped: logPageWindow_(99, 500, 32),
  single: logPageWindow_(1, 1, 32),
  empty: logPageWindow_(1, 15, 0),
})`, webappContext);
if (logPageWindows.first.startRow !== 20 || logPageWindows.first.count !== 15 ||
    logPageWindows.last.page !== 3 || logPageWindows.last.startRow !== 3 || logPageWindows.last.count !== 2 ||
    logPageWindows.clamped.pageSize !== 50 || logPageWindows.clamped.page !== 1 ||
    logPageWindows.single.pageSize !== 1 || logPageWindows.single.startRow !== 34 || logPageWindows.single.count !== 1 ||
    logPageWindows.empty.totalPages !== 1 || logPageWindows.empty.count !== 0) {
  console.error('FAIL testAdminLogPagination');
  process.exitCode = 1;
} else {
  console.log('PASS testAdminLogPagination');
}
const logPageApi = vm.runInContext(`(function () {
  var original = getSheet_;
  var read = null;
  getSheet_ = function () { return {
    getLastRow: function () { return 34; },
    getRange: function (startRow, column, count, width) {
      read = { startRow: startRow, column: column, count: count, width: width };
      return { getValues: function () { return [
        [new Date('2026-09-01T08:00:00+07:00'), '2026-09-01', 'success', 'เก่ากว่า'],
        [new Date('2026-09-01T09:00:00+07:00'), '2026-09-01', 'error', 'ใหม่กว่า'],
      ]; } };
    },
  }; };
  try {
    var result = api_getLogsPage(3, 15);
    return { read: read, result: result };
  } finally {
    getSheet_ = original;
  }
})()`, webappContext);
if (logPageApi.read.startRow !== 3 || logPageApi.read.count !== 2 || logPageApi.read.width !== 4 ||
    logPageApi.result.logs[0].detail !== 'ใหม่กว่า' || logPageApi.result.pagination.page !== 3 ||
    logPageApi.result.pagination.totalItems !== 32) {
  console.error('FAIL testAdminLogPageApi');
  process.exitCode = 1;
} else {
  console.log('PASS testAdminLogPageApi');
}
const fiscalReportHelpers = vm.runInContext(`({
  beforeBoundary: reportFiscalYearCEForDate_(new Date('2026-09-30T12:00:00+07:00')),
  atBoundary: reportFiscalYearCEForDate_(new Date('2026-10-01T00:00:00+07:00')),
  october: reportFiscalYearCEForMonth_('2026-10'),
  september: reportFiscalYearCEForMonth_('2027-09'),
  bounds: reportFiscalYearBounds_(2027),
})`, webappContext);
if (fiscalReportHelpers.beforeBoundary !== 2026 || fiscalReportHelpers.atBoundary !== 2027 ||
    fiscalReportHelpers.october !== 2027 || fiscalReportHelpers.september !== 2027 ||
    fiscalReportHelpers.bounds.from !== '2026-10-01' || fiscalReportHelpers.bounds.to !== '2027-10-01') {
  console.error('FAIL testWebappFiscalReportHelpers');
  process.exitCode = 1;
} else {
  console.log('PASS testWebappFiscalReportHelpers');
}

if (vm.runInContext('allowUnsignedLineWebhook_()', context)) {
  console.error('FAIL testUnsignedLineWebhookBoundary: unsigned webhook was enabled by default');
  process.exitCode = 1;
} else {
  scriptProperties.set('ALLOW_UNSIGNED_LINE_WEBHOOK', 'TRUE');
  const explicitlyEnabled = vm.runInContext('allowUnsignedLineWebhook_()', context);
  scriptProperties.delete('ALLOW_UNSIGNED_LINE_WEBHOOK');
  if (!explicitlyEnabled) {
    console.error('FAIL testUnsignedLineWebhookBoundary: explicit switch did not enable compatibility mode');
    process.exitCode = 1;
  } else {
    console.log('PASS testUnsignedLineWebhookBoundary');
  }
}

// ---------- verifyAdminLineToken_ / verifyLineToken_: outage ≠ token ตาย + แคชผลตรวจ 120 วิ ----------
// ใช้ context แยกของโปรเจกต์ละตัว (context หลักด้านบนไม่มี UrlFetchApp/CacheService/digest —
// ห้ามฉีด stub เพิ่มเข้าไปเพราะ test เดิมแชร์ context นั้นอยู่)

const nodeCrypto = require('crypto');

function makeLineStubContext(sources) {
  // สถานะจับได้ทุกอย่างที่ verifier ทำกับโลกภายนอก: จำนวนครั้งที่ยิง LINE / คำตอบ / TTL ที่ put
  const state = {
    verifyStatus: 200,
    verifyBody: { scope: 'profile', client_id: '2000000001', expires_in: 3600 },
    profileStatus: 200,
    profileBody: { userId: 'U123', displayName: 'สมชาย ใจดี' },
    fetchThrows: false,
    calls: [],
    puts: [],
    cache: new Map(),
    props: new Map([['LOGIN_CHANNEL_ID', '2000000001']]),
  };
  const ctx = vm.createContext({
    console, Intl, Set, Map,
    Utilities: {
      formatDate,
      getUuid: () => '123e4567-e89b-42d3-a456-426614174000',
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
      computeDigest: (algorithm, value) =>
        Array.from(nodeCrypto.createHash('sha256').update(String(value), 'utf8').digest()),
      base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url'),
    },
    PropertiesService: {
      getScriptProperties() { return { getProperty: name => state.props.get(name) || null }; },
    },
    CacheService: {
      getScriptCache() {
        return {
          get: key => (state.cache.has(key) ? state.cache.get(key) : null),
          put: (key, value, ttl) => { state.puts.push([key, ttl]); state.cache.set(key, value); },
        };
      },
    },
    UrlFetchApp: {
      fetch(url) {
        state.calls.push(url);
        if (state.fetchThrows) throw new Error('network down');
        const isVerify = url.indexOf('/oauth2/v2.1/verify') !== -1;
        return {
          getResponseCode: () => (isVerify ? state.verifyStatus : state.profileStatus),
          getContentText: () => JSON.stringify(isVerify ? state.verifyBody : state.profileBody),
        };
      },
    },
  });
  sources.forEach(source => vm.runInContext(source, ctx, { filename: 'line-verifier-source' }));
  return { ctx, state };
}

// รันชุดกรณีเดียวกันกับ verifier ของทั้งสองโปรเจกต์ — พฤติกรรมต้องตรงกันเป๊ะ (โค้ดคนละโปรเจกต์แต่หน้าตาเหมือน)
function testLineVerifier(label, sources, entryOf) {
  const { ctx, state } = makeLineStubContext(sources);
  const call = token => vm.runInContext(entryOf(token), ctx);
  let failed = false;
  const scenario = (name, fn) => {
    try {
      fn();
      console.log('PASS ' + name);
    } catch (err) {
      failed = true;
      process.exitCode = 1;
      console.error('FAIL ' + name + ': ' + (err && err.message));
    }
  };
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
  const capture = fn => { try { return { value: fn() }; } catch (err) { return { err }; } };

  scenario(label + 'VerifyCacheHit', () => {
    const first = call('token-a');
    assert(state.calls.length === 2, 'ต้องยิง LINE 2 ครั้ง (verify+profile) ได้ ' + state.calls.length);
    assert(first && first.userId === 'U123' && first.displayName === 'สมชาย ใจดี', 'profile ที่คืนไม่ตรง');
    assert(state.puts.length === 1 && state.puts[0][1] === 120,
      'TTL แคชต้องเท่ากับ 120 (expires_in 3600) ได้ ' + JSON.stringify(state.puts));
    state.calls = [];
    const second = call('token-a');
    assert(state.calls.length === 0, 'token เดิมใน 120 วิ ต้องไม่ยิง LINE ซ้ำ');
    assert(second && second.userId === 'U123', 'profile จากแคชไม่ตรง');
  });

  scenario(label + 'VerifyTtlCappedByExpiry', () => {
    state.verifyBody = { scope: 'profile', client_id: '2000000001', expires_in: 30 };
    state.puts = [];
    const result = call('token-b');
    assert(result && result.userId === 'U123', 'ตรวจสำเร็จไม่ได้');
    assert(state.puts.length === 1 && state.puts[0][1] === 30,
      'TTL ต้องถูกหรือด้วยอายุจริง (30) ได้ ' + JSON.stringify(state.puts));
    state.verifyBody = { scope: 'profile', client_id: '2000000001', expires_in: 3600 };
  });

  scenario(label + 'VerifyExpiredTokenIsNotCached', () => {
    state.verifyStatus = 400; // เอกสาร LINE: หมดอายุ/ถูกเพิกถอน = 400 + invalid_request
    state.calls = []; state.puts = [];
    const { err } = capture(() => call('token-c'));
    assert(err && /หมดอายุ/.test(String(err.message)), 'ต้องโยน หมดอายุ ได้: ' + (err && err.message));
    assert(state.calls.length === 1, 'ต้องยิงแค่ verify แล้วตาย (1 ครั้ง) ได้ ' + state.calls.length);
    assert(state.puts.length === 0, 'ผลล้มเหลวห้ามลงแคช');
    state.verifyStatus = 200;
  });

  scenario(label + 'VerifyOutage500IsLineUnavailable', () => {
    state.verifyStatus = 500;
    const { err } = capture(() => call('token-d'));
    assert(err && err.publicCode === 'LINE_UNAVAILABLE',
      '5xx ต้องเป็น LINE_UNAVAILABLE ไม่ใช่หมดอายุ/ไม่มีสิทธิ์ ได้: ' + (err && err.publicCode + ' ' + err.message));
    assert(state.puts.length === 0, 'outage ห้ามลงแคช');
    state.verifyStatus = 200;
  });

  scenario(label + 'VerifyNetworkThrowIsLineUnavailable', () => {
    state.fetchThrows = true;
    const { err } = capture(() => call('token-e'));
    assert(err && err.publicCode === 'LINE_UNAVAILABLE',
      'เน็ตหลุดต้องเป็น LINE_UNAVAILABLE ได้: ' + (err && err.publicCode));
    state.fetchThrows = false;
  });

  scenario(label + 'VerifyChannelMismatchRejected', () => {
    state.verifyBody = { scope: 'profile', client_id: '9999999999', expires_in: 3600 };
    state.calls = []; state.puts = [];
    const { err } = capture(() => call('token-f'));
    assert(err && /ไม่สามารถยืนยันตัวตนได้/.test(String(err.message)),
      'channel ไม่ตรงต้องโยน ไม่สามารถยืนยันตัวตนได้ ได้: ' + (err && err.message));
    assert(state.puts.length === 0, 'channel ไม่ตรงห้ามลงแคช');
    state.verifyBody = { scope: 'profile', client_id: '2000000001', expires_in: 3600 };
  });

  scenario(label + 'VerifyMissingChannelConfig', () => {
    state.props.delete('LOGIN_CHANNEL_ID');
    const { err } = capture(() => call('token-g'));
    assert(err && err.publicCode === 'UNCONFIGURED', 'ต้องเป็น UNCONFIGURED ได้: ' + (err && err.publicCode));
    state.props.set('LOGIN_CHANNEL_ID', '2000000001');
  });

  scenario(label + 'VerifyProfileFailureNotCached', () => {
    state.profileStatus = 401;
    const { err } = capture(() => call('token-h'));
    assert(err && /อ่านข้อมูลโปรไฟล์/.test(String(err.message)),
      'profile 4xx ต้องโยน อ่านข้อมูลโปรไฟล์ ได้: ' + (err && err.message));
    assert(state.puts.length === 0, 'profile พังห้ามลงแคช');
    state.profileStatus = 200;
  });

  scenario(label + 'VerifyCorruptCacheTreatedAsMiss', () => {
    const first = call('token-i');
    assert(first && first.userId === 'U123', 'รอบแรกต้องผ่าน');
    const key = state.puts[state.puts.length - 1][0];
    state.cache.set(key, '{not json'); // แคชเสียต้องถือว่า miss ไม่ใช่พังทั้งหน้า
    state.calls = [];
    const retry = call('token-i');
    assert(state.calls.length === 2, 'แคชเสียต้องกลับไปยิง LINE ใหม่ 2 ครั้ง ได้ ' + state.calls.length);
    assert(retry && retry.userId === 'U123', 'รอบสองต้องผ่านและได้ profile เดิม');
  });

  return failed;
}

const mainDir = path.resolve(__dirname, '../apps/main');
const mainVerifierSources = fs.readdirSync(mainDir)
  .filter(name => name.endsWith('.gs'))
  .sort()
  .map(name => fs.readFileSync(path.join(mainDir, name), 'utf8'));
const webappVerifierSources = [fs.readFileSync(path.resolve(__dirname, '../apps/webapp/WebApp.gs'), 'utf8')];

testLineVerifier('main', mainVerifierSources, token => 'verifyLineToken_("' + token + '")');
testLineVerifier('webapp', webappVerifierSources, token => 'verifyAdminLineToken_("' + token + '")');

{
  let lineStatus = 400;
  const scheduleContext = vm.createContext({
    console: { error() {} },
    Utilities: context.Utilities,
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'synthetic-channel' }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
    UrlFetchApp: {
      fetch(url) {
        const isVerify = url.startsWith('https://api.line.me/oauth2/v2.1/verify?');
        return {
          getResponseCode: () => isVerify ? lineStatus : 200,
          getContentText: () => JSON.stringify(isVerify
            ? { client_id: 'synthetic-channel', expires_in: 60 }
            : { userId: 'U-synthetic' }),
        };
      },
    },
    SpreadsheetApp: {
      getActive: () => ({
        getSheetByName(name) {
          if (name === 'Staff') return { getLastRow: () => 2 };
          throw new Error('Exception: synthetic settings outage');
        },
      }),
    },
  });
  for (const source of mainVerifierSources) vm.runInContext(source, scheduleContext);
  const read = () => vm.runInContext(`handleApiRequest_({
    apiAction: 'schedule', month: Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM'),
    accessToken: 'synthetic-schedule-session',
  })`, scheduleContext);

  for (const [status, expectedAuthCode] of [[400, 'UNAUTHORIZED'], [200, 'UNREGISTERED'], [503, 'LINE_UNAVAILABLE']]) {
    lineStatus = status;
    const result = read();
    if (result.ok !== false || result.code !== 'UPSTREAM_ERROR' || result.authCode !== expectedAuthCode) {
      console.error('FAIL testScheduleFailurePreservesAccessOutcome for LINE status ' + status);
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) console.log('PASS testScheduleFailurePreservesAccessOutcome');
}

// Schedule is public-first, but a supplied LINE token can fail for
// materially different reasons. The backend must preserve that distinction
// when it intentionally degrades the response to public mode.
//
// LINE_UNAVAILABLE / UNCONFIGURED are not dead credentials.
// Only a real credential rejection becomes UNAUTHORIZED.
// A verified LINE account that is not in the staff roster is UNREGISTERED.
{
  const failures = [];

  try {
    const classified = vm.runInContext(`(function () {
      var lineUnavailable = new Error('LINE unavailable');
      lineUnavailable.publicCode = 'LINE_UNAVAILABLE';

      var unconfigured = new Error('missing config');
      unconfigured.publicCode = 'UNCONFIGURED';

      return {
        lineUnavailable: scheduleAuthFallbackCode_(lineUnavailable),
        unconfigured: scheduleAuthFallbackCode_(unconfigured),
        expired: scheduleAuthFallbackCode_(
          new Error('เซสชันหมดอายุ กรุณาปิดแล้วเปิดหน้านี้ใหม่')
        ),
        rejected: scheduleAuthFallbackCode_(
          new Error('ไม่สามารถยืนยันตัวตนได้ กรุณาติดต่อผู้ดูแลระบบ')
        ),
        profileRejected: scheduleAuthFallbackCode_(
          new Error('อ่านข้อมูลโปรไฟล์ LINE ไม่สำเร็จ ลองอีกครั้ง')
        ),
      };
    })()`, context);

    if (classified.lineUnavailable !== 'LINE_UNAVAILABLE') {
      failures.push(
        'LINE_UNAVAILABLE must stay LINE_UNAVAILABLE; got=' +
        String(classified.lineUnavailable)
      );
    }

    if (classified.unconfigured !== 'UNCONFIGURED') {
      failures.push(
        'UNCONFIGURED must stay UNCONFIGURED; got=' +
        String(classified.unconfigured)
      );
    }

    for (const key of ['expired', 'rejected', 'profileRejected']) {
      if (classified[key] !== 'UNAUTHORIZED') {
        failures.push(
          key + ' must classify as UNAUTHORIZED; got=' +
          String(classified[key])
        );
      }
    }
  } catch (err) {
    failures.push(
      'scheduleAuthFallbackCode_ missing or unusable: ' +
      String(err && err.message)
    );
  }

  const calendarSource = fs.readFileSync(
    path.resolve(__dirname, '../apps/main/Calendar.gs'),
    'utf8'
  );

  const wiringRequired = [
    'function scheduleAuthFallbackCode_(err)',
    'authCode = scheduleAuthFallbackCode_(err)',
    "authCode = 'UNREGISTERED'",
    'result.authCode = authCode;',
  ];

  for (const marker of wiringRequired) {
    if (!calendarSource.includes(marker)) {
      failures.push(
        'Calendar.gs missing auth-fallback wiring: ' +
        marker
      );
    }
  }

  if (failures.length) {
    console.error(
      'FAIL testScheduleAuthFallbackClassification: ' +
      failures.join('; ')
    );
    process.exitCode = 1;
  } else {
    console.log(
      'PASS testScheduleAuthFallbackClassification'
    );
  }
}

try {
  execFileSync(process.execPath, [path.resolve(__dirname, 'test-notification-orchestrator.js')], { stdio: 'inherit' });
  execFileSync(process.execPath, [path.resolve(__dirname, 'test-liff-ui.js')], { stdio: 'inherit' });
  execFileSync(process.execPath, [path.resolve(__dirname, 'test-schedule-ui.js')], { stdio: 'inherit' });
  execFileSync(process.execPath, [path.resolve(__dirname, 'test-admin-ui.js')], { stdio: 'inherit' });
} catch (err) {
  process.exitCode = 1;
}
