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
