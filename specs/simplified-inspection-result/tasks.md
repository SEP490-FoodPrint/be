# Tasks: Đoàn kiểm tra và kết quả kiểm tra ATTP rút gọn

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Schema

- [x] T001 Migration `20270104000100_simplified_inspection_result` thay CHECK `food_safety_inspections_result` (FR-001).

## Phase 2: Module

- [x] T002 `src/utils/evidence-files.ts`: `requiredEvidenceFilesSchema` (FR-002).
- [x] T003 `food-safety-inspection.validation.ts`: body `{ resultSummary, atFaultSupplierIds, files }` (FR-002).
- [x] T004 `food-safety-inspection.repository.ts`: `recordResult` không ghi `overallConclusion` (FR-003).
- [x] T005 `food-safety-inspection.service.ts`: kiểm tra NCC vi phạm, finding `AT_FAULT` (US1, US2, FR-003).

## Phase 3: Tài liệu & kiểm thử

- [x] T006 `src/modules/README.md`, `docs/AUTHORIZATION.md`.
- [x] T007 Cập nhật unit test (`tests/food-safety-inspection.test.ts`, `tests/food-safety-incident-attachments.test.ts`), migration test và integration test dùng body ghi kết quả.
- [x] T008 `npm run validate`, `npm run test:unit`, `npm run prisma:validate`.

## Phase 4: Đoàn kiểm tra

- [x] T009 `src/utils/inspection-team.ts`: ghi/đọc thành viên dạng JSON trong `team_description`, nhận diện mô tả tự do cũ (FR-006).
- [x] T010 `food-safety-inspection.validation.ts`: body lập đoàn `{ members }` (US3, FR-007).
- [x] T011 Service `food-safety-inspection`: ghi JSON thành viên, `scheduledAt` = lúc lập, response `members` (FR-007, FR-008).
- [x] T012 Module `food-safety-incident`: projection đầy đủ trả `members`, người báo không (FR-008).
- [x] T013 Cập nhật unit test, integration test (`tests/authorization.integration.test.ts`) và tài liệu module/phân quyền.
- [x] T014 `npm run validate`, `npm run test:unit`.

## Phase 5: Một đoàn mỗi hồ sơ, sửa đoàn

- [x] T015 Service `plan` chỉ nhận `AUTHORITY_ACKNOWLEDGED` (FR-009).
- [x] T016 Route/controller/validation/service/repository `PATCH /:id/inspections/:inspectionId` sửa đoàn (FR-010).
- [x] T017 `allowedIncidentActions`: `RECORD_INSPECTION_RESULT`, `UPDATE_INSPECTION_TEAM` khi `UNDER_INSPECTION` (FR-011).
- [x] T018 Unit test, integration test, `docs/AUTHORIZATION.md`, `src/modules/README.md`; `npm run validate`, `npm run test:unit`.
