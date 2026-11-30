# Implementation Plan: Khóa sửa hồ sơ đăng ký đang chờ duyệt và bỏ mã trường khỏi hồ sơ

**Branch**: `feat/registration-pending-lock` | **Spec**: [spec.md](./spec.md)

## Technical Context

TypeScript, Express, Prisma, Zod. Thay đổi trong `src/modules/auth/onboarding.*`, unit test và tài liệu; không đổi schema Prisma hay migration.

## Thiết kế

1. `onboarding.service.ts`: `editable()` trả 409 `REGISTRATION_PENDING_LOCKED` khi hồ sơ PENDING; chỉ cho REJECTED hoặc chưa có hồ sơ. Kiểm tra nằm trong transaction đầu của `submit`, trước khi tải tệp (FR-001, FR-002).
2. `submit()`: bỏ nhánh sửa PENDING không có `expectedUpdatedAt`; giữ kiểm tra phiên bản cho hồ sơ REJECTED (FR-002).
3. `onboarding.validation.ts`: bỏ `code` khỏi `schoolProfileSchema`; thêm `readStoredOnboarding` đọc hồ sơ đã lưu có `code` cũ và bỏ trường này khỏi kết quả (FR-003, FR-004).
4. `onboarding.repository.ts`: `updateSubmission` giữ `profile_data.code` cũ khi nộp lại hồ sơ trường (FR-004).
5. Cập nhật `tests/onboarding.test.ts`, `tests/authorization.integration.test.ts`, `tests/registration-id.integration.test.ts` theo hành vi mới; cập nhật `docs/ONBOARDING.md` (FR-005).

## Constitution Check

Lỗi nghiệp vụ trả HTTP 409 bằng tiếng Việt kèm mã lỗi; validation trả 400 kèm đường dẫn trường. Không seed, reset, migration hay `db push`. Quyền và luồng duyệt/từ chối không đổi.
