# Tasks: Bỏ trạng thái phát của bữa nghi ngờ trong chi tiết hồ sơ sự cố

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Module

- [x] T001 `food-safety-incident.response.dto.ts`: bỏ `status` khỏi `allocations` của chi tiết đầy đủ (FR-001).
- [x] T002 `food-safety-incident.service.ts`: `mapFullDetail` không map trạng thái phát (FR-001).
- [x] T003 `food-safety-incident.repository.ts`: `detailSelect` không đọc `MealAllocation.status` (FR-002).

## Phase 2: Tài liệu & kiểm thử

- [x] T004 `src/modules/README.md`: ghi chú chi tiết hồ sơ không trả trạng thái phát.
- [x] T005 Unit test `tests/food-safety-incident.test.ts`: `allocations` không có `status` (SC-001).
- [x] T006 `npm run validate`, `npm run test:unit`.
