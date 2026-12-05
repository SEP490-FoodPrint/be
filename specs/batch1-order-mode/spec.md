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

## Success Criteria _(mandatory)_

- **SC-001**: `tsc`, ESLint, Prettier và test liên quan chạy qua.
- **SC-002**: Trường chưa cấu hình có hành vi giống hệt trước khi có tính năng.
