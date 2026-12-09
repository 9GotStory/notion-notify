// Start a local static server at the repository root, then open that origin
// with playwright-cli and run this file via run-code --filename.
// Set browser.contextOptions to { "timezoneId": "UTC", "deviceScaleFactor": 2 }
// for the Bangkok day boundary and the 852 × 1846 comp capture.
async page => {
  const origin = new URL(page.url()).origin;
  const entry = origin + '/web/schedule/';
  const date = '2026-12-08';
  const firstTask = {
    date, time: '08:30', title: 'ประชุมทีมประจำสัปดาห์', location: 'ห้องประชุม สสอ.สอง',
    assignees: 'พิม ทดสอบ', assigneesOnLeave: ['พิม ทดสอบ'],
    details: 'รายละเอียดสำหรับเจ้าหน้าที่', notes: 'หมายเหตุสำหรับเจ้าหน้าที่',
  };
  const tasks = [
    { date, time: '13:30', title: 'ทบทวนแผนปฏิบัติงาน', location: 'สำนักงาน สสอ.สอง' },
    firstTask,
    { date, time: '10:30', title: 'ตรวจเยี่ยมงานสุขภาพชุมชน', location: 'รพ.สต. บ้านหนุน' },
    { date: '2026-12-10', time: '09:00', title: 'ตรวจเยี่ยมชุมชน' },
  ];
  const leaves = [
    { date, name: 'พิม ทดสอบ', type: 'ลาพักผ่อน', period: 'ช่วงเช้า' },
    { date: '2026-12-11', name: 'นิด ทดสอบ', type: 'ลากิจ', period: 'ทั้งวัน' },
  ];
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  let staff = false;
  let extended = false;
  let authorized = true;
  await page.clock.setFixedTime(new Date('2026-12-07T17:30:00Z'));
  await page.route(entry, async route => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace('__SCHEDULE_LIFF_ID__', 'synthetic-schedule-liff')
      .replace('__API_URL__', '/fixture/schedule');
    await route.fulfill({ response, body });
  });
  await page.route('**/web/liff-form/sdk.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.liff = {
      init: async () => {}, isLoggedIn: () => ${staff},
      getAccessToken: () => 'synthetic-staff-session'
    };`,
  }));
  await page.route('**/fixture/schedule', route => {
    const request = route.request().postDataJSON();
    check(route.request().method() === 'POST' && request.apiAction === 'schedule', 'Use the month-based Schedule API POST');
    const hasStaffSession = staff && request.accessToken === 'synthetic-staff-session';
    const full = hasStaffSession && authorized;
    const items = extended ? tasks.concat([
      { date, time: '', title: 'เตรียมเอกสาร', range: '8–9 ธ.ค. 2569',
        assignees: 'พิม ทดสอบ', assigneesOnLeave: ['พิม ทดสอบ'] },
      { date: '2026-12-09', time: '', title: 'เตรียมเอกสาร', range: '8–9 ธ.ค. 2569',
        assignees: 'พิม ทดสอบ' },
    ]) : tasks;
    const forMonth = row => row.date.startsWith(request.month);
    return route.fulfill({ json: {
      ok: true, month: request.month, full,
      viewMonths: full ? { back: -12, fwd: 12 } : { back: -1, fwd: 6 },
      items: full ? items.filter(forMonth).concat(extended ? [
        { date, title: 'วันเกิดนิด ทดสอบ', isBirthday: true },
      ] : []) : items.filter(forMonth).map(({ date, time, title, location, range }) => ({ date, time, title, location, range })),
      leaves: full ? leaves.filter(forMonth) : [],
      ...(full ? { viewer: 'เจ้าหน้าที่ทดสอบ' } : {}),
      ...(hasStaffSession && !authorized ? { authCode: 'UNAUTHORIZED' } : {}),
    } });
  });

  async function open(width, height, asStaff) {
    staff = asStaff;
    await page.setViewportSize({ width, height });
    await page.goto(entry);
    await page.getByText(asStaff ? 'เจ้าหน้าที่' : 'มุมมองทั่วไป', { exact: true }).waitFor();
    await page.getByRole('heading', { name: firstTask.title }).waitFor();
    await page.evaluate(() => document.fonts.ready);
  }

  const calendar = page.getByRole('complementary', { name: 'ปฏิทินเดือน' });
  const calendarToggle = page.getByRole('button', { name: 'ปฏิทินเดือน', exact: true });
  const agenda = page.getByRole('region', { name: 'รายการตารางงาน' });
  const selectedCalendarDate = calendar.getByRole('button', { pressed: true });
  const search = page.getByRole('searchbox', { name: 'ค้นหาตารางงาน' });

  let minimumContrast = Infinity;
  for (const width of [360, 390, 768, 1440]) {
    for (const asStaff of [false, true]) {
      const height = width >= 768 ? 900 : 640;
      await open(width, height, asStaff);
      const name = asStaff ? /มีงาน.*มีวันลา/ : /มีงาน/;
      const selection = page.getByRole('navigation', { name: 'สัปดาห์ที่แสดง' }).getByRole('button', { name, pressed: true });
      check((await selection.getAttribute('aria-current', { timeout: 2000 })) === 'date', 'Select Bangkok today on initial load');
      await page.getByRole('heading', { name: 'วันนี้ · 8 ธ.ค. 2569' }).waitFor();
      const firstRow = page.getByRole('article').filter({ has: page.getByRole('heading', { name: firstTask.title }) });
      for (const value of [firstTask.time, firstTask.title, firstTask.location]) {
        const box = await firstRow.getByText(value, { exact: true }).boundingBox();
        check(box && box.y >= 0 && box.y + box.height <= height && box.x + box.width <= width,
          `${value} must fit above the fold at ${width}px`);
      }
      check(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), 'The page must fit the viewport width');
      const view = asStaff ? 'staff' : 'public';
      await page.screenshot({ path: `.impeccable/review/${view}-${width}.png`, scale: 'css', fullPage: true });
      if (asStaff && width === 390) {
        await page.screenshot({ path: '.impeccable/review/mobile.png', scale: 'css', fullPage: true });
      }
      if (width < 896) {
        await calendarToggle.press('Enter');
        await selectedCalendarDate.waitFor();
      } else {
        const [calendarBox, agendaBox] = await Promise.all([calendar.boundingBox(), agenda.boundingBox()]);
        check(calendarBox && agendaBox && calendarBox.x + calendarBox.width <= agendaBox.x,
          'Month calendar and agenda must be side by side on desktop');
      }
      const ratios = await calendar.evaluate(node => {
        const context = document.createElement('canvas').getContext('2d');
        function luminance(color) {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const rgb = context.getImageData(0, 0, 1, 1).data.slice(0, 3);
          const linear = Array.from(rgb, value => {
            const channel = value / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
        }
        const textNodes = node.querySelectorAll('.schedule-month-grid > :first-child > *, button > :first-child');
        return Array.from(textNodes, text => {
          let surface = text;
          while (getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement;
          const ink = luminance(getComputedStyle(text).color);
          const paper = luminance(getComputedStyle(surface).backgroundColor);
          return (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05);
        });
      });
      const lowestRatio = Math.min(...ratios);
      minimumContrast = Math.min(minimumContrast, lowestRatio);
      check(ratios.length === 38 && lowestRatio >= 4.5,
        `Calendar text needs 4.5:1 at ${width}px (${lowestRatio.toFixed(2)}:1)`);
      const dates = await calendar.getByRole('button').evaluateAll(buttons =>
        buttons.map(button => ({ width: button.offsetWidth, height: button.offsetHeight })));
      check(dates.every(box => box.width >= 44 && box.height >= 44),
        `Calendar dates must have 44 × 44px targets at ${width}px`);
      check(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth),
        `The open calendar must fit the page at ${width}px`);
      if (width < 896) {
        await page.screenshot({ path: `.impeccable/review/${view}-${width}-calendar.png`, scale: 'css', fullPage: true });
        await selectedCalendarDate.focus();
        await selectedCalendarDate.press('Escape');
        check(await calendarToggle.evaluate(node => node === document.activeElement), 'Calendar Escape restores focus');
      }
      if (asStaff) {
        await page.getByText('งานที่ชนวันลา 1 งาน', { exact: true }).waitFor();
        await firstRow.getByText('พิม ทดสอบ · ลา', { exact: true }).waitFor();
        await firstRow.getByRole('button', { name: 'ดูรายละเอียดและหมายเหตุ' }).click();
        await firstRow.getByText(firstTask.details, { exact: false }).waitFor();
        await firstRow.getByText(firstTask.notes, { exact: false }).waitFor();
      } else {
        check(!(await page.getByText(/พิม ทดสอบ|ชนวันลา|รายละเอียดสำหรับเจ้าหน้าที่/).count()), 'Public View must exclude staff information');
      }
    }
  }

  extended = true;
  await open(390, 640, true);
  await agenda.getByText('ผู้ลาอนุมัติแล้ว · 1 คน', { exact: true }).click();
  await agenda.getByText('ลาพักผ่อน', { exact: true }).waitFor();
  const agendaText = await agenda.innerText();
  const expected = ['08:30', '10:30', '13:30', 'ทั้งวัน', '8–9 ธ.ค. 2569', 'ผู้ลาอนุมัติแล้ว', 'วันเกิดนิด ทดสอบ'];
  let position = -1;
  for (const value of expected) {
    const index = agendaText.indexOf(value, position + 1);
    check(index > position, `Agenda must include ${value} in order`);
    position = index;
  }
  await agenda.getByText('งานที่ชนวันลา 2 งาน', { exact: true }).waitFor();
  const multiDayTask = agenda.getByRole('article').filter({ has: page.getByRole('heading', { name: 'เตรียมเอกสาร' }) });
  await multiDayTask.getByText('พิม ทดสอบ · ลา', { exact: true }).waitFor();
  const week = page.getByRole('navigation', { name: 'สัปดาห์ที่แสดง' });
  await week.getByRole('button', { name: /วันพุธ/ }).click();
  await agenda.getByRole('heading', { name: 'เตรียมเอกสาร' }).waitFor();
  await multiDayTask.getByText('พิม ทดสอบ', { exact: true }).waitFor();
  check(!(await agenda.getByText(/งานที่ชนวันลา|พิม ทดสอบ · ลา/).count()), 'Conflict belongs to its projected day');

  await week.getByRole('button', { name: /วันอาทิตย์/ }).click();
  await agenda.getByText('ไม่มีรายการตามตารางในวันที่เลือก', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'กลับไปวันนี้' }).click();
  const filters = page.locator('summary').filter({ hasText: 'กรองตามประเภท' });
  await filters.click();
  await page.getByRole('button', { name: /เฉพาะผู้ลา/ }).click();
  check(!(await agenda.getByRole('heading', { name: firstTask.title }).count()), 'Category filter works without first focusing search');
  await filters.click();
  await page.getByRole('button', { name: /^ทั้งหมด/ }).click();
  await page.getByRole('searchbox').fill('ตรวจเยี่ยม');
  await agenda.getByRole('heading', { name: 'ตรวจเยี่ยมงานสุขภาพชุมชน' }).waitFor();
  check(!(await agenda.getByRole('heading', { name: firstTask.title }).count()), 'Search still filters the agenda');
  await page.getByRole('button', { name: 'ล้างคำค้นหา' }).click();
  await page.getByRole('button', { name: 'ปฏิทินเดือน', exact: true }).click();
  await calendar.getByRole('button', { name: /วันพุธ.*9 ธ.ค./ }).click();
  await agenda.getByRole('heading', { name: 'เตรียมเอกสาร' }).waitFor();

  authorized = false;
  await page.getByRole('button', { name: 'รีเฟรชตารางงาน' }).click();
  await page.getByText('มุมมองทั่วไป', { exact: true }).waitFor();
  check(!(await page.getByText(/พิม ทดสอบ|ชนวันลา|วันเกิดนิด ทดสอบ/).count()),
    'Downgrading to Public View must remove every staff-only entry');

  extended = false;
  authorized = true;
  for (const asStaff of [false, true]) {
    await open(1440, 900, asStaff);
    const thursday = calendar.getByRole('button', { name: /วันพฤหัสบดี.*10 ธ.ค./ });
    const thursdayTask = agenda.getByRole('heading', { name: 'ตรวจเยี่ยมชุมชน', exact: true });
    await thursday.press('Enter');
    await thursdayTask.waitFor();
    check(await thursday.evaluate(node => node === document.activeElement), 'Desktop date selection keeps focus in the calendar');
    await search.fill('ไม่ตรงกับงานทดสอบ');
    await agenda.getByText('ไม่พบรายการที่ตรงกับตัวกรอง', { exact: true }).waitFor();
    await thursdayTask.waitFor({ state: 'hidden' });
    await search.fill('ตรวจเยี่ยม');
    await thursdayTask.waitFor();
  }

  const title = page.getByRole('heading', { name: firstTask.title });
  for (const width of [896, 1024, 1440]) {
    await open(width, 900, true);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    const titleBox = await title.boundingBox();
    check(titleBox && titleBox.width >= 200 &&
      await page.evaluate(() => document.documentElement.scrollWidth === innerWidth),
    `The agenda needs readable space at ${width}px and 200% text size`);
  }

  await open(360, 640, true);
  const size = await title.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  check(await title.evaluate(node => parseFloat(getComputedStyle(node).fontSize)) >= size * 2,
    'Task text must reach double its initial size');
  check(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth),
    'The page must have no horizontal overflow at 200% text scaling');
  const row = agenda.getByRole('article').filter({ has: title });
  const [rowBox, timeBox, titleBox] = await Promise.all([
    row.boundingBox(), row.getByText(firstTask.time, { exact: true }).boundingBox(), title.boundingBox(),
  ]);
  check(rowBox && timeBox && titleBox && timeBox.y + timeBox.height <= titleBox.y &&
    titleBox.width >= rowBox.width * 0.9, 'At 200% text size, the time and title must reflow onto separate rows');
  const detail = row.getByRole('button', { name: 'ดูรายละเอียดและหมายเหตุ' });
  await detail.press('Enter');
  await agenda.getByText(firstTask.notes, { exact: false }).waitFor();
  await page.screenshot({ path: '.impeccable/review/staff-360-text-200.png', scale: 'css', fullPage: true });
  const saturday = week.getByRole('button', { name: /วันเสาร์/ });
  await saturday.focus();
  await saturday.press('Enter');
  check(await saturday.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    return node === document.activeElement && bounds.left >= 0 && bounds.right <= innerWidth;
  }), 'A focused week date remains visible after selection at 200% text scaling');
  check(await saturday.evaluate(node => {
    const style = getComputedStyle(node);
    return node.matches(':focus-visible') && style.outlineStyle === 'solid' &&
      parseFloat(style.outlineWidth) >= 2 && parseFloat(style.outlineOffset) <= -2;
  }), 'The selected week date must show its keyboard focus ring on the dark selected background');
  const month = page.getByRole('button', { name: 'ธันวาคม 2569' });
  await month.focus();
  await month.press('Enter');
  const previous = page.getByRole('button', { name: 'เดือนก่อนหน้า' });
  const previousBox = await previous.boundingBox();
  check(previousBox && previousBox.width >= 44 && previousBox.height >= 44,
    'Month navigation must be accessible with a 44px target');
  const monthChoicesFit = await previous.evaluate(node => {
    const panel = node.closest('#monthPicker');
    return panel.scrollWidth === panel.clientWidth;
  });
  check(monthChoicesFit, 'Month options wrap within the picker at 200% text scaling');
  await previous.press('Escape');
  check(await month.evaluate(node => node === document.activeElement), 'Escape returns focus to the month trigger');

  await month.press('Enter');
  await previous.press('Enter');
  const newMonth = page.getByRole('button', { name: 'พฤศจิกายน 2569' });
  await newMonth.waitFor();
  check(await newMonth.evaluate(node => node === document.activeElement), 'Changing month returns focus to the month trigger');

  await open(360, 640, true);
  await search.focus();
  await page.keyboard.press('Tab');
  const filtersControl = page.locator('summary').filter({ hasText: 'กรองตามประเภท' });
  check(await filtersControl.evaluate(node => {
    const style = getComputedStyle(node);
    return node === document.activeElement && style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2;
  }), 'Tab from search to a visible category focus indicator');

  await open(1440, 3120, true);
  await page.screenshot({ path: '.impeccable/review/desktop.png', scale: 'css', fullPage: true });
  await open(426, 923, true);
  await page.screenshot({ path: '.impeccable/review/comp-size-candidate.png', scale: 'device' });
  return `PASS Schedule Viewer first viewport and keyboard journeys (calendar minimum ${minimumContrast.toFixed(2)}:1)`;
}
