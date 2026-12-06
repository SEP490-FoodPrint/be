# Implementation Plan: Điểm danh bữa sáng hôm sau

**Spec**: [spec.md](./spec.md)

## Dữ liệu

- Migration `20261226000100_batch1_meal_attendance`: thêm giá trị enum `school_process.BATCH1_MEAL_ATTENDANCE` (migration riêng, không transaction).

## Module `school-time-window`

- `batch1-meal.ts` (thuần): `isBatch1Meal`, `batch1AttendanceDeadline`, `BATCH1_ATTENDANCE_LEAD_MINUTES = 60`.
- `school-process.ts`: `DERIVED_PROCESSES`, nhãn, vai trò mặc định GVCN.
- `process-reminder.ts`: mốc suy ra cho bữa sáng (ngày ăn = ngày mốc + 1, hoặc + 2 khi mốc trước 01:00); bỏ kiểm tra ngày học của mốc; email riêng.
- `process-reminder.repository.ts`: lấy thêm mốc tạo yêu cầu/nhận hàng và thực đơn tới 2 ngày sau khi có quy tắc này.

## Module `meal-attendance`

- Repository: `findBatch1Milestones`, `findActiveMeals`, `findBatch1Schools`, `findClassesForAutoFinalize`; `findSchoolMeal` trả `servingStart`.
- Service: `nextSchoolDay`, `batch1Window`, `assertDeclarableDay` theo loại bữa; `getMySchedule`; `autoFinalizeBatch1Meals`.
- `batch1-attendance.runtime.ts`: chạy mỗi 5 phút, nối trong `server.ts`.

## FE

- `DailyMealConfirm`: tách `MealReportForm`; trang dùng `/my-class/schedule`; bỏ `max-width`.
