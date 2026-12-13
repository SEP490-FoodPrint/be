# Feature Specification: Sửa luồng Giao lại (`replacesDeliveryId`) cho cả đơn theo Tuần và theo Ngày

**Feature Branch**: `fix/supply-redelivery-weekly-daily`
**Created**: 2026-12-11
**Status**: Implemented

## Problem & Clarifications

1. **Cron tuần (`dueDeliveries`) tự động xuất chuyến giao lại hoặc chuyến đang chờ lưu mẫu**: Trước đây `supplyWeekRepository.dueDeliveries` chỉ lọc theo `status: "PREPARING"` và `preparationStage`, khiến chuyến giao lại (`replacesDeliveryId IS NOT NULL`) hoặc chuyến đang ở luồng 4 bước lưu mẫu (`preparationStage` khác `null` và khác `READY_TO_DISPATCH`) có thể bị cron chuyển thẳng sang `IN_TRANSIT`.
2. **Thẻ Tuần (`WeeklyOrdersPanel`) không hiển thị `REJECTED` / nút Giao lại**: `supplyWeekSelect` lọc `deliveries` quá hẹp hoặc sắp thứ tự không lấy bản mới nhất, khiến ngày có chuyến bị từ chối (`REJECTED`) không trả về `canRedeliver` trên `SupplyWeekDayDTO`.
3. **Mở chi tiết đơn theo Ngày bị rơi vào màn xem hoặc kẹt Bước 2 khi giao lại**:
   - `supplierListSelect` sắp `deliveries` theo `id: "asc"` và ẩn `orderProgress` khi có nhiều chuyến giao (bao gồm chuỗi giao lại có `REJECTED`).
   - API `supply-order` cần trả `pendingRedeliveryId` khi đơn `IN_PROGRESS` có chuyến không hủy mới nhất là `REJECTED` (số lần từ chối `<= 2`, actor có quyền `delivery.manage`), đồng thời giữ nguyên quy tắc `T146` (`null`) cho đơn legacy nhiều chuyến không có `REJECTED` và phòng thủ khi `order.deliveries` không có trong mock/luồng trường học.
   - FE sau khi gửi chuyến giao lại cho đơn có bước lưu mẫu cần xóa `replacesDeliveryId` khỏi URL và state để chuyển sang Bước 3 (`SampleWaitingStep`).

## Requirements

- **FR-001**: `supplyWeekRepository.dueDeliveries` phải lọc `replacesDeliveryId: null` và `OR: [{ preparationStage: null }, { preparationStage: "READY_TO_DISPATCH" }]`.
- **FR-002**: `supplyWeekSelect.requests.deliveries` lọc `status: { not: "CANCELLED" }`, sắp xếp `[{ createdAt: "desc" }, { id: "desc" }]`, `take: 5`; `mapSupplyWeek` tính `rejectedCount` và đặt `delivery.canRedeliver` khi chuyến mới nhất có `status === "REJECTED"` và `rejectedCount <= 2`.
- **FR-003**: `supplierListSelect.deliveries` lọc `status: { not: "CANCELLED" }`, sắp xếp `[{ createdAt: "desc" }, { id: "desc" }]`, `take: 5`.
- **FR-004**: `mapSupplierOrderProgress` ưu tiên chuyến mới nhất; chỉ trả `null` cho đơn đa chuyến khi `!hasRejected && (order._count.deliveries !== 1 || deliveries.length !== 1)`. `mapSupplierList` trả `pendingRedeliveryId` cho actor có `delivery.manage` khi đơn `IN_PROGRESS` có chuyến mới nhất `REJECTED` và `rejectedCount <= 2`, đồng thời an toàn khi `order.deliveries` vắng mặt.
- **FR-005**: FE (`WeeklyOrdersPanel`, `SupplierOrderService`, `SupplyOrders/index.jsx`, `OrderDetailView.jsx`) hiển thị trạng thái `REJECTED`, nút **Giao lại**, tự nhận diện `pendingRedeliveryId`, và xóa `replacesDeliveryId` sau khi gửi để đơn có lưu mẫu chuyển Bước 3.
