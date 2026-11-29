# Implementation Plan: Nhắc việc và thông tin tài xế cho Đợt 1 theo tuần

**Spec**: [spec.md](./spec.md)

## DB

- Migration `20261225000100_supply_week_driver`: thêm `driver_name`, `driver_phone` (NULL) vào `supply_request_weeks`; Prisma `SupplyRequestWeek.driverName`, `driverPhone`.

## Module `school-time-window`

- `process-reminder.repository.ts`: `supplierRecipients` bỏ đơn có `week_id`; thêm `weeklyDeliveryOrders(db, {from, to})` và `weeklyRequestMissing(db, schoolId, weekStart)`.
- `process-reminder.ts`: `dueWeeklyDeliveryReminders`, `weeklyDeliveryEventKey`, `nextWeekStart`; email nhắc tạo yêu cầu tuần khi có `weeklyRequestWeekStart`.
- `process-reminder.runtime.ts`: `dispatchWeeklyDeliveryReminders` xếp email vào outbox trong transaction; mốc `SUPPLY_REQUEST_BATCH_1` của trường `WEEKLY_AUTO` chỉ giữ khi `weeklyRequestMissing(tuần sau)`.

## Module `supply-week`

- `defaultDeliveryTime` luôn 06:30, bỏ `repository.defaultDeliveryTime`.
- Validation `driverName` / `driverPhone` (`normalizeDriverPhone`, `DRIVER_NAME_PATTERN`, `DRIVER_PHONE_PATTERN`); `markWeekAccepted` lưu tài xế; response trả `driverName`, `driverPhone`.

## FE

- `MealServingTimes`: chú thích hai mốc Đợt 1 theo chế độ; khóa "Nhận đơn hàng đợt 1" khi `WEEKLY_AUTO`.
- NCC `WeeklyOrdersPanel`: nhập tên, số điện thoại tài xế, báo lỗi từng ô; BQL NL `WeeklyBatch1View`: hiển thị tài xế.
