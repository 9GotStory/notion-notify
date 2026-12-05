'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function fail(message) {
  throw new Error(message);
}

async function run() {
  const root = path.resolve(__dirname, '..');
  const source = fs.readFileSync(
    path.join(root, 'web/admin/js/api.js'),
    'utf8'
  );

  let fetchImpl = null;
  let timerId = 0;

  const storage = new Map();

  const sessionStorage = {
    getItem(key) {
      return storage.has(key)
        ? storage.get(key)
        : null;
    },
    setItem(key, value) {
      storage.set(key, String(value));
    },
    removeItem(key) {
      storage.delete(key);
    },
    clear() {
      storage.clear();
    },
  };

  class FakeAbortController {
    constructor() {
      this.signal = {
        aborted: false,
      };
    }

    abort() {
      this.signal.aborted = true;
    }
  }

  class FakeCustomEvent {
    constructor(type, options) {
      this.type = type;
      this.detail =
        options && options.detail;
    }
  }

  const dispatchedEvents = [];

  const context = vm.createContext({
    console,

    sessionStorage,

    window: {
      dispatchEvent(event) {
        dispatchedEvents.push(event);
        return true;
      },
    },

    CustomEvent: FakeCustomEvent,

    liff: {
      isLoggedIn() {
        return false;
      },
      getAccessToken() {
        return '';
      },
    },

    AbortController:
      FakeAbortController,

    setTimeout(callback, delay) {
      timerId += 1;

      // Retry backoff 250/500 ms should complete
      // deterministically in this contract.
      //
      // The production 20 s abort timer must remain
      // dormant in this harness.
      if (Number(delay) <= 1000) {
        callback();
      }

      return timerId;
    },

    clearTimeout() {},

    fetch(...args) {
      if (!fetchImpl) {
        throw new Error(
          'test fetch implementation not configured'
        );
      }

      return fetchImpl(...args);
    },
  });

  vm.runInContext(
    source +
      '\n' +
      'globalThis.__adminUiTest = {' +
      ' AdminAPI: AdminAPI,' +
      ' ADMIN_CONFIG: ADMIN_CONFIG' +
      ' };',
    context,
    {
      filename: 'web/admin/js/api.js',
    }
  );

  const api =
    context.__adminUiTest.AdminAPI;

  const failures = [];

  function response(status, data) {
    return {
      ok:
        status >= 200 &&
        status <= 299,

      status,

      async json() {
        return data;
      },
    };
  }

  function check(
    condition,
    message
  ) {
    if (!condition) {
      failures.push(message);
    }
  }

  // --------------------------------------------------------
  // P03A-01
  // Safe ADMIN read:
  // network failure twice -> success on attempt 3.
  // --------------------------------------------------------
  {
    let attempts = 0;

    fetchImpl = async () => {
      attempts += 1;

      if (attempts < 3) {
        throw new Error(
          'simulated network failure'
        );
      }

      return response(
        200,
        {
          ok: true,
          overview: {},
        }
      );
    };

    let result = null;
    let caught = null;

    try {
      result =
        await api.call(
          'get_overview'
        );
    } catch (err) {
      caught = err;
    }

    check(
      !caught,
      'safe read network recovery should succeed; error=' +
        String(
          caught &&
          caught.message
        )
    );

    check(
      attempts === 3,
      'safe read network recovery must use exactly 3 attempts; attempts=' +
        attempts
    );

    check(
      !!result &&
        result.ok === true,
      'safe read network recovery must return successful data'
    );
  }

  // --------------------------------------------------------
  // P03A-02
  // Permanent transient network failure:
  // bounded at exactly 3 attempts + typed error.
  // --------------------------------------------------------
  {
    let attempts = 0;

    fetchImpl = async () => {
      attempts += 1;

      throw new Error(
        'simulated permanent network failure'
      );
    };

    let caught = null;

    try {
      await api.call(
        'get_holidays'
      );
    } catch (err) {
      caught = err;
    }

    check(
      !!caught,
      'permanent safe-read network failure must throw'
    );

    check(
      attempts === 3,
      'permanent safe-read network failure must stop at 3 attempts; attempts=' +
        attempts
    );

    check(
      caught &&
        caught.code ===
          'NETWORK_ERROR',
      'network failure must preserve code NETWORK_ERROR; code=' +
        String(
          caught &&
          caught.code
        )
    );
  }

  // --------------------------------------------------------
  // P03A-03
  // HTTP 503 is transient for safe reads.
  // --------------------------------------------------------
  {
    let attempts = 0;

    fetchImpl = async () => {
      attempts += 1;

      if (attempts < 3) {
        return response(
          503,
          {
            ok: false,
            code:
              'UPSTREAM_ERROR',
            error:
              'temporary upstream failure',
          }
        );
      }

      return response(
        200,
        {
          ok: true,
          logs: [],
        }
      );
    };

    let caught = null;

    try {
      await api.call(
        'get_logs',
        {
          page: 1,
          pageSize: 20,
        }
      );
    } catch (err) {
      caught = err;
    }

    check(
      !caught,
      'safe read HTTP 503 recovery should succeed; error=' +
        String(
          caught &&
          caught.message
        )
    );

    check(
      attempts === 3,
      'safe read HTTP 503 recovery must use exactly 3 attempts; attempts=' +
        attempts
    );
  }

  // --------------------------------------------------------
  // P03A-04
  // Apps Script often responds HTTP 200 even when the
  // backend dependency failed. UPSTREAM_ERROR must therefore
  // be retryable for safe reads too.
  // --------------------------------------------------------
  {
    let attempts = 0;

    fetchImpl = async () => {
      attempts += 1;

      if (attempts < 3) {
        return response(
          200,
          {
            ok: false,
            code:
              'UPSTREAM_ERROR',
            error:
              'temporary backend failure',
          }
        );
      }

      return response(
        200,
        {
          ok: true,
          settings: {},
        }
      );
    };

    let caught = null;

    try {
      await api.call(
        'get_settings'
      );
    } catch (err) {
      caught = err;
    }

    check(
      !caught,
      'safe read UPSTREAM_ERROR recovery should succeed; error=' +
        String(
          caught &&
          caught.message
        )
    );

    check(
      attempts === 3,
      'safe read UPSTREAM_ERROR recovery must use exactly 3 attempts; attempts=' +
        attempts
    );
  }

  // --------------------------------------------------------
  // P03A-05
  // Main API safe read follows the same bounded policy.
  // --------------------------------------------------------
  {
    let attempts = 0;

    fetchImpl = async () => {
      attempts += 1;

      if (attempts < 3) {
        throw new Error(
          'simulated main-api network failure'
        );
      }

      return response(
        200,
        {
          ok: true,
          leaves: [],
        }
      );
    };

    let caught = null;

    try {
      await api.callMain(
        'adminLeaveList'
      );
    } catch (err) {
      caught = err;
    }

    check(
      !caught,
      'main safe read network recovery should succeed; error=' +
        String(
          caught &&
          caught.message
        )
    );

    check(
      attempts === 3,
      'main safe read network recovery must use exactly 3 attempts; attempts=' +
        attempts
    );
  }

  // --------------------------------------------------------
  // P03A-06
  // ADMIN write MUST NOT auto-retry.
  // --------------------------------------------------------
  {
    let attempts = 0;

    fetchImpl = async () => {
      attempts += 1;

      throw new Error(
        'simulated write network failure'
      );
    };

    let caught = null;

    try {
      await api.call(
        'save_settings',
        {
          data: '{}',
        }
      );
    } catch (err) {
      caught = err;
    }

    check(
      !!caught,
      'write network failure must throw'
    );

    check(
      attempts === 1,
      'ADMIN write must remain exactly 1 attempt; attempts=' +
        attempts
    );

    check(
      caught &&
        caught.code ===
          'NETWORK_ERROR',
      'write transport error must preserve code NETWORK_ERROR; code=' +
        String(
          caught &&
          caught.code
        )
    );
  }

  // --------------------------------------------------------
  // P03A-07
  // Main write MUST NOT auto-retry either, even though
  // some write actions carry requestId/idempotency metadata.
  // --------------------------------------------------------
  {
    let attempts = 0;

    fetchImpl = async () => {
      attempts += 1;

      throw new Error(
        'simulated main write failure'
      );
    };

    let caught = null;

    try {
      await api.callMain(
        'adminAdjustLeave',
        {
          pageId: 'page-1',
          requestId:
            'request-1',
        }
      );
    } catch (err) {
      caught = err;
    }

    check(
      !!caught,
      'main write network failure must throw'
    );

    check(
      attempts === 1,
      'Main API write must remain exactly 1 attempt; attempts=' +
        attempts
    );
  }

  // --------------------------------------------------------
  // P03A-08
  // Auth rejection is not transient. Never retry it.
  // --------------------------------------------------------
  {
    sessionStorage.setItem(
      api.TOKEN_KEY,
      'admin-token'
    );

    let attempts = 0;

    fetchImpl = async () => {
      attempts += 1;

      return response(
        200,
        {
          ok: false,
          code:
            'UNAUTHORIZED',
          error:
            'unauthorized',
        }
      );
    };

    let caught = null;

    try {
      await api.call(
        'get_overview'
      );
    } catch (err) {
      caught = err;
    }

    check(
      !!caught,
      'UNAUTHORIZED read must throw'
    );

    check(
      attempts === 1,
      'UNAUTHORIZED must never auto-retry; attempts=' +
        attempts
    );
  }


  // --------------------------------------------------------
  // ADMIN-REL-P11C
  // Apps Script transport must bypass the browser HTTP cache.
  //
  // Live external-browser diagnostics reproduced an
  // intermittent 404 on the one-time googleusercontent
  // redirect when repeatedly POSTing the same /exec URL.
  // `cache: 'no-store'` recovered 10/10 without retrying the
  // request, so this belongs in the shared transport rather
  // than in retry policy.
  //
  // Contract:
  // - ADMIN API requests use cache: 'no-store'
  // - Main API requests use cache: 'no-store'
  // - transport remains POST
  // --------------------------------------------------------
  {
    const noStoreFailures = [];

    const adminFetches = [];

    fetchImpl = async (url, options) => {
      adminFetches.push({
        url,
        options,
      });

      return response(
        200,
        {
          ok: true,
          overview: {},
        }
      );
    };

    let adminCaught = null;

    try {
      await api.call(
        'get_overview'
      );
    } catch (err) {
      adminCaught = err;
    }

    if (adminCaught) {
      noStoreFailures.push(
        'ADMIN probe should succeed; error=' +
          String(
            adminCaught &&
            adminCaught.message
          )
      );
    }

    if (adminFetches.length !== 1) {
      noStoreFailures.push(
        'ADMIN successful request must use exactly one fetch; attempts=' +
          adminFetches.length
      );
    } else {
      const options =
        adminFetches[0].options || {};

      if (options.method !== 'POST') {
        noStoreFailures.push(
          'ADMIN transport must remain POST; method=' +
            String(options.method)
        );
      }

      if (options.cache !== 'no-store') {
        noStoreFailures.push(
          "ADMIN transport must use cache='no-store'; cache=" +
            String(options.cache)
        );
      }
    }

    const mainFetches = [];

    fetchImpl = async (url, options) => {
      mainFetches.push({
        url,
        options,
      });

      return response(
        200,
        {
          ok: true,
        }
      );
    };

    let mainCaught = null;

    try {
      await api.callMain(
        'adminAdjustLeave',
        {
          pageId: 'page-1',
          requestId: 'request-1',
        }
      );
    } catch (err) {
      mainCaught = err;
    }

    if (mainCaught) {
      noStoreFailures.push(
        'Main API probe should succeed; error=' +
          String(
            mainCaught &&
            mainCaught.message
          )
      );
    }

    if (mainFetches.length !== 1) {
      noStoreFailures.push(
        'Main write must remain exactly one fetch; attempts=' +
          mainFetches.length
      );
    } else {
      const options =
        mainFetches[0].options || {};

      if (options.method !== 'POST') {
        noStoreFailures.push(
          'Main transport must remain POST; method=' +
            String(options.method)
        );
      }

      if (options.cache !== 'no-store') {
        noStoreFailures.push(
          "Main transport must use cache='no-store'; cache=" +
            String(options.cache)
        );
      }
    }

    if (noStoreFailures.length) {
      fail(
        'ADMIN-REL-P11C no-store transport contract failed: ' +
          noStoreFailures.join('; ')
      );
    }
  }

  if (failures.length) {
    fail(
      'ADMIN-REL-P03A transport/retry contract failed: ' +
        failures.join('; ')
    );
  }

  // --------------------------------------------------------
  // ADMIN-REL-P04A
  // Route load failure must recover in-place.
  //
  // Contract:
  // - error card contains an explicit retry button
  // - retry renders the current route again
  // - no full-page reload / replace
  // - retry remains inside SPA render sequencing
  // --------------------------------------------------------
  {
    const appSource = fs.readFileSync(
      path.join(root, 'web/admin/js/app.js'),
      'utf8'
    );

    const routeFailures = [];
    let renderAttempts = 0;
    let toastCount = 0;
    let reloadCount = 0;
    let replaceCount = 0;

    const routeRoot = {
      _innerHTML: '',
      children: [],

      get innerHTML() {
        return this._innerHTML;
      },

      set innerHTML(value) {
        this._innerHTML = String(value);
        this.children = [];
      },

      appendChild(node) {
        this.children.push(node);
        return node;
      },
    };

    function fakeNode(tag, className, text) {
      return {
        tagName: String(tag || '').toUpperCase(),
        className: className || '',
        textContent: text || '',
        dataset: {},
        children: [],
        listeners: {},
        disabled: false,

        appendChild(child) {
          this.children.push(child);
          return child;
        },

        addEventListener(type, listener) {
          this.listeners[type] = listener;
        },

        setAttribute(name, value) {
          this[name] = String(value);
        },

        removeAttribute(name) {
          delete this[name];
        },

        classList: {
          add() {},
          remove() {},
          contains() {
            return false;
          },
        },

        scrollIntoView() {},
      };
    }

    const navButton =
      fakeNode('button');

    navButton.dataset.route =
      'overview';

    const routeUi = {
      $(id) {
        if (id === 'view') {
          return routeRoot;
        }

        return fakeNode('div');
      },

      escapeHtml(value) {
        return String(
          value == null ? '' : value
        );
      },

      showToast() {
        toastCount += 1;
      },

      el(tag, className, text) {
        return fakeNode(
          tag,
          className,
          text
        );
      },

      setBusy() {},
    };

    const routeViews = {
      overview: {
        async render(rootElement, isStale) {
          renderAttempts += 1;

          if (isStale()) {
            throw new Error(
              'render unexpectedly stale'
            );
          }

          if (renderAttempts === 1) {
            throw new Error(
              'simulated route load failure'
            );
          }

          rootElement.innerHTML =
            '<div>RECOVERED</div>';
        },
      },
    };

    const routeContext =
      vm.createContext({
        console,

        AdminViews:
          routeViews,

        AdminAPI: {
          getToken() {
            return '';
          },
          getLineSession() {
            return false;
          },
          clearToken() {},
        },

        UI:
          routeUi,

        ADMIN_CONFIG: {
          ADMIN_LIFF_ID: '',
        },

        location: {
          hash: '#/overview',

          reload() {
            reloadCount += 1;
          },

          replace() {
            replaceCount += 1;
          },
        },

        window: {
          innerWidth: 1024,

          addEventListener() {},
        },

        document: {
          addEventListener() {},

          querySelectorAll(selector) {
            if (
              selector === '.nav-btn'
            ) {
              return [navButton];
            }

            return [];
          },
        },

        requestAnimationFrame(callback) {
          if (callback) callback();
          return 1;
        },

        setTimeout,
        clearTimeout,
      });

    vm.runInContext(
      appSource +
        '\n' +
        'globalThis.__adminAppTest = App;',
      routeContext,
      {
        filename:
          'web/admin/js/app.js',
      }
    );

    const app =
      routeContext.__adminAppTest;

    await app.renderRoute();

    function findRetryButton(nodes) {
      for (const node of nodes || []) {
        if (
          node &&
          node.dataset &&
          node.dataset.role ===
            'admin-route-retry'
        ) {
          return node;
        }

        const nested =
          findRetryButton(
            node &&
              node.children
          );

        if (nested) {
          return nested;
        }
      }

      return null;
    }

    const retryButton =
      findRetryButton(
        routeRoot.children
      );

    if (!retryButton) {
      routeFailures.push(
        'route error must render an inline retry button'
      );
    }

    if (
      retryButton &&
      typeof retryButton.listeners.click !==
        'function'
    ) {
      routeFailures.push(
        'inline retry button must have a click handler'
      );
    }

    if (
      renderAttempts !== 1
    ) {
      routeFailures.push(
        'initial failed route must render exactly once; attempts=' +
          renderAttempts
      );
    }

    if (
      retryButton &&
      typeof retryButton.listeners.click ===
        'function'
    ) {
      await retryButton.listeners.click();
    }

    if (
      renderAttempts !== 2
    ) {
      routeFailures.push(
        'retry must render the current route exactly once more; attempts=' +
          renderAttempts
      );
    }

    if (
      routeRoot.innerHTML.indexOf(
        'RECOVERED'
      ) === -1
    ) {
      routeFailures.push(
        'successful retry must replace the error state with route content'
      );
    }

    if (
      reloadCount !== 0 ||
      replaceCount !== 0
    ) {
      routeFailures.push(
        'route retry must stay inside the SPA; reload=' +
          reloadCount +
          ', replace=' +
          replaceCount
      );
    }

    if (
      toastCount !== 1
    ) {
      routeFailures.push(
        'initial route failure should emit exactly one error toast; count=' +
          toastCount
      );
    }

    if (routeFailures.length) {
      fail(
        'ADMIN-REL-P04A inline route recovery contract failed: ' +
          routeFailures.join('; ')
      );
    }
  }

  // --------------------------------------------------------
  // ADMIN-REL-P05A
  // Auth/config/upstream failures have different semantics.
  //
  // Only UNAUTHORIZED means the current credential is dead.
  // Config/outage/upstream failures must preserve the session.
  // Machine-readable backend codes must survive the wrapper.
  // --------------------------------------------------------
  {
    const authFailures = [];

    async function probeAuthFailure(options) {
      const {
        label,
        code,
        useMain,
        expectCleared,
        expectAuthEvent,
      } = options;

      sessionStorage.clear();
      dispatchedEvents.length = 0;

      api.setToken(
        'admin-token-' + label
      );

      let attempts = 0;

      fetchImpl = async () => {
        attempts += 1;

        return response(
          200,
          {
            ok: false,
            code,
            error:
              'simulated ' + code,
          }
        );
      };

      let caught = null;

      try {
        if (useMain) {
          await api.callMain(
            'adminLeaveList'
          );
        } else {
          await api.call(
            'get_overview'
          );
        }
      } catch (err) {
        caught = err;
      }

      if (!caught) {
        authFailures.push(
          label +
          ': failure response must throw'
        );
        return;
      }

      if (caught.code !== code) {
        authFailures.push(
          label +
          ': thrown error must preserve code ' +
          code +
          '; got=' +
          String(caught.code)
        );
      }

      const cleared =
        api.getToken() === '';

      if (cleared !== expectCleared) {
        authFailures.push(
          label +
          ': credential cleared expected=' +
          expectCleared +
          ', actual=' +
          cleared
        );
      }

      const authEvents =
        dispatchedEvents.filter(
          event =>
            event &&
            event.type ===
              'admin-auth-failed'
        );

      if (
        authEvents.length !==
        (expectAuthEvent ? 1 : 0)
      ) {
        authFailures.push(
          label +
          ': admin-auth-failed events expected=' +
          (expectAuthEvent ? 1 : 0) +
          ', actual=' +
          authEvents.length
        );
      }

      if (
        expectAuthEvent &&
        authEvents[0] &&
        (!authEvents[0].detail ||
          authEvents[0].detail.code !== code)
      ) {
        authFailures.push(
          label +
          ': auth-failed event must preserve backend code'
        );
      }

      // UNAUTHORIZED / UNCONFIGURED are non-transient.
      if (
        (
          code === 'UNAUTHORIZED' ||
          code === 'UNCONFIGURED'
        ) &&
        attempts !== 1
      ) {
        authFailures.push(
          label +
          ': non-transient auth/config failure must use 1 attempt; attempts=' +
          attempts
        );
      }

      // Transient read failures use the bounded read policy.
      if (
        (
          code === 'LINE_UNAVAILABLE' ||
          code === 'UPSTREAM_ERROR'
        ) &&
        attempts !== 3
      ) {
        authFailures.push(
          label +
          ': transient read failure must stop at 3 attempts; attempts=' +
          attempts
        );
      }
    }

    await probeAuthFailure({
      label:
        'admin-unauthorized',
      code:
        'UNAUTHORIZED',
      useMain:
        false,
      expectCleared:
        true,
      expectAuthEvent:
        true,
    });

    await probeAuthFailure({
      label:
        'admin-unconfigured',
      code:
        'UNCONFIGURED',
      useMain:
        false,
      expectCleared:
        false,
      expectAuthEvent:
        false,
    });

    await probeAuthFailure({
      label:
        'admin-line-unavailable',
      code:
        'LINE_UNAVAILABLE',
      useMain:
        false,
      expectCleared:
        false,
      expectAuthEvent:
        false,
    });

    await probeAuthFailure({
      label:
        'admin-upstream',
      code:
        'UPSTREAM_ERROR',
      useMain:
        false,
      expectCleared:
        false,
      expectAuthEvent:
        false,
    });

    await probeAuthFailure({
      label:
        'main-unauthorized',
      code:
        'UNAUTHORIZED',
      useMain:
        true,
      expectCleared:
        true,
      expectAuthEvent:
        true,
    });

    await probeAuthFailure({
      label:
        'main-unconfigured',
      code:
        'UNCONFIGURED',
      useMain:
        true,
      expectCleared:
        false,
      expectAuthEvent:
        false,
    });

    if (authFailures.length) {
      fail(
        'ADMIN-REL-P05A auth failure semantics contract failed: ' +
          authFailures.join('; ')
      );
    }
  }

  // --------------------------------------------------------
  // ADMIN-REL-P06A
  // Interaction/race recovery.
  //
  // 1) Returning to login must invalidate any route render
  //    that is still waiting on asynchronous work.
  //
  // 2) Expired LIFF credential inside LINE client must
  //    recover with reload without logging LIFF out first.
  // --------------------------------------------------------
  {
    const raceFailures = [];

    function makeClassList(initial) {
      const values = new Set(initial || []);

      return {
        add(...names) {
          names.forEach(name => values.add(name));
        },

        remove(...names) {
          names.forEach(name => values.delete(name));
        },

        contains(name) {
          return values.has(name);
        },
      };
    }

    function makeNode(initialClasses) {
      return {
        textContent: '',
        disabled: false,
        dataset: {},
        listeners: {},
        classList:
          makeClassList(initialClasses),

        addEventListener(type, listener) {
          this.listeners[type] = listener;
        },

        setAttribute() {},
        removeAttribute() {},
        scrollIntoView() {},
      };
    }

    // ------------------------------------------------------
    // P06A-01
    // showLogin() must stale an in-flight route render.
    // ------------------------------------------------------
    {
      let releaseRender = null;
      let lateWriteCount = 0;
      let staleAfterLogin = null;

      const gate =
        new Promise(resolve => {
          releaseRender = resolve;
        });

      const viewRoot =
        makeNode();

      let viewHtml =
        '';

      Object.defineProperty(
        viewRoot,
        'innerHTML',
        {
          get() {
            return viewHtml;
          },

          set(value) {
            viewHtml = String(value);
          },
        }
      );

      const loginView =
        makeNode(['hidden']);

      const appShell =
        makeNode();

      const nav =
        makeNode();

      nav.dataset.route =
        'overview';

      const ui = {
        $(id) {
          if (id === 'view') {
            return viewRoot;
          }

          if (id === 'loginView') {
            return loginView;
          }

          if (id === 'appShell') {
            return appShell;
          }

          return makeNode();
        },

        escapeHtml(value) {
          return String(
            value == null ? '' : value
          );
        },

        showToast() {},

        el() {
          return makeNode();
        },

        setBusy() {},
      };

      const views = {
        overview: {
          async render(rootElement, isStale) {
            await gate;

            staleAfterLogin =
              isStale();

            if (isStale()) {
              return;
            }

            lateWriteCount += 1;

            rootElement.innerHTML =
              '<div>LATE_WRITE</div>';
          },
        },
      };

      const context =
        vm.createContext({
          console,

          AdminViews:
            views,

          AdminAPI: {
            getToken() {
              return '';
            },

            getLineSession() {
              return false;
            },

            clearToken() {},
          },

          UI:
            ui,

          ADMIN_CONFIG: {
            ADMIN_LIFF_ID: '',
          },

          location: {
            hash: '#/overview',
          },

          window: {
            innerWidth: 1024,

            addEventListener() {},
          },

          document: {
            addEventListener() {},

            querySelectorAll(selector) {
              if (
                selector === '.nav-btn'
              ) {
                return [nav];
              }

              return [];
            },
          },

          requestAnimationFrame(callback) {
            if (callback) callback();
            return 1;
          },

          setTimeout,
          clearTimeout,
        });

      vm.runInContext(
        fs.readFileSync(
          path.join(
            root,
            'web/admin/js/app.js'
          ),
          'utf8'
        ) +
          '\n' +
          'globalThis.__adminRaceApp = App;',
        context,
        {
          filename:
            'web/admin/js/app.js',
        }
      );

      const raceApp =
        context.__adminRaceApp;

      const pendingRender =
        raceApp.renderRoute();

      // Route is currently suspended inside its async render.
      // Authentication failure/logout moves the user to login.
      raceApp.showLogin(
        'เซสชันหมดอายุ'
      );

      releaseRender();

      await pendingRender;

      if (
        staleAfterLogin !== true
      ) {
        raceFailures.push(
          'showLogin must invalidate an in-flight route render'
        );
      }

      if (
        lateWriteCount !== 0
      ) {
        raceFailures.push(
          'a route that finishes after showLogin must not write DOM; writes=' +
            lateWriteCount
        );
      }

      if (
        !appShell.classList.contains(
          'hidden'
        )
      ) {
        raceFailures.push(
          'showLogin must keep the application shell hidden'
        );
      }

      if (
        loginView.classList.contains(
          'hidden'
        )
      ) {
        raceFailures.push(
          'showLogin must expose the login view'
        );
      }
    }

    // ------------------------------------------------------
    // P06A-02
    // Expired LIFF token inside LINE client:
    // reload without liff.logout().
    //
    // logout is appropriate for external-browser login
    // recovery, but inside LINE the page should reload and
    // let LIFF init obtain the refreshed session.
    // ------------------------------------------------------
    {
      let reloadCount = 0;
      let logoutCount = 0;
      let loginCount = 0;

      const loginBtn =
        makeNode();

      const loginError =
        makeNode(['hidden']);

      const loginNotice =
        makeNode(['hidden']);

      const ui = {
        $(id) {
          if (
            id === 'loginLineBtn'
          ) {
            return loginBtn;
          }

          if (
            id === 'loginError'
          ) {
            return loginError;
          }

          if (
            id === 'loginNotice'
          ) {
            return loginNotice;
          }

          return makeNode();
        },

        setBusy() {},
        showToast() {},
        escapeHtml(value) {
          return String(value);
        },

        el() {
          return makeNode();
        },
      };

      const unauthorized =
        new Error(
          'เซสชันหมดอายุ กรุณาปิดแล้วเปิดหน้านี้ใหม่'
        );

      unauthorized.code =
        'UNAUTHORIZED';

      const context =
        vm.createContext({
          console,

          AdminViews: {},

          AdminAPI: {
            getToken() {
              return '';
            },

            getLineSession() {
              return false;
            },

            clearToken() {},

            async loginLine() {
              throw unauthorized;
            },
          },

          UI:
            ui,

          ADMIN_CONFIG: {
            ADMIN_LIFF_ID:
              'test-admin-liff',
          },

          liff: {
            isLoggedIn() {
              return true;
            },

            getAccessToken() {
              return 'expired-token';
            },

            isInClient() {
              return true;
            },

            logout() {
              logoutCount += 1;
            },

            login() {
              loginCount += 1;
            },
          },

          location: {
            hash: '',

            reload() {
              reloadCount += 1;
            },
          },

          window: {
            innerWidth: 1024,

            addEventListener() {},
          },

          document: {
            addEventListener() {},

            querySelectorAll() {
              return [];
            },
          },

          requestAnimationFrame(callback) {
            if (callback) callback();
            return 1;
          },

          setTimeout,
          clearTimeout,
        });

      vm.runInContext(
        fs.readFileSync(
          path.join(
            root,
            'web/admin/js/app.js'
          ),
          'utf8'
        ) +
          '\n' +
          'globalThis.__adminLineRecoveryApp = App;',
        context,
        {
          filename:
            'web/admin/js/app.js',
        }
      );

      const lineApp =
        context.__adminLineRecoveryApp;

      // Keep this contract focused on recovery behavior,
      // not LIFF initialization.
      lineApp.ensureLiffReady_ =
        async function () {
          return true;
        };

      await lineApp.loginLine(false);

      if (
        reloadCount !== 1
      ) {
        raceFailures.push(
          'expired LINE-client session must reload exactly once; reload=' +
            reloadCount
        );
      }

      if (
        logoutCount !== 0
      ) {
        raceFailures.push(
          'LINE-client expired-session recovery must not call liff.logout before reload; logout=' +
            logoutCount
        );
      }

      if (
        loginCount !== 0
      ) {
        raceFailures.push(
          'LINE-client expired-session recovery must not call liff.login; login=' +
            loginCount
        );
      }
    }

    if (raceFailures.length) {
      fail(
        'ADMIN-REL-P06A interaction/race contract failed: ' +
          raceFailures.join('; ')
      );
    }
  }


  // --------------------------------------------------------
  // ADMIN-REL-P10D
  // External-browser LINE login must explicitly return to
  // the Admin page.
  //
  // liff.login() without redirectUri falls back to the LIFF
  // Endpoint URL, which may not be the current /web/admin/
  // route. Both first login and expired-session recovery
  // must pin the redirect target to this Admin page.
  // --------------------------------------------------------
  {
    const redirectFailures = [];

    const expectedRedirect =
      'https://9gotstory.github.io/notion-notify/web/admin/';

    function makeClassList() {
      return {
        add() {},
        remove() {},
        contains() {
          return false;
        },
      };
    }

    function makeNode() {
      return {
        textContent: '',
        disabled: false,
        dataset: {},
        classList: makeClassList(),

        addEventListener() {},
        setAttribute() {},
        removeAttribute() {},
        scrollIntoView() {},
      };
    }

    async function probeLoginRedirect(expiredSession) {
      const loginCalls = [];
      let logoutCount = 0;

      const unauthorized =
        new Error(
          'เซสชัน LINE หมดอายุ กรุณาเข้าสู่ระบบใหม่'
        );

      unauthorized.code =
        'UNAUTHORIZED';

      const context =
        vm.createContext({
          console,

          AdminViews: {},

          AdminAPI: {
            getToken() {
              return '';
            },

            getLineSession() {
              return false;
            },

            clearToken() {},

            async loginLine() {
              if (expiredSession) {
                throw unauthorized;
              }

              return {
                ok: true,
                actor: 'Tester',
                via: 'line',
              };
            },
          },

          UI: {
            $(id) {
              return makeNode();
            },

            setBusy() {},
            showToast() {},

            escapeHtml(value) {
              return String(value);
            },

            el() {
              return makeNode();
            },
          },

          ADMIN_CONFIG: {
            ADMIN_LIFF_ID:
              'test-admin-liff',
          },

          liff: {
            isLoggedIn() {
              return !!expiredSession;
            },

            getAccessToken() {
              return expiredSession
                ? 'expired-token'
                : '';
            },

            isInClient() {
              return false;
            },

            logout() {
              logoutCount += 1;
            },

            login(config) {
              loginCalls.push(config);
            },
          },

          location: {
            origin:
              'https://9gotstory.github.io',

            pathname:
              '/notion-notify/web/admin/',

            hash: '',

            reload() {},
          },

          window: {
            innerWidth: 1024,

            addEventListener() {},
          },

          document: {
            addEventListener() {},

            querySelectorAll() {
              return [];
            },
          },

          requestAnimationFrame(callback) {
            if (callback) callback();
            return 1;
          },

          setTimeout,
          clearTimeout,
        });

      vm.runInContext(
        fs.readFileSync(
          path.join(
            root,
            'web/admin/js/app.js'
          ),
          'utf8'
        ) +
          '\n' +
          'globalThis.__adminRedirectApp = App;',
        context,
        {
          filename:
            'web/admin/js/app.js',
        }
      );

      const app =
        context.__adminRedirectApp;

      app.ensureLiffReady_ =
        async function () {
          return true;
        };

      await app.loginLine(false);

      return {
        loginCalls,
        logoutCount,
      };
    }

    const firstLogin =
      await probeLoginRedirect(false);

    if (
      firstLogin.loginCalls.length !== 1
    ) {
      redirectFailures.push(
        'first external-browser login must call liff.login exactly once; calls=' +
          firstLogin.loginCalls.length
      );
    } else if (
      !firstLogin.loginCalls[0] ||
      firstLogin.loginCalls[0].redirectUri !==
        expectedRedirect
    ) {
      redirectFailures.push(
        'first external-browser login must set redirectUri=' +
          expectedRedirect +
          '; got=' +
          JSON.stringify(
            firstLogin.loginCalls[0]
          )
      );
    }

    const expiredLogin =
      await probeLoginRedirect(true);

    if (
      expiredLogin.logoutCount !== 1
    ) {
      redirectFailures.push(
        'expired external-browser session must logout exactly once before relogin; logout=' +
          expiredLogin.logoutCount
      );
    }

    if (
      expiredLogin.loginCalls.length !== 1
    ) {
      redirectFailures.push(
        'expired external-browser recovery must call liff.login exactly once; calls=' +
          expiredLogin.loginCalls.length
      );
    } else if (
      !expiredLogin.loginCalls[0] ||
      expiredLogin.loginCalls[0].redirectUri !==
        expectedRedirect
    ) {
      redirectFailures.push(
        'expired external-browser recovery must set redirectUri=' +
          expectedRedirect +
          '; got=' +
          JSON.stringify(
            expiredLogin.loginCalls[0]
          )
      );
    }

    if (redirectFailures.length) {
      fail(
        'ADMIN-REL-P10D LINE redirect contract failed: ' +
          redirectFailures.join('; ')
      );
    }
  }

  // --------------------------------------------------------
  // Seam 3 — Admin System Settings UI (24h Thailand time + dynamic timing)
  // --------------------------------------------------------
  {
    const dateSource = fs.readFileSync(
      path.join(root, 'web/shared/date.js'),
      'utf8'
    );
    const uiSource = fs.readFileSync(
      path.join(root, 'web/admin/js/ui.js'),
      'utf8'
    );
    const systemSource = fs.readFileSync(
      path.join(root, 'web/admin/js/views/system.js'),
      'utf8'
    );
    const systemFailures = [];
    const assert = (cond, msg) => { if (!cond) systemFailures.push(msg); };

    function makeSystemHarness(initialSettings) {
      const elements = new Map();
      const formatButtons = [];
      const apiCalls = [];
      const toasts = [];
      let renderRouteCalls = 0;

      function makeEl(tag, initialClasses) {
        const classes = new Set(initialClasses || []);
        return {
          tagName: String(tag || 'div').toUpperCase(),
          value: '',
          checked: false,
          disabled: false,
          textContent: '',
          innerHTML: '',
          dataset: {},
          listeners: {},
          attrs: {},
          children: [],
          classList: {
            add(...names) { names.forEach(n => classes.add(n)); },
            remove(...names) { names.forEach(n => classes.delete(n)); },
            toggle(name, force) {
              if (force === undefined) {
                if (classes.has(name)) classes.delete(name);
                else classes.add(name);
              } else if (force) {
                classes.add(name);
              } else {
                classes.delete(name);
              }
            },
            contains(name) { return classes.has(name); },
          },
          addEventListener(type, fn) { this.listeners[type] = fn; },
          setAttribute(name, val) { this.attrs[name] = String(val); },
          removeAttribute(name) { delete this.attrs[name]; },
          appendChild(child) { this.children.push(child); return child; },
        };
      }

      let rootHtml = '';
      const rootEl = {
        get innerHTML() { return rootHtml; },
        set innerHTML(html) {
          rootHtml = String(html);
          elements.clear();
          formatButtons.length = 0;
          // Discover every id="..." rendered into the DOM so missing controls stay null.
          const tagRe = /<([a-z0-9-]+)\b([^>]*)>/gi;
          let m;
          while ((m = tagRe.exec(rootHtml)) !== null) {
            const attrs = m[2];
            const idMatch = /\bid="([^"]+)"/.exec(attrs);
            if (idMatch) {
              const clsMatch = /\bclass="([^"]*)"/.exec(attrs);
              const initialClasses = clsMatch ? clsMatch[1].split(/\s+/).filter(Boolean) : [];
              elements.set(idMatch[1], makeEl(m[1], initialClasses));
            }
          }
          const btnRe = /<button\b[^>]*data-value="(text|flex)"[^>]*class="[^"]*format-btn[^"]*"/gi;
          while ((m = btnRe.exec(rootHtml)) !== null) {
            const btn = makeEl('button');
            btn.dataset.value = m[1];
            formatButtons.push(btn);
          }
        },
        querySelectorAll(selector) {
          if (selector === '.format-btn') return formatButtons;
          return [];
        },
      };

      const ctx = vm.createContext({
        console,
        setTimeout() { return 1; },
        clearTimeout() {},
        Blob: function Blob() {},
        URL: {},
        AdminAPI: {
          async call(action, params) {
            apiCalls.push({ action, params });
            if (action === 'get_settings') {
              return { ok: true, settings: Object.assign({}, initialSettings) };
            }
            if (action === 'get_logs') {
              return {
                ok: true,
                logs: [],
                pagination: { page: 1, pageSize: 15, totalItems: 0, totalPages: 1 },
              };
            }
            if (action === 'save_settings') {
              return { ok: true };
            }
            return { ok: true };
          },
        },
        App: {
          async renderRoute() { renderRouteCalls += 1; },
        },
        document: {
          getElementById(id) { return elements.has(id) ? elements.get(id) : null; },
          createElement(tag) { return makeEl(tag); },
          querySelectorAll(selector) {
            if (selector === '.format-btn') return formatButtons;
            return [];
          },
        },
      });

      vm.runInContext(dateSource, ctx, { filename: 'web/shared/date.js' });
      vm.runInContext(uiSource, ctx, { filename: 'web/admin/js/ui.js' });
      ctx.__onToast = (message, isError) => { toasts.push({ message, isError: !!isError }); };
      vm.runInContext('UI.showToast = __onToast;', ctx);
      vm.runInContext(systemSource + '\nglobalThis.__systemView = AdminViews.system;', ctx, {
        filename: 'web/admin/js/views/system.js',
      });
      return {
        view: ctx.__systemView,
        rootEl,
        elements,
        apiCalls,
        toasts,
        getHtml: () => rootHtml,
        getRenderRouteCalls: () => renderRouteCalls,
      };
    }

    // 1) Renders strict 24-hour controls (no <input type="time">), Lead Time, Earliest Time, and helper copy
    {
      const h = makeSystemHarness({
        enabled: 'TRUE',
        notify_time: '8:30:00',
        notify_lead_hours: '2',
        notify_earliest_time: '4:05:00',
        logs_retention_days: '90',
        notion_database_id: '0123456789abcdef0123456789abcdef',
        line_group_id: 'C0123456789abcdef0123456789abcdef',
        admin_staff: 'สมชาย ใจดี',
        message_format: 'flex',
        _version: 'ver-1',
      });
      await h.view.render(h.rootEl, () => false);
      const html = h.getHtml();

      assert(!/<input\b[^>]*\btype\s*=\s*["']?time\b/i.test(html),
        'System Settings UI must not render native <input type="time">');
      assert(!/\b(AM|PM)\b/.test(html),
        'System Settings UI must not contain AM/PM markers');

      // Explicit 24-hour selects for both Default Notify Time and Earliest Notify Time
      assert(h.elements.has('f-time-hour') && h.elements.has('f-time-minute'),
        'Default Notify Time must render 24-hour hour/minute controls (f-time-hour, f-time-minute)');
      assert(h.elements.has('f-earliest-hour') && h.elements.has('f-earliest-minute'),
        'Earliest Notify Time must render 24-hour hour/minute controls (f-earliest-hour, f-earliest-minute)');
      assert(h.elements.has('f-lead-hours'),
        'Lead Time field (f-lead-hours) must be rendered');
      assert(html.includes('<option value="00">00</option>') && html.includes('<option value="23">23</option>') &&
        html.includes('<option value="59">59</option>'),
        '24-hour time selectors must provide 00-23 hours and 00-59 minutes');
      assert(html.includes('24 ชม.') && html.includes('15 นาที'),
        'System Settings helper copy must mention 24-hour Thailand time and 15-minute morning-window polling');
      assert(/0.*ปิด|ปิด.*0/.test(html),
        'Lead Time helper copy must explain that 0 disables early shifting');

      assert(h.elements.get('f-time-hour') && h.elements.get('f-time-hour').value === '08',
        'f-time-hour should be populated with 08; got=' + String(h.elements.get('f-time-hour') && h.elements.get('f-time-hour').value));
      assert(h.elements.get('f-time-minute') && h.elements.get('f-time-minute').value === '30',
        'f-time-minute should be populated with 30; got=' + String(h.elements.get('f-time-minute') && h.elements.get('f-time-minute').value));
      assert(h.elements.get('f-lead-hours') && h.elements.get('f-lead-hours').value === '2',
        'f-lead-hours should be populated with 2; got=' + String(h.elements.get('f-lead-hours') && h.elements.get('f-lead-hours').value));
      assert(h.elements.get('f-earliest-hour') && h.elements.get('f-earliest-hour').value === '04',
        'f-earliest-hour should be populated with 04; got=' + String(h.elements.get('f-earliest-hour') && h.elements.get('f-earliest-hour').value));
      assert(h.elements.get('f-earliest-minute') && h.elements.get('f-earliest-minute').value === '05',
        'f-earliest-minute should be populated with 05; got=' + String(h.elements.get('f-earliest-minute') && h.elements.get('f-earliest-minute').value));

      // Client-side validation rejects invalid Lead Time and earliest > default while active
      const saveCallCount = () => h.apiCalls.filter(c => c.action === 'save_settings').length;

      if (h.elements.has('f-lead-hours') && h.elements.has('f-time-hour') && h.elements.has('f-earliest-hour')) {
        for (const badLead of ['-1', '13', '1.5', 'abc']) {
          h.toasts.length = 0;
          h.elements.get('f-lead-hours').value = badLead;
          await h.view.save();
          assert(saveCallCount() === 0, 'invalid lead "' + badLead + '" must not call save_settings');
          assert(h.toasts.length === 1 && h.toasts[0].isError === true,
            'invalid lead "' + badLead + '" must show an error toast');
          const leadErr = h.elements.get('f-lead-hours-error');
          assert(leadErr && !leadErr.classList.contains('hidden') && leadErr.textContent.length > 0,
            'invalid lead "' + badLead + '" must show inline field error');
        }

        // Earliest > Default when Lead Time > 0 must be rejected
        h.toasts.length = 0;
        h.elements.get('f-lead-hours').value = '2';
        h.elements.get('f-time-hour').value = '08';
        h.elements.get('f-time-minute').value = '00';
        h.elements.get('f-earliest-hour').value = '08';
        h.elements.get('f-earliest-minute').value = '01';
        await h.view.save();
        assert(saveCallCount() === 0, 'earliest > default while active must not call save_settings');
        assert(h.toasts.length === 1 && h.toasts[0].isError === true,
          'earliest > default while active must show an error toast');
        const earliestErr = h.elements.get('f-earliest-error');
        assert(earliestErr && !earliestErr.classList.contains('hidden') && earliestErr.textContent.length > 0,
          'earliest > default must show inline field error');

        // Valid active save clears inline errors and sends exact save_settings payload
        h.toasts.length = 0;
        h.elements.get('f-lead-hours').value = '3';
        h.elements.get('f-time-hour').value = '08';
        h.elements.get('f-time-minute').value = '00';
        h.elements.get('f-earliest-hour').value = '04';
        h.elements.get('f-earliest-minute').value = '30';
        await h.view.save();
        assert(earliestErr && earliestErr.classList.contains('hidden'),
          'valid save must clear previous inline error');
        const saveCalls = h.apiCalls.filter(c => c.action === 'save_settings');
        assert(saveCalls.length === 1, 'valid save must call save_settings once; calls=' + saveCalls.length);
        if (saveCalls.length === 1) {
          const sent = JSON.parse(saveCalls[0].params.data);
          assert(sent.notify_time === '08:00', 'payload notify_time should be 08:00; got=' + String(sent.notify_time));
          assert(sent.notify_lead_hours === '3', 'payload notify_lead_hours should be 3; got=' + String(sent.notify_lead_hours));
          assert(sent.notify_earliest_time === '04:30', 'payload notify_earliest_time should be 04:30; got=' + String(sent.notify_earliest_time));
          assert(sent._version === 'ver-1', 'payload must preserve _version');
          assert(h.toasts.some(t => !t.isError && t.message.includes('15 นาที')),
            'success toast should describe 15-minute polling schedule');
        }

        // Disabled Lead Time ('0') allows earliest > default and sends '0'
        h.toasts.length = 0;
        h.elements.get('f-lead-hours').value = '0';
        h.elements.get('f-time-hour').value = '08';
        h.elements.get('f-time-minute').value = '00';
        h.elements.get('f-earliest-hour').value = '09';
        h.elements.get('f-earliest-minute').value = '00';
        await h.view.save();
        const afterDisabledCalls = h.apiCalls.filter(c => c.action === 'save_settings');
        assert(afterDisabledCalls.length === 2, 'disabled lead=0 with earliest > default must be allowed');
        if (afterDisabledCalls.length === 2) {
          const sent = JSON.parse(afterDisabledCalls[1].params.data);
          assert(sent.notify_lead_hours === '0', 'disabled payload must send notify_lead_hours=0');
          assert(sent.notify_earliest_time === '09:00', 'disabled payload must send notify_earliest_time=09:00');
        }

        // Disabled blank Lead Time ('') is also allowed
        h.toasts.length = 0;
        h.elements.get('f-lead-hours').value = '';
        await h.view.save();
        const afterBlankCalls = h.apiCalls.filter(c => c.action === 'save_settings');
        assert(afterBlankCalls.length === 3, 'blank lead must be allowed');
        if (afterBlankCalls.length === 3) {
          const sent = JSON.parse(afterBlankCalls[2].params.data);
          assert(sent.notify_lead_hours === '', 'blank lead payload must send empty string');
        }
      }
    }

    // 2) Explicit '0' lead hours from server is preserved in the form (not reset to default 2)
    {
      const h = makeSystemHarness({
        enabled: 'TRUE',
        notify_time: '03:30',
        notify_lead_hours: '0',
        _version: 'ver-2',
      });
      await h.view.render(h.rootEl, () => false);
      assert(h.elements.get('f-lead-hours') && h.elements.get('f-lead-hours').value === '0',
        'explicit server notify_lead_hours=0 must stay 0 in input');
      assert(h.elements.get('f-earliest-hour') && h.elements.get('f-earliest-hour').value === '03' &&
        h.elements.get('f-earliest-minute') && h.elements.get('f-earliest-minute').value === '30',
        'missing server notify_earliest_time with 03:30 default should clamp to 03:30');
    }

    if (systemFailures.length) {
      fail('Seam 3 Admin System Settings UI contract failed: ' + systemFailures.join('; '));
    }
  }

  // --------------------------------------------------------
  // Seam 3 — Admin Overview UI (24h Default Notify Time + dynamic timing summary)
  // --------------------------------------------------------
  {
    const dateSource = fs.readFileSync(
      path.join(root, 'web/shared/date.js'),
      'utf8'
    );
    const uiSource = fs.readFileSync(
      path.join(root, 'web/admin/js/ui.js'),
      'utf8'
    );
    const overviewSource = fs.readFileSync(
      path.join(root, 'web/admin/js/views/overview.js'),
      'utf8'
    );
    const overviewFailures = [];
    const assert = (cond, msg) => { if (!cond) overviewFailures.push(msg); };

    async function renderOverview(settings, runtimeHealth) {
      let renderedHtml = '';
      const rootEl = {
        get innerHTML() { return renderedHtml; },
        set innerHTML(val) { renderedHtml = String(val); },
        querySelectorAll() { return []; },
      };
      const ctx = vm.createContext({
        console,
        setTimeout() { return 1; },
        clearTimeout() {},
        Blob: function Blob() {},
        URL: {},
        document: {
          getElementById() { return null; },
          createElement() { return {}; },
        },
        AdminAPI: {
          async call(action) {
            if (action !== 'get_overview') throw new Error('unexpected action ' + action);
            const payload = {
              ok: true,
              log: null,
              counts: {
                staff: 10,
                registered: 8,
                groups: 3,
                upcomingHolidays: 2,
                quotaProfiles: 12,
                balances: 4,
              },
              settings: Object.assign({
                enabled: 'TRUE',
                notify_time: '08:30',
                notify_lead_hours: '2',
                notify_earliest_time: '04:00',
                message_format: 'flex',
              }, settings || {}),
            };
            if (runtimeHealth) payload.runtimeHealth = runtimeHealth;
            return payload;
          },
        },
        location: { hash: '#/overview' },
      });
      vm.runInContext(dateSource, ctx, { filename: 'web/shared/date.js' });
      vm.runInContext(uiSource, ctx, { filename: 'web/admin/js/ui.js' });
      vm.runInContext(overviewSource + '\nglobalThis.__overviewView = AdminViews.overview;', ctx, {
        filename: 'web/admin/js/views/overview.js',
      });
      await ctx.__overviewView.render(rootEl, () => false);
      return renderedHtml;
    }

    // 1) Active dynamic timing shows Default Notify Time, Lead Time, and Earliest Notify Time in 24h HH:mm
    const activeHtml = await renderOverview({
      notify_time: '8:30',
      notify_lead_hours: '2',
      notify_earliest_time: '4:00',
    });
    assert(activeHtml.includes('08:30'),
      'Overview must render normalized 24h Default Notify Time (08:30)');
    assert(activeHtml.includes('2 ชม.') && activeHtml.includes('04:00'),
      'Overview must render active Lead Time (2 ชม.) and 24h Earliest Notify Time (04:00)');
    assert(!/\b(AM|PM)\b/.test(activeHtml),
      'Overview must not render AM/PM');

    // 2) Disabled Lead Time ('0') shows disabled state
    const disabledZeroHtml = await renderOverview({
      notify_time: '08:30',
      notify_lead_hours: '0',
      notify_earliest_time: '04:00',
    });
    assert(disabledZeroHtml.includes('08:30'),
      'Overview (disabled=0) must still render Default Notify Time 08:30');
    assert(disabledZeroHtml.includes('ปิดอยู่') && !disabledZeroHtml.includes('04:00'),
      'Overview (disabled=0) must indicate dynamic shifting is disabled without showing active earliest time');

    // 3) Disabled blank Lead Time ('') shows disabled state
    const disabledBlankHtml = await renderOverview({
      notify_time: '08:30',
      notify_lead_hours: '',
      notify_earliest_time: '',
    });
    assert(disabledBlankHtml.includes('ปิดอยู่'),
      'Overview (disabled=blank) must indicate dynamic shifting is disabled');

    // 4) Out-of-range or invalid sheet values must be surfaced as invalid, not active
    const invalidLeadHtml = await renderOverview({
      notify_time: '08:30',
      notify_lead_hours: '15',
      notify_earliest_time: '04:00',
    });
    assert(invalidLeadHtml.includes('ค่าตั้งค่าไม่ถูกต้อง') && !invalidLeadHtml.includes('15 ชม.'),
      'Overview must flag out-of-range lead hours (15) as invalid');

    const invalidEarliestHtml = await renderOverview({
      notify_time: '08:00',
      notify_lead_hours: '2',
      notify_earliest_time: '09:00',
    });
    assert(invalidEarliestHtml.includes('ค่าตั้งค่าไม่ถูกต้อง') && !invalidEarliestHtml.includes('09:00'),
      'Overview must flag earliest > default while active as invalid');

    // 5) Missing trigger runtimeHealth copy reflects 15-minute morning-window polling
    const missingTriggerHtml = await renderOverview({}, {
      healthy: false,
      configReady: true,
      triggerInstalled: false,
    });
    assert(missingTriggerHtml.includes('15 นาที'),
      'Overview missing-trigger alert must reflect 15-minute polling trigger');

    if (overviewFailures.length) {
      fail('Seam 3 Admin Overview UI contract failed: ' + overviewFailures.join('; '));
    }
  }

  console.log(
    'PASS testAdminRuntimeReliability'
  );
}

run().catch(err => {
  console.error(
    'FAIL testAdminUi: ' +
      String(
        err &&
        (err.stack || err)
      )
  );

  process.exitCode = 1;
});
