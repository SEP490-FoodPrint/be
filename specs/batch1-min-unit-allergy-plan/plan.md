# Implementation Plan: Đợt 1 tối thiểu 1 đơn vị và lập mẻ khi dị ứng chỉ ở Đợt 2

**Branch**: `fix/batch1-min-unit-allergy-plan` | **Spec**: [spec.md](./spec.md)

1. `src/modules/supply-order/fresh-demand.service.ts`: tối thiểu 1 đơn vị ở Đợt 1 (`batch1ExcessQuantity`); `applyBatch1Excess`, `batch1ExcessByEntry`, `batch1OrderedByEntry`; Đợt 2 và dự trù trừ phần dư; `batch2SampleExtras` (nấu chung) đặt thêm mẫu cho món chỉ có mẻ Đợt 2.
2. `src/modules/supply-round/round-dish-planning.ts`: `deferredToBatch2` khi món 0 suất ở Đợt 1; `onlyBatch2` + giữ trước mẫu Đợt 2 nấu chung.
3. Test: `tests/fresh-demand.test.ts`, `tests/batch1-meal-sample.test.ts`.
