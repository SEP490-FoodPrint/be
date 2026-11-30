# Tasks: Khóa sửa hồ sơ đăng ký đang chờ duyệt và bỏ mã trường khỏi hồ sơ

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Khóa hồ sơ PENDING

- [x] T001 `editable()` trả 409 `REGISTRATION_PENDING_LOCKED` cho hồ sơ PENDING trước khi tải tệp hoặc ghi CSDL (FR-001).
- [x] T002 Chỉ hồ sơ REJECTED được gửi lại, giữ kiểm tra `expectedUpdatedAt` (FR-002).

## Phase 2: Bỏ mã trường khỏi hồ sơ

- [x] T003 Bỏ `code` khỏi `schoolProfileSchema` (FR-003).
- [x] T004 Đọc hồ sơ cũ có `code` không lỗi; giữ `code` cũ khi nộp lại (FR-004).
- [x] T005 Cập nhật `docs/ONBOARDING.md` (FR-005).

## Phase 3: Kiểm thử

- [x] T006 Ca kiểm thử trong `tests/onboarding.test.ts` cho các kịch bản của spec (SC-001).
- [x] T007 ESLint, `tsc --noEmit`, `npm run build`, `npm run test:unit` (SC-002).
- [ ] T008 Spec gate và CI đạt trên PR; chạy test tích hợp trên môi trường có CSDL.
