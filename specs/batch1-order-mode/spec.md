# Feature Specification: Cấu hình cách nhập hàng Đợt 1

**Feature Branch**: `feat/batch1-order-mode`

**Created**: 2026-12-05

**Status**: Approved (User duyệt 05/12/2026)

**Input**: Ban Giám hiệu (BGH) bật/tắt nhập hàng Đợt 1 tự động. Bật: Ban Quản lý Nguyên liệu (BQL NL) tạo yêu cầu theo tuần một lần, đến ngày nhà cung cấp (NCC) tự giao theo giờ đã đặt, không cần xác nhận mỗi ngày. Tắt: BQL NL tạo và xác nhận đơn Đợt 1 từng ngày như cũ. Giữ cả hai luồng.

## Clarifications

### Session 2026-12-05

- Tên cấu hình: "Nhập hàng Đợt 1", hai lựa chọn "Tự động theo tuần" (`WEEKLY_AUTO`) và "Xác nhận từng ngày" (`DAILY_MANUAL`).
- Trường chưa cấu hình dùng "Tự động theo tuần" (giữ hành vi hiện tại).
- Đổi chế độ giữa tuần: yêu cầu tuần đã tạo vẫn giao đến hết tuần; chế độ mới áp dụng cho ngày chưa có đơn Đợt 1.
- "Xác nhận từng ngày" khôi phục đúng luồng cũ: BQL NL chọn ngày, hệ thống tính ≈50% suất, gửi NCC, NCC tiếp nhận từng đơn.
- Chỉ BGH được sửa; BQL NL (quyền `supply_request.create`) được đọc để biết luồng tạo Đợt 1.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - BGH chọn cách nhập hàng Đợt 1 (Priority: P1)

BGH mở Cấu hình → Nhập hàng Đợt 1, chọn một trong hai chế độ và lưu.

**Acceptance Scenarios**:

1. **Given** trường chưa cấu hình, **When** BGH mở màn, **Then** thấy "Tự động theo tuần" đang áp dụng.
2. **Given** BGH chọn "Xác nhận từng ngày", **When** lưu, **Then** trường chuyển sang luồng từng ngày.
3. **Given** người không phải BGH, **When** gọi API sửa, **Then** bị từ chối (403).

### User Story 2 - Tự động theo tuần (Priority: P1)

Giữ nguyên luồng `specs/weekly-batch1-order`: không tạo được Đợt 1 theo ngày, không nhắc giờ Đợt 1 hằng ngày, email báo tạo yêu cầu tuần khi thực đơn tuần duyệt hết.

### User Story 3 - Xác nhận từng ngày (Priority: P1)

BQL NL tạo đơn Đợt 1 theo ngày như cũ; không tạo được yêu cầu tuần; nhắc giờ "Tạo yêu cầu nhập hàng đợt 1" gửi lại hằng ngày; không gửi email báo tạo yêu cầu tuần.

## Requirements _(mandatory)_

- **FR-001**: Cột `schools.batch1_order_mode` (enum `WEEKLY_AUTO` | `DAILY_MANUAL`, mặc định `WEEKLY_AUTO`); quyền `school_batch1_order_mode.manage` cho BGH.
- **FR-002**: `GET /api/schools/me/batch1-order-mode` (BGH hoặc `supply_request.create`), `PATCH` (chỉ BGH).
- **FR-003**: `createOrderDraft` chỉ từ chối Đợt 1 đồ tươi khi trường `WEEKLY_AUTO`.
- **FR-004**: Tạo yêu cầu tuần bị từ chối (409) khi trường `DAILY_MANUAL`.
- **FR-005**: Nhắc giờ `SUPPLY_REQUEST_BATCH_1` chỉ gửi cho trường `DAILY_MANUAL`.
- **FR-006**: Email "thực đơn tuần đã duyệt: tạo yêu cầu nhập hàng Đợt 1" chỉ gửi cho trường `WEEKLY_AUTO`.
- **FR-007**: Yêu cầu tuần đã tạo không bị ảnh hưởng khi đổi chế độ (job chuyển phiếu giao chạy như cũ).
- **FR-009**: Trường tự động theo tuần không dùng hai mốc Đợt 1 của BGH ("Tạo yêu cầu nhập hàng đợt 1", "Nhận đơn hàng đợt 1"): không nhắc tạo đơn theo mốc (BQL NL được báo qua email khi thực đơn tuần duyệt), giờ giao do BQL NL đặt từng ngày trên yêu cầu tuần (gợi ý 06:30). Màn Khung giờ vận hành khóa hai ô này và ghi rõ lý do; trường xác nhận từng ngày dùng như cũ.
- **FR-010**: Trường tự động theo tuần không dùng mốc "Nhận đơn hàng đợt 1" của BGH: giờ giao do BQL NL đặt từng ngày trên yêu cầu tuần (gợi ý 06:30) và nhắc nhà cung cấp theo giờ đó (FR-008). Màn Khung giờ vận hành khóa ô này kèm chú thích; trường xác nhận từng ngày dùng như cũ.
- **FR-011**: NCC tiếp nhận yêu cầu tuần phải nhập tên tài xế (2–100 ký tự, chỉ chữ cái, khoảng trắng, dấu chấm, gạch nối, nháy đơn) và số điện thoại tài xế (di động Việt Nam 10 số, đầu 03/05/07/08/09; chấp nhận +84, khoảng trắng, dấu chấm, gạch nối và lưu dạng 0xxxxxxxxx) cùng biển số xe. Migration `20261225000100_supply_week_driver` thêm `supply_request_weeks.driver_name`, `driver_phone` (NULL cho tuần cũ). BQL NL thấy thông tin này trên yêu cầu tuần.
- **FR-008**: Nhắc "Nhận đơn hàng đợt 1" cho NCC: đơn thuộc yêu cầu tuần nhắc trước giờ giao riêng của đơn (số phút System Admin cài cho quy trình này); đơn Đợt 1 theo ngày vẫn nhắc theo mốc của BGH. Mốc BGH chỉ để nhắc và làm giờ giao mặc định, không ràng buộc giờ giao.

## Success Criteria _(mandatory)_

- **SC-001**: `tsc`, ESLint, Prettier và test liên quan chạy qua.
- **SC-002**: Trường chưa cấu hình có hành vi giống hệt trước khi có tính năng.
