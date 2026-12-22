# Kế hoạch: Sự cố ATTP v2 (truy xuất, cảnh báo, chế tài theo nguồn cung)

Ngày lập: 2026-12-13. Trạng thái: kế hoạch, chưa có spec và chưa sửa code.

Tài liệu này ghi lại các quyết định đã thống nhất và chia việc thành bốn giai đoạn, mỗi giai đoạn là một spec và một PR riêng vào `dev`. Trước khi code từng giai đoạn phải tạo `specs/<slug>/{spec.md,plan.md,tasks.md}` theo AGENTS.md; tài liệu này không thay thế spec.

## 1. Phạm vi

Trong phạm vi:

- Phiếu sự cố ATTP/ngộ độc (`FP-IC`, module `food-safety-incident`, `food-safety-inspection`, `supplier-enforcement`, `reporting`).
- Nguồn cung (`SourceFacility`) trong hợp đồng trường và nhà cung cấp.

Ngoài phạm vi:

- Khiếu nại thường (`Complaint`, `MealComplaint`, `AuthorityComplaint`, `IngredientQualityFeedback`).
- Thay đổi enum `FoodSafetyIncidentStatus` và luồng chuyển trạng thái.
- Cấp quyền cho nhà cung cấp trên phiếu sự cố (vẫn 403 như hiện tại).

## 2. Hiện trạng

| Chủ đề              | Hiện trạng                                                                                                                                                       | Vị trí                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Trạng thái phiếu    | `PENDING_SCHOOL_REVIEW` → `SUBMITTED_TO_AUTHORITY` → `AUTHORITY_ACKNOWLEDGED` → `UNDER_INSPECTION` → `INSPECTION_COMPLETED` → `CLOSED`, và `CANCELLED_BY_SCHOOL` | `prisma/schema.prisma:2629`                                                 |
| Lớp liên quan       | Một lớp duy nhất, `reportedClassId`                                                                                                                              | `prisma/schema.prisma:691-740`                                              |
| Thời điểm phát sinh | `occurredAt`, cho phép null                                                                                                                                      | như trên                                                                    |
| Gán suất ăn         | `POST /food-safety-incidents/:id/allocations`, BGH gán `MealAllocation`, chỉ thêm không xóa                                                                      | `food-safety-incident.routes.ts:53`, `service.ts:1061-1115`                 |
| Chuyển tiếp         | `POST /:id/forward`, multipart, tối đa 5 file, stage `SCHOOL_REVIEW`                                                                                             | `routes.ts:45-51`, `validation.ts:123`                                      |
| Số bị ảnh hưởng     | `reportedSymptomaticCount` trên phiếu; `potentialExposedPortionCount` trong snapshot                                                                             | `service.ts:172-367`                                                        |
| Snapshot truy xuất  | Payload v2, dạng danh sách phẳng: allocations, cookingBatches, lotUsages, ingredientLots, suppliers, sourceFacilities                                            | `buildTraceSnapshot`, `service.ts:172-367`                                  |
| Chế tài             | Chỉ nhắm nhà cung cấp: `PAUSE_INTAKE`, `LOCK_ACCOUNT`, `RESTORE`; cán bộ đề xuất, System Admin duyệt                                                             | `prisma/schema.prisma:806,842,2702`, `supplier-enforcement.routes.ts:25-45` |
| Chặn nhận đơn       | `Supplier.intakeState = PAUSED_FOR_FOOD_SAFETY_INSPECTION`                                                                                                       | `account-lifecycle/intake-access.service.ts:378,565`                        |
| Nguồn cung          | `SourceFacility` do nhà cung cấp quản; gắn vào `IngredientLot`, `DeliveryItem`, `SupplyRequestWeekSource`                                                        | `prisma/schema.prisma:1761,3476`                                            |
| Hợp đồng            | `SupplierContract` / `SupplierContractItem` chỉ có nguyên liệu, không có nguồn cung, trường tự tạo và kích hoạt                                                  | `prisma/schema.prisma:2136,2177`                                            |
| Trường liên đới     | Chưa có truy vấn; `IncidentSchoolAlert` có bảng và GET list nhưng không có code ghi                                                                              | `prisma/schema.prisma:965`                                                  |
| Học sinh            | Không có thực thể học sinh; sĩ số theo `DailyMealPortion.totalPortions` và `MealAllocationBatch.allocatedPortions`                                               | `prisma/schema.prisma:330`                                                  |

Chuỗi truy xuất hiện có: lớp → `DailyMealPortion` → `MealAllocation` → `MealAllocationBatch` (món, mẻ nấu, số suất) → `CookingBatchDish` → `CookingBatchLot` → `IngredientLot` → `DeliveryItem` → `Delivery` → `Supplier`; nguồn cung lấy từ `IngredientLot.sourceFacilityId` hoặc `DeliveryItem.sourceFacilityId`.

## 3. Quyết định đã thống nhất

| #   | Quyết định                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | Chỉ áp dụng cho phiếu `FP-IC`.                                                                                                                                                                   |
| D2  | Phiếu gắn nhiều lớp, ít nhất một, thuộc trường của phiếu.                                                                                                                                        |
| D3  | Bữa nghi ngờ: liệt kê các bữa đã phân bổ suất ăn cho những lớp đã chọn trong 24 giờ trước thời điểm phát sinh; chọn một hoặc nhiều, ít nhất một.                                                 |
| D4  | Người tạo phiếu chọn bữa một lần lúc tạo. Không ai sửa được sau đó, kể cả BGH.                                                                                                                   |
| D5  | Bỏ bước và API gán suất ăn. Hệ thống tự gắn `MealAllocation` của các lớp và bữa đã chọn.                                                                                                         |
| D6  | Bỏ tải file ở thao tác chuyển tiếp; bên nhận xem file gốc của phiếu.                                                                                                                             |
| D7  | Không đổi trạng thái backend. Frontend sửa nhãn để nêu rõ bên nào đã làm gì.                                                                                                                     |
| D8  | Lưu hai con số: số học sinh có triệu chứng (nhập) và số suất phơi nhiễm (hệ thống tính theo mẻ nấu).                                                                                             |
| D9  | Cây truy xuất: lớp → bữa → món → mẻ nấu → lô nguyên liệu → nhà cung cấp → nguồn cung. Dựng ngay khi có phiếu, một màu.                                                                           |
| D10 | Khi ghi kết quả điều tra, ATTP đánh dấu nút gây ngộ độc thuộc ba loại: lô, nhà cung cấp, nguồn cung. Nút cha tô đỏ theo đường dẫn. Khóa khi đóng phiếu.                                          |
| D11 | BGH, giáo viên, phụ huynh xem toàn bộ cây của phiếu thuộc phạm vi của mình; chỉ thấy nhánh đỏ sau khi có kết quả điều tra; nhận email khi có kết quả.                                            |
| D12 | Trường liên đới theo ba mức: cùng lô, cùng nguồn cung trong ngày, cùng nhà cung cấp trong ngày. Chỉ ATTP xem.                                                                                    |
| D13 | ATTP chọn trường để cảnh báo, dùng được từ khi tiếp nhận phiếu, gửi lại được nhiều lần. Mỗi trường nhận bản ghi cảnh báo và email tới BGH. Email không nêu tên trường xảy ra sự cố.              |
| D14 | Ba nấc chế tài: đình chỉ nguồn cung (mới, hiệu lực ngay khi cán bộ quyết định), đình chỉ nhà cung cấp (`PAUSE_INTAKE` hiện có, System Admin duyệt), khóa tài khoản (`LOCK_ACCOUNT`, giữ nguyên). |
| D15 | Chỉ ra chế tài lên nhà cung cấp hoặc nguồn cung đã được đánh dấu đỏ trong phiếu.                                                                                                                 |
| D16 | Đình chỉ nguồn cung áp dụng toàn hệ thống: chặn nhập lô mới và chặn đưa lô tồn vào mẻ nấu ở mọi trường, cho tới khi ATTP gỡ.                                                                     |
| D17 | Nhà cung cấp bị đánh dấu chỉ được báo qua quyết định chế tài, không được xem phiếu.                                                                                                              |
| D18 | Mỗi dòng nguyên liệu của hợp đồng có danh sách nguồn cung được trường duyệt. Khi lập hợp đồng, trường chọn từ các nguồn nhà cung cấp đã khai.                                                    |
| D19 | Thêm nguồn giữa kỳ: nhà cung cấp gửi yêu cầu, BGH duyệt hoặc từ chối, hiệu lực theo từng trường. BGH cũng tự thêm được nguồn vào hợp đồng.                                                       |
| D20 | Khi nhận yêu cầu cung ứng tuần và khi lập phiếu giao, nhà cung cấp chỉ chọn được nguồn đã duyệt trong hợp đồng với trường đó và không bị đình chỉ.                                               |
| D21 | Không tự nạp nguồn cho hợp đồng cũ. Danh sách nguồn đã duyệt trống thì không cung ứng được; hai bên thấy cảnh báo "chưa đăng ký nguồn cung".                                                     |

