# Tasks: Mốc thời gian quy trình của trường và cảnh báo

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Cấu hình (PR1)

- [x] T001 Schema Prisma và migration SQL cho enum, 5 bảng, cột `dry_stock_min_shelf_days` kèm CHECK (Key Entities).
- [x] T002 Ba quyền mới và gán vai trò trong `permission-catalog.ts`; cập nhật test danh mục quyền (FR-005).
- [x] T003 Module `school-time-window`: API BGH `GET`/`PUT /school-time-windows/me` (FR-001–FR-003).
- [x] T004 Module `school-time-window`: API System Admin `GET`/`PUT /process-reminders` (FR-004).
- [x] T005 Ngưỡng hạn dùng khi tiếp nhận đọc từ trường, mặc định 7 (FR-011).
- [x] T006 Unit test validation, service, phân quyền HTTP và ngưỡng hạn dùng; thêm vào `test:unit` (SC-001).
- [x] T007 Cập nhật `docs/AUTHORIZATION.md`, `src/modules/README.md`, test migration (SC-003).

## Phase 2: Cảnh báo theo giờ (PR2)

- [x] T008 Hàm thuần: thời điểm đến hạn, cửa sổ 10 phút, ngày học, mốc tuần của thực đơn (FR-006, FR-008).
- [x] T009 Repository + runtime: claim chống trùng, người nhận vai trò trường và nhà cung cấp, ghi `EmailOutbox` (FR-007, FR-009, FR-010, FR-014).
- [x] T010 Unit test cho T008–T009 (SC-001).

## Phase 3: Cảnh báo đồ kho sắp hết hạn (PR3)

- [x] T011 Repository + runtime quét lô hết hạn ngày mai, email tổng hợp, nhật ký theo lô (FR-012, FR-014).
- [x] T012 Unit test cho T011 (SC-001).

## Phase 3b: Điều chỉnh sau rà soát

- [x] T016 Nhà cung cấp khai báo lô dùng ngưỡng hạn dùng của trường nhận hàng (FR-011).
- [x] T017 Cảnh báo sắp hết hạn chỉ cho đồ lưu kho `DRY_STOCK` (FR-012).
- [x] T018 Bỏ email nhắc dinh dưỡng Thứ Sáu–Chủ nhật trong `runMenuDeadlineReminders`, giữ nhắc BGH (FR-015).

## Phase 4: Tích hợp và kiểm tra

- [x] T013 Khởi động/dừng hai runtime trong `src/server.ts`; thêm test vào `test:unit`.
- [ ] T014 `npm run validate`, `npm run test:unit`, `npm run spec:check` (SC-002).
- [ ] T015 Test migration và test tích hợp đạt trên CI (SC-003).
