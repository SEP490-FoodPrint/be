# Feature Specification: Chỉ sửa và nộp lại khi bị trả về

**Feature Branch**: `fix/edit-only-when-rejected`

**Created**: 2026-12-07

**Status**: Implemented

**Input**: Thực đơn tuần và hồ sơ đăng ký tài khoản đang cho bên nộp sửa và nộp lại khi đang chờ duyệt, dễ tranh với người duyệt. Chỉ cho sửa và nộp lại khi bị trả về/từ chối.

## Clarifications

### Session 2026-12-07

- Không làm chức năng "Rút lại" bài đã nộp.
- BGH duyệt thực đơn theo tuần: tuần chờ duyệt khóa cả tuần, tuần bị trả về mở cả tuần.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Thực đơn chờ duyệt chỉ xem (Priority: P1)

1. **Given** tuần `PENDING_APPROVAL`, **When** trường sửa tuần, sửa bữa/ngày, thêm ngày hoặc sửa rồi nộp lại, **Then** 409 "Thực đơn đang chờ duyệt, không sửa được." và không ghi gì.
2. **Given** tuần `DRAFT` hoặc `REVISION_REQUIRED`, **When** sửa và nộp, **Then** hoạt động như trước.

### User Story 2 - Hồ sơ đăng ký chờ duyệt chỉ xem (Priority: P1)

1. **Given** hồ sơ `PENDING`, **When** người nộp gửi lại hồ sơ, **Then** 409 "Hồ sơ đang chờ duyệt, không sửa được." và không ghi gì.
2. **Given** chưa có hồ sơ hoặc hồ sơ `REJECTED`, **When** nộp, **Then** hoạt động như trước (giữ mã hồ sơ, gửi email).
3. **Given** hồ sơ `APPROVED`, **Then** vẫn 409 như trước.

## Requirements _(mandatory)_

- **FR-001**: `canEditMenuDay` chỉ đúng khi cả tuần và ngày ở `DRAFT`/`REVISION_REQUIRED`.
- **FR-002**: Sửa thực đơn tuần và thêm ngày vào tuần có sẵn dùng `assertMenuWeekEditable`: `PENDING_APPROVAL` → 409 chờ duyệt; trạng thái khác ngoài `DRAFT`/`REVISION_REQUIRED` → 409 đã duyệt.
- **FR-003**: `editable` của hồ sơ đăng ký chỉ cho chưa có hồ sơ hoặc `REJECTED`.
- **FR-004**: Gửi duyệt khi đã chờ duyệt vẫn bỏ qua (idempotent); không đổi luồng duyệt, khóa phiên bản phía admin và không cần migration.

## Success Criteria

- **SC-001**: Test unit thực đơn và hồ sơ cho trạng thái chờ duyệt/bị trả về; `tsc`, ESLint, Prettier, `npm run test:unit` đạt; test tích hợp cập nhật theo quy tắc mới.
