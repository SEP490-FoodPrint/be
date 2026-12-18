# Tasks: Mức lưu mẫu riêng cho từng đơn vị đếm

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Dữ liệu

- [x] T001 Model `SchoolSampleCountUnitPolicy` và migration chuyển dữ liệu (FR-001, FR-002).

## Phase 2: Nghiệp vụ và API

- [x] T002 `countUnitSampleAmount` và cảnh báo theo đơn vị (FR-004, FR-005).
- [x] T003 API `countUnits` cho cấu hình lưu mẫu (FR-003).
- [x] T004 Mức tối thiểu khi ghi mẫu theo đơn vị đếm (FR-004).

## Phase 3: Kiểm thử

- [x] T005 Cập nhật test sample-planner, sample-policy, sample-storage, supply-round, organization, authorization integration (SC-001).
- [x] T006 ESLint, Prettier, `tsc --noEmit`, `npm run test:unit`, `test:migrations` (SC-001).
- [ ] T007 Spec gate và CI đạt trên PR.
