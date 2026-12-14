# Feature Specification: Xác nhận mẫu lưu và kết quả theo bữa (Sự cố ATTP v2.1 — Giai đoạn 5)

**Feature Branch**: `feat/incident-sample-assessment`

**Created**: 2026-12-15

**Status**: Approved

**Source Plan**: `docs/food-safety-incident-v2-plan.md` mục 12, 13 (E1–E20, E22) và 14. Giai đoạn 6 (E21, E23) thuộc spec riêng `specs/supplier-enforcement-notifications/`, không nằm trong spec này.

## Bối cảnh

Ở v2 (`specs/food-safety-incident-v2`), cán bộ ATTP chọn tay nhà cung cấp vi phạm (`atFaultSupplierIds`) và đánh dấu tay đối tượng nguyên nhân (`culprits[]`, `PUT /:id/culprits`); cây truy xuất tô đỏ theo đối tượng nên một lô dùng ở nhiều món bị đỏ ở mọi nhánh. Thực tế cán bộ ATTP kết luận bằng cách xác nhận mẫu lưu của từng món trong mẻ nấu: mẫu nào có vấn đề, do nguyên liệu (lô) nào, và bữa nào có lỗi chế biến hoặc bảo quản tại bếp. Spec này thay cơ chế chọn tay bằng xác nhận mẫu lưu; nhà cung cấp và nguồn cung vi phạm được suy ra từ các lô bị chọn để luồng chế tài hiện có chạy không cần sửa.

## Clarifications

### Session 2026-12-15 (chốt theo khuyến nghị của kế hoạch, mục 14 "Điểm mở")

- Q1: Sửa xác nhận làm một lô thôi bị chọn trong khi nhà cung cấp hoặc nguồn cung của lô đó đang có chế tài từ chính phiếu này? → A: Trả `409`, yêu cầu gỡ chế tài trước. Cụ thể: nhà cung cấp có hạn chế đang hiệu lực theo phiếu (`PAUSE_INTAKE`, `ACCOUNT_LOCKED`) hoặc còn yêu cầu `PAUSE_INTAKE`/`LOCK_ACCOUNT` đang chờ duyệt của phiếu, và nguồn cung có `SOURCE_SUSPENDED` đang hiệu lực theo phiếu, phải còn nằm trong tập nhà cung cấp/nguồn cung suy ra từ lần lưu mới; nếu không thì từ chối `409` (thông báo nêu tên đối tượng), không ghi gì. Yêu cầu đang chờ duyệt được tính vì bước duyệt `PAUSE_INTAKE` không kiểm tra lại nguyên nhân. Quy tắc áp dụng cho cả lần ghi kết quả đầu tiên (phiếu cũ đã có chế tài theo culprit chọn tay).
- Q2: Email cho nhà cung cấp khi sửa xác nhận? → A: Gửi cho nhà cung cấp có tập lô bị chọn thay đổi (kể cả nhà cung cấp mới có lô bị chọn) với danh sách lô hiện tại; nhà cung cấp không còn lô nào bị chọn nhận email "kết quả đã được điều chỉnh". Nhà cung cấp có tập lô không đổi không nhận email.
- Q3: Phiếu có nhiều đợt kiểm tra? → A: Xác nhận gắn với phiếu. Cột `inspectionId` ghi đợt kiểm tra của lần lưu đầu tiên và giữ nguyên khi sửa. Finding `AT_FAULT` suy ra ghi vào đợt `COMPLETED` mới nhất của phiếu.
- Q4: `overallConclusion` của đợt kiểm tra? → A: Vẫn để `NULL` (như `specs/simplified-inspection-result`); kết luận theo bữa tính khi đọc, không lưu.
- Q5: Có cấp mã nghiệp vụ cho xác nhận mẫu không? → A: Không. Xác nhận là chi tiết của phiếu `FP-IC`, không phải danh sách nghiệp vụ độc lập (Hiến chương VII không áp dụng).

### Quyết định triển khai (mặc định đã chốt)

