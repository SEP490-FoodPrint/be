# Tasks: Lịch cung cấp và dự trù nguyên liệu

**Input** [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1 - Nền tảng

- [x] T001 Dùng lại phép đọc dự trù của T37-1 tại `src/modules/supply-order/fresh-demand.service.ts`.
- [x] T002 Dùng lại scope, hợp đồng, mốc giờ và router trong `src/modules/supplier-supply-forecast/`.

## Phase 2 - US1: Timeline NCC

- [x] T003 [US1] Dùng lại endpoint danh sách và test timeline của T37-2 tại `src/modules/supplier-supply-forecast/` và `tests/supplier-supply-forecast.test.ts`.

## Phase 3 - US2: Khung tuần

- [x] T004 [US2] Truy vấn tuần mặc định, thực đơn, ngày nghỉ và đơn ngày tại `src/modules/supplier-supply-forecast/supplier-supply-forecast.repository.ts`.
- [x] T005 [US2] Lập khung ngày/đợt, dự trù và đơn đã đặt tại `src/modules/supplier-supply-forecast/supplier-supply-forecast.service.ts`.
- [x] T006 [US2] Kết nối route chi tiết với validation và DTO tại `src/modules/supplier-supply-forecast/`.
- [x] T007 [US2] Kiểm tra phạm vi, trạng thái ô, lượng, tạm dừng và tuần mặc định tại `tests/supplier-supply-forecast.test.ts`.

## Phase 4 - Xác minh

- [x] T008 [P] Bổ sung ma trận quyền tại `docs/AUTHORIZATION.md`.
- [x] T009 Chạy các gate trong `package.json` và ghi kết quả vào báo cáo T37-3.

## Dependencies

Nền tảng phục vụ cả hai story. US2 dùng chung phạm vi và router của US1, đọc riêng dữ liệu chi tiết. Ma trận quyền có thể cập nhật song song với triển khai và test US2.
