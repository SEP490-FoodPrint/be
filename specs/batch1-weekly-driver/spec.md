# Feature Specification: Nhắc việc và thông tin tài xế cho Đợt 1 theo tuần

**Feature Branch**: `feat/batch1-weekly-driver`

**Created**: 2026-12-05

**Status**: Approved (User duyệt 05/12/2026)

**Input**: Bổ sung cho [batch1-order-mode](../batch1-order-mode/spec.md) và [weekly-batch1-order](../weekly-batch1-order/spec.md). Ở chế độ "Tự động theo tuần": nhắc nhà cung cấp (NCC) theo giờ giao riêng của từng đơn tuần; mốc "Tạo yêu cầu nhập hàng đợt 1" nhắc Ban Quản lý Nguyên liệu (BQL NL) tạo yêu cầu tuần nếu tuần sau chưa có; mốc "Nhận đơn hàng đợt 1" của Ban Giám hiệu (BGH) không dùng nữa. NCC tiếp nhận tuần phải nhập tên và số điện thoại tài xế; BQL NL xem được.

## Clarifications

### Session 2026-12-05

- Mốc của BGH chỉ để nhắc, không ràng buộc giờ giao NCC chọn hay BQL NL đặt.
- Số phút nhắc trước do System Admin cài theo quy trình (dùng lại quy tắc nhắc hiện có).
- Trường tự động theo tuần: ô "Nhận đơn hàng đợt 1" ở màn Khung giờ vận hành bị khóa, giá trị cũ giữ nguyên; ô "Tạo yêu cầu nhập hàng đợt 1" vẫn dùng.
- Tên và số điện thoại tài xế bắt buộc khi tiếp nhận; tuần đã tiếp nhận trước đó để trống.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - NCC được nhắc theo giờ giao của từng đơn tuần (Priority: P1)

1. **Given** đơn tuần giao 05:00 và quy tắc nhắc trước 30 phút, **When** tới 04:30, **Then** NCC nhận email nhắc ghi giờ 05:00; không gửi lại ở lượt sau.
2. **Given** đơn Đợt 1 theo ngày, **Then** vẫn nhắc theo mốc "Nhận đơn hàng đợt 1" của BGH như cũ.

### User Story 2 - BQL NL được nhắc tạo yêu cầu tuần (Priority: P1)

1. **Given** trường tự động theo tuần, tuần sau đã duyệt hết thực đơn và chưa có yêu cầu tuần, **When** tới mốc "Tạo yêu cầu nhập hàng đợt 1" trừ số phút nhắc, **Then** BQL NL nhận email "Nhắc tạo yêu cầu nhập hàng Đợt 1 tuần …".
2. **Given** đã có yêu cầu tuần, **Then** không nhắc.
3. **Given** trường xác nhận từng ngày, **Then** nhắc tạo đơn Đợt 1 mỗi ngày như cũ.

### User Story 3 - Thông tin tài xế (Priority: P1)

1. **When** NCC tiếp nhận tuần với biển số, tên và số điện thoại tài xế hợp lệ, **Then** lưu cả ba; BQL NL thấy trên yêu cầu tuần.
2. **When** thiếu hoặc sai định dạng tên hay số điện thoại, **Then** báo lỗi từng ô, không tiếp nhận.

## Requirements _(mandatory)_

- **FR-001**: Job nhắc quy trình: đơn thuộc yêu cầu tuần (`week_id` khác NULL, Đợt 1 đồ tươi, trạng thái SENT/ACCEPTED/IN_PROGRESS, có `requested_delivery_time`) nhắc NCC trước giờ giao riêng của đơn theo quy tắc `DELIVERY_RECEIPT_BATCH_1`; chống trùng bằng `email_outbox.menu_event_key` (`process-reminder/order/{đơn}/{phút}/{băm email}`). Nhắc theo mốc BGH bỏ đơn có `week_id`.
- **FR-002**: Mốc `SUPPLY_REQUEST_BATCH_1` với trường `WEEKLY_AUTO`: chỉ nhắc khi tuần sau có thực đơn, mọi thực đơn đã duyệt và chưa có yêu cầu tuần; email riêng ghi tuần cần tạo. Trường `DAILY_MANUAL` nhắc như cũ.
- **FR-003**: Trường `WEEKLY_AUTO` không dùng mốc "Nhận đơn hàng đợt 1": `GET /supply-request-weeks/demand` trả `defaultDeliveryTime` = 06:30; FE khóa ô này kèm chú thích. FE ghi chú ý nghĩa hai mốc Đợt 1 theo chế độ của trường.
- **FR-004**: `POST /supply-request-weeks/:id/accept` bắt buộc `driverName` (2–100 ký tự; chữ cái, khoảng trắng, dấu chấm, gạch nối, nháy đơn; gộp khoảng trắng thừa) và `driverPhone` (di động Việt Nam 10 số, đầu 03/05/07/08/09; chấp nhận +84/84, khoảng trắng, dấu chấm, gạch nối, ngoặc; lưu dạng `0xxxxxxxxx`).
- **FR-005**: Migration `20261225000100_supply_week_driver`: cột `supply_request_weeks.driver_name varchar(100)`, `driver_phone varchar(20)`, cho phép NULL. `SupplyWeekResponseDTO` trả `driverName`, `driverPhone`.

## Success Criteria _(mandatory)_

- **SC-001**: Test `tests/process-reminders.test.ts` (nhắc theo giờ đơn tuần; nhắc tạo yêu cầu tuần), `tests/supply-week.test.ts` (giờ gợi ý 06:30; lưu và validate tài xế); `tsc`, ESLint, Prettier sạch.