- **Phạm vi xác nhận (E1)**: tập các cặp `(cookingBatchId, dishId)` duy nhất trong `allocationBatches` của snapshot truy xuất mới nhất (các món trong mẻ nấu đã phục vụ những lớp của phiếu, gộp qua mọi bữa đã chọn). Mỗi cặp thuộc đúng một bữa: bữa của suất ăn gắn với cặp đó (nếu có nhiều, lấy bữa sớm nhất theo ngày rồi mã bữa).
- **Bữa**: cặp `(mealDate, schoolMealId)` như `DailyMealPortion`. Snapshot lưu mã bữa (`mealType` = `school_meals.code`), `schoolMealId` và tên bữa được tra theo `(schoolId, code)` của trường (mã bữa cố định, duy nhất kể cả bữa đã xóa mềm). Mọi bữa của các suất ăn trong snapshot đều là bữa của phiếu, kể cả bữa không có món trong mẻ nấu.
- **Lưu**: mỗi lần lưu (ghi kết quả hoặc sửa) thay toàn bộ tập: một dòng `FoodSafetyIncidentSampleAssessment` cho mỗi mục trong phạm vi, dòng lô bị chọn cho mục `HAS_ISSUE`, và một dòng `FoodSafetyIncidentMealAssessment` cho **mọi** bữa của phiếu (`kitchenFault = false` khi bữa không có trong `mealAssessments`). Mọi dòng ghi người lưu, thời điểm lưu (E13) và `revision` (1, 2, …) tăng theo lần lưu.
- **Ràng buộc DB**: `UNIQUE (incident_id, cooking_batch_id, dish_id)`; FK kép `(cooking_batch_id, dish_id)` → `cooking_batch_dishes`; FK kép `(incident_id, inspection_id)` → `food_safety_inspections(incident_id, id)`; bảng lô dùng FK kép `(cooking_batch_id, dish_id, ingredient_lot_id)` → khóa chính `cooking_batch_lots` và FK kép `(assessment_id, cooking_batch_id, dish_id)` → `UNIQUE (id, cooking_batch_id, dish_id)` của bảng cha (database bảo đảm lô cùng món trong mẻ nấu với dòng cha). CHECK: `HAS_ISSUE` ⇔ có mô tả (không rỗng, ≤ 2000 ký tự); `kitchen_fault` ⇔ có mô tả; `revision ≥ 1`. `retained_food_sample_id` lấy từ snapshot, FK `ON DELETE SET NULL`.
- **Chuẩn hóa đầu vào**: `ingredientLotIds`/`description` là `null`, mảng rỗng hoặc chuỗi rỗng/chỉ khoảng trắng được coi như không gửi (để giao diện gửi lại đúng hình dạng `assessment` đã đọc); mục `NO_ISSUE` gửi lô hoặc mô tả có nội dung thì `400`. Mô tả được cắt khoảng trắng hai đầu.
- **Phiếu không có món trong mẻ nấu** (phiếu cũ không có snapshot hoặc snapshot không có mẻ nấu): `sampleAssessments` phải rỗng, vẫn ghi lỗi bếp theo bữa (nếu có bữa); không ghi lại culprit/finding (giữ dữ liệu cũ).
- **Bữa của trường không tra được theo mã** trong snapshot: `503` (không đoán bữa).
- **Kết quả**: "phiếu đã có kết quả" (`hasResult`) khi trạng thái `INSPECTION_COMPLETED` hoặc `CLOSED` (cùng quy tắc ẩn/hiện như v2). Cán bộ ATTP và System Admin luôn thấy trạng thái xác nhận; BGH, giáo viên, phụ huynh chỉ thấy sau khi có kết quả (E14).
- **Phiếu cũ chưa có dòng xác nhận nào**: cây giữ cách tô theo đối tượng từ `FoodSafetyIncidentCulprit`; `food-trace` trả `conclusion = null`, `kitchenFault = null` và `items` đầy đủ như trước khi có kết quả.
- **Email BGH và người tạo phiếu**: khi ghi kết quả (`POST …/result`) luôn gửi email kết quả, có thêm kết luận từng bữa (khóa outbox giữ nguyên `inspection-result/<inspectionId>/<hash email>`). Khi sửa (`PUT /:id/sample-assessments`) chỉ gửi khi ít nhất một bữa đổi kết luận, email liệt kê các bữa đổi kết luận (khóa `inspection-result/<inspectionId>/<hash email>/<revision>`).
- **Email nhà cung cấp (E22)**: người nhận cùng điều kiện với `findSupplierAdminRecipients` (quản trị nhà cung cấp `ACTIVE` có email). Mỗi nhà cung cấp một email liệt kê các lô của họ bị chọn: tên nguyên liệu, mã lô, ngày giao, tên trường nhận lô, mô tả vấn đề của mẫu. Không có mã phiếu, số học sinh, triệu chứng, tên người báo. Khóa outbox `inspection-result-supplier/<inspectionId>/<supplierId>/<hash email>/<revision>`. Ngày giao = `Delivery.receivedAt ?? arrivedAt ?? createdAt` (giờ Việt Nam), như cách tính ở trường liên đới.
- **Nút mẫu trên cây**: `id` là id mẫu lưu, hoặc `<cookingBatchId>:<dishId>` khi không có mẫu; `meta` có `cookingBatchId`, `dishId`, `retainedFoodSampleId`.
- **`editable`** ở `sample-assessment-options`: `true` khi người gọi là cán bộ ATTP đơn vị nhận có `food_safety_inspection.manage` và phiếu `UNDER_INSPECTION` (lưu qua form ghi kết quả) hoặc `INSPECTION_COMPLETED` (lưu qua `PUT`).
- `GET /:id/inspection-suppliers` giữ nguyên (không còn dùng cho form ghi kết quả). Bỏ `validateCulpritsAgainstSnapshot`.

