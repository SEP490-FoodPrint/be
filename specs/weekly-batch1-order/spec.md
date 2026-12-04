# Feature Specification: Yêu cầu nhập hàng Đợt 1 theo tuần

**Feature Branch**: `feat/weekly-batch1-order`

**Created**: 2026-12-04

**Status**: Approved (User duyệt 04/12/2026)

**Input**: Ban Quản lý Nguyên liệu (BQL NL) tạo yêu cầu nhập hàng Đợt 1 một lần cho cả tuần, đặt giờ giao từng ngày. Nhà cung cấp (NCC) tiếp nhận và nhập thông tin một lần cho cả tuần như form một ngày cũ. Bỏ tạo Đợt 1 từng ngày.

## Clarifications

### Session 2026-12-04

- Số suất Đợt 1 mỗi ngày = 50% số suất đăng ký bán trú của từng khối (làm tròn xuống, như cũ); lượng đặt tuần = tổng các ngày. Hệ thống tính, không ai sửa (V15).
- Chỉ tạo được khi mọi thực đơn của tuần đã duyệt. Ngày không có thực đơn (nghỉ) bỏ qua. Ngày đã qua hoặc hôm nay bỏ qua.
- Không hủy giữa tuần (thực đơn đã duyệt không đổi; sĩ số chỉ đổi qua điểm danh → Đợt 2).
- BQL NL sửa được giờ giao và ghi chú của một ngày, kể cả khi NCC đã tiếp nhận, nhưng chỉ khi chưa tới ngày giao. Ngày bị sửa quay về chờ NCC tiếp nhận lại.
- Mỗi ngày một giờ giao, mặc định là mốc "Nhận đơn hàng đợt 1" trong cấu hình mốc thời gian của trường (chưa cấu hình: 06:30).
- NCC tiếp nhận một lần cho cả tuần: form như một ngày cũ, khối lượng là tổng tuần hiển thị sẵn. NCC chọn cơ sở cung ứng cho từng nguyên liệu và nhập biển số xe. NCC không sửa số lượng: lượng từng ngày tự chia theo thực đơn từng ngày. Hạn dùng đồ tươi = ngày giao.
- Phiếu giao từng ngày tạo sẵn khi NCC tiếp nhận (trạng thái "đang chuẩn bị"); đến ngày giao hệ thống tự chuyển sang "đang giao" với giờ đến = giờ giao của ngày và biển số NCC đã nhập. NCC không phải bấm xuất hàng mỗi ngày.
- Khi thực đơn tuần được duyệt hết, hệ thống gửi email báo BQL NL tạo yêu cầu nhập hàng Đợt 1 (thay cho nhắc theo giờ hằng ngày của mốc "Tạo yêu cầu nhập hàng đợt 1").
- Mã yêu cầu tuần: `FP-WR-NNNNN` (WR = yêu cầu nhập hàng tuần), một yêu cầu tuần cho mỗi NCC.
- Không còn tạo Đợt 1 từng ngày; đơn cũ vẫn xem được. Đợt 2 giữ nguyên theo ngày.

## Thiết kế

- Bên dưới vẫn giữ một yêu cầu cung ứng (`supply_requests`) cho mỗi NCC mỗi ngày, gắn `week_id`, vì nhận hàng, kiểm hàng, lô kho, phần lẻ chuyển Đợt 2, điều kiện tạo Đợt 2 và truy xuất đều theo ngày.
- `supply_request_weeks`: một dòng cho (trường, NCC, tuần); lưu mã, biển số và người/giờ NCC tiếp nhận. `supply_request_week_sources`: cơ sở cung ứng NCC chọn cho từng nguyên liệu.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - BQL NL tạo yêu cầu tuần (Priority: P1)

