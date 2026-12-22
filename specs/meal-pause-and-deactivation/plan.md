# Plan: Dừng hoạt động bữa ăn và tôn trọng đợt tạm dừng bán trú

- `school-meal.service.ts`: bỏ chặn ẩn bữa mặc định khi cập nhật; chặn dừng bữa đang hoạt động cuối cùng; thông báo riêng khi bữa đang có trong thực đơn từ tuần hiện tại. Quy tắc sau Đợt 2 dùng `validateTimeline` hiện có.
- `meal-attendance.repository.ts`: `findActivePause(db, schoolId, date)`.
- `meal-attendance.service.ts`: `isSchoolDay` loại ngày tạm dừng; `assertDeclarableDay` gọi `assertNotPaused` (422); `finalizeWithRegistered` bỏ qua ngày tạm dừng.
- `supplier-supply-forecast.service.ts`: `isWeekMealPaused`; `menuStatus(week, contracts, weekStart)` trả `MEAL_PAUSED`; DTO thêm giá trị mới.
- Không migration.
- Test: `school-meals`, `meal-attendance`, `supplier-supply-forecast`.
