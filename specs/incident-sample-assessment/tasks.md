# Tasks: Xác nhận mẫu lưu và kết quả theo bữa

**Input**: `specs/incident-sample-assessment/{spec.md,plan.md}`

## Phase 1: Schema & migration

- [x] T001 Thêm enum `FoodSafetySampleAssessmentStatus` và 3 model `FoodSafetyIncidentSampleAssessment`, `FoodSafetyIncidentSampleAssessmentLot`, `FoodSafetyIncidentMealAssessment` vào `prisma/schema.prisma` (FR-001)
- [x] T002 Viết tay `prisma/migrations/20270112000100_incident_sample_assessment/migration.sql` (enum, bảng, index, FK kép, CHECK); chạy `npm run prisma:validate`, `npm run prisma:generate`

## Phase 2: Module `incident-sample-assessment`

- [x] T003 `incident-sample-assessment.validation.ts` + `request.dto.ts`: `sampleAssessments`, `mealAssessments` (JSON và chuỗi JSON multipart), body `PUT` (FR-003, FR-004)
- [x] T004 `incident-sample-assessment.repository.ts`: đọc phiếu/snapshot/bữa/xác nhận/culprit/chế tài/ngày giao/người nhận email; ghi thay tập xác nhận, culprit và finding suy ra, email outbox
- [x] T005 `incident-sample-assessment.service.ts`: hàm thuần phạm vi E1, kiểm tra, kết luận E7, suy ra đối tượng, chặn chế tài Q1, `food-trace` E16–E19, email E22/BGH; `saveWithinTransaction`; `getOptions`, `update`, `getFoodTrace` (FR-002, FR-005..FR-007, FR-011, FR-013)
- [x] T006 `incident-sample-assessment.response.dto.ts`, `controller.ts`, `routes.ts`; gắn router trong `src/routes/index.ts`

## Phase 3: Sửa module hiện có

- [x] T007 `food-safety-inspection`: bỏ `atFaultSupplierIds`/`culprits`, nhận `sampleAssessments`/`mealAssessments`, gọi `saveWithinTransaction`; dọn repository (FR-004, FR-005)
- [x] T008 `food-safety-incident`: xóa `PUT /:id/culprits` (FR-008); nút `RETAINED_SAMPLE`, tô đỏ theo đường đi, lỗi bếp trên `MEAL`, ẩn theo E14 (FR-009, FR-010); `linkedToIssue` (FR-012)

## Phase 4: Kiểm thử & tài liệu

- [x] T009 `tests/incident-sample-assessment.test.ts` và thêm vào `test:unit`; cập nhật test cũ theo body mới
- [x] T010 Cập nhật `src/modules/README.md`, `docs/AUTHORIZATION.md`
- [x] T011 Chạy `npm run prisma:validate`, `typecheck`, `lint`, `format:check`, `build`, `spec:check`, `test:unit`; migration/integration để CI hoặc PostgreSQL local khi được phép
