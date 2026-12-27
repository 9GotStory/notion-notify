'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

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

// Like Google Sheets: a leading "=" makes a formula, a leading apostrophe forces text and is not stored.
function storedCell(value) {
  if (typeof value !== 'string') return value;
  if (value.startsWith('=')) return '#FORMULA:' + value;
  return value.startsWith("'") ? value.slice(1) : value;
}

function createFakeSheet(name, initialRows) {
  const rows = (initialRows || []).map(row => row.slice());
  return {
    name,
    rows,
    getLastRow() {
      return rows.length;
    },
    getRange(rowOrA1, col, numRows, numCols) {
      if (typeof rowOrA1 === 'string') {
        return { setNumberFormat() {} };
      }
      const rStart = rowOrA1 - 1;
      const cStart = col - 1;
      const rCount = numRows || 1;
      const cCount = numCols || 1;
      const sliceValues = () => {
        const out = [];
        for (let r = 0; r < rCount; r++) {
          const src = rows[rStart + r] || [];
          const line = [];
          for (let c = 0; c < cCount; c++) {
            line.push(src[cStart + c] === undefined ? '' : src[cStart + c]);
          }
          out.push(line);
        }
        return out;
      };
      return {
        getValues: sliceValues,
        getDisplayValues() {
          return sliceValues().map(line => line.map(cell => (cell == null ? '' : String(cell))));
        },
        getDisplayValue() {
          const vals = sliceValues();
          const v = vals[0] && vals[0][0];
          return v == null ? '' : String(v);
        },
        setValue(value) {
          while (rows.length <= rStart) rows.push([]);
          rows[rStart][cStart] = storedCell(value);
        },
        setValues(values) {
          values.forEach((line, rIdx) => {
            while (rows.length <= rStart + rIdx) rows.push([]);
            line.forEach((val, cIdx) => {
              rows[rStart + rIdx][cStart + cIdx] = storedCell(val);
            });
          });
        },
        setFontWeight() {},
        setNumberFormat() {},
      };
    },
    appendRow(row) {
      rows.push(row.map(storedCell));
    },
    deleteRows(startRow, count) {
      rows.splice(startRow - 1, count);
    },
    deleteRow(rowIndex) {
      rows.splice(rowIndex - 1, 1);
    },
    hideSheet() {},
    setFrozenRows() {},
    setColumnWidth() {},
  };
}

