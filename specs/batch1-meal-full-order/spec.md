# Feature Specification: Đợt 1 đặt đủ nguyên liệu bữa sáng

**Feature Branch**: `feat/batch1-meal-full-order`

**Created**: 2026-12-06

**Status**: Approved (User duyệt 06/12/2026)

**Input**: Bữa giữa Đợt 1 và Đợt 2 ("bữa sáng", xem `specs/batch1-meal-attendance`) nấu bằng hàng Đợt 1, nên Đợt 1 phải đặt đủ nguyên liệu của bữa này; các bữa khác vẫn 50% sĩ số.

## Clarifications

### Session 2026-12-06

- Bữa sáng = bữa có giờ bắt đầu phát sau mốc "Nhận đơn hàng đợt 1" và trước mốc "Nhận đơn hàng đợt 2" của trường.
- Đợt 1 đặt bữa sáng theo điểm danh: lớp đã chốt lấy số đã chốt, lớp chưa chốt lấy đủ sĩ số bán trú.
- Các bữa khác giữ cách cũ: floor(sĩ số kế hoạch / 2) theo khối, phần lẻ chuyển sang Đợt 2.
- Phần bữa sáng không làm tròn xuống (đơn vị đếm làm tròn lên), vì bữa sáng nấu trước khi hàng Đợt 2 về.
- Đợt 2 không đặt bữa sáng; sĩ số bữa sáng không tính vào phần thiếu so với mốc Đợt 1.
- Lập mẻ nấu: Đợt 1 lập đủ suất đã chốt của bữa sáng, Đợt 2 không lập bữa sáng.
- Chế độ Đợt 1 theo tuần không đổi (trường có bữa sáng bắt buộc theo ngày, làm ở đợt sau).

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Đợt 1 có đủ bữa sáng (Priority: P1)

1. **Given** khối 1 có 101 suất, bữa sáng khối 1 chốt 95, **When** BQL NL xem nhu cầu Đợt 1, **Then** bữa trưa tính 50 suất, bữa sáng tính 95 suất.
2. **Given** một lớp chưa chốt bữa sáng, **Then** lớp đó tính đủ sĩ số bán trú.

### User Story 2 - Đợt 2 bỏ bữa sáng (Priority: P1)

1. **When** tính Đợt 2, **Then** bữa sáng 0 suất; phần thiếu chỉ tính các bữa khác.

## Requirements _(mandatory)_

- **FR-001**: `computeFreshDemand` nhận `fullBatch1Meals` và `fullMealPortions`; Đợt 1 đặt đủ bữa này, Đợt 2 bằng 0.
- **FR-002**: Đợt 1 làm tròn xuống chỉ phần 50%; phần bữa sáng giữ nguyên (đơn vị đếm làm tròn lên).
- **FR-003**: `loadFreshDemand` và `evaluateBatch2Skip` xác định bữa sáng từ mốc nhận hàng của trường; sĩ số khối so với mốc Đợt 1 bỏ bữa sáng.
- **FR-004**: Lập mẻ (`round-dish-planning`) Đợt 1 dùng suất đã chốt của bữa sáng, Đợt 2 không lập.

## Success Criteria _(mandatory)_

- **SC-001**: `tests/fresh-demand.test.ts`, `tests/supply-round.test.ts` qua; `tsc`, ESLint, Prettier sạch.
