# Tasks: Báo cáo ngộ độc tập trung vào nguyên liệu và nguồn cung

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Backend

- [x] T001 `food-safety-incident`: hiển thị theo trạng thái, cây, snapshot (FR-001, FR-002, FR-003, FR-008).
- [x] T002 `food-safety-incident`: trường liên đới và cảnh báo (FR-004).
- [x] T003 `supplier-enforcement`: điều kiện nhận và duyệt chế tài (FR-005).
- [x] T004 `incident-sample-assessment`, `food-safety-inspection`: bỏ lỗi tại bếp và hai endpoint (FR-006, FR-007).
- [x] T005 Thuật ngữ trong thông báo và email (FR-009).
- [x] T006 Unit test cho T001 đến T005.

## Phase 2: Tài liệu & kiểm tra

- [x] T007 `src/modules/README.md`, `docs/AUTHORIZATION.md`, `docs/food-safety-incident-v2-plan.md`.
- [x] T008 `npm run validate`, `npm run test:unit`.

## Phase 3: Frontend (repo `fe`)

- [x] T009 Trang chi tiết, cây truy xuất, trường liên đới, chế tài, form xác nhận mẫu (FR-010).
- [x] T010 Test FE, build, kiểm tra trên trình duyệt.

## Phase 4: Bỏ gỡ đình chỉ nguồn cung

- [x] T011 `supplier-enforcement`: không nhận `RESTORE_SOURCE`, bỏ email gỡ; FE bỏ lựa chọn gỡ (FR-005).
