---
name: "Notion Notify · Schedule Viewer"
description: "ระบบออกแบบหน้าตารางงาน สสอ.สอง แพร่ สำหรับมุมมองทั่วไปและเจ้าหน้าที่"
colors:
  primary: "#10443b"
  navigation-mint: "#e4f3ef"
  refresh-mint: "#c9e4df"
  work-green: "#275b31"
  calendar-green: "#0F6E56"
  warning-ink: "#8b4208"
  warning-paper: "#fdf0e3"
  leave-amber: "#934b09"
  selected-leave-amber: "#ffd48a"
  paper: "#fbfcfc"
  white: "#ffffff"
  body-ink: "#0c1928"
  muted-ink: "#3b444d"
  control-outline: "#9abbb8"
  week-outline: "#c2dbd6"
  card-outline: "#E2E8F0"
  row-divider: "#d2d9df"
typography:
  page-title:
    fontFamily: "Noto Sans Thai, sans-serif"
    fontSize: "2.09375rem"
    fontWeight: 700
    lineHeight: 1.16
  day-heading:
    fontFamily: "Noto Sans Thai, sans-serif"
    fontSize: "1.84375rem"
    fontWeight: 700
    lineHeight: 1.6
  task-title:
    fontFamily: "Noto Sans Thai, sans-serif"
    fontSize: "1.4375rem"
    fontWeight: 700
    lineHeight: 1.32
  task-meta:
    fontFamily: "Noto Sans Thai, sans-serif"
    fontSize: "1.1875rem"
    lineHeight: 1.35
  body:
    fontFamily: "Noto Sans Thai, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.55
  week-date:
    fontFamily: "Noto Sans Thai, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 650
    lineHeight: 1.2
  category-label:
    fontFamily: "Noto Sans Thai, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
  mode-label:
    fontFamily: "Noto Sans Thai, sans-serif"
    fontSize: "1.1875rem"
    fontWeight: 600
    lineHeight: 1.35
rounded:
  compact-control: "0.5625rem"
  mode-badge: "0.625rem"
  shared-control: "0.75rem"
  calendar-card: "1rem"
spacing:
  week-gap: "0.25rem"
  row-column-gap: "0.5rem"
  section-gap: "1rem"
  touch-minimum: "2.75rem"
  frame-maximum: "72rem"
components:
  schedule-navigation:
    backgroundColor: "{colors.navigation-mint}"
  month-button:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.body-ink}"
    rounded: "{rounded.compact-control}"
    padding: "0.35em 0.65em"
  refresh-label:
    backgroundColor: "{colors.refresh-mint}"
    textColor: "{colors.primary}"
    rounded: "{rounded.compact-control}"
    padding: "0.375rem 0.5rem"
  week-day:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.body-ink}"
    typography: "{typography.week-date}"
    rounded: "{rounded.compact-control}"
  week-day-selected:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.white}"
  search-field:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.compact-control}"
    padding: "0.375rem 44px"
  category-selected:
    backgroundColor: "{colors.calendar-green}"
    textColor: "{colors.white}"
    typography: "{typography.category-label}"
    padding: "0.5rem 0.875rem"
  month-calendar:
    backgroundColor: "{colors.white}"
    rounded: "{rounded.calendar-card}"
    padding: "0.5rem"
  conflict-summary:
    backgroundColor: "{colors.warning-paper}"
    textColor: "{colors.warning-ink}"
    rounded: "{rounded.compact-control}"
    padding: "0.25rem 0.25rem 0.25rem 0.75rem"
  task-row:
    textColor: "{colors.body-ink}"
    typography: "{typography.task-title}"
    padding: "1rem 0 1.1875rem"
  mode-badge:
    textColor: "{colors.white}"
    typography: "{typography.mode-label}"
    rounded: "{rounded.mode-badge}"
    padding: "0.375rem 0.625rem"
---

# Design System · Notion Notify Schedule Viewer

## Overview

**ทิศทางการออกแบบ “A · รายการอ่านเร็ว”**

หน้าตารางงานใช้ส่วนหัวหน่วยงานสีเขียวเข้ม แถบเลือกวันเขียวฟ้าอ่อน และรายการพื้นขาวนวล โดยจัดลำดับให้คนที่เปิดจาก LINE เห็นวันที่ เวลา ชื่องาน และสถานที่ก่อนรายละเอียด มุมมองเจ้าหน้าที่เพิ่มสรุปงานที่ชนวันลาและรายละเอียดตามสิทธิ์

เอกสารนี้บันทึกแนวทางเฉพาะของ Schedule Viewer ภายใต้มาตรฐาน UI ร่วมของโครงการ [Schedule Viewer](web/schedule/index.html) · [CSS ของ Schedule Viewer](web/assets/schedule.css) · [มาตรฐาน UI ร่วม](DESIGN-SYSTEM.md)