## 4. Bảng nhãn trạng thái cho frontend (D7)

Backend không đổi. Frontend hiển thị nhãn kèm bên thực hiện; tên người và thời điểm lấy từ `FoodSafetyIncidentStatusHistory`.

| Trạng thái               | Nhãn đề xuất                             | Bên thực hiện bước kế tiếp |
| ------------------------ | ---------------------------------------- | -------------------------- |
| `PENDING_SCHOOL_REVIEW`  | Chờ nhà trường xác minh                  | BGH                        |
| `SUBMITTED_TO_AUTHORITY` | Nhà trường đã chuyển, chờ ATTP tiếp nhận | Cán bộ ATTP                |
| `AUTHORITY_ACKNOWLEDGED` | ATTP đã tiếp nhận                        | Cán bộ ATTP                |
| `UNDER_INSPECTION`       | ATTP đang kiểm tra                       | Cán bộ ATTP                |
| `INSPECTION_COMPLETED`   | ATTP đã có kết quả kiểm tra              | Cán bộ ATTP                |
| `CLOSED`                 | ATTP đã đóng phiếu                       | -                          |
| `CANCELLED_BY_SCHOOL`    | Nhà trường đã hủy                        | -                          |

Việc cần kiểm tra khi viết spec giai đoạn 1: API chi tiết phiếu đã trả tên người thực hiện và loại tổ chức cho từng dòng lịch sử hay chưa. Nếu chưa, bổ sung vào Response DTO.

## 5. Giai đoạn 1: Tiếp nhận phiếu

Spec dự kiến: `specs/incident-intake-meal-selection/`. Nhánh: `feat/incident-intake-meal-selection`.

### Schema

- Bảng mới `FoodSafetyIncidentClass(incidentId, classId)`, khóa chính kép, thay cho `reportedClassId`.
  - Migration chuyển dữ liệu: mỗi phiếu có `reportedClassId` khác null sinh một dòng.
  - Giữ cột `reportedClassId` trong migration này, xóa ở migration sau khi code không còn đọc.
- `occurredAt` bắt buộc với phiếu tạo mới. Cột vẫn cho phép null vì phiếu cũ có thể thiếu; ràng buộc đặt ở validation.
- `FoodSafetyIncidentAllocation` giữ nguyên cấu trúc; chỉ đổi cách ghi (tự động lúc tạo).

### API

| Thay đổi                                                                   | Chi tiết                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mới: `GET /food-safety-incidents/meal-options?classIds=&occurredAt=`       | Trả các bữa (`DailyMealPortion` kèm `schoolMeal`, ngày, lớp) có `MealAllocation` ở trạng thái `DISTRIBUTED` hoặc `FINALIZED`, nằm trong 24 giờ trước `occurredAt`. Phạm vi trường lấy từ principal.                           |
| Sửa: `POST /food-safety-incidents` và `POST /food-safety-incidents/direct` | Body thêm `occurredAt` (bắt buộc), `classIds[]` (1..n), `mealSelections[]` (1..n). Service kiểm tra lại từng bữa thuộc tập hợp lệ rồi tạo `FoodSafetyIncidentClass` và `FoodSafetyIncidentAllocation` trong cùng transaction. |
| Sửa: `POST /:id/forward`                                                   | Bỏ multipart và `receiveEvidenceFiles`; body JSON `{preliminaryAssessment, preliminaryNote?}`.                                                                                                                                |
| Xóa: `POST /:id/allocations`                                               | Xóa route, validation, service, repository và quyền chỉ dùng cho thao tác này nếu có.                                                                                                                                         |

### Điểm cần quyết trong spec

- Giáo viên chủ nhiệm hiện bắt buộc gắn lớp của mình. Với nhiều lớp, giáo viên chỉ chọn được lớp mình chủ nhiệm; phụ huynh chọn trong các lớp của con. Cần xác nhận quy tắc phạm vi lớp của `PARENTS_COMMITTEE`.
- Múi giờ khi tính cửa sổ 24 giờ so với `mealDate` (kiểu ngày) và giờ của bữa.
- Phiếu bổ sung gửi ATTP (supplementary forwarding) hiện sinh ra khi gán thêm suất ăn sau khi đã chuyển. Vì D4 khóa bữa, đường này không còn được kích hoạt; xác định xóa hay giữ code.
- Stage `SCHOOL_REVIEW` của file đính kèm: dữ liệu cũ vẫn hiển thị, không tạo mới.

### Kiểm thử

- Unit: validation body mới, cửa sổ 24 giờ, từ chối bữa ngoài tập hợp lệ, từ chối lớp ngoài trường.
- Integration (`test:local:lifecycle`): tạo phiếu nhiều lớp nhiều bữa, snapshot truy xuất có đủ allocation, forward không file.
- Migration test: chuyển `reportedClassId` sang bảng mới.

### Tài liệu

Cập nhật `src/modules/README.md`, `docs/AUTHORIZATION.md` (thêm endpoint options, bỏ endpoint allocations).

## 6. Giai đoạn 2: Cây truy xuất, mức ảnh hưởng, trường liên đới, cảnh báo

Spec dự kiến: `specs/incident-trace-tree-and-alerts/`. Phụ thuộc giai đoạn 1.

### Cây truy xuất (D9)

- `GET /food-safety-incidents/:id/trace-tree`.
- Dựng từ snapshot truy xuất mới nhất của phiếu, không truy vấn lại dữ liệu sống, để cây ổn định theo thời gian.
- Cấu trúc nút: `{ type, id, label, portionCount?, flagged, children[] }` với `type` thuộc `CLASS | MEAL | DISH | COOKING_BATCH | INGREDIENT_LOT | SUPPLIER | SOURCE_FACILITY`.
- Một lô chỉ có một nhà cung cấp và tối đa một nguồn cung, nên dưới nút lô là chuỗi thẳng nhà cung cấp → nguồn cung. Cùng một nhà cung cấp hoặc nguồn cung có thể xuất hiện ở nhiều nhánh; mỗi lần xuất hiện mang cùng `id` để frontend tô đồng bộ.
- Lô không có nguồn cung: nhánh dừng ở nhà cung cấp.