function createNotificationHarness(options) {
  const opts = options || {};
  const RealDate = Date;
  let currentNowMs = new RealDate(opts.now || '2026-08-06T08:00:00+07:00').getTime();

  function FakeDate(...args) {
    if (!(this instanceof FakeDate)) {
      return new RealDate(currentNowMs).toString();
    }
    if (args.length === 0) return new RealDate(currentNowMs);
    return new RealDate(...args);
  }
  FakeDate.now = () => currentNowMs;
  FakeDate.parse = RealDate.parse.bind(RealDate);
  FakeDate.UTC = RealDate.UTC.bind(RealDate);
  FakeDate.prototype = RealDate.prototype;

  const sheets = new Map();
  const defaultSettingsRows = [
    ['การตั้งค่าระบบ', '', ''],
    ['คีย์', 'ค่า', 'คำอธิบาย'],
  ].concat(opts.settingsRows || [
    ['enabled', 'TRUE', ''],
    ['notify_time', '08:00', ''],
    ['notify_lead_hours', '2', ''],
    ['notify_earliest_time', '04:00', ''],
    ['notion_database_id', '0123456789abcdef0123456789abcdef', ''],
    ['leave_database_id', '11111111111111111111111111111111', ''],
    ['line_group_id', 'C0123456789abcdef0123456789abcdef', ''],
    ['message_format', 'text', ''],
  ]);
  sheets.set('Settings', createFakeSheet('Settings', defaultSettingsRows));
  sheets.set('Holidays', createFakeSheet('Holidays', [
    ['วันหยุด', '', ''],
    ['วันที่', 'ชื่อวันหยุด', 'ประเภท'],
  ].concat(opts.holidayRows || [])));
  sheets.set('Logs', createFakeSheet('Logs', [
    ['บันทึก', '', '', ''],
    ['เวลาที่บันทึก', 'วันที่', 'สถานะ', 'รายละเอียด'],
  ]));
  sheets.set('Staff', createFakeSheet('Staff', [
    ['ทำเนียบ', '', '', '', '', '', '', '', '', '', '', ''],
    ['คำนำหน้า', 'ชื่อ', 'สกุล', 'กลุ่มงาน', 'ตำแหน่ง', 'LINE User ID', 'วันที่ลงทะเบียน', 'วันเกิด', 'ประเภทบุคลากร', 'รหัสบุคลากร', 'สถานะบุคลากร', 'สถานะการผูก LINE'],
  ].concat(opts.staffRows || [])));
  sheets.set('Approvers', createFakeSheet('Approvers', [
    ['ผู้อนุมัติ', '', ''],
    ['กลุ่มงาน', 'รายชื่อผู้อนุมัติ', 'ส่งต่อ หัวหน้า สสอ.'],
  ]));

  const props = new Map(Object.entries(Object.assign({
    NOTION_TOKEN: 'secret_notion_test',
    LINE_CHANNEL_ACCESS_TOKEN: 'secret_line_test',
    LOGIN_CHANNEL_ID: '2000000001',
  }, opts.props || {})));

  let triggerSeq = 1;
  const triggers = (opts.triggers || []).map(t => ({
    uniqueId: t.uniqueId || ('trig-' + triggerSeq++),
    handler: t.handler,
    kind: t.kind || 'at',
    everyMinutes: t.everyMinutes || null,
    everyDays: t.everyDays || null,
    everyHours: t.everyHours || null,
    atHour: t.atHour != null ? t.atHour : null,
    atDate: t.atDate || null,
    getHandlerFunction() { return this.handler; },
    getUniqueId() { return this.uniqueId; },
  }));

  const state = {
    props,
    sheets,
    triggers,
    alerts: [],
    notionCalls: [],
    lineCalls: [],
    lockAvailable: true,
    setNow(iso) { currentNowMs = new RealDate(iso).getTime(); },
    getNow() { return new RealDate(currentNowMs); },
    notionHandler: opts.notionHandler || null,
    lineHandler: opts.lineHandler || null,
  };

  const context = vm.createContext({
    console,
    Intl,
    Set,
    Map,
    Date: FakeDate,
    Utilities: {
      formatDate,
      sleep() {},
      getUuid: () => '123e4567-e89b-42d3-a456-426614174000',
      Charset: { UTF_8: 'UTF_8' },
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      computeDigest: (alg, val) => crypto.createHash('sha256').update(String(val), 'utf8').digest(),
      computeHmacSha256Signature: (val, key) => crypto.createHmac('sha256', String(key)).update(String(val), 'utf8').digest(),
      base64EncodeWebSafe: val => Buffer.from(val).toString('base64url'),
      base64Encode: val => Buffer.from(val).toString('base64'),
    },
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty: key => (props.has(key) ? props.get(key) : null),
          setProperty: (key, value) => props.set(key, String(value)),
          deleteProperty: key => props.delete(key),
          getKeys: () => Array.from(props.keys()),
        };
      },
    },
    LockService: {
      getScriptLock() {
        return {
          tryLock: () => state.lockAvailable,
          releaseLock() {},
        };
      },
      getDocumentLock() {
        return {
          tryLock: () => state.lockAvailable,
          releaseLock() {},
        };
      },
    },
    SpreadsheetApp: {
      getActive() {
        return {
          getSheetByName: name => sheets.get(name) || null,
          insertSheet(name) {
            const sheet = createFakeSheet(name, []);
            sheets.set(name, sheet);
            return sheet;
          },
        };
      },
      getUi() {
        return {
          ButtonSet: { OK: 'OK' },
          alert(title, body) {
            state.alerts.push(body !== undefined ? `${title}: ${body}` : String(title));
          },
        };
      },
      flush() {},
    },
    ScriptApp: {
      getProjectTriggers() {
        return triggers.slice();
      },
      deleteTrigger(trigger) {
        const idx = triggers.indexOf(trigger);
        if (idx >= 0) triggers.splice(idx, 1);
      },
      newTrigger(handler) {
        const draft = {
          uniqueId: 'trig-' + triggerSeq++,
          handler,
          kind: null,
          everyMinutes: null,
          everyDays: null,
          everyHours: null,
          atHour: null,
          atDate: null,
          getHandlerFunction() { return this.handler; },
          getUniqueId() { return this.uniqueId; },
        };
        const builder = {
          timeBased() { return builder; },
          at(date) { draft.kind = 'at'; draft.atDate = date; return builder; },
          everyMinutes(mins) { draft.kind = 'everyMinutes'; draft.everyMinutes = mins; return builder; },
          everyHours(hours) { draft.kind = 'everyHours'; draft.everyHours = hours; return builder; },
          everyDays(days) { draft.kind = 'everyDays'; draft.everyDays = days; return builder; },
          atHour(hour) { draft.atHour = hour; return builder; },
          create() { triggers.push(draft); return draft; },
        };
        return builder;
      },
    },
    HtmlService: { createHtmlOutput: html => ({ html, setTitle() { return this; } }) },
    ContentService: {
      MimeType: { JSON: 'application/json', JAVASCRIPT: 'application/javascript' },
      createTextOutput(text) {
        return {
          text,
          mimeType: null,
          setMimeType(m) { this.mimeType = m; return this; },
          getContent() { return this.text; },
        };
      },
    },
    UrlFetchApp: {
      fetch(url, fetchOpts) {
        if (String(url).startsWith('https://api.notion.com/')) {
          const payload = fetchOpts && fetchOpts.payload ? JSON.parse(fetchOpts.payload) : null;
          state.notionCalls.push({ url, method: fetchOpts && fetchOpts.method, payload });
          if (state.notionHandler) return state.notionHandler(url, fetchOpts, payload);
          if (url.includes('/v1/databases/')) {
            const dbId = decodeURIComponent(url.split('/v1/databases/')[1]);
            return {
              getResponseCode: () => 200,
              getContentText: () => JSON.stringify({ data_sources: [{ id: 'ds-' + dbId }] }),
            };
          }
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({ results: [], has_more: false }),
          };
        }
        if (String(url).startsWith('https://api.line.me/')) {
          const payload = fetchOpts && fetchOpts.payload ? JSON.parse(fetchOpts.payload) : null;
          state.lineCalls.push({ url, payload });
          if (state.lineHandler) return state.lineHandler(url, fetchOpts, payload);
          return { getResponseCode: () => 200, getContentText: () => '{}' };
        }
        throw new Error('Unexpected URL in test harness: ' + url);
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

  return { context, state };
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function runScenario(name, fn) {
  try {
    fn();
    console.log('PASS ' + name);
  } catch (err) {
    console.error('FAIL ' + name + ': ' + (err && err.stack ? err.stack : err));
    process.exitCode = 1;
  }
}

runScenario('setupSheetSeedsDynamicTimingSettingsIdempotently', () => {
  const { context, state } = createNotificationHarness({
    settingsRows: [
      ['enabled', 'TRUE', ''],
      ['notify_time', '08:00', ''],
    ],
  });
  vm.runInContext('setupSheet()', context);
  const rows = state.sheets.get('Settings').rows.slice(2);
  const byKey = Object.fromEntries(rows.map(r => [r[0], r[1]]));
  assert(byKey.notify_lead_hours === '2', 'expected notify_lead_hours default "2", got ' + JSON.stringify(byKey.notify_lead_hours));
  assert(byKey.notify_earliest_time === '04:00', 'expected notify_earliest_time default "04:00", got ' + JSON.stringify(byKey.notify_earliest_time));

  // Modify existing values and re-run setupSheet: must NOT overwrite user values
  vm.runInContext("setSettingValue_('notify_lead_hours', '3'); setSettingValue_('notify_earliest_time', '05:00'); setupSheet();", context);
  const rowsAfter = state.sheets.get('Settings').rows.slice(2);
  const byKeyAfter = Object.fromEntries(rowsAfter.map(r => [r[0], r[1]]));
  assert(byKeyAfter.notify_lead_hours === '3', 'setupSheet must not overwrite existing notify_lead_hours');
  assert(byKeyAfter.notify_earliest_time === '05:00', 'setupSheet must not overwrite existing notify_earliest_time');
});

runScenario('getSettingsNormalizesTimesAndDefaultsMissingDynamicKeys', () => {
  const legacy = createNotificationHarness({
    settingsRows: [
      ['enabled', 'TRUE', ''],
      ['notify_time', '8:00:00', ''],
    ],
  });
  const legacySettings = vm.runInContext('getSettings_()', legacy.context);
  assert(legacySettings.notify_time === '08:00', 'notify_time should normalize to 08:00, got ' + legacySettings.notify_time);
  assert(legacySettings.notify_lead_hours === '2', 'missing notify_lead_hours should default to "2", got ' + JSON.stringify(legacySettings.notify_lead_hours));
  assert(legacySettings.notify_earliest_time === '04:00', 'missing notify_earliest_time should default to "04:00", got ' + JSON.stringify(legacySettings.notify_earliest_time));

  const explicitDisabled = createNotificationHarness({
    settingsRows: [
      ['enabled', 'TRUE', ''],
      ['notify_time', '8:30', ''],
      ['notify_lead_hours', '0', ''],
      ['notify_earliest_time', '4:30:00', ''],
    ],
  });
  const disabledSettings = vm.runInContext('getSettings_()', explicitDisabled.context);
  assert(disabledSettings.notify_lead_hours === '0', 'explicit "0" lead hours must stay "0", got ' + JSON.stringify(disabledSettings.notify_lead_hours));
  assert(disabledSettings.notify_earliest_time === '04:30', 'notify_earliest_time should normalize to 04:30, got ' + disabledSettings.notify_earliest_time);

  // Legacy spreadsheet with notify_time < 04:00 clamps absent notify_earliest_time safely to notify_time
  const legacyPreFour = createNotificationHarness({
    settingsRows: [
      ['enabled', 'TRUE', ''],
      ['notify_time', '3:30', ''],
    ],
  });
  const preFourSettings = vm.runInContext('getSettings_()', legacyPreFour.context);
  assert(preFourSettings.notify_earliest_time === '03:30',
    'legacy sheet with notify_time 03:30 should default absent notify_earliest_time to 03:30, got ' + preFourSettings.notify_earliest_time);
});

function notionTaskPage(id, title, start, end, status) {
  return {
    id: id || 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    properties: {
      'งาน': { title: [{ plain_text: title }] },
      'วันที่ - เวลา': { date: { start, end: end || null } },
      'สถานะงาน': { select: { name: status || 'ยืนยันแล้ว' } },
      'ผู้รับผิดชอบ': { multi_select: [] },
      'สถานที่': { rich_text: [] },
      'รายละเอียด': { rich_text: [] },
      'หมายเหตุ': { rich_text: [] },
    },
  };
}

function notionLeavePage(id, name, start, end) {
  return {
    id: id || 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    properties: {
      'ชื่อ-สกุล': { title: [{ plain_text: name }] },
      'ประเภทการลา': { select: { name: 'ลากิจ' } },
      'ช่วงวันที่ลา': { date: { start, end: end || start } },
      'ช่วงวัน': { select: { name: 'เต็มวัน' } },
      'สถานะ': { select: { name: 'อนุมัติ' } },
      'เหตุผล': { rich_text: [] },
      'ผู้ปฏิบัติงานแทน': { rich_text: [] },
    },
  };
}

function makeNotionResponder(workPagesFn, leavePagesFn) {
  return (url, fetchOpts, payload) => {
    if (url.includes('/v1/databases/')) {
      const dbId = decodeURIComponent(url.split('/v1/databases/')[1]);
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ data_sources: [{ id: 'ds-' + dbId }] }),
      };
    }
    if (url.includes('ds-11111111111111111111111111111111')) {
      const pages = leavePagesFn ? leavePagesFn(payload) : [];
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ results: pages, has_more: false }),
      };
    }
    const pages = workPagesFn ? workPagesFn(payload) : [];
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({ results: pages, has_more: false }),
    };
  };
}