## Phạm vi

- Trong phạm vi: schema và migration (enum + 3 bảng), module mới `incident-sample-assessment` (3 endpoint), sửa ghi kết quả ở `food-safety-inspection`, sửa cây truy xuất và trường liên đới ở `food-safety-incident`, xóa `PUT /:id/culprits`, email kết quả cho BGH/người tạo phiếu và cho nhà cung cấp, kiểm thử unit, tài liệu module/phân quyền.
- Ngoài phạm vi: giao diện (repo frontend riêng, gồm E20 xem toàn màn hình), E21/E23 (giai đoạn 6), thay đổi luồng chế tài và điều kiện chế tài ở `supplier-enforcement` (vẫn đọc `FoodSafetyIncidentCulprit` và finding `AT_FAULT` như cũ), chuyển đổi dữ liệu phiếu cũ.

### Thay thế spec cũ

- `specs/food-safety-incident-v2` FR-204 (nhận `culprits[]` khi ghi kết quả), FR-205 (`PUT /:id/culprits`), FR-206 (tô đỏ theo đối tượng) được thay bằng FR-001..FR-012 dưới đây. Bảng `FoodSafetyIncidentCulprit` được giữ, nhưng từ nay chỉ hệ thống ghi.
- `specs/simplified-inspection-result` FR-002/FR-003 (`atFaultSupplierIds`) được thay bằng FR-004/FR-005 dưới đây; NCC vi phạm được suy ra từ lô bị chọn.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - ATTP xác nhận mẫu lưu khi ghi kết quả (Priority: P1)

Cán bộ ATTP mở form ghi kết quả, thấy các bữa của phiếu; mỗi bữa liệt kê món trong mẻ nấu kèm nhãn mẫu ("Đã lưu", "Đã hủy", "Không có mẫu lưu"); chọn "Không có vấn đề" hoặc "Có vấn đề" (chọn lô + mô tả) cho từng mục, đánh dấu lỗi bếp theo bữa nếu có, đính kèm biên bản và tóm tắt.

**Acceptance Scenarios**:

