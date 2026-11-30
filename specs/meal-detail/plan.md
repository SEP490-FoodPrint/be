# Implementation Plan: System Admin nhập mã trường khi phê duyệt hồ sơ

**Branch**: `fix/meal-detail` | **Spec**: [spec.md](./spec.md)

## Technical Context

TypeScript, Express, Prisma, Zod. Thay đổi trong `src/modules/auth/onboarding.*` và unit test; không đổi schema Prisma hay migration.

## Thiết kế

1. `onboarding.validation.ts`: `approveBodySchema` thêm `schoolCode` (trim, 1–80 ký tự, tùy chọn); `rejectBodySchema` tách thành `strictObject` riêng để không nhận `schoolCode` (FR-001, FR-005).
2. `onboarding.service.ts`: `approve()` kiểm tra mã cho hồ sơ SCHOOL, trả 400 nếu thiếu, rồi truyền mã vào repository (FR-002).
3. `onboarding.repository.ts`: `createSchool()` nhận mã làm tham số, không đọc `profileData.code` (FR-003).
4. Xóa `src/utils/school-code.ts` và `tests/school-code.test.ts` (FR-003).
5. Giữ ánh xạ lỗi P2002 sang 409 `ORGANIZATION_CONFLICT` hiện có (FR-004).
6. Thêm ca kiểm thử HTTP trong `tests/onboarding.test.ts`; bổ sung `schoolCode` vào payload duyệt trường trong `tests/authorization.integration.test.ts`.

## Constitution Check

Validation trả HTTP 400 bằng tiếng Việt kèm đường dẫn trường. Không seed, reset, migration hay `db push`. Quyền `registration.approve` không đổi.
