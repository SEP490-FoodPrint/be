# Feature Specification: Nâng giới hạn thời gian transaction phân bổ suất

**Feature Branch**: `fix/allocation-transaction-timeout`

**Created**: 2026-12-15

**Status**: Implemented

**Input**: Trang phân bổ suất ăn báo "Không thể tải dữ liệu. Vui lòng thử lại sau." và bản nháp phân bổ bị `FAILED` với "Không thể chuẩn bị phương án". Lỗi gốc: Prisma cắt interactive transaction sau 5 giây mặc định, trong khi lượt đọc dữ liệu nguyên liệu của bữa trên DB cloud mất khoảng 5,5 giây.

## Clarifications

### Session 2026-12-15

- Chỉ nâng giới hạn thời gian, không đổi thuật toán phân bổ, quyền, API hay schema.
- Bản nháp đã `FAILED` trước khi sửa được tạo lại bằng nút "Thử lại" có sẵn.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Xem phương án phân bổ khi đọc dữ liệu chậm (Priority: P1)

1. **Given** bữa đã nấu xong và lưu mẫu, lượt đọc dữ liệu phân bổ mất hơn 5 giây, **When** trường mở trang phân bổ, **Then** dữ liệu tải được, không báo 503.

### User Story 2 - Bản nháp phân bổ chạy nền không bị hủy (Priority: P1)

1. **Given** bản nháp `PENDING`, lượt đọc và ghi phương án mất hơn 5 giây, **When** worker xử lý, **Then** bản nháp chuyển `DRAFT`, không `FAILED`.

## Requirements _(mandatory)_

- **FR-001**: `withReadTransaction` dùng `maxWait` 10 giây và `timeout` 30 giây.
- **FR-002**: Worker bản nháp phân bổ dùng `maxWait` 10 giây và `timeout` 60 giây cho transaction đọc và transaction ghi phương án.
- **FR-003**: Không đổi mức cô lập (`RepeatableRead`), thông báo lỗi hay hành vi khi transaction thật sự lỗi.

## Success Criteria

- **SC-001**: Chạy lại bản nháp `FAILED` ngày 2026-12-15 (bữa trưa) ở chế độ chỉ đọc: đọc và giải phương án thành công.
- **SC-002**: `tsc`, ESLint, Prettier và test phân bổ (`material-allocation*`, `meal-allocation`) đạt.
