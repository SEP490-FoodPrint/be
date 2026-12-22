# Tasks: Cây truy xuất chỉ hiện sau khi công bố kết quả, lấy mẫu lưu làm gốc

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Backend

- [x] T001 Chặn `trace-tree` và `trace-snapshots` với vai trò trường trước kết quả, kèm unit test (FR-001).
- [x] T002 Repository `findBatchDishServings` (FR-004).
- [x] T003 DTO và hàm chọn gốc, cây lớp liên đới, cây lô vi phạm, kèm unit test (FR-002 đến FR-006).
- [x] T004 Nối vào `getTraceTree`, bỏ `buildTraceTreeFromSnapshot`, sửa unit test cũ (FR-002, FR-007).
- [x] T005 Sửa `tests/authorization.integration.test.ts`.

## Phase 2: Tài liệu & kiểm tra

- [x] T006 `docs/AUTHORIZATION.md`, `src/modules/README.md`, `docs/food-safety-incident-v2-plan.md`.
- [x] T007 `npm run validate`, `npm run test:unit`, `npm run test:local:authorization`.

## Phase 3: Frontend (repo `fe`)

- [x] T008 Ẩn cây và snapshot với vai trò trường trước kết quả; sửa câu trong form báo cáo (User Story 1).
- [x] T009 Hai tab, nút mẫu lưu, nút lớp, toàn màn hình (FR-008).
- [x] T010 Hộp thoại chế tài đọc `violatingLotTree`.
- [x] T011 Test FE, build, kiểm tra trên trình duyệt theo từng vai trò.

## Phase 4: Cây điều tra trước kết quả (FR-009)

- [x] T012 BE: `investigationTree`, bỏ nhánh trước kết quả của hai cây gốc mẫu lưu, sửa unit test, integration test và tài liệu.
- [x] T013 FE: một cây không tab trước kết quả, hai tab sau kết quả; test, build, kiểm tra trên trình duyệt.
- [x] T014 BE: giới hạn số suất ăn của lớp theo số suất đã chốt, kèm unit test (FR-010).
