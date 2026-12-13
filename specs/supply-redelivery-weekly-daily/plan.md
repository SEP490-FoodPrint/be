# Implementation Plan: supply-redelivery-weekly-daily

## Backend (`be/`)

- `src/modules/supply-week/supply-week.repository.ts`:
  - Cập nhật `supplyWeekSelect.requests.deliveries` với `where: { status: { not: "CANCELLED" } }`, `orderBy: [{ createdAt: "desc" }, { id: "desc" }]`, `take: 5`.
  - Cập nhật `dueDeliveries` với `replacesDeliveryId: null` và `OR: [{ preparationStage: null }, { preparationStage: "READY_TO_DISPATCH" }]`.
- `src/modules/supply-week/supply-week.response.dto.ts` & `src/modules/supply-week/supply-week.service.ts`:
  - Bổ sung `canRedeliver?: boolean` vào `SupplyWeekDayDTO.delivery` và tính từ `rejectedCount <= 2` + chuyến mới nhất `REJECTED`.
- `src/modules/supply-order/supply-order.repository.ts`:
  - Cập nhật `supplierListSelect.deliveries` với `where: { creationMode: "REQUEST", status: { not: "CANCELLED" } }`, `orderBy: [{ createdAt: "desc" }, { id: "desc" }]`, `take: 5`.
- `src/modules/supply-order/supply-order.response.dto.ts` & `src/modules/supply-order/supply-order.service.ts`:
  - Thêm `pendingRedeliveryId?: string | null` vào `SupplierOrderListItemResponseDTO`.
  - Cập nhật `mapSupplierOrderProgress` và `mapSupplierList` (xử lý `order.deliveries ?? []`, giữ nguyên trường hợp legacy đa chuyến không có `REJECTED`).
- `tests/supply-week.test.ts` & `tests/supply-order-intake.test.ts`:
  - Cập nhật expectation cho `supplierListSelect.deliveries`, giữ T146 và bổ sung unit test cho `dueDeliveries`, `mapSupplyWeek.canRedeliver` và `pendingRedeliveryId`.

## Frontend (repo `fe/`, cùng nhánh `fix/supply-redelivery-weekly-daily`)

- `src/services/SupplierOrderService/index.js`: thêm `STATUS_META.REJECTED`, `orderDisplayStatus`, map `pendingRedeliveryId`.
- `src/pages/SUPPLIER/SupplyOrders/component/WeeklyOrdersPanel.jsx`: chip `REJECTED` + nút Giao lại.
- `src/pages/SUPPLIER/SupplyOrders/index.jsx` & `OrderDetailView.jsx`: fallback `pendingRedeliveryId` và xóa `replacesDeliveryId` khi gửi xong.
