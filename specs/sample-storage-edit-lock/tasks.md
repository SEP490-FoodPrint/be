# Tasks: Chỉ sửa tủ lưu mẫu khi đã hủy hết mẫu

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Chặn sửa tủ

- [x] T001 Chặn cập nhật tủ còn mẫu `STORED` (FR-001).
- [x] T002 Trả `storedSamples` ở danh sách và chi tiết tủ (FR-002).

## Phase 2: Kiểm thử

- [x] T003 Test chặn sửa trong `tests/sample-storage.test.ts` (SC-001).
- [x] T004 ESLint, `tsc --noEmit`, Prettier, `npm run test:unit` (SC-001).
- [ ] T005 Spec gate và CI đạt trên PR.
