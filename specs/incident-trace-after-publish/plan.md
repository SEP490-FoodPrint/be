# Implementation Plan: Cây truy xuất chỉ hiện sau khi công bố kết quả, lấy mẫu lưu làm gốc

**Branch**: `feat/incident-trace-after-publish` | **Date**: 2026-12-23 | **Spec**: [spec.md](./spec.md)

## Summary

Chặn cây và snapshot với vai trò trường trước khi có kết quả, thay hàm dựng cây một gốc lớp học bằng hai cây gốc mẫu lưu, thêm một truy vấn lấy các lớp ăn chung mẻ. Không đổi schema.

## Technical Context

TypeScript strict, Express 5, Prisma (CJS). BE chỉ sửa module `food-safety-incident`. FE (repo `fe`): React, MUI v6, module SCSS.

## Constitution Check

- I (phân lớp): điều kiện xem và dựng cây ở service; truy vấn mới ở repository.
- II (phân quyền): giữ `listScopes["food-safety-incident"]`; truy vấn lớp giới hạn theo `schoolId` của hồ sơ đã qua phạm vi, không lấy từ request.
- III (CSDL): không migration, seed hay thao tác Azure; chỉ thêm câu đọc.
- IV, VII: không liên quan (không ghi, không cache, không mã mới).
- V (hợp đồng): đổi response `trace-tree`, FE sửa cùng đợt.
- VI: spec này.

Không có vi phạm cần ghi Complexity Tracking.

## Design

### Backend

1. **Điều kiện xem (FR-001)**: thêm `assertTraceVisible(principal, status)` cạnh `hasInspectionResult`: `orgType === "SCHOOL"` và chưa có kết quả thì ném `409` "Cây truy xuất chỉ hiển thị sau khi cơ quan ATTP công bố kết quả". Gọi trong `getTraceTree` và `getTraceSnapshot` sau khi đã tìm thấy hồ sơ.
2. **Repository (FR-004)**: thêm `findBatchDishServings(db, schoolId, batchDishes)` đọc `meal_allocation_batches` theo các cặp (mẻ nấu, món), `MealAllocation.status` thuộc `DISTRIBUTED`/`FINALIZED`, lớp thuộc `schoolId`; trả lớp, ngày, bữa, số suất. Chỉ truy vấn cho các gốc sẽ hiện; không có gốc thì không truy vấn.
3. **Dựng cây (FR-002, FR-003, FR-005, FR-006)**: bỏ `buildTraceTreeFromSnapshot`, thay bằng các hàm thuần:
   - `buildInvestigationTree(payload, mealNames)` (FR-009): cây trước kết quả, cùng thứ tự tầng và sắp xếp với cây trước đây, bỏ phần tô đỏ, NCC và nguồn cung vì chỉ có sau kết quả.
   - `selectSampleRoots(payload, options)`: chỉ chạy khi có kết quả; liệt kê (mẻ nấu, món) từ `allocationBatches`, giữ mẫu `HAS_ISSUE`, hồ sơ cũ suy từ `culprits`; kèm tập lô nguyên nhân của từng gốc.
   - `buildAffectedClassTree(payload, roots, allocations, mealNames)`: gộp snapshot với dữ liệu phân bổ theo `mealAllocationId` (trùng thì lấy snapshot); nhóm bữa theo (ngày, bữa).
   - `buildViolatingLotTree(payload, roots, options)`: gom lô nguyên nhân của gốc theo `ingredientId` thành nút `INGREDIENT`, rồi theo NCC, rồi theo nguồn cung; giữ dấu đình chỉ.
   - Sắp xếp cố định: gốc theo tên món rồi mã mẻ; bữa theo ngày rồi mã bữa; lớp theo tên; nguyên liệu, NCC, nguồn cung theo tên; lô trong nút theo mã lô.
4. **DTO**: `TraceTreeNodeDTO` bỏ `directCulprit`, thêm `reported?` và `lots?` (`id`, `lotCode`, số lượng đã dùng, hạn dùng) cho nút nguyên liệu và NCC; loại nút `INGREDIENT_LOT` đổi thành `INGREDIENT`; response bỏ `nodes`, thêm hai trường cây. `exposedPortionCount` vẫn là số suất của các lớp trong phiếu.

Ví dụ response sau khi có kết quả:

```text
affectedClassTree                      violatingLotTree
└─ Mẫu lưu · Thịt kho · mẻ FP-…        └─ Mẫu lưu · Thịt kho · mẻ FP-…
   └─ Mẻ nấu                              └─ Thịt heo (lô L1)
      └─ Món Thịt kho                        └─ Nhà cung cấp
         └─ Bữa trưa 22/12                      └─ Nguồn cung
            ├─ Lớp 1A (có trong phiếu)
            └─ Lớp 1B
```

### Frontend (repo `fe`, nhánh cùng tên, tách từ `main`)

5. `IncidentDetailView`: `canViewTrace = isAuthority || hasResult`; không đủ điều kiện thì hiện dòng chờ công bố (trừ hồ sơ đã hủy) và ẩn `TraceSnapshotSection`.
6. `TraceTreeView`, `TraceTreeFullscreen`: MUI `Tabs` "Lớp liên đới" và "Lô vi phạm" khi có kết quả, một cây `investigationTree` không tab khi chưa có; trạng thái mở nhánh, ghim và thu phóng riêng từng tab; thông báo rỗng theo spec.
7. `traceTreeModel`, `TraceOrgChart`: bỏ lọc nhánh và đường nối đỏ; nút mẫu có tên món, mã mẻ, thời điểm lấy mẫu; nút lớp có dấu "Có trong phiếu báo cáo"; nút nguyên liệu có trường "Mã lô", nút NCC chỉ hiện trường này khi nguyên liệu có từ hai NCC.
8. `RequestEnforcementDialog`: lấy danh sách NCC, nguồn cung từ `violatingLotTree`.
9. `ReportIncidentDialog`: sửa câu "tự động dựng cây truy xuất" để không hứa BGH xem được cây ngay.

## Risks

- **Vỡ tương thích**: FE cũ gặp BE mới sẽ báo "Chưa có dữ liệu truy xuất", hộp thoại chế tài không có đối tượng. Cần merge và deploy hai repo cùng lúc.
- **Dữ liệu phân bổ đọc lúc xem**: danh sách lớp có thể khác thời điểm báo cáo nếu có lớp được phát sau đó. Đây là chủ đích (FR-004, FR-007); lớp trong phiếu luôn lấy từ snapshot.

## Testing

- Unit: hai cây trước/sau kết quả, nhiều lô cùng nguyên liệu (cùng và khác NCC), lớp ngoài phiếu, mẻ khác, nhiều gốc, không có mẫu lưu, không có nguyên nhân, hồ sơ cũ, không có snapshot; `409` cho ba vai trò trường, ATTP và System Admin xem được; ngoài phạm vi vẫn `404`.
- Sửa test hiện có: `tests/food-safety-incident-v2.test.ts`, `tests/incident-sample-assessment.test.ts`, `tests/authorization.integration.test.ts` (BGH xem snapshot và phụ huynh xem cây trước kết quả đang mong đợi `200`, đổi thành `409`).
- `npm run validate`, `npm run test:unit`, `npm run test:local:authorization` (cần PostgreSQL local dùng một lần).
- FE: `npm run test:incident-v2-1`, `npm run build`, kiểm tra trên trình duyệt với BGH, GVCN, phụ huynh, ATTP trước và sau kết quả.
