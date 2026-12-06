# Implementation Plan: Nấu bữa sáng ngay khi nhận đủ Đợt 1

**Spec**: [spec.md](./spec.md)

Spec này tiếp nối `specs/batch1-meal-attendance` và `specs/batch1-meal-full-order`. Không đổi schema và không có migration.

## Module `supply-order`

- `batch1-full-meals.ts`: thêm `loadFullBatch1MealIds(tx, schoolId)`. Hàm trả id của các bữa sáng (đọc qua `loadFullBatch1Meals`), dùng để lọc mẻ theo `school_meal_id`.

## Module `supply-round`

- `round-dish-planning.ts`:
  - Ở `planRoundDish`, thêm `fullPlan`: phase là `ROUND1` và bữa thuộc `context.fullMeals`. Với `fullPlan`:
    - `minimumPerBatch` theo mẫu;
    - `absorbLeftovers` bật;
    - bỏ `createLeftovers`;
    - chiến lược mẫu là `CUT`.
  - `refreshCompensations`: bỏ mẻ và gia vị dùng chung của bữa sáng khi cộng phần mẫu đã cắt.
- `supply-round.repository.ts`:
  - `cutSampleRows` nhận thêm `excludeMealIds`.
  - Thêm `fullMealBatches(tx, round1Id, schoolMealIds)`: lấy mẻ Đợt 1 chưa hủy, chưa nấu xong.
- `supply-round.service.ts`:
  - Thêm `confirmFullMeals(tx, schoolId, deliveryDate, at)`, gọi trong `afterDayProgress` sau khi khóa hai đợt và trước `finalizeReceivedDay`. `readyBatches` đã bỏ mẻ `CONFIRMED` nên `finalizeReceivedDay` không đổi.
  - `restoreStockCompensations` bỏ bữa sáng.

## Test

- `tests/batch1-mid-meal.test.ts`: dùng tx giả cho `confirmFullMeals`, kiểm cả hai trường hợp: đủ điều kiện và còn đơn chưa nhận. Đăng ký file vào `test:unit`.
