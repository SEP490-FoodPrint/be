# Implementation Plan: `fix/fix-meal-optional`

**Branch**: `fix/fix-meal-optional` | **Date**: 2026-12-13 | **Spec**: [spec.md](./spec.md)

## Technical Scope

- **Database (`prisma/`)**:
  - Migration mới `prisma/migrations/20270111000100_meal_complaint_optional_portion/migration.sql`: `ALTER TABLE "foodprint"."meal_complaints" ALTER COLUMN "daily_meal_portion_id" DROP NOT NULL;`. Chỉ nới ràng buộc, không đổi dữ liệu; triển khai lên `azure-dev` qua CD sau khi merge vào `dev`.
  - `prisma/schema.prisma`: `MealComplaint.dailyMealPortionId String?`, quan hệ `DailyMealPortion DailyMealPortion?`.
- **Backend (`src/modules/feedback/`)**:
  - `feedback.validation.ts`: `dailyMealPortionId` dùng `z.preprocess` đổi `""`/`null` thành `undefined`, rồi `uuid.optional()`.
  - `feedback.service.ts`: `create` chỉ gọi `readMealOptions` và kiểm tra 404/409 khi có `dailyMealPortionId`; truyền `null` xuống repository khi không có. `toResponse` trả `meal: null` khi không có suất ăn.
  - `feedback.repository.ts`: input `create` nhận `dailyMealPortionId?: string | null`; bộ lọc tìm theo tên lớp bọc `DailyMealPortion` trong `is`.
  - `feedback.response.dto.ts`: `meal` thành nullable.
- **Backend (`src/modules/authority-complaint/`)**:
  - `authority-complaint.service.ts` (`toDetail`) và `authority-complaint.response.dto.ts`: `escalatedFrom.meal` nullable.
- **Tests**: `tests/meal-complaint.test.ts` (case không gắn suất ăn và chuỗi rỗng), `tests/authority-complaint.test.ts`, `tests/authorization.integration.test.ts` (truy cập `meal?.…`).

## Verification

- `npm run typecheck`: pass.
- `npx tsx --test tests/meal-complaint.test.ts tests/authority-complaint.test.ts`: 42/42 pass.
- `npm run spec:check` cho branch `fix/fix-meal-optional`.
- Test tích hợp migration/authorization chạy trên CI (PostgreSQL tạm thời), không chạy trên Azure.
