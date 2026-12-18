# Tasks: BGH xem giấy chứng nhận của nhà cung cấp

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: API

- [x] T001 Hàm dùng chung tìm tệp và ký URL (FR-003).
- [x] T002 Endpoint xem tài liệu chứng nhận cho trường (FR-001).
- [x] T003 Hồ sơ NCC trả `documents` (FR-002).

## Phase 2: Kiểm thử

- [x] T004 Test endpoint trong `tests/directory-certifications.test.ts` (SC-001).
- [x] T005 ESLint, Prettier, `tsc --noEmit`, `npm run test:unit` (SC-001).
- [ ] T006 Spec gate và CI đạt trên PR.
