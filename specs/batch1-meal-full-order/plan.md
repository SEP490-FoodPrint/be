# Implementation Plan: Đợt 1 đặt đủ nguyên liệu bữa sáng

**Spec**: [spec.md](./spec.md)

## Module `supply-order`

- `batch1-full-meals.ts`: `loadFullBatch1Meals(tx, schoolId)` đọc mốc `DELIVERY_RECEIPT_BATCH_1/2` và giờ phát của bữa, dùng `isBatch1Meal`.
- `fresh-demand.service.ts`:
  - `CalcInput.fullBatch1Meals`, `CalcInput.fullMealPortions`.
  - Đợt 1: suất bữa sáng theo `fullMealPortions` (thiếu thì suất kế hoạch); làm tròn xuống chỉ phần còn lại.
  - Đợt 2: bữa sáng 0 suất; `actualPortions` của khối bỏ bữa sáng.
  - `loadFullMealPortions`: lớp đã chốt lấy số chốt, chưa chốt lấy sĩ số bán trú.
  - `evaluateBatch2Skip`: bỏ bữa sáng khi so sĩ số với mốc Đợt 1.

## Module `supply-round`

- `round-dish-planning.ts`: `DemandContext.fullMeals`; `mealPortions` Đợt 1 trả suất đã chốt của bữa sáng, Đợt 2 trả 0.