### Số bị ảnh hưởng (D8)

- Số có triệu chứng: `reportedSymptomaticCount`, nhập lúc tạo.
- Số suất phơi nhiễm: tổng `MealAllocationBatch.allocatedPortions` của các mẻ nấu trên cây, chi tiết theo lớp và theo mẻ nấu. Gắn vào nút `COOKING_BATCH` và `CLASS` qua `portionCount`, và trả tổng ở API chi tiết phiếu.
- Vì không có thực thể học sinh, con số là số suất ăn, không phải danh sách học sinh. Ghi rõ điều này trong spec và trên nhãn frontend.

### Đánh dấu nhánh đỏ (D10, D11)

- Bảng mới `FoodSafetyIncidentCulprit(id, incidentId, nodeType, ingredientLotId?, supplierId?, sourceFacilityId?, markedBy, markedAt)`, CHECK đúng một khóa ngoại khác null theo `nodeType`, UNIQUE theo (phiếu, loại, đối tượng).
- Ghi trong thao tác ghi kết quả điều tra (`POST /inspections/:iid/result`): thêm `culprits[]` vào body. Service kiểm tra từng đối tượng nằm trong snapshot của phiếu.
- Cho sửa tới khi phiếu `CLOSED`: `PUT /food-safety-incidents/:id/culprits`, cán bộ ATTP.
- Cần đối chiếu với `SupplierFinding` hiện có của `FoodSafetyInspection` (`prisma/schema.prisma:790`) khi viết spec: nếu `SupplierFinding` đã mang nghĩa "nhà cung cấp có lỗi" thì mở rộng nó thay vì thêm bảng mới.
- `flagged` trên cây: nút được đánh dấu và mọi nút cha trên đường dẫn. Với người xem không phải ATTP, `flagged` chỉ trả `true` khi phiếu ở `INSPECTION_COMPLETED` hoặc `CLOSED`.
- Email kết quả: gửi qua email outbox cho BGH của trường và người tạo phiếu khi có kết quả điều tra kèm đánh dấu.

### Quyền xem cây

| Vai trò             | Phạm vi                                      |
| ------------------- | -------------------------------------------- |
| Cán bộ ATTP         | Phiếu gửi tới đơn vị của mình                |
| BGH                 | Phiếu của trường                             |
| Giáo viên chủ nhiệm | Phiếu có lớp mình chủ nhiệm hoặc do mình tạo |
| Phụ huynh           | Phiếu do mình tạo                            |
| Nhà cung cấp        | Không                                        |

### Trường liên đới (D12)

- `GET /food-safety-incidents/:id/related-schools`, chỉ cán bộ ATTP.
- Ba mức, mỗi trường trả mức hẹp nhất khớp được:
  1. `SAME_LOT`: trường khác nhận `DeliveryItem` cùng lô gốc với lô trên cây. Cần xác định trong spec cách nhận biết "cùng lô" giữa các trường, vì `IngredientLot` thuộc từng trường; ứng viên là mã lô của nhà cung cấp hoặc lô sản xuất trên `DeliveryItem`.
  2. `SAME_SOURCE_SAME_DAY`: trường khác nhận hàng từ cùng `sourceFacilityId` trong cùng ngày giao.
  3. `SAME_SUPPLIER_SAME_DAY`: trường khác nhận hàng từ cùng nhà cung cấp trong cùng ngày giao.
- "Ngày" là ngày giao của các `Delivery` dẫn tới lô trên cây.
- Đây là truy vấn liên trường, vượt phạm vi tổ chức thông thường. Repository nhận phạm vi "đơn vị ATTP của phiếu" do service thiết lập; cần quyết trong spec có giới hạn kết quả theo địa bàn của đơn vị ATTP hay toàn hệ thống.

### Cảnh báo trường liên đới (D13)

- `POST /food-safety-incidents/:id/school-alerts`, body `{schoolIds[], message}`, cán bộ ATTP, phiếu từ `AUTHORITY_ACKNOWLEDGED` trở đi.
- Mỗi trường: tạo một `IncidentSchoolAlert` và một email outbox tới các tài khoản BGH đang hoạt động, trong cùng transaction.
- Service chỉ nhận `schoolIds` thuộc kết quả của truy vấn trường liên đới.
- Nội dung email: nguyên liệu, lô, nhà cung cấp, nguồn cung liên quan, mức liên đới, lời nhắn của ATTP. Không có tên trường xảy ra sự cố, mã phiếu chi tiết hay thông tin học sinh.
- Gửi lại được: mỗi lần gửi là một bản ghi mới.
- `IncidentSchoolAlert` là danh sách nghiệp vụ; khi viết spec cần quyết có cấp mã `FP-<XX>-<NNNNN>` theo quy tắc mã nghiệp vụ hay không.

### Kiểm thử

- Unit: dựng cây từ snapshot mẫu, lan truyền `flagged`, ẩn `flagged` theo vai trò và trạng thái, tính số suất.
- Integration: hai trường cùng nhà cung cấp, kiểm tra ba mức liên đới; cảnh báo tạo đúng số bản ghi và email; tenant isolation cho BGH trường khác.

## 7. Giai đoạn 3: Chế tài ba nấc

Spec dự kiến: `specs/source-facility-suspension/`. Phụ thuộc giai đoạn 2 (cần dữ liệu đánh dấu đỏ).

### Schema

- Enum `SupplierEnforcementActionType` thêm `SUSPEND_SOURCE` và `RESTORE_SOURCE` (hoặc dùng `RESTORE` với đích là nguồn cung; quyết trong spec).
- `SupplierEnforcementAction` thêm `sourceFacilityId` nullable, CHECK bắt buộc khác null khi loại là đình chỉ nguồn cung.
- Trạng thái đình chỉ của nguồn cung: thêm loại `SOURCE_SUSPENDED` vào `SupplierRestriction` kèm `sourceFacilityId`, hoặc thêm cột trạng thái trên `SourceFacility`. Khuyến nghị dùng `SupplierRestriction` để có lịch sử và thống nhất với hai loại hiện có.

### Hành vi

| Nấc | Loại             | Ai quyết                           | Hiệu lực                                                                                                                                          |
| --- | ---------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `SUSPEND_SOURCE` | Cán bộ ATTP, hiệu lực ngay         | Chặn chọn nguồn khi nhận yêu cầu cung ứng tuần, chặn lập phiếu giao và nhập lô từ nguồn đó, chặn đưa lô tồn của nguồn đó vào mẻ nấu, ở mọi trường |
| 2   | `PAUSE_INTAKE`   | Cán bộ đề xuất, System Admin duyệt | Như hiện tại                                                                                                                                      |
| 3   | `LOCK_ACCOUNT`   | Cán bộ đề xuất, System Admin duyệt | Như hiện tại                                                                                                                                      |

