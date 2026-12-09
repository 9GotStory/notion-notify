// Serve the repository with compiled LIFF styles and run with playwright-cli run-code --filename.
async page => {
  const origin = new URL(page.url()).origin;
  const entry = origin + '/web/schedule/';
  const api = origin + '/fixture/schedule';
  const date = '2026-12-08';
  const publicTask = { date, time: '09:00', title: 'ประชุมทีม' };
  const previousDayTask = { date: '2026-12-07', time: '10:00', title: 'ประชุมบ้านหนุน' };
  const otherTask = { date: previousDayTask.date, title: 'จัดเตรียมสถานที่' };
  const novemberTask = { date: '2026-11-30', title: 'ประชุมเดือนพฤศจิกายน' };
  const octoberTask = { date: '2026-10-21', title: 'ประชุมเดือนตุลาคม' };
  const staffName = 'เจ้าหน้าที่ทดสอบ';
  const privateNote = 'บันทึกภายในทดสอบ';
  const token = 'synthetic-refresh-session';
  const agenda = page.getByRole('region', { name: 'รายการตารางงาน' });
  const heading = title => agenda.getByRole('heading', { name: title, exact: true });
  const refresh = page.getByRole('button', { name: 'รีเฟรชตารางงาน', exact: true });
  const search = page.getByRole('searchbox', { name: 'ค้นหาตารางงาน' });
  const category = page.locator('summary').filter({ hasText: 'กรองตามประเภท' });
  const week = page.getByRole('navigation', { name: 'สัปดาห์ที่แสดง' });
  const selectedDay = week.getByRole('button', { name: /วันจันทร์.*7 ธ.ค./, pressed: true });
  const stale = page.getByText('อัปเดตตารางงานไม่สำเร็จ กำลังแสดงข้อมูลเดิม', { exact: true });
  const retryRefresh = page.getByRole('button', { name: 'ลองอัปเดตอีกครั้ง', exact: true });

  function check(condition, message) {
    if (!condition) throw new Error(message);
  }

  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 390, height: 700 });
  await page.clock.setFixedTime(new Date('2026-12-08T03:00:00Z'));
  await page.route(entry, async route => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace('__SCHEDULE_LIFF_ID__', '1234567890-synthetic')
      .replace('__API_URL__', api);
    await route.fulfill({ response, body });
  });
  let lineAvailable = false;
  await page.route('**/web/liff-form/sdk.js', route => lineAvailable
    ? route.fulfill({
      contentType: 'application/javascript',
      body: `window.syntheticStaffToken = '${token}';
        window.liff = {
          init: async () => {},
          isLoggedIn: () => !!window.syntheticStaffToken,
          getAccessToken: () => window.syntheticStaffToken,
        };`,
    })
    : route.abort());

  let scheduleUnavailable = true;
  let staffReadUnavailable = false;
  let publicNovemberUnavailable = false;
  let authFailure = '';
  let pauseStaffRefresh;
  let taskTitle = previousDayTask.title;
  await page.route(api, async route => {
    const { month, accessToken } = route.request().postDataJSON();
    const full = accessToken === token;
    if (full && month === date.slice(0, 7) && pauseStaffRefresh) await pauseStaffRefresh;
    if (full && authFailure) {
      return route.fulfill({ json: { ok: false, code: 'UPSTREAM_ERROR', authCode: authFailure } });
    }
    if (scheduleUnavailable || (full && staffReadUnavailable) ||
        (!full && month === '2026-11' && publicNovemberUnavailable)) {
      return route.fulfill({ status: 503, json: { ok: false, code: 'UPSTREAM_ERROR' } });
    }
    const firstTask = full
      ? { ...publicTask, assignees: staffName, assigneesOnLeave: [staffName], notes: privateNote }
      : publicTask;
    return route.fulfill({ json: {
      ok: true, month, full,
      viewMonths: full ? { back: -12, fwd: 12 } : { back: -1, fwd: 6 },
      items: [firstTask, { ...previousDayTask, title: taskTitle }, otherTask, novemberTask, ...(full ? [octoberTask] : [])]
        .filter(item => item.date.startsWith(month)),
      leaves: full && date.startsWith(month) ? [{ date, name: staffName, type: 'ลาพักผ่อน' }] : [],
      ...(full ? { viewer: staffName } : {}),
    } });
  });

  await page.goto(entry);
  const lineError = page.getByText('เชื่อมต่อ LINE ไม่สำเร็จ', { exact: true });
  const retry = page.getByRole('button', { name: 'ลองใหม่', exact: true });
  await lineError.waitFor();
  await retry.waitFor();
  check(!await agenda.isVisible(), 'An initial error must not be shown as an empty agenda or zero matches');

  scheduleUnavailable = false;
  await retry.press('Enter');
  await heading(publicTask.title).waitFor();
  check(await agenda.evaluate(region => region === document.activeElement),
    'Successful keyboard retry must return focus to the recovered agenda');
  check(await lineError.isVisible(), 'Schedule recovery must leave independent LINE guidance visible');

  await week.getByRole('button', { name: /วันพุธ.*9 ธ.ค./ }).click();
  await agenda.getByText('ไม่มีรายการตามตารางในวันที่เลือก', { exact: true }).waitFor();
  await week.getByRole('button', { name: /วันจันทร์.*7 ธ.ค./ }).click();
  await search.fill('บ้านหนุน');
  await category.click();
  await page.getByRole('button', { name: /^เฉพาะงาน/ }).click();

  scheduleUnavailable = true;
  await refresh.press('Enter');
  await heading(previousDayTask.title).waitFor();
  await stale.waitFor();
  await selectedDay.waitFor();
  check(await search.inputValue() === 'บ้านหนุน', 'Failed refresh must retain the current query');
  check(!await heading(otherTask.title).count(), 'Stale rows must remain filtered');
  check(await lineError.isVisible(), 'LINE and stale schedule states must be visible together');
  await category.click();
  await page.getByRole('button', { name: /^เฉพาะงาน/, pressed: true }).waitFor();

  scheduleUnavailable = false;
  taskTitle = 'ประชุมบ้านหนุน (อัปเดต)';
  await retryRefresh.press('Enter');
  await heading(taskTitle).waitFor();
  await stale.waitFor({ state: 'hidden' });
  await selectedDay.waitFor();
  check(await search.inputValue() === 'บ้านหนุน', 'Successful in-place retry must keep the query');
  check(await agenda.evaluate(region => region === document.activeElement), 'Stale retry must restore agenda focus');
  await category.click();
  await page.getByRole('button', { name: /^เฉพาะงาน/, pressed: true }).waitFor();
  await search.fill('ไม่มีคำนี้');
  await agenda.getByText('ไม่พบรายการที่ตรงกับตัวกรอง', { exact: true }).waitFor();

  lineAvailable = true;
  await page.goto(entry);
  await page.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
  const conflict = agenda.getByText('งานที่ชนวันลา 1 งาน', { exact: true });
  const leaveMarker = week.getByRole('button', { name: /มีวันลา/ });
  await conflict.waitFor();
  await leaveMarker.waitFor();
  staffReadUnavailable = true;
  await refresh.click();
  await stale.waitFor();
  await conflict.waitFor();
  await leaveMarker.waitFor();
  check(!await page.getByText(/ตรวจสิทธิ์เจ้าหน้าที่ไม่สำเร็จ/).isVisible(),
    'A temporary Schedule API failure must not be presented as an access failure');
  staffReadUnavailable = false;
  await retryRefresh.click();
  await stale.waitFor({ state: 'hidden' });

  const staffRequest = request => request.url() === api && request.postDataJSON().month === date.slice(0, 7)
    && request.postDataJSON().accessToken === token;
  async function holdStaffRefresh() {
    let release;
    pauseStaffRefresh = new Promise(resolve => { release = resolve; });
    const requested = page.waitForRequest(staffRequest);
    await refresh.click();
    await requested;
    return async () => {
      const response = page.waitForResponse(result => staffRequest(result.request()));
      release();
      return (await response).json();
    };
  }

  let finishRefresh = await holdStaffRefresh();
  await week.getByRole('button', { name: /วันจันทร์.*7 ธ.ค./ }).click();
  await search.fill('ประชุม');
  await agenda.getByRole('button', { name: 'ค้นหาทั้งเดือน' }).click();
  await finishRefresh();
  await page.waitForFunction(() => document.querySelector('#btnRefresh').getAttribute('aria-busy') === 'false');
  await page.getByText('ขอบเขตการค้นหา · ทั้งเดือน ธันวาคม 2569', { exact: true }).waitFor();
  await heading(publicTask.title).waitFor();
  await heading(taskTitle).waitFor();
  check(await search.inputValue() === 'ประชุม' && await search.evaluate(input => input === document.activeElement),
    'A delayed refresh must respect the latest search scope, query and focus');

  finishRefresh = await holdStaffRefresh();
  const monthButton = month => page.getByRole('button', { name: month, exact: true });
  await monthButton('ธันวาคม 2569').click();
  await monthButton('พฤศจิกายน 2569').click();
  await heading(novemberTask.title).waitFor();
  const previousTitle = taskTitle;
  taskTitle = 'ประชุมจากคำขอเดือนเดิม';
  const supersededResponse = await finishRefresh();
  check(supersededResponse.items.some(item => item.title === taskTitle),
    'The superseded response must actually contain the changed schedule');
  await page.getByText('ขอบเขตการค้นหา · ทั้งเดือน พฤศจิกายน 2569', { exact: true }).waitFor();
  await monthButton('พฤศจิกายน 2569').click();
  await page.getByRole('button', { name: 'เดือนถัดไป' }).click();
  await heading(previousTitle).waitFor();
  check(!await heading(taskTitle).count(), 'A superseded refresh must not overwrite the cache for the previous month');
  taskTitle = previousTitle;

  await week.getByRole('button', { name: /วันอังคาร.*8 ธ.ค./ }).click();
  await search.fill('');
  await agenda.getByRole('button', { name: 'ดูหมายเหตุ' }).click();
  await agenda.getByText(privateNote, { exact: false }).waitFor();
  finishRefresh = await holdStaffRefresh();
  await page.evaluate(() => {
    window.syntheticStaffToken = '';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.getByText('เซสชัน LINE หมดอายุ กรุณาเข้าสู่ระบบอีกครั้ง', { exact: true }).waitFor();
  await heading(publicTask.title).waitFor();
  await conflict.waitFor({ state: 'detached' });
  await leaveMarker.waitFor({ state: 'detached' });
  await agenda.getByText(privateNote, { exact: false }).waitFor({ state: 'detached' });
  check((await finishRefresh()).full, 'The late response must actually contain Staff View data');
  scheduleUnavailable = true;
  await refresh.click();
  await stale.waitFor();
  await heading(publicTask.title).waitFor();
  check(!await conflict.count() && !await leaveMarker.count() && !await agenda.getByText(staffName).count(),
    'Late Staff View data must never replace the permitted stale public schedule');

  scheduleUnavailable = false;
  await page.goto(entry);
  await conflict.waitFor();
  authFailure = 'LINE_UNAVAILABLE';
  await refresh.click();
  await stale.waitFor();
  await page.getByText('ตรวจสิทธิ์เจ้าหน้าที่ไม่สำเร็จ กรุณาลองอีกครั้ง', { exact: true }).waitFor();
  await conflict.waitFor();
  authFailure = 'UNREGISTERED';
  await retryRefresh.press('Enter');
  await page.getByText('บัญชี LINE นี้ยังไม่ได้ลงทะเบียนเป็นเจ้าหน้าที่', { exact: true }).waitFor();
  await stale.waitFor();
  await heading(publicTask.title).waitFor();
  check(await retryRefresh.evaluate(button => button === document.activeElement),
    'A failed keyboard retry that falls back to stale public data must preserve access to the retry control');
  check(!await conflict.count() && !await leaveMarker.count(),
    'An explicit revocation must clear the staff projection even when the same response reports a schedule error');

  authFailure = '';
  await page.goto(entry);
  await conflict.waitFor();
  await monthButton('ธันวาคม 2569').click();
  await monthButton('ตุลาคม 2569').click();
  await heading(octoberTask.title).waitFor();
  authFailure = 'UNREGISTERED';
  await refresh.click();
  await page.getByText('บัญชี LINE นี้ยังไม่ได้ลงทะเบียนเป็นเจ้าหน้าที่', { exact: true }).waitFor();
  await heading(publicTask.title).waitFor();
  await stale.waitFor();
  check(!await heading(octoberTask.title).count(),
    'A denied refresh outside the public range must recover to the permitted cached schedule and indicate the failed update');

  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    check(fits && await stale.isVisible() && await retryRefresh.isVisible(),
      'The combined recovery states must fit the viewport at ' + width + ' CSS pixels');
  }

  authFailure = '';
  publicNovemberUnavailable = true;
  await page.goto(entry);
  await conflict.waitFor();
  await monthButton('ธันวาคม 2569').click();
  await monthButton('พฤศจิกายน 2569').click();
  await heading(novemberTask.title).waitFor();
  staffReadUnavailable = true;
  await refresh.click();
  await stale.waitFor();
  staffReadUnavailable = false;
  authFailure = 'UNREGISTERED';
  publicNovemberUnavailable = false;
  const publicNovemberResponse = page.waitForResponse(response => {
    if (response.url() !== api) return false;
    const request = response.request().postDataJSON();
    return request.month === '2026-11' && !request.accessToken;
  });
  await retryRefresh.press('Enter');
  await publicNovemberResponse;
  await heading(novemberTask.title).waitFor();
  check(await agenda.evaluate(region => region === document.activeElement),
    'A keyboard retry that needs a public network fallback must focus the recovered agenda');
}