function logsOf(state) {
  return state.sheets.get('Logs').rows.slice(2);
}

runScenario('orchestratorExitsQuietlyOutsideMorningWindowWithZeroNotionCalls', () => {
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T03:45:00+07:00',
    notionHandler: makeNotionResponder(() => [
      notionTaskPage('1', 'ออกหน่วยเช้า', '2026-08-06T06:00:00+07:00'),
    ]),
  });

  // Before Earliest Notify Time (04:00)
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.notionCalls.length === 0, 'before window must make 0 Notion calls, got ' + state.notionCalls.length);
  assert(state.lineCalls.length === 0, 'before window must not push LINE');
  assert(logsOf(state).length === 0, 'before window must not write logs');
  assert(state.props.get('LAST_CHECKED_DATE') === undefined, 'before window must not set LAST_CHECKED_DATE');
  assert(state.triggers.length === 0, 'polling tick must not create triggers');

  // After Default Notify Time + 60m grace window (afternoon 14:00 misfire prevention)
  state.setNow('2026-08-06T14:00:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.notionCalls.length === 0, 'afternoon tick must make 0 Notion calls, got ' + state.notionCalls.length);
  assert(state.lineCalls.length === 0, 'afternoon tick must not push LINE');
  assert(logsOf(state).length === 0, 'afternoon tick must not write logs');
});

