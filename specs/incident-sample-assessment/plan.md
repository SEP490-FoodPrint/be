# Implementation Plan: Xác nhận mẫu lưu và kết quả theo bữa

**Branch**: `feat/incident-sample-assessment` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

## Summary

Thay việc chọn tay NCC vi phạm và đối tượng nguyên nhân bằng xác nhận mẫu lưu theo (mẻ nấu, món) và lỗi bếp theo bữa. Backend thêm enum + 3 bảng, module mới `incident-sample-assessment` (xem tùy chọn, sửa xác nhận, phần truy xuất ở trang chi tiết) và một bộ ghi dùng chung (`saveWithinTransaction`) được gọi từ ghi kết quả đợt kiểm tra. Culprit và finding `AT_FAULT` được suy ra trong cùng transaction nên `supplier-enforcement` không phải sửa. Cây truy xuất thêm nút `RETAINED_SAMPLE` và tô đỏ theo đường đi; trường liên đới thêm `linkedToIssue`.

## Technical Context

- TypeScript strict, Express, Prisma (client `cjs`), PostgreSQL, Zod 4, Node test runner (`tsx --test`).
- Snapshot truy xuất (`TracePayloadV1DTO`/`V2DTO`) là nguồn cho phạm vi, lô, NCC, nguồn cung, mẫu lưu; chỉ đọc thêm dữ liệu sống cho tên/id bữa của trường (theo mã bữa) và ngày giao (theo `deliveryId`).

## Constitution Check (Nguyên tắc I–VII)

| Nguyên tắc                          | Đánh giá                                                                                                                                                                                                                                 |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Kiến trúc module phân lớp        | Module mới đủ 7 file (`routes`, `controller`, `validation` dùng `z.strictObject`, `service`, `repository`, `request.dto`, `response.dto`). Controller không import DTO; service không dựng truy vấn Prisma; repository không import DTO. |
| II. Phân quyền & cô lập tổ chức     | Tùy chọn/sửa: cán bộ ATTP đơn vị nhận (`food_safety_inspection.manage`), nạp lại principal trong transaction. `food-trace` dùng `listScopes["food-safety-incident"]` như `trace-tree`. Không lấy phạm vi từ body/query.                  |
| III. An toàn cơ sở dữ liệu          | Một migration mới `20270112000100_incident_sample_assessment` viết tay (enum, 3 bảng, FK kép, CHECK), không sửa migration cũ, không seed. Không chạy migrate/db push trong tác vụ này.                                                   |
| IV. Transaction, cache & rate limit | Ghi kết quả + xác nhận + culprit + finding + email outbox trong một `authorizationTransaction` (Serializable) có khóa dòng phiếu; `PUT` cũng vậy. Không dùng cache.                                                                      |
| V. Hợp đồng HTTP & đầu ra           | `sendSuccess` + `Cache-Control: private, no-store`; ánh xạ DTO theo allowlist; ngày `YYYY-MM-DD`, thời điểm ISO. Email nhà cung cấp không có mã phiếu, số học sinh, triệu chứng, tên người báo.                                          |
| VI. Phát triển theo spec            | Nhánh `feat/incident-sample-assessment` ↔ `specs/incident-sample-assessment/`; điểm mở đã chốt trong Clarifications.                                                                                                                     |
| VII. Mã định danh nghiệp vụ         | Không áp dụng (Q5): xác nhận là chi tiết của phiếu `FP-IC`.                                                                                                                                                                              |

## Thiết kế

### Schema & migration

- `FoodSafetySampleAssessmentStatus` (`food_safety_sample_assessment_status`).
- `FoodSafetyIncidentSampleAssessment` (`food_safety_incident_sample_assessments`): `id`, `incident_id`, `cooking_batch_id`, `dish_id`, `retained_food_sample_id?`, `status`, `description?`, `inspection_id`, `revision`, `assessed_by_user_id`, `assessed_at`; `uq_fs_sample_assessments_item`, `uq_fs_sample_assessments_id_item`, `idx_fs_sample_assessments_batch_dish`; FK incident (CASCADE), inspection kép (RESTRICT), cooking_batch_dishes kép (RESTRICT), retained_food_samples (SET NULL), users (RESTRICT); CHECK mô tả và `revision`.
- `FoodSafetyIncidentSampleAssessmentLot` (`food_safety_incident_sample_assessment_lots`): PK (`assessment_id`, `ingredient_lot_id`); FK kép tới dòng cha (CASCADE) và tới `cooking_batch_lots` (RESTRICT).
- `FoodSafetyIncidentMealAssessment` (`food_safety_incident_meal_assessments`): PK (`incident_id`, `meal_date`, `school_meal_id`); FK incident (CASCADE), school_meals, users (RESTRICT); CHECK lỗi bếp và `revision`.

### Module `incident-sample-assessment` (mount `/api/food-safety-incidents`)

- `GET /:id/sample-assessment-options`, `PUT /:id/sample-assessments`, `GET /:id/food-trace`.
- Hàm thuần (export để test): `buildAssessmentScope`, `checkAssessmentsAgainstScope`, `computeMealConclusions`, `deriveIssueTargets`, `findBlockedSanctionTargets`, `buildFoodTrace`, `diffSupplierLots`, `renderSupplierInspectionResultEmail`, `renderIncidentResultEmail`.
- `saveWithinTransaction(tx, { incidentId, actor, at, mode })`: đọc snapshot + bữa của trường + xác nhận cũ + culprit + chế tài, kiểm tra, ghi, suy ra culprit/finding, xếp email; `mode` = `RESULT` (ghi kết quả: luôn gửi email kết quả) hoặc `EDIT` (chỉ gửi khi đổi kết luận).

### Sửa module khác

- `food-safety-inspection`: validation bỏ `atFaultSupplierIds`/`culprits`, thêm `sampleAssessments`/`mealAssessments` (chuỗi JSON); service gọi `saveWithinTransaction` (tiêm qua tham số factory) thay cho ghi finding/culprit/email; repository bỏ `createFindings`, `replaceCulprits`, `findLatestSnapshotPayload`, `findResultEmailContext`.
- `food-safety-incident`: xóa `PUT /:id/culprits` và `validateCulpritsAgainstSnapshot`; `buildTraceTreeFromSnapshot` thêm nút mẫu, chế độ tô theo đường đi; repository đọc xác nhận cho cây; `classifyRelatedSchools` tính `linkedToIssue`.
- `src/routes/index.ts`: gắn router mới cùng mount.

## Kiểm thử

- `tests/incident-sample-assessment.test.ts` (mới, thêm vào `test:unit`): validation, phạm vi/kiểm tra, kết luận, tô đỏ theo đường đi, lỗi bếp, ẩn trường xác nhận, `food-trace` ba trường hợp E18, `409` chế tài, email nhà cung cấp, router (`PUT /:id/culprits` → 404).
- Cập nhật `tests/food-safety-inspection.test.ts`, `tests/food-safety-incident-v2.test.ts`, `tests/food-safety-incident-attachments.test.ts`, `tests/authorization.integration.test.ts` theo body mới.
- Migration/integration chạy trên PostgreSQL local hoặc CI khi được phép (không chạy trong tác vụ này).

## Complexity Tracking

Không có vi phạm nguyên tắc I–VII.
