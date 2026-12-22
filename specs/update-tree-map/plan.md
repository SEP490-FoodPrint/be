# Implementation Plan: Báo cáo ngộ độc tập trung vào nguyên liệu và nguồn cung

**Branch**: `feat/update-tree-map` | **Date**: 2026-12-22 | **Spec**: [spec.md](./spec.md)

## Summary

Đổi điều kiện hiển thị và điều kiện thao tác theo trạng thái hồ sơ, bỏ nhánh lỗi tại bếp và hai endpoint không còn dùng. Không đổi schema.

## Technical Context

TypeScript strict, Express 5, Prisma (CJS). Module `food-safety-incident`, `incident-sample-assessment`, `food-safety-inspection`, `supplier-enforcement`.

## Constitution Check

- Spec-driven: spec này. Phân tầng giữ nguyên.
- Không migration, seed hay thao tác Azure. Quyền không đổi.
- Kiểm tra trạng thái nằm ở service, trong transaction hiện có với thao tác ghi.

## Design

1. `areCulpritsVisible(status)` chỉ theo trạng thái; dùng cho danh sách, chi tiết, cây (FR-001, FR-002).
2. `buildTraceTreeFromSnapshot`: chỉ thêm nút NCC/nguồn cung dưới lô nguyên nhân; bỏ lỗi tại bếp, `portionCountNote`, `meta.status` (FR-001, FR-006, FR-008).
3. `mapSnapshot`: lọc `suppliers`, `sourceFacilities` theo culprit của hồ sơ; hash tính trên payload đã lưu (FR-003).
4. `computeRelatedSchools` nhận culprit, lọc lô nguyên nhân bằng `selectCausalLots`; `getRelatedSchools` và `sendSchoolAlerts` chặn khi chưa có kết quả (FR-004).
5. `supplier-enforcement`: điều kiện nhận chế tài còn `INSPECTION_COMPLETED`; `approve` kiểm tra trạng thái hồ sơ (FR-005).
6. `incident-sample-assessment`, `food-safety-inspection`: bỏ `mealAssessments`, `food-trace`, `inspection-suppliers` và code chỉ phục vụ chúng (FR-006, FR-007).
7. Đổi thuật ngữ trong thông báo, email, chú thích (FR-009).
8. FE (repo `fe`, nhánh `feat/update-tree-map`): FR-010.

## Testing

- Unit: cây trước/sau kết quả, snapshot, trường liên đới, cảnh báo, chế tài, form kết quả, email.
- `npm run validate`, `npm run test:unit`. FE: `npm run test:incident-v2-1`, `npm run build`, kiểm tra trên trình duyệt.
