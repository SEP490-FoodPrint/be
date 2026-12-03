# Plan: supply-order-count-rounding

1. Thêm `isCountUnit` và `applyCountRounding` trong `src/modules/supply-order/fresh-demand.service.ts`, bổ sung `isCountUnit` và `roundedOrderQuantity` vào `DemandItem`.
2. Cập nhật validate trong `src/modules/supplier-onboarding/supplier-onboarding.service.ts` dùng `expected.roundedOrderQuantity ?? expected.orderQuantity`.
3. Bổ sung unit test trong `tests/fresh-demand.test.ts` cho `isCountUnit` và `applyCountRounding`.
