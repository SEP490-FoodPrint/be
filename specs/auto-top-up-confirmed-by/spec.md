# Feature Specification: Tự cộng lưu mẫu ghi cả người xác nhận

**Feature Branch**: `fix/auto-top-up-confirmed-by`

**Created**: 2026-12-22

**Status**: Approved (User duyệt 22/12/2026)

**Input**: Đợt 2 ngày 22/12 (DB local, trường nấu riêng): NCC thấy "Đang chờ: Trường xử lý kế hoạch món Sữa ngô; Bánh bí đỏ mặn" dù cả hai NCC đã khai báo lô. Khi chuyến đủ điều kiện sẵn sàng giao, `applySampleTopUp` ghi `top_up_confirmed_at` mà không ghi `top_up_confirmed_by_user_id`, vi phạm `deliveries_top_up_confirmed_check`; transaction lập mẻ bị hủy, món kẹt `WAITING_SUPPLIERS`.

## Requirements _(mandatory)_

- **FR-001**: `applySampleTopUp(db, deliveryId, confirmedAt, actorId)` ghi cả `topUpConfirmedByUserId = actorId` cùng `topUpConfirmedAt`.
- **FR-002**: `refreshStages` nhận `actorId` từ bước gọi (NCC khai báo lô, kho duyệt hoặc đồng bộ kế hoạch).

## Success Criteria _(mandatory)_

- **SC-001**: `tests/supplier-order-creation.test.ts` kiểm tra có người xác nhận; test lập mẻ qua; `npm run test:unit`, `tsc`, ESLint, Prettier sạch.
- **SC-002**: Chạy đồng bộ Đợt 2 ngày 22/12 trên DB local: Bánh bí đỏ mặn, Sữa ngô `APPROVED`, hai chuyến `READY_TO_DISPATCH`.