1. **Given** mọi thực đơn tuần đã duyệt, **When** xem nhu cầu tuần, **Then** thấy từng ngày (số suất Đợt 1 từng khối, nguyên liệu theo NCC) và tổng tuần.
2. **Given** còn thực đơn chưa duyệt, **Then** 409, không tạo gì.
3. **When** tạo với giờ giao từng ngày, **Then** trong một transaction: lưu mốc suất Đợt 1 và phần lẻ chuyển Đợt 2 từng ngày, tạo mỗi NCC một yêu cầu tuần `FP-WR-…` cùng các yêu cầu ngày đã gửi (SENT), gắn hợp đồng đang hiệu lực.
4. **Given** tuần đã có yêu cầu Đợt 1, **When** tạo lại, **Then** 409.
5. **Given** tạo Đợt 1 theo ngày qua `POST /supply-requests`, **Then** 409 "Đợt 1 tạo theo tuần".

### User Story 2 - NCC tiếp nhận cả tuần (Priority: P1)

1. **When** NCC mở yêu cầu tuần, **Then** thấy tổng từng nguyên liệu và lượng từng ngày.
2. **When** NCC tiếp nhận với cơ sở cung ứng mỗi nguyên liệu và biển số, **Then** mọi ngày đang chờ được tiếp nhận và có phiếu giao "đang chuẩn bị": số lượng = lượng đặt, hạn dùng = ngày giao.
3. **Given** đến ngày giao, **Then** phiếu giao tự chuyển "đang giao", giờ đến = giờ giao của ngày.

### User Story 3 - Sửa một ngày (Priority: P2)

1. **Given** ngày giao sau hôm nay, **When** BQL NL đổi giờ/ghi chú, **Then** lưu; nếu NCC đã tiếp nhận thì phiếu giao của ngày bị hủy và ngày quay về chờ tiếp nhận lại.
2. **Given** ngày giao là hôm nay hoặc đã qua, **Then** 409.

### User Story 4 - Báo tạo yêu cầu (Priority: P2)

1. **Given** BGH duyệt thực đơn cuối cùng của tuần, **Then** email báo BQL NL tạo yêu cầu nhập hàng Đợt 1 tuần đó.

## Requirements _(mandatory)_

- **FR-001**: Migration: bảng `supply_request_weeks`, `supply_request_week_sources`; cột `supply_requests.week_id`, `supply_requests.requested_delivery_time`. Đăng ký mã `WR`.
- **FR-002**: `GET /supply-request-weeks/demand?weekStart=` (quyền `supply_request.create`).
- **FR-003**: `POST /supply-request-weeks` (quyền `supply_request.create`): body `weekStart`, `days[{date, deliveryTime}]`, `note`.
- **FR-004**: `GET /supply-request-weeks?weekStart=`, `GET /supply-request-weeks/:id` cho trường (quyền `supply_request.view`) và NCC (của mình).
- **FR-005**: `PATCH /supply-request-weeks/:id/days/:date` (quyền `supply_request.create`): `deliveryTime`, `note`; FR theo User Story 3.
- **FR-006**: `POST /supply-request-weeks/:id/accept` (NCC, quyền `supply_request.accept` và `delivery.manage`): `vehiclePlate`, `sources[{ingredientEntryId, sourceFacilityId}]`.
- **FR-007**: Job mỗi 5 phút chuyển phiếu giao tạo từ yêu cầu tuần sang "đang giao" khi tới ngày giao (giờ Việt Nam), ghi bằng chứng khai báo như bước xuất hàng.
- **FR-008**: Email báo BQL NL (tài khoản trường có quyền `supply_request.create`) khi thực đơn tuần được duyệt hết. Bỏ nhắc theo giờ của mốc `SUPPLY_REQUEST_BATCH_1`.
- **FR-009**: `POST /supply-requests` từ chối Đợt 1 đồ tươi (`batchNo = 1`).

## Success Criteria _(mandatory)_

- **SC-001**: Test: tạo tuần (bỏ ngày nghỉ, chặn thực đơn chưa duyệt, chặn tạo lại), NCC tiếp nhận tạo đủ phiếu giao từng ngày, sửa ngày đã tiếp nhận, chặn sửa ngày đã tới, job chuyển "đang giao".
- **SC-002**: `tsc`, ESLint, Prettier, `test:unit` đạt. Migration chạy được trên PostgreSQL local.