runScenario('orchestratorWaitsSilentlyBeforeEffectiveNotifyTimeThenSendsEarlyAndNeverResends', () => {
  let tasks = [
    notionTaskPage('1', 'ประชุมเช้า', '2026-08-06T07:30:00+07:00'),
  ];
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T04:00:00+07:00',
    settingsRows: [
      ['enabled', 'TRUE', ''],
      ['notify_time', '08:00', ''],
      ['notify_lead_hours', '2', ''],
      ['notify_earliest_time', '04:00', ''],
      ['notion_database_id', '0123456789abcdef0123456789abcdef', ''],
      ['leave_database_id', '11111111111111111111111111111111', ''],
      ['line_group_id', 'C0123456789abcdef0123456789abcdef', ''],
      ['message_format', 'flex', ''],
    ],
    notionHandler: makeNotionResponder(() => tasks, () => []),
  });

  // 04:00: Effective Notify Time is 05:30 -> wait silently, do not query leave DB
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.notionCalls.length >= 1, 'inside window should query Notion work DB');
  assert(!state.notionCalls.some(c => c.url.includes('11111111111111111111111111111111')), 'waiting tick should not query leave DB');
  assert(state.lineCalls.length === 0, 'waiting tick must not send LINE');
  assert(logsOf(state).length === 0, 'waiting tick must not write logs');
  assert(state.props.get('LAST_CHECKED_DATE') === undefined, 'waiting tick must not mark day checked');

  // 05:30: Effective Notify Time reached -> send unchanged Flex message and log shift reason
  state.setNow('2026-08-06T05:30:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.lineCalls.length === 1, 'should send 1 LINE push at 05:30, got ' + state.lineCalls.length);
  const sentMsg = state.lineCalls[0].payload.messages[0];
  assert(sentMsg.type === 'flex', 'Flex layout must be preserved');
  assert(!/ส่งเร็ว/.test(sentMsg.altText), 'LINE message altText must not add early-shift wording');
  assert(state.props.get('LAST_CHECKED_DATE') === '2026-08-06', 'LAST_CHECKED_DATE must be set after send');
  const logs = logsOf(state);
  assert(logs.length === 1 && logs[0][2] === 'success', 'should log 1 success row');
  assert(logs[0][3].includes('05:30') && logs[0][3].includes('07:30') && logs[0][3].includes('ประชุมเช้า'),
    'Log detail must record Effective Notify Time and earliest Timed Task, got: ' + logs[0][3]);

  // 06:00: even if an earlier 06:00 task is added later, must NEVER resend today and make 0 Notion calls
  tasks = [notionTaskPage('2', 'งานด่วน', '2026-08-06T06:00:00+07:00')];
  state.notionCalls.length = 0;
  state.setNow('2026-08-06T06:00:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.notionCalls.length === 0, 'after LAST_CHECKED_DATE must make 0 Notion calls');
  assert(state.lineCalls.length === 1, 'must never resend on the same day');
});

runScenario('orchestratorCatchesLateSameMorningTaskAdditionOnNextTick', () => {
  let tasks = [notionTaskPage('1', 'ประชุมบ่าย', '2026-08-06T13:00:00+07:00')];
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T04:45:00+07:00',
    notionHandler: makeNotionResponder(() => tasks),
  });

  // 04:45: only 13:00 task -> Effective Notify Time 08:00 -> waits
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.lineCalls.length === 0, '04:45 should wait');

  // Coordinator adds a 06:00 task at 05:00 -> Effective Notify Time becomes 04:00 (already passed)
  tasks = [
    notionTaskPage('2', 'ลงพื้นที่ด่วน', '2026-08-06T06:00:00+07:00'),
    notionTaskPage('1', 'ประชุมบ่าย', '2026-08-06T13:00:00+07:00'),
  ];
  state.setNow('2026-08-06T05:15:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.lineCalls.length === 1, '05:15 tick must send immediately when computed Effective Notify Time has passed');
  assert(logsOf(state)[0][3].includes('04:00') && logsOf(state)[0][3].includes('ลงพื้นที่ด่วน'),
    'log must record 04:00 effective time and added task');
});

