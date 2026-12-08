# Tasks: Điều chỉnh dữ liệu đã niêm phong (BC-04, đợt 1)

- [x] T001 Migration `20270102000100_record_corrections`: bảng, CHECK, index, nới `chk_blockchain_proofs_event`, quyền `record_correction.approve`.
- [x] T002 Prisma model `RecordCorrection` và quan hệ ngược; `prisma validate`, `migrate diff` rỗng với DB local.
- [x] T003 `permission-catalog.ts`: quyền mới và cấp cho `SCHOOL_MANAGEMENT_BOARD`.
- [x] T004 `blockchain-proof.repository`: `nextProofs`, `correctionRecord` trong `proofSelect`; `latestCorrectableVersion`.
- [x] T005 `blockchain-proof.service`: snapshot cho phiên bản cũ đã có bản mới (FR-009); cờ `unapprovedCorrection` (FR-010); `prepareCorrection`.
- [x] T006 `blockchain-proof.verification`: `unapprovedCorrection` cho ra `INVALID_PROOF`.
- [x] T007 Module `record-correction`: validation, request/response DTO, repository, service, controller, routes; đăng ký `/api/record-corrections`.
- [x] T008 Test `tests/record-correction.test.ts`, thêm vào `test:unit`.
- [x] T009 typecheck, build, lint file đổi, `test:unit`.
- [ ] T010 Test DB-backed cho migration: CHECK người duyệt khác người gửi, unique `PENDING`, `version >= 1` cho kiểm nhận và mẻ nấu.
- [ ] T011 FE: trang "Duyệt điều chỉnh" của BGH (PR riêng ở `fe`).
- [ ] T012 Đợt sau: phát suất, thông báo email (FR-012), cờ `correction` ở API chi tiết (FR-014).
