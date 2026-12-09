// Serve the repository with compiled LIFF styles and run with playwright-cli run-code --filename.
async page => {
  const origin = new URL(page.url()).origin;
  const entry = origin + '/web/schedule/';
  const api = origin + '/fixture/schedule';
  const search = page.getByRole('searchbox', { name: 'ค้นหาตารางงาน' });
  const agenda = page.getByRole('region', { name: 'รายการตารางงาน' });
  const resultStatus = page.getByRole('main').getByRole('status').filter({ hasText: /^พบ / });
  const week = page.getByRole('navigation', { name: 'สัปดาห์ที่แสดง' });
  const heading = name => agenda.getByRole('heading', { name, exact: true });
  const badge = page.locator('#modeBadgeText');
  const calendar = page.getByRole('complementary', { name: 'ปฏิทินเดือน' });
  const clearSearch = page.getByRole('button', { name: 'ล้างคำค้นหา' });
  const filters = page.locator('summary').filter({ hasText: 'กรองตามประเภท' });
  const todayTask = { date: '2026-12-08', title: 'ประชุมประจำสัปดาห์', location: 'สำนักงาน' };
  const decemberTask = { date: '2026-12-07', title: 'ตรวจเยี่ยมเดือนธันวาคม', location: 'รพ.สต. บ้านหนุน' };
  const yearEndTask = { date: '2026-12-31', title: 'ประชุมส่งท้ายปี', location: 'สำนักงาน' };
  const januaryTask = { date: '2027-01-01', title: 'ประชุมเดือนมกราคม' };
  const februaryTask = { date: '2027-02-03', title: 'ประชุมเดือนกุมภาพันธ์' };
  const unrelatedTitle = 'จัดเตรียมสถานที่';
  const privateNote = 'รายละเอียดภายในทดสอบ';
  const token = 'synthetic-schedule-search-session';

  function check(condition, message) {
    if (!condition) throw new Error(message);
  }

  async function checkScope(expected) {
    await page.getByText(expected, { exact: true }).waitFor();
    check(await search.getAttribute('aria-describedby') &&
      await search.evaluate((input, scope) => input.ariaDescribedByElements?.some(
        element => element.textContent.trim() === scope), expected), 'The visible scope must describe the search field');
  }

  async function chooseCategory(name) {
    await filters.click();
    await page.getByRole('button', { name }).click();
  }

  async function checkCategory(name) {
    await filters.click();
    await page.getByRole('button', { name, pressed: true }).waitFor();
    await page.getByRole('button', { name, pressed: true }).press('Escape');
  }

  async function checkMonth(month, title) {
    await checkScope('ขอบเขตการค้นหา · ทั้งเดือน ' + month);
    await heading(title).waitFor();
    check(!(await heading(decemberTask.title).count()) && !(await heading(unrelatedTitle).count()),
      'The month results must exclude entries that do not match the carried query');
    check(await search.inputValue() === 'ประชุม', 'Changing month must retain the exact query');
    await checkCategory(/^เฉพาะงาน/);
  }

  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 390, height: 680 });
  await page.clock.setFixedTime(new Date('2026-12-08T03:00:00Z'));
  await page.route(entry, async route => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace('__SCHEDULE_LIFF_ID__', '1234567890-synthetic')
      .replace('__API_URL__', api);
    await route.fulfill({ response, body });
  });
  await page.route('**/web/liff-form/sdk.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.syntheticStaffToken = '${token}';
      window.liff = {
        init: async () => {},
        isLoggedIn: () => !!window.syntheticStaffToken,
        getAccessToken: () => window.syntheticStaffToken,
      };`,
  }));
  await page.route(api, async route => {
    const { month, accessToken } = route.request().postDataJSON();
    const full = accessToken === token;
    const items = [
      full ? { ...todayTask, assignees: 'พิม', notes: privateNote } : todayTask,
      decemberTask, yearEndTask, januaryTask, februaryTask,
      { date: '2027-01-02', title: unrelatedTitle },
      { date: '2027-02-02', title: unrelatedTitle },
    ].filter(item => item.date.startsWith(month));
    await route.fulfill({ json: {
      ok: true, month, full,
      viewMonths: full ? { back: -12, fwd: 12 } : { back: -1, fwd: 6 },
      items,
      leaves: [],
      ...(full ? { viewer: 'พิม' } : {}),
    } });
  });

  await page.goto(entry);
  await badge.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
  await heading(todayTask.title).waitFor();
  await checkScope('ขอบเขตการค้นหา · 8 ธ.ค. 2569');
  await filters.click();
  await page.getByText('ยอดรวมทั้งเดือนก่อนกรอง', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^เฉพาะงาน/ }).click();
  await search.fill('บ้านหนุน');
  await agenda.getByText('พบ 0 รายการในวันที่เลือก', { exact: true }).waitFor();
  check(await resultStatus.textContent() === 'พบ 0 รายการในวันที่เลือก', 'Assistive technology must receive the day result count');
  await agenda.getByText('ไม่พบรายการที่ตรงกับตัวกรอง', { exact: true }).waitFor();
  check(!(await heading(decemberTask.title).count()), 'December 7 is outside the selected Schedule Day');

  await agenda.getByRole('button', { name: 'ค้นหาทั้งเดือน', exact: true }).press('Enter');
  await checkScope('ขอบเขตการค้นหา · ทั้งเดือน ธันวาคม 2569');
  await agenda.getByText('พบ 1 รายการในเดือนนี้', { exact: true }).waitFor();
  check(await resultStatus.textContent() === 'พบ 1 รายการในเดือนนี้', 'Assistive technology must receive the month result count');
  await heading(decemberTask.title).waitFor();
  check(await search.inputValue() === 'บ้านหนุน', 'Widening to the month must retain the query');
  check(await search.evaluate(input => input === document.activeElement), 'Widening must focus the search field');
  await checkCategory(/^เฉพาะงาน/);

  await week.getByRole('button', { name: /วันพุธ.*9 ธ.ค./ }).press('Enter');
  await checkScope('ขอบเขตการค้นหา · 9 ธ.ค. 2569');
  await agenda.getByText('ไม่มีรายการตามตารางในวันที่เลือก', { exact: true }).waitFor();
  check(!(await agenda.getByText('ไม่พบรายการที่ตรงกับตัวกรอง', { exact: true }).count()),
    'A genuinely empty day must stay distinguishable with a query active');
  await agenda.getByRole('button', { name: 'ค้นหาทั้งเดือน' }).press('Enter');
  await heading(decemberTask.title).waitFor();
  await week.getByRole('button', { name: /วันพุธ.*9 ธ.ค./ }).press('Enter');
  await clearSearch.click();
  await agenda.getByText('ไม่มีรายการตามตารางในวันที่เลือก', { exact: true }).waitFor();
  await agenda.getByRole('button', { name: 'ดูตารางทั้งเดือน' }).press('Enter');
  await checkScope('ขอบเขตการค้นหา · ทั้งเดือน ธันวาคม 2569');

  await search.fill('ประชุม');
  await page.setViewportSize({ width: 1280, height: 800 });
  const monthButton = month => page.getByRole('button', { name: month, exact: true });
  const picker = page.locator('#monthPicker');
  await calendar.getByRole('button', { name: /วันอังคาร.*8 ธ.ค./ }).click();
  await checkScope('ขอบเขตการค้นหา · 8 ธ.ค. 2569');
  await agenda.getByText('พบ 1 รายการในวันที่เลือก', { exact: true }).waitFor();
  await calendar.getByText('ผลทั้งเดือน · 2 งาน · 0 ลา', { exact: true }).waitFor();
  await calendar.getByRole('button', { name: /วันอังคาร.*8 ธ.ค./ }).press('Enter');
  await checkScope('ขอบเขตการค้นหา · 8 ธ.ค. 2569');
  check(!(await heading(yearEndTask.title).count()), 'Choosing a Schedule Day must constrain results to that day');

  await monthButton('ธันวาคม 2569').press('Enter');
  await picker.getByRole('button', { name: 'เดือนถัดไป' }).press('Enter');
  await checkMonth('มกราคม 2570', januaryTask.title);
  await monthButton('มกราคม 2570').press('Enter');
  await picker.getByRole('button', { name: 'เดือนก่อนหน้า' }).press('Enter');
  await checkMonth('ธันวาคม 2569', yearEndTask.title);
  await monthButton('ธันวาคม 2569').press('Enter');
  await picker.getByRole('button', { name: /^กุมภาพันธ์ 2570/ }).click();
  await checkMonth('กุมภาพันธ์ 2570', februaryTask.title);

  await page.setViewportSize({ width: 360, height: 640 });
  await agenda.evaluate(node => {
    for (const [type, clientX] of [['touchstart', 40], ['touchend', 230]]) {
      const touch = new Touch({ identifier: 1, target: node, clientX, clientY: 440 });
      node.dispatchEvent(new TouchEvent(type, { bubbles: true, changedTouches: [touch] }));
    }
  });
  await checkMonth('มกราคม 2570', januaryTask.title);
  await page.getByRole('button', { name: 'ปฏิทินเดือน', exact: true }).click();
  await calendar.getByRole('button', { name: /วันศุกร์.*1 ม.ค./ }).click();
  await checkScope('ขอบเขตการค้นหา · 1 ม.ค. 2570');
  await monthButton('มกราคม 2570').press('Enter');
  await picker.getByRole('button', { name: 'มกราคม 2570', exact: true }).click();
  await checkMonth('มกราคม 2570', januaryTask.title);
  await calendar.getByRole('button', { name: /วันศุกร์.*1 ม.ค./ }).click();
  await week.getByRole('button', { name: /วันพฤหัสบดี.*31 ธ.ค./ }).press('Enter');
  await checkScope('ขอบเขตการค้นหา · 31 ธ.ค. 2569');
  check(await search.inputValue() === 'ประชุม', 'Choosing an adjacent-month day must retain the query');
  await heading(yearEndTask.title).waitFor();
  check(!(await heading(todayTask.title).count()), 'Adjacent-month results must be scoped to the chosen day');
  await page.getByRole('button', { name: 'กลับไปวันนี้' }).click();
  await checkScope('ขอบเขตการค้นหา · 8 ธ.ค. 2569');

  await chooseCategory(/^งานของฉัน/);
  await search.fill(privateNote);
  await heading(todayTask.title).waitFor();
  await page.evaluate(() => {
    window.syntheticStaffToken = '';
    window.dispatchEvent(new Event('focus'));
  });
  await badge.getByText('มุมมองทั่วไป', { exact: true }).waitFor();
  await checkScope('ขอบเขตการค้นหา · 8 ธ.ค. 2569');
  check(await search.inputValue() === privateNote, 'Downgrading must retain the exact query');
  await agenda.getByText('พบ 0 รายการในวันที่เลือก', { exact: true }).waitFor();
  check(!(await heading(todayTask.title).count()), 'Public View search must not match a staff-only note');
  await filters.click();
  await page.getByRole('button', { name: /^ทั้งหมด/, pressed: true }).waitFor();
  check(!(await page.getByRole('button', { name: /เฉพาะผู้ลา|งานของฉัน/ }).count()),
    'Staff-only categories must be removed on downgrade');
  await page.getByRole('button', { name: /^ทั้งหมด/ }).press('Escape');
  await clearSearch.click();
  await heading(todayTask.title).waitFor();
  check(!(await agenda.getByText(privateNote).count()), 'Public results must not expose a private note');

  return 'PASS search scope, empty states, month navigation and role downgrade';
}
