# Tasks: Thông báo chế tài cho nhà cung cấp (Giai đoạn 6)

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Nền tảng

- [x] T001 Thêm quyền `supplier_enforcement.view_own` và grant cho `INGREDIENT_SUPPLIER_ADMIN`, `INGREDIENT_SUPPLIER_STAFF` trong `src/constants/permission-catalog.ts` (FR-005).
- [x] T002 Thêm resource `supplier-enforcement-own` trong `src/utils/resource-access.ts` (FR-006).

## Phase 2: E21 email (US1, US2)

- [x] T003 `renderSupplierEnforcementEmail` và dựng dòng outbox có khóa chống trùng trong `src/modules/supplier-enforcement/supplier-enforcement.service.ts` (FR-001, FR-004).
- [x] T004 `findSupplierAdminRecipients` nhận thêm `alsoUserIds` trong `supplier-enforcement.repository.ts` (FR-003).
- [x] T005 Xếp email trong `approve`, `finish`, `retry`; người nhận `LOCK_ACCOUNT` đọc trước khi khóa; không gửi khi từ chối, lỗi hoặc `FAILED` (FR-002, FR-003).

## Phase 3: E23 trang NCC (US3)

- [x] T006 Schema query `ownEnforcementListQuerySchema`, Request DTO, Response DTO riêng (FR-007, FR-008).
- [x] T007 Repository `listOwnRestrictions`, service `listMine`, controller `mine`, route `GET /mine` trước `/:actionId` (FR-007, FR-008).

## Phase 4: Tài liệu & kiểm thử

- [x] T008 Cập nhật `docs/AUTHORIZATION.md`, `src/modules/README.md` (FR-009).
- [x] T009 Test E21 trong `tests/supplier-enforcement.test.ts`; test mới `tests/supplier-enforcement-notifications.test.ts` thêm vào `test:unit`; cập nhật `tests/authorization.test.ts`.
- [x] T010 Chạy `npm run typecheck`, `lint`, `format:check`, `build`, `spec:check` (đánh giá spec gate cho nhánh), `test:unit`; ghi kết quả thật. Không chạy `test:local:*` hay `auth:bootstrap` (cần ủy quyền riêng).
