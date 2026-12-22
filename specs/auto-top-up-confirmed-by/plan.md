# Implementation Plan: Tự cộng lưu mẫu ghi cả người xác nhận

**Branch**: `fix/auto-top-up-confirmed-by` | **Spec**: [spec.md](./spec.md)

1. `src/modules/supplier-order/auto-top-up.ts`: thêm `actorId`, ghi `topUpConfirmedByUserId`.
2. `src/modules/supply-round/supply-round.service.ts`: `refreshStages` nhận `actorId` (planOne, duyệt món).
3. `tests/supplier-order-creation.test.ts`: kiểm tra dữ liệu ghi có người xác nhận.
