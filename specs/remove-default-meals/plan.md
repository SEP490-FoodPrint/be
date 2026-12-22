# Plan: Bỏ bữa ăn mặc định

- `school-meal.service.ts`: bỏ chặn xóa bữa mặc định và trường `isDefault`; thêm `assertKeepsActiveMeal` dùng chung cho dừng và xóa; giữ `validateTimeline` cho quy tắc Đợt 2.
- `school-meal.response.dto.ts`: bỏ `isDefault`.
- Không migration.
- Test: `tests/school-meals.test.ts`.
