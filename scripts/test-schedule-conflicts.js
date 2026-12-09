// Serve the repository with compiled LIFF styles and run with playwright-cli run-code --filename.
async page => {
  const origin = new URL(page.url()).origin;
  const entry = origin + '/web/schedule/';
  const api = origin + '/fixture/schedule';
  const date = '2026-12-08';
  const nextDay = '2026-12-09';
  const staffName = 'พิม ทดสอบ';
  const secondName = 'นิด ทดสอบ';
  const token = 'synthetic-conflicts-session';
  const earlierTasks = Array.from({ length: 6 }, (_, index) => ({
    date, time: String(index + 8).padStart(2, '0') + ':00', title: 'งานตามเวลา ' + (index + 1),
  }));
  const multiDay = { time: '14:00', title: 'ตรวจเยี่ยมหลายวัน', range: '8–9 ธ.ค. 2569' };
  const publicRows = [
    ...earlierTasks,
    { ...multiDay, date },
    { date, time: '15:00', title: 'ตรวจเยี่ยมช่วงบ่าย' },
    { ...multiDay, date: nextDay },
  ];
  const staffRows = publicRows.map(task => {
    if (task.title === multiDay.title) {
      return { ...task, assignees: staffName + ', ' + secondName,
        ...(task.date === date ? { assigneesOnLeave: [staffName, secondName] } : {}) };
    }
    if (task.title === 'ตรวจเยี่ยมช่วงบ่าย') {
      return { ...task, assignees: staffName, assigneesOnLeave: [staffName] };
    }
    return task;
  });
  const agenda = page.getByRole('region', { name: 'รายการตารางงาน' });
  const week = page.getByRole('navigation', { name: 'สัปดาห์ที่แสดง' });
  const search = page.getByRole('searchbox', { name: 'ค้นหาตารางงาน' });
  const tasks = agenda.getByRole('article');
  const heading = name => agenda.getByRole('heading', { name, exact: true });
  const multiDayRow = tasks.filter({ has: page.getByRole('heading', { name: multiDay.title, exact: true }) });
  const summary = agenda.getByText(/^งานที่ชนวันลา /);
  const jump = agenda.getByRole('button', { name: 'ดูงานที่ชนวันลา', exact: true });
  let staff = true;

  function check(condition, message) {
    if (!condition) throw new Error(message);
  }

  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 390, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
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
    body: `window.liff = {
      init: async () => {}, isLoggedIn: () => ${staff}, getAccessToken: () => '${token}'
    };`,
  }));
  await page.route(api, async route => {
    const { month, accessToken } = route.request().postDataJSON();
    const full = accessToken === token;
    await route.fulfill({ json: {
      ok: true, month, full,
      viewMonths: full ? { back: -12, fwd: 12 } : { back: -1, fwd: 6 },
      items: (full ? staffRows : publicRows).filter(task => task.date.startsWith(month)).reverse(),
      leaves: full && month === '2026-12' ? [
        { date, name: staffName, type: 'ลาพักผ่อน', period: 'ครึ่งวันเช้า' },
        { date, name: secondName, type: 'ลากิจ', period: 'เต็มวัน' },
      ] : [],
      ...(full ? { viewer: 'เจ้าหน้าที่ทดสอบ' } : {}),
    } });
  });

  await page.goto(entry);
  await page.getByText('เจ้าหน้าที่', { exact: true }).waitFor();
  await agenda.getByText('งานที่ชนวันลา 2 งาน', { exact: true }).waitFor();
  const titles = await tasks.getByRole('heading').allTextContents();
  check(titles.join('|') === publicRows.slice(0, -1).map(task => task.title).join('|'),
    'The first conflict must be the seventh task in chronological order');
  const summaryBox = await summary.boundingBox();
  const firstTaskBox = await tasks.first().boundingBox();
  check(summaryBox.y + summaryBox.height <= firstTaskBox.y,
    'The Staff View summary must appear before the first Scheduled Task');
  await multiDayRow.getByText(staffName + ' · ลา', { exact: true }).waitFor();
  await multiDayRow.getByText(secondName + ' · ลา', { exact: true }).waitFor();
  check((await multiDayRow.boundingBox()).y >= 640, 'The seventh task must start below the viewport');
  await jump.press('Enter');
  check(await multiDayRow.evaluate(task => task === document.activeElement),
    'Keyboard activation must transfer focus to the first conflicting Scheduled Task');
  const jumpedBox = await multiDayRow.boundingBox();
  check(jumpedBox.y >= 0 && jumpedBox.y + jumpedBox.height <= 640,
    'The focused Scheduled Task must scroll into view with reduced motion');

  const filters = page.locator('summary').filter({ hasText: 'กรองตามประเภท' });
  await filters.click();
  const taskCategory = page.getByRole('button', { name: /^เฉพาะงาน/ });
  await taskCategory.click();
  await search.fill('ช่วงบ่าย');
  await agenda.getByText('พบ 1 รายการในวันที่เลือก', { exact: true }).waitFor();
  await agenda.getByText('งานที่ชนวันลา 1 งาน', { exact: true }).waitFor();
  await jump.click();
  const afternoonHeading = page.getByRole('heading', { name: 'ตรวจเยี่ยมช่วงบ่าย', exact: true });
  check(await tasks.filter({ has: afternoonHeading }).evaluate(task => task === document.activeElement),
    'The summary must focus the first remaining conflict after filtering');
  await filters.click();
  check(await search.inputValue() === 'ช่วงบ่าย' &&
    await taskCategory.getAttribute('aria-pressed') === 'true' &&
    await week.getByRole('button', { name: /วันอังคาร.*8 ธ.ค./ }).getAttribute('aria-pressed') === 'true',
    'The summary action must preserve the selected date, category and query');
  await taskCategory.press('Escape');
  await search.fill('งานตามเวลา');
  await heading(earlierTasks[0].title).waitFor();
  check(!(await summary.count()) && !(await jump.count()), 'Tasks excluded by search must not contribute to the summary');

  await search.fill('');
  await filters.click();
  await page.getByRole('button', { name: /^เฉพาะผู้ลา/ }).click();
  await agenda.getByText('พบ 2 รายการในวันที่เลือก', { exact: true }).waitFor();
  check(!(await summary.count()) && !(await jump.count()), 'The leave category must exclude Scheduled Task conflicts');
  await filters.click();
  await taskCategory.click();
  await week.getByRole('button', { name: /วันพุธ.*9 ธ.ค./ }).click();
  await multiDayRow.getByText(staffName, { exact: true }).waitFor();
  check(!(await summary.count()) && !(await agenda.getByText(/ทดสอบ · ลา/).count()),
    'Only the affected date of the multi-day task must show the projected conflict');

  staff = false;
  await page.goto(entry);
  await page.getByText('มุมมองทั่วไป', { exact: true }).waitFor();
  await heading(multiDay.title).waitFor();
  check(!(await summary.count()) && !(await jump.count()) && !(await agenda.getByText(/พิม ทดสอบ|นิด ทดสอบ/).count()),
    'Public View must exclude the conflict summary, action and assignee names');
  return 'PASS visible Assignee-Leave Conflicts, chronological order, per-day projection and Public View';
}
