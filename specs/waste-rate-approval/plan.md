# Plan

- Migration `20270106000100_waste_rate_change_requests`: bảng `waste_rate_change_requests`, `waste_rate_change_items`, quyền `ingredient_waste_rate.approve` cho BGH.
- Module `src/modules/waste-rate-request/` (routes, controller, service, repository, validation, DTO, `waste-rate-apply.ts`, runtime).
- `supply-round/pipeline-lock.ts`: `wasteRateLockedDay` dùng `MEAL_ALLOCATED_STATUSES`.
- Áp dụng trước khi tính đơn Đợt 1: seam `finalizeBatch1Meals` mặc định ở `supplier-onboarding` và `auto-send`.
- `supplier-order/auto-top-up.ts` + `supply-round.service.ts` `refreshStages`.
- `supplier-order.service.ts`: `sampleNotice`, `dispatchItems`; bỏ `confirmTopUp`.