1. **Given** phiếu `UNDER_INSPECTION`, **When** cán bộ ATTP đơn vị nhận gọi `GET /:id/sample-assessment-options`, **Then** 200 với `editable = true`, `hasResult = false`, các bữa, mục (mẻ nấu, món), mẫu lưu và danh sách lô; người khác `403`/`404`.
2. **Given** xác nhận đủ mọi mục (mục `HAS_ISSUE` có 1..n lô thuộc món trong mẻ nấu và mô tả 10–2000 ký tự), **When** gửi `POST /:id/inspections/:inspectionId/result` multipart với `resultSummary`, `files`, `sampleAssessments`, `mealAssessments`, **Then** 200, đợt `COMPLETED`, phiếu `INSPECTION_COMPLETED`, lưu ba bảng xác nhận, ghi lại culprit `INGREDIENT_LOT`/`SUPPLIER`/`SOURCE_FACILITY` và finding `AT_FAULT` suy ra, xếp email kết quả cho BGH + người tạo phiếu và email cho từng nhà cung cấp có lô bị chọn.
3. **Given** thiếu mục, thừa mục, trùng mục, lô không thuộc món trong mẻ nấu, mô tả sai độ dài, `NO_ISSUE` kèm lô/mô tả, bữa không thuộc phiếu, **Then** `400` kèm đường dẫn trường, không ghi gì, file vừa tải lên bị xóa.
4. **Given** body còn `atFaultSupplierIds` hoặc `culprits`, **Then** `400` (trường không được hỗ trợ).

### User Story 2 - ATTP sửa xác nhận tới khi đóng phiếu (Priority: P1)

**Acceptance Scenarios**:

1. **Given** phiếu `INSPECTION_COMPLETED`, **When** `PUT /:id/sample-assessments` với tập mới hợp lệ, **Then** 200, trả cùng hình dạng như `sample-assessment-options`, thay toàn bộ tập, ghi người và thời điểm sửa, ghi lại culprit và finding suy ra.
2. **Given** sửa làm một bữa đổi kết luận, **Then** gửi lại email cho BGH và người tạo phiếu; không bữa nào đổi kết luận thì không gửi.
3. **Given** sửa làm nhà cung cấp X thôi có lô bị chọn trong khi X đang có hạn chế `PAUSE_INTAKE` từ phiếu này, **Then** `409`, không ghi gì.
4. **Given** phiếu `UNDER_INSPECTION`, `CLOSED` hoặc trạng thái khác, **Then** `409`.

### User Story 3 - Cây truy xuất, phần truy xuất và trường liên đới sau kết quả (Priority: P1)

**Acceptance Scenarios**:

1. **Given** lô L dùng ở mẫu A (`NO_ISSUE`) và mẫu B (`HAS_ISSUE`, chọn L), **Then** trên cây chỉ nhánh L dưới mẫu B (và NCC, nguồn cung dưới đó) đỏ; nhánh L dưới mẫu A không đỏ.
2. **Given** bữa chỉ có lỗi bếp, **Then** nút bữa và lớp đỏ, nút bữa có `kitchenFault = true` và mô tả; món, mẻ nấu, lô, NCC không đỏ.
3. **Given** người báo (PH/GVCN) xem cây trước khi có kết quả, **Then** nút mẫu có `hasRetainedSample`, `retainedSampleStatus` nhưng `assessmentStatus`, `assessmentDescription`, `kitchenFault`, `kitchenFaultDescription` là `null` và không nút nào đỏ.
4. **Given** phiếu đã có kết quả, **When** gọi `GET /:id/food-trace`, **Then** bữa `NO_ISSUE` có `items = []`, bữa chỉ có lỗi bếp có `kitchenFault` và `items = []`, bữa có cả hai có `kitchenFault` và danh sách lô bị chọn.
5. **Given** phiếu đã có kết quả, **When** cán bộ ATTP gọi `GET /:id/related-schools`, **Then** mỗi mục có `linkedToIssue`, mục liên quan tới lô bị chọn xếp lên đầu.

### Edge Cases

