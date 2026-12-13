# Feature Specification: Sự cố ATTP v2 (Truy xuất, Cảnh báo, Chế tài 3 nấc & Duyệt nguồn cung hợp đồng)

**Feature Branch**: `feat/food-safety-incident-v2`
**Created**: 2026-12-13
**Status**: Approved
**Source Plan**: `docs/food-safety-incident-v2-plan.md`

## Mục tiêu & Phạm vi

Nâng cấp trọn bộ luồng xử lý sự cố an toàn thực phẩm (`FP-IC`) theo 4 giai đoạn đã thống nhất:

1. **Giai đoạn 1 — Tiếp nhận phiếu sự cố**: Hỗ trợ chọn nhiều lớp (`FoodSafetyIncidentClass`), bắt buộc thời điểm phát sinh (`occurredAt`), truy vấn bữa nghi ngờ trong 24 giờ trước `occurredAt` (`GET /food-safety-incidents/meal-options`), tự động gắn `MealAllocation` và dựng snapshot truy xuất ngay lúc tạo phiếu, bỏ API gán suất ăn thủ công (`POST /:id/allocations`), bỏ upload file ở bước chuyển tiếp (`POST /:id/forward`), xóa luồng chuyển tiếp bổ sung (supplementary forwarding), bổ sung `actorName`/`actorOrgType` trong lịch sử trạng thái phục vụ nhãn trạng thái FE (D7).
2. **Giai đoạn 2 — Cây truy xuất, mức ảnh hưởng, đánh dấu thủ phạm & cảnh báo trường liên đới**: Xây dựng API cây truy xuất bất biến từ snapshot mới nhất (`GET /:id/trace-tree`), lưu và hiển thị song song số có triệu chứng và số suất ăn phơi nhiễm, bảng `FoodSafetyIncidentCulprit` đánh dấu 3 loại nút (`INGREDIENT_LOT`, `SUPPLIER`, `SOURCE_FACILITY`) kèm lan truyền cờ `flagged` và ẩn theo vai trò/trạng thái, gửi email kết quả điều tra cho BGH & người báo, truy vấn trường liên đới 3 mức trên toàn hệ thống (`GET /:id/related-schools`), gửi cảnh báo trường liên đới với mã `FP-SA-NNNNN` và email ẩn danh trường nguồn (`POST /:id/school-alerts`).
3. **Giai đoạn 3 — Chế tài 3 nấc**: Thêm nấc 1 `SUSPEND_SOURCE` / `RESTORE_SOURCE` do cán bộ ATTP quyết định có hiệu lực ngay toàn hệ thống (dùng `SupplierRestrictionType.SOURCE_SUSPENDED`), giữ nguyên nấc 2 `PAUSE_INTAKE` và nấc 3 `LOCK_ACCOUNT` (System Admin duyệt), bắt buộc đích chế tài thuộc `FoodSafetyIncidentCulprit` của phiếu (D15), chặn toàn hệ thống tại 4 điểm (nhận yêu cầu cung ứng tuần, lập phiếu giao, nhận lô, tạo mẻ nấu trả 409), gửi email quyết định chế tài cho NCC (không kèm thông tin phiếu), trả gợi ý danh sách trường đang giữ lô tồn để ATTP chủ động gửi cảnh báo, gắn cờ `suspended` lên cây truy xuất.
4. **Giai đoạn 4 — Đăng ký & duyệt nguồn cung trong hợp đồng**: Bảng `SupplierContractItemSource` và `ContractSourceRequest` (mã `FP-CS-NNNNN`), cho phép trường chọn nguồn khi lập/sửa hợp đồng, BGH thêm/gỡ nguồn trực tiếp, NCC gửi yêu cầu thêm nguồn giữa kỳ và BGH duyệt/từ chối, kiểm tra ràng buộc nguồn đã duyệt khi nhận yêu cầu cung ứng tuần và lập phiếu giao (điều khiển bởi cờ `ENFORCE_CONTRACT_APPROVED_SOURCES`, mặc định `true`, không chặn hoàn tất đơn/phiếu giao đã tạo trước đó), trả cờ `missingApprovedSources` ở hợp đồng và tùy chọn đặt hàng.

### Ngoài phạm vi

- Khiếu nại thường (`Complaint`, `MealComplaint`, `AuthorityComplaint`, `IngredientQualityFeedback`).
- Thay đổi enum `FoodSafetyIncidentStatus` và máy trạng thái hiện tại.
- Cấp quyền xem phiếu sự cố cho nhà cung cấp (vẫn trả 403).

## Quyết định đã xác nhận

