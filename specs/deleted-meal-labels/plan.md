# Plan: Hiển thị tên bữa đã xóa trong dữ liệu cũ

- `school-meal.validation.ts`: `schoolMealListQuerySchema` (`includeDeleted`).
- `school-meal.repository.ts`: `list(..., includeDeleted)` bỏ lọc `deletedAt` khi cần.
- `school-meal.service.ts` / DTO: trường `isDeleted`.
- FE: hook `useSchoolMeals` gọi `includeDeleted=true`, ghi nhớ tên (`rememberMealNames`), lọc bữa đã xóa khỏi `meals`; `mealLabel` dùng tên đã ghi nhớ trước khi trả mã.
- Test: `tests/school-meals.test.ts`.
