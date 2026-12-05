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

    addEventListener() {},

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
    ui.state.enriching = false;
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
      if (!viewList.innerHTML.includes('สมหญิง, สมชาย')) {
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