- Món trong mẻ nấu không có mẫu lưu vẫn phải xác nhận (E3); mẫu đã hủy vẫn phải chọn một trong hai trạng thái (E2).
- Phiếu không có mục nào trong phạm vi: `sampleAssessments` phải là `[]`; vẫn ghi được lỗi bếp theo bữa.
- Hai cán bộ cùng sửa: dòng phiếu bị khóa (`FOR UPDATE`), transaction `Serializable`; một bên ghi sau thay toàn bộ tập.
- Phiếu cũ đã có culprit chọn tay và chế tài: lần lưu xác nhận đầu tiên bị `409` nếu loại bỏ đối tượng đang bị chế tài (Q1).

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Migration mới tạo enum `food_safety_sample_assessment_status` (`NO_ISSUE`, `HAS_ISSUE`) và ba bảng `food_safety_incident_sample_assessments`, `food_safety_incident_sample_assessment_lots`, `food_safety_incident_meal_assessments` với FK kép, UNIQUE và CHECK như mục "Quyết định triển khai". Không sửa migration cũ, không thêm dữ liệu.
- **FR-002**: `GET /api/food-safety-incidents/:id/sample-assessment-options` (cán bộ ATTP đơn vị nhận, `food_safety_inspection.manage`) trả `{ editable, hasResult, meals: [{ mealDate, schoolMealId, mealName, kitchenFault: { description } | null, items: [{ cookingBatchId, cookingBatchCode, dishId, dishName, retainedSample: { id, status } | null, lots: [{ ingredientLotId, ingredientName, lotCode }], assessment: { status, ingredientLotIds, description } | null }] }] }` dựng từ snapshot mới nhất theo phạm vi E1.
- **FR-003**: Validation `sampleAssessments` (mảng `{ cookingBatchId, dishId, status, ingredientLotIds?, description? }`, tối đa 500) và `mealAssessments` (mảng `{ mealDate, schoolMealId, kitchenFaultDescription }`, tối đa 100) dùng `z.strictObject`: không trùng mục/bữa; `HAS_ISSUE` cần 1–100 lô không trùng và mô tả 10–2000 ký tự; `NO_ISSUE` không có lô/mô tả; mô tả lỗi bếp 10–2000 ký tự. Lỗi trả `400` tiếng Việt kèm đường dẫn (`sampleAssessments.<i>.ingredientLotIds`, …).
- **FR-004**: `POST /:id/inspections/:inspectionId/result` nhận multipart `resultSummary`, `files` (1–5, bắt buộc), `sampleAssessments` và `mealAssessments` dạng chuỗi JSON mảng (chuỗi rỗng hoặc không gửi = `[]`); không nhận `atFaultSupplierIds`, `culprits` (`400`).
- **FR-005**: Service kiểm tra tập `(cookingBatchId, dishId)` gửi lên bằng đúng phạm vi E1 (thiếu → `400` tại `sampleAssessments`, thừa → `400` tại `sampleAssessments.<i>`), lô của mục `HAS_ISSUE` thuộc `CookingBatchLot` của món trong mẻ nấu đó theo snapshot (`sampleAssessments.<i>.ingredientLotIds.<j>`), bữa trong `mealAssessments` thuộc phiếu (`mealAssessments.<i>`). Trong cùng transaction với kết quả: ghi ba bảng, xóa và ghi lại culprit suy ra (mỗi lô bị chọn, NCC của lô, nguồn cung của lô nếu có), ghi lại finding `AT_FAULT` của đợt `COMPLETED` mới nhất cho các NCC suy ra (NCC không còn suy ra bị xóa finding `AT_FAULT`; finding khác của dữ liệu cũ giữ nguyên trừ NCC suy ra được đặt `AT_FAULT`), xếp email. `overallConclusion` giữ `NULL`.
- **FR-006**: `PUT /api/food-safety-incidents/:id/sample-assessments` (cán bộ ATTP đơn vị nhận, `food_safety_inspection.manage`) nhận JSON `{ sampleAssessments, mealAssessments }` (mảng thật, bắt buộc), chỉ khi phiếu `INSPECTION_COMPLETED` (khác → `409`; không có đợt `COMPLETED` → `409`), kiểm tra như FR-005 và Q1, thay toàn bộ tập và trả hình dạng FR-002.
- **FR-007**: Kết luận theo bữa (E7) tính khi đọc: `HAS_ISSUE` nếu bữa có ít nhất một mục `HAS_ISSUE` hoặc có lỗi bếp, ngược lại `NO_ISSUE`.
- **FR-008**: Xóa route, controller, validation, service và repository của `PUT /api/food-safety-incidents/:id/culprits` (gọi tới → `404`).
- **FR-009**: `GET /:id/trace-tree` thêm nút `RETAINED_SAMPLE` giữa `COOKING_BATCH` và `INGREDIENT_LOT` (đúng một nút cho mỗi mẻ nấu–món, kể cả khi không có mẫu: `hasRetainedSample = false`); nút mẫu có `hasRetainedSample`, `retainedSampleStatus`, `assessmentStatus`, `assessmentDescription`; nút `MEAL` có `kitchenFault`, `kitchenFaultDescription`. Trường xác nhận và lỗi bếp là `null` với người không phải ATTP/System khi phiếu chưa có kết quả (E14).
- **FR-010**: Tô đỏ theo đường đi (E11, E12) khi phiếu có dòng xác nhận: lô đỏ khi được chọn ở xác nhận `HAS_ISSUE` của nút mẫu cha; NCC, nguồn cung dưới lô đó đỏ theo; nút mẫu đỏ khi `HAS_ISSUE`; mẻ nấu, món, bữa, lớp đỏ nếu có con đỏ; bữa còn đỏ khi có lỗi bếp. Phiếu chưa có dòng xác nhận giữ cách tô theo đối tượng từ `FoodSafetyIncidentCulprit`.
- **FR-011**: `GET /api/food-safety-incidents/:id/food-trace` (cùng quyền và phạm vi với `trace-tree`) trả `{ hasResult, meals: [{ mealDate, schoolMealId, mealName, conclusion, kitchenFault, items: [{ ingredientName, lotCode, dishName, cookingBatchCode, delivery: { code, deliveredAt } | null, supplier: { id, name }, sourceFacility: { id, name, facilityCode } | null }] }] }` theo E16–E19, dữ liệu lấy từ snapshot (ngày giao đọc theo `deliveryId` của snapshot). Quy tắc lọc như nhau cho mọi vai trò.
- **FR-012**: `GET /:id/related-schools` thêm `linkedToIssue` cho từng mục (trường liên quan tới lô bị chọn ở xác nhận `HAS_ISSUE`); khi phiếu đã có kết quả, mục `linkedToIssue = true` xếp lên đầu (giữ thứ tự cũ trong mỗi nhóm). Trước khi có kết quả `linkedToIssue = false`.
- **FR-013**: Email E22 và email BGH/người tạo phiếu như mục "Quyết định triển khai" và Q2; email xếp vào `email_outbox` trong cùng transaction.

