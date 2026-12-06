# Implementation Plan: Nhập tự động và khóa theo tuần khi có bữa sáng

**Spec**: [spec.md](./spec.md)

## Dữ liệu

- Migration `20261229000100_supply_auto_send`: thêm `schools.supply_auto_send`. Prisma `School.supplyAutoSend`.

## Backend

- `supply-order/batch1-full-meals.ts`: `loadFullBatch1Meals` chỉ tính bữa đang hoạt động; thêm `enforceDailyForBatch1Meal(tx, schoolId)`.
- `organization`: validation nhận `supplyAutoSend`; repository `findBatch1OrderMode`/`updateBatch1OrderMode` theo `Batch1OrderSettings`, thêm `hasBatch1Meal`; service trả `weeklyLocked`, chặn theo tuần khi có bữa sáng.
- `school-meal.service.ts` (`writeForSchool`) và `school-time-window.service.ts` (`replaceMine`): gọi `enforceDailyForBatch1Meal` sau khi lưu.

## FE

- `Batch1OrderMode`: công tắc "Nhập tự động", khóa lựa chọn theo tuần; `SchoolService.updateBatch1OrderMode(settings)`.
