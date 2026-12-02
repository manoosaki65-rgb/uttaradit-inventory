# ผลตรวจรับส่วนที่ 1 — Inventory API อ่านและค้นหา

วันที่ 2 ธันวาคม 2569; ทดสอบเสร็จ 2/12/2569 20:14:46 (ประเทศไทย)

สถานะ: เปิดใช้งานบน Worker เดิมและหยุดรอตรวจรับ ก่อนเริ่มส่วนที่ 2

## Repository และ Deployment

- Repository เดิม: https://github.com/manoosaki65-rgb/uttaradit-inventory
- Branch งาน: codex/inventory-read-api
- URL เดิม: https://uttaradit-inventory.manoosaki65.workers.dev/
- Production ก่อนงาน: 4a736344-897d-4bb0-a6aa-2779b04e49b6 (ตรวจพบ rollback วันที่ 30 พ.ย.)
- Production หลังงาน: 83837298-145e-4262-b36f-e899211f0d88
- D1 เดิม: uttaradit-inventory-db / c7f211ac-f65d-45e6-a35d-a47759a5e54d
- อ่านจาก inventory_test_register ซึ่งเป็นตาราง Production จริง ไม่ย้ายไป inventory ซึ่งเป็นข้อมูลคนละชุด

## Endpoint และ Authentication

| Endpoint (GET เท่านั้น) | การใช้งาน |
|---|---|
| /api/v1/inventory | ค้นหา/อ่าน/แบ่งหน้า |
| /api/v1/daily?date=2026-12-02 | รายการลงรับประจำวัน |
| /api/v1/summary | จำนวนและยอดรวม |

Authorization: Bearer <INVENTORY_READ_TOKEN> เก็บ token จริงใน .credentials/inventory-read-token.txt นอก Repository ห้ามใส่ใน URL หรือแชต ดู docs/INVENTORY-READ-API.md และ docs/inventory-read-openapi.json สำหรับการใช้งานและนำเข้า GPT Actions

## ผลทดสอบ

- ชุดทดสอบในเครื่อง: 14/14 ผ่าน ใช้ฐานข้อมูลสำรองในหน่วยความจำ ไม่มีการ import ลง D1
- Version URL ก่อนใช้งานจริง: 30/30 ผ่าน
- URL Production หลังเปิด API: 30/30 ผ่าน
- ค้นเลข Inventory ชื่อรายการภาษาไทย หน่วยงาน แหล่งเงิน ปีงบประมาณ ปีแหล่งเงิน และวันที่ลงรับได้
- ปีงบประมาณ 2570 ตามวันที่รับ: 803 รายการ; ปีแหล่งเงิน 70/2570: 987 รายการ (เป็นคนละเงื่อนไข)
- วันที่ 2 ธันวาคม 2569: 16 รายการ
- อ่านครบ 10 หน้า รวม 4,891 รายการ ไม่มี id ซ้ำ
- ยอดรวมทะเบียน: 1,496,740,959.34 บาท; 137 หน่วยงาน
- token ขาด/ผิดคืน 401; token อ่านใช้เข้าสู่ legacy API ไม่ได้; ตัวกรองผิดคืน 400
- ทดสอบคำสั่ง POST/PUT/PATCH/DELETE/OPTIONS/HEAD ในเครื่อง ถูกปฏิเสธ 405 ก่อน query; การทดสอบจริงเรียกเฉพาะ GET และ SELECT
- หน้าเข้าสู่ระบบ HTML, หน้า index HTML, JS, CSS และ PDF worker เดิมรวม 5 ไฟล์ตรงทุกไบต์
- Backend สิทธิ์/session/procurement ตรงกับ active version เดิม เพิ่มเพียงการเรียก read API ก่อน handler เดิม
- แก้ข้อจำกัด LIKE pattern 50 bytes ของ D1 โดยใช้ instr กับ SQL parameters

## จำนวนข้อมูลก่อนและหลัง

| ตาราง | ก่อน | หลัง |
|---|---:|---:|
| import_batches | 16 | 16 |
| inventory | 4334 | 4334 |
| inventory_backup_before_master_20261003_verified | 227 | 227 |
| inventory_backup_before_master_4107 | 227 | 227 |
| inventory_backup_before_master_connect | 75 | 75 |
| inventory_deleted_archive | 2 | 2 |
| inventory_master_new | 0 | 0 |
| inventory_master_stage_20261003_verified | 4107 | 4107 |
| inventory_test_deleted_archive | 0 | 0 |
| inventory_test_imports | 3 | 3 |
| inventory_test_procurement | 17 | 17 |
| inventory_test_register | 4891 | 4891 |

Hash ของทุกแถวใน inventory_test_register และ inventory_test_procurement ตรงกันก่อน–หลัง ยืนยันข้อมูลสองตารางที่เว็บใช้งานไม่เปลี่ยน ไม่ได้ทำ migration หรือเขียน D1 ในงานนี้

## สำรองและการกู้กลับ

สำรองเต็ม D1 เป็น backups/inventory-d1-before.sql, ประวัติ Source Git เป็น backups/inventory-source-before.bundle, Source/Source map ของ active version และ Assets เดิมอยู่ backups/active-version ข้อมูลสำรองมีข้อมูลจริงจึงไม่ push เข้า GitHub

- backups/inventory-d1-before.sql: SHA-256 `3ed9479c88889c09d5d9e4db57fbb8a3e3caae0ace622a52a303187202eeccd9`
- backups/inventory-source-before.bundle: SHA-256 `c8d7c8220572e468c1f3754ede1e6ae9c8527758b68349798952caeb297d0e30`

หากต้องย้อนเฉพาะโค้ด ใช้ Deployment version เดิม 4a736344-897d-4bb0-a6aa-2779b04e49b6 ผ่าน Cloudflare Dashboard หรือ Wrangler rollback โดยไม่ restore D1 เพราะงานนี้ไม่เปลี่ยนข้อมูล

## ปัญหาและข้อจำกัดที่เหลือ

1. ยังไม่ได้ติดตั้ง GPT Action หรือทดสอบจากบัญชี ChatGPT ของผู้ใช้ จัดเตรียม OpenAPI และ token แล้ว การอ่าน HTTP สำเร็จไม่เท่ากับเชื่อม ChatGPT สำเร็จ
2. Frontend Source บน GitHub ล้าหลัง Production งานนี้รักษา Assets จริงครบ 5 ไฟล์และสำรองไว้ ไม่ได้แก้ UI ห้าม build/deploy frontend เก่าทับโดยไม่ตรวจความตรงกัน
3. ไม่สมัครบริการ ไม่ซื้อเครดิต ไม่ผูกบัตร ไม่สร้าง Workers/D1 ใหม่ และไม่เปลี่ยนแพ็กเกจบัญชี แต่ OAuth ปัจจุบันอ่านรายการแพ็กเกจไม่ได้ (403) จึงยังยืนยันสถานะ Free Plan ของบัญชีจาก API ไม่ได้
4. ยังไม่ทำการล็อกปีแหล่งเงินหรือ API เพิ่ม–แก้ไข ตามขอบเขตล่าสุดที่ให้ทำเฉพาะส่วนอ่านก่อน
