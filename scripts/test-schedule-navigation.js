// Serve the repository with compiled LIFF styles and run with playwright-cli run-code --filename.
async page => {
  const origin = new URL(page.url()).origin;
  const entry = origin + '/web/schedule/';
  const week = page.getByRole('navigation', { name: 'สัปดาห์ที่แสดง' });
  const agenda = page.getByRole('region', { name: 'รายการตารางงาน' });
  const day = label => week.getByRole('button', { name: label });
  const heading = name => agenda.getByRole('heading', { name, exact: true });
  const token = 'synthetic-schedule-navigation-session';
  const viewer = 'พิม ทดสอบ';
  const api = origin + '/fixture/schedule';
  const badge = page.locator('#modeBadgeText');
  const picker = page.locator('#monthPicker');
  const now = 'กันยายน 2569';
  const publicTask = 'งานวันนี้ในกรุงเทพฯ';
  const requests = [];
  let staffConfigured = false;
  let failAugust = false;
  let denyStaffAugust = false;
  let hold;

  function holdAugust(full = false, items = null) {
    let release;
    let signalRequest;
    const pending = new Promise(resolve => { release = resolve; });
    const requested = new Promise(resolve => { signalRequest = resolve; });
    hold = { full, items, pending, signalRequest };
    return { release, requested };
  }

  async function chooseMonth(from, to) {
    await page.getByRole('button', { name: from, exact: true }).click();
    await picker.getByRole('button', { name: new RegExp('^' + to) }).click();
  }

  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 390, height: 680 });
  await page.clock.setFixedTime(new Date('2026-08-31T17:30:00Z'));
  await page.route(entry, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text())
      .replace('__SCHEDULE_LIFF_ID__', staffConfigured ? '1234567890-synthetic' : '')
      .replace('__API_URL__', api) });
  });
  await page.route('**/web/liff-form/sdk.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: `
      window.syntheticStaffToken = '${token}';
      window.liff = {
        init: async () => {},
        isLoggedIn: () => !!window.syntheticStaffToken,
        getAccessToken: () => window.syntheticStaffToken,
      };
    `,
  }));
  await page.route(api, async route => {
    const request = route.request().postDataJSON();
    requests.push(request);
    const { month } = request;
    const staffRequest = request.accessToken === token;
    let heldItems;
    if (month === '2026-08' && hold?.full === staffRequest) {
      const paused = hold;
      hold = null;
      heldItems = paused.items;
      paused.signalRequest();
      await paused.pending;
    }
    if (month === '2026-08' && failAugust) {
      failAugust = false;
      return route.fulfill({ status: 503, json: { ok: false, error: 'Synthetic month failure' } });
    }
    const authCode = staffRequest && month === '2026-08' && denyStaffAugust ? 'UNAUTHORIZED' : '';
    if (authCode) denyStaffAugust = false;
    const full = staffRequest && !authCode;
    const firstMonth = full ? '2026-07' : '2026-08';
    const lastMonth = full ? '2026-11' : '2026-10';
    if (month < firstMonth || month > lastMonth) {
      return route.fulfill({ json: { ok: false, error: 'เดือนอยู่นอกช่วงที่เปิดให้ดู' } });
    }

    const items = {
      '2026-07': [{ date: '2026-07-01', time: '09:00', title: 'งานเดือนกรกฎาคม' }],
      '2026-08': [{ date: '2026-08-30', time: '08:00', title: 'งานวันอาทิตย์' }],
      '2026-09': [{ date: '2026-09-01', time: '08:30', title: publicTask }],
      '2026-10': [{ date: '2026-10-01', time: '08:30', title: 'งานเดือนตุลาคม' }],
      '2026-11': [{ date: '2026-11-01', time: '08:30', title: 'งานเดือนพฤศจิกายน' }],
    };
    const staffItems = {
      '2026-08': [{ ...items['2026-08'][0], assignees: 'นิด ทดสอบ, ' + viewer }],
      '2026-09': [
        { ...items['2026-09'][0], assignees: 'ทุกคน' },
        { date: '2026-09-02', title: 'งานของเจ้าหน้าที่คนอื่น', assignees: 'นิด ทดสอบ' },
        { date: '2026-09-03', title: 'วันเกิดทดสอบ', assignees: viewer, isBirthday: true },
      ],
    };
    const leaves = full && month === '2026-08'
      ? [{ date: '2026-08-30', name: viewer, type: 'ลาพักผ่อน' }]
      : full && month === '2026-09' ? [{ date: '2026-09-04', name: viewer, type: 'ลากิจ' }] : [];
    await route.fulfill({ json: { ok: true, month, full,
      viewMonths: full ? { back: -2, fwd: 2 } : { back: -1, fwd: 1 },
      items: heldItems || (full && staffItems[month]) || items[month] || [], leaves,
      ...(full ? { viewer } : {}),
      ...(authCode ? { authCode } : {}) } });
  });

  const initialAugust = holdAugust();
  await page.goto(entry);
  await heading(publicTask).waitFor();
  const labels = await week.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  const order = ['วันอาทิตย์', 'วันจันทร์', 'วันอังคาร', 'วันพุธ', 'วันพฤหัสบดี', 'วันศุกร์', 'วันเสาร์'];
  if (labels.length !== 7 || !labels.every((label, index) => label.startsWith(order[index]))) {
    throw new Error('The Bangkok Schedule Week must always contain Sunday through Saturday in order');
  }
  if (await day(/วันอังคาร.*1 ก.ย./).getAttribute('aria-current') !== 'date') {
    throw new Error('Bangkok Tuesday must be today while UTC is still Monday');
  }
  try {
    await day(/วันจันทร์.*31 ส.ค.*กำลังโหลด/).waitFor();
    await initialAugust.requested;
    if (!await day(/วันจันทร์.*31 ส.ค./).isEnabled()) {
      throw new Error('The pending adjacent month must remain navigable while the agenda is visible');
    }
    await heading(publicTask).waitFor();
  } finally {
    initialAugust.release();
  }
  await day(/วันอาทิตย์.*30 ส.ค.*มีงาน/).waitFor();
  await day(/วันจันทร์.*31 ส.ค.*ไม่มีรายการ/).press('Enter');
  await heading('วันจันทร์ · 31 ส.ค. 2569').waitFor();
  await agenda.getByText('ไม่มีรายการตามตารางในวันที่เลือก').waitFor();
  const selected = week.getByRole('button', { pressed: true });
  if (!await selected.evaluate(button => button === document.activeElement)) {
    throw new Error('Keyboard focus must follow the chosen day into its month');
  }
  await page.getByRole('button', { name: 'กลับไปวันนี้' }).click();
  await heading(publicTask).waitFor();
  await page.getByRole('button', { name: 'ปฏิทินเดือน', exact: true }).click();
  const calendar = page.getByRole('complementary', { name: 'ปฏิทินเดือน' });
  await calendar.getByRole('button', { name: /วันอาทิตย์.*20 ก.ย.*ไม่มีรายการ/ }).click();
  await heading('วันอาทิตย์ · 20 ก.ย. 2569').waitFor();
  await agenda.getByText('ไม่มีรายการตามตารางในวันที่เลือก').waitFor();
  await page.getByRole('button', { name: 'กลับไปวันนี้' }).click();
  await heading(publicTask).waitFor();

  await page.getByRole('searchbox').fill('คำค้นที่ไม่มีในตาราง');
  await calendar.getByRole('button', { name: /วันอังคาร.*1 ก.ย.*ไม่มีรายการที่ตรงกับตัวกรอง/ }).waitFor();
  await calendar.getByRole('button', { name: /วันอาทิตย์.*20 ก.ย.*ไม่มีรายการ$/ }).waitFor();
  await page.getByRole('button', { name: 'ล้างคำค้นหา' }).click();

  await calendar.getByRole('button', { name: /วันอาทิตย์.*20 ก.ย./ }).click();
  await page.clock.setFixedTime(new Date('2026-09-01T17:30:00Z'));
  await page.getByRole('button', { name: 'กลับไปวันนี้' }).click();
  await heading('วันนี้ · 2 ก.ย. 2569').waitFor();
  await page.clock.setFixedTime(new Date('2026-08-31T17:30:00Z'));
  await page.goto(entry);
  await heading(publicTask).waitFor();

  await chooseMonth(now, 'สิงหาคม 2569');
  await heading('งานวันอาทิตย์').waitFor();
  if (await week.getByRole('button', { pressed: true }).count()) {
    throw new Error('Deliberate month selection must open the whole month');
  }
  const outsidePublic = day(/วันศุกร์.*31 ก.ค.*อยู่นอกช่วงที่เปิดให้ดู/);
  if (!await outsidePublic.isDisabled() || requests.some(request => request.month === '2026-07')) {
    throw new Error('The preceding month must be disabled and omitted from requests at the Public View edge');
  }

  failAugust = true;
  await page.goto(entry);
  await heading(publicTask).waitFor();
  const failedDay = day(/วันอาทิตย์.*30 ส.ค.*โหลดข้อมูลไม่สำเร็จ/);
  await failedDay.waitFor();
  await failedDay.click();
  await heading('วันอาทิตย์ · 30 ส.ค. 2569').waitFor();
  await heading('งานวันอาทิตย์').waitFor();

  const lateAugust = holdAugust();
  await page.goto(entry);
  await lateAugust.requested;
  await chooseMonth(now, 'ตุลาคม 2569');
  await heading('งานเดือนตุลาคม').waitFor();
  const latePublicResponse = page.waitForResponse(response =>
    response.url() === api && response.request().postDataJSON().month === '2026-08');
  lateAugust.release();
  await (await latePublicResponse).finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await heading('งานเดือนตุลาคม').waitFor();
  if (await day(/30 ส.ค./).count()) throw new Error('A late read must not restore a previous Schedule Week');

  const olderAugust = holdAugust(false, [{ date: '2026-08-31', title: 'งานจากข้อมูลเดิม' }]);
  await page.goto(entry);
  await olderAugust.requested;
  await day(/วันอาทิตย์.*30 ส.ค.*กำลังโหลด/).click();
  await heading('งานวันอาทิตย์').waitFor();
  await page.getByRole('button', { name: 'กลับไปวันนี้' }).click();
  await heading(publicTask).waitFor();
  const olderAugustResponse = page.waitForResponse(response =>
    response.url() === api && response.request().postDataJSON().month === '2026-08');
  olderAugust.release();
  await (await olderAugustResponse).finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await day(/วันจันทร์.*31 ส.ค.*ไม่มีรายการ/).waitFor();
  await day(/วันอาทิตย์.*30 ส.ค.*มีงาน/).waitFor();

  staffConfigured = true;
  const staffAugust = holdAugust(true);
  await page.goto(entry);
  await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
  const assignedDay = day(/วันอาทิตย์.*30 ส.ค.*มีงานของฉัน.*มีวันลา/);
  try {
    await staffAugust.requested;
    await day(/วันอาทิตย์.*30 ส.ค.*กำลังโหลด/).waitFor();
    await day(/วันอังคาร.*1 ก.ย.*มีงานของฉัน/).waitFor();
  } finally {
    staffAugust.release();
  }
  await assignedDay.waitFor();
  await day(/วันพุธ.*2 ก.ย.*มีงาน$/).waitFor();
  await day(/วันพฤหัสบดี.*3 ก.ย.*ไม่มีงานหรือวันลา/).waitFor();
  await day(/วันศุกร์.*4 ก.ย.*มีวันลา$/).waitFor();
  const myWorkLegend = week.getByText('งานของฉัน', { exact: true });
  await myWorkLegend.waitFor();
  if (await day(/มีงานของฉัน/).count() !== 2) {
    throw new Error('Only dates with an assigned Scheduled Task must show the My Work indicator');
  }
  await assignedDay.press('Enter');
  await heading('งานวันอาทิตย์').waitFor();
  if (!await assignedDay.evaluate(button => button === document.activeElement)) {
    throw new Error('The My Work indicator must preserve keyboard focus when selecting its Schedule Day');
  }
  await page.evaluate(() => {
    window.syntheticStaffToken = '';
    window.dispatchEvent(new Event('focus'));
  });
  await badge.getByText('มุมมองทั่วไป', { exact: true }).waitFor();
  await day(/วันอาทิตย์.*30 ส.ค.*มีงาน$/).waitFor();
  await myWorkLegend.waitFor({ state: 'detached' });
  if (await day(/มีงานของฉัน/).count()) {
    throw new Error('Staff access loss must remove existing My Work indicators');
  }

  await page.goto(entry);
  await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
  await heading(publicTask).waitFor();
  await chooseMonth(now, 'กรกฎาคม 2569');
  await heading('งานเดือนกรกฎาคม').waitFor();
  if (!requests.some(request => request.month === '2026-07' && request.accessToken === token)) {
    throw new Error('Staff View must honor its wider server-provided month range');
  }
  await page.evaluate(() => {
    window.syntheticStaffToken = '';
    window.dispatchEvent(new Event('focus'));
  });
  await badge.getByText('มุมมองทั่วไป', { exact: true }).waitFor();
  await heading(publicTask).waitFor();
  if (requests.some(request => request.month === '2026-07' && !request.accessToken)) {
    throw new Error('Losing Staff View at a staff-only month must recover to a permitted public month');
  }

  // Staff-only November is inside the default Public View window but outside
  // the narrower public bounds already returned by this Schedule API.
  await page.goto(entry);
  await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
  await chooseMonth(now, 'พฤศจิกายน 2569');
  await heading('งานเดือนพฤศจิกายน').waitFor();
  await page.evaluate(() => {
    window.syntheticStaffToken = '';
    window.dispatchEvent(new Event('focus'));
  });
  await badge.getByText('มุมมองทั่วไป', { exact: true }).waitFor();
  await heading(publicTask).waitFor();
  if (requests.some(request => request.month === '2026-11' && !request.accessToken)) {
    throw new Error('Public recovery must use the Public View bounds returned by the Schedule API');
  }

  for (const control of ['day', 'previous']) {
    // Hold the background Staff read so the foreground read receives the denial.
    const pendingStaffAugust = holdAugust(true);
    await page.goto(entry);
    await pendingStaffAugust.requested;
    await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
    denyStaffAugust = true;
    try {
      if (control === 'day') {
        await day(/วันอาทิตย์.*30 ส.ค.*กำลังโหลด/).press('Enter');
      } else {
        await page.getByRole('button', { name: now, exact: true }).press('Enter');
        await picker.getByRole('button', { name: 'เดือนก่อนหน้า' }).press('Enter');
      }
      await badge.getByText('มุมมองทั่วไป', { exact: true }).waitFor();
      await heading('งานวันอาทิตย์').waitFor();
      if (!await page.getByRole('main').evaluate(main => main === document.activeElement)) {
        throw new Error('Keyboard focus must remain in the schedule when a Staff View navigation recovers publicly');
      }

      const staleResponse = page.waitForResponse(response =>
        response.url() === api && response.request().postDataJSON().month === '2026-08' &&
        response.request().postDataJSON().accessToken === token);
      const search = page.getByRole('searchbox');
      await search.focus();
      pendingStaffAugust.release();
      await (await staleResponse).finished();
      await page.evaluate(() => new Promise(requestAnimationFrame));
      if (!await search.evaluate(box => box === document.activeElement)) {
        throw new Error('A stale Staff View response must leave the reader’s keyboard focus in place');
      }
    } finally {
      pendingStaffAugust.release();
    }
  }

  const lateStaffAugust = holdAugust(true);
  const freshPublicAugust = page.waitForResponse(response => response.url() === api &&
    response.request().postDataJSON().month === '2026-08' && !response.request().postDataJSON().accessToken);
  await page.setViewportSize({ width: 360, height: 680 });
  await page.goto(entry);
  await lateStaffAugust.requested;
  await day(/วันอาทิตย์.*30 ส.ค.*กำลังโหลด/).waitFor();
  await (await freshPublicAugust).finished();
  await page.evaluate(() => { window.syntheticStaffToken = ''; });
  const lateStaffResponse = page.waitForResponse(response =>
    response.url() === api && response.request().postDataJSON().month === '2026-08' &&
    response.request().postDataJSON().accessToken === token);
  lateStaffAugust.release();
  await (await lateStaffResponse).finished();
  await badge.getByText('มุมมองทั่วไป', { exact: true }).waitFor();
  await heading(publicTask).waitFor();
  await day(/วันอาทิตย์.*30 ส.ค.*มีงาน/).waitFor();
  if (await day(/มีวันลา|มีงานของฉัน/).count() ||
      await week.getByText('วันลา', { exact: true }).count() || await myWorkLegend.count()) {
    throw new Error('A late Staff View read must not add staff indicators to Public View');
  }
  if (!await page.evaluate(() => document.documentElement.scrollWidth === innerWidth)) {
    throw new Error('The Schedule Viewer must fit the mobile viewport');
  }

  return 'PASS Schedule Week navigation, My Work indicators, role bounds and late responses';
}
