# Implementation Plan: Chỉ sửa và nộp lại khi bị trả về

**Branch**: `fix/edit-only-when-rejected` | **Spec**: [spec.md](./spec.md)

## Thiết kế

1. `src/modules/menu/menu.service.ts`: `EDITABLE_MENU_STATUSES = DRAFT, REVISION_REQUIRED`; `canEditMenuDay` và `assertMenuWeekEditable` (FR-001, FR-002). Các đường sửa bữa, nhóm suất, gia vị đều qua `canEditMenuDay`.
2. `src/modules/auth/onboarding.service.ts`: `editable` chặn `PENDING`; bỏ nhánh bắt `expectedUpdatedAt` cho hồ sơ `PENDING` trong `submit` (FR-003).
3. Test: `tests/menu-create-allergies.test.ts`, `tests/onboarding.test.ts`; test tích hợp `tests/authorization.integration.test.ts` (trả về rồi mới sửa), `tests/registration-id.integration.test.ts`.

## Constitution Check

Không đổi schema, quyền hay API; không migration, seed.
