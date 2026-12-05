# Feature Specification: Đợt 1 theo tuần dùng chung giờ giao của Ban Giám hiệu

**Feature Branch**: `feat/batch1-weekly-shared-time`

**Created**: 2026-12-06

**Status**: Approved (User duyệt 06/12/2026)

**Input**: Luồng Đợt 1 theo tuần không cho Ban Quản lý Nguyên liệu (BQL NL) nhập giờ giao từng ngày nữa; mọi ngày dùng chung một giờ là mốc "Nhận đơn hàng đợt 1" Ban Giám hiệu (BGH) cấu hình ở màn Khung giờ vận hành.

## Clarifications

### Session 2026-12-06

- Giờ giao của yêu cầu tuần = mốc "Nhận đơn hàng đợt 1" của BGH tại lúc tạo; lưu vào từng đơn ngày như trước.
- BGH đổi mốc sau khi đã tạo: chỉ áp dụng cho yêu cầu tuần tạo sau đó.
- BGH chưa cấu hình mốc: không tạo được yêu cầu tuần, báo nhờ BGH cấu hình.
- BQL NL vẫn sửa được ghi chú từng ngày chưa tới; không sửa giờ.
- Ô "Nhận đơn hàng đợt 1" ở màn Khung giờ vận hành không còn bị khóa ở chế độ tự động theo tuần.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Tạo yêu cầu tuần không nhập giờ (Priority: P1)

1. **Given** BGH đặt mốc 06:15, **When** BQL NL xem nhu cầu tuần, **Then** thấy giờ giao 06:15 cho mọi ngày, không có ô nhập giờ.
2. **When** tạo yêu cầu tuần, **Then** mọi đơn ngày có giờ giao 06:15.
3. **Given** BGH chưa đặt mốc, **When** tạo, **Then** 409 với thông báo nhờ BGH cấu hình; không tạo gì.

### User Story 2 - Sửa ngày chỉ đổi ghi chú (Priority: P2)

1. **When** BQL NL gửi giờ giao khi sửa ngày, **Then** 400.
2. **When** đổi ghi chú ngày NCC đã tiếp nhận, **Then** hủy phiếu giao đang chuẩn bị của ngày đó, ngày quay về chờ tiếp nhận.

## Requirements _(mandatory)_

- **FR-001**: `GET /supply-request-weeks/demand` trả `deliveryTime` (HH:mm hoặc null) thay `defaultDeliveryTime`.
- **FR-002**: `POST /supply-request-weeks` nhận `days[{date}]`; gửi `deliveryTime` thì 400. Giờ mọi đơn ngày = mốc `DELIVERY_RECEIPT_BATCH_1` của trường; chưa có mốc thì 409.
- **FR-003**: `PATCH /supply-request-weeks/:id/days/:date` chỉ nhận `note`.
- **FR-004**: FE BQL NL bỏ ô giờ từng ngày và nút "Dùng giờ … cho cả tuần"; hiển thị giờ chung hoặc cảnh báo chưa cấu hình. FE BGH mở lại ô "Nhận đơn hàng đợt 1" với chú thích giờ chung.
- **FR-005**: Mốc nhận hàng là hạn giao: NCC giao đúng hoặc sớm hơn. Email nhắc nhận hàng ghi "hạn giao HH:mm", quá hạn trường không nhận; FE ghi cột "Hạn giao". Số lần và thời điểm nhắc do System Admin cài.
- **FR-006**: Đơn Đợt 1 theo tuần: xác nhận xe đến sau hạn giao (ngày giao + giờ giao của đơn, giờ Việt Nam) bị từ chối 409. Đơn đã có phiếu giao đến nơi (`arrived_at` khác NULL) thì không nhắc NCC nữa (cả đơn tuần và đơn theo ngày).

## Success Criteria _(mandatory)_

- **SC-001**: `tests/supply-week.test.ts` (giờ theo mốc, chặn khi chưa có mốc, validation không nhận giờ, sửa ghi chú mở lại ngày); `tsc`, ESLint, Prettier sạch.
