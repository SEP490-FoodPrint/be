# Implementation Plan: Bữa sáng ở trường nấu riêng lấy thêm mẫu trên lô và chốt mẻ sớm

**Spec**: [spec.md](./spec.md)

## Module `school-time-window`

- `batch1-meal.ts`: `batch1MealDishIds`, `batch1MealIngredientIds`, `batch1OnlyIngredientIds`, `requiresSupplyRoundSampleStep`.

## Module `supply-order` / `supplier-order`

- `batch1-full-meals.ts`: `loadBatch1MealIngredientIds(tx, schoolId, deliveryDate)` theo thực đơn đã duyệt của ngày giao.
- `supply-order.service.ts`: cờ `requiresSampleStep` của chi tiết đơn theo FR-001.
- `supplier-order.service.ts`: tạo chuyến Đợt 1 có hàng bữa sáng ở bước `LOTS_DECLARED`; hook khai báo lô mở cho Đợt 1 và Đợt 2.
- `fresh-demand.service.ts`: `applySampleCompensation` nhận danh sách nguyên liệu loại trừ; áp dụng cả khi đánh giá Đợt 2.

## Module `supply-round`

- `round-dish-planning.ts`: phase `ROUND1_BATCH1`, `TOP_UP` cho món bữa sáng, `refreshCompensations` bỏ món bữa sáng.
- `supply-round.service.ts`: lập/duyệt/lập lại mẻ cho Đợt 1, `finalizeBatch1MealBatches`, `finalizeReceivedDay` chốt mẻ bữa sáng trước.
- `supply-round.repository.ts`: `roundLots` theo FR-005; `hasRoundDishBatch`, `receivedBatchLotIds`, `resetRound1Dish`.
- `supply-round-notification.ts`: nhãn đợt theo `batchNo`.

Không đổi Prisma schema, không migration, không thêm dependency.