- **Q1 (Chiến lược triển khai)**: Triển khai đầy đủ 4 giai đoạn trên nhánh `feat/food-safety-incident-v2` với một bộ spec thống nhất tại `specs/food-safety-incident-v2/`.
- **Q2 (Phạm vi chọn lớp GĐ1)**: GVCN (`HOMEROOM_TEACHER`) chỉ chọn được các lớp mình đang chủ nhiệm tại thời điểm báo cáo; `PARENTS_COMMITTEE` và `SCHOOL_MANAGEMENT_BOARD` được chọn 1..n lớp đang hoạt động thuộc trường của mình. Xóa luồng supplementary forwarding vì D4 khóa tập bữa nghi ngờ ngay lúc tạo.
- **Q3 (Thiết kế GĐ2)**: Tạo bảng mới `FoodSafetyIncidentCulprit` cho 3 loại thủ phạm (`INGREDIENT_LOT`, `SUPPLIER`, `SOURCE_FACILITY`). Tiêu chí `SAME_LOT` khớp theo `(supplierId, ingredientId, lotCode)` (và khớp `sourceFacilityId` khi lô sự cố có `sourceFacilityId`). Truy vấn trường liên đới trên **toàn hệ thống** (loại trừ chính trường xảy ra sự cố).
- **Q4 (Xử lý khi đình chỉ nguồn GĐ3)**: Chặn 4 điểm nghiệp vụ (trả 409); không tự tạo `SchoolMealPause` và không tự gửi `IncidentSchoolAlert`; trả danh sách gợi ý các trường đang giữ lô tồn (`affectedSchoolsWithStock`) để cán bộ ATTP chủ động gửi cảnh báo.
- **Q5 (GĐ4 & Mã nghiệp vụ)**: Cho phép BGH gỡ nguồn khỏi hợp đồng (`DELETE /supplier-contracts/:id/items/:ingredientId/sources/:sourceFacilityId`). Cờ môi trường `ENFORCE_CONTRACT_APPROVED_SOURCES` mặc định `true`; áp dụng cho thao tác nhận yêu cầu tuần và lập phiếu giao mới, cho phép đơn/phiếu giao đã tạo trước đó tiếp tục hoàn tất. Đăng ký mã nghiệp vụ `CS` cho `ContractSourceRequest` (`FP-CS-NNNNN`) và `SA` cho `IncidentSchoolAlert` (`FP-SA-NNNNN`) trong `src/utils/business-code.ts`.

## Yêu cầu chức năng (Functional Requirements)

### Giai đoạn 1: Tiếp nhận phiếu

- **FR-101**: Bảng `food_safety_incident_classes(incident_id, class_id)` lưu quan hệ nhiều-nhiều giữa phiếu sự cố và lớp; migration sao chép dữ liệu từ `reported_class_id IS NOT NULL` sang bảng mới và giữ cột `reported_class_id` để tương thích ngược tạm thời.
- **FR-102**: `GET /api/food-safety-incidents/meal-options?classIds=...&occurredAt=...` trả danh sách bữa đã phân bổ (`MealAllocation.status IN ('DISTRIBUTED', 'FINALIZED')`) cho các lớp hợp lệ thuộc trường của principal trong cửa sổ 24 giờ trước `occurredAt` (theo múi giờ `Asia/Ho_Chi_Minh`).
- **FR-103**: `POST /api/food-safety-incidents` và `POST /api/food-safety-incidents/direct` bắt buộc `occurredAt`, `classIds` (1..n), `mealSelections` (1..n `mealAllocationId`). Service xác thực lại tập lớp và tập bữa trong transaction, lưu `FoodSafetyIncidentClass`, `FoodSafetyIncidentAllocation` và lập `FoodSafetyIncidentTraceSnapshot` v1 ngay lúc tạo.
- **FR-104**: `POST /api/food-safety-incidents/:id/forward` chỉ nhận JSON `{ preliminaryAssessment, preliminaryNote? }`, bỏ multipart upload file.
- **FR-105**: Xóa route, validation, service, repository của `POST /api/food-safety-incidents/:id/allocations` và xóa luồng supplementary forwarding.
- **FR-106**: Chi tiết phiếu (`GET /api/food-safety-incidents/:id`) trả `classes[]`, `exposedPortionCount`, `culprits[]` (ẩn nếu người xem không phải ATTP và phiếu chưa tới `INSPECTION_COMPLETED`/`CLOSED`), và `statusHistories[]` có kèm `actorName`, `actorOrgType`.

### Giai đoạn 2: Cây truy xuất, đánh dấu thủ phạm & cảnh báo

