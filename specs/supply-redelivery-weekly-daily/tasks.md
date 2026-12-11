# Tasks: supply-redelivery-weekly-daily

- [x] T001 Cập nhật `supplyWeekRepository.dueDeliveries` và `supplyWeekSelect` (FR-001, FR-002).
- [x] T002 Thêm `canRedeliver` vào `SupplyWeekDayDTO` và `mapSupplyWeek` (FR-002).
- [x] T003 Cập nhật `supplierListSelect.deliveries` lọc không gồm `CANCELLED` và sắp mới nhất trước (FR-003).
- [x] T004 Cập nhật `mapSupplierOrderProgress`, `mapSupplierList` và `pendingRedeliveryId` (FR-004).
- [x] T005 Cập nhật FE `WeeklyOrdersPanel`, `SupplierOrderService`, `SupplyOrders`, `OrderDetailView` ở repo `fe` (FR-005).
- [x] T006 Cập nhật và bổ sung unit test trong `tests/supply-week.test.ts`, `tests/supply-order-intake.test.ts`.
- [x] T007 Chạy `npm run lint`, `npm run typecheck`, `tsc -p tsconfig.build.json`, `npm run test:unit` (1852/1852 pass).
- [x] T008 Tạo `specs/supply-redelivery-weekly-daily/{spec.md,plan.md,tasks.md}` đạt `.github/scripts/spec-gate.mjs` và push lên `origin/fix/supply-redelivery-weekly-daily`.
