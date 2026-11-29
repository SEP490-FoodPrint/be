# Implementation Plan: Cấu hình cách nhập hàng Đợt 1

**Spec**: [spec.md](./spec.md)

## DB

- Migration `20261224000100_batch1_order_mode`: enum `batch1_order_mode`, cột `schools.batch1_order_mode` NOT NULL DEFAULT `WEEKLY_AUTO`; quyền `school_batch1_order_mode.manage` gán cho `SCHOOL_MANAGEMENT_BOARD`.
- `permission-catalog.ts`: thêm quyền và gán vai trò.

## Module `organization`

- Validation `batch1OrderModeBodySchema`, DTO request/response, repository `findBatch1OrderMode` / `updateBatch1OrderMode`.
- Service `getBatch1OrderMode` (BGH hoặc `supply_request.create`, trường trong phiên), `updateBatch1OrderMode` (chỉ BGH, trong `withSchoolTransaction`).
- Routes `GET` / `PATCH /schools/me/batch1-order-mode`.

## Thay đổi khác

- `supplier-onboarding.service.ts`: chặn Đợt 1 đồ tươi theo ngày chỉ khi trường `WEEKLY_AUTO`.
- `supply-week.service.ts`: `create` từ chối khi trường `DAILY_MANUAL`.
- `process-reminder.repository.ts` / `.runtime.ts`: đọc `batch1OrderMode`; giữ nhắc `SUPPLY_REQUEST_BATCH_1` cho trường `DAILY_MANUAL`.
- `menu-notification`: chỉ gửi email báo tạo yêu cầu tuần cho trường `WEEKLY_AUTO`.
- `supply-week`: `defaultDeliveryTime` luôn 06:30, bỏ đọc mốc "Nhận đơn hàng đợt 1" (FR-009).
- FE `MealServingTimes`: trường `WEEKLY_AUTO` khóa hai ô mốc Đợt 1 kèm chú thích (FR-009).
- `supply-week`: `defaultDeliveryTime` luôn 06:30, không đọc mốc "Nhận đơn hàng đợt 1"; FE khóa ô này khi trường `WEEKLY_AUTO` (FR-010).
- `process-reminder`: `supplierRecipients` (nhắc theo mốc) bỏ đơn có `week_id`; thêm `weeklyDeliveryOrders` + `dueWeeklyDeliveryReminders` nhắc NCC trước `requested_delivery_time` của từng đơn tuần, chống trùng bằng khoá `email_outbox.menu_event_key` (`process-reminder/order/{đơn}/{phút}/{băm email}`).
- `supply-week`: validation `driverName` / `driverPhone` (chuẩn hóa số điện thoại), lưu khi tiếp nhận, trả trong `SupplyWeekResponseDTO`; FE NCC nhập kèm báo lỗi từng ô, FE BQL NL hiển thị (FR-011).