- **FR-201**: `GET /api/food-safety-incidents/:id/trace-tree` dựng cây phân cấp `CLASS → MEAL → DISH → COOKING_BATCH → INGREDIENT_LOT → SUPPLIER → SOURCE_FACILITY` từ `FoodSafetyIncidentTraceSnapshot` mới nhất của phiếu (lô không có nguồn cung dừng tại `SUPPLIER`). Các nút trùng `SUPPLIER`/`SOURCE_FACILITY` ở nhiều nhánh mang cùng `id`.
- **FR-202**: Trả song song `reportedSymptomaticCount` và `exposedPortionCount` (tổng `MealAllocationBatch.allocatedPortions` trên cây, gắn `portionCount` tại `COOKING_BATCH` và `CLASS`) kèm chú thích rõ đây là số suất ăn.
- **FR-203**: Bảng `food_safety_incident_culprits` với `node_type IN ('INGREDIENT_LOT', 'SUPPLIER', 'SOURCE_FACILITY')`, CHECK đúng một FK tương ứng khác NULL, UNIQUE theo `(incident_id, node_type, target)`.
- **FR-204**: `POST /api/food-safety-incidents/:id/inspections/:inspectionId/result` nhận thêm `culprits[]`, xác thực từng đối tượng nằm trong snapshot mới nhất của phiếu, lưu `FoodSafetyIncidentCulprit` trong cùng transaction, và đưa email thông báo kết quả vào `email_outbox` cho các tài khoản BGH đang hoạt động của trường và người báo cáo.
- **FR-205**: `PUT /api/food-safety-incidents/:id/culprits` cho cán bộ ATTP cập nhật danh sách thủ phạm khi phiếu chưa `CLOSED` và chưa `CANCELLED_BY_SCHOOL`.
- **FR-206**: Lan truyền `flagged = true` từ nút thủ phạm lên toàn bộ nút cha trên đường dẫn; ẩn `flagged` (trả `false`) với người xem ngoài ATTP khi phiếu chưa đạt `INSPECTION_COMPLETED` hoặc `CLOSED`.
- **FR-207**: Quyền xem cây truy xuất: ATTP (đơn vị nhận phiếu), BGH (phiếu của trường), GVCN (phiếu có lớp mình chủ nhiệm hoặc do mình báo), PH (phiếu do mình báo); NCC bị từ chối 403.
- **FR-208**: `GET /api/food-safety-incidents/:id/related-schools` (chỉ ATTP với quyền `food_safety_incident.view_related_schools`) trả danh sách trường khác toàn hệ thống theo mức hẹp nhất khớp được: `SAME_LOT` > `SAME_SOURCE_SAME_DAY` > `SAME_SUPPLIER_SAME_DAY`.
- **FR-209**: `POST /api/food-safety-incidents/:id/school-alerts` (ATTP với quyền `food_safety_incident.alert_schools`, phiếu từ `AUTHORITY_ACKNOWLEDGED` trở đi) kiểm tra `schoolIds[]` thuộc tập trường liên đới, cấp mã `FP-SA-NNNNN`, lưu `IncidentSchoolAlert` và gửi email outbox tới các BGH đang hoạt động của từng trường nhận; nội dung email tuyệt đối không nêu tên trường xảy ra sự cố, mã phiếu hay thông tin học sinh.

### Giai đoạn 3: Chế tài 3 nấc

- **FR-301**: Mở rộng `SupplierEnforcementActionType` thêm `SUSPEND_SOURCE`, `RESTORE_SOURCE`; mở rộng `SupplierRestrictionType` thêm `SOURCE_SUSPENDED`; thêm cột `source_facility_id` cho `supplier_enforcement_actions` và `supplier_restrictions` với CHECK ràng buộc theo loại hành động/hạn chế.
- **FR-302**: Mọi yêu cầu chế tài (`SUSPEND_SOURCE`, `PAUSE_INTAKE`, `LOCK_ACCOUNT`) phải xác thực đích nằm trong `FoodSafetyIncidentCulprit` của phiếu (`SUSPEND_SOURCE` yêu cầu `SOURCE_FACILITY` culprit; `PAUSE_INTAKE`/`LOCK_ACCOUNT` yêu cầu `SUPPLIER` culprit).
- **FR-303**: `SUSPEND_SOURCE` và `RESTORE_SOURCE` do cán bộ ATTP có quyền `supplier_enforcement.suspend_source` thực hiện và có hiệu lực ngay (`APPROVED` + `APPLIED`). Chỉ cán bộ thuộc đơn vị ATTP đã ra quyết định mới được gỡ (`RESTORE_SOURCE`).
- **FR-304**: Khi đình chỉ hoặc gỡ đình chỉ nguồn cung, đưa email thông báo quyết định chế tài vào `email_outbox` cho tài khoản quản trị NCC sở hữu nguồn, không kèm chi tiết phiếu sự cố hay tên trường (D17). Khi đình chỉ, trả kèm `affectedSchoolsWithStock` (các trường đang còn tồn kho `availableQuantity > 0` từ nguồn này).
- **FR-305**: Chặn toàn hệ thống (HTTP 409) khi `sourceFacilityId` đang có `SupplierRestriction(SOURCE_SUSPENDED, isActive=true)` tại 4 điểm: (1) `POST /supply-request-weeks/:id/accept`, (2) lập/sửa phiếu giao (`deliveries` / `deliveries/management`), (3) nhận hàng tạo `IngredientLot`, (4) tạo mẻ nấu dùng `CookingBatchLot`.
- **FR-306**: Cây truy xuất trả cờ `suspended: boolean` trên nút `SUPPLIER` và `SOURCE_FACILITY` theo trạng thái `SupplierRestriction` hiện tại.