- Điều kiện chung (D15): đích chế tài phải nằm trong `FoodSafetyIncidentCulprit` của phiếu. Với `PAUSE_INTAKE` và `LOCK_ACCOUNT`, nhà cung cấp phải được đánh dấu trực tiếp.
- Gỡ đình chỉ nguồn cung: cán bộ ATTP của đơn vị đã ra quyết định, hiệu lực ngay.
- Điểm chặn cần thêm kiểm tra: nhận yêu cầu cung ứng tuần (`POST /supply-request-weeks/:id/accept`), lập phiếu giao, nhận hàng tạo `IngredientLot`, tạo mẻ nấu dùng `CookingBatchLot`. Mỗi điểm trả lỗi 409 với thông điệp tiếng Việt nêu nguồn cung đang bị đình chỉ.
- Khi đình chỉ: thông báo cho nhà cung cấp sở hữu nguồn (email), nội dung là quyết định chế tài, không kèm phiếu (D17).
- Cây truy xuất: thêm cờ `suspended` trên nút nhà cung cấp và nguồn cung, phản ánh trạng thái hiện tại.

### Điểm cần quyết trong spec

- Trường đang giữ lô tồn của nguồn bị đình chỉ có tự nhận `IncidentSchoolAlert` hay không. Theo D13, cảnh báo là thao tác do ATTP chủ động; khuyến nghị giao diện đình chỉ gợi ý danh sách trường đang giữ lô để ATTP gửi cảnh báo, không tự gửi.
- Lô tồn bị chặn được xử lý tiếp thế nào (trả hàng, hủy); có thể dùng lại luồng hàng trả của chấm dứt hợp đồng (`contract-termination/apply.ts:393-416`).
- Bữa ăn đã lên kế hoạch dùng lô bị chặn: có tạo `SchoolMealPause` như chấm dứt khẩn cấp hay chỉ báo lỗi khi tạo mẻ nấu.

### Kiểm thử

- Unit: từ chối chế tài lên đích chưa đánh dấu; phân nhánh duyệt theo loại.
- Integration: đình chỉ nguồn → bốn điểm chặn đều từ chối ở hai trường khác nhau; gỡ → hoạt động lại; `PAUSE_INTAKE` không đổi hành vi.

## 8. Giai đoạn 4: Đăng ký và duyệt nguồn cung trong hợp đồng

Spec dự kiến: `specs/contract-source-approval/`. Độc lập với giai đoạn 1-3 về code, nhưng nên triển khai sau cùng vì ảnh hưởng vận hành lớn.

### Schema

- Bảng mới `SupplierContractItemSource(id, contractItemId, sourceFacilityId, approvedBy, approvedAt, origin)`, UNIQUE (contractItemId, sourceFacilityId). `origin` là `CONTRACT_CREATION`, `SCHOOL_ADDED` hoặc `SUPPLIER_REQUEST`.
- Bảng mới `ContractSourceRequest(id, code, contractItemId, sourceFacilityId, status, requestedBy, requestedAt, decidedBy?, decidedAt?, decisionNote?)`, trạng thái `PENDING | APPROVED | REJECTED | CANCELLED`.
  - Là danh sách nghiệp vụ nên có cột `code` dạng `FP-<XX>-<NNNNN>`; chữ viết tắt đăng ký trong `src/utils/business-code.ts` và ghi trong spec.
  - Chỉ số duy nhất có điều kiện: một yêu cầu `PENDING` cho mỗi (contractItemId, sourceFacilityId).

### API

| Endpoint                                                         | Ai                   | Mô tả                                                                                          |
| ---------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------- |
| Sửa tạo/sửa hợp đồng                                             | Trường               | Mỗi dòng nguyên liệu nhận `sourceFacilityIds[]`, chọn từ nguồn đang hoạt động của nhà cung cấp |
| `POST /supplier-contracts/:id/items/:itemId/sources`             | BGH                  | Tự thêm nguồn vào hợp đồng                                                                     |
| `DELETE /supplier-contracts/:id/items/:itemId/sources/:sourceId` | BGH                  | Gỡ nguồn khỏi danh sách (quyết trong spec có cho phép hay không)                               |
| `POST /contract-source-requests`                                 | Nhà cung cấp         | Gửi yêu cầu thêm nguồn cho một dòng hợp đồng                                                   |
| `GET /contract-source-requests`                                  | Trường, nhà cung cấp | Danh sách theo phạm vi tổ chức                                                                 |
| `POST /contract-source-requests/:id/approve` và `/reject`        | BGH                  | Duyệt tạo `SupplierContractItemSource` trong cùng transaction                                  |

### Ràng buộc cung ứng (D20, D21)

- Khi nhận yêu cầu cung ứng tuần: mỗi nguồn trong `sources[]` phải thuộc `SupplierContractItemSource` của hợp đồng đang hiệu lực giữa hai bên cho nguyên liệu đó, và không bị đình chỉ.
- Khi lập phiếu giao: cùng kiểm tra cho `DeliveryItem.sourceFacilityId`.
- Danh sách trống: từ chối với thông điệp "Hợp đồng chưa đăng ký nguồn cung cho nguyên liệu này".
- API hợp đồng và API tùy chọn đơn hàng trả cờ `missingApprovedSources` để hai bên thấy cảnh báo.

### Triển khai (D21)

- Không nạp dữ liệu tự động. Ngay sau khi triển khai, mọi hợp đồng đang hiệu lực đều có danh sách trống và bị chặn cung ứng.
- Cần làm trước ngày bật ràng buộc:
  1. Phát hành API đăng ký và duyệt trước, chưa bật kiểm tra chặn.
  2. Thông báo cho trường và nhà cung cấp, cho thời gian đăng ký và duyệt.
  3. Bật kiểm tra chặn ở bản phát hành sau, hoặc bằng cờ cấu hình.
- Yêu cầu cung ứng tuần và phiếu giao đã tạo trước ngày bật: quyết trong spec là cho hoàn tất hay áp ràng buộc ngay.
- Dữ liệu seed và test tích hợp hiện có (`supplier-orders`, `lifecycle`) phải bổ sung nguồn đã duyệt, nếu không sẽ hỏng hàng loạt.

### Kiểm thử

- Unit: validation, chuyển trạng thái yêu cầu, từ chối nguồn không thuộc nhà cung cấp.
- Integration: danh sách trống bị chặn; duyệt xong thì cung ứng được; duyệt ở trường A không có hiệu lực ở trường B; nguồn đã duyệt nhưng bị đình chỉ vẫn bị chặn.

## 9. Thứ tự và phụ thuộc

```
Giai đoạn 1 (tiếp nhận) ──► Giai đoạn 2 (cây, cảnh báo) ──► Giai đoạn 3 (chế tài)
Giai đoạn 4 (nguồn cung trong hợp đồng): độc lập, triển khai sau cùng
```

Giai đoạn 3 và 4 cùng thêm kiểm tra vào điểm nhận yêu cầu cung ứng tuần và lập phiếu giao. Nên gom hai kiểm tra vào một hàm dùng chung "nguồn cung có được phép dùng cho trường này không" ở giai đoạn nào làm trước, giai đoạn sau mở rộng.

## 10. Việc chung cho mọi giai đoạn

- Mỗi giai đoạn: spec, plan, tasks trong cùng PR; `npm run spec:check`; `npm run validate`.
- Migration mới cho mỗi thay đổi cấu trúc, không sửa migration đã áp dụng; CHECK viết trong SQL migration.
- Test mới không cần hạ tầng phải thêm vào script `test:unit` trong `package.json`.
- Cập nhật `src/modules/README.md` và `docs/AUTHORIZATION.md` khi thêm, bỏ endpoint hoặc quyền.
- Quyền mới (xem trường liên đới, cảnh báo, đình chỉ nguồn, duyệt nguồn hợp đồng) cần thêm vào `src/constants/permission-catalog.ts` và chạy `auth:bootstrap`; trên Azure dev đây là thao tác vận hành cần ủy quyền riêng.
- Thay đổi API ở giai đoạn 1 (bỏ multipart ở forward, bỏ endpoint allocations, body tạo phiếu) là thay đổi phá vỡ với frontend; cần phối hợp phát hành.

