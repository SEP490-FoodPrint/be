# Tasks: Nấu bữa sáng ngay khi nhận đủ Đợt 1

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

- [x] T001 `loadFullBatch1MealIds` và `fullMealBatches`, `cutSampleRows` lọc bữa (FR-001, FR-003).
- [x] T002 Xác nhận sớm mẻ bữa sáng trong `afterDayProgress` (FR-001).
- [x] T003 Lập mẻ Đợt 1 bữa sáng: cắt mẫu, dồn phần dư (FR-002).
- [x] T004 Bỏ bữa sáng khỏi bù mẫu và trả mẫu tồn kho (FR-003).
- [x] T005 Test `tests/batch1-mid-meal.test.ts` (SC-001).
- [x] T006 `tsc`, ESLint, Prettier, `test:unit` (SC-002).