### Key Entities

- **FoodSafetyIncidentSampleAssessment**: xác nhận của một món trong mẻ nấu thuộc phiếu: trạng thái, mô tả, mẫu lưu, đợt kiểm tra lần lưu đầu, lần lưu, người/thời điểm lưu.
- **FoodSafetyIncidentSampleAssessmentLot**: lô nguyên liệu bị chọn của một xác nhận `HAS_ISSUE`.
- **FoodSafetyIncidentMealAssessment**: lỗi chế biến hoặc bảo quản tại bếp của một bữa.
- **FoodSafetyIncidentCulprit**: giữ nguyên bảng; từ nay chỉ hệ thống ghi, suy ra từ lô bị chọn.

## Success Criteria _(mandatory)_

- **SC-001**: Unit test qua: validation `sampleAssessments`/`mealAssessments` (thiếu, thừa, trùng, lô không thuộc món trong mẻ nấu, mô tả sai độ dài, `NO_ISSUE` kèm lô), kết luận theo bữa, tô đỏ theo đường đi với lô dùng ở hai mẫu khác trạng thái, lỗi bếp chỉ tô bữa và lớp, lọc `food-trace` theo ba trường hợp E18, ẩn trạng thái xác nhận với người báo trước khi có kết quả, `409` khi bỏ chọn đối tượng đang bị chế tài, email nhà cung cấp chỉ tới nhà cung cấp có lô bị chọn.
- **SC-002**: `npm run prisma:validate`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`, `npm run spec:check` và `npm run test:unit` qua.
- **SC-003**: Migration test và integration (`test:local:lifecycle`, `test:local:authorization`) cho ba bảng mới, CHECK, culprit/finding suy ra và email chạy trên PostgreSQL local hoặc CI khi được phép.