## 11. Điểm mở cần chốt khi viết spec

1. Quy tắc chọn lớp của phụ huynh và giáo viên khi phiếu có nhiều lớp (giai đoạn 1).
2. Cách nhận biết "cùng lô" giữa các trường (giai đoạn 2).
3. Phạm vi địa bàn của truy vấn trường liên đới (giai đoạn 2).
4. Dùng `SupplierFinding` hay bảng đánh dấu mới (giai đoạn 2).
5. Xử lý lô tồn và bữa ăn đã lên kế hoạch khi nguồn bị đình chỉ (giai đoạn 3).
6. Có cho BGH gỡ nguồn khỏi hợp đồng, và xử lý đơn dở dang khi bật ràng buộc (giai đoạn 4).
7. Chữ viết tắt mã nghiệp vụ cho yêu cầu đăng ký nguồn và, nếu áp dụng, cảnh báo trường (giai đoạn 2, 4).

---

# v2.1: Xác nhận mẫu lưu, lỗi bếp, truy xuất theo kết quả, thông báo nhà cung cấp

> **Đã thay đổi ngày 2026-12-22** bởi [specs/update-tree-map](../specs/update-tree-map/spec.md): bỏ hướng ngộ độc do bếp (E6, E12 và phần lỗi bếp trong E7, E14, E18); bỏ phần truy xuất riêng (E16–E19); nhà cung cấp và nguồn cung chỉ hiện dưới lô nguyên nhân sau khi có kết quả, áp dụng cho cả ATTP (E10, E14); trường liên đới chỉ tính từ lô nguyên nhân và chỉ có sau kết quả (E15); chế tài mới chỉ nhận ở `INSPECTION_COMPLETED`. Khi mâu thuẫn, spec đó được ưu tiên.

> **Đã thay đổi ngày 2026-12-23** bởi [specs/incident-trace-after-publish](../specs/incident-trace-after-publish/spec.md): cây truy xuất tách thành hai cây gốc mẫu lưu (lớp liên đới; nguyên liệu, nhà cung cấp, nguồn cung của lô vi phạm); BGH, GVCN và phụ huynh chỉ xem được sau khi có kết quả (thay D9 và mục "Cây truy xuất" bên dưới).

Ngày lập: 2026-12-15. Trạng thái: kế hoạch, chưa có spec và chưa sửa code.

Các mục 1-11 ở trên mô tả v2, đã triển khai ở commit `2d9299d` (spec `specs/food-safety-incident-v2/`) và được giữ nguyên làm lịch sử. Phần này bổ sung trên nền v2. Nơi nào khác với v2 thì phần này thay thế, cụ thể là D10, D15 (một phần), D17 (một phần) và cách tô đỏ trên cây.

## 12. Hiện trạng v2 liên quan

| Chủ đề                   | Hiện trạng                                                                                                                                         | Vị trí                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Mẫu lưu                  | `RetainedFoodSample`, duy nhất theo (mẻ nấu, món); trạng thái `STORED` hoặc `DISPOSED`; mẻ nấu cũ hoặc thủ công có thể không có mẫu                | `prisma/schema.prisma:1580`                                        |
| Nguyên liệu của mẫu      | Các dòng `CookingBatchLot` của (mẻ nấu, món), khóa chính (mẻ nấu, món, lô)                                                                         | `prisma/schema.prisma`, model `CookingBatchLot`                    |
| Mẫu trong snapshot       | `TracePayloadV1DTO.retainedSamples[]` gồm `cookingBatchId`, `dishId`, `status`; snapshot đã ghi lý do `COOKING_BATCH_DISH_WITHOUT_RETAINED_SAMPLE` | `food-safety-incident.response.dto.ts:270`, `service.ts:381`       |
| Form ghi kết quả         | Multipart: `resultSummary`, `files` (1-5), `atFaultSupplierIds` (chọn tay), `culprits[]` (đánh dấu tay lô, nhà cung cấp, nguồn cung)               | `food-safety-inspection.validation.ts:90-133`                      |
| Đánh dấu nguyên nhân     | Bảng `FoodSafetyIncidentCulprit` theo đối tượng; sửa qua `PUT /:id/culprits`                                                                       | `prisma/schema.prisma:704`, `food-safety-incident.routes.ts:56`    |
| Tô đỏ trên cây           | Theo đối tượng: tập `flaggedLots`, `flaggedSuppliers`, `flaggedSources`; nút cha đỏ nếu có con đỏ                                                  | `food-safety-incident.service.ts:553-780`                          |
| Điều kiện chế tài        | Đình chỉ nguồn cần dòng `SOURCE_FACILITY` trong culprit; tạm dừng nhận đơn và khóa tài khoản cần dòng `SUPPLIER`                                   | `supplier-enforcement.service.ts:592, 758`                         |
| Email cho nhà cung cấp   | Chỉ khi đình chỉ hoặc gỡ đình chỉ nguồn cung, gửi quản trị nhà cung cấp đang `ACTIVE`                                                              | `supplier-enforcement.service.ts:441-478`, `repository.ts:265-287` |
| Nấc 2, 3                 | Không gửi email nào cho nhà cung cấp khi áp dụng hoặc gỡ                                                                                           | `supplier-enforcement.service.ts` (`finish`, `restore`)            |
| Nhà cung cấp xem chế tài | Không được, `listScopes["supplier-enforcement"]` trả 403 cho tổ chức SUPPLIER                                                                      | `src/utils/resource-access.ts:565-586`                             |
| Email kết quả kiểm tra   | Chỉ gửi BGH và người báo                                                                                                                           | `food-safety-inspection.repository.ts:~309-345`                    |

## 13. Quyết định đã thống nhất (v2.1)

