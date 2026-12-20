# Implementation Plan: NCC tiếp nhận Đợt 1 theo ngày

**Branch**: `fix/supplier-daily-batch1-accept` | **Spec**: [spec.md](./spec.md)

1. `src/modules/supply-order/supply-order.service.ts`: bỏ chặn `weekId` khi NCC tiếp nhận đơn.
2. `tests/supply-order-intake.test.ts`: đơn thuộc yêu cầu tuần tiếp nhận được.
3. FE `src/pages/SUPPLIER/SupplyOrders`: xóa `WeeklyOrdersPanel.jsx`, `DeliveryDayEditDialog.jsx` và scss; `SupplyWeekService` bỏ hàm chỉ dùng cho mục tuần.
