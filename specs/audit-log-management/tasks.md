# Tasks: Nhật ký thao tác (BC-07, đợt A)

- [x] T001 Migration `20270105000100_audit_logs`: bảng, CHECK, index, trigger chỉ thêm dòng, quyền `audit_log.view` cho `SCHOOL_ADMINISTRATION`.
- [x] T002 Prisma model `AuditLog`, quan hệ ngược; `permission-catalog.ts`.
- [x] T003 Module `audit-log`: catalog, repository, service, validation, DTO, controller, routes; đăng ký `/api/audit-logs`.
- [x] T004 Ghi nhật ký cho điều chỉnh BC-04 (gửi, duyệt, từ chối, rút).
- [x] T005 Ghi nhật ký cho tài khoản trường (tạo, sửa, khoá/mở) và tắt/bật quyền.
- [x] T006 Ghi nhật ký cho mốc thời gian quy trình của trường.
- [x] T007 `tests/audit-log.test.ts` (thêm vào `test:unit`); cập nhật `record-correction.test.ts`, `school-time-windows.test.ts`.
- [x] T008 Chạy thật trên DB local: sửa, khoá/mở, tắt/bật quyền ghi đúng; BGH bị 403; DELETE trực tiếp bị trigger chặn.
- [ ] T009 FE: màn "Nhật ký thao tác" cho Quản trị trường (PR riêng ở `fe`).
- [ ] T010 Đợt sau: thực đơn, món, kiểm nhận, kho, mẻ nấu, lưu mẫu, phát suất; nhóm nhạy cảm dùng `sensitive`.
