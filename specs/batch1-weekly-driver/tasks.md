# Tasks: Nhắc việc và thông tin tài xế cho Đợt 1 theo tuần

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

- [x] T001 Nhắc NCC theo giờ giao riêng của đơn tuần; test `tests/process-reminders.test.ts` (FR-001).
- [x] T002 Nhắc BQL NL tạo yêu cầu tuần khi tuần sau chưa có; test (FR-002).
- [x] T003 Giờ giao gợi ý 06:30; FE khóa mốc "Nhận đơn hàng đợt 1" và chú thích hai mốc (FR-003).
- [x] T004 Validation, lưu và trả tên, số điện thoại tài xế; test `tests/supply-week.test.ts` (FR-004, FR-005).
- [x] T005 FE NCC nhập tài xế, FE BQL NL hiển thị (FR-004).
- [ ] T006 Chạy migration trên database (`npx prisma migrate deploy`).
