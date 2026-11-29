# Tasks: Cấu hình cách nhập hàng Đợt 1

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

- [x] T001 Migration, Prisma schema, quyền BGH (FR-001).
- [x] T002 API đọc/sửa cấu hình trong module organization (FR-002).
- [x] T003 Chặn Đợt 1 theo ngày chỉ khi tự động theo tuần (FR-003).
- [x] T004 Chặn tạo yêu cầu tuần khi xác nhận từng ngày (FR-004).
- [x] T005 Nhắc giờ Đợt 1 cho trường xác nhận từng ngày (FR-005).
- [x] T006 Email báo tạo yêu cầu tuần chỉ cho trường tự động (FR-006).
- [x] T007 Cập nhật `tests/organization.test.ts`; `tsc`, ESLint, Prettier, test liên quan (SC-001).
- [ ] T008 Chạy migration trên database (`npx prisma migrate deploy`).
- [x] T009 FE: màn BGH "Nhập hàng Đợt 1"; màn Đồ tươi mở form Đợt 1 theo ngày khi trường xác nhận từng ngày.
