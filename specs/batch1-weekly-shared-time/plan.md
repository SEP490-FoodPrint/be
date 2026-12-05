# Implementation Plan: Đợt 1 theo tuần dùng chung giờ giao của Ban Giám hiệu

**Spec**: [spec.md](./spec.md)

## Module `supply-week`

- Repository: thêm `deliveryReceiptTime(tx, schoolId)` đọc `school_process_windows` (`DELIVERY_RECEIPT_BATCH_1`); `updateDayRequest` bỏ `deliveryTime`.
- Service: `receiptTime()`; `demand` trả `deliveryTime`; `create` dùng mốc cho mọi ngày, 409 `RECEIPT_TIME_MISSING` khi chưa có; `updateDay` chỉ đổi ghi chú.
- Validation: `days[{date}]`; body sửa ngày chỉ `note`. DTO `SupplyWeekDemandResponseDTO.deliveryTime`.

## FE

- `WeeklyBatch1View`: bỏ ô giờ (form tạo và tuần đã tạo), hiển thị giờ chung, chặn tạo khi chưa có mốc.
- `MealServingTimes`: bỏ khóa ô "Nhận đơn hàng đợt 1", đổi chú thích.
- `process-reminder.ts`: email nhắc nhận hàng ghi "hạn giao"; email nhắc tạo yêu cầu tuần bỏ câu đặt giờ từng ngày (FR-005). `process-reminder.repository.ts`: bỏ đơn đã có phiếu giao đến nơi (FR-006).
- `delivery`: `summarySelect` thêm `requestedDeliveryTime`, `weekId`; `deliveryDeadlineMissed` chặn `arrive` khi quá hạn (FR-006).
