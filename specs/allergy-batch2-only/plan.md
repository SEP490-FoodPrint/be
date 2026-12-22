# Implementation Plan: Dị ứng chỉ tính ở Đợt 2 và lưu mẫu theo từng lô

**Branch**: `fix/allergy-batch2-only` | **Spec**: [spec.md](./spec.md)

## Thay đổi

1. `src/modules/supply-order/fresh-demand.service.ts`: hằng `NO_ALLERGY_COUNTS`; Đợt 1 bữa thường và phần trừ Đợt 1 ở Đợt 2 dùng số rỗng; bữa đặt đủ dùng `split.actual ?? split.planned`.
2. `src/modules/supply-round/round-dish-planning.ts`:
   - `dishMealPortions`: Đợt 1 và phần trừ Đợt 1 dùng số rỗng, Bữa sáng giữ số điểm danh.
   - `applyBatchSample`: vòng theo từng lô; `takeFromStock`, `fallback` dùng chung; `takeSampleFromLeftovers` nhận `preferLotId`.
   - `refreshCompensations`: bỏ một phần mẫu đã đặt thêm cho mỗi khóa mẻ nhỏ thay vì bỏ toàn bộ.
3. Nấu riêng: `noSampleExtraMeals` trong `CalcInput`; `smallBatchReservations` bỏ qua khóa của bữa đặt đủ (`skipKeys`).
4. FE `WeeklyBatch1View.jsx`, `CreateDeliveryView.jsx`: chú thích "Phần mẫu".

## Kiểm thử

- Unit: `tests/fresh-demand.test.ts` (Đợt 1/Đợt 2/Bữa sáng với nhóm dị ứng), `tests/supply-round.test.ts` (mẻ hai lô CUT và TOP_UP).
