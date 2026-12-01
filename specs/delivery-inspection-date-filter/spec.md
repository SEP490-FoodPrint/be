# Feature Specification: Lọc ngày ở Kiểm tra nguyên liệu so đúng ngày giao của đơn

**Feature Branch**: `fix/delivery-inspection-date-filter`

**Created**: 2026-12-17

**Status**: Draft

**Input**: Màn Kiểm tra nguyên liệu chọn ngày 17/12 lại hiện 2 xe "Đợt 2" (FP-DE-68216, FP-DE-13258) của đơn giao ngày 16/12, chỉ có tên nhà cung cấp, không có giờ giao. Xe chưa có giờ hẹn / giờ đến được lọc theo `supply_requests.requested_delivery_date` (cột `@db.Date`), nhưng bị so với khoảng thời điểm theo giờ trường `[16/12 17:00Z, 17/12 17:00Z)`. Prisma cắt giá trị so sánh của cột ngày về ngày UTC nên điều kiện thành `16/12 ≤ ngày giao < 17/12`: xe của ngày hôm trước hiện nhầm, xe đúng ngày bị lệch sang ngày hôm sau.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Xe chưa có giờ hẹn hiện đúng ngày giao (Priority: P1)

1. **Given** đơn giao ngày 16/12 có xe Đợt 2 chưa có giờ hẹn, chưa đến, **When** chọn ngày 17/12, **Then** xe đó không hiện.
2. **Given** cùng xe đó, **When** chọn ngày 16/12, **Then** xe hiện.
3. **Given** lọc "Hôm nay" hoặc "Tuần này", **Then** cột ngày giao của đơn được so theo đúng các ngày lịch của khoảng đó (tuần từ thứ Hai đến Chủ nhật).
4. **Given** xe đã có giờ hẹn, giờ đến hoặc giờ nhận, **Then** cách lọc giữ nguyên như trước (theo thời điểm giờ trường UTC+7).

## Requirements _(mandatory)_

- **FR-001**: Khoảng lọc ngày kiểm nhận có hai dạng: thời điểm theo giờ trường (UTC+7) cho các cột thời điểm (`expected_arrival_at`, `arrived_at`, `received_at`, `created_at`) và ngày lịch cho cột chỉ có ngày (`requested_delivery_date`).
- **FR-002**: Áp dụng cho lọc theo ngày cụ thể, "Hôm nay" và "Tuần này"; cả danh sách lẫn số đếm trạng thái.
- **FR-003**: Không đổi API, DTO, quyền hay thứ tự sắp xếp.

## Success Criteria _(mandatory)_

- **SC-001**: Test đơn vị khẳng định ngày 17/12 lọc `requestedDeliveryDate` theo `[17/12, 18/12)` và tuần chứa 17/12 theo `[14/12, 21/12)`, còn cột thời điểm vẫn theo mốc 17:00Z.
- **SC-002**: `tsc`, ESLint, Prettier và `test:unit` đạt.
