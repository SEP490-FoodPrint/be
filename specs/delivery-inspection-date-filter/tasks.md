# Tasks: Lọc ngày ở Kiểm tra nguyên liệu so đúng ngày giao của đơn

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

- [x] T001 `inspectionDateRange` trả khoảng thời điểm (`at`) và khoảng ngày lịch (`days`) (FR-001, FR-002).
- [x] T002 Repository dùng `range.days` cho `requestedDeliveryDate`, `range.at` cho các cột thời điểm (FR-001, FR-003).
- [x] T003 Test khoảng lọc ngày cụ thể và tuần trong `tests/delivery-inspections.test.ts` (SC-001).
- [x] T004 `tsc`, ESLint, Prettier, `test:unit` (SC-002).
- [ ] T005 CI đạt trên PR.
