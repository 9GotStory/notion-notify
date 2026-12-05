'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

class FakeClassList {
  constructor() {
    this.values = new Set();
  }

  add(...names) {
    names.forEach(name => this.values.add(name));
  }

  remove(...names) {
    names.forEach(name => this.values.delete(name));
  }

  toggle(name, force) {
    const enabled =
      force === undefined
        ? !this.values.has(name)
        : !!force;

    if (enabled) {
      this.values.add(name);
    } else {
      this.values.delete(name);
    }

    return enabled;
  }

  contains(name) {
    return this.values.has(name);
  }
}

class FakeElement {
  constructor(id) {
    this.id = id || '';
    this.dataset = {};
    this.classList = new FakeClassList();
    this.listeners = {};
    this.attributes = {};
    this.style = {};
    this.disabled = false;
    this.className = '';
    this.title = '';
    this.textContent = '';
    this.innerHTML = '';
    this.value = '';
    this.scrollWidth = 0;
    this.clientWidth = 0;
    this.parentElement = null;
  }

  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return this.attributes[name] || null;
  }

  querySelector() {
    return null;
  }

  focus() {}
  scrollIntoView() {}
  appendChild() {}
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'assertion failed');
  }
}

function okScheduleResponse(month, overrides) {
  return {
    ok: true,
    status: 200,
    json: async () => Object.assign({
      ok: true,
      month,
      full: false,
      viewMonths: {
        back: -1,
        fwd: 6,
      },
      items: [],
      leaves: [],
    }, overrides || {}),
  };
}

async function flushAsync() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise(resolve => {
    setImmediate(resolve);
  });
}

