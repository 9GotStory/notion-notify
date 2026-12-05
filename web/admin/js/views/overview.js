// หน้าภาพรวม — สถานะการทำงานล่าสุด + ตัวเลขเด่นของทั้งระบบ + ทางลัดไปแต่ละหน้า
'use strict';

AdminViews.overview = {

  async render(root, isStale) {
    const res = await AdminAPI.call('get_overview');
    if (isStale()) return; // ผู้ใช้ไปหน้าอื่นแล้ว — หยุดก่อนแตะ DOM
    const log = res.log;
    const c = res.counts;

    // สถานะ: error ล่าสุด, ไม่มีการทำงาน ≥2 วัน หรือ trigger/config ไม่พร้อม = เหลือง
    let dotClass = 'bg-emerald-300';
    let statusText = 'ยังไม่มีประวัติการทำงาน';
    if (log) {
      const stale = String(log.status).indexOf('error') === 0 ||
        UI.daysBetween_(log.date, UI.todayStr_()) >= 2;
      dotClass = stale ? 'bg-amber-400' : 'bg-emerald-300';
      statusText = 'ตรวจสอบล่าสุด ' + UI.formatThaiDate(log.date) + ' — ' + log.status;
    }
    if (res.runtimeHealth && !res.runtimeHealth.healthy) {
      dotClass = 'bg-red-500';
      statusText = res.runtimeHealth.unavailable
        ? 'ตรวจสอบสถานะ trigger ไม่สำเร็จ'
        : (!res.runtimeHealth.configReady
        ? 'ระบบแจ้งเตือนยังตั้งค่าไม่ครบ'
        : 'ไม่พบ trigger ตรวจส่งข้อความช่วงเช้าทุก 15 นาที');
    }

    const tile = (label, value, route) =>
      '<button type="button" data-route="' + route + '" class="nav-jump ui-card min-h-24 p-3.5 text-left transition-colors hover:border-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand">' +
      '<p class="text-xs text-slate-500 mb-1">' + label + '</p>' +
      '<p class="text-xl font-semibold text-slate-900">' + value + '</p></button>';

    root.innerHTML =
      UI.pageHeader('ศูนย์ควบคุม', 'ภาพรวม', 'ตรวจสถานะระบบและเข้าถึงงานดูแลที่สำคัญจากจุดเดียว') +
      '<div class="ui-card ui-card-body mb-4 flex items-start gap-2.5" role="status" aria-live="polite">' +
      '<span class="w-2 h-2 rounded-full flex-none ' + dotClass + '"></span>' +
      '<div><p class="text-sm font-semibold text-slate-700">สถานะระบบ</p><p class="mt-0.5 text-[13px] text-text-muted">' + UI.escapeHtml(statusText) + '</p>' +
      ((res.runtimeHealth && !res.runtimeHealth.healthy) ? '<button type="button" data-route="system" class="nav-jump mt-2 text-sm font-semibold text-brand hover:underline">ไปตรวจการตั้งค่าระบบ</button>' : '') + '</div>' +
      '</div>' +

      '<div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mb-4">' +
      tile('เจ้าหน้าที่ในทำเนียบ', c.staff, 'staff') +
      tile('ลงทะเบียนแล้ว', c.registered + '/' + c.staff, 'staff') +
      tile('กลุ่มงาน (ผู้อนุมัติ)', c.groups, 'staff') +
      tile('โควตาตามประเภทบุคลากร', c.quotaProfiles, 'leave') +
      tile('รายการปรับยอดวันลา', c.balances, 'leave') +
      tile('วันหยุดที่กำลังจะมาถึง', c.upcomingHolidays, 'holidays') +
      '</div>' +

      '<div class="ui-card ui-card-body">' +
      '<p class="ui-section-title mb-2">การตั้งค่าหลัก</p>' +
      '<dl class="text-sm divide-y divide-slate-100">' +
      '<div class="flex justify-between gap-3 py-2"><dt class="text-slate-500">ระบบแจ้งเตือน</dt><dd class="font-medium">' +
      (String(res.settings.enabled).toUpperCase() === 'FALSE' ? '🔴 ปิดอยู่' : '🟢 เปิดใช้งาน') + '</dd></div>' +
      '<div class="flex justify-between gap-3 py-2"><dt class="text-text-muted">เวลาส่งข้อความเช้าปกติ</dt><dd class="font-medium font-mono">' +
      UI.escapeHtml(this.formatDefaultTime_(res.settings.notify_time)) + '</dd></div>' +
      '<div class="flex justify-between gap-3 py-2"><dt class="text-text-muted">ดึงเวลาส่งเช้าอัตโนมัติ</dt><dd class="font-medium text-right">' +
      UI.escapeHtml(this.formatDynamicTiming_(res.settings)) + '</dd></div>' +
      '<div class="flex justify-between gap-3 py-2"><dt class="text-slate-500">รูปแบบข้อความ</dt><dd class="font-medium">' + UI.escapeHtml(res.settings.message_format || '-') + '</dd></div>' +
      '</dl>' +
      '<p class="text-xs text-slate-400 mt-3">แก้ไขค่าอื่นได้ที่หน้า "ระบบ"</p>' +
      '</div>';

    root.querySelectorAll('.nav-jump').forEach(btn =>
      btn.addEventListener('click', () => { location.hash = '#/' + btn.dataset.route; }));
  },

  formatDefaultTime_(value) {
    const normalized = UI.normalizeTime24(value);
    return normalized ? normalized + ' น.' : (String(value || '').trim() || '-');
  },

  formatDynamicTiming_(settings) {
    const s = settings || {};
    const defaults = UI.NOTIFY_TIMING_DEFAULTS;
    const leadRaw = s.notify_lead_hours === undefined || s.notify_lead_hours === null
      ? ''
      : String(s.notify_lead_hours).trim();
    if (leadRaw === '' || leadRaw === '0') {
      return 'ปิดอยู่ (ส่งตามเวลาปกติ)';
    }
    const leadHours = Number(leadRaw);
    if (!/^\d+$/.test(leadRaw) || leadHours < defaults.minLeadHours || leadHours > defaults.maxLeadHours) {
      return 'ค่าตั้งค่าไม่ถูกต้อง — ตรวจสอบที่หน้า "ระบบ"';
    }
    const defaultTime = UI.normalizeTime24(s.notify_time);
    const earliest = s.notify_earliest_time === undefined
      ? UI.defaultEarliestNotifyTime(defaultTime)
      : UI.normalizeTime24(s.notify_earliest_time);
    if (!earliest || (defaultTime && earliest > defaultTime)) {
      return 'ค่าตั้งค่าไม่ถูกต้อง — ตรวจสอบที่หน้า "ระบบ"';
    }
    return 'ก่อนงาน ' + leadHours + ' ชม. · เช้าสุด ' + earliest + ' น.';
  },
};
