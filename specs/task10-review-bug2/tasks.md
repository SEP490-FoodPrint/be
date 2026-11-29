# Tasks: Rà soát luồng Task 10 (BUG-2)

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Backend

- [x] T001 Khóa sửa món và `editLock` (FR-001).
- [x] T002 `resolveInspectionTiers` cho tiến độ duyệt (FR-002).
- [x] T003 Khóa số suất lớp và `GET /classes/meal-portion-lock` (FR-003).
- [x] T004 Định nghĩa lấy thêm dùng chung, sửa ca chuyến không gắn món (FR-004).
- [x] T005 Tự duyệt món Đợt 2 nấu riêng không cần bổ sung, `topUpRequired`, `sampleTopUp` (FR-005).
- [x] T006 `waitingStage`, `actionable`, chặn duyệt ngoài ngày giao hôm nay (FR-006).
- [x] T007 `POST /supply-rounds/sync` (FR-007).
- [x] T008 Mail E1/E2/E3 sau commit (FR-008).

## Phase 2: Kiểm thử

- [x] T009 Unit test: `dish-recipes`, `delivery-inspection-tiers`, `class-assignment`, `supply-round`; cập nhật mock `menuDayDish` trong `menu-create-allergies` (SC-001).
- [x] T010 ESLint, `tsc --noEmit`, Prettier trên file đã sửa (SC-001).
- [ ] T011 `npm run validate` và `test:unit` đầy đủ trên máy có Redis/Windows; integration với PostgreSQL tạm.
- [ ] T012 Demo kịch bản 3.R trên FE (SC-002).
- [ ] T013 Spec gate và CI đạt trên PR.
