# Implementation Plan: Bữa giữa Đợt 1 và Đợt 2

**Spec**: [spec.md](./spec.md)

## DB

- Migration `20261224000100_supply_batch1_meal_portions`: bảng `supply_batch1_meal_portions` (FR-001); Prisma model `SupplyBatch1MealPortion`.

## Code

- `src/modules/supply-order/mid-meal.ts`: `midMealCodes(meals, batch2ReceiptTime)` (thuần) và `loadMidMealPlan` / `savedMidMeals` đọc bữa, mốc `DELIVERY_RECEIPT_BATCH_2` và mốc đã lưu.
- `fresh-demand.service.ts`: `computeFreshDemand` nhận `midMeals` (mã → khối → suất); Đợt 1 dùng suất bữa giữa, Đợt 2 bỏ bữa giữa; `evaluateBatch2DecisionFromLoaded` bỏ bữa giữa; `saveBatch1Snapshot` lưu bữa giữa; kết quả có `midMeals`.
- `src/utils/meal-attendance-day.ts`: `summarizeAttendance` nhận danh sách bữa bỏ qua; `roundSampleRepository.attendanceByMeal` truyền bữa giữa đã lưu.
- `round-dish-planning.ts`: `DemandContext.midMeals`; `mealPortions` theo bữa giữa; `demandContext` bỏ bữa giữa ở Đợt 2; mẫu `CUT` cho mẻ bữa giữa; `refreshCompensations` bỏ mẻ/gia vị bữa giữa.
- `supply-round.repository.ts`: `midMealPortions`, `cutSampleRows` bỏ bữa giữa, `midMealBatches`.
- `supply-round.service.ts`: `confirmMidMeals` trong `afterDayProgress`; `restoreStockCompensations` bỏ mẻ bữa giữa.
- `supply-week`: `demandDay` trả `midMeals`.

## Tests

- `tests/batch1-mid-meal.test.ts` (đăng ký vào `test:unit`).
