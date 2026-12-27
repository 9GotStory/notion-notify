# notion-notify — ระบบแจ้งเตือนปฏิทินงานและระบบลางาน

repository นี้เก็บระบบ 3 ส่วนที่ deploy แยกกัน:

```text
notion-notify/
├─ apps/main/       Apps Script หลัก: ปฏิทิน ใบลา LINE และ trigger
├─ apps/webapp/     Apps Script API สำหรับผู้ดูแล
├─ web/             หน้า LIFF ตารางงาน และหน้าผู้ดูแลบน GitHub Pages
└─ scripts/         คำสั่ง push/deploy และ local test runner
```

หน้าเว็บและ LINE webhook เรียก Apps Script `/exec` โดยตรง Apps Script อ่าน `X-Line-Signature` ไม่ได้ จึงปฏิเสธ LINE webhook โดยค่าเริ่มต้น หากต้องใช้ปุ่มอนุมัติใน LINE หรือจับคู่กลุ่ม ให้ตั้ง `ALLOW_UNSIGNED_LINE_WEBHOOK=TRUE` พร้อมบันทึกการยอมรับความเสี่ยง

## แก้อะไร แล้ว deploy ที่ไหน

| ขอบเขต | ไฟล์ | วิธี deploy |
|---|---|---|
| สรุปเช้า ระบบลา LINE API | `apps/main/*.gs` | `scripts/push-main.sh` แล้ว `scripts/deploy-main.sh "คำอธิบาย"` |
| API ผู้ดูแล | `apps/webapp/WebApp.gs` | `scripts/push-webapp.sh` แล้ว `scripts/deploy-webapp.sh "คำอธิบาย"` |
| หน้าเว็บทั้งหมด | `web/` | `git push`; GitHub Actions deploy GitHub Pages |

การ push Apps Script ยังไม่เปลี่ยน production จนกว่าจะ deploy version ใหม่บน deployment เดิม ห้ามสร้าง deployment ใหม่โดยไม่จำเป็น เพราะ URL backend จะเปลี่ยน

## ค่าลับและค่าตั้งค่า

| ที่เก็บ | ค่า |
|---|---|
| Script Properties โปรเจกต์หลัก | `LINE_CHANNEL_ACCESS_TOKEN`, `NOTION_TOKEN`, `LOGIN_CHANNEL_ID`, `ADMIN_TOKEN`, `ALLOW_UNSIGNED_LINE_WEBHOOK=TRUE` (จำเป็นเมื่อใช้ปุ่มอนุมัติใน LINE) |
| Script Properties ที่ระบบสร้างเอง (โปรเจกต์หลัก) | `LEAVE_POSTBACK_SECRET` กุญแจเซ็นปุ่มอนุมัติใบลา |
| Script Properties โปรเจกต์ webapp | `ADMIN_TOKEN`, `SPREADSHEET_ID`, `NOTION_TOKEN_READONLY` |
| GitHub Environment `liff` | `LIFF_ID`, `SCHEDULE_LIFF_ID`, `API_URL`, `ADMIN_API_URL` |

`ADMIN_TOKEN` ต้องเป็นค่าสุ่มอย่างน้อย 32 ตัวอักษร (ระบบปฏิเสธค่าที่สั้นกว่านี้) และต้องตั้งค่าเดียวกันในทั้งโปรเจกต์หลักและ webapp เพื่อให้หน้า Admin จัดการใบลาผ่าน backend หลักได้ ห้าม commit token, secret หรือ URL ที่มี credential ลง repository

## คำสั่งตรวจสอบในเครื่อง

```bash
node scripts/test-apps-script.js
node scripts/test-leave-e2e.js
```

CI รัน regression tests ทั้งสองชุดและตรวจ syntax ของ JavaScript/Apps Script ทุก pull request

## เอกสาร

- [USER-ADMIN-GUIDE.md](USER-ADMIN-GUIDE.md) — คู่มือใช้งานประจำวันสำหรับผู้ใช้ ผู้อนุมัติ และผู้ดูแล พร้อมวิธีแก้ปัญหา
- [PRODUCTION-HANDOFF.md](PRODUCTION-HANDOFF.md) — acceptance gates, เจ้าของงาน, หลักฐาน, Go/No-Go และแบบส่งมอบ production
- [SETUP.md](SETUP.md) — การตั้งค่าฟังก์ชัน ชีต Notion และ LINE
