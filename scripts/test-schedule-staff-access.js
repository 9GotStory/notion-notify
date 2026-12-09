// Serve the repository with compiled LIFF styles, then run via playwright-cli run-code --filename.
async page => {
  const origin = new URL(page.url()).origin;
  const entry = origin + '/web/schedule/';
  const api = origin + '/fixture/schedule';
  const date = '2026-12-08';
  const task = { date, time: '08:30', title: 'งานสาธารณะทดสอบ', location: 'ห้องประชุมทดสอบ' };
  const monthBounds = { back: -1, fwd: 6 };
  const publicTask = page.getByRole('heading', { name: task.title });
  const agenda = page.getByRole('region', { name: 'รายการตารางงาน' });
  const badge = page.locator('#modeBadgeText');
  const guidance = page.locator('#staffPrompt');
  const requests = [];
  let releaseSdk;
  let sdkRequested = false;
  let sdkMode = 'paused';
  let authorization = 'UNREGISTERED';
  let releaseCheck;
  let holdCheck = false;
  let releaseNeighbor;
  let holdNeighbor = false;
  const staffName = 'พิม ทดสอบ';
  const staffDetails = 'รายละเอียดภายในทดสอบ';
  const staffOnly = page.getByText(/พิม ทดสอบ|รายละเอียดภายในทดสอบ|วันเกิดทดสอบ|ชนวันลา/);
  const assigneeOnLeave = name => agenda.getByText(name + ' · ลา', { exact: true });
  const token = 'synthetic-staff-session';
  const replacementToken = 'synthetic-replacement-session';
  const replacementName = 'นิด ทดสอบ';
  const latestToken = 'synthetic-latest-session';
  const latestName = 'สม ทดสอบ';
  const pausedReads = new Map();
  const signIn = page.getByRole('button', { name: 'เข้าสู่ระบบ LINE' });
  const retry = page.getByRole('button', { name: 'ตรวจสิทธิ์อีกครั้ง' });

  function pauseMonth(month, accessToken) {
    let release;
    pausedReads.set(month + ':' + accessToken, new Promise(resolve => { release = resolve; }));
    const matches = request => request.url() === api &&
      request.postDataJSON().month === month && request.postDataJSON().accessToken === accessToken;
    return { release, matches, requested: page.waitForRequest(matches) };
  }

  function setLineToken(value, eventName = 'focus') {
    return page.evaluate(({ value, eventName }) => {
      window.syntheticAccessToken = value;
      window.dispatchEvent(new Event(eventName));
    }, { value, eventName });
  }

  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date('2026-12-08T03:00:00Z'));
  await page.setViewportSize({ width: 390, height: 680 });
  await page.route(entry, async route => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace('__SCHEDULE_LIFF_ID__', '1234567890-synthetic')
      .replace('__API_URL__', api);
    await route.fulfill({ response, body });
  });
  await page.route('**/web/liff-form/sdk.js', async route => {
    sdkRequested = true;
    if (sdkMode === 'paused') {
      await new Promise(resolve => { releaseSdk = resolve; });
      return route.abort();
    }
    return route.fulfill({ contentType: 'application/javascript', body: `
      window.syntheticAccessToken = '${token}';
      window.liff = {
        init: () => new Promise((resolve, reject) => {
          window.finishSyntheticInit = resolve;
          window.failSyntheticInit = () => reject(new Error('Synthetic LIFF init failure'));
        }),
        isLoggedIn: () => true,
        getAccessToken: () => window.syntheticAccessToken,
        isInClient: () => false,
        logout: () => { window.syntheticLogout = true; },
        login: () => { window.syntheticLogin = true; },
      };
    ` });
  });
  await page.route(api, async route => {
    const request = route.request().postDataJSON();
    requests.push(request);
    const assignee = { [token]: staffName, [replacementToken]: replacementName, [latestToken]: latestName }[request.accessToken];
    let authCode = assignee ? authorization : '';
    if (request.accessToken === token && request.month === '2026-11' && holdNeighbor) {
      holdNeighbor = false;
      authCode = await new Promise(resolve => { releaseNeighbor = resolve; });
    }
    if (request.accessToken === token && request.month === '2026-12' && holdCheck) {
      holdCheck = false;
      await new Promise(resolve => { releaseCheck = resolve; });
    }
    const key = request.month + ':' + request.accessToken;
    const paused = pausedReads.get(key);
    if (paused) {
      pausedReads.delete(key);
      authCode = (await paused) ?? authCode;
    }
    const full = !!assignee && authCode === '';
    if (!full && request.month === '2026-10') {
      return route.fulfill({ json: { ok: false, error: 'ดูได้ย้อนหลัง 1 เดือน และล่วงหน้าไม่เกิน 6 เดือน' } });
    }
    const monthTask = request.month === '2027-02'
      ? { ...task, date: request.month + '-08', title: 'งานเดือนกุมภาพันธ์' }
      : request.month === '2026-12' ? task : null;
    return route.fulfill({ json: {
      ok: true, month: request.month, full, viewMonths: full ? { back: -12, fwd: 12 } : monthBounds,
      items: monthTask ? [
        full ? { ...monthTask, assignees: assignee, assigneesOnLeave: [assignee],
          details: assignee === staffName ? staffDetails : 'ข้อมูลของเซสชันใหม่' } : monthTask,
        ...(full ? [{ date: monthTask.date, title: 'วันเกิดทดสอบ', isBirthday: true }] : []),
      ] : [],
      leaves: full && monthTask ? [{ date: monthTask.date, name: assignee, type: 'ลาพักผ่อน' }] : [],
      ...(authCode ? { authCode } : {}),
    } });
  });

  await page.goto(entry, { waitUntil: 'commit' });
  try {
    await publicTask.waitFor({ timeout: 2500 });
    if (!sdkRequested || requests[0]?.accessToken || requests[0]?.month !== '2026-12') {
      throw new Error('The first month must load publicly with the SDK download still paused');
    }
    if (await badge.innerText() === 'เจ้าหน้าที่') throw new Error('Staff View requires authorization');
  } finally {
    releaseSdk?.();
  }
  await guidance.filter({ hasText: /เชื่อมต่อ LINE ไม่สำเร็จ/ }).waitFor();
  await page.getByRole('button', { name: 'เชื่อมต่อ LINE ใหม่' }).waitFor();
  const lineLink = page.getByRole('link', { name: 'เปิดตารางงานใน LINE' });
  await lineLink.waitFor();
  if (await lineLink.getAttribute('href') !== 'https://liff.line.me/1234567890-synthetic') {
    throw new Error('The recovery route must use the configured Schedule LIFF app');
  }
  await publicTask.waitFor();

  sdkMode = 'loaded';
  await page.getByRole('button', { name: 'เชื่อมต่อ LINE ใหม่' }).click();
  await page.waitForFunction(() => typeof window.failSyntheticInit === 'function');
  await page.evaluate(() => window.failSyntheticInit());
  await guidance.filter({ hasText: /เชื่อมต่อ LINE ไม่สำเร็จ/ }).waitFor();
  await publicTask.waitFor();

  const start = requests.length;
  await page.getByRole('button', { name: 'เชื่อมต่อ LINE ใหม่' }).click();
  await publicTask.waitFor();
  await page.waitForFunction(() => typeof window.finishSyntheticInit === 'function');
  if (requests.slice(start).some(request => request.accessToken)) {
    throw new Error('Public View must load before LIFF initialization completes');
  }
  await guidance.filter({ hasText: /ใช้เวลานานกว่าปกติ/ }).waitFor({ timeout: 8000 });
  await publicTask.waitFor();

  holdCheck = true;
  await page.evaluate(() => window.finishSyntheticInit());
  await badge.getByText('กำลังตรวจสิทธิ์…', { exact: true }).waitFor();
  await publicTask.waitFor();
  await guidance.filter({ hasText: /ตรวจสิทธิ์เจ้าหน้าที่ใช้เวลานาน/ }).waitFor({ timeout: 8000 });
  await lineLink.waitFor();
  if (await page.getByRole('status', { name: 'กำลังโหลดตารางงาน' }).isVisible()) {
    throw new Error('Staff permission checks must not turn on schedule-data loading');
  }
  await page.getByRole('button', { name: 'เชื่อมต่อ LINE ใหม่' }).focus();
  releaseCheck();
  const register = page.getByRole('link', { name: 'ลงทะเบียนเจ้าหน้าที่' });
  await register.waitFor();
  if (!await register.evaluate(link => link === document.activeElement)) {
    throw new Error('A completed staff check must move keyboard focus to registration when the reconnect button disappears');
  }
  await publicTask.waitFor();

  await retry.press('Enter');
  await register.waitFor();
  if (!await retry.evaluate(button => button === document.activeElement)) {
    throw new Error('A retry that still requires registration must return focus to the retry button');
  }

  authorization = 'LINE_UNAVAILABLE';
  await retry.press('Enter');
  await guidance.filter({ hasText: /ตรวจสิทธิ์เจ้าหน้าที่ไม่สำเร็จ/ }).waitFor();
  if (!await retry.evaluate(button => button === document.activeElement)) {
    throw new Error('A failed staff retry must return keyboard focus to the retry button');
  }
  await publicTask.waitFor();

  authorization = '';
  holdNeighbor = true;
  const recheck = page.waitForRequest(request => request.url() === api &&
    request.postDataJSON().month === '2026-12' && request.postDataJSON().accessToken === token);
  await retry.click();
  await recheck;
  await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
  await assigneeOnLeave(staffName).waitFor();
  await agenda.getByText('งานที่ชนวันลา 1 งาน', { exact: true }).waitFor();
  if (!await agenda.evaluate(region => region === document.activeElement)) {
    throw new Error('A successful retry must leave keyboard focus in the agenda when staff recovery controls disappear');
  }

  await page.getByRole('navigation', { name: 'สัปดาห์ที่แสดง' }).getByRole('button', { name: /มีวันลา/ }).waitFor();
  await page.getByText('ผู้ลาอนุมัติแล้ว · 1 คน', { exact: true }).waitFor();
  await page.getByRole('button', { name: /ดูรายละเอียด/ }).click();
  await page.getByText(staffDetails, { exact: false }).waitFor();

  if (!releaseNeighbor) throw new Error('Expected a pending authenticated neighbor request');
  holdCheck = true;
  const refresh = page.waitForRequest(request => request.url() === api &&
    request.postDataJSON().month === '2026-12' && request.postDataJSON().accessToken === token);
  await page.getByRole('button', { name: 'รีเฟรชตารางงาน' }).click();
  await refresh;
  releaseNeighbor('UNAUTHORIZED');
  await guidance.filter({ hasText: /เซสชัน LINE หมดอายุ/ }).waitFor({ timeout: 3000 });
  await publicTask.waitFor();
  await badge.getByText('มุมมองทั่วไป', { exact: true }).waitFor();

  await page.evaluate(() => {
    window.staffAppearedInPublic = false;
    const observePublic = () => {
      const isPublic = document.getElementById('modeBadgeText').textContent === 'มุมมองทั่วไป';
      if (!isPublic) {
        window.staffAppearedInPublic = true;
        return;
      }
      const surfaces = document.querySelectorAll('#viewList, #scheduleWeek, #miniCal, #filterChips');
      for (const surface of surfaces) {
        if (/พิม ทดสอบ|รายละเอียดภายในทดสอบ|วันเกิดทดสอบ|ผู้ลาอนุมัติแล้ว|มีวันลา|ชนวันลา/.test(surface.innerHTML)) {
          window.staffAppearedInPublic = true;
        }
      }
    };
    observePublic();
    new MutationObserver(observePublic).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  const lateResponse = page.waitForResponse(response => response.url() === api &&
    response.request().postDataJSON().month === '2026-12' && response.request().postDataJSON().accessToken === token);
  releaseCheck();
  const lateData = await (await lateResponse).json();
  if (!lateData.full || lateData.items[0]?.assigneesOnLeave?.[0] !== staffName) {
    throw new Error('The delayed authorized response must contain a conflict for the selected day');
  }
  // A subsequent public refresh must use the public projection and send no rejected token.
  const publicRefresh = page.waitForRequest(request => request.url() === api && request.postDataJSON().month === '2026-12');
  await page.getByRole('button', { name: 'รีเฟรชตารางงาน' }).click();
  if ((await publicRefresh).postDataJSON().accessToken) {
    throw new Error('A rejected credential must never be sent again');
  }
  await publicTask.waitFor();
  const week = page.getByRole('navigation', { name: 'สัปดาห์ที่แสดง' });
  if (await page.evaluate(() => window.staffAppearedInPublic) || await staffOnly.count() || await week.getByRole('button', { name: /มีวันลา/ }).count() ||
      await page.getByRole('button', { name: /ดูรายละเอียด/ }).count()) {
    throw new Error('Public View contains stale staff rows, markers, names, counts or details');
  }
  await signIn.click();
  await page.waitForFunction(() => window.syntheticLogout && window.syntheticLogin);
  // The Staff-only month range error omits authCode. The viewer must restore
  // the public agenda and let the current-month check identify registration status.
  authorization = '';
  await page.goto(entry);
  await page.waitForFunction(() => typeof window.finishSyntheticInit === 'function');
  const prefetched = ['2026-11', '2027-01'].map(month => page.waitForResponse(response =>
    response.url() === api && response.request().postDataJSON().month === month &&
    response.request().postDataJSON().accessToken === token));
  await page.evaluate(() => window.finishSyntheticInit());
  await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
  await Promise.all(prefetched);
  authorization = 'UNREGISTERED';
  await page.getByRole('button', { name: 'ธันวาคม 2569' }).click();
  await page.getByRole('button', { name: 'ตุลาคม 2569', exact: true }).click();
  await page.getByRole('link', { name: 'ลงทะเบียนเจ้าหน้าที่' }).waitFor();
  await publicTask.waitFor();

  // LIFF can expose a replacement credential when the retained page regains focus.
  authorization = '';
  await page.goto(entry);
  await page.waitForFunction(() => typeof window.finishSyntheticInit === 'function');
  await page.evaluate(() => window.finishSyntheticInit());
  await assigneeOnLeave(staffName).waitFor();

  const replacement = pauseMonth('2026-12', replacementToken);
  try {
    await setLineToken(replacementToken);
    await replacement.requested;
    await badge.getByText('กำลังตรวจสิทธิ์…', { exact: true }).waitFor();
    await publicTask.waitFor();
    if (await staffOnly.count() || await week.getByRole('button', { name: /มีวันลา/ }).count() || await signIn.isVisible()) {
      throw new Error('A replacement credential must keep the public agenda visible without old staff data or an expired-session prompt');
    }
  } finally {
    replacement.release();
  }
  await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
  await assigneeOnLeave(replacementName).waitFor();
  if (await page.getByText(staffName).count() || await page.evaluate(() => window.syntheticLogout)) {
    throw new Error('Rechecking a replacement credential must not restore the prior session or sign the reader out');
  }

  await setLineToken('');
  await signIn.waitFor();
  await publicTask.waitFor();
  const pendingDenial = pauseMonth('2027-01', replacementToken);
  const returningSession = page.waitForRequest(request => request.url() === api &&
    request.postDataJSON().month === '2026-12' && request.postDataJSON().accessToken === replacementToken);
  await setLineToken(replacementToken, 'pageshow');
  await returningSession;
  await assigneeOnLeave(replacementName).waitFor();
  await pendingDenial.requested;

  // An old Staff View month read and a superseded staff check must not hold
  // up the public projection or authorization for the newest credential.
  const february = '2027-02';
  const oldMonth = pauseMonth(february, replacementToken);
  await page.getByRole('button', { name: 'ธันวาคม 2569' }).click();
  await page.getByRole('button', { name: 'กุมภาพันธ์ 2570', exact: true }).click();
  await oldMonth.requested;

  try {
    pendingDenial.release('UNAUTHORIZED');
    await signIn.waitFor();
    await agenda.getByRole('heading', { name: 'งานเดือนกุมภาพันธ์' }).waitFor();
  } catch (error) {
    oldMonth.release();
    throw error;
  }

  const intermediate = pauseMonth(february, token);
  try {
    await setLineToken(token);
    await intermediate.requested;
    await agenda.getByRole('heading', { name: 'งานเดือนกุมภาพันธ์' }).waitFor();
    await badge.getByText('กำลังตรวจสิทธิ์…', { exact: true }).waitFor();

    const latest = pauseMonth(february, latestToken);
    try {
      await setLineToken(latestToken, 'pageshow');
      await latest.requested;
      const staleResponses = [oldMonth, intermediate].map(read =>
        page.waitForResponse(response => read.matches(response.request())));
      oldMonth.release();
      intermediate.release();
      for (const response of await Promise.all(staleResponses)) await response.finished();
      await badge.getByText('กำลังตรวจสิทธิ์…', { exact: true }).waitFor();
      if (await staffOnly.count() || await page.getByText(replacementName).count() ||
          await week.getByRole('button', { name: /มีวันลา/ }).count()) {
        throw new Error('A superseded session must not replace the visible public projection');
      }
    } finally {
      latest.release();
    }
    await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
    await assigneeOnLeave(latestName).waitFor();
  } finally {
    oldMonth.release();
    intermediate.release();
  }

  // A recovery action can disappear while the public agenda is loading.
  await setLineToken('');
  await signIn.waitFor();
  const publicRead = pauseMonth('2027-04', undefined);
  await page.getByRole('button', { name: 'กุมภาพันธ์ 2570' }).click();
  await page.getByRole('button', { name: 'เมษายน 2570', exact: true }).click();
  await publicRead.requested;
  try {
    await signIn.focus();
    await setLineToken(latestToken);
    if (!await page.getByRole('main').evaluate(main => main === document.activeElement)) {
      throw new Error('The schedule region must retain focus when recovery disappears before the agenda is ready');
    }
  } finally {
    publicRead.release();
  }
  await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();

  return 'PASS Public View during SDK setup, staff access checks, keyboard recovery, credential rotation and late responses';
}