| #   | Quyết định                                                                                                                                                                                                                                                                                                                           | Thay thế                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| E1  | Nguyên nhân được xác định bằng cách xác nhận mẫu lưu. Phạm vi là mọi "món trong mẻ nấu" của những mẻ nấu đã phục vụ các lớp trong phiếu, gộp qua mọi bữa đã chọn.                                                                                                                                                                    | D10                                  |
| E2  | Mỗi món trong mẻ nấu chỉ có hai trạng thái: "Không có vấn đề" và "Có vấn đề". Mẫu đã hủy vẫn phải chọn một trong hai. Phải xác nhận đủ mọi mục mới gửi được kết quả.                                                                                                                                                                 |                                      |
| E3  | Món không có mẫu lưu vẫn nằm trong danh sách xác nhận, có nhãn "Không có mẫu lưu"; ATTP vẫn chọn một trong hai trạng thái.                                                                                                                                                                                                           |                                      |
| E4  | Chọn "Có vấn đề" thì mở ra một dropdown chọn nhiều nguyên liệu (bắt buộc ít nhất một) và một ô mô tả (bắt buộc, 10-2000 ký tự). Mỗi mục trong dropdown là "Tên nguyên liệu - mã lô", gồm các lô của món đó trong mẻ nấu đó; một nguyên liệu dùng nhiều lô thì mỗi lô một mục. Không có nút chọn tất cả, không hiện tên nhà cung cấp. |                                      |
| E5  | Chọn "Không có vấn đề" thì không mở gì thêm, không có mô tả.                                                                                                                                                                                                                                                                         |                                      |
| E6  | "Lỗi do chế biến hoặc bảo quản tại bếp" là mục riêng theo từng bữa, đặt dưới danh sách mẫu của bữa đó, ngang hàng với phần xác nhận mẫu. Chọn thì mở ô mô tả bắt buộc 10-2000 ký tự. Khi có lỗi bếp, vẫn phải xác nhận đủ mọi mẫu của bữa.                                                                                           |                                      |
| E7  | Kết luận theo từng bữa: "Bữa ăn có vấn đề" nếu có ít nhất một mục "Có vấn đề" hoặc có lỗi bếp; ngược lại là "Bữa ăn không có vấn đề".                                                                                                                                                                                                |                                      |
| E8  | Bỏ chọn tay nhà cung cấp vi phạm (`atFaultSupplierIds`) và đánh dấu tay (`culprits[]`, `PUT /:id/culprits`). Nhà cung cấp và nguồn cung vi phạm được suy ra từ các lô đã chọn; hệ thống tự ghi finding `AT_FAULT` để luồng chế tài cũ chạy như trước. File biên bản và tóm tắt kết luận vẫn bắt buộc.                                | D10, `simplified-inspection-result`  |
| E9  | Chỉ ra chế tài lên nhà cung cấp hoặc nguồn cung của các lô bị chọn. Lỗi bếp không sinh finding nên không dẫn tới chế tài.                                                                                                                                                                                                            | D15                                  |
| E10 | Cây: lớp → bữa → món → mẻ nấu → mẫu lưu → lô nguyên liệu → nhà cung cấp → nguồn cung. Món không có mẫu thì nút mẫu xám, nhãn "Không có mẫu lưu", các lô treo dưới nó. Nút mẫu có nhãn chữ trạng thái; chỉ nhánh "Có vấn đề" đỏ.                                                                                                      | D9                                   |
| E11 | Tô đỏ theo đường đi, không theo đối tượng. Lô dùng ở mẫu A (không có vấn đề) và mẫu B (có vấn đề, có chọn lô đó) thì chỉ nhánh dưới mẫu B đỏ.                                                                                                                                                                                        | quy tắc tô đồng bộ theo `id` ở mục 6 |
| E12 | Lỗi bếp tô đỏ nút bữa và nút lớp phía trên, hiện mô tả ở nút bữa. Món, mẻ nấu, lô, nhà cung cấp chỉ đỏ khi có mẫu tương ứng có vấn đề.                                                                                                                                                                                               |                                      |
| E13 | ATTP xác nhận ngay trong form ghi kết quả, sửa được tới khi đóng phiếu. Mỗi lần sửa ghi người và thời điểm. Kết luận của bữa đổi thì gửi lại email cho BGH và người tạo phiếu.                                                                                                                                                       |                                      |
| E14 | Sau khi có kết quả, BGH, giáo viên, phụ huynh thấy trạng thái từng mẫu, nguyên liệu bị chọn, mô tả vấn đề và lỗi bếp. Trước khi có kết quả họ thấy nút mẫu nhưng không có trạng thái.                                                                                                                                                | giữ D11                              |
| E15 | Trường liên đới vẫn tính trên toàn cây. Sau khi có kết quả, mục liên quan tới lô bị chọn được đánh dấu và xếp lên đầu.                                                                                                                                                                                                               | bổ sung D12                          |
| E16 | Phần truy xuất ở trang chi tiết là phần riêng, khác cây. Trước khi có kết quả: hiện thực phẩm của các món và lô trong phạm vi E1. Sau khi có kết quả: chỉ hiện nguyên liệu bị chọn có vấn đề. Cây vẫn hiện toàn bộ.                                                                                                                  |                                      |
| E17 | Mỗi dòng truy xuất sau kết quả: tên nguyên liệu, mã lô, món và mẻ nấu đã dùng, phiếu giao, nhà cung cấp, nguồn cung.                                                                                                                                                                                                                 |                                      |
| E18 | Bữa "không có vấn đề" chỉ hiện dòng "Bữa ăn không có vấn đề". Bữa chỉ có lỗi bếp chỉ hiện dòng "Bữa ăn có vấn đề do chế biến hoặc bảo quản tại bếp" kèm mô tả, không có truy xuất. Bữa có cả hai thì hiện dòng lỗi bếp cộng danh sách nguyên liệu có vấn đề.                                                                         |                                      |
| E19 | Quy tắc lọc phần truy xuất áp dụng giống nhau cho ATTP, BGH, giáo viên, phụ huynh.                                                                                                                                                                                                                                                   |                                      |
| E20 | Cây có nút xem toàn màn hình: phóng to, thu nhỏ, kéo, thu gọn và mở rộng nhánh, thoát bằng nút hoặc Esc. Chỉ làm ở frontend.                                                                                                                                                                                                         |                                      |
| E21 | Email cho quản trị nhà cung cấp khi tạm dừng nhận đơn hoặc khóa tài khoản được áp dụng sau khi System Admin duyệt, và khi gỡ. Nội dung: loại quyết định, thời điểm hiệu lực, lý do, những thao tác bị chặn. Không có mã phiếu, tên trường.                                                                                           | bổ sung D17                          |
| E22 | Khi có kết quả, nhà cung cấp có ít nhất một lô bị chọn nhận email "Kết quả kiểm tra ATTP". Mỗi lô gồm tên nguyên liệu, mã lô, ngày giao, tên trường nhận lô, mô tả vấn đề của mẫu. Không có mã phiếu, số học sinh, triệu chứng. Nhà cung cấp không có lô bị chọn không nhận gì; bữa chỉ có lỗi bếp không báo nhà cung cấp nào.       | nới D17                              |
| E23 | Tài khoản nhà cung cấp có trang chỉ đọc liệt kê quyết định chế tài và hạn chế đang hiệu lực của chính họ: loại, đối tượng (nhà cung cấp hoặc cơ sở nguồn cung), lý do, thời điểm hiệu lực, trạng thái. Không lộ mã phiếu sự cố.                                                                                                      |                                      |

## 14. Giai đoạn 5: Xác nhận mẫu lưu và kết quả theo bữa

Spec dự kiến: `specs/incident-sample-assessment/`. Nhánh: `feat/incident-sample-assessment`. Gồm E1-E20 và E22.

### Schema

- Enum mới `FoodSafetySampleAssessmentStatus`: `NO_ISSUE`, `HAS_ISSUE`.
- Bảng mới `FoodSafetyIncidentSampleAssessment`:
  - Cột: `id`, `incidentId`, `cookingBatchId`, `dishId`, `retainedFoodSampleId?`, `status`, `description?`, `assessedByUserId`, `assessedAt`, `inspectionId`.
  - UNIQUE (`incidentId`, `cookingBatchId`, `dishId`).
  - FK kép (`cookingBatchId`, `dishId`) tới `cooking_batch_dishes`.
  - CHECK: `HAS_ISSUE` thì `description` khác null; `NO_ISSUE` thì `description` null.
- Bảng mới `FoodSafetyIncidentSampleAssessmentLot(assessmentId, cookingBatchId, dishId, ingredientLotId)`:
  - Khóa chính (`assessmentId`, `ingredientLotId`).
  - FK kép (`cookingBatchId`, `dishId`, `ingredientLotId`) tới khóa chính của `cooking_batch_lots`, để database bảo đảm lô thuộc đúng món trong mẻ nấu đó.
  - Việc `cookingBatchId`, `dishId` trùng với dòng cha do service kiểm tra (hoặc thêm FK kép tới `(id, cooking_batch_id, dish_id)` của bảng cha với một UNIQUE phụ; quyết trong spec).
