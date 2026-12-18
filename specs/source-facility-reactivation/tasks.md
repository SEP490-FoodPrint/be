# Tasks — Kích hoạt lại cơ sở nguồn cung

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1 — Backend

- [x] T001 Thêm route, controller, schema và Request DTO kích hoạt lại (FR-001).
- [x] T002 Thêm truy vấn đình chỉ, kiểm tra trong transaction và cập nhật trạng thái có điều kiện (FR-002, FR-003).
- [x] T003 Ánh xạ cờ đình chỉ vào DTO danh sách, chi tiết và thao tác ghi (FR-004).

## Phase 2 — Frontend

- [x] T004 Thêm client API, xác nhận, làm mới dữ liệu và hiển thị đình chỉ bằng token sẵn có (FR-005).

## Phase 3 — Kiểm thử

- [x] T005 Bổ sung ca kiểm thử API quản lý cơ sở nguồn cung (SC-001, SC-002).
- [ ] T006 Chạy kiểm tra theo BUG9 và ghi kết quả thực tế.