- เวลาและชื่องานอยู่ในแนวเดียวกันเมื่อพื้นที่พอสำหรับสองคอลัมน์
- การเลือกวันและการค้นหาอยู่ติดกันพร้อมข้อความระบุขอบเขต
- สถานะใช้ข้อความและรูปทรงกำกับสี

## Colors

- **Primary** ใช้เขียวสนเข้ม `primary` กับส่วนหัว วันที่เลือกในแถบสัปดาห์ และข้อความขอบเขตค้นหา พื้นแถบเลือกวันใช้ `navigation-mint` ส่วนปุ่มอัปเดตใช้เขียวฟ้าเข้มขึ้น `refresh-mint` ปฏิทินเดือนและตัวกรองที่เลือกใช้เขียวของระบบร่วม `calendar-green`
- **Secondary** วงกลมเขียว `work-green` สื่อว่ามีงาน ดาวสีเดียวกันสื่อว่าวันนั้นมี “งานของฉัน” ในแถบสัปดาห์ของเจ้าหน้าที่ ข้าวหลามตัด `leave-amber` สื่อว่ามีวันลา วันที่เลือกใช้วงกลมหรือดาวสีขาว และข้าวหลามตัดอำพันอ่อนบนพื้นเขียวเข้ม
- **Tertiary** ใช้ `warning-ink` และ `warning-paper` กับสรุปงานที่ชนวันลา ใช้ `warning-ink` ร่วมกับคำว่า “ลา” หลังชื่อผู้รับผิดชอบในรายการ
- **Neutral** พื้นรายการใช้ `paper` หัวข้อและเวลาใช้ `body-ink` ส่วนสถานที่และข้อมูลประกอบใช้ `muted-ink` แยกขอบช่องควบคุมออกจากเส้นคั่นรายการด้วย `control-outline` และ `row-divider`

## Typography

Schedule Viewer ใช้ Noto Sans Thai ตามแนวทางที่อนุมัติไว้สำหรับหน้านี้ และโหลดฟอนต์จากไฟล์ในโครงการ ชื่อหน้ากับหัววันที่ใช้น้ำหนัก 700 ส่วนเวลาและชื่องานใช้ `task-title` ร่วมกัน ให้ข้อมูลสถานที่และชื่อผู้รับผิดชอบอยู่บรรทัดถัดไปด้วย `task-meta` เมื่อ viewport กว้างไม่เกิน 415px ให้ใช้ขนาดตัวอักษรชุดกะทัดรัด หน่วย rem รองรับการขยายตัวอักษร

ใช้ตัวเลขความกว้างคงที่กับเวลา เลขวันที่ และตัวนับ แสดงวันที่ภาษาไทยและปี พ.ศ. จากตัวจัดรูปแบบวันที่ของโครงการ แสดงข้อความ “ทั้งวัน” สำหรับงานที่ไม่มีเวลาเริ่ม เวลาอิงเขตเวลา `Asia/Bangkok` [ตัวจัดรูปแบบวันที่](web/shared/date.js)

## Layout

- **กรอบหน้ากว้างต่ำกว่า 56rem** ใช้คอลัมน์เดียว เรียงส่วนหัวหน่วยงานและป้ายมุมมอง ตัวเลือกเดือนและปุ่มอัปเดต แถบสัปดาห์ ช่องค้นหาและปุ่มปฏิทินเดือน ต่อด้วยหัววันที่ สรุปงานชนวันลาเมื่อมีข้อมูล และรายการตามเวลา เมื่อผู้ใช้เปิดปฏิทินเดือน ให้วางปฏิทินเหนือรายการ การขยายตัวอักษรอาจทำให้เดสก์ท็อปกลับมาใช้คอลัมน์เดียว
- **กรอบหน้ากว้างตั้งแต่ 56rem** ใช้ container query ของ `schedule-frame` วางตัวควบคุมและปฏิทินเดือนทางซ้ายในคอลัมน์ 22.5–24rem วางรายการด้านขวาให้เริ่มจากด้านบน เว้นร่อง 1rem และจำกัดกรอบที่ 72rem ปฏิทินเดือนเปิดค้างพร้อมสรุปของเดือน
- รายการแต่ละแถวใช้คอลัมน์เวลา `minmax(3.75rem, 20%)` และคอลัมน์เนื้อหาที่ยืดได้ เมื่อพื้นที่เนื้อหาของรายการกว้างไม่เกิน `15em` ตามขนาดตัวอักษรปัจจุบัน ให้เวลาและปุ่มรายละเอียดอยู่เหนือชื่องาน เพื่อให้ชื่อและสถานที่ใช้ความกว้างได้เต็มแถว
- แถบสัปดาห์มีเจ็ดวันเรียงอาทิตย์ถึงเสาร์ ทุกช่องกว้างอย่างน้อย 2.75rem เมื่อพื้นที่แคบมากให้เลื่อนเฉพาะกริดวันที่