- Bảng mới `FoodSafetyIncidentMealAssessment` cho lỗi bếp theo bữa:
  - Cột: `incidentId`, `mealDate`, `schoolMealId`, `kitchenFault` (boolean), `kitchenFaultDescription?`, `assessedByUserId`, `assessedAt`.
  - Khóa chính (`incidentId`, `mealDate`, `schoolMealId`). "Bữa" là cặp (ngày, bữa của trường) như ở `DailyMealPortion`.
  - CHECK: `kitchenFault = true` thì mô tả khác null, ngược lại null.
- Kết luận theo bữa (E7) không lưu, tính khi đọc.
- Giữ bảng `FoodSafetyIncidentCulprit`. Từ v2.1 chỉ hệ thống ghi vào đó: mỗi lần lưu xác nhận, xóa và ghi lại các dòng `INGREDIENT_LOT`, `SUPPLIER`, `SOURCE_FACILITY` suy từ các lô bị chọn. Nhờ vậy điều kiện chế tài ở `supplier-enforcement.service.ts:592, 758` chạy không cần sửa.

### API

| Thay đổi                                                        | Chi tiết                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mới: `GET /food-safety-incidents/:id/sample-assessment-options` | Cán bộ ATTP. Dựng từ snapshot mới nhất: theo từng bữa → từng món trong mẻ nấu, kèm thông tin mẫu (có hay không, `STORED` hay `DISPOSED`) và danh sách lô (`ingredientLotId`, tên nguyên liệu, mã lô). Kèm xác nhận hiện có nếu đã ghi.                                                                                                      |
| Sửa: `POST /:id/inspections/:inspectionId/result`               | Multipart. Bỏ `atFaultSupplierIds` và `culprits` (gửi lên thì 400). Thêm `sampleAssessments` (chuỗi JSON mảng `{cookingBatchId, dishId, status, ingredientLotIds?, description?}`) và `mealAssessments` (chuỗi JSON mảng `{mealDate, schoolMealId, kitchenFaultDescription?}`; có mô tả nghĩa là có lỗi bếp). Giữ `resultSummary`, `files`. |
| Mới: `PUT /food-safety-incidents/:id/sample-assessments`        | Cán bộ ATTP đơn vị nhận, khi phiếu `INSPECTION_COMPLETED` (chưa `CLOSED`). Body JSON gồm `sampleAssessments`, `mealAssessments`, thay toàn bộ tập xác nhận.                                                                                                                                                                                 |
| Xóa: `PUT /food-safety-incidents/:id/culprits`                  | Thay bằng endpoint trên.                                                                                                                                                                                                                                                                                                                    |
| Sửa: `GET /:id/trace-tree`                                      | Thêm nút `RETAINED_SAMPLE`; tô đỏ theo đường đi; lỗi bếp trên nút `MEAL` (chi tiết ở dưới).                                                                                                                                                                                                                                                 |
| Mới: `GET /:id/food-trace`                                      | Phần truy xuất ở trang chi tiết (E16-E19). Cùng quyền xem với `trace-tree`.                                                                                                                                                                                                                                                                 |
| Sửa: `GET /:id/related-schools`                                 | Thêm `linkedToIssue` cho từng trường và sắp xếp mục liên quan lên đầu (E15).                                                                                                                                                                                                                                                                |

### Kiểm tra khi lưu xác nhận (service)

- Tập (`cookingBatchId`, `dishId`) gửi lên phải bằng đúng tập trong phạm vi E1 tính từ snapshot: thiếu hay thừa đều trả 400, kèm đường dẫn trường.
- Mục `HAS_ISSUE`: `ingredientLotIds` có ít nhất một phần tử, không trùng, đều thuộc `CookingBatchLot` của món trong mẻ nấu đó; mô tả 10-2000 ký tự.
- Mục `NO_ISSUE`: không được có `ingredientLotIds` hay `description` (400).
- Tập (`mealDate`, `schoolMealId`) trong `mealAssessments` phải là tập con các bữa của phiếu; bữa không có trong mảng nghĩa là không có lỗi bếp. Mô tả 10-2000 ký tự.
- Trong cùng transaction:
  - Ghi ba bảng xác nhận.
  - Ghi lại các dòng `FoodSafetyIncidentCulprit` suy ra.
  - Ghi lại finding `AT_FAULT` của đợt kiểm tra cho các nhà cung cấp suy ra.
  - Xếp hàng email kết quả.
- Khi sửa (E13), so kết luận từng bữa trước và sau. Bữa nào đổi kết luận thì gửi lại email cho BGH và người tạo phiếu.

### Cây truy xuất

- Thêm `TraceTreeNodeTypeDTO` giá trị `RETAINED_SAMPLE`, nằm giữa `COOKING_BATCH` và `INGREDIENT_LOT`. Mỗi (mẻ nấu, món) có đúng một nút mẫu.
- Nút mẫu có thêm:
  - `hasRetainedSample`, `retainedSampleStatus` (`STORED`/`DISPOSED`).
  - `assessmentStatus` (`NO_ISSUE`/`HAS_ISSUE`/null) và `assessmentDescription`.
  - Trường xác nhận chỉ trả cho người không phải ATTP khi phiếu đã có kết quả (E14).
- Nút `MEAL` có thêm `kitchenFault` và `kitchenFaultDescription`, cùng quy tắc hiển thị.
- Tô đỏ theo đường đi (E11), thay cho các tập theo đối tượng ở `service.ts:562-571`:
  - Nút lô đỏ khi cặp (assessment `HAS_ISSUE` của nút mẫu cha, `ingredientLotId`) có trong bảng lô bị chọn.
  - Nút nhà cung cấp và nguồn cung dưới lô đó đỏ theo.
  - Nút mẫu đỏ khi `HAS_ISSUE`.
  - Nút mẻ nấu, món, bữa, lớp đỏ nếu có con đỏ. Nút bữa còn đỏ khi có lỗi bếp (E12).
- Phiếu cũ chưa có dòng xác nhận nào thì giữ cách tô theo đối tượng từ `FoodSafetyIncidentCulprit` hiện có, để không mất đánh dấu đã ghi trước v2.1.

### Phần truy xuất ở trang chi tiết (`GET /:id/food-trace`)

```
{
  hasResult: boolean,
  meals: [{
    mealDate, schoolMealId, mealName,
    conclusion: "HAS_ISSUE" | "NO_ISSUE" | null,   // null khi chưa có kết quả
    kitchenFault: { description } | null,
    items: [{
      ingredientName, lotCode, dishName, cookingBatchCode,
      delivery: { code, deliveredAt } | null,
      supplier: { id, name },
      sourceFacility: { id, name, facilityCode } | null
    }]
  }]
}
```

- Chưa có kết quả: `items` gồm mọi lô của các món trong mẻ nấu thuộc phạm vi E1.
- Có kết quả, bữa `NO_ISSUE`: `items = []`; frontend hiện "Bữa ăn không có vấn đề".
- Có kết quả, bữa `HAS_ISSUE`: `items` chỉ gồm các lô bị chọn ở mục `HAS_ISSUE`, gộp trùng theo (lô, món, mẻ nấu); kèm `kitchenFault` nếu có.
- Dữ liệu lấy từ snapshot, không truy vấn dữ liệu sống.

### Email kết quả cho nhà cung cấp (E22)

