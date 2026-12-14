# Implementation Plan: Tạo yêu cầu Đợt 1 chốt luôn bữa sáng

**Spec**: [spec.md](./spec.md)

## Thiết kế

- `meal-attendance.service.ts`: tách `finalizeClassMeal(tx, …)` (chốt một lớp × một bữa: bỏ qua lớp đã chốt/không có thực đơn; `saveDraft` → `replaceAllergies` → `finalizeSubmission` → `autoSplitPortionGroups`) từ `finalizeWithRegistered`. Thêm `finalizeBatch1MealsForOrder(tx, schoolId, date, actorId)`: lấy bữa sáng qua `loadFullBatch1Meals`, chạy `finalizeClassMeal` cho mọi lớp, người chốt GVCN hoặc `actorId`.
- `supplier-onboarding.service.ts`: `assertDailyBatch1Window` bỏ tham số `checkOpen` và bước chặn điểm danh chưa đóng; `createOrderDraft` Đợt 1 gọi `finalizeBatch1Meals` (phụ thuộc tiêm được, mặc định `mealAttendanceService.finalizeBatch1MealsForOrder`) trước `freshDemand.load`.
- `auto-send.service.ts`: phụ thuộc `finalizeBatch1Meals`, gọi trong transaction gửi Đợt 1 trước `loadFreshDemand`.
- Không đổi schema, không migration.
