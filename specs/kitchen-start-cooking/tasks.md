# Tasks: Bếp bấm "Nấu" mới chuyển mẻ sang Đang nấu

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

- [x] T001 Schema + migration `20261218000100_cooking_batch_started` (FR-001).
- [x] T002 `confirm` ghi giờ bắt đầu; lập mẻ thủ công ghi giờ bắt đầu (FR-002).
- [x] T003 `complete` từ chối mẻ chưa bắt đầu (FR-003).
- [x] T004 Select + DTO `cookingStartedAt` (FR-004).
- [x] T005 Test vòng đời mẻ và fake lập mẻ (SC-001).
- [x] T006 `tsc`, ESLint, Prettier, `prisma validate`, `test:unit` (SC-002).
- [ ] T007 `test:migrations` và CI đạt trên PR.