- Lấy người nhận bằng `findSupplierAdminRecipients` (quản trị nhà cung cấp đang `ACTIVE`).
- Gom theo nhà cung cấp, mỗi nhà cung cấp một email liệt kê các lô của họ bị chọn: tên nguyên liệu, mã lô, ngày giao, tên trường nhận lô, mô tả vấn đề của mẫu.
- Không có mã phiếu, số học sinh, mô tả triệu chứng, tên người báo.
- Khóa chống trùng ở outbox: `inspection-result-supplier/<inspectionId>/<supplierId>/<hash email>/<số lần lưu>`.

### Frontend (repo riêng)

- Form ghi kết quả nhóm theo bữa. Mỗi bữa có danh sách món trong mẻ nấu, mỗi mục có nhãn mẫu ("Đã lưu", "Đã hủy", "Không có mẫu lưu") và hai lựa chọn "Không có vấn đề" / "Có vấn đề".
- Chọn "Có vấn đề" thì mở dropdown chọn nhiều "Tên nguyên liệu - mã lô" và ô mô tả.
- Dưới mỗi bữa có mục "Lỗi do chế biến hoặc bảo quản tại bếp"; chọn thì mở ô mô tả.
- Bỏ ô chọn nhà cung cấp vi phạm và phần đánh dấu nguyên nhân cũ.
- Cây: nút mẫu, cách tô đỏ mới, nút toàn màn hình (E20).
- Trang chi tiết: phần truy xuất dùng `food-trace` (E16-E19).

### Kiểm thử

- Unit:
  - Validation `sampleAssessments` và `mealAssessments` (thiếu, thừa, trùng, lô không thuộc món trong mẻ nấu, mô tả sai độ dài, `NO_ISSUE` có kèm lô).
  - Tính kết luận theo bữa.
  - Tô đỏ theo đường đi: lô dùng ở hai mẫu với hai trạng thái khác nhau.
  - Lỗi bếp chỉ tô bữa và lớp.
  - Lọc `food-trace` theo ba trường hợp của E18.
  - Ẩn trạng thái xác nhận với người báo trước khi có kết quả.
- Integration (`test:local:lifecycle`):
  - Ghi kết quả có xác nhận, kiểm tra culprit và finding `AT_FAULT` được suy ra.
  - Đình chỉ nguồn cung thành công với nguồn của lô bị chọn; bị từ chối với nguồn không bị chọn.
  - Sửa xác nhận làm đổi kết luận thì có email gửi lại.
  - Email cho nhà cung cấp chỉ tới nhà cung cấp có lô bị chọn.
- Migration test cho ba bảng mới và các CHECK.

### Điểm mở cần chốt khi viết spec

1. Sửa xác nhận làm một lô thôi bị chọn trong khi nhà cung cấp hoặc nguồn cung của lô đó đang có chế tài từ chính phiếu này. Khuyến nghị: trả 409 và yêu cầu gỡ chế tài trước.
2. Gửi email cho nhà cung cấp khi sửa xác nhận. Khuyến nghị: gửi cho nhà cung cấp có tập lô bị chọn thay đổi; nhà cung cấp không còn lô nào bị chọn thì nhận email báo kết quả đã được điều chỉnh.
3. Phiếu cũ có nhiều đợt kiểm tra: xác nhận gắn với phiếu, cột `inspectionId` ghi đợt đã tạo ra lần ghi đầu tiên; finding suy ra ghi vào đợt `COMPLETED` mới nhất.
4. `overallConclusion` của đợt kiểm tra vẫn để null hay suy ra từ kết luận các bữa.
5. Có cần cấp mã nghiệp vụ cho xác nhận mẫu không. Khuyến nghị: không, vì đây là chi tiết của phiếu chứ không phải danh sách nghiệp vụ độc lập.

## 15. Giai đoạn 6: Thông báo chế tài cho nhà cung cấp

Spec dự kiến: `specs/supplier-enforcement-notifications/`. Nhánh: `feat/supplier-enforcement-notifications`. Gồm E21 và E23. Độc lập với giai đoạn 5 về code.

### Email nấc 2 và 3 (E21)

- Thêm `renderSupplierEnforcementEmail` cạnh `renderSourceEnforcementEmail` (`supplier-enforcement.service.ts:186`), cho `PAUSE_INTAKE`, `LOCK_ACCOUNT`, `RESTORE`.
- Xếp hàng email trong cùng transaction với lúc áp dụng thành công, trong luồng approve và retry (`finish`), và khi gỡ (`restore`). Không gửi khi bị từ chối hay áp dụng thất bại.
- Khi khóa tài khoản phải lấy danh sách người nhận trước khi khóa, vì `findSupplierAdminRecipients` chỉ lấy tài khoản `ACTIVE` (`supplier-enforcement.repository.ts:265-287`). Email gửi tới địa chỉ nên vẫn tới được dù tài khoản đã bị khóa.
- Nội dung theo loại:
  - Tạm dừng nhận đơn: chặn lập và nhận đơn mới.
  - Khóa tài khoản: mọi tài khoản của nhà cung cấp bị khóa và đăng xuất.
  - Gỡ: hoạt động trở lại.
  - Đều có lý do, thời điểm hiệu lực; không có mã phiếu, tên trường.
- Khóa chống trùng: `supplier-enforcement/<actionId>/<hash email>`.

### Trang chế tài cho nhà cung cấp (E23)

- Quyền mới `supplier_enforcement.view_own`, cấp cho `INGREDIENT_SUPPLIER_ADMIN` và `INGREDIENT_SUPPLIER_STAFF` trong `src/constants/permission-catalog.ts`.
- Endpoint mới `GET /supplier-enforcement-actions/mine`, chỉ cho tổ chức SUPPLIER, phạm vi `supplierId` lấy từ principal.
- Trả các quyết định đã áp dụng (`APPLIED`) và hạn chế đang hiệu lực của nhà cung cấp, qua một Response DTO riêng chỉ gồm loại, đối tượng (nhà cung cấp hoặc cơ sở nguồn cung, có tên), lý do, thời điểm hiệu lực, thời điểm gỡ, trạng thái.
- Không trả `incidentId`, mã phiếu, `evidenceInspectionId`, người đề nghị hay người duyệt.
- Danh sách có phân trang như các list endpoint khác, kèm bộ lọc "đang hiệu lực" và "đã gỡ".
- Cập nhật `docs/AUTHORIZATION.md`, `src/modules/README.md`.
- Sau khi merge cần chạy `npm run auth:bootstrap -- --permission-code=supplier_enforcement.view_own` (local). Trên Azure dev phải có ủy quyền vận hành riêng.

### Kiểm thử

- Unit:
  - Nội dung email ba loại, không chứa mã phiếu và tên trường.
  - DTO của trang nhà cung cấp không có trường cấm.
  - 403 cho tổ chức không phải SUPPLIER.
- Integration:
  - Duyệt khóa tài khoản thì có email tới quản trị dù tài khoản đã bị khóa.
  - Từ chối thì không có email.
  - Nhà cung cấp A không thấy chế tài của nhà cung cấp B.

## 16. Thứ tự

```
Giai đoạn 5 (xác nhận mẫu lưu) ──► frontend form kết quả, cây, phần truy xuất
Giai đoạn 6 (thông báo chế tài): độc lập, làm song song được
```

Cả hai giai đoạn thay đổi API theo kiểu phá vỡ với frontend: bỏ `atFaultSupplierIds`, `culprits`, `PUT /:id/culprits`, và thêm nút `RETAINED_SAMPLE` vào cây. Cần phát hành cùng frontend.