runScenario('orchestratorIgnoresNonQualifyingItemsLeavesBirthdaysAndAdvanceNoticeForEarlyShift', () => {
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T04:00:00+07:00',
    settingsRows: [
      ['enabled', 'TRUE', ''],
      ['notify_time', '08:00', ''],
      ['notify_lead_hours', '2', ''],
      ['notify_earliest_time', '04:00', ''],
      ['advance_notice_days', '1', ''],
      ['notion_database_id', '0123456789abcdef0123456789abcdef', ''],
      ['leave_database_id', '11111111111111111111111111111111', ''],
      ['line_group_id', 'C0123456789abcdef0123456789abcdef', ''],
      ['message_format', 'text', ''],
    ],
    staffRows: [
      ['นาย', 'สมชาย', 'ใจดี', 'บริหาร', 'นักวิชาการ', 'U1', '2026-01-01', '1990-08-06', 'ข้าราชการ', 'EMP1', 'ACTIVE', 'APPROVED'],
    ],
    notionHandler: makeNotionResponder(
      payload => {
        const before = payload && payload.filter && payload.filter.and && payload.filter.and[1].date.before;
        if (before === '2026-08-08T00:00:00+07:00') {
          // Tomorrow's Advance Notice has a 06:00 task — must NOT pull today earlier
          return [notionTaskPage('adv1', 'งานพรุ่งนี้เช้า', '2026-08-07T06:00:00+07:00')];
        }
        return [
          notionTaskPage('allday', 'งานทั้งวัน', '2026-08-06'),
          notionTaskPage('midnight', 'งานเที่ยงคืน', '2026-08-06T00:00:00+07:00'),
          notionTaskPage('day2', 'อบรมหลายวัน', '2026-08-05T06:00:00+07:00', '2026-08-07T16:00:00+07:00'),
        ];
      },
      () => [notionLeavePage('lv1', 'นาย สมชาย ใจดี', '2026-08-06', '2026-08-06')]
    ),
  });

  // At 04:00: none of all-day, 00:00, Day 2+, birthday, leave, or Advance Notice pull early
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.lineCalls.length === 0, 'non-qualifying items must not trigger early send at 04:00');

  // At 08:00: sends normally at Default Notify Time without shift note
  state.setNow('2026-08-06T08:00:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.lineCalls.length === 1, 'should send at Default Notify Time 08:00');
  assert(!logsOf(state)[0][3].includes('[ส่งเร็ว'), 'normal 08:00 send must not log early-shift tag');
});

runScenario('orchestratorWeekendAndHolidayEarlyShiftVsQuietDayOff', () => {
  // Saturday 2026-08-08 with 06:00 Timed Task -> sends early at 04:00 with unchanged text layout
  const busyWeekend = createNotificationHarness({
    now: '2026-08-08T04:00:00+07:00',
    notionHandler: makeNotionResponder(() => [
      notionTaskPage('wk1', 'พิธีวันเสาร์', '2026-08-08T06:00:00+07:00'),
    ]),
  });
  vm.runInContext('checkAndSendNotification()', busyWeekend.context);
  assert(busyWeekend.state.lineCalls.length === 1, 'weekend with 06:00 Timed Task must send at 04:00');
  const weekendMsg = busyWeekend.state.lineCalls[0].payload.messages[0];
  assert(weekendMsg.type === 'text' && weekendMsg.text.includes('พิธีวันเสาร์') && !/ส่งเร็ว/.test(weekendMsg.text),
    'early text message layout must stay unchanged');

  // Public holiday 2026-08-12 with 06:00 Timed Task -> sends early at 04:00
  const busyHoliday = createNotificationHarness({
    now: '2026-08-12T04:00:00+07:00',
    holidayRows: [['2026-08-12', 'วันแม่แห่งชาติ', 'ราชการ']],
    notionHandler: makeNotionResponder(() => [
      notionTaskPage('hol1', 'พิธีวันแม่', '2026-08-12T06:00:00+07:00'),
    ]),
  });
  vm.runInContext('checkAndSendNotification()', busyHoliday.context);
  assert(busyHoliday.state.lineCalls.length === 1, 'holiday with 06:00 Timed Task must send at 04:00');

  // Public holiday 2026-08-12 with no tasks -> waits until 08:00 then skips quietly
  const quietHoliday = createNotificationHarness({
    now: '2026-08-12T04:00:00+07:00',
    holidayRows: [['2026-08-12', 'วันแม่แห่งชาติ', 'ราชการ']],
    notionHandler: makeNotionResponder(() => []),
  });
  vm.runInContext('checkAndSendNotification()', quietHoliday.context);
  assert(quietHoliday.state.lineCalls.length === 0, 'empty holiday at 04:00 must not send');
  assert(quietHoliday.state.props.get('LAST_CHECKED_DATE') === undefined, 'empty holiday at 04:00 waits until 08:00');

  quietHoliday.state.setNow('2026-08-12T08:00:00+07:00');
  vm.runInContext('checkAndSendNotification()', quietHoliday.context);
  assert(quietHoliday.state.lineCalls.length === 0, 'empty holiday must remain quiet at 08:00');
  assert(quietHoliday.state.props.get('LAST_CHECKED_DATE') === '2026-08-12', 'empty holiday marks day checked at 08:00');
  assert(logsOf(quietHoliday.state)[0][2] === 'skip', 'empty holiday logs skip');
});

