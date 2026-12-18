# Tasks: Cập nhật mở khóa điểm danh ngày kế tiếp, tổng quan quản trị trường và quy trình hợp đồng / đặt hàng

- [x] T001 Cập nhật logic mở điểm danh ngày học kế tiếp theo `servingEnd` bữa cuối có thực đơn (`meal-attendance.repository.ts`, `meal-attendance.service.ts`, `process-reminder.ts`).
- [x] T002 Bổ sung khối dữ liệu `system` và sửa kiểu `SystemOverview` trong `school-overview.service.ts`.
- [x] T003 Thu gọn thông báo chấm dứt hợp đồng và thông điệp chặn chọn thay thế trước `COMPLETED` (`contract-termination.service.ts`).
- [x] T004 Tự sinh `contractNo` khi lưu hợp đồng nháp ở backend (`supplier-onboarding.service.ts`).
- [x] T005 Lọc nguyên liệu theo hợp đồng hiệu lực khi NCC tạo đơn thủ công (`supplier-order.repository.ts`, `supplier-order.service.ts`).
- [x] T006 Bổ sung unit test cho `meal-attendance`, `school-overview`, `contract-termination`, `supplier-onboarding`, `supplier-order-creation` và chạy `npm run validate` + `spec-gate.mjs`.
