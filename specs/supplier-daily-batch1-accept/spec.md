# Feature Specification: NCC tiếp nhận Đợt 1 theo ngày, bỏ mục "Đợt 1 theo tuần" ở cổng NCC

**Feature Branch**: `fix/supplier-daily-batch1-accept`

**Created**: 2026-12-21

**Status**: Approved (User duyệt 21/12/2026)

**Input**: Xóa mục "Đợt 1 theo tuần" ở trang "Đơn hàng từ nhà trường" của nhà cung cấp; nhà cung cấp vẫn tiếp nhận theo ngày.

## Clarifications

### Session 2026-12-21

- Trường vẫn tạo yêu cầu Đợt 1 theo tuần (`supply_request_weeks`), bên dưới vẫn là một đơn cho mỗi NCC mỗi ngày.
- Cổng NCC không còn mục tiếp nhận cả tuần (chọn cơ sở cung ứng, xe, tài xế một lần) và hộp sửa chuyến của một ngày.
- NCC tiếp nhận từng đơn ngày như đơn thường, kể cả đơn thuộc yêu cầu tuần; sau đó tạo chuyến giao theo ngày.
- Hạn giao của đơn thuộc yêu cầu tuần (ngày giao + mốc "Nhận đơn hàng đợt 1") giữ nguyên.
- Tuần đã tiếp nhận trước đây vẫn chạy như cũ (phiếu giao tạo sẵn, tự chuyển "đang giao" đúng ngày).

## Requirements _(mandatory)_

- **FR-001**: `POST /supply-requests/:id/accept` không còn trả 409 cho đơn có `weekId`.
- **FR-002**: FE: bỏ `WeeklyOrdersPanel`, `DeliveryDayEditDialog` khỏi trang đơn hàng NCC; bỏ `accept`, `updateDelivery`, `validateTransport` khỏi `SupplyWeekService`.

## Ngoài phạm vi

- API `POST /supply-request-weeks/:id/accept` và `PATCH /supply-request-weeks/:id/deliveries/:deliveryId` giữ lại cho dữ liệu cũ, FE không còn gọi.

## Success Criteria _(mandatory)_

- **SC-001**: `tests/supply-order-intake.test.ts` (đơn thuộc tuần tiếp nhận được), `tests/supply-week.test.ts` qua; `tsc`, ESLint, Prettier sạch; FE build được.