## Elevation & Depth

ใช้สีพื้นแยกส่วนหัว แถบเลือกวัน และรายการ ใช้เส้นคั่นบางในรายการ กล่องปฏิทินและเมนูแบบลอยใช้พื้นขาว ขอบบาง และเงา `shadow-card` จากระบบร่วม [มาตรฐาน UI ร่วม](DESIGN-SYSTEM.md#foundations-และ-tokens)

## Shapes

ใช้มุม `compact-control` กับปุ่มเลือกเดือน ช่องค้นหา ช่องวันในแถบสัปดาห์ และแถบสรุปงานที่ชนวันลา ปฏิทินใช้มุม `calendar-card` ส่วนตัวกรองประเภทเป็นทรงแคปซูล ช่องเลือกวันในแถบสัปดาห์และปฏิทินเดือนมีพื้นที่กดอย่างน้อย 2.75 × 2.75rem ปุ่มไอคอนเปิดตัวกรองข้างช่องค้นหามีพื้นที่กดอย่างน้อย 44 × 44px

## Components

- **ส่วนหัวและป้ายมุมมอง** แสดงชื่อ “ตารางงาน” และ “สสอ.สอง แพร่” คู่ข้อความ “เจ้าหน้าที่” หรือ “มุมมองทั่วไป” ป้ายแจ้งการตรวจสิทธิ์ผ่าน live region
- **ตัวควบคุมเดือนและแถบสัปดาห์** ปุ่มชื่อเดือนเปิดตัวเลือกเดือน ปุ่มอัปเดตแยกไว้ต่างหาก วันที่เลือกใช้พื้นเขียวสนและ `aria-pressed` วันนี้มี `aria-current="date"` เลือกวันว่างได้ถ้าอยู่ในช่วงที่เปิดให้ดู ใช้วงกลมโปร่งกับวันที่กำลังโหลดข้อมูล และขีดกับวันที่โหลดข้อมูลไม่สำเร็จ พร้อมคำอธิบายใต้แถบ
- **ค้นหาและกรอง** แสดงขอบเขตวันหรือเดือนใต้ช่องค้นหา ตัวกรองประเภทอยู่ในเมนูด้านขวาของช่องค้นหา ยอดที่แสดงบนตัวกรองเป็นยอดรวมทั้งเดือนก่อนกรอง เก็บคำค้นและตัวกรองที่ยังใช้ได้เมื่อเปลี่ยนเดือนหรือเลือกค้นหาทั้งเดือน
- **ปฏิทินเดือน** ใช้กริดเจ็ดคอลัมน์ ข้อความอธิบายเครื่องหมาย และกรอบโฟกัสด้านในช่องวัน ปุ่ม “ปฏิทินเดือน” เปิดหรือปิดปฏิทินในหน้าจอแบบคอลัมน์เดียว
- **สรุปงานที่ชนวันลา** แสดงในมุมมองเจ้าหน้าที่เมื่องานในวันที่เลือกตรงกับตัวกรองและมีผู้รับผิดชอบลา นับหนึ่งครั้งต่องาน ปุ่ม “ดูงานที่ชนวันลา” เลื่อนและย้ายโฟกัสไปยังงานแรกตามลำดับเวลา
- **แถวงาน** แสดงเวลาก่อนชื่องาน สถานที่มีไอคอนหมุด และผู้รับผิดชอบมีไอคอนบุคคล ในมุมมองเจ้าหน้าที่ ปุ่มลูกศรเปิดรายละเอียดหรือหมายเหตุเมื่อมีข้อมูล และหมุนเมื่อเปิด

## Do's and Don'ts

### Do

- **Do** คงลำดับเวลา ชื่องาน สถานที่ และรายละเอียดตามสิทธิ์ให้ไล่อ่านได้จากมือถือ
- **Do** แสดงโฟกัสจากคีย์บอร์ดและใช้การเลื่อนทันทีเมื่อเปิด reduced motion รวมถึงหยุดแอนิเมชันระหว่างโหลด

### Don't

- **Don't** ใช้สีเพียงอย่างเดียวเพื่อแยกงาน วันลา วันที่กำลังโหลด และวันที่โหลดไม่สำเร็จ
- **Don't** แสดงข้อมูลผู้รับผิดชอบ วันลา หรือสรุปงานที่ชนวันลาในมุมมองทั่วไป