runScenario('orchestratorDisabledLeadTimeStaysIdleBeforeDefaultTime', () => {
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T06:00:00+07:00',
    settingsRows: [
      ['enabled', 'TRUE', ''],
      ['notify_time', '08:00', ''],
      ['notify_lead_hours', '0', ''],
      ['notify_earliest_time', '04:00', ''],
      ['notion_database_id', '0123456789abcdef0123456789abcdef', ''],
      ['line_group_id', 'C0123456789abcdef0123456789abcdef', ''],
      ['message_format', 'text', ''],
    ],
    notionHandler: makeNotionResponder(() => [
      notionTaskPage('1', 'ออกหน่วยเช้า', '2026-08-06T06:00:00+07:00'),
    ]),
  });

  vm.runInContext('checkAndSendNotification()', context);
  assert(state.notionCalls.length === 0, 'disabled lead time must make 0 Notion calls before Default Notify Time');
  assert(state.lineCalls.length === 0, 'disabled lead time must not send early');

  state.setNow('2026-08-06T08:00:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.lineCalls.length === 1, 'disabled lead time sends at Default Notify Time');
});

runScenario('orchestratorRetriesTransientFailuresUpToFailLimitThenStops', () => {
  let failLine = true;
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T04:00:00+07:00',
    notionHandler: makeNotionResponder(() => [
      notionTaskPage('1', 'ออกหน่วยเช้า', '2026-08-06T06:00:00+07:00'),
    ]),
    lineHandler: () => {
      if (failLine) return { getResponseCode: () => 500, getContentText: () => 'LINE outage' };
      return { getResponseCode: () => 200, getContentText: () => '{}' };
    },
  });

  const callExpectThrow = () => {
    let threw = false;
    try { vm.runInContext('checkAndSendNotification()', context); } catch (e) { threw = true; }
    assert(threw, 'expected checkAndSendNotification to throw on transient error');
  };

  // Attempt 1 (04:00) fails
  callExpectThrow();
  assert(state.props.get('FAIL_COUNT_2026-08-06') === '1', 'fail count should be 1');
  assert(state.props.get('LAST_CHECKED_DATE') === undefined, 'attempt 1 must not mark day checked');
  assert(state.triggers.length === 0, 'retry must rely on 15m polling, not create one-time trigger');

  // Attempt 2 (04:15) fails
  state.setNow('2026-08-06T04:15:00+07:00');
  callExpectThrow();
  assert(state.props.get('FAIL_COUNT_2026-08-06') === '2', 'fail count should be 2');
  assert(state.props.get('LAST_CHECKED_DATE') === undefined, 'attempt 2 must not mark day checked');

  // Attempt 3 (04:30) fails -> reaches FAIL_LIMIT (3) and marks today checked
  state.setNow('2026-08-06T04:30:00+07:00');
  callExpectThrow();
  assert(state.props.get('FAIL_COUNT_2026-08-06') === '3', 'fail count should be 3');
  assert(state.props.get('LAST_CHECKED_DATE') === '2026-08-06', 'attempt 3 must mark LAST_CHECKED_DATE');

  // Attempt 4 (04:45): stops retrying with 0 Notion calls even if LINE recovered
  failLine = false;
  state.notionCalls.length = 0;
  state.setNow('2026-08-06T04:45:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.notionCalls.length === 0, 'tick after FAIL_LIMIT must make 0 Notion calls');
});

runScenario('orchestratorRecoversOnNextTickAfterTransientFetchFailure', () => {
  let failNotion = true;
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T04:00:00+07:00',
    notionHandler: (url, fetchOpts, payload) => {
      if (failNotion) {
        return { getResponseCode: () => 500, getContentText: () => 'Notion outage' };
      }
      return makeNotionResponder(() => [
        notionTaskPage('1', 'ออกหน่วยเช้า', '2026-08-06T06:00:00+07:00'),
      ])(url, fetchOpts, payload);
    },
  });

  let threw = false;
  try { vm.runInContext('checkAndSendNotification()', context); } catch (e) { threw = true; }
  assert(threw, 'tick 1 should throw on Notion outage');
  assert(state.props.get('LAST_CHECKED_DATE') === undefined, 'tick 1 must leave day open for retry');

  failNotion = false;
  state.setNow('2026-08-06T04:15:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.lineCalls.length === 1, 'tick 2 after Notion recovery must send Daily Summary');
  assert(state.props.get('LAST_CHECKED_DATE') === '2026-08-06', 'tick 2 must mark day checked');
});

runScenario('orchestratorLogsInvalidDynamicConfigOncePerDayWithoutSpam', () => {
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T00:15:00+07:00',
    settingsRows: [
      ['enabled', 'TRUE', ''],
      ['notify_time', '08:00', ''],
      ['notify_lead_hours', '2', ''],
      ['notify_earliest_time', '09:00', ''], // invalid: > notify_time
      ['notion_database_id', '0123456789abcdef0123456789abcdef', ''],
      ['line_group_id', 'C0123456789abcdef0123456789abcdef', ''],
    ],
  });

  // Before Default Notify Time: stays quiet without locking out today so admin can fix before morning
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.notionCalls.length === 0, 'invalid config before window must make 0 Notion calls');
  assert(logsOf(state).length === 0, 'invalid config at 00:15 must not prematurely log');
  assert(state.props.get('LAST_CHECKED_DATE') === undefined, '00:15 tick must not lock out today');

  // Inside Default Notify Time window (08:00): logs once and sets LAST_CHECKED_DATE
  state.setNow('2026-08-06T08:00:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(state.notionCalls.length === 0, 'invalid config must make 0 Notion calls');
  assert(logsOf(state).length === 1 && logsOf(state)[0][2] === 'skip', 'should log 1 skip row for invalid config');
  assert(state.props.get('LAST_CHECKED_DATE') === '2026-08-06', 'should mark day checked to prevent log spam');

  state.setNow('2026-08-06T08:15:00+07:00');
  vm.runInContext('checkAndSendNotification()', context);
  assert(logsOf(state).length === 1, 'subsequent tick must not spam additional skip logs');
});

