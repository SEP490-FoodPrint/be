# Tasks: System Admin nhập mã trường khi phê duyệt hồ sơ

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Phê duyệt kèm mã trường

- [x] T001 Thêm `schoolCode` vào body duyệt, chặn ở body từ chối (FR-001, FR-005).
- [x] T002 Bắt buộc mã khi duyệt hồ sơ SCHOOL, trả 400 khi thiếu (FR-002).
- [x] T003 Tạo trường với mã được nhập; xóa `src/utils/school-code.ts` và test liên quan (FR-003).
- [x] T004 Giữ 409 `ORGANIZATION_CONFLICT` khi trùng mã (FR-004).

## Phase 2: Kiểm thử

- [x] T005 Ca kiểm thử trong `tests/onboarding.test.ts` cho các kịch bản 1–7 (SC-001).
- [x] T006 ESLint, `tsc --noEmit`, `npm run build`, `npm run test:unit` (SC-002).
- [ ] T007 Spec gate và CI đạt trên PR; chạy test tích hợp trên môi trường có CSDL.