### Giai đoạn 4: Đăng ký & duyệt nguồn cung trong hợp đồng

- **FR-401**: Bảng `supplier_contract_item_sources(id, contract_id, ingredient_id, source_facility_id, approved_by_user_id, approved_at, origin)` với UNIQUE `(contract_id, ingredient_id, source_facility_id)` và `origin IN ('CONTRACT_CREATION', 'SCHOOL_ADDED', 'SUPPLIER_REQUEST')`.
- **FR-402**: Bảng `contract_source_requests(id, code, contract_id, ingredient_id, source_facility_id, status, note, requested_by_user_id, requested_at, decided_by_user_id, decided_at, decision_note)` với mã `FP-CS-NNNNN` (UNIQUE), trạng thái `PENDING | APPROVED | REJECTED | CANCELLED`, và partial unique index cho 1 yêu cầu `PENDING` trên mỗi `(contract_id, ingredient_id, source_facility_id)`.
- **FR-403**: Tạo/sửa hợp đồng (`POST /supplier-contracts`, `PUT /supplier-contracts/:id`) nhận `sourceFacilityIds[]` cho từng dòng nguyên liệu (xác thực nguồn đang hoạt động thuộc NCC của hợp đồng); chi tiết hợp đồng và tùy chọn đơn hàng trả `approvedSources[]` và cờ `missingApprovedSources`.
- **FR-404**: BGH có thể thêm nguồn trực tiếp (`POST /supplier-contracts/:id/items/:ingredientId/sources`) hoặc gỡ nguồn (`DELETE /supplier-contracts/:id/items/:ingredientId/sources/:sourceFacilityId`).
- **FR-405**: NCC gửi yêu cầu thêm nguồn (`POST /contract-source-requests`), hủy yêu cầu đang chờ (`POST /contract-source-requests/:id/cancel`); trường & NCC xem danh sách theo phạm vi tổ chức (`GET /contract-source-requests`); BGH duyệt (`POST /contract-source-requests/:id/approve` tạo `SupplierContractItemSource` trong cùng transaction) hoặc từ chối (`POST /contract-source-requests/:id/reject`).
- **FR-406**: Hàm kiểm tra dùng chung `src/utils/source-facility-guard.ts` kiểm tra cả trạng thái đình chỉ toàn hệ thống và danh sách nguồn đã duyệt trong hợp đồng đang hiệu lực (khi `ENFORCE_CONTRACT_APPROVED_SOURCES` bật) tại bước nhận yêu cầu cung ứng tuần và lập phiếu giao mới; từ chối 409 với thông điệp `"Hợp đồng chưa đăng ký nguồn cung cho nguyên liệu này"` khi danh sách trống.

## Yêu cầu mã nghiệp vụ (Hiến chương VII)

- `CS`: `ContractSourceRequest.code` (`FP-CS-NNNNN`), cấp bằng `allocateBusinessCode(tx, "CS", ...)`.
- `SA`: `IncidentSchoolAlert.code` (`FP-SA-NNNNN`), cấp bằng `allocateBusinessCode(tx, "SA", ...)`.

## Tiêu chí nghiệm thu (Success Criteria)

- `npm run spec:check`, `npm run validate` (lint, format, typecheck, build), `npm run test:unit` và kiểm thử frontend build (`../fe`) đều đạt 100%.
- Toàn bộ endpoint mới và sửa đều tuân thủ phân quyền `docs/AUTHORIZATION.md`, cô lập tổ chức qua `AuthPrincipal` và `src/utils/resource-access.ts`.
- Không còn dấu vết `POST /food-safety-incidents/:id/allocations` hoặc upload file trong `POST /food-safety-incidents/:id/forward`.
