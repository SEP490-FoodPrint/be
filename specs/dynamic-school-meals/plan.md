# Plan: dynamic-school-meals

1. Migration `20261220000100_school_meals`: bảng `school_meals`, seed và trigger hai bữa mặc định, permission `school_meal.manage`, `school_meal_id` nullable kèm backfill ở 13 bảng.
2. Module `src/modules/school-meal/` (routes, controller, validation, service, repository, DTO).
3. Migration `20261221000100_dish_school_meals`: bảng `dish_school_meals` kèm backfill từ `dishes.meal_type`.
4. Code đọc/ghi theo `school_meal_id` qua `src/utils/school-meal-code.ts` (`mealCodeOf`, `mealCodeWhere`, `schoolMealForWrite`, `mealNameSelect`, `mealNameKey`).
5. Migration `20261222000100_school_meal_keys`: `school_meal_id` NOT NULL, khóa composite và FK theo `school_meal_id`, `meal_type` nullable; cập nhật `prisma/schema.prisma`.
6. Gỡ chặn bữa mới ở thực đơn, điểm danh, phân bổ, mẻ nấu, hàng đợi tự động; thêm `mealName` ở các response liên quan và `meals` ở thực đơn công khai.
7. Unit test trong `tests/` (`school-meals`, `meal-attendance`, các test module bị ảnh hưởng); chạy typecheck, build, lint, `test:unit`.

Kế hoạch đầy đủ, không còn điểm chưa làm rõ.