runScenario('triggerSyncMigratesLegacyTriggersToSingle15MinuteTriggerAndCleansUpWhenDisabled', () => {
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T07:00:00+07:00',
    triggers: [
      { uniqueId: 'legacy-1', handler: 'checkAndSendNotification', kind: 'at', atDate: new Date('2026-08-06T08:00:00+07:00') },
      { uniqueId: 'legacy-2', handler: 'checkAndSendNotification', kind: 'at', atDate: new Date('2026-08-06T08:05:00+07:00') },
      { uniqueId: 'other-1', handler: 'cleanupLogsDaily', kind: 'everyDays', everyDays: 1, atHour: 3 },
    ],
  });

  // Before migration: health detects unmigrated legacy triggers
  const beforeHealth = vm.runInContext('notificationRuntimeHealth_()', context);
  assert(beforeHealth.healthy === false, 'unmigrated legacy triggers must report unhealthy');
  assert(beforeHealth.triggerInstalled === false, 'legacy one-time triggers must not count as installed 15m polling trigger');

  // Migrate via syncNotificationTrigger_
  const nextRun = vm.runInContext('syncNotificationTrigger_(new Date())', context);
  assert(nextRun instanceof Date, 'syncNotificationTrigger_ should return a Date when enabled');
  const notifyTriggers = state.triggers.filter(t => t.handler === 'checkAndSendNotification');
  assert(notifyTriggers.length === 1, 'expected exactly 1 notification trigger after sync, got ' + notifyTriggers.length);
  assert(notifyTriggers[0].kind === 'everyMinutes' && notifyTriggers[0].everyMinutes === 15,
    'trigger must be everyMinutes(15), got ' + JSON.stringify(notifyTriggers[0]));
  assert(state.triggers.some(t => t.handler === 'cleanupLogsDaily'), 'sync must not delete unrelated triggers');

  // After migration: health reports healthy
  const afterHealth = vm.runInContext('notificationRuntimeHealth_()', context);
  assert(afterHealth.healthy === true && afterHealth.triggerInstalled === true && afterHealth.configReady === true,
    'health must be healthy after migration, got ' + JSON.stringify(afterHealth));

  // Invalid dynamic timing config reports unhealthy
  vm.runInContext("setSettingValue_('notify_earliest_time', '09:00')", context);
  const invalidHealth = vm.runInContext('notificationRuntimeHealth_()', context);
  assert(invalidHealth.configReady === false && invalidHealth.healthy === false,
    'invalid dynamic timing config must report unhealthy, got ' + JSON.stringify(invalidHealth));

  // Restore valid config and disable notifications -> removes all notification triggers and returns null
  vm.runInContext("setSettingValue_('notify_earliest_time', '04:00'); setSettingValue_('enabled', 'FALSE');", context);
  const disabledNextRun = vm.runInContext('syncNotificationTrigger_(new Date())', context);
  assert(disabledNextRun === null, 'disabled syncNotificationTrigger_ must return null');
  assert(state.triggers.filter(t => t.handler === 'checkAndSendNotification').length === 0,
    'disabled syncNotificationTrigger_ must remove all notification triggers');
});

runScenario('installTriggerAndSystemHealthReflect15MinutePollingAndDynamicConfig', () => {
  const { context, state } = createNotificationHarness({
    now: '2026-08-06T07:00:00+07:00',
    triggers: [
      { uniqueId: 'legacy-1', handler: 'checkAndSendNotification', kind: 'at' },
    ],
  });

  // collectSystemHealth_ warns about legacy trigger before installTrigger
  const beforeFindings = vm.runInContext('collectSystemHealth_()', context);
  assert(beforeFindings.some(f => /ADMIN_TOKEN/.test(f[1]) && /32/.test(f[1])),
    'collectSystemHealth_ must warn when ADMIN_TOKEN is missing or too short');
  assert(beforeFindings.some(f => f[0] === 'warn' && /15 นาที|เดิม/.test(f[1])),
    'collectSystemHealth_ must warn about unmigrated legacy trigger, got ' + JSON.stringify(beforeFindings));

  // Run installTrigger -> migrates notification trigger + installs daily maintenance & leave reminder
  vm.runInContext('installTrigger()', context);
  const notifyTriggers = state.triggers.filter(t => t.handler === 'checkAndSendNotification');
  assert(notifyTriggers.length === 1 && notifyTriggers[0].everyMinutes === 15,
    'installTrigger must install a single 15-minute trigger');
  assert(state.triggers.some(t => t.handler === 'cleanupLogsDaily'), 'installTrigger must ensure cleanupLogsDaily');
  assert(state.alerts.length === 1 && state.alerts[0].includes('15 นาที') && state.alerts[0].includes('04:00'),
    'installTrigger alert must reflect 15-minute morning-window schedule, got: ' + state.alerts[0]);

  const afterFindings = vm.runInContext('collectSystemHealth_()', context);
  assert(!afterFindings.some(f => f[0] === 'warn' && /trigger|เวลาส่ง/.test(f[1])),
    'no notification trigger warnings expected after installTrigger, got ' + JSON.stringify(afterFindings));

  // Invalid dynamic timing config surfaces a warning in collectSystemHealth_
  vm.runInContext("setSettingValue_('notify_lead_hours', '15')", context);
  const invalidFindings = vm.runInContext('collectSystemHealth_()', context);
  assert(invalidFindings.some(f => f[0] === 'warn' && /notify_lead_hours|เวลาส่ง/.test(f[1])),
    'collectSystemHealth_ must warn about invalid dynamic timing config, got ' + JSON.stringify(invalidFindings));
});

