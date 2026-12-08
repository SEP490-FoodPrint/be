# Implementation Plan: Tạo yêu cầu Đợt 1 chốt luôn bữa sáng

**Spec**: [spec.md](./spec.md)

## Thiết kế

- `meal-attendance.service.ts`: tách `finalizeClassMeal(tx, …)` (chốt một lớp × một bữa: bỏ qua lớp đã chốt/không có thực đơn; `saveDraft` → `replaceAllergies` → `finalizeSubmission` → `autoSplitPortionGroups`) từ `finalizeWithRegistered`. Thêm `finalizeBatch1MealsForOrder(tx, schoolId, date, actorId)`: lấy bữa sáng qua `loadFullBatch1Meals`, chạy `finalizeClassMeal` cho mọi lớp, người chốt GVCN hoặc `actorId`.
- `supplier-onboarding.service.ts`: `assertDailyBatch1Window` bỏ tham số `checkOpen` và bước chặn điểm danh chưa đóng; `createOrderDraft` Đợt 1 gọi `finalizeBatch1Meals` (phụ thuộc tiêm được, mặc định `mealAttendanceService.finalizeBatch1MealsForOrder`) trước `freshDemand.load`.
- `auto-send.service.ts`: phụ thuộc `finalizeBatch1Meals`, gọi trong transaction gửi Đợt 1 trước `loadFreshDemand`.
- `batch1-meal.ts`: `BATCH1_ATTENDANCE_LEAD_MINUTES` 30 → 0 (FR-005); `batch1AttendanceDeadline`, nhắc việc (`process-reminder.ts`) dùng chung hằng số nên tự theo. FE sửa chữ mô tả "mốc trừ 30 phút".
- `supplier-onboarding.service.ts`: `assertDailyBatch1Window` thành `assertDeliveryWindow(tx, schoolId, date, batchNo)` đọc mốc `DELIVERY_RECEIPT_BATCH_N`; gọi khi tạo Đợt 1, Đợt 2 và khi gửi đơn theo ngày (FR-006). FE sửa mô tả chế độ "Đặt theo ngày".
- Không đổi schema, không migration.
