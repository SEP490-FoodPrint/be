# Implementation Plan: weekly-delivery-day-edit

- `prisma/migrations/<ts>_weekly_delivery_day_edit/migration.sql` + `schema.prisma`: cột `planned_vehicle_plate`, `driver_name`, `driver_phone` trên `deliveries`; thay `chk_blockchain_proofs_event` (DELIVERY_DECLARATION `version >= 1`).
- `supply-week`: route + validation + service `editDelivery` (khóa chuyến, kiểm tra cơ sở như `accept`, cập nhật dòng/lô/xe); `dispatchDue` dùng biển số/tài xế của chuyến nếu có (bỏ điều kiện `vehiclePlate: null` riêng cho chuyến tuần).
- `blockchain-proof`: `prepareDeliveryRedeclared` (phiên bản kế tiếp, `previousProofId`); chỗ gom bản khai báo theo chuyến lấy phiên bản mới nhất.
- `delivery`: trả `driverName`, `driverPhone` của chuyến (fallback tuần) ở danh sách và chi tiết.
- FE NCC `WeeklyOrdersPanel`: hộp thoại "Sửa chuyến"; FE trường hiển thị tài xế theo chuyến.
- Phần B: `prisma/migrations/20270103000100_meal_distribution_proof_versions/migration.sql` (drop/add `chk_blockchain_proofs_event`, chỉ đổi nhánh `MEAL_DISTRIBUTION`). Không đổi code.
- Phần D: `organization/organization.service.ts` (câu lỗi 409), `tests/organization.test.ts`. FE (repo riêng) đổi câu thông báo tương ứng.

## Phần C - Suất riêng dị ứng (không đổi schema)

- `src/modules/kitchen/dish-portion-split.ts` (mới):
  - `loadMealGroupSplit(tx, schoolId, menuDayId, mealType, gradeIds?)`: nhóm suất của bữa, suất riêng dự kiến (dị ứng khai của lớp) và đã chốt.
  - `dishPortionsOf(split, dishId, total, counts)`: suất của một món.
  - `recipeAllergyUnsafe(...)`: kiểm tra dị ứng theo món và nhóm suất.
- `supply-order/fresh-demand.service.ts`: `CalcInput.groupSplits` theo thực đơn × khối × bữa; vòng tính định lượng dùng `dishPortionsOf`.
- `supply-round/round-dish-planning.ts`: `dishMealPortions` bọc `mealPortions` ở `demandContext` và `planRoundDish`; kiểm tra dị ứng = `hasRecipeAllergy` && `recipeAllergyUnsafe`.
- `menu-approval`: include `portionGroups`, DTO thêm `specialPortionGroups`.
- `supply-round/supply-round.service.ts`: `finalizeAfterRound2` gọi sau `retry`, `approve` và nhánh sync Đợt 2 nấu riêng đã nhận đủ.
- `warehouse/warehouse.stock-alerts.ts`: lọc lô hết hạn khỏi `onHand`.
- `meal-allocation/meal-allocation.service.ts`: điều kiện lỗi nhóm suất theo Σ nhóm = tổng; `portionsByDish` chỉ gồm món nhóm thường.
- `school-meal/school-meal.service.ts`: `findEditableMeal(..., onlyFillsMissingTimes)` cho phép điền giờ trống của bữa đang dùng.
- `retained-sample/retained-sample.service.ts`: so `sampledAt` với phút của `completedAt`.
- `supply-round/round-dish-planning.ts`: `takeSampleFromLeftovers` khi mẻ tươi không cắt được mẫu.
- `supply-order/fresh-demand.service.ts`: `smallBatchSampleExtras` (Đợt 1 đặt thêm mẫu cho mẻ nhỏ); `evaluateBatch2DecisionFromLoaded` trừ mẫu lấy ngoài mẻ.
- `kitchen/dish-sample-lines.ts`: `loadDishSamples` dùng chung cho đặt hàng và lập mẻ.
- `supply-round/round-dish-planning.ts`: `demandContext.reserved` + `splitLotWithReserved` giữ trước suất + mẫu của mẻ nhỏ (FR-C013); `refreshCompensations` bỏ mẫu đã đặt ở Đợt 1 (`smallBatchSampleKeys`); `takeSampleFromLeftovers` xóa dòng phần dư dùng hết; `planRoundDish` Đợt 2 0 suất → đã lập xong (FR-C014).
- `supply-round/supply-round.repository.ts`: `roundLots` trừ `sampleTopUpQuantity` cả với lô đã nhận chưa tiêu hao (FR-C015).
- `meal-allocation/meal-allocation.service.ts`: `demandPending` chỉ khi khối 0 suất mà có mẻ (FR-C016).

## Phần E - Xem đợt đã qua

- `supply-round.service.ts`: thêm `isRoundPast` cạnh `isRoundActionable` (FR-E002); `get` chỉ gọi `ensureRound1Planned` khi `!isRoundPast(date)` (FR-E001).
- `tests/supply-round.test.ts`: kiểm biên ngày theo giờ Việt Nam.

## Phần F - Xác nhận giao theo bữa

Chỉ cập nhật mô tả; code đã có trên `dev`.