async function run() {
  const html = fs.readFileSync(
    path.resolve(
      __dirname,
      '../web/schedule/index.html'
    ),
    'utf8'
  );

  const scripts = [
    ...html.matchAll(
      /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g
    ),
  ]
    .map(match => match[1])
    .filter(source =>
      source.includes("'use strict';")
    );

  assert(
    scripts.length === 1,
    'expected exactly one schedule runtime script'
  );

  let source = scripts[0];

  source = source.replace(
    /\n  boot\(\);\n\}\)\(\);\s*$/,
    `
  globalThis.__scheduleUiTest = {
    state: state,
    currentToken: currentToken,
    fetchMonth: fetchMonth,
    prefetchNeighbors: prefetchNeighbors,
    loadMonth: loadMonth,
    enrichCurrentMonth_: enrichCurrentMonth_,
    boot: boot,
  };
})();`
  );

  assert(
    source.includes('__scheduleUiTest'),
    'could not install schedule UI test hook'
  );

  const elements = new Map();
  const documentListeners = {};

  const document = {
    getElementById(id) {
      if (!elements.has(id)) {
        elements.set(
          id,
          new FakeElement(id)
        );
      }

      return elements.get(id);
    },

    createElement(tag) {
      return new FakeElement(tag);
    },

    addEventListener(type, listener) {
      (documentListeners[type] = documentListeners[type] || []).push(listener);
    },

    dispatchEvent(type, event) {
      (documentListeners[type] || []).forEach(listener => listener(event));
    },

    querySelectorAll() {
      return [];
    },
  };

  let fetchImpl = async () => {
    throw new Error(
      'fetch implementation not configured'
    );
  };

  const context = vm.createContext({
    console,

    document,

    window: {},

    location: {
      origin: 'https://example.test',
      pathname: '/schedule/',
      reload() {},
      replace() {},
    },

    CONFIG: {
      SCHEDULE_LIFF_ID: '',
      API_URL:
        'https://api.example.test/exec',
    },

    liff: {
      isLoggedIn: () => false,
      getAccessToken: () => '',
      isInClient: () => false,
      logout() {},
      login() {},
    },

    AbortController,

    Date,
    Intl,
    Math,
    JSON,
    Map,
    Set,

    clearTimeout() {},

    // Production retry backoff may use
    // 250/500 ms timers. Execute only short
    // timers deterministically; keep the
    // 20-second AbortController timeout dormant.
    setTimeout(fn, delay) {
      if (Number(delay) <= 1000) {
        Promise.resolve().then(fn);
      }

      return 1;
    },

    fetch(...args) {
      return fetchImpl(...args);
    },
  });

  context.globalThis = context;

  const thaiDateSource = fs.readFileSync(
    path.resolve(
      __dirname,
      '../web/shared/date.js'
    ),
    'utf8'
  );

  vm.runInContext(
    thaiDateSource,
    context,
    {
      filename: 'web/shared/date.js',
    }
  );

  vm.runInContext(
    source,
    context,
    {
      filename:
        'schedule-inline.js',
    }
  );

  const ui =
    context.__scheduleUiTest;

  const failures = [];

  function resetScheduleState() {
    ui.state.liffReady = false;
    ui.state.deadToken = '';
    ui.state.cache = {};
    ui.state.viewMonths = null;
    ui.state.full = false;
    ui.state.viewer = '';
    ui.state.mine = false;
    ui.state.category = 'all';
    ui.state.query = '';
    ui.state.enriching = false;
    ui.state.showPastDays = false;
    ui.state.miniCalOpen = false;
    ui.state.selectedDate = '';
    ui.state.expandedCards.clear();
    ui.state.currentData = null;
    document.getElementById('searchInput').value = '';
  }

  function createFixedDateClass(RealDate, isoTimestamp) {
    const fixedMs = RealDate.parse(isoTimestamp);
    return class FixedBangkokDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(fixedMs);
        else super(...args);
      }
      static now() {
        return fixedMs;
      }
    };
  }

  function makeFakeDateBtn(date) {
    const btn = {
      dataset: { selectDate: date },
      closest(selector) {
        return selector === '[data-select-date]' ? btn : null;
      },
    };
    return btn;
  }

  function makeFakeFilterChip(category) {
    const btn = {
      dataset: { filterChip: category },
      closest(selector) {
        return selector === '[data-filter-chip]' ? btn : null;
      },
    };
    return btn;
  }

  // --------------------------------------------------------
  // SCHED-UI-16A:
  //
  // The VM harness must load the shared Thai date formatter
  // (web/shared/date.js) so rendered day headings and task
  // cards can be verified end-to-end.
  // --------------------------------------------------------
  {
    const dateRenderFailures = [];
    const sampleMonth = '2026-12';
    resetScheduleState();

    fetchImpl = async () => okScheduleResponse(sampleMonth, {
      viewMonths: { back: 0, fwd: 0 },
      items: [
        {
          date: '2026-12-05',
          time: '09:00',
          title: 'ประชุมประจำสัปดาห์',
          location: 'ห้องประชุม 1',
        },
        {
          date: '2026-12-10',
          time: '',
          title: 'ตรวจเยี่ยมพื้นที่',
        },
      ],
    });

    await ui.loadMonth(sampleMonth);

    const viewList = document.getElementById('viewList');
    const renderedHtml = viewList.innerHTML;

    if (!renderedHtml.includes('วันเสาร์ · 5 ธ.ค. 2569')) {
      dateRenderFailures.push(
        'rendered day heading must use shared ThaiDate formatter (5 ธ.ค. 2569); html=' +
          renderedHtml.slice(0, 200)
      );
    }

    if (!renderedHtml.includes('ประชุมประจำสัปดาห์')) {
      dateRenderFailures.push(
        'rendered list must include scheduled task title'
      );
    }

    if (viewList.classList.contains('hidden')) {
      dateRenderFailures.push(
        'viewList must be visible after successful render'
      );
    }

    resetScheduleState();

    assert(
      dateRenderFailures.length === 0,
      'SCHED-UI-16A shared ThaiDate VM harness failed: ' +
        dateRenderFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-16B:
  //
  // Compact #0F6E56 brand shell, single-row LINE login prompt,
  // responsive 2-column desktop layout with sticky left rail,
  // and 3 motion-safe skeleton loading cards with retryable
  // error recovery.
  // --------------------------------------------------------
  {
    const shellFailures = [];

    const headerMatch = html.match(/<header\b[^>]*>[\s\S]*?<\/header>/);
    const headerHtml = headerMatch ? headerMatch[0] : '';

    if (!headerHtml) {
      shellFailures.push('missing <header> element');
    } else {
      if (!headerHtml.includes('bg-brand')) {
        shellFailures.push('compact header must use brand #0F6E56 background (bg-brand)');
      }
      if (!headerHtml.includes('logo.png') || !headerHtml.includes('id="logoFallback"')) {
        shellFailures.push('compact header must include logo image and logoFallback');
      }
      if (!headerHtml.includes('id="modeBadge"') || !headerHtml.includes('id="modeBadgeText"')) {
        shellFailures.push('compact header must contain modeBadge and modeBadgeText');
      }
      if (!headerHtml.includes('id="btnRefresh"')) {
        shellFailures.push('compact header must contain btnRefresh');
      }
      const refreshMatch = headerHtml.match(/<button[^>]*id="btnRefresh"[^>]*>/);
      const refreshTag = refreshMatch ? refreshMatch[0] : '';
      if (!refreshTag.includes('w-11') || !refreshTag.includes('h-11')) {
        shellFailures.push('header refresh button must meet 44x44px touch target (w-11 h-11)');
      }
      if (!refreshTag.includes('focus-visible:outline')) {
        shellFailures.push('header refresh button must have visible keyboard focus ring');
      }
    }

    const headerEndIndex = headerMatch ? headerMatch.index + headerHtml.length : -1;
    const loginCtaIndex = html.indexOf('id="loginCta"');
    const navIndex = html.indexOf('<nav');
    if (headerEndIndex === -1 || loginCtaIndex < headerEndIndex || (navIndex !== -1 && loginCtaIndex > navIndex)) {
      shellFailures.push('loginCta must appear beneath the compact header and above navigation');
    }

    const loginCtaMatch = html.match(/<section[^>]*id="loginCta"[^>]*>[\s\S]*?<\/section>/);
    const loginCtaHtml = loginCtaMatch ? loginCtaMatch[0] : '';
    if (!loginCtaHtml.includes('flex') || !loginCtaHtml.includes('items-center') || !loginCtaHtml.includes('id="btnLogin"')) {
      shellFailures.push('loginCta must render as a compact single-row prompt with btnLogin');
    }

    const sidebarMatch = html.match(/<aside[^>]*id="scheduleSidebar"[^>]*>/);
    const sidebarTag = sidebarMatch ? sidebarMatch[0] : '';
    if (!sidebarTag || !sidebarTag.includes('lg:sticky')) {
      shellFailures.push('desktop layout must provide a sticky left rail (#scheduleSidebar with lg:sticky)');
    }
    if (!html.includes('id="scheduleMain"') || !html.includes('lg:grid')) {
      shellFailures.push('layout shell must transition to a 2-column lg:grid with #scheduleMain');
    }

    const loadingMatch = html.match(/<div[^>]*id="viewLoading"[^>]*>[\s\S]*?<\/div>\s*(?=<div[^>]*id="viewError")/);
    const loadingHtml = loadingMatch ? loadingMatch[0] : '';
    const skeletonCards = [...loadingHtml.matchAll(/data-skeleton-card="true"/g)];
    if (skeletonCards.length !== 3) {
      shellFailures.push('viewLoading must render exactly 3 skeleton placeholder cards; found=' + skeletonCards.length);
    }
    if (!loadingHtml.includes('motion-reduce:animate-none')) {
      shellFailures.push('skeleton loading cards must honor prefers-reduced-motion (motion-reduce:animate-none)');
    }
    if (loadingHtml.includes('animate-spin')) {
      shellFailures.push('viewLoading must replace the legacy animate-spin spinner');
    }

    // Behavioral loading -> rendered -> error -> retry transition check
    let releaseLoadingFetch = null;
    resetScheduleState();
    fetchImpl = async () =>
      new Promise(resolve => {
        releaseLoadingFetch = () => resolve(okScheduleResponse('2026-12', { viewMonths: { back: 0, fwd: 0 } }));
      });

    const pendingLoad = ui.loadMonth('2026-12');
    await Promise.resolve();

    const viewLoading = document.getElementById('viewLoading');
    const viewList = document.getElementById('viewList');
    const viewError = document.getElementById('viewError');

    if (viewLoading.classList.contains('hidden')) {
      shellFailures.push('viewLoading skeleton cards must be visible while a month fetch is in flight');
    }
    if (!viewList.classList.contains('hidden') || !viewError.classList.contains('hidden')) {
      shellFailures.push('viewList and viewError must stay hidden while skeleton loading is active');
    }

    if (releaseLoadingFetch) {
      releaseLoadingFetch();
    }
    await pendingLoad;

    if (!viewLoading.classList.contains('hidden')) {
      shellFailures.push('viewLoading must be hidden once month render completes');
    }
    if (viewList.classList.contains('hidden')) {
      shellFailures.push('viewList must be visible once month render completes');
    }

    // Failure hides skeleton loading and shows retryable error view; retry recovers cleanly
    resetScheduleState();
    fetchImpl = async () => {
      throw new Error('skeleton error probe');
    };
    await ui.loadMonth('2026-12');

    if (!viewLoading.classList.contains('hidden') || viewError.classList.contains('hidden')) {
      shellFailures.push('failed load must hide skeleton cards and show viewError');
    }

    fetchImpl = async () => okScheduleResponse('2026-12', { viewMonths: { back: 0, fwd: 0 } });
    await document.getElementById('btnRetry').listeners.click();

    if (!viewLoading.classList.contains('hidden') || !viewError.classList.contains('hidden') || viewList.classList.contains('hidden')) {
      shellFailures.push('btnRetry recovery must hide skeleton/error views and show viewList');
    }

    resetScheduleState();

    assert(
      shellFailures.length === 0,
      'SCHED-UI-16B compact brand shell & skeleton loading failed: ' +
        shellFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-16C:
  //
  // Compact mode badge and single-row LINE login prompt
  // must accurately reflect Public View (with/without LIFF)
  // and Staff View (with/without viewer name).
  // --------------------------------------------------------
  {
    const badgeFailures = [];
    const sampleMonth = '2026-12';
    const modeBadge = document.getElementById('modeBadge');
    const modeBadgeText = document.getElementById('modeBadgeText');
    const modeBadgeDot = document.getElementById('modeBadgeDot');
    const loginCta = document.getElementById('loginCta');

    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;
    context.liff.isLoggedIn = () => false;
    context.liff.getAccessToken = () => '';

    try {
      // Case 1: Public View without LIFF -> loginCta hidden
      resetScheduleState();
      fetchImpl = async () => okScheduleResponse(sampleMonth, { viewMonths: { back: 0, fwd: 0 } });
      await ui.loadMonth(sampleMonth);

      if (modeBadge.getAttribute('data-mode') !== 'public') {
        badgeFailures.push('Public View without LIFF must set data-mode="public"; got=' + modeBadge.getAttribute('data-mode'));
      }
      if (modeBadgeText.textContent !== 'มุมมองทั่วไป') {
        badgeFailures.push('Public View badge text must be "มุมมองทั่วไป"; got=' + modeBadgeText.textContent);
      }
      if (!modeBadgeDot.classList.contains('hidden')) {
        badgeFailures.push('Public View must hide enrichment checking dot');
      }
      if (!loginCta.classList.contains('hidden')) {
        badgeFailures.push('loginCta must remain hidden when LIFF is unavailable');
      }

      // Case 2: Public View with LIFF ready (not logged in) -> loginCta visible
      resetScheduleState();
      ui.state.liffReady = true;
      await ui.loadMonth(sampleMonth);

      if (modeBadge.getAttribute('data-mode') !== 'public') {
        badgeFailures.push('Public View with LIFF ready must keep data-mode="public"');
      }
      if (loginCta.classList.contains('hidden')) {
        badgeFailures.push('loginCta must be visible in Public View when LIFF is ready');
      }

      // Case 3: Staff View with viewer name -> shows viewer name, hides loginCta
      resetScheduleState();
      ui.state.liffReady = true;
      context.liff.isLoggedIn = () => true;
      context.liff.getAccessToken = () => 'staff-badge-token';
      fetchImpl = async () => okScheduleResponse(sampleMonth, {
        full: true,
        viewer: 'สมชาย',
        viewMonths: { back: 0, fwd: 0 },
      });
      await ui.loadMonth(sampleMonth);

      if (modeBadge.getAttribute('data-mode') !== 'staff') {
        badgeFailures.push('Staff View must set data-mode="staff"; got=' + modeBadge.getAttribute('data-mode'));
      }
      if (!modeBadgeText.textContent.includes('เจ้าหน้าที่') || !modeBadgeText.textContent.includes('สมชาย')) {
        badgeFailures.push('Staff View badge must include role and viewer name "สมชาย"; got=' + modeBadgeText.textContent);
      }
      if (!modeBadgeDot.classList.contains('hidden')) {
        badgeFailures.push('Staff View must hide enrichment checking dot');
      }
      if (!loginCta.classList.contains('hidden')) {
        badgeFailures.push('loginCta must stay hidden in Staff View');
      }

      // Case 4: Staff View with empty viewer name -> fallback label without trailing separator
      ui.state.cache = {};
      fetchImpl = async () => okScheduleResponse(sampleMonth, {
        full: true,
        viewer: '',
        viewMonths: { back: 0, fwd: 0 },
      });
      await ui.loadMonth(sampleMonth);

      if (modeBadgeText.textContent !== '✓ มุมมองเจ้าหน้าที่') {
        badgeFailures.push('Staff View without viewer must show "✓ มุมมองเจ้าหน้าที่"; got=' + modeBadgeText.textContent);
      }
    } finally {
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      badgeFailures.length === 0,
      'SCHED-UI-16C mode badge & login CTA contract failed: ' +
        badgeFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-16D:
  //
  // Background Staff View enrichment must show a subtle
  // checking indicator on the mode badge without clearing,
  // hiding, or flashing the already-rendered Public View
  // schedule, must avoid flashing loginCta on mid-enrichment
  // month switch, and must cleanly recover on both success
  // and failure.
  // --------------------------------------------------------
  {
    const enrichUiFailures = [];
    const originalLiffId = context.CONFIG.SCHEDULE_LIFF_ID;
    const originalInit = context.liff.init;
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;

    const modeBadge = document.getElementById('modeBadge');
    const modeBadgeText = document.getElementById('modeBadgeText');
    const modeBadgeDot = document.getElementById('modeBadgeDot');
    const loginCta = document.getElementById('loginCta');
    const viewList = document.getElementById('viewList');
    const viewLoading = document.getElementById('viewLoading');
    const viewError = document.getElementById('viewError');

    let resolveLiffInit = null;
    let releaseStaffFetch = null;
    let bootPromise = null;

    context.CONFIG.SCHEDULE_LIFF_ID = 'test-schedule-liff';
    context.liff.init = () =>
      new Promise(resolve => {
        resolveLiffInit = resolve;
      });
    context.liff.isLoggedIn = () => true;
    context.liff.getAccessToken = () => 'staff-enrich-ui-token';

    resetScheduleState();

    fetchImpl = async (url, options) => {
      const body = JSON.parse(options.body);
      const isStaff = Object.prototype.hasOwnProperty.call(body, 'accessToken');

      if (!isStaff) {
        return okScheduleResponse(body.month, {
          viewMonths: { back: 0, fwd: 0 },
          items: [
            {
              date: body.month + '-05',
              time: '09:00',
              title: 'ประชุมทีมประจำสัปดาห์',
              location: 'ห้องประชุม 1',
            },
          ],
        });
      }

      return new Promise(resolve => {
        releaseStaffFetch = () =>
          resolve(okScheduleResponse(body.month, {
            full: true,
            viewer: 'สมหญิง',
            viewMonths: { back: 0, fwd: 0 },
            items: [
              {
                date: body.month + '-05',
                time: '09:00',
                title: 'ประชุมทีมประจำสัปดาห์',
                location: 'ห้องประชุม 1',
                assignees: 'สมหญิง, สมชาย',
              },
            ],
          }));
      });
    };

    try {
      bootPromise = ui.boot();
      await flushAsync();

      if (!viewList.innerHTML.includes('ประชุมทีมประจำสัปดาห์')) {
        enrichUiFailures.push('initial Public View schedule must render before LIFF resolves');
      }

      // Trigger LIFF ready while staff enrichment remains in flight.
      resolveLiffInit();
      await bootPromise;
      await Promise.resolve();
      await Promise.resolve();

      if (modeBadge.getAttribute('data-mode') !== 'checking') {
        enrichUiFailures.push('modeBadge must show data-mode="checking" during background Staff View enrichment; got=' + modeBadge.getAttribute('data-mode'));
      }
      if (modeBadge.getAttribute('aria-busy') !== 'true') {
        enrichUiFailures.push('modeBadge must set aria-busy="true" during background Staff View enrichment');
      }
      if (modeBadgeDot.classList.contains('hidden')) {
        enrichUiFailures.push('checking indicator dot must be visible during background enrichment');
      }
      if (!viewList.innerHTML.includes('ประชุมทีมประจำสัปดาห์') || viewList.classList.contains('hidden')) {
        enrichUiFailures.push('background Staff View enrichment must NOT clear or hide the already-rendered Public View schedule');
      }
      if (!viewLoading.classList.contains('hidden')) {
        enrichUiFailures.push('background Staff View enrichment must NOT flash skeleton loading cards');
      }
      if (!loginCta.classList.contains('hidden')) {
        enrichUiFailures.push('loginCta must stay hidden while background Staff View enrichment is checking');
      }

      // Complete enrichment -> upgrades to Staff View with viewer name.
      if (releaseStaffFetch) {
        releaseStaffFetch();
      }
      await flushAsync();

      if (modeBadge.getAttribute('data-mode') !== 'staff') {
        enrichUiFailures.push('completed enrichment must upgrade modeBadge to data-mode="staff"; got=' + modeBadge.getAttribute('data-mode'));
      }
      if (modeBadge.getAttribute('aria-busy') !== 'false') {
        enrichUiFailures.push('completed enrichment must clear aria-busy');
      }
      if (!modeBadgeDot.classList.contains('hidden')) {
        enrichUiFailures.push('completed enrichment must hide checking indicator dot');
      }
      if (!modeBadgeText.textContent.includes('สมหญิง')) {
        enrichUiFailures.push('completed enrichment must display viewer name "สมหญิง" in badge; got=' + modeBadgeText.textContent);
      }
      if (!viewList.innerHTML.includes('สมหญิง') || !viewList.innerHTML.includes('สมชาย')) {
        enrichUiFailures.push('completed enrichment must render Staff View assignee details');
      }

      // Mid-enrichment month switch while authenticated must not flash loginCta.
      ui.state.full = false;
      ui.state.viewer = '';
      ui.state.cache = {};
      ui.state.month = '2026-12';
      let releaseOldEnrich = null;
      let releaseNextMonth = null;
      fetchImpl = async (url, options) => {
        const body = JSON.parse(options.body);
        return new Promise(resolve => {
          const resolver = () => resolve(okScheduleResponse(body.month, {
            full: true,
            viewer: 'สมหญิง',
            viewMonths: { back: 0, fwd: 0 },
          }));
          if (body.month === '2026-12') releaseOldEnrich = resolver;
          else releaseNextMonth = resolver;
        });
      };

      const oldEnrichPromise = ui.enrichCurrentMonth_();
      await Promise.resolve();

      const nextMonthPromise = ui.loadMonth('2027-01');
      await Promise.resolve();

      if (!loginCta.classList.contains('hidden')) {
        enrichUiFailures.push('switching months mid-enrichment while authenticated must not flash loginCta');
      }

      if (releaseOldEnrich) releaseOldEnrich();
      if (releaseNextMonth) releaseNextMonth();
      await oldEnrichPromise;
      await nextMonthPromise;

      if (modeBadge.getAttribute('data-mode') !== 'staff' || !loginCta.classList.contains('hidden')) {
        enrichUiFailures.push('authenticated month switch must land in Staff View with loginCta hidden');
      }

      // Failure path: enrichment failure preserves Public View schedule & reverts badge cleanly.
      ui.state.full = false;
      ui.state.viewer = '';
      ui.state.cache = {};
      viewList.classList.remove('hidden');
      viewList.innerHTML = '<section>งานสาธารณะเดิม</section>';
      viewError.classList.add('hidden');
      viewLoading.classList.add('hidden');

      fetchImpl = async () => {
        throw new Error('temporary enrichment outage');
      };

      await ui.enrichCurrentMonth_();

      if (modeBadge.getAttribute('data-mode') !== 'public') {
        enrichUiFailures.push('failed enrichment must revert modeBadge to data-mode="public"; got=' + modeBadge.getAttribute('data-mode'));
      }
      if (modeBadge.getAttribute('aria-busy') !== 'false') {
        enrichUiFailures.push('failed enrichment must clear aria-busy');
      }
      if (!modeBadgeDot.classList.contains('hidden')) {
        enrichUiFailures.push('failed enrichment must hide checking indicator dot');
      }
      if (!viewList.innerHTML.includes('งานสาธารณะเดิม') || viewList.classList.contains('hidden')) {
        enrichUiFailures.push('failed enrichment must preserve existing Public View schedule');
      }
      if (!viewError.classList.contains('hidden')) {
        enrichUiFailures.push('failed enrichment must not replace Public View with error screen');
      }
      if (loginCta.classList.contains('hidden')) {
        enrichUiFailures.push('failed enrichment with LIFF ready must reveal loginCta fallback');
      }
    } finally {
      if (resolveLiffInit) resolveLiffInit();
      if (releaseStaffFetch) releaseStaffFetch();
      if (bootPromise && typeof bootPromise.then === 'function') {
        try { await bootPromise; } catch (_) {}
      }
      context.CONFIG.SCHEDULE_LIFF_ID = originalLiffId;
      if (originalInit === undefined) {
        delete context.liff.init;
      } else {
        context.liff.init = originalInit;
      }
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      enrichUiFailures.length === 0,
      'SCHED-UI-16D non-destructive Staff View enrichment failed: ' +
        enrichUiFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-REL-P10A:
  //
  // Initial calendar rendering is public-first.
  //
  // A configured LIFF application may be slow, cold, or
  // temporarily unavailable. The visible public schedule
  // request must therefore start without waiting for
  // liff.init() to resolve.
  //
  // Contract:
  // - boot starts LIFF initialization
  // - while LIFF init is still pending, the first schedule
  //   request has already started
  // - that first visible request is public and therefore
  //   contains no LINE accessToken
  // --------------------------------------------------------
  {
    const publicFirstFailures = [];

    const originalLiffId =
      context.CONFIG.SCHEDULE_LIFF_ID;

    const originalInit =
      context.liff.init;

    const originalIsLoggedIn =
      context.liff.isLoggedIn;

    const originalGetAccessToken =
      context.liff.getAccessToken;

    let resolveLiffInit = null;
    let liffInitCalls = 0;
    const requestBodies = [];

    context.CONFIG.SCHEDULE_LIFF_ID =
      'test-schedule-liff';

    context.liff.init = () => {
      liffInitCalls += 1;

      return new Promise(resolve => {
        resolveLiffInit = resolve;
      });
    };

    // P10A isolates boot ordering only.
    // Do not start authenticated enrichment when this test
    // releases LIFF during cleanup; P10C owns that behavior.
    context.liff.isLoggedIn =
      () => false;

    context.liff.getAccessToken =
      () => '';

    ui.state.liffReady = false;
    ui.state.deadToken = '';
    ui.state.cache = {};
    ui.state.viewMonths = null;
    ui.state.full = false;
    ui.state.viewer = '';
    ui.state.mine = false;

    fetchImpl = async (url, options) => {
      const body =
        JSON.parse(options.body);

      requestBodies.push(body);

      return okScheduleResponse(
        body.month
      );
    };

    let bootPromise = null;

    try {
      bootPromise = ui.boot();

      // Allow boot() and the first fetch microtasks to run,
      // but deliberately keep liff.init() unresolved.
      await Promise.resolve();
      await Promise.resolve();

      await new Promise(resolve => {
        setImmediate(resolve);
      });

      if (liffInitCalls !== 1) {
        publicFirstFailures.push(
          'boot must start LIFF initialization exactly once; calls=' +
            liffInitCalls
        );
      }

      if (requestBodies.length < 1) {
        publicFirstFailures.push(
          'initial public schedule request must start before LIFF init resolves; requests=' +
            requestBodies.length
        );
      } else if (
        Object.prototype.hasOwnProperty.call(
          requestBodies[0],
          'accessToken'
        )
      ) {
        publicFirstFailures.push(
          'first visible schedule request must be public and omit accessToken'
        );
      }
    } finally {
      // Release the old/current boot implementation so this
      // RED contract never leaves a pending promise behind.
      if (resolveLiffInit) {
        resolveLiffInit();
      }

      if (
        bootPromise &&
        typeof bootPromise.then === 'function'
      ) {
        try {
          await bootPromise;
        } catch (_) {
          // The assertions above own this contract.
        }
      }

      context.CONFIG.SCHEDULE_LIFF_ID =
        originalLiffId;

      if (originalInit === undefined) {
        delete context.liff.init;
      } else {
        context.liff.init =
          originalInit;
      }

      context.liff.isLoggedIn =
        originalIsLoggedIn;

      context.liff.getAccessToken =
        originalGetAccessToken;

      ui.state.liffReady = false;
      ui.state.deadToken = '';
      ui.state.cache = {};
      ui.state.viewMonths = null;
      ui.state.full = false;
      ui.state.viewer = '';
      ui.state.mine = false;
    }

    assert(
      publicFirstFailures.length === 0,
      'SCHED-REL-P10A public-first boot contract failed: ' +
        publicFirstFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-REL-P10C:
  //
  // Once the public calendar is already visible, a successful
  // LIFF session should enrich the CURRENT month in background.
  //
  // Contract:
  // - public request/render completes first without accessToken
  // - LIFF readiness does not remove that public rendering
  // - after LIFF becomes ready, current month is fetched again
  //   with the fresh LINE accessToken
  // - successful enrichment upgrades state to full/staff mode
  // --------------------------------------------------------
  {
    const enrichmentFailures = [];

    const originalLiffId =
      context.CONFIG.SCHEDULE_LIFF_ID;

    const originalInit =
      context.liff.init;

    const originalIsLoggedIn =
      context.liff.isLoggedIn;

    const originalGetAccessToken =
      context.liff.getAccessToken;

    let resolveLiffInit = null;
    const requestBodies = [];

    context.CONFIG.SCHEDULE_LIFF_ID =
      'test-schedule-liff';

    context.liff.init = () =>
      new Promise(resolve => {
        resolveLiffInit = resolve;
      });

    context.liff.isLoggedIn =
      () => true;

    context.liff.getAccessToken =
      () => 'staff-enrichment-token';

    ui.state.liffReady = false;
    ui.state.deadToken = '';
    ui.state.cache = {};
    ui.state.viewMonths = null;
    ui.state.full = false;
    ui.state.viewer = '';
    ui.state.mine = false;

    fetchImpl = async (url, options) => {
      const body =
        JSON.parse(options.body);

      requestBodies.push(body);

      const isStaff =
        Object.prototype.hasOwnProperty.call(
          body,
          'accessToken'
        );

      return {
        ok: true,
        status: 200,

        json: async () => ({
          ok: true,
          month: body.month,
          full: isStaff,
          viewer:
            isStaff ? 'Tester' : '',
          viewMonths: {
            // Disable neighbor prefetch so this contract
            // observes only public + staff current-month reads.
            back: 0,
            fwd: 0,
          },
          items: [],
          leaves: [],
        }),
      };
    };

    let bootPromise = null;

    try {
      bootPromise = ui.boot();

      // Let the public request/render finish while LIFF stays
      // deliberately unresolved.
      await Promise.resolve();
      await Promise.resolve();

      await new Promise(resolve => {
        setImmediate(resolve);
      });

      const publicRequests =
        requestBodies.filter(body =>
          !Object.prototype.hasOwnProperty.call(
            body,
            'accessToken'
          )
        );

      if (publicRequests.length !== 1) {
        enrichmentFailures.push(
          'initial visible calendar must make exactly 1 public request before LIFF readiness; publicRequests=' +
            publicRequests.length +
            ', bodies=' +
            JSON.stringify(requestBodies)
        );
      }

      if (ui.state.full !== false) {
        enrichmentFailures.push(
          'calendar must still be public before LIFF readiness'
        );
      }

      const viewError =
        elements.get('viewError');

      if (
        viewError &&
        !viewError.classList.contains(
          'hidden'
        )
      ) {
        enrichmentFailures.push(
          'successful public render must not show the error state before enrichment'
        );
      }

      if (!resolveLiffInit) {
        enrichmentFailures.push(
          'LIFF init must have started in parallel'
        );
      } else {
        resolveLiffInit();

        if (
          bootPromise &&
          typeof bootPromise.then === 'function'
        ) {
          await bootPromise;
        }

        // Support background enrichment that is intentionally
        // not part of the visible public-load promise.
        await Promise.resolve();
        await Promise.resolve();

        await new Promise(resolve => {
          setImmediate(resolve);
        });
      }

      const staffRequests =
        requestBodies.filter(body =>
          body.accessToken ===
            'staff-enrichment-token'
        );

      if (staffRequests.length !== 1) {
        enrichmentFailures.push(
          'LIFF readiness must start exactly 1 staff enrichment request for the current month; staffRequests=' +
            staffRequests.length
        );
      }

      if (
        staffRequests.length === 1 &&
        publicRequests.length === 1 &&
        staffRequests[0].month !==
          publicRequests[0].month
      ) {
        enrichmentFailures.push(
          'staff enrichment must target the same current month as the initial public render'
        );
      }

      if (
        ui.state.full !== true ||
        ui.state.viewer !== 'Tester'
      ) {
        enrichmentFailures.push(
          'successful staff enrichment must upgrade the visible state; full=' +
            String(ui.state.full) +
            ', viewer=' +
            String(ui.state.viewer)
        );
      }
    } finally {
      if (resolveLiffInit) {
        // Safe even when already resolved.
        resolveLiffInit();
      }

      if (
        bootPromise &&
        typeof bootPromise.then === 'function'
      ) {
        try {
          await bootPromise;
        } catch (_) {
          // Assertions above own this contract.
        }
      }

      context.CONFIG.SCHEDULE_LIFF_ID =
        originalLiffId;

      if (originalInit === undefined) {
        delete context.liff.init;
      } else {
        context.liff.init =
          originalInit;
      }

      context.liff.isLoggedIn =
        originalIsLoggedIn;

      context.liff.getAccessToken =
        originalGetAccessToken;

      ui.state.liffReady = false;
      ui.state.deadToken = '';
      ui.state.cache = {};
      ui.state.viewMonths = null;
      ui.state.full = false;
      ui.state.viewer = '';
      ui.state.mine = false;
    }

    assert(
      enrichmentFailures.length === 0,
      'SCHED-REL-P10C staff enrichment contract failed: ' +
        enrichmentFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-REL-P10D:
  //
  // Staff enrichment is asynchronous. A response belonging
  // to an OLD month must never mutate or render the month the
  // user is currently viewing.
  //
  // Scenario:
  //   September staff enrichment starts
  //   -> user moves to October
  //   -> September response arrives late
  //
  // Contract:
  // - the request may complete/cache normally
  // - but stale response must NOT change current full/viewer
  // - current month must remain October
  // --------------------------------------------------------
  {
    const staleFailures = [];

    const originalIsLoggedIn =
      context.liff.isLoggedIn;

    const originalGetAccessToken =
      context.liff.getAccessToken;

    let releaseFetch = null;
    let requestedBody = null;

    context.liff.isLoggedIn =
      () => true;

    context.liff.getAccessToken =
      () => 'stale-race-token';

    ui.state.liffReady = true;
    ui.state.deadToken = '';
    ui.state.cache = {};
    ui.state.viewMonths = {
      back: 0,
      fwd: 0,
    };
    ui.state.month = '2026-09';
    ui.state.full = false;
    ui.state.viewer = '';
    ui.state.mine = false;

    fetchImpl = async (url, options) => {
      requestedBody =
        JSON.parse(options.body);

      return new Promise(resolve => {
        releaseFetch = () => {
          resolve({
            ok: true,
            status: 200,

            json: async () => ({
              ok: true,
              month: '2026-09',
              full: true,
              viewer: 'September Tester',
              viewMonths: {
                back: 0,
                fwd: 0,
              },
              items: [],
              leaves: [],
            }),
          });
        };
      });
    };

    try {
      const pending =
        ui.enrichCurrentMonth_();

      // Allow fetchMonth() to reach the deferred fetch.
      await Promise.resolve();
      await Promise.resolve();

      if (!releaseFetch) {
        staleFailures.push(
          'staff enrichment must start its request before the race is simulated'
        );
      }

      if (
        !requestedBody ||
        requestedBody.month !== '2026-09' ||
        requestedBody.accessToken !==
          'stale-race-token'
      ) {
        staleFailures.push(
          'race setup must start authenticated September enrichment; body=' +
            JSON.stringify(requestedBody)
        );
      }

      // User navigates away while September enrichment is
      // still waiting on the backend.
      ui.state.month = '2026-10';

      // October is currently a public view. The late September
      // response must not promote this visible state to staff.
      ui.state.full = false;
      ui.state.viewer = '';

      if (releaseFetch) {
        releaseFetch();
      }

      await pending;

      if (
        ui.state.month !== '2026-10'
      ) {
        staleFailures.push(
          'late enrichment must never change the current month; month=' +
            String(ui.state.month)
        );
      }

      if (
        ui.state.full !== false ||
        ui.state.viewer !== ''
      ) {
        staleFailures.push(
          'late September enrichment must not mutate October mode state; full=' +
            String(ui.state.full) +
            ', viewer=' +
            String(ui.state.viewer)
        );
      }
    } finally {
      context.liff.isLoggedIn =
        originalIsLoggedIn;

      context.liff.getAccessToken =
        originalGetAccessToken;

      ui.state.liffReady = false;
      ui.state.deadToken = '';
      ui.state.cache = {};
      ui.state.viewMonths = null;
      ui.state.full = false;
      ui.state.viewer = '';
      ui.state.mine = false;
    }

    assert(
      staleFailures.length === 0,
      'SCHED-REL-P10D stale enrichment contract failed: ' +
        staleFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-REL-P10D2:
  //
  // Cache mode must follow the RESPONSE visibility, not the
  // current LIFF state at the instant an async request ends.
  //
  // Otherwise:
  // - a public prefetch started before LIFF readiness can
  //   finish afterward and poison the _full cache
  // - a staff request that temporarily degrades to public
  //   (LINE_UNAVAILABLE, etc.) can be cached as _full and
  //   prevent later staff recovery
  // --------------------------------------------------------
  {
    const cacheRaceFailures = [];

    const originalIsLoggedIn =
      context.liff.isLoggedIn;

    const originalGetAccessToken =
      context.liff.getAccessToken;

    context.liff.isLoggedIn =
      () => true;

    context.liff.getAccessToken =
      () => 'cache-race-token';

    try {
      // ----------------------------------------------------
      // Case 1:
      // Public request starts before LIFF readiness and
      // completes after LIFF becomes ready.
      // It must remain in the _pub cache.
      // ----------------------------------------------------
      {
        ui.state.liffReady = false;
        ui.state.deadToken = '';
        ui.state.cache = {};

        let releaseFetch = null;

        fetchImpl = async () =>
          new Promise(resolve => {
            releaseFetch = () => {
              resolve({
                ok: true,
                status: 200,

                json: async () => ({
                  ok: true,
                  month: '2026-11',
                  full: false,
                  viewMonths: {
                    back: 0,
                    fwd: 0,
                  },
                  items: [],
                  leaves: [],
                }),
              });
            };
          });

        const pending =
          ui.fetchMonth('2026-11');

        await Promise.resolve();
        await Promise.resolve();

        if (!releaseFetch) {
          cacheRaceFailures.push(
            'public cache-race request must start before LIFF state changes'
          );
        }

        // LIFF becomes ready while the public request is in flight.
        ui.state.liffReady = true;

        if (releaseFetch) {
          releaseFetch();
        }

        await pending;

        if (
          !ui.state.cache[
            '2026-11_pub'
          ]
        ) {
          cacheRaceFailures.push(
            'public response crossing LIFF readiness must be stored under _pub'
          );
        }

        if (
          ui.state.cache[
            '2026-11_full'
          ]
        ) {
          cacheRaceFailures.push(
            'public response crossing LIFF readiness must not poison _full cache'
          );
        }
      }

      // ----------------------------------------------------
      // Case 2:
      // Authenticated request temporarily falls back to
      // public data. Because full=false, cache must be _pub
      // so a future staff request can try again.
      // ----------------------------------------------------
      {
        ui.state.liffReady = true;
        ui.state.deadToken = '';
        ui.state.cache = {};

        fetchImpl = async () => ({
          ok: true,
          status: 200,

          json: async () => ({
            ok: true,
            month: '2026-12',
            full: false,
            authCode:
              'LINE_UNAVAILABLE',
            viewMonths: {
              back: 0,
              fwd: 0,
            },
            items: [],
            leaves: [],
          }),
        });

        await ui.fetchMonth(
          '2026-12'
        );

        if (
          !ui.state.cache[
            '2026-12_pub'
          ]
        ) {
          cacheRaceFailures.push(
            'temporary authenticated fallback with full=false must be cached as _pub'
          );
        }

        if (
          ui.state.cache[
            '2026-12_full'
          ]
        ) {
          cacheRaceFailures.push(
            'temporary authenticated fallback must not poison _full cache'
          );
        }

        if (
          ui.state.deadToken !== ''
        ) {
          cacheRaceFailures.push(
            'LINE_UNAVAILABLE must not mark the credential dead'
          );
        }
      }
    } finally {
      context.liff.isLoggedIn =
        originalIsLoggedIn;

      context.liff.getAccessToken =
        originalGetAccessToken;

      ui.state.liffReady = false;
      ui.state.deadToken = '';
      ui.state.cache = {};
      ui.state.viewMonths = null;
      ui.state.full = false;
      ui.state.viewer = '';
      ui.state.mine = false;
    }

    assert(
      cacheRaceFailures.length === 0,
      'SCHED-REL-P10D2 cache-mode race contract failed: ' +
        cacheRaceFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-REL-P03A:
  //
  // Foreground schedule loads are user-facing safe reads.
  // They may retry transient transport failures, bounded at
  // three total attempts.
  //
  // Background/default fetches remain one attempt so silent
  // neighbor prefetch does not amplify an upstream outage.
  // --------------------------------------------------------

  // Foreground read should recover on attempt 3.
  {
    let attempts = 0;
    let result = null;
    let caught = null;

    fetchImpl = async () => {
      attempts += 1;

      if (attempts < 3) {
        throw new Error(
          'temporary offline'
        );
      }

      return okScheduleResponse(
        '2026-10'
      );
    };

    try {
      result =
        await ui.fetchMonth(
          '2026-10',
          {
            retryTransient: true,
          }
        );
    } catch (err) {
      caught = err;
    }

    if (
      caught ||
      attempts !== 3 ||
      !result ||
      result.ok !== true
    ) {
      failures.push(
        'foreground: safe schedule read should recover on attempt 3; attempts=' +
          attempts +
          ', error=' +
          String(
            caught &&
              caught.message
          )
      );
    }
  }

  // Default/background fetch must stay single-attempt.
  {
    let attempts = 0;
    let caught = null;

    fetchImpl = async () => {
      attempts += 1;
      throw new Error(
        'temporary offline'
      );
    };

    try {
      await ui.fetchMonth(
        '2026-11'
      );
    } catch (err) {
      caught = err;
    }

    if (
      !caught ||
      attempts !== 1
    ) {
      failures.push(
        'background: default schedule fetch must make exactly 1 attempt; attempts=' +
          attempts
      );
    }
  }

  // Foreground retry must remain bounded.
  {
    let attempts = 0;
    let caught = null;

    fetchImpl = async () => {
      attempts += 1;
      throw new Error(
        'still offline'
      );
    };

    try {
      await ui.fetchMonth(
        '2026-12',
        {
          retryTransient: true,
        }
      );
    } catch (err) {
      caught = err;
    }

    if (
      !caught ||
      attempts !== 3
    ) {
      failures.push(
        'foreground bounded retry: expected 3 attempts and final error; attempts=' +
          attempts
      );
    }
  }

  assert(
    failures.length === 0,
    'SCHED-REL-P03A transport retry contract failed: ' +
      failures.join('; ')
  );

  // --------------------------------------------------------
  // SCHED-REL-P05:
  //
  // After a foreground load exhausts its bounded retries,
  // the visible "ลองใหม่" action must retry the same month
  // in place. A data-load failure must not reload or replace
  // the whole schedule page.
  // --------------------------------------------------------
  const retryFailures = [];

  const retryButton =
    elements.get('btnRetry');

  if (
    !retryButton ||
    typeof retryButton.listeners.click !== 'function'
  ) {
    retryFailures.push(
      'retry button is not wired to a click handler'
    );
  } else {
    const retryMonth = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Bangkok',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date()).slice(0, 7);
    ui.state.cache = {};

    let fetchAttempts = 0;
    let replaceCalls = 0;
    let reloadCalls = 0;

    // First foreground load: exhaust all three attempts.
    fetchImpl = async () => {
      fetchAttempts += 1;
      throw new Error(
        'temporary schedule outage'
      );
    };

    await ui.loadMonth(
      retryMonth
    );

    if (fetchAttempts !== 3) {
      retryFailures.push(
        'initial foreground failure should exhaust 3 attempts; attempts=' +
          fetchAttempts
      );
    }

    const viewError =
      elements.get('viewError');

    if (
      !viewError ||
      viewError.classList.contains('hidden')
    ) {
      retryFailures.push(
        'exhausted foreground failure must show the error view'
      );
    }

    context.location.replace = () => {
      replaceCalls += 1;
    };

    context.location.reload = () => {
      reloadCalls += 1;
    };

    // Upstream is healthy again.
    fetchAttempts = 0;

    fetchImpl = async () => {
      fetchAttempts += 1;

      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          month: retryMonth,
          full: false,

          // Prevent neighbor-prefetch traffic from affecting
          // this interaction-recovery assertion.
          viewMonths: {
            back: 0,
            fwd: 0,
          },

          items: [],
          leaves: [],
        }),
      };
    };

    const clickResult =
      retryButton.listeners.click();

    if (
      clickResult &&
      typeof clickResult.then === 'function'
    ) {
      await clickResult;
    }

    // Support handlers that start loadMonth() without
    // returning its Promise.
    await Promise.resolve();
    await Promise.resolve();

    await new Promise(resolve => {
      setImmediate(resolve);
    });

    if (fetchAttempts !== 1) {
      retryFailures.push(
        'retry button should fetch the same month once after recovery; attempts=' +
          fetchAttempts
      );
    }

    if (
      replaceCalls !== 0 ||
      reloadCalls !== 0
    ) {
      retryFailures.push(
        'retry button must recover in place; replace=' +
          replaceCalls +
          ', reload=' +
          reloadCalls
      );
    }

    if (
      viewError &&
      !viewError.classList.contains('hidden')
    ) {
      retryFailures.push(
        'successful retry must leave the error view'
      );
    }

    if (
      ui.state.month !== retryMonth
    ) {
      retryFailures.push(
        'retry must preserve the current month; got=' +
          String(ui.state.month)
      );
    }
  }

  assert(
    retryFailures.length === 0,
    'SCHED-REL-P05 interaction recovery contract failed: ' +
      retryFailures.join('; ')
  );

  // --------------------------------------------------------
  // SCHED-REL-P06B:
  //
  // Schedule is public-first. A full:false response does not
  // automatically mean the supplied token is dead.
  //
  // Only UNAUTHORIZED is a dead credential.
  //
  // These must KEEP the current token usable:
  //   LINE_UNAVAILABLE
  //   UNCONFIGURED
  //   UNREGISTERED
  //   UPSTREAM_ERROR
  // --------------------------------------------------------
  const authConsumptionFailures = [];

  const originalIsLoggedIn =
    context.liff.isLoggedIn;

  const originalGetAccessToken =
    context.liff.getAccessToken;

  let activeToken = '';

  context.liff.isLoggedIn =
    () => true;

  context.liff.getAccessToken =
    () => activeToken;

  ui.state.liffReady = true;

  async function probeAuthFallback(
    authCode,
    shouldKillToken,
    month
  ) {
    activeToken =
      'token-' + authCode;

    ui.state.deadToken = '';
    ui.state.cache = {};

    let attempts = 0;

    fetchImpl = async () => {
      attempts += 1;

      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          month,
          full: false,
          authCode,
          viewMonths: {
            back: -1,
            fwd: 6,
          },
          items: [],
          leaves: [],
        }),
      };
    };

    let caught = null;

    try {
      await ui.fetchMonth(month);
    } catch (err) {
      caught = err;
    }

    if (caught) {
      authConsumptionFailures.push(
        authCode +
        ': fetch should degrade to public instead of throwing; error=' +
        String(caught.message)
      );

      return;
    }

    if (attempts !== 1) {
      authConsumptionFailures.push(
        authCode +
        ': auth fallback fetch should use one request; attempts=' +
        attempts
      );
    }

    const killed =
      ui.state.deadToken === activeToken;

    if (killed !== shouldKillToken) {
      authConsumptionFailures.push(
        authCode +
        ': deadToken expected=' +
        shouldKillToken +
        ', actual=' +
        killed
      );
    }

    const tokenAfter =
      ui.currentToken();

    if (
      shouldKillToken &&
      tokenAfter !== ''
    ) {
      authConsumptionFailures.push(
        authCode +
        ': dead token must not be sent again; currentToken=' +
        String(tokenAfter)
      );
    }

    if (
      !shouldKillToken &&
      tokenAfter !== activeToken
    ) {
      authConsumptionFailures.push(
        authCode +
        ': temporary/non-credential fallback must preserve token; currentToken=' +
        String(tokenAfter)
      );
    }
  }

  try {
    await probeAuthFallback(
      'LINE_UNAVAILABLE',
      false,
      '2027-02'
    );

    await probeAuthFallback(
      'UNCONFIGURED',
      false,
      '2027-03'
    );

    await probeAuthFallback(
      'UNREGISTERED',
      false,
      '2027-04'
    );

    await probeAuthFallback(
      'UPSTREAM_ERROR',
      false,
      '2027-05'
    );

    await probeAuthFallback(
      'UNAUTHORIZED',
      true,
      '2027-06'
    );
  } finally {
    context.liff.isLoggedIn =
      originalIsLoggedIn;

    context.liff.getAccessToken =
      originalGetAccessToken;

    ui.state.liffReady = false;
    ui.state.deadToken = '';
    ui.state.cache = {};
  }

  assert(
    authConsumptionFailures.length === 0,
    'SCHED-REL-P06B auth fallback consumption failed: ' +
      authConsumptionFailures.join('; ')
  );

  // --------------------------------------------------------
  // SCHED-UI-17A:
  //
  // Day headers show visual date badge, full Thai weekday/date
  // label, and daily summary counts; entries within a day render
  // deterministically: Timed Tasks (ascending 24h time, tie-broken
  // by Thai title, excluding 00:00 midnight), all-day Scheduled
  // Tasks (by Thai title), one grouped Approved Leaves block,
  // and compact pink birthday banners.
  // --------------------------------------------------------
  {
    const orderFailures = [];
    const sampleMonth = '2027-03';
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;
    context.liff.isLoggedIn = () => true;
    context.liff.getAccessToken = () => 'staff-order-token';

    try {
      resetScheduleState();
      ui.state.liffReady = true;

      fetchImpl = async () => okScheduleResponse(sampleMonth, {
        full: true,
        viewer: 'สมหญิง',
        viewMonths: { back: -12, fwd: 12 },
        items: [
          {
            date: '2027-03-10',
            time: 'ทั้งวัน',
            title: 'อบรมระบบ',
          },
          {
            date: '2027-03-10',
            time: '13:30–15:00',
            title: 'ประชุมบ่าย',
          },
          {
            date: '2027-03-10',
            time: '09:00',
            title: 'ตรวจเยี่ยม ข',
          },
          {
            date: '2027-03-10',
            time: 'ทั้งวัน',
            title: '🎂 วันเกิด มานี ใจดี',
            details: 'สุขสันต์วันเกิด! 🎉',
            isBirthday: true,
          },
          {
            date: '2027-03-10',
            time: '09:00',
            title: 'ตรวจเยี่ยม ก',
          },
          {
            date: '2027-03-10',
            time: '00:00–06:00',
            title: 'เวรดึกกะแรก',
          },
          {
            date: '2027-03-10',
            time: '08:15',
            title: 'รับเวรเช้า',
          },
          {
            date: '2027-03-10',
            time: '00:00',
            title: 'ซ่อมบำรุงระบบ',
          },
          {
            date: '2027-03-10',
            time: '',
            title: 'กิจกรรมชุมชน',
          },
        ],
        leaves: [
          {
            date: '2027-03-10',
            name: 'สมชาย',
            type: 'ลาพักผ่อน',
            range: '10–11 มี.ค. 2570',
            period: '',
          },
          {
            date: '2027-03-10',
            name: 'สมหญิง',
            type: 'ลากิจ',
            range: '',
            period: 'ครึ่งวันเช้า',
          },
        ],
      });

      await ui.loadMonth(sampleMonth);

      const rendered = document.getElementById('viewList').innerHTML;

      if (!rendered.includes('data-date-badge="true"')) {
        orderFailures.push('day header must include visual date badge (data-date-badge="true")');
      }
      if (!rendered.includes('วันพุธ · 10 มี.ค. 2570')) {
        orderFailures.push('day header must include full Thai weekday/date label');
      }
      if (!rendered.includes('8 งาน') || !rendered.includes('2 ลา') || !rendered.includes('1 วันเกิด')) {
        orderFailures.push('day header must display summary counts (8 งาน, 2 ลา, 1 วันเกิด); html=' + rendered.slice(0, 400));
      }

      const leaveGroups = [...rendered.matchAll(/data-entry-type="leaves-group"/g)];
      if (leaveGroups.length !== 1) {
        orderFailures.push('same-day Approved Leaves must group into a single block; found=' + leaveGroups.length);
      }

      const birthdayBanners = [...rendered.matchAll(/data-entry-type="birthday"/g)];
      if (birthdayBanners.length !== 1) {
        orderFailures.push('staff birthday must render as a compact birthday banner; found=' + birthdayBanners.length);
      }

      const expectedSequence = [
        'เวรดึกกะแรก',
        'รับเวรเช้า',
        'ตรวจเยี่ยม ก',
        'ตรวจเยี่ยม ข',
        'ประชุมบ่าย',
        'กิจกรรมชุมชน',
        'ซ่อมบำรุงระบบ',
        'อบรมระบบ',
        'data-entry-type="leaves-group"',
        'สมชาย',
        'สมหญิง',
        'data-entry-type="birthday"',
        '🎂 วันเกิด มานี ใจดี',
      ];

      let lastIndex = -1;
      expectedSequence.forEach(token => {
        const idx = rendered.indexOf(token);
        if (idx === -1) {
          orderFailures.push('missing expected token in day render: ' + token);
        } else if (idx <= lastIndex) {
          orderFailures.push('out-of-order token "' + token + '" (index=' + idx + ', prev=' + lastIndex + ')');
        } else {
          lastIndex = idx;
        }
      });
    } finally {
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      orderFailures.length === 0,
      'SCHED-UI-17A day headers & chronological ordering failed: ' +
        orderFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-17B:
  //
  // In the current month, Today is spotlighted at the top of
  // the list (including an explicit empty-today status card
  // when Today has no entries), and earlier days are collapsed
  // by default behind a toggleable summary bar showing hidden
  // day and entry counts with muted styling when expanded.
  // Non-current months render chronologically without collapsing.
  // --------------------------------------------------------
  {
    const spotlightFailures = [];
    const RealDate = context.Date;
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;
    const fixedMs = RealDate.parse('2026-12-15T03:00:00Z'); // 2026-12-15 10:00 Asia/Bangkok

    class FixedMidMonthDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(fixedMs);
        else super(...args);
      }
      static now() {
        return fixedMs;
      }
    }

    context.Date = FixedMidMonthDate;
    context.liff.isLoggedIn = () => true;
    context.liff.getAccessToken = () => 'staff-spotlight-token';

    try {
      // Case 1: Current month with past days, Today, and upcoming day
      resetScheduleState();
      ui.state.liffReady = true;

      fetchImpl = async () => okScheduleResponse('2026-12', {
        full: true,
        viewer: 'สมหญิง',
        viewMonths: { back: -12, fwd: 12 },
        items: [
          { date: '2026-12-03', time: '09:00', title: 'ประชุมต้นเดือน' },
          { date: '2026-12-10', time: '10:00', title: 'ตรวจเอกสาร' },
          { date: '2026-12-15', time: '09:30', title: 'ประชุมวันนี้' },
          { date: '2026-12-20', time: '14:00', title: 'วางแผนปีหน้า' },
        ],
        leaves: [
          { date: '2026-12-10', name: 'สมชาย', type: 'ลาพักผ่อน', range: '', period: '' },
        ],
      });

      await ui.loadMonth('2026-12');

      const viewList = document.getElementById('viewList');
      let rendered = viewList.innerHTML;

      const todayIdx = rendered.indexOf('id="d-2026-12-15"');
      const pastToggleIdx = rendered.indexOf('data-past-toggle="true"');
      const upcomingIdx = rendered.indexOf('id="d-2026-12-20"');

      if (todayIdx === -1 || !rendered.includes('data-day-section="today"')) {
        spotlightFailures.push('current month must render Today spotlight section (id="d-2026-12-15")');
      }
      if (pastToggleIdx === -1) {
        spotlightFailures.push('current month with earlier days must render past-days toggle bar');
      }
      if (todayIdx !== -1 && upcomingIdx !== -1 && todayIdx > upcomingIdx) {
        spotlightFailures.push('Today spotlight must appear before upcoming days');
      }
      if (todayIdx !== -1 && pastToggleIdx !== -1 && todayIdx > pastToggleIdx) {
        spotlightFailures.push('Today spotlight must appear at the top of the list before the past-days bar');
      }

      const toggleMatch = rendered.match(/<button[^>]*data-past-toggle="true"[^>]*>[\s\S]*?<\/button>/);
      const toggleHtml = toggleMatch ? toggleMatch[0] : '';
      if (!toggleHtml.includes('aria-expanded="false"')) {
        spotlightFailures.push('past-days toggle must default to aria-expanded="false"');
      }
      if (!toggleHtml.includes('2 วัน') || !toggleHtml.includes('3 รายการ')) {
        spotlightFailures.push('past-days toggle must display hidden day and entry counts (2 วัน, 3 รายการ); got=' + toggleHtml);
      }

      const collapsedPanelMatch = rendered.match(/<div[^>]*id="pastDaysPanel"[^>]*>/);
      const collapsedPanelTag = collapsedPanelMatch ? collapsedPanelMatch[0] : '';
      if (!collapsedPanelTag || !collapsedPanelTag.includes('hidden')) {
        spotlightFailures.push('pastDaysPanel must be hidden by default when collapsed');
      }

      // Click past-days toggle to expand
      if (typeof viewList.listeners.click !== 'function') {
        spotlightFailures.push('viewList must attach a click listener for past-days toggling');
      } else {
        const fakePastBtn = {
          dataset: { pastToggle: 'true' },
          closest(selector) {
            return selector === '[data-past-toggle]' ? fakePastBtn : null;
          },
        };
        viewList.listeners.click({ target: fakePastBtn });
        rendered = viewList.innerHTML;

        const expandedToggleMatch = rendered.match(/<button[^>]*data-past-toggle="true"[^>]*>[\s\S]*?<\/button>/);
        const expandedToggleHtml = expandedToggleMatch ? expandedToggleMatch[0] : '';
        if (!expandedToggleHtml.includes('aria-expanded="true"')) {
          spotlightFailures.push('clicking past-days toggle must set aria-expanded="true"');
        }

        const expandedPanelMatch = rendered.match(/<div[^>]*id="pastDaysPanel"[^>]*>/);
        const expandedPanelTag = expandedPanelMatch ? expandedPanelMatch[0] : '';
        if (!expandedPanelTag || /\bhidden\b/.test(expandedPanelTag)) {
          spotlightFailures.push('clicking past-days toggle must reveal pastDaysPanel; tag=' + expandedPanelTag);
        }

        if (!rendered.includes('data-day-section="past"') || !rendered.includes('ประชุมต้นเดือน')) {
          spotlightFailures.push('expanded pastDaysPanel must render past-day sections with muted styling');
        }
        const pastSectionMatch = rendered.match(/<section[^>]*data-day-section="past"[^>]*>/);
        const pastSectionTag = pastSectionMatch ? pastSectionMatch[0] : '';
        if (!pastSectionTag.includes('opacity-')) {
          spotlightFailures.push('expanded past-day section must apply muted visual styling (opacity-*); tag=' + pastSectionTag);
        }

        // Click again to collapse
        viewList.listeners.click({ target: fakePastBtn });
        rendered = viewList.innerHTML;
        const recollapsedMatch = rendered.match(/<div[^>]*id="pastDaysPanel"[^>]*>/);
        if (!recollapsedMatch || !recollapsedMatch[0].includes('hidden')) {
          spotlightFailures.push('clicking past-days toggle a second time must collapse pastDaysPanel');
        }
      }

      // Case 2: Current month when Today has NO entries -> explicit empty-today status card shown
      resetScheduleState();
      ui.state.liffReady = true;
      fetchImpl = async () => okScheduleResponse('2026-12', {
        full: false,
        viewMonths: { back: -1, fwd: 6 },
        items: [
          { date: '2026-12-20', time: '14:00', title: 'วางแผนปีหน้า' },
        ],
      });
      await ui.loadMonth('2026-12');
      rendered = viewList.innerHTML;

      if (!rendered.includes('id="d-2026-12-15"') || !rendered.includes('data-day-section="today"')) {
        spotlightFailures.push('empty Today in current month must still render Today spotlight section');
      }
      if (!rendered.includes('data-empty-today="true"') || !rendered.includes('วันนี้ไม่มีงาน')) {
        spotlightFailures.push('empty Today must display explicit empty-today status card');
      }

      // Case 2b: Current month with ZERO entries in the entire month -> still shows empty Today card
      resetScheduleState();
      fetchImpl = async () => okScheduleResponse('2026-12', {
        full: false,
        viewMonths: { back: -1, fwd: 6 },
        items: [],
      });
      await ui.loadMonth('2026-12');
      rendered = viewList.innerHTML;
      if (!rendered.includes('data-empty-today="true"')) {
        spotlightFailures.push('empty current month must still show explicit empty-today status card');
      }

      // Case 3: Non-current past month -> no Today spotlight, no collapsed past-days drawer
      resetScheduleState();
      fetchImpl = async () => okScheduleResponse('2026-11', {
        full: false,
        viewMonths: { back: -1, fwd: 6 },
        items: [
          { date: '2026-11-05', time: '09:00', title: 'งานพฤศจิกายน 1' },
          { date: '2026-11-20', time: '10:00', title: 'งานพฤศจิกายน 2' },
        ],
      });
      await ui.loadMonth('2026-11');
      rendered = viewList.innerHTML;

      if (rendered.includes('data-day-section="today"') || rendered.includes('data-empty-today="true"')) {
        spotlightFailures.push('non-current month must not render Today spotlight or empty-today card');
      }
      if (rendered.includes('data-past-toggle="true"')) {
        spotlightFailures.push('non-current month must not collapse days behind past-days toggle');
      }
      if (rendered.indexOf('งานพฤศจิกายน 1') === -1 || rendered.indexOf('งานพฤศจิกายน 1') > rendered.indexOf('งานพฤศจิกายน 2')) {
        spotlightFailures.push('non-current month must render days in ascending chronological order');
      }
    } finally {
      context.Date = RealDate;
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      spotlightFailures.length === 0,
      'SCHED-UI-17B Today spotlight & collapsed past days failed: ' +
        spotlightFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-17C:
  //
  // Redesigned Scheduled Task cards render time vs all-day
  // badges, multi-day range pills, location cues, compact
  // assignee chips (highlighting viewer in brand accent and
  // on-leave assignees in amber), prominent Assignee-Leave
  // Conflict banners, and inline expandable accordions
  // (aria-expanded) shown only when details or notes exist.
  // --------------------------------------------------------
  {
    const cardFailures = [];
    const sampleMonth = '2027-04';
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;
    context.liff.isLoggedIn = () => true;
    context.liff.getAccessToken = () => 'staff-card-token';

    try {
      resetScheduleState();
      ui.state.liffReady = true;

      fetchImpl = async () => okScheduleResponse(sampleMonth, {
        full: true,
        viewer: 'สมหญิง',
        viewMonths: { back: -12, fwd: 12 },
        items: [
          {
            date: '2027-04-12',
            time: '09:00–11:30',
            title: 'ประชุมคณะกรรมการจังหวัด',
            range: '12–14 เม.ย. 2570',
            location: 'ห้องประชุมใหญ่',
            assignees: 'สมหญิง, สมชาย, มานี',
            assigneesOnLeave: ['สมชาย'],
            details: 'เตรียมสไลด์สรุปไตรมาส',
            notes: 'นำโน้ตบุ๊กมาด้วย',
          },
          {
            date: '2027-04-12',
            time: '13:00',
            title: 'ตรวจเยี่ยมคลินิก',
            location: 'รพ.สต.บ้านกลาง',
            assignees: 'สมหญิง, สุดา',
            assigneesOnLeave: ['สมหญิง'],
            notes: 'แจ้งหัวหน้าแล้ว',
          },
          {
            date: '2027-04-12',
            time: 'ทั้งวัน',
            title: 'งานเอกสารประจำวัน',
            assignees: 'สมหญิง',
          },
        ],
        leaves: [
          { date: '2027-04-12', name: 'สมชาย', type: 'ลาพักผ่อน', range: '', period: '' },
          { date: '2027-04-12', name: 'สมหญิง', type: 'ลากิจ', range: '', period: 'ครึ่งวันบ่าย' },
        ],
      });

      await ui.loadMonth(sampleMonth);

      const viewList = document.getElementById('viewList');
      let rendered = viewList.innerHTML;

      if (!rendered.includes('data-time-badge="timed"') || !rendered.includes('09:00–11:30')) {
        cardFailures.push('Timed Task must display timed badge with clock time');
      }
      if (!rendered.includes('data-time-badge="all-day"') || !rendered.includes('ทั้งวัน')) {
        cardFailures.push('all-day Scheduled Task must display all-day badge');
      }
      if (!rendered.includes('data-multiday-pill="true"') || !rendered.includes('ต่อเนื่อง · 12–14 เม.ย. 2570')) {
        cardFailures.push('multi-day task must display distinct multi-day pill ("ต่อเนื่อง · ...")');
      }
      const multidayPills = [...rendered.matchAll(/data-multiday-pill="true"/g)];
      if (multidayPills.length !== 1) {
        cardFailures.push('only tasks with range should render multi-day pill; found=' + multidayPills.length);
      }
      if (!rendered.includes('ห้องประชุมใหญ่')) {
        cardFailures.push('task card must render location details');
      }

      // Assignee chips: viewer highlighted in brand accent, on-leave in amber, member neutral
      if (!rendered.includes('data-assignee-chip="self"')) {
        cardFailures.push('viewer assignee chip must be highlighted with data-assignee-chip="self"');
      }
      if (!rendered.includes('data-assignee-chip="on-leave"')) {
        cardFailures.push('on-leave assignee chip must be highlighted with data-assignee-chip="on-leave"');
      }
      if (!rendered.includes('data-assignee-chip="member"')) {
        cardFailures.push('other teammates must render neutral assignee chips');
      }
      if (!rendered.includes('data-assignee-self="true"')) {
        cardFailures.push('viewer assignee chip must carry data-assignee-self="true"');
      }

      // Assignee-Leave Conflict banners (2 tasks have conflicts, 3rd does not)
      const conflictBanners = [...rendered.matchAll(/data-conflict-banner="true"/g)];
      if (conflictBanners.length !== 2) {
        cardFailures.push('expected 2 Assignee-Leave Conflict warning banners; found=' + conflictBanners.length);
      }

      // Inline accordions: only on the 2 cards with details or notes (NOT on the 3rd card)
      const accordionButtons = [
        ...rendered.matchAll(/<button\b[^>]*data-accordion-toggle="([^"]+)"[^>]*>[\s\S]*?<\/button>/g),
      ];
      if (accordionButtons.length !== 2) {
        cardFailures.push('inline accordion must appear only on cards with details or notes (expected 2); found=' + accordionButtons.length);
      } else {
        accordionButtons.forEach((match, idx) => {
          const btnHtml = match[0];
          const key = match[1];
          if (!btnHtml.includes('type="button"')) {
            cardFailures.push('accordion toggle #' + idx + ' must be a native type="button" for keyboard access');
          }
          if (!btnHtml.includes('aria-expanded="false"')) {
            cardFailures.push('accordion toggle #' + idx + ' must start collapsed (aria-expanded="false")');
          }
          if (!btnHtml.includes('aria-controls="acc-panel-' + key + '"')) {
            cardFailures.push('accordion toggle #' + idx + ' must link aria-controls to its panel id');
          }
          if (!btnHtml.includes('min-h-11')) {
            cardFailures.push('accordion toggle #' + idx + ' must meet 44px touch target (min-h-11)');
          }
        });

        const firstKey = accordionButtons[0][1];
        const secondKey = accordionButtons[1][1];
        const firstPanelCollapsed = rendered.match(new RegExp('<div[^>]*data-accordion-panel="' + firstKey + '"[^>]*>'));
        if (!firstPanelCollapsed || !firstPanelCollapsed[0].includes('hidden')) {
          cardFailures.push('details/notes accordion panel must be hidden by default');
        }

        // Track focus restoration on the toggled accordion button
        const focusTarget = document.getElementById('acc-btn-' + firstKey);
        let focusCalls = 0;
        const originalFocus = focusTarget.focus;
        focusTarget.focus = () => { focusCalls += 1; };

        // Toggle first accordion open via delegated click
        const fakeAccBtn = {
          dataset: { accordionToggle: firstKey },
          closest(selector) {
            return selector === '[data-accordion-toggle]' ? fakeAccBtn : null;
          },
        };
        viewList.listeners.click({ target: fakeAccBtn });
        focusTarget.focus = originalFocus;
        rendered = viewList.innerHTML;

        if (focusCalls !== 1) {
          cardFailures.push('toggling accordion must restore keyboard focus to the toggled button');
        }

        const openedBtnMatch = rendered.match(new RegExp('<button\\b[^>]*data-accordion-toggle="' + firstKey + '"[^>]*>'));
        const otherBtnMatch = rendered.match(new RegExp('<button\\b[^>]*data-accordion-toggle="' + secondKey + '"[^>]*>'));
        const openedPanelMatch = rendered.match(new RegExp('<div[^>]*data-accordion-panel="' + firstKey + '"[^>]*>'));
        if (!openedBtnMatch || !openedBtnMatch[0].includes('aria-expanded="true"')) {
          cardFailures.push('clicking accordion toggle must set aria-expanded="true"');
        }
        if (!otherBtnMatch || !otherBtnMatch[0].includes('aria-expanded="false"')) {
          cardFailures.push('opening one accordion must leave sibling accordions collapsed');
        }
        if (!openedPanelMatch || /\bhidden\b/.test(openedPanelMatch[0])) {
          cardFailures.push('opening accordion must reveal its details/notes panel');
        }
        if (!rendered.includes('เตรียมสไลด์สรุปไตรมาส') || !rendered.includes('นำโน้ตบุ๊กมาด้วย')) {
          cardFailures.push('expanded accordion panel must contain both details and notes');
        }

        // Toggle first accordion closed again
        viewList.listeners.click({ target: fakeAccBtn });
        rendered = viewList.innerHTML;
        const closedBtnMatch = rendered.match(new RegExp('<button\\b[^>]*data-accordion-toggle="' + firstKey + '"[^>]*>'));
        const closedPanelMatch = rendered.match(new RegExp('<div[^>]*data-accordion-panel="' + firstKey + '"[^>]*>'));
        if (!closedBtnMatch || !closedBtnMatch[0].includes('aria-expanded="false"')) {
          cardFailures.push('clicking open accordion toggle again must reset aria-expanded="false"');
        }
        if (!closedPanelMatch || !closedPanelMatch[0].includes('hidden')) {
          cardFailures.push('closing accordion must hide its panel again');
        }
      }
    } finally {
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      cardFailures.length === 0,
      'SCHED-UI-17C task cards, assignee chips, conflict banner & accordion failed: ' +
        cardFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-17D:
  //
  // Public View redaction: Approved Leaves, staff birthdays,
  // assignee chips, Assignee-Leave Conflicts, and details/notes
  // accordions must never render in Public View.
  // --------------------------------------------------------
  {
    const publicFailures = [];
    const sampleMonth = '2027-04';
    resetScheduleState();

    fetchImpl = async () => okScheduleResponse(sampleMonth, {
      full: false,
      viewMonths: { back: -1, fwd: 6 },
      items: [
        {
          date: '2027-04-15',
          time: '10:00',
          title: 'กิจกรรมสาธารณะ',
          range: '15–16 เม.ย. 2570',
          location: 'ลานอเนกประสงค์',
          assignees: 'สมชาย, สมหญิง',
          assigneesOnLeave: ['สมชาย'],
          details: 'ข้อมูลภายในลับ',
          notes: 'หมายเหตุภายในลับ',
        },
        {
          date: '2027-04-15',
          time: 'ทั้งวัน',
          title: '🎂 วันเกิด สมชาย ใจดี',
          details: 'สุขสันต์วันเกิด! 🎉',
          isBirthday: true,
        },
      ],
      leaves: [
        {
          date: '2027-04-15',
          name: 'สมชาย',
          type: 'ลาพักผ่อน',
          range: '',
          period: '',
        },
      ],
    });

    await ui.loadMonth(sampleMonth);

    const rendered = document.getElementById('viewList').innerHTML;

    if (!rendered.includes('กิจกรรมสาธารณะ') || !rendered.includes('10:00') || !rendered.includes('ต่อเนื่อง · 15–16 เม.ย. 2570') || !rendered.includes('ลานอเนกประสงค์')) {
      publicFailures.push('Public View must render public task fields (time, title, multi-day range, location)');
    }
    if (!rendered.includes('1 งาน')) {
      publicFailures.push('Public View day header must count only public tasks (1 งาน)');
    }

    const forbiddenInPublic = [
      'data-entry-type="leaves-group"',
      'data-entry-type="birthday"',
      'data-assignee-list="true"',
      'data-conflict-banner="true"',
      'data-accordion-toggle=',
      'สมชาย',
      'สมหญิง',
      'ลาพักผ่อน',
      'ข้อมูลภายในลับ',
      'หมายเหตุภายในลับ',
      'วันเกิด',
    ];
    forbiddenInPublic.forEach(token => {
      if (rendered.includes(token)) {
        publicFailures.push('Public View must redact internal staff token: ' + token);
      }
    });

    resetScheduleState();

    assert(
      publicFailures.length === 0,
      'SCHED-UI-17D Public View redaction failed: ' +
        publicFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-18A:
  //
  // Mini-calendar starts collapsed on mobile behind a
  // month-summary toggle bar (aria-expanded) showing monthly
  // task/leave totals while staying expanded on desktop
  // (lg:block), toggles open/closed with focus return, and
  // renders an explicit color legend (green for Scheduled Task;
  // amber for Approved Leave shown only in Staff View).
  // --------------------------------------------------------
  {
    const miniCalFailures = [];
    const sampleMonth = '2027-05';
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;

    try {
      // Case 1: Public View -> collapsed on mobile, task-only summary & task-only legend
      resetScheduleState();
      context.liff.isLoggedIn = () => false;
      context.liff.getAccessToken = () => '';

      fetchImpl = async () => okScheduleResponse(sampleMonth, {
        full: false,
        viewMonths: { back: -1, fwd: 6 },
        items: [
          { date: '2027-05-04', time: '09:00', title: 'ประชุมทีม' },
          { date: '2027-05-12', time: 'ทั้งวัน', title: 'อบรมประจำเดือน' },
          { date: '2027-05-12', time: 'ทั้งวัน', title: '🎂 วันเกิด สมชาย', isBirthday: true },
        ],
        leaves: [
          { date: '2027-05-04', name: 'สมชาย', type: 'ลาพักผ่อน', range: '', period: '' },
        ],
      });

      await ui.loadMonth(sampleMonth);

      const miniCal = document.getElementById('miniCal');
      let calHtml = miniCal.innerHTML;

      const toggleMatch = calHtml.match(/<button[^>]*data-mini-cal-toggle="true"[^>]*>[\s\S]*?<\/button>/);
      const toggleHtml = toggleMatch ? toggleMatch[0] : '';
      if (!toggleHtml) {
        miniCalFailures.push('mini-calendar must render a month-summary toggle button (data-mini-cal-toggle="true")');
      } else {
        if (!toggleHtml.includes('aria-expanded="false"')) {
          miniCalFailures.push('mini-calendar toggle must start collapsed on mobile (aria-expanded="false")');
        }
        if (!toggleHtml.includes('aria-controls="miniCalPanel"')) {
          miniCalFailures.push('mini-calendar toggle must link aria-controls="miniCalPanel"');
        }
        if (!toggleHtml.includes('min-h-11')) {
          miniCalFailures.push('mini-calendar toggle must meet 44px touch target (min-h-11)');
        }
        if (!toggleHtml.includes('2 งาน')) {
          miniCalFailures.push('Public View month-summary toggle must show task count (2 งาน); got=' + toggleHtml);
        }
        if (toggleHtml.includes('ลา')) {
          miniCalFailures.push('Public View month-summary toggle must not mention leave counts');
        }
      }

      const panelCollapsedMatch = calHtml.match(/<div[^>]*id="miniCalPanel"[^>]*>/);
      const panelCollapsedTag = panelCollapsedMatch ? panelCollapsedMatch[0] : '';
      if (!panelCollapsedTag || !/\bhidden\b/.test(panelCollapsedTag) || !panelCollapsedTag.includes('lg:block')) {
        miniCalFailures.push('miniCalPanel must start hidden on mobile and expanded on desktop (hidden lg:block); tag=' + panelCollapsedTag);
      }

      if (!calHtml.includes('data-mini-cal-legend="true"') || !calHtml.includes('data-legend-item="task"')) {
        miniCalFailures.push('mini-calendar must render a color legend with Scheduled Task entry');
      }
      if (calHtml.includes('data-legend-item="leave"') || calHtml.includes('bg-amber-500')) {
        miniCalFailures.push('Public View mini-calendar must not show Approved Leave legend item or amber leave dots');
      }

      // Expand & collapse toggle with keyboard focus return
      if (typeof miniCal.listeners.click !== 'function') {
        miniCalFailures.push('miniCal must attach a click listener for toggle interaction');
      } else {
        const toggleFocusEl = document.getElementById('btnMiniCalToggle');
        let toggleFocusCalls = 0;
        const originalFocus = toggleFocusEl.focus;
        toggleFocusEl.focus = () => { toggleFocusCalls += 1; };

        const fakeToggleBtn = {
          dataset: { miniCalToggle: 'true' },
          closest(selector) {
            return selector === '[data-mini-cal-toggle]' ? fakeToggleBtn : null;
          },
        };
        miniCal.listeners.click({ target: fakeToggleBtn });
        toggleFocusEl.focus = originalFocus;
        calHtml = miniCal.innerHTML;

        if (toggleFocusCalls !== 1) {
          miniCalFailures.push('toggling mini-calendar must restore focus to btnMiniCalToggle');
        }
        const expandedToggleMatch = calHtml.match(/<button[^>]*data-mini-cal-toggle="true"[^>]*>[\s\S]*?<\/button>/);
        if (!expandedToggleMatch || !expandedToggleMatch[0].includes('aria-expanded="true"')) {
          miniCalFailures.push('clicking mini-calendar toggle must set aria-expanded="true"');
        }
        const expandedPanelMatch = calHtml.match(/<div[^>]*id="miniCalPanel"[^>]*>/);
        if (!expandedPanelMatch || /\bhidden\b/.test(expandedPanelMatch[0])) {
          miniCalFailures.push('clicking mini-calendar toggle must reveal miniCalPanel on mobile; tag=' + (expandedPanelMatch && expandedPanelMatch[0]));
        }

        // Collapse again
        miniCal.listeners.click({ target: fakeToggleBtn });
        calHtml = miniCal.innerHTML;
        const recollapsedPanelMatch = calHtml.match(/<div[^>]*id="miniCalPanel"[^>]*>/);
        if (!recollapsedPanelMatch || !/\bhidden\b/.test(recollapsedPanelMatch[0])) {
          miniCalFailures.push('clicking mini-calendar toggle again must collapse miniCalPanel');
        }
      }

      // Case 2: Staff View -> shows both task and leave totals, green & amber legend items
      resetScheduleState();
      ui.state.liffReady = true;
      context.liff.isLoggedIn = () => true;
      context.liff.getAccessToken = () => 'staff-minical-token';

      fetchImpl = async () => okScheduleResponse(sampleMonth, {
        full: true,
        viewer: 'สมหญิง',
        viewMonths: { back: -12, fwd: 12 },
        items: [
          { date: '2027-05-04', time: '09:00', title: 'ประชุมทีม' },
          { date: '2027-05-12', time: 'ทั้งวัน', title: 'อบรมประจำเดือน' },
          { date: '2027-05-20', time: 'ทั้งวัน', title: '🎂 วันเกิด สมชาย', isBirthday: true },
        ],
        leaves: [
          { date: '2027-05-04', name: 'สมชาย', type: 'ลาพักผ่อน', range: '', period: '' },
          { date: '2027-05-18', name: 'สมหญิง', type: 'ลากิจ', range: '', period: 'ครึ่งวันเช้า' },
        ],
      });

      await ui.loadMonth(sampleMonth);
      calHtml = miniCal.innerHTML;

      const staffToggleMatch = calHtml.match(/<button[^>]*data-mini-cal-toggle="true"[^>]*>[\s\S]*?<\/button>/);
      const staffToggleHtml = staffToggleMatch ? staffToggleMatch[0] : '';
      if (!staffToggleHtml.includes('2 งาน') || !staffToggleHtml.includes('2 ลา')) {
        miniCalFailures.push('Staff View month-summary toggle must show both task and leave totals (2 งาน, 2 ลา); got=' + staffToggleHtml);
      }
      if (!calHtml.includes('data-legend-item="task"') || !calHtml.includes('data-legend-item="leave"')) {
        miniCalFailures.push('Staff View mini-calendar legend must show both Scheduled Task (green) and Approved Leave (amber) items');
      }
      if (!calHtml.includes('bg-amber-500')) {
        miniCalFailures.push('Staff View mini-calendar must render amber dot indicator for Approved Leaves');
      }
      const bdayOnlyBtnMatch = calHtml.match(/<button[^>]*data-select-date="2027-05-20"[^>]*>[\s\S]*?<\/button>/);
      if (!bdayOnlyBtnMatch || !bdayOnlyBtnMatch[0].includes('h-1.5')) {
        miniCalFailures.push('birthday-only date cell must preserve fixed dot-row spacer height (h-1.5); got=' + (bdayOnlyBtnMatch && bdayOnlyBtnMatch[0]));
      }
    } finally {
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      miniCalFailures.length === 0,
      'SCHED-UI-18A collapsible mini-calendar & color legend failed: ' +
        miniCalFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-18B:
  //
  // Tapping a date with entries highlights it in the
  // mini-calendar, filters the list to that single day with a
  // one-tap "view whole month" reset, immediately displays
  // past-day entries without manually expanding the past-days
  // drawer, supports tapping again to clear, handles empty
  // filtered single-day states gracefully, and clears on
  // month switch.
  // --------------------------------------------------------
  {
    const selectFailures = [];
    const RealDate = context.Date;
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;

    context.Date = createFixedDateClass(RealDate, '2026-12-15T03:00:00Z'); // 2026-12-15 10:00 Asia/Bangkok
    context.liff.isLoggedIn = () => true;
    context.liff.getAccessToken = () => 'staff-select-token';

    const makeFakeClearBtn = () => {
      const btn = {
        dataset: { clearSelectedDate: 'true' },
        closest(selector) {
          return selector === '[data-clear-selected-date]' ? btn : null;
        },
      };
      return btn;
    };

    try {
      resetScheduleState();
      ui.state.liffReady = true;

      fetchImpl = async (url, options) => {
        const body = JSON.parse(options.body);
        if (body.month === '2026-12') {
          return okScheduleResponse('2026-12', {
            full: true,
            viewer: 'สมหญิง',
            viewMonths: { back: -12, fwd: 12 },
            items: [
              { date: '2026-12-03', time: '09:00', title: 'ประชุมต้นเดือน', assignees: 'สมชาย' },
              { date: '2026-12-10', time: '10:00', title: 'ตรวจเอกสาร', assignees: 'สมชาย' },
              { date: '2026-12-15', time: '09:30', title: 'ประชุมวันนี้', assignees: 'สมหญิง' },
              { date: '2026-12-20', time: '14:00', title: 'วางแผนปีหน้า', assignees: 'สมชาย' },
            ],
            leaves: [
              { date: '2026-12-10', name: 'สมชาย', type: 'ลาพักผ่อน', range: '', period: '' },
            ],
          });
        }
        return okScheduleResponse(body.month, {
          full: true,
          viewer: 'สมหญิง',
          viewMonths: { back: -12, fwd: 12 },
          items: [
            { date: body.month + '-05', time: '09:00', title: 'งานเดือนถัดไป', assignees: 'สมหญิง' },
          ],
        });
      };

      await ui.loadMonth('2026-12');

      const miniCal = document.getElementById('miniCal');
      const viewList = document.getElementById('viewList');

      if (!miniCal.innerHTML.includes('data-select-date="2026-12-20"')) {
        selectFailures.push('mini-calendar date buttons must use data-select-date="YYYY-MM-DD"');
      }
      if (viewList.innerHTML.includes('data-selected-day-bar="true"')) {
        selectFailures.push('full month view must not show selected-day reset bar when no date is selected');
      }

      // 1. Tap upcoming date 2026-12-20 -> highlights in miniCal & filters list to single day
      const focusTarget20 = document.getElementById('cal-day-2026-12-20');
      let focusCalls20 = 0;
      const origFocus20 = focusTarget20.focus;
      focusTarget20.focus = () => { focusCalls20 += 1; };
      miniCal.listeners.click({ target: makeFakeDateBtn('2026-12-20') });
      focusTarget20.focus = origFocus20;

      if (focusCalls20 !== 1) {
        selectFailures.push('selecting a date in mini-calendar must restore focus to the selected date button');
      }
      const btn20Match = miniCal.innerHTML.match(/<button[^>]*data-select-date="2026-12-20"[^>]*>/);
      if (!btn20Match || !btn20Match[0].includes('aria-pressed="true"') || !btn20Match[0].includes('data-selected-date="true"')) {
        selectFailures.push('selected date button must be highlighted with aria-pressed="true" and data-selected-date="true"; tag=' + (btn20Match && btn20Match[0]));
      }
      if (!viewList.innerHTML.includes('data-selected-day-bar="true"') || !viewList.innerHTML.includes('data-clear-selected-date="true"')) {
        selectFailures.push('single-day filter must render a selected-day bar with one-tap "view whole month" control');
      }
      if (!viewList.innerHTML.includes('วางแผนปีหน้า')) {
        selectFailures.push('single-day filter must display entries for the selected date (2026-12-20)');
      }
      if (viewList.innerHTML.includes('ประชุมวันนี้') || viewList.innerHTML.includes('ประชุมต้นเดือน') || viewList.innerHTML.includes('data-past-toggle="true"')) {
        selectFailures.push('single-day filter must exclude other days and the past-days drawer');
      }

      // 2. Tap past date 2026-12-10 while showPastDays is false -> auto-reveals immediately
      miniCal.listeners.click({ target: makeFakeDateBtn('2026-12-10') });

      const btn10Match = miniCal.innerHTML.match(/<button[^>]*data-select-date="2026-12-10"[^>]*>/);
      const btn20After = miniCal.innerHTML.match(/<button[^>]*data-select-date="2026-12-20"[^>]*>/);
      if (!btn10Match || !btn10Match[0].includes('aria-pressed="true"')) {
        selectFailures.push('tapping past date 2026-12-10 must highlight it in mini-calendar');
      }
      if (!btn20After || !btn20After[0].includes('aria-pressed="false"')) {
        selectFailures.push('selecting a new date must clear highlight from the previously selected date');
      }
      if (!viewList.innerHTML.includes('ตรวจเอกสาร') || !viewList.innerHTML.includes('สมชาย')) {
        selectFailures.push('tapping past date 2026-12-10 must immediately display its task and leave entries');
      }
      if (viewList.innerHTML.includes('id="pastDaysPanel"') || viewList.innerHTML.includes('data-past-toggle="true"')) {
        selectFailures.push('past date single-day view must display directly without requiring past-days drawer expansion');
      }

      // 3. One-tap "view whole month" reset clears filter, restores focus & returns to full month (past days still collapsed)
      const monthFocusEl = document.getElementById('btnMonth');
      let clearFocusCalls = 0;
      const origMonthFocus = monthFocusEl.focus;
      monthFocusEl.focus = () => { clearFocusCalls += 1; };
      viewList.listeners.click({ target: makeFakeClearBtn() });
      monthFocusEl.focus = origMonthFocus;

      if (clearFocusCalls !== 1) {
        selectFailures.push('clearing selected date must restore keyboard focus to btnMonth');
      }

      if (miniCal.innerHTML.includes('data-selected-date="true"') || miniCal.innerHTML.includes('aria-pressed="true"')) {
        selectFailures.push('one-tap full-month reset must clear selected date highlight in mini-calendar');
      }
      if (viewList.innerHTML.includes('data-selected-day-bar="true"')) {
        selectFailures.push('one-tap full-month reset must remove selected-day bar');
      }
      if (!viewList.innerHTML.includes('ประชุมวันนี้') || !viewList.innerHTML.includes('วางแผนปีหน้า')) {
        selectFailures.push('one-tap full-month reset must restore Today spotlight and upcoming days');
      }
      const pastToggleAfterReset = viewList.innerHTML.match(/<button[^>]*data-past-toggle="true"[^>]*>/);
      if (!pastToggleAfterReset || !pastToggleAfterReset[0].includes('aria-expanded="false"')) {
        selectFailures.push('returning to full month after inspecting a past date must keep past-days drawer collapsed');
      }

      // 4. Tapping the same selected date a second time toggles selection off
      miniCal.listeners.click({ target: makeFakeDateBtn('2026-12-20') });
      miniCal.listeners.click({ target: makeFakeDateBtn('2026-12-20') });
      if (viewList.innerHTML.includes('data-selected-day-bar="true"') || !viewList.innerHTML.includes('ประชุมวันนี้')) {
        selectFailures.push('tapping the already-selected date must toggle off single-day filter');
      }

      // 5. Filtering with "งานของฉัน" chip while a date with no viewer tasks is selected keeps reset control visible
      miniCal.listeners.click({ target: makeFakeDateBtn('2026-12-20') });
      document.getElementById('filterChips').listeners.click({ target: makeFakeFilterChip('mine') });
      if (!viewList.innerHTML.includes('data-clear-selected-date="true"') || !viewList.innerHTML.includes('ไม่มี')) {
        selectFailures.push('empty single-day filtered view must show an empty message and keep the "view whole month" reset control');
      }
      document.getElementById('filterChips').listeners.click({ target: makeFakeFilterChip('all') });

      // 6. Switching months clears selectedDate
      await ui.loadMonth('2027-01');
      if (ui.state.selectedDate !== '' || viewList.innerHTML.includes('data-selected-day-bar="true"')) {
        selectFailures.push('switching months must clear single-day selection');
      }
    } finally {
      context.Date = RealDate;
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      selectFailures.length === 0,
      'SCHED-UI-18B single-day selection & past-day reveal failed: ' +
        selectFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-18C:
  //
  // A contextual "Today" shortcut button (#btnToday) appears
  // only when viewing a non-current month or a non-today
  // selected date, stays hidden in the current month when no
  // non-today date is selected, and returns to the current
  // month with single-day selection cleared in one tap.
  // --------------------------------------------------------
  {
    const todayFailures = [];
    const RealDate = context.Date;
    const originalMatchMedia = context.window.matchMedia;

    context.Date = createFixedDateClass(RealDate, '2026-12-15T03:00:00Z'); // 2026-12-15 10:00 Asia/Bangkok

    try {
      const btnTodayTagMatch = html.match(/<button[^>]*id="btnToday"[^>]*>/);
      if (!btnTodayTagMatch) {
        todayFailures.push('markup must include contextual Today shortcut button (id="btnToday")');
      } else {
        if (!btnTodayTagMatch[0].includes('type="button"')) {
          todayFailures.push('btnToday must declare type="button"');
        }
        if (!btnTodayTagMatch[0].includes('hidden')) {
          todayFailures.push('btnToday must start hidden by default in HTML');
        }
      }

      resetScheduleState();
      let fetchCount = 0;

      fetchImpl = async (url, options) => {
        fetchCount += 1;
        const body = JSON.parse(options.body);
        if (body.month === '2026-12') {
          return okScheduleResponse('2026-12', {
            viewMonths: { back: -1, fwd: 6 },
            items: [
              { date: '2026-12-10', time: '10:00', title: 'งานที่ผ่านมา' },
              { date: '2026-12-15', time: '09:30', title: 'ประชุมวันนี้' },
              { date: '2026-12-22', time: '14:00', title: 'งานปลายเดือน' },
            ],
          });
        }
        return okScheduleResponse(body.month, {
          viewMonths: { back: -1, fwd: 6 },
          items: [
            { date: body.month + '-08', time: '09:00', title: 'งานเดือนอื่น' },
          ],
        });
      };

      await ui.loadMonth('2026-12');
      await flushAsync();

      const btnToday = document.getElementById('btnToday');
      const miniCal = document.getElementById('miniCal');
      const viewList = document.getElementById('viewList');

      // 1. Current month, no date selected -> hidden
      if (!btnToday.classList.contains('hidden')) {
        todayFailures.push('btnToday must be hidden when viewing current month with no date selected');
      }

      // 2. Current month, Today (2026-12-15) selected -> stays hidden
      miniCal.listeners.click({ target: makeFakeDateBtn('2026-12-15') });
      if (!btnToday.classList.contains('hidden')) {
        todayFailures.push('btnToday must remain hidden when Today itself is selected in the current month');
      }

      // 3. Current month, non-today date (2026-12-10) selected -> visible
      miniCal.listeners.click({ target: makeFakeDateBtn('2026-12-10') });
      if (btnToday.classList.contains('hidden')) {
        todayFailures.push('btnToday must appear when a non-today date is selected in the current month');
      }

      // Clicking btnToday in current month clears selection without extra fetch & hides btnToday
      if (typeof btnToday.listeners.click !== 'function') {
        todayFailures.push('btnToday must attach a click listener');
      } else {
        const countBefore = fetchCount;
        await btnToday.listeners.click();
        if (fetchCount !== countBefore) {
          todayFailures.push('clicking btnToday in the current month should clear selection from cached data without refetching');
        }
        if (ui.state.selectedDate !== '') {
          todayFailures.push('clicking btnToday must clear single-day selection');
        }
        if (!btnToday.classList.contains('hidden')) {
          todayFailures.push('btnToday must hide after returning to full current-month view');
        }
        if (!viewList.innerHTML.includes('ประชุมวันนี้') || viewList.innerHTML.includes('data-selected-day-bar="true"')) {
          todayFailures.push('clicking btnToday must restore Today spotlight and clear selected-day bar');
        }
      }

      // 4. Non-current month (2027-01) -> visible, even with a date selected in that month
      await ui.loadMonth('2027-01');
      if (btnToday.classList.contains('hidden')) {
        todayFailures.push('btnToday must appear when viewing a non-current month (2027-01)');
      }

      miniCal.listeners.click({ target: makeFakeDateBtn('2027-01-08') });
      if (btnToday.classList.contains('hidden')) {
        todayFailures.push('btnToday must stay visible when a date is selected in a non-current month');
      }

      // Clicking btnToday from non-current month returns to 2026-12, scrolls to Today (respecting reduced motion), and restores focus
      if (typeof btnToday.listeners.click === 'function') {
        const todaySectionEl = document.getElementById('d-2026-12-15');
        const monthBtnEl = document.getElementById('btnMonth');
        const scrollCalls = [];
        let todayFocusCalls = 0;
        const origScroll = todaySectionEl.scrollIntoView;
        const origMonthFocus = monthBtnEl.focus;
        todaySectionEl.scrollIntoView = opts => { scrollCalls.push(opts); };
        monthBtnEl.focus = () => { todayFocusCalls += 1; };
        context.window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' });

        await btnToday.listeners.click();
        todaySectionEl.scrollIntoView = origScroll;
        monthBtnEl.focus = origMonthFocus;

        if (ui.state.month !== '2026-12') {
          todayFailures.push('clicking btnToday from another month must navigate back to current month (2026-12); got=' + ui.state.month);
        }
        if (ui.state.selectedDate !== '') {
          todayFailures.push('clicking btnToday from another month must clear single-day selection');
        }
        if (!btnToday.classList.contains('hidden')) {
          todayFailures.push('btnToday must hide once back on the current month');
        }
        if (!viewList.innerHTML.includes('ประชุมวันนี้') || viewList.innerHTML.includes('งานเดือนอื่น')) {
          todayFailures.push('clicking btnToday from another month must render current month Today schedule');
        }
        if (scrollCalls.length !== 1 || scrollCalls[0].behavior !== 'auto') {
          todayFailures.push('clicking btnToday from another month must scroll to Today section honoring prefers-reduced-motion; calls=' + JSON.stringify(scrollCalls));
        }
        if (todayFocusCalls !== 1) {
          todayFailures.push('clicking btnToday must restore keyboard focus to btnMonth after btnToday hides');
        }
      }
    } finally {
      if (originalMatchMedia === undefined) delete context.window.matchMedia;
      else context.window.matchMedia = originalMatchMedia;
      context.Date = RealDate;
      resetScheduleState();
    }

    assert(
      todayFailures.length === 0,
      'SCHED-UI-18C contextual Today shortcut failed: ' +
        todayFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-19A:
  //
  // Category filter chips render in Staff View (ทั้งหมด, เฉพาะงาน,
  // เฉพาะผู้ลา, งานของฉัน) with live monthly counts, hide
  // staff-only chips (เฉพาะผู้ลา, งานของฉัน) in Public View,
  // filter without extra API calls, and preserve งานของฉัน
  // matching semantics (viewer's tasks, "ทุกคน" tasks, and
  // viewer's own Approved Leaves).
  // --------------------------------------------------------
  {
    const chipFailures = [];
    const sampleMonth = '2027-06';
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;

    try {
      // Case 1: Staff View -> all 4 chips visible with live monthly counts
      resetScheduleState();
      ui.state.liffReady = true;
      context.liff.isLoggedIn = () => true;
      context.liff.getAccessToken = () => 'staff-chip-token';

      let fetchCount = 0;
      fetchImpl = async () => {
        fetchCount += 1;
        return okScheduleResponse(sampleMonth, {
          full: true,
          viewer: 'สมหญิง',
          viewMonths: { back: -12, fwd: 12 },
          items: [
            { date: '2027-06-05', time: '09:00', title: 'ประชุมของฉัน', assignees: 'สมหญิง, สมชาย' },
            { date: '2027-06-08', time: '10:00', title: 'กิจกรรมรวมสำนักงาน', assignees: 'ทุกคน' },
            { date: '2027-06-12', time: '14:00', title: 'ตรวจงานสมชาย', assignees: 'สมชาย' },
            { date: '2027-06-15', time: 'ทั้งวัน', title: '🎂 วันเกิด สมชาย', isBirthday: true },
          ],
          leaves: [
            { date: '2027-06-05', name: 'สมหญิง', type: 'ลากิจ', range: '', period: 'ครึ่งวันเช้า' },
            { date: '2027-06-12', name: 'สมชาย', type: 'ลาพักผ่อน', range: '', period: '' },
          ],
        });
      };

      await ui.loadMonth(sampleMonth);

      const filterChips = document.getElementById('filterChips');
      const viewList = document.getElementById('viewList');
      const chipHtml = filterChips.innerHTML;

      // Verify all 4 chips exist in Staff View with expected monthly counts:
      // all = 3 tasks + 2 leaves + 1 birthday = 6; tasks = 3; leaves = 2; mine = 2 tasks (สมหญิง + ทุกคน) + 1 leave (สมหญิง) = 3
      const expectedChips = [
        { key: 'all', label: 'ทั้งหมด', count: '6', pressed: 'true' },
        { key: 'tasks', label: 'เฉพาะงาน', count: '3', pressed: 'false' },
        { key: 'leaves', label: 'เฉพาะผู้ลา', count: '2', pressed: 'false' },
        { key: 'mine', label: 'งานของฉัน', count: '3', pressed: 'false' },
      ];
      expectedChips.forEach(spec => {
        const match = chipHtml.match(new RegExp('<button[^>]*data-filter-chip="' + spec.key + '"[^>]*>[\\s\\S]*?<\\/button>'));
        if (!match) {
          chipFailures.push('Staff View missing chip data-filter-chip="' + spec.key + '"');
        } else {
          if (!match[0].includes(spec.label)) {
            chipFailures.push('chip ' + spec.key + ' missing Thai label "' + spec.label + '"');
          }
          if (!match[0].includes('>' + spec.count + '<')) {
            chipFailures.push('chip ' + spec.key + ' expected live monthly count ' + spec.count + '; got=' + match[0]);
          }
          if (!match[0].includes('aria-pressed="' + spec.pressed + '"')) {
            chipFailures.push('chip ' + spec.key + ' expected aria-pressed="' + spec.pressed + '"');
          }
          if (!match[0].includes('min-h-11')) {
            chipFailures.push('chip ' + spec.key + ' must meet 44px touch target (min-h-11)');
          }
        }
      });

      if (typeof filterChips.listeners.click !== 'function') {
        chipFailures.push('filterChips must attach a click listener');
      } else {
        const fetchesAfterLoad = fetchCount;

        // Click เฉพาะงาน -> shows only Scheduled Tasks (no leaves, no birthdays)
        filterChips.listeners.click({ target: makeFakeFilterChip('tasks') });
        if (fetchCount !== fetchesAfterLoad) {
          chipFailures.push('clicking category chip must filter from cached data without API requests');
        }
        let listHtml = viewList.innerHTML;
        if (!listHtml.includes('ประชุมของฉัน') || !listHtml.includes('ตรวจงานสมชาย')) {
          chipFailures.push('tasks chip must keep Scheduled Tasks visible');
        }
        if (listHtml.includes('data-entry-type="leaves-group"') || listHtml.includes('data-entry-type="birthday"')) {
          chipFailures.push('tasks chip must exclude Approved Leaves and staff birthdays');
        }

        // Click เฉพาะผู้ลา -> shows only Approved Leaves
        filterChips.listeners.click({ target: makeFakeFilterChip('leaves') });
        listHtml = viewList.innerHTML;
        if (!listHtml.includes('data-entry-type="leaves-group"') || !listHtml.includes('ลากิจ') || !listHtml.includes('ลาพักผ่อน')) {
          chipFailures.push('leaves chip must show Approved Leaves');
        }
        if (listHtml.includes('data-entry-type="task"') || listHtml.includes('data-entry-type="birthday"')) {
          chipFailures.push('leaves chip must exclude Scheduled Tasks and staff birthdays');
        }

        // Click งานของฉัน -> viewer's tasks + "ทุกคน" tasks + viewer's own Approved Leaves only
        filterChips.listeners.click({ target: makeFakeFilterChip('mine') });
        listHtml = viewList.innerHTML;
        if (!listHtml.includes('ประชุมของฉัน') || !listHtml.includes('กิจกรรมรวมสำนักงาน')) {
          chipFailures.push('mine chip must include viewer tasks and "ทุกคน" tasks');
        }
        if (listHtml.includes('ตรวจงานสมชาย')) {
          chipFailures.push('mine chip must exclude tasks assigned only to other staff');
        }
        if (!listHtml.includes('ลากิจ') || listHtml.includes('ลาพักผ่อน')) {
          chipFailures.push('mine chip must include only the viewer\'s own Approved Leaves');
        }
        if (listHtml.includes('data-entry-type="birthday"')) {
          chipFailures.push('mine chip must exclude staff birthdays');
        }

        // Click ทั้งหมด -> restores all entries
        filterChips.listeners.click({ target: makeFakeFilterChip('all') });
        listHtml = viewList.innerHTML;
        if (!listHtml.includes('ตรวจงานสมชาย') || !listHtml.includes('ลาพักผ่อน') || !listHtml.includes('data-entry-type="birthday"')) {
          chipFailures.push('all chip must restore all tasks, leaves, and birthdays');
        }
      }

      // Case 2: Public View -> hides staff-only chips (เฉพาะผู้ลา, งานของฉัน) automatically
      resetScheduleState();
      context.liff.isLoggedIn = () => false;
      context.liff.getAccessToken = () => '';

      fetchImpl = async () => okScheduleResponse(sampleMonth, {
        full: false,
        viewMonths: { back: -1, fwd: 6 },
        items: [
          { date: '2027-06-05', time: '09:00', title: 'กิจกรรมสาธารณะ 1' },
          { date: '2027-06-08', time: '10:00', title: 'กิจกรรมสาธารณะ 2' },
          { date: '2027-06-15', time: 'ทั้งวัน', title: '🎂 วันเกิด สมชาย', isBirthday: true },
        ],
        leaves: [
          { date: '2027-06-05', name: 'สมหญิง', type: 'ลากิจ', range: '', period: '' },
        ],
      });

      await ui.loadMonth(sampleMonth);
      const pubChipHtml = filterChips.innerHTML;

      if (!pubChipHtml.includes('data-filter-chip="all"') || !pubChipHtml.includes('data-filter-chip="tasks"')) {
        chipFailures.push('Public View must render ทั้งหมด and เฉพาะงาน chips');
      }
      if (pubChipHtml.includes('data-filter-chip="leaves"') || pubChipHtml.includes('เฉพาะผู้ลา')) {
        chipFailures.push('Public View must automatically hide เฉพาะผู้ลา chip');
      }
      if (pubChipHtml.includes('data-filter-chip="mine"') || pubChipHtml.includes('งานของฉัน')) {
        chipFailures.push('Public View must automatically hide งานของฉัน chip');
      }
      const pubAllMatch = pubChipHtml.match(/<button[^>]*data-filter-chip="all"[^>]*>[\s\S]*?<\/button>/);
      if (!pubAllMatch || !pubAllMatch[0].includes('>2<')) {
        chipFailures.push('Public View ทั้งหมด chip must count only public Scheduled Tasks (2); got=' + (pubAllMatch && pubAllMatch[0]));
      }
    } finally {
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      chipFailures.length === 0,
      'SCHED-UI-19A category filter chips failed: ' +
        chipFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-19B:
  //
  // Client-side in-month search filters cached month entries
  // immediately without issuing API requests:
  // - Public View matches only task title and location (never
  //   leaks internal staff assignees/details/notes/leaves).
  // - Staff View matches task title, location, assignees,
  //   details, notes, and Approved Leaves.
  // - Active search in the current month auto-reveals matching
  //   past-day entries without permanently expanding past days.
  // - Active category chip without search keeps past days
  //   collapsed while updating the hidden matching count.
  // --------------------------------------------------------
  {
    const searchFailures = [];
    const RealDate = context.Date;
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;
    context.Date = createFixedDateClass(RealDate, '2026-12-15T03:00:00Z'); // 2026-12-15 10:00 Asia/Bangkok

    try {
      // Verify search input and clear button markup (btnClearSearch must not combine hidden + inline-flex)
      const searchInputMatch = html.match(/<input[^>]*id="searchInput"[^>]*>/);
      if (!searchInputMatch) {
        searchFailures.push('markup must include in-month search input (id="searchInput")');
      }
      const clearSearchMatch = html.match(/<button[^>]*id="btnClearSearch"[^>]*>/);
      if (!clearSearchMatch || !clearSearchMatch[0].includes('hidden') || clearSearchMatch[0].includes('inline-flex')) {
        searchFailures.push('btnClearSearch must start hidden without conflicting inline-flex utility');
      }

      // Case 1: Staff View search across title, location, assignees, details, notes, leaves + past-day auto-reveal
      resetScheduleState();
      ui.state.liffReady = true;
      context.liff.isLoggedIn = () => true;
      context.liff.getAccessToken = () => 'staff-search-token';

      let fetchCount = 0;
      fetchImpl = async () => {
        fetchCount += 1;
        return okScheduleResponse('2026-12', {
          full: true,
          viewer: 'สมหญิง',
          viewMonths: { back: -12, fwd: 12 },
          items: [
            {
              date: '2026-12-05',
              time: '09:00',
              title: 'ประชุมงบประมาณ',
              location: 'ห้องประชุมชั้น 2',
              assignees: 'สมชาย',
              details: 'เตรียมเอกสารงบไตรมาส',
              notes: 'นำแฟลชไดรฟ์มาด้วย',
            },
            {
              date: '2026-12-10',
              time: '13:30',
              title: 'ตรวจเยี่ยมพื้นที่',
              location: 'รพ.สต.บ้านกลาง',
              assignees: 'สมหญิง',
            },
            {
              date: '2026-12-15',
              time: '10:00',
              title: 'ประชุมประจำสัปดาห์',
              location: 'ห้องประชุม 1',
              assignees: 'สมหญิง, มานี',
            },
            {
              date: '2026-12-22',
              time: '14:00',
              title: 'อบรมความปลอดภัย',
              location: 'อาคารอเนกประสงค์',
              assignees: 'มานี',
              details: 'อบรมดับเพลิงประจำปี',
              notes: 'แต่งกายสุภาพ',
            },
          ],
          leaves: [
            { date: '2026-12-08', name: 'วิชัย', type: 'ลาพักผ่อน', range: '', period: '' },
            { date: '2026-12-10', name: 'สมชาย', type: 'ลาป่วย', range: '', period: 'ครึ่งวันเช้า' },
            { date: '2026-12-22', name: 'สมหญิง', type: 'ลากิจ', range: '', period: '' },
          ],
        });
      };

      await ui.loadMonth('2026-12');

      const searchInput = document.getElementById('searchInput');
      const filterChips = document.getElementById('filterChips');
      const viewList = document.getElementById('viewList');
      const fetchesAfterLoad = fetchCount;

      if (typeof searchInput.listeners.input !== 'function') {
        searchFailures.push('searchInput must attach an input event listener for immediate client-side filtering');
      } else {
        const typeQuery = q => {
          searchInput.value = q;
          searchInput.listeners.input({ target: searchInput });
        };

        // 1a. Search matching a past-day task's notes -> auto-reveals past day without hidden pastDaysPanel & zero extra fetches
        const btnClearSearch = document.getElementById('btnClearSearch');
        if (!btnClearSearch.classList.contains('hidden') || btnClearSearch.classList.contains('inline-flex')) {
          searchFailures.push('btnClearSearch must be hidden (and without inline-flex) when search query is empty');
        }
        typeQuery('แฟลชไดรฟ์');
        if (btnClearSearch.classList.contains('hidden') || !btnClearSearch.classList.contains('inline-flex')) {
          searchFailures.push('btnClearSearch must swap hidden -> inline-flex when search query is non-empty');
        }
        if (fetchCount !== fetchesAfterLoad) {
          searchFailures.push('in-month search must not issue extra API requests');
        }
        let rendered = viewList.innerHTML;
        if (!rendered.includes('ประชุมงบประมาณ')) {
          searchFailures.push('Staff View search must match task notes (แฟลชไดรฟ์ -> ประชุมงบประมาณ)');
        }
        if (rendered.includes('id="pastDaysPanel"') || rendered.includes('data-past-toggle="true"')) {
          searchFailures.push('active search query in current month must auto-reveal matching past days without collapsing behind pastDaysPanel');
        }
        if (rendered.includes('อบรมความปลอดภัย') || rendered.includes('ประชุมประจำสัปดาห์')) {
          searchFailures.push('search must exclude non-matching tasks');
        }

        // 1b. Search matching task details
        typeQuery('ดับเพลิง');
        rendered = viewList.innerHTML;
        if (!rendered.includes('อบรมความปลอดภัย') || rendered.includes('ประชุมงบประมาณ')) {
          searchFailures.push('Staff View search must match task details');
        }

        // 1c. Search matching assignee
        typeQuery('มานี');
        rendered = viewList.innerHTML;
        if (!rendered.includes('ประชุมประจำสัปดาห์') || !rendered.includes('อบรมความปลอดภัย') || rendered.includes('ตรวจเยี่ยมพื้นที่')) {
          searchFailures.push('Staff View search must match assignees');
        }

        // 1d. Search matching Approved Leave name/type (past day auto-revealed)
        typeQuery('วิชัย');
        rendered = viewList.innerHTML;
        if (!rendered.includes('วิชัย') || !rendered.includes('ลาพักผ่อน')) {
          searchFailures.push('Staff View search must match Approved Leaves (วิชัย)');
        }
        if (rendered.includes('id="pastDaysPanel"')) {
          searchFailures.push('search matching past-day Approved Leave must auto-reveal past day');
        }

        // 1e. Clearing search restores collapsed past-days drawer (state.showPastDays stayed false)
        typeQuery('');
        rendered = viewList.innerHTML;
        const pastToggleRestored = rendered.match(/<button[^>]*data-past-toggle="true"[^>]*>[\s\S]*?<\/button>/);
        if (!pastToggleRestored || !pastToggleRestored[0].includes('aria-expanded="false"')) {
          searchFailures.push('clearing search must restore collapsed past-days toggle (aria-expanded="false")');
        }

        // 1f. Active category chip WITHOUT search keeps past days collapsed and updates hidden matching count
        // Leaves in past days: 2026-12-08 (วิชัย) and 2026-12-10 (สมชาย) => 2 วัน · 2 รายการ
        filterChips.listeners.click({ target: makeFakeFilterChip('leaves') });
        rendered = viewList.innerHTML;
        const leavePastToggle = rendered.match(/<button[^>]*data-past-toggle="true"[^>]*>[\s\S]*?<\/button>/);
        const leavePastPanel = rendered.match(/<div[^>]*id="pastDaysPanel"[^>]*>/);
        if (!leavePastToggle || !leavePastToggle[0].includes('aria-expanded="false"')) {
          searchFailures.push('category chip without search must keep past days collapsed (aria-expanded="false")');
        } else if (!leavePastToggle[0].includes('2 วัน') || !leavePastToggle[0].includes('2 รายการ')) {
          searchFailures.push('past-days toggle under เฉพาะผู้ลา must display hidden matching count (2 วัน · 2 รายการ); got=' + leavePastToggle[0]);
        }
        if (!leavePastPanel || !leavePastPanel[0].includes('hidden')) {
          searchFailures.push('pastDaysPanel must stay hidden when only a category chip is active');
        }
        // 1g. Expanding past-days drawer hides the collapsed-past-days hint
        const fakePastToggle = {
          dataset: { pastToggle: 'true' },
          closest(selector) {
            return selector === '[data-past-toggle]' ? fakePastToggle : null;
          },
        };
        viewList.listeners.click({ target: fakePastToggle });
        if (viewList.innerHTML.includes('data-past-days-hint="true"')) {
          searchFailures.push('expanding past-days drawer must hide the collapsed-past-days hint');
        }
        // Restore collapsed state
        viewList.listeners.click({ target: fakePastToggle });
      }

      // Case 2: Public View search -> matches title & location ONLY, never internal staff fields
      resetScheduleState();
      context.liff.isLoggedIn = () => false;
      context.liff.getAccessToken = () => '';

      fetchImpl = async () => okScheduleResponse('2026-12', {
        full: false,
        viewMonths: { back: -1, fwd: 6 },
        items: [
          {
            date: '2026-12-15',
            time: '09:00',
            title: 'กิจกรรมสาธารณะ',
            location: 'ลานอเนกประสงค์',
            assignees: 'ลับเฉพาะเจ้าหน้าที่',
            details: 'รายละเอียดภายในลับ',
            notes: 'หมายเหตุภายในลับ',
          },
        ],
        leaves: [
          { date: '2026-12-15', name: 'วิชัย', type: 'ลาพักผ่อน', range: '', period: '' },
        ],
      });

      await ui.loadMonth('2026-12');
      if (typeof searchInput.listeners.input === 'function') {
        // Public location matches
        searchInput.value = 'ลานอเนกประสงค์';
        searchInput.listeners.input({ target: searchInput });
        if (!viewList.innerHTML.includes('กิจกรรมสาธารณะ')) {
          searchFailures.push('Public View search must match task location');
        }
        // Internal staff fields must NOT match in Public View
        ['ลับเฉพาะเจ้าหน้าที่', 'รายละเอียดภายในลับ', 'หมายเหตุภายในลับ', 'วิชัย'].forEach(secret => {
          searchInput.value = secret;
          searchInput.listeners.input({ target: searchInput });
          if (viewList.innerHTML.includes('กิจกรรมสาธารณะ') || viewList.innerHTML.includes('data-entry-type=') || !viewList.innerHTML.includes('data-empty-filter="true"')) {
            searchFailures.push('Public View search must not match redacted internal field: ' + secret);
          }
        });
      }
    } finally {
      context.Date = RealDate;
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      searchFailures.length === 0,
      'SCHED-UI-19B in-month search & past-day auto-reveal failed: ' +
        searchFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-19C:
  //
  // Selected date, category chip, and search query combine
  // via logical AND; an active-filter summary bar with one-tap
  // "ล้างตัวกรอง" reset appears whenever any filter is active;
  // and zero-match results show a dedicated empty state with
  // a reset action that restores the unfiltered month from cache.
  // --------------------------------------------------------
  {
    const andFailures = [];
    const RealDate = context.Date;
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;
    context.Date = createFixedDateClass(RealDate, '2026-12-15T03:00:00Z'); // 2026-12-15 10:00 Asia/Bangkok

    const makeFakeClearAllBtn = () => {
      const btn = {
        dataset: { clearFilters: 'true' },
        closest(selector) {
          return selector === '[data-clear-filters]' ? btn : null;
        },
      };
      return btn;
    };

    try {
      resetScheduleState();
      ui.state.liffReady = true;
      context.liff.isLoggedIn = () => true;
      context.liff.getAccessToken = () => 'staff-and-token';

      let fetchCount = 0;
      fetchImpl = async () => {
        fetchCount += 1;
        return okScheduleResponse('2026-12', {
          full: true,
          viewer: 'สมหญิง',
          viewMonths: { back: -12, fwd: 12 },
          items: [
            { date: '2026-12-15', time: '09:00', title: 'ประชุมทีมงาน', assignees: 'สมหญิง, สมชาย' },
            { date: '2026-12-15', time: '13:00', title: 'ตรวจเอกสาร', assignees: 'สมชาย' },
            { date: '2026-12-20', time: '10:00', title: 'ประชุมทีมงาน (นอกสถานที่)', assignees: 'สมชาย' },
          ],
          leaves: [
            { date: '2026-12-15', name: 'สมชาย', type: 'ลาพักผ่อน', range: '', period: '' },
            { date: '2026-12-20', name: 'สมหญิง', type: 'ลากิจ', range: '', period: '' },
          ],
        });
      };

      await ui.loadMonth('2026-12');
      const fetchesAfterLoad = fetchCount;
      const viewList = document.getElementById('viewList');
      const miniCal = document.getElementById('miniCal');
      const filterChips = document.getElementById('filterChips');
      const searchInput = document.getElementById('searchInput');

      // 1. Unfiltered -> no active-filter bar, no zero-match filter empty state
      if (viewList.innerHTML.includes('data-active-filter-bar="true"') || viewList.innerHTML.includes('data-empty-filter="true"')) {
        andFailures.push('unfiltered view must not render active-filter summary bar or zero-match filter empty state');
      }

      // 2. Category (เฉพาะงาน) AND Search (สมชาย) -> includes both tasks with สมชาย, excludes สมชาย's leave
      filterChips.listeners.click({ target: makeFakeFilterChip('tasks') });
      searchInput.value = 'สมชาย';
      searchInput.listeners.input({ target: searchInput });

      let rendered = viewList.innerHTML;
      if (!rendered.includes('data-active-filter-bar="true"') || !rendered.includes('ล้างตัวกรอง') || !rendered.includes('data-clear-filters="true"')) {
        andFailures.push('active category + search must render active-filter summary bar with ล้างตัวกรอง reset');
      }
      if (!rendered.includes('เฉพาะงาน') || !rendered.includes('สมชาย')) {
        andFailures.push('active-filter summary bar must reflect active category and search query');
      }
      if (!rendered.includes('ประชุมทีมงาน') || !rendered.includes('ตรวจเอกสาร') || rendered.includes('data-entry-type="leaves-group"')) {
        andFailures.push('tasks AND search must match tasks only and exclude leaves');
      }

      // 3. Add Selected Date (2026-12-15) + switch category to งานของฉัน + keep search "ประชุม"
      // Logical AND of all 3: 2026-12-15 AND mine AND "ประชุม" => only "ประชุมทีมงาน" (1 entry)
      miniCal.listeners.click({ target: makeFakeDateBtn('2026-12-15') });
      filterChips.listeners.click({ target: makeFakeFilterChip('mine') });
      searchInput.value = 'ประชุม';
      searchInput.listeners.input({ target: searchInput });

      rendered = viewList.innerHTML;
      if (!rendered.includes('data-active-filter-bar="true"') || !rendered.includes('data-selected-day-bar="true"')) {
        andFailures.push('triple AND filter must display active-filter summary bar including selected date');
      }
      if (!rendered.includes('ประชุมทีมงาน') || rendered.includes('ตรวจเอกสาร') || rendered.includes('นอกสถานที่') || rendered.includes('ลากิจ')) {
        andFailures.push('triple AND filter (date + mine + search) must isolate only matching entry (ประชุมทีมงาน)');
      }

      // 4. Change search so logical AND yields 0 matches -> dedicated zero-match empty state with ล้างตัวกรอง reset
      searchInput.value = 'ไม่มีงานนี้แน่นอน';
      searchInput.listeners.input({ target: searchInput });
      rendered = viewList.innerHTML;

      const emptyMatch = rendered.match(/<div[^>]*data-empty-filter="true"[^>]*>[\s\S]*?<\/div>/);
      if (!emptyMatch) {
        andFailures.push('zero-match filter combination must render dedicated empty state (data-empty-filter="true")');
      } else if (!emptyMatch[0].includes('ล้างตัวกรอง') || !emptyMatch[0].includes('data-clear-filters="true"')) {
        andFailures.push('zero-match empty state must include a one-tap ล้างตัวกรอง reset button');
      }

      // 5. Clicking one-tap ล้างตัวกรอง clears date, category, and search with zero extra fetches & restores focus
      const chipAllEl = document.getElementById('chip-all');
      let chipAllFocusCalls = 0;
      const origChipAllFocus = chipAllEl.focus;
      chipAllEl.focus = () => { chipAllFocusCalls += 1; };

      viewList.listeners.click({ target: makeFakeClearAllBtn() });
      chipAllEl.focus = origChipAllFocus;

      if (fetchCount !== fetchesAfterLoad) {
        andFailures.push('clearing filters must re-render from cached data without API requests');
      }
      if (ui.state.selectedDate !== '' || ui.state.category !== 'all' || ui.state.query !== '' || searchInput.value !== '') {
        andFailures.push('one-tap ล้างตัวกรอง must clear selectedDate, category, and search query');
      }
      if (chipAllFocusCalls !== 1) {
        andFailures.push('one-tap ล้างตัวกรอง must restore keyboard focus to chip-all');
      }
      rendered = viewList.innerHTML;
      if (rendered.includes('data-active-filter-bar="true"') || rendered.includes('data-empty-filter="true"')) {
        andFailures.push('after clearing filters, active-filter bar and zero-match empty state must disappear');
      }
      if (!rendered.includes('ประชุมทีมงาน') || !rendered.includes('นอกสถานที่') || !rendered.includes('ลากิจ')) {
        andFailures.push('after clearing filters, all month entries must be restored');
      }

      // 6. Zero-match in current month WITHOUT selectedDate also shows dedicated zero-match empty state (not empty-today)
      searchInput.value = 'ไม่มีรายการตรงกัน';
      searchInput.listeners.input({ target: searchInput });
      rendered = viewList.innerHTML;
      if (!rendered.includes('data-active-filter-bar="true"') || !rendered.includes('data-empty-filter="true"')) {
        andFailures.push('zero-match search across current month must show active-filter bar and dedicated zero-match empty state');
      }
      if (rendered.includes('data-empty-today="true"')) {
        andFailures.push('zero-match search must show dedicated filter empty state instead of empty-today card');
      }
    } finally {
      context.Date = RealDate;
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      andFailures.length === 0,
      'SCHED-UI-19C unified AND filter bar & zero-match empty state failed: ' +
        andFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-19D:
  //
  // Switching months clears selectedDate and search query
  // while preserving the active category chip; if Staff View
  // degrades to Public View, staff-only chips (เฉพาะผู้ลา,
  // งานของฉัน) reset to ทั้งหมด and hide, while เฉพาะงาน
  // persists across degradation.
  // --------------------------------------------------------
  {
    const persistFailures = [];
    const originalIsLoggedIn = context.liff.isLoggedIn;
    const originalGetAccessToken = context.liff.getAccessToken;

    try {
      // 1. Authenticated month switch preserves เฉพาะผู้ลา while clearing selectedDate & search query
      resetScheduleState();
      ui.state.liffReady = true;
      context.liff.isLoggedIn = () => true;
      context.liff.getAccessToken = () => 'staff-persist-token';

      let degradeNextMonth = false;
      fetchImpl = async (url, options) => {
        const body = JSON.parse(options.body);
        if (degradeNextMonth) {
          return okScheduleResponse(body.month, {
            full: false,
            authCode: 'UNAUTHORIZED',
            viewMonths: { back: -1, fwd: 6 },
            items: [
              { date: body.month + '-06', time: '09:00', title: 'งานสาธารณะเดือนที่สาม' },
            ],
            leaves: [],
          });
        }
        return okScheduleResponse(body.month, {
          full: true,
          viewer: 'สมหญิง',
          viewMonths: { back: -12, fwd: 12 },
          items: [
            { date: body.month + '-05', time: '09:00', title: 'งานประจำเดือน ' + body.month, assignees: 'สมหญิง' },
          ],
          leaves: [
            { date: body.month + '-05', name: 'สมชาย', type: 'ลาพักผ่อน', range: '', period: '' },
          ],
        });
      };

      await ui.loadMonth('2027-07');
      const miniCal = document.getElementById('miniCal');
      const filterChips = document.getElementById('filterChips');
      const searchInput = document.getElementById('searchInput');
      const viewList = document.getElementById('viewList');

      miniCal.listeners.click({ target: makeFakeDateBtn('2027-07-05') });
      filterChips.listeners.click({ target: makeFakeFilterChip('leaves') });
      searchInput.value = 'สมชาย';
      searchInput.listeners.input({ target: searchInput });

      // Navigate to next month (2027-08) while still authenticated
      await ui.loadMonth('2027-08');

      if (ui.state.selectedDate !== '') {
        persistFailures.push('switching months must clear selectedDate');
      }
      if (ui.state.query !== '' || searchInput.value !== '') {
        persistFailures.push('switching months must clear search query and searchInput value');
      }
      if (ui.state.category !== 'leaves') {
        persistFailures.push('switching months while authenticated must preserve active category chip (leaves); got=' + ui.state.category);
      }
      if (!viewList.innerHTML.includes('ลาพักผ่อน') || viewList.innerHTML.includes('งานประจำเดือน 2027-08')) {
        persistFailures.push('preserved leaves chip must filter the newly loaded month immediately');
      }

      // 2. Auth degrades to Public View on month switch while staff-only chip (leaves) is active -> resets to all & hides staff chips
      degradeNextMonth = true;
      await ui.loadMonth('2027-09');

      if (ui.state.full !== false) {
        persistFailures.push('auth degradation must switch state.full to false');
      }
      if (ui.state.category !== 'all') {
        persistFailures.push('auth degradation to Public View must reset staff-only chip (leaves) to all; got=' + ui.state.category);
      }
      if (filterChips.innerHTML.includes('data-filter-chip="leaves"') || filterChips.innerHTML.includes('data-filter-chip="mine"')) {
        persistFailures.push('auth degradation to Public View must hide staff-only chips');
      }
      if (!viewList.innerHTML.includes('งานสาธารณะเดือนที่สาม')) {
        persistFailures.push('after resetting leaves chip on auth degradation, Public View must render public Scheduled Tasks');
      }

      // 3. Same degradation check when งานของฉัน (mine) is active -> resets to all; when เฉพาะงาน (tasks) is active -> preserved
      resetScheduleState();
      ui.state.liffReady = true;
      context.liff.isLoggedIn = () => true;
      context.liff.getAccessToken = () => 'staff-persist-token-2';
      degradeNextMonth = false;

      await ui.loadMonth('2027-07');
      filterChips.listeners.click({ target: makeFakeFilterChip('mine') });
      degradeNextMonth = true;
      await ui.loadMonth('2027-08');

      if (ui.state.category !== 'all') {
        persistFailures.push('auth degradation to Public View must reset staff-only chip (mine) to all; got=' + ui.state.category);
      }

      // Now verify เฉพาะงาน (tasks) persists across auth degradation
      resetScheduleState();
      ui.state.liffReady = true;
      context.liff.isLoggedIn = () => true;
      context.liff.getAccessToken = () => 'staff-persist-token-3';
      degradeNextMonth = false;

      await ui.loadMonth('2027-07');
      filterChips.listeners.click({ target: makeFakeFilterChip('tasks') });
      degradeNextMonth = true;
      await ui.loadMonth('2027-08');

      if (ui.state.category !== 'tasks') {
        persistFailures.push('non-staff chip (tasks) must persist even if Staff View degrades to Public View; got=' + ui.state.category);
      }

      // 4. Filter controls hide during error state and reappear after recovery
      fetchImpl = async () => {
        throw new Error('temporary failure');
      };
      await ui.loadMonth('2027-09');
      if (!document.getElementById('filterControls').classList.contains('hidden')) {
        persistFailures.push('filterControls must hide during error state so stale counts are not interactive');
      }
      fetchImpl = async () => okScheduleResponse('2027-09', {
        full: false,
        viewMonths: { back: -1, fwd: 6 },
        items: [{ date: '2027-09-05', time: '09:00', title: 'ฟื้นตัวหลังผิดพลาด' }],
      });
      await ui.loadMonth('2027-09');
      if (document.getElementById('filterControls').classList.contains('hidden')) {
        persistFailures.push('filterControls must reappear after recovering from error state');
      }
    } finally {
      context.liff.isLoggedIn = originalIsLoggedIn;
      context.liff.getAccessToken = originalGetAccessToken;
      resetScheduleState();
    }

    assert(
      persistFailures.length === 0,
      'SCHED-UI-19D month-switch persistence & auth degradation reset failed: ' +
        persistFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-19E:
  //
  // Horizontal swipe-to-change-month still works on normal
  // schedule surfaces, but touch gestures originating inside
  // horizontally scrollable controls (filter chip strip with
  // data-swipe-guard, search inputs, or overflow-x scrollable
  // ancestors) never trigger month navigation.
  // --------------------------------------------------------
  {
    const swipeFailures = [];
    const RealDate = context.Date;
    const originalGetComputedStyle = context.window.getComputedStyle;
    context.Date = createFixedDateClass(RealDate, '2026-12-15T03:00:00Z');

    try {
      resetScheduleState();
      fetchImpl = async (url, options) => {
        const body = JSON.parse(options.body);
        return okScheduleResponse(body.month, {
          viewMonths: { back: -1, fwd: 6 },
          items: [
            { date: body.month + '-10', time: '09:00', title: 'งานเดือน ' + body.month },
          ],
        });
      };

      await ui.loadMonth('2026-12');
      await flushAsync();

      const swipe = (target, startX, endX, startY, endY) => {
        document.dispatchEvent('touchstart', {
          target,
          changedTouches: [{ clientX: startX, clientY: startY }],
        });
        document.dispatchEvent('touchend', {
          target,
          changedTouches: [{ clientX: endX, clientY: endY }],
        });
      };

      // 1. Swipe starting inside filter chip strip (data-swipe-guard) must NOT navigate
      const chipStripContainer = {
        tagName: 'DIV',
        dataset: { swipeGuard: 'true' },
        scrollWidth: 480,
        clientWidth: 320,
        parentElement: null,
      };
      const chipTarget = {
        tagName: 'BUTTON',
        dataset: { filterChip: 'tasks' },
        parentElement: chipStripContainer,
        closest(selector) {
          return selector.includes('[data-swipe-guard]') ? chipStripContainer : null;
        },
      };
      swipe(chipTarget, 260, 120, 100, 102);
      await flushAsync();
      if (ui.state.month !== '2026-12') {
        swipeFailures.push('horizontal swipe inside filter chip strip must not navigate months; got=' + ui.state.month);
      }

      // 2. Swipe starting inside search input must NOT navigate
      const inputTarget = {
        tagName: 'INPUT',
        dataset: {},
        parentElement: null,
        closest(selector) {
          return selector.includes('input') ? inputTarget : null;
        },
      };
      swipe(inputTarget, 260, 120, 100, 100);
      await flushAsync();
      if (ui.state.month !== '2026-12') {
        swipeFailures.push('horizontal swipe inside search input must not navigate months; got=' + ui.state.month);
      }

      // 3. Swipe starting inside a generic horizontally scrollable ancestor (overflow-x: auto, scrollWidth > clientWidth) must NOT navigate
      const scrollableAncestor = {
        tagName: 'DIV',
        dataset: {},
        scrollWidth: 500,
        clientWidth: 320,
        parentElement: null,
      };
      const innerChild = {
        tagName: 'SPAN',
        dataset: {},
        scrollWidth: 80,
        clientWidth: 80,
        parentElement: scrollableAncestor,
        closest() { return null; },
      };
      context.window.getComputedStyle = el => ({
        overflowX: el === scrollableAncestor ? 'auto' : 'visible',
      });
      swipe(innerChild, 260, 120, 100, 100);
      await flushAsync();
      if (ui.state.month !== '2026-12') {
        swipeFailures.push('horizontal swipe inside generic horizontally scrollable container must not navigate months; got=' + ui.state.month);
      }

      // 4. Swipe on normal non-scrollable schedule card DOES navigate to next month (2027-01)
      const normalCard = {
        tagName: 'ARTICLE',
        dataset: {},
        scrollWidth: 320,
        clientWidth: 320,
        parentElement: null,
        closest() { return null; },
      };
      swipe(normalCard, 260, 140, 100, 105);
      await flushAsync();
      if (ui.state.month !== '2027-01') {
        swipeFailures.push('horizontal swipe on normal schedule content must still navigate to next month (2027-01); got=' + ui.state.month);
      }

      // 5. touchcancel aborts in-flight swipe gesture
      document.dispatchEvent('touchstart', {
        target: normalCard,
        changedTouches: [{ clientX: 120, clientY: 100 }],
      });
      document.dispatchEvent('touchcancel', { target: normalCard });
      document.dispatchEvent('touchend', {
        target: normalCard,
        changedTouches: [{ clientX: 260, clientY: 100 }],
      });
      await flushAsync();
      if (ui.state.month !== '2027-01') {
        swipeFailures.push('touchcancel must abort swipe gesture; got=' + ui.state.month);
      }
    } finally {
      if (originalGetComputedStyle === undefined) delete context.window.getComputedStyle;
      else context.window.getComputedStyle = originalGetComputedStyle;
      context.Date = RealDate;
      resetScheduleState();
    }

    assert(
      swipeFailures.length === 0,
      'SCHED-UI-19E horizontal touch swipe guard failed: ' +
        swipeFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-20A:
  //
  // #miniCal must stay hidden during loading and error states
  // (preventing an empty card bar below month navigation) and
  // become visible once a month renders.
  // --------------------------------------------------------
  {
    const miniCalVisibilityFailures = [];
    const miniCalTagMatch = html.match(/<div[^>]*id="miniCal"[^>]*>/);
    const miniCalTag = miniCalTagMatch ? miniCalTagMatch[0] : '';
    if (!miniCalTag || !miniCalTag.includes('hidden')) {
      miniCalVisibilityFailures.push('initial #miniCal markup must start hidden before first month renders');
    }

    let releaseFetch = null;
    resetScheduleState();
    fetchImpl = async () =>
      new Promise(resolve => {
        releaseFetch = () => resolve(okScheduleResponse('2026-12', { viewMonths: { back: 0, fwd: 0 } }));
      });

    const pending = ui.loadMonth('2026-12');
    await Promise.resolve();
    const miniCalEl = document.getElementById('miniCal');
    if (!miniCalEl.classList.contains('hidden')) {
      miniCalVisibilityFailures.push('#miniCal must be hidden while skeleton loading is active');
    }

    if (releaseFetch) releaseFetch();
    await pending;
    if (miniCalEl.classList.contains('hidden')) {
      miniCalVisibilityFailures.push('#miniCal must become visible once month render completes');
    }

    resetScheduleState();
    fetchImpl = async () => {
      throw new Error('miniCal visibility error probe');
    };
    await ui.loadMonth('2026-12');
    if (!miniCalEl.classList.contains('hidden')) {
      miniCalVisibilityFailures.push('#miniCal must be hidden when viewError is active');
    }

    resetScheduleState();
    assert(
      miniCalVisibilityFailures.length === 0,
      'SCHED-UI-20A miniCal loading/error visibility failed: ' +
        miniCalVisibilityFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-20B:
  //
  // Month picker options must meet 44px touch height (min-h-11)
  // with explicit focus-visible outline, #monthPicker must cap
  // its width within the viewport for 200% zoom safety, and
  // closing/selecting via monthPicker must return focus to
  // #btnMonth.
  // --------------------------------------------------------
  {
    const pickerA11yFailures = [];
    const RealDate = context.Date;
    const btnMonth = document.getElementById('btnMonth');
    const originalFocus = btnMonth.focus;
    let monthBtnFocusCount = 0;

    try {
      context.Date = createFixedDateClass(RealDate, '2026-12-05T03:00:00Z');
      resetScheduleState();
      btnMonth.focus = () => { monthBtnFocusCount += 1; };

      const pickerTagMatch = html.match(/<div[^>]*id="monthPicker"[^>]*>/);
      const pickerTag = pickerTagMatch ? pickerTagMatch[0] : '';
      if (!pickerTag.includes('max-w-[calc(100vw-2rem)]')) {
        pickerA11yFailures.push('#monthPicker must cap width with max-w-[calc(100vw-2rem)] for 200% text zoom');
      }

      fetchImpl = async (_url, opts) => {
        const body = JSON.parse((opts && opts.body) || '{}');
        return okScheduleResponse(body.month || '2026-12', { viewMonths: { back: -1, fwd: 2 } });
      };
      await ui.loadMonth('2026-12');

      // Open month picker
      btnMonth.listeners.click();
      const pickerEl = document.getElementById('monthPicker');
      const optionMatches = [...pickerEl.innerHTML.matchAll(/<button\b[^>]*data-month="([^"]+)"[^>]*>/g)];
      if (optionMatches.length < 4) {
        pickerA11yFailures.push('expected >=4 month options in monthPicker; got=' + optionMatches.length);
      }
      optionMatches.forEach(m => {
        if (!m[0].includes('min-h-11')) {
          pickerA11yFailures.push('month option ' + m[1] + ' must meet 44px touch height (min-h-11)');
        }
        if (!m[0].includes('focus-visible:outline')) {
          pickerA11yFailures.push('month option ' + m[1] + ' must have explicit focus-visible:outline');
        }
      });

      // Selecting the already-active month closes picker and returns focus to #btnMonth
      monthBtnFocusCount = 0;
      pickerEl.listeners.click({
        target: { closest: sel => (sel === '[data-month]' ? { dataset: { month: '2026-12' } } : null) },
      });
      if (!pickerEl.classList.contains('hidden')) {
        pickerA11yFailures.push('clicking active month option must close monthPicker');
      }
      if (monthBtnFocusCount !== 1) {
        pickerA11yFailures.push('clicking active month option must return focus to #btnMonth; count=' + monthBtnFocusCount);
      }

      // Selecting a different month loads it and returns focus to #btnMonth once complete
      btnMonth.listeners.click();
      monthBtnFocusCount = 0;
      await pickerEl.listeners.click({
        target: { closest: sel => (sel === '[data-month]' ? { dataset: { month: '2027-01' } } : null) },
      });
      await flushAsync();
      if (ui.state.month !== '2027-01') {
        pickerA11yFailures.push('selecting 2027-01 from monthPicker must load 2027-01; got=' + ui.state.month);
      }
      if (monthBtnFocusCount !== 1) {
        pickerA11yFailures.push('selecting a new month must return focus to #btnMonth after load; count=' + monthBtnFocusCount);
      }
    } finally {
      btnMonth.focus = originalFocus;
      context.Date = RealDate;
      resetScheduleState();
    }

    assert(
      pickerA11yFailures.length === 0,
      'SCHED-UI-20B month picker accessibility & focus return failed: ' +
        pickerA11yFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-20C:
  //
  // Pressing Escape while focus is inside an expanded mobile
  // mini-calendar collapses it and returns focus to
  // #btnMiniCalToggle; when #monthPicker is open, Escape
  // closes #monthPicker first without collapsing #miniCal.
  // --------------------------------------------------------
  {
    const miniCalEscFailures = [];
    const RealDate = context.Date;
    const btnMiniCalToggle = document.getElementById('btnMiniCalToggle');
    const btnMonth = document.getElementById('btnMonth');
    const origToggleFocus = btnMiniCalToggle.focus;
    const origMonthFocus = btnMonth.focus;
    const origActive = document.activeElement;
    const origOffsetParent = btnMiniCalToggle.offsetParent;
    let toggleFocusCount = 0;
    let monthFocusCount = 0;

    try {
      context.Date = createFixedDateClass(RealDate, '2026-12-05T03:00:00Z');
      resetScheduleState();
      btnMiniCalToggle.focus = () => { toggleFocusCount += 1; };
      btnMonth.focus = () => { monthFocusCount += 1; };

      fetchImpl = async () => okScheduleResponse('2026-12', {
        viewMonths: { back: -1, fwd: 2 },
        items: [{ date: '2026-12-05', time: '09:00', title: 'งานวันนี้' }],
      });
      await ui.loadMonth('2026-12');

      // Expand mini-calendar
      document.getElementById('miniCal').listeners.click({
        target: { closest: sel => (sel === '[data-mini-cal-toggle]' ? btnMiniCalToggle : null) },
      });
      if (!ui.state.miniCalOpen) {
        miniCalEscFailures.push('precondition failed: miniCal should be open');
      }

      // If monthPicker is open, Escape closes monthPicker first without collapsing miniCal
      btnMonth.listeners.click();
      document.activeElement = { closest: sel => (sel === '#miniCal' ? document.getElementById('miniCal') : null) };
      document.dispatchEvent('keydown', { key: 'Escape' });
      if (!document.getElementById('monthPicker').classList.contains('hidden')) {
        miniCalEscFailures.push('Escape must close open monthPicker first');
      }
      if (!ui.state.miniCalOpen) {
        miniCalEscFailures.push('Escape closing monthPicker must not collapse miniCal at the same time');
      }
      if (monthFocusCount !== 1) {
        miniCalEscFailures.push('Escape closing monthPicker must return focus to #btnMonth; count=' + monthFocusCount);
      }

      // Now with monthPicker closed and focus inside #miniCal, Escape collapses miniCal and focuses #btnMiniCalToggle
      toggleFocusCount = 0;
      document.activeElement = { closest: sel => (sel === '#miniCal' ? document.getElementById('miniCal') : null) };
      document.dispatchEvent('keydown', { key: 'Escape' });
      if (ui.state.miniCalOpen) {
        miniCalEscFailures.push('Escape while focused inside expanded mobile miniCal must collapse miniCal');
      }
      if (toggleFocusCount !== 1) {
        miniCalEscFailures.push('Escape collapsing miniCal must return focus to #btnMiniCalToggle; count=' + toggleFocusCount);
      }
      const calHtmlAfter = document.getElementById('miniCal').innerHTML;
      if (!calHtmlAfter.includes('aria-expanded="false"')) {
        miniCalEscFailures.push('miniCal toggle must reflect aria-expanded="false" after Escape collapse');
      }
      // Desktop guard: when #btnMiniCalToggle is hidden (offsetParent === null), Escape must not collapse miniCal
      document.getElementById('miniCal').listeners.click({
        target: { closest: sel => (sel === '[data-mini-cal-toggle]' ? btnMiniCalToggle : null) },
      });
      toggleFocusCount = 0;
      btnMiniCalToggle.offsetParent = null;
      document.activeElement = { closest: sel => (sel === '#miniCal' ? document.getElementById('miniCal') : null) };
      document.dispatchEvent('keydown', { key: 'Escape' });
      if (!ui.state.miniCalOpen) {
        miniCalEscFailures.push('Escape must not collapse desktop miniCal when toggle button is hidden (offsetParent === null)');
      }
      if (toggleFocusCount !== 0) {
        miniCalEscFailures.push('Escape on desktop must not focus hidden #btnMiniCalToggle; count=' + toggleFocusCount);
      }

      // Already-handled Escape (defaultPrevented) must not bubble into collapsing miniCal
      btnMiniCalToggle.offsetParent = origOffsetParent;
      document.dispatchEvent('keydown', { key: 'Escape', defaultPrevented: true });
      if (!ui.state.miniCalOpen) {
        miniCalEscFailures.push('already-handled Escape (defaultPrevented) must not collapse miniCal');
      }
    } finally {
      btnMiniCalToggle.focus = origToggleFocus;
      btnMiniCalToggle.offsetParent = origOffsetParent;
      btnMonth.focus = origMonthFocus;
      document.activeElement = origActive;
      context.Date = RealDate;
      resetScheduleState();
    }

    assert(
      miniCalEscFailures.length === 0,
      'SCHED-UI-20C miniCal Escape dismissal failed: ' +
        miniCalEscFailures.join('; ')
    );
  }

  // --------------------------------------------------------
  // SCHED-UI-20D:
  //
  // Cross-viewport visual QA & a11y polish contracts:
  // - Rem-based font sizes (no fixed px text-[Npx]) so 200%
  //   text zoom scales all typography proportionally
  // - Wrapping header and login CTA prevent text collapse at
  //   200% text zoom on 360px viewports
  // - #searchInput suppresses duplicate native webkit cancel
  //   icon next to #btnClearSearch
  // - #filterChips scroll strip includes vertical/horizontal
  //   clearance so focus-visible outlines are never clipped
  // - #btnPrev and #btnNext stay shrink-0 at 44x44px
  // --------------------------------------------------------
  {
    const a11yPolishFailures = [];

    const fixedPxTextMatches = html.match(/text-\[\d+px\]/g) || [];
    if (fixedPxTextMatches.length > 0) {
      a11yPolishFailures.push(
        'Schedule Viewer must use rem-based font sizes for 200% text zoom; found fixed px classes: ' +
          [...new Set(fixedPxTextMatches)].join(', ')
      );
    }

    const searchInputMatch = html.match(/<input[^>]*id="searchInput"[^>]*>/);
    const searchInputTag = searchInputMatch ? searchInputMatch[0] : '';
    if (!searchInputTag.includes('::-webkit-search-cancel-button')) {
      a11yPolishFailures.push('#searchInput must hide native webkit search cancel button to avoid duplicating #btnClearSearch');
    }

    const filterChipsMatch = html.match(/<div[^>]*id="filterChips"[^>]*>/);
    const filterChipsTag = filterChipsMatch ? filterChipsMatch[0] : '';
    if (!filterChipsTag.includes('py-1.5')) {
      a11yPolishFailures.push('#filterChips must reserve vertical clearance (py-1.5) so chip focus-visible rings are not clipped');
    }

    const headerMatch = html.match(/<header\b[^>]*>[\s\S]*?<\/header>/);
    const headerHtml = headerMatch ? headerMatch[0] : '';
    if (!headerHtml.includes('flex-wrap')) {
      a11yPolishFailures.push('header bar must allow flex-wrap so 200% text zoom on 360px does not crush the title');
    }

    const loginCtaMatch = html.match(/<section[^>]*id="loginCta"[^>]*>[\s\S]*?<\/section>/);
    const loginCtaHtml = loginCtaMatch ? loginCtaMatch[0] : '';
    if (!loginCtaHtml.includes('flex-wrap')) {
      a11yPolishFailures.push('loginCta must allow flex-wrap for 200% text zoom safety');
    }

    ['btnPrev', 'btnNext'].forEach(id => {
      const m = html.match(new RegExp('<button[^>]*id="' + id + '"[^>]*>'));
      if (!m || !m[0].includes('shrink-0')) {
        a11yPolishFailures.push('#' + id + ' must include shrink-0 to preserve 44x44px touch target');
      }
    });

    if (!html.includes('lg:grid-cols-[336px_minmax(0,1fr)]')) {
      a11yPolishFailures.push('desktop sidebar must reserve 336px so mini-calendar day cells remain >=44px wide');
    }
    if (!html.includes('focus-visible:z-10')) {
      a11yPolishFailures.push('mini-calendar day buttons must raise focus-visible:z-10 so outlines are not clipped by adjacent cells');
    }

    assert(
      a11yPolishFailures.length === 0,
      'SCHED-UI-20D cross-viewport & 200% zoom a11y polish failed: ' +
        a11yPolishFailures.join('; ')
    );
  }

  console.log(
    'PASS testScheduleRuntimeReliability'
  );
}

run().catch(err => {
  console.error(
    'FAIL testScheduleUi: ' +
      (
        err &&
        (
          err.stack ||
          err.message
        )
      )
  );

  process.exitCode = 1;
});