runScenario('doPostAcceptsDirectApiAndRejectsLineWebhookUntilExplicitlyEnabled', () => {
  const { context, state } = createNotificationHarness({ now: '2026-08-06T07:00:00+07:00' });
  vm.runInContext(`
    __handled = [];
    handleApiRequest_ = body => { __handled.push('api:' + body.apiAction); return { ok: true }; };
    handleLeavePostback_ = (event, id) => { __handled.push('postback:' + id); };
  `, context);
  const post = payload => {
    context.__testEvent = { postData: { contents: JSON.stringify(payload) } };
    return JSON.parse(vm.runInContext('doPost(__testEvent).getContent()', context));
  };
  const handled = () => vm.runInContext('__handled.join(",")', context);
  const webhook = { events: [{ type: 'postback', webhookEventId: 'evt-1', source: {}, postback: { data: '{}' } }] };

  assert(post({ apiAction: 'session' }).ok === true && handled() === 'api:session',
    'direct API request must reach the router without extra properties');

  assert(post(webhook).code === 'PROCESSING_FAILED' && handled() === 'api:session',
    'LINE webhook must be rejected before processing when the switch is absent');
  // แนบ apiAction มาด้วยก็ต้องไม่เลี่ยงด่านของ webhook
  assert(post(Object.assign({ apiAction: 'session' }, webhook)).code === 'PROCESSING_FAILED' && handled() === 'api:session',
    'mixed webhook/API body must not bypass the webhook switch');

  state.props.set('ALLOW_UNSIGNED_LINE_WEBHOOK', 'TRUE');
  assert(post(webhook).status === 'ok' && handled() === 'api:session,postback:evt-1',
    'LINE webhook must be processed when explicitly enabled');
});

runScenario('externalTextIsNeverStoredAsASheetFormula', () => {
  const { context, state } = createNotificationHarness({ now: '2026-08-06T07:00:00+07:00' });
  const formula = '=IMPORTXML("https://example.com","//a")';
  context.__formula = formula;
  vm.runInContext(`
    claimSecurityEventOnce_('line-webhook', __formula, 60000);
    appendAuditEvent_(__formula, __formula, 'test', __formula, __formula, __formula);
    logResult_(new Date(), __formula, __formula);
    setSettingValue_('new_key', __formula);
    setSettingValue_('new_key', __formula);
    upsertSettingRow_('seeded_key', __formula, __formula);
  `, context);
  const cells = name => state.sheets.get(name).rows.slice(-1)[0];
  assert(cells('SecurityEvents')[2] === formula, 'SecurityEvents stored ' + cells('SecurityEvents')[2]);
  [1, 2, 4, 5, 6].forEach(i => assert(cells('AuditLog')[i] === formula, 'AuditLog stored ' + cells('AuditLog')[i]));
  [2, 3].forEach(i => assert(cells('Logs')[i] === formula, 'Logs stored ' + cells('Logs')[i]));
  const settings = state.sheets.get('Settings').rows;
  assert(settings.find(row => row[0] === 'new_key')[1] === formula, 'Settings stored a formula');
  assert(settings.find(row => row[0] === 'seeded_key')[2] === formula, 'Settings description stored a formula');
  assert(vm.runInContext("claimSecurityEventOnce_('line-webhook', __formula, 60000)", context) === false,
    'escaping broke duplicate event detection');
});

runScenario('apiCallsInTheUrlAreRefusedWithoutBeingProcessed', () => {
  ['main', 'webapp'].forEach(project => {
    const { context } = createNotificationHarness({ now: '2026-08-06T07:00:00+07:00' });
    context.__handled = 0;
    // Both projects define doGet, so load the webapp over the main project's copy.
    if (project === 'webapp') {
      const source = fs.readFileSync(path.resolve(__dirname, '../apps/webapp/WebApp.gs'), 'utf8');
      const router = source.slice(source.indexOf('function doGet('), source.indexOf('function adminSpreadsheetId_('));
      vm.runInContext("ADMIN_PAGE_URL = 'https://example.com/admin/';" + router +
        'handleAdminApiRequest_ = () => { __handled++; return { ok: true }; };', context);
    }
    vm.runInContext('handleApiRequest_ = () => { __handled++; return { ok: true }; };', context);
    const get = parameter => {
      context.__event = { parameter };
      return vm.runInContext('doGet(__event)', context);
    };

    [{}, { callback: 'steal' }].forEach(extra => {
      const output = get(Object.assign({ apiAction: 'get_settings', token: 'secret-in-url', accessToken: 'line-in-url' }, extra));
      const body = JSON.parse(output.text);
      assert(body.ok === false && body.code === 'METHOD_NOT_ALLOWED' && body.error, project + ' answered ' + output.text);
      assert(output.mimeType === 'application/json', project + ' still answers as a script');
      assert(!/in-url/.test(output.text), project + ' echoed a credential');
    });
    assert(context.__handled === 0, project + ' processed an API call sent in the URL');
    assert(/<(div|html)/.test(get({}).html), project + ' lost the page shown in a browser');

    context.__event = { parameter: { token: 'x' }, postData: { contents: JSON.stringify({ apiAction: 'get_settings' }) } };
    assert(JSON.parse(vm.runInContext('doPost(__event)', context).text).ok === true && context.__handled === 1,
      project + ' stopped accepting POST');
  });
});
