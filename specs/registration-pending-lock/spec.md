# Feature Specification: Khóa sửa hồ sơ đăng ký đang chờ duyệt và bỏ mã trường khỏi hồ sơ

**Feature Branch**: `feat/registration-pending-lock`

**Created**: 2026-12-01

**Status**: Implemented

**Input**: Người nộp không được sửa hồ sơ đăng ký khi hồ sơ đang chờ System Admin xét duyệt; chỉ hồ sơ bị từ chối mới được chỉnh sửa và gửi lại. Mã trường không còn do người đăng ký nhập mà do System Admin nhập khi phê duyệt.

## Bối cảnh

Trước đây người nộp sửa được hồ sơ PENDING, khiến System Admin có thể duyệt trên dữ liệu đang thay đổi. Mã trường đã chuyển sang do System Admin nhập vào `schoolCode` khi phê duyệt (spec `meal-detail`), nên trường `code` trong hồ sơ trường không còn ý nghĩa.

## Clarifications

### Session 2026-12-01

- Hồ sơ PENDING bị khóa hoàn toàn, kể cả khi gửi `expectedUpdatedAt` đúng.
- Hồ sơ APPROVED giữ hành vi 409 hiện có.
- `profile_data.code` đã lưu trong hồ sơ cũ không bị xóa; API đọc hồ sơ không trả trường này.
- Không đổi schema Prisma hay migration.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Khóa sửa hồ sơ đang chờ duyệt (Priority: P1)

Người nộp có hồ sơ PENDING gửi lại hồ sơ thì bị từ chối trước khi tải tệp hoặc ghi dữ liệu.

**Acceptance Scenarios**:

1. **Given** hồ sơ PENDING, **When** người nộp gửi lại hồ sơ, **Then** trả `409` mã `REGISTRATION_PENDING_LOCKED`, không tải tệp, không ghi CSDL, không gửi email.
2. **Given** hồ sơ REJECTED, **When** người nộp gửi lại với `expectedUpdatedAt` đúng, **Then** hồ sơ chuyển PENDING, giữ nguyên ID và mã hồ sơ.
3. **Given** chưa có hồ sơ, **When** người nộp gửi lần đầu, **Then** tạo hồ sơ PENDING.
4. **Given** hồ sơ APPROVED, **When** người nộp gửi lại, **Then** trả `409` như hiện có.

### User Story 2 - Bỏ mã trường khỏi hồ sơ trường (Priority: P1)

Hồ sơ trường không nhận trường `code`.

**Acceptance Scenarios**:

1. **Given** body hồ sơ trường có `code`, **When** gửi hồ sơ, **Then** trả `400` theo trường `code`.
2. **Given** hồ sơ cũ đã lưu `profile_data.code`, **When** đọc, duyệt hoặc gửi lại hồ sơ, **Then** không lỗi; mã cũ được giữ trong CSDL và không trả ra response.

## Requirements _(mandatory)_

- **FR-001**: Gửi hồ sơ khi hồ sơ hiện tại PENDING trả `409 REGISTRATION_PENDING_LOCKED`, kiểm tra trước khi tải tệp hoặc ghi CSDL.
- **FR-002**: Chỉ hồ sơ REJECTED (đúng loại tổ chức) được gửi lại; `expectedUpdatedAt` lệch phiên bản trả 409.
- **FR-003**: `schoolProfileSchema` không nhận `code`; body có `code` trả 400.
- **FR-004**: Đọc hồ sơ cũ có `profile_data.code` không lỗi; nộp lại hồ sơ trường giữ `code` cũ trong CSDL.
- **FR-005**: Tài liệu `docs/ONBOARDING.md` mô tả đúng luồng mới.

## Success Criteria _(mandatory)_

- **SC-001**: Các kịch bản trên có kiểm thử tự động trong `tests/onboarding.test.ts` và đạt.
- **SC-002**: ESLint, `tsc --noEmit`, `npm run build`, `npm run test:unit` đạt.
