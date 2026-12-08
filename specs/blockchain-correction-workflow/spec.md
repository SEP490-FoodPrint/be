# Feature Specification: Điều chỉnh dữ liệu đã niêm phong blockchain có Ban Giám hiệu duyệt (BC-04)

**Feature Branch**: `feat/blockchain-correction-workflow`

**Created**: 2026-12-08

**Status**: Đã chốt (08/12/2026), đợt 1: kiểm nhận và mẻ nấu

**Input**: Lộ trình blockchain BC-04 "Versioning & Correction Workflow". Câu hỏi của chủ dự án: nhân viên nội bộ sửa dữ liệu đã lên blockchain thì Ban Giám hiệu có duyệt lại không, và hệ thống có lưu một mã hash mới thay vì ghi đè mã cũ không.

## Bối cảnh

`specs/sealed-record-lock` khoá mọi bản ghi từ mốc nghiệp vụ tạo bằng chứng. Mọi API ghi lên bản ghi đã khoá trả 409 "Dữ liệu đã niêm phong, không thể sửa." Spec đó ghi rõ: "Chức năng bản đính chính … để spec sau nếu nhóm thấy cần". Spec này là spec sau đó.

Hiện trạng tại `dev` `81d4d3c`:

- **Nhập sai sau khi niêm phong thì không có đường sửa hợp lệ.**
  - Các đường thay thế đang có chỉ hợp với một số trường hợp: từ chối phiếu rồi NCC giao phiếu thay thế (`replaces_delivery_id`); huỷ suất trước khi phát; huỷ mẫu lưu.
  - Cân nhầm 6 kg thành 8 kg ở kiểm nhận, hay ghi sai lượng gạo của mẻ nấu, thì không sửa được.
  - Cách duy nhất còn lại là sửa thẳng DB. Khi đó kiểm chứng báo "Dữ liệu không khớp Blockchain", đúng như thiết kế, nhưng hệ thống không phân biệt được sửa sai có duyệt với sửa trái phép.
- **Nền phiên bản đã có:**
  - Bảng `blockchain_proofs` có `version`, `previous_proof_id` và `change_reason`.
  - Contract `FoodPrintHashRegistry` chỉ cho ghi mỗi `recordId` một lần, nên phiên bản mới luôn là ô mới trên chain và hash cũ không bao giờ bị ghi đè.
  - BC-02 (`specs/blockchain-hash-include`): liên kết ghim đúng dòng bằng chứng của phiên bản nguồn.
  - BC-03 (`specs/blockchain-verification`): đã có `supersededBy` và `corrections`, và "có phiên bản điều chỉnh không hạ trạng thái chuỗi". Hai phần này chưa từng chạy với dữ liệu thật, vì chưa có luồng nào tạo phiên bản điều chỉnh.
- **Ràng buộc DB đang chặn:** `chk_blockchain_proofs_event` (migration `20261122000100_unified_blockchain_proofs`) buộc `DELIVERY_INSPECTION`, `COOKING_BATCH` và `MEAL_DISTRIBUTION` chỉ có `version = 1`.
- **Kiểm chứng phiên bản cũ:** `dataVerificationOf` hiện dựng lại **mọi** bằng chứng từ dữ liệu sống. Sau một lần điều chỉnh hợp lệ, bằng chứng v1 sẽ bị báo `MISMATCH` sai.

## Clarifications

### Đã chốt sẵn trong spec này (theo nguyên tắc của các spec BC trước, nhóm có thể đổi)

- **Không ghi đè, không xoá.**
  - Điều chỉnh tạo một bằng chứng mới, phiên bản `n+1`, trỏ `previous_proof_id` về bản `n` và có hash riêng.
  - Bằng chứng cũ, snapshot cũ và giao dịch cũ trên chain giữ nguyên.
- **Bảng nghiệp vụ mang giá trị mới, giá trị cũ nằm ở snapshot.**
  - Sau khi duyệt, dòng nghiệp vụ (ví dụ `delivery_items.actual_quantity`) mang giá trị đã điều chỉnh. Mọi màn nghiệp vụ, tồn kho và báo cáo dùng giá trị đúng.
  - Giá trị trước điều chỉnh đọc từ snapshot của bằng chứng cũ và từ hồ sơ điều chỉnh.
- **Hai người, hai vai.**
  - Người yêu cầu là vai trò đã tạo ra bản ghi đó. Người duyệt là Ban Giám hiệu (`SCHOOL_MANAGEMENT_BOARD`).
  - Một người không tự duyệt yêu cầu của chính mình.
- **Chặng sau không tự đổi.**
  - Ví dụ kiểm nhận được điều chỉnh, còn mẻ nấu đã niêm phong vẫn ghim kiểm nhận v1.
  - Liên kết vẫn hợp lệ và hiện "nguồn đã có phiên bản điều chỉnh" (`supersededBy`, BC-03).
  - Chặng sau muốn đổi theo thì cần yêu cầu điều chỉnh riêng.
- **Sửa thẳng DB vẫn là vi phạm.** Không có hồ sơ điều chỉnh được duyệt đi kèm thì kiểm chứng vẫn báo `MISMATCH` như hôm nay.

### Chủ dự án chốt ngày 08/12/2026

1. **Phạm vi đợt 1:** kiểm nhận (`DELIVERY_INSPECTION`) và mẻ nấu (`COOKING_BATCH`). Phát suất để đợt sau.
   - Kiểm nhận: theo từng lô, sửa được số lượng nhận (`received_quantity`), ngày sản xuất, hạn sử dụng. Số lượng thực nhận của dòng hàng (`delivery_items.actual_quantity`) và tồn của lô đổi theo cùng một chênh lệch.
   - Mẻ nấu: sửa lượng dùng (`quantity_used`) của từng lô trong từng món. Tồn của lô đổi ngược chiều, sau khi quy đổi đơn vị.
   - Tồn kho đổi qua `inventory_transactions` loại `ADJUSTMENT_IN`/`ADJUSTMENT_OUT`, `reference_type = 'RECORD_CORRECTION'`. Nếu tồn sẽ âm thì chặn (409).
   - Khai báo giao hàng giữ đường "phiếu thay thế"; mẫu lưu giữ đường "huỷ mẫu".
2. **Thời hạn:** trong 7 ngày kể từ lúc niêm phong (`deliveries.received_at`, `cooking_batches.completed_at`).
3. **Trang công khai:** chỉ dấu "Đã điều chỉnh" kèm số phiên bản, không hiện lý do hay giá trị.
4. **Giao diện đợt này:** BE đầy đủ và trang "Duyệt điều chỉnh" cho BGH. Nút "Yêu cầu điều chỉnh" ở màn kiểm nhận và màn bếp để thành viên phụ trách màn đó làm, dùng API của spec này.

## Phạm vi

- **Trong phạm vi:**
  - Yêu cầu, duyệt, từ chối và rút yêu cầu điều chỉnh kiểm nhận và mẻ nấu.
  - Tạo bằng chứng phiên bản mới khi duyệt.
  - Kiểm chứng đúng cho phiên bản cũ.
  - Nới ràng buộc phiên bản trong DB.
  - API lịch sử điều chỉnh.
- **Ngoài phạm vi:**
  - Đổi smart contract.
  - Điều chỉnh thực đơn đã duyệt (xem `docs/MENU_DISH_BLOCKCHAIN_ANALYSIS.md` và `specs/dish-versions`).
  - Hồ sơ đăng ký: đã có phiên bản theo lần nộp.
  - Nhật ký kiểm chứng (BC-07).
  - Bật/tắt blockchain (BC-08).
  - Giao diện lịch sử phiên bản ở trang công khai và truy xuất ngược: BC-05 đợt 3 và BC-06 đợt 3 sẽ dùng API của spec này.
  - Thay đổi cách sinh `recordId` (rủi ro R3 của BC-01).
  - Điều chỉnh phát suất. Ràng buộc `MEAL_DISTRIBUTION` giữ `version = 1`, rủi ro R1 BC-01 không đổi.
  - Thông báo email cho BGH và người yêu cầu (FR-012).
  - Cờ `correction` trong API chi tiết kiểm nhận và mẻ nấu (FR-014), vì các màn đó do thành viên khác phụ trách.

## User Scenarios & Testing _(mandatory)_

### User Story 1 — Nhân viên yêu cầu điều chỉnh một bản ghi đã niêm phong (Priority: P1)

Tổ kiểm nhận phát hiện đã ghi 8 kg rau cải thay vì 6 kg cho một lô đã kiểm nhận xong. Họ mở phiếu, chọn "Yêu cầu điều chỉnh", sửa số lượng và nhập lý do. Bản ghi vẫn giữ giá trị cũ cho tới khi được duyệt.

**Why this priority**: Không có bước này thì không có gì để duyệt. Đây là đường hợp lệ duy nhất thay cho việc sửa thẳng DB.

**Independent Test**: Tạo yêu cầu cho một kiểm nhận đã niêm phong; kiểm tra yêu cầu ở trạng thái chờ duyệt, dữ liệu nghiệp vụ và bằng chứng không đổi, và BGH nhận thông báo.

**Acceptance Scenarios**:

1. **Given** kiểm nhận đã niêm phong, **When** người có quyền kiểm nhận gửi yêu cầu với giá trị mới và lý do, **Then** hệ thống lưu yêu cầu `PENDING`; dữ liệu nghiệp vụ, bằng chứng và kiểm chứng giữ nguyên.
2. **Given** yêu cầu thiếu lý do, hoặc giá trị mới trùng giá trị hiện tại, **When** gửi, **Then** hệ thống trả 400 kèm thông báo tiếng Việt.
3. **Given** bản ghi đã có một yêu cầu `PENDING`, **When** gửi yêu cầu thứ hai, **Then** hệ thống trả 409 "Bản ghi đang có yêu cầu điều chỉnh chờ duyệt."
4. **Given** bản ghi chưa niêm phong, **When** gửi yêu cầu điều chỉnh, **Then** hệ thống trả 409 và hướng dẫn sửa trực tiếp.
5. **Given** người yêu cầu rút yêu cầu khi nó còn `PENDING`, **Then** yêu cầu chuyển `WITHDRAWN` và không có gì khác đổi.

---

### User Story 2 — Ban Giám hiệu duyệt hoặc từ chối (Priority: P1)

BGH xem danh sách yêu cầu chờ duyệt. Mỗi yêu cầu cho thấy bản ghi nào, trường nào, giá trị trước và sau, lý do, người yêu cầu, và các chặng sau đang dùng bản ghi đó. BGH duyệt, hoặc từ chối kèm lý do.

**Why this priority**: Đây là điểm kiểm soát chủ dự án yêu cầu. Không có duyệt thì điều chỉnh chẳng khác gì sửa tự do.

**Independent Test**: Duyệt một yêu cầu. Kiểm tra dữ liệu nghiệp vụ mang giá trị mới, có bằng chứng `version = 2` trỏ `previous_proof_id` về v1, `change_reason` lấy từ lý do, và bộ neo gửi hash mới lên chain trong khi hash v1 trên chain giữ nguyên.

**Acceptance Scenarios**:

1. **Given** yêu cầu `PENDING`, **When** BGH duyệt, **Then** trong **một transaction**:
   - dữ liệu nghiệp vụ nhận giá trị mới;
   - tạo bằng chứng `PREPARED` phiên bản `n+1`, payload dựng từ dữ liệu mới theo đúng builder hiện có;
   - yêu cầu chuyển `APPROVED` và lưu người duyệt cùng thời điểm.

   Sau commit, bộ neo gửi hash như mọi bằng chứng khác.

2. **Given** yêu cầu `PENDING`, **When** BGH từ chối mà không nhập lý do, **Then** hệ thống trả 400. **When** có lý do, **Then** yêu cầu chuyển `REJECTED`, không có gì khác đổi, và người yêu cầu nhận thông báo.
3. **Given** người duyệt cũng là người yêu cầu, **When** duyệt, **Then** hệ thống trả 403.
4. **Given** hai BGH cùng duyệt một yêu cầu, **Then** chỉ một lần thành công; lần còn lại trả 409.
5. **Given** dữ liệu nghiệp vụ đã khác lúc tạo yêu cầu (ví dụ có điều chỉnh khác đã được duyệt), **When** duyệt, **Then** hệ thống trả 409 "Bản ghi đã thay đổi từ lúc yêu cầu. Tạo yêu cầu mới."
6. **Given** blockchain đang tắt, **When** duyệt, **Then** dữ liệu và hồ sơ điều chỉnh vẫn lưu, và không tạo bằng chứng (cùng quy tắc với các `prepare*` hiện có).

---

### User Story 3 — Kiểm chứng phân biệt điều chỉnh hợp lệ với sửa trái phép (Priority: P1)

BGH bấm "Kiểm chứng" ở bữa có kiểm nhận đã điều chỉnh. Hệ thống báo cả chuỗi khớp, kèm ghi chú "Kiểm nhận đã điều chỉnh: phiên bản 2". Một bữa khác bị sửa thẳng DB vẫn báo "Dữ liệu không khớp".

**Why this priority**: Nếu điều chỉnh hợp lệ cũng báo đỏ thì người dùng sẽ học cách bỏ qua cảnh báo đỏ, và kiểm chứng mất giá trị.

**Independent Test**: Sau một điều chỉnh được duyệt và đã neo, gọi kiểm chứng chuỗi. Kết quả: v2 `MATCH` theo dữ liệu sống; v1 `MATCH` theo snapshot so với chain; liên kết từ mẻ nấu tới kiểm nhận v1 `MATCH` kèm `supersededBy.version = 2`; `chainResult` không phải `INTEGRITY_VIOLATION`; `corrections` có kiểm nhận. Rồi sửa thẳng DB một trường của v2 và kiểm lại: v2 `MISMATCH`.

**Acceptance Scenarios**:

1. **Given** bằng chứng đã có phiên bản mới hơn, **When** kiểm chứng nó, **Then** hệ thống băm lại **snapshot đã lưu**, so với hash trên chain, và trả `basis: "SNAPSHOT"`.
2. **Given** phiên bản mới nhất, **When** kiểm chứng, **Then** dựng lại từ dữ liệu sống (`basis: "LIVE_DATA"`) như hiện nay.
3. **Given** phiên bản `n+1` tồn tại nhưng không có hồ sơ điều chỉnh `APPROVED` trỏ tới (bị chèn thẳng DB), **When** kiểm chứng, **Then** bằng chứng đó trả `INVALID_PROOF` với lý do "Phiên bản điều chỉnh không có hồ sơ duyệt".
4. **Given** bằng chứng v1 hoặc dòng hồ sơ điều chỉnh bị xoá khỏi DB, **When** kiểm chứng chuỗi, **Then** chuỗi không được báo `VERIFIED`. Cụ thể: thiếu `previous_proof_id` thì báo `MISSING`; thiếu hồ sơ thì xử lý như kịch bản 3.

---

### User Story 4 — Xem lịch sử điều chỉnh (Priority: P2)

BGH và người có quyền xem bản ghi mở "Lịch sử điều chỉnh" để xem từng phiên bản: thời điểm, người yêu cầu, người duyệt, lý do, giá trị trước và sau, trạng thái neo, và mã giao dịch của từng phiên bản.

**Why this priority**: Cần cho điều tra ATTP và cho BC-05/BC-06 đợt 3, nhưng không chặn luồng chính.

**Independent Test**: Sau 2 lần điều chỉnh, API lịch sử trả 3 phiên bản sắp từ mới đến cũ, mỗi phiên bản có đủ trường. Yêu cầu bị từ chối hoặc rút cũng hiện, nhưng không có bằng chứng.

**Acceptance Scenarios**:

1. **Given** một bản ghi trong phạm vi trường, **When** gọi API lịch sử, **Then** trả mọi yêu cầu (mọi trạng thái) và mọi phiên bản bằng chứng.
2. **Given** bản ghi của trường khác, **Then** trả 404.
3. **Given** trang công khai, **Then** chỉ hiện theo Clarification 3, không có id nội bộ (cùng quy tắc `specs/public-proof-projection`).

### Edge Cases

- **Điều chỉnh làm số liệu sau không còn đúng.** Ví dụ giảm số lượng nhận xuống thấp hơn lượng mẻ nấu đã dùng. Hệ thống chặn ngay lúc gửi yêu cầu (409, nêu lượng đã dùng) và lúc duyệt (điều kiện tồn kho không âm); không tự sửa chặng sau.
- **Bằng chứng phiên bản cũ đang `PREPARED`/`FAILED`, chưa lên chain.** Không cho tạo yêu cầu (409 "Chờ bằng chứng hiện tại ghi xong rồi mới điều chỉnh"), để không có hai phiên bản cùng đang chờ gửi.
- **Điều chỉnh nhiều lần.** Mỗi lần duyệt tạo `n+1`; chuỗi là danh sách liên kết, mỗi bản có tối đa một bản kế tiếp.
- **Bằng chứng nguồn của chặng sau chưa neo.** Bộ neo đã có cơ chế chờ nguồn (`markWaiting`); phiên bản mới dùng đúng cơ chế đó.
- **Phiếu bị từ chối khi kiểm nhận** (`REJECTED`): không có hàng nhập kho, không điều chỉnh được.
- **Khai báo giao hàng của NCC dùng chung cột với kiểm nhận** (số lượng thực nhận, số lượng/NSX/HSD của lô). Sau khi phiếu có điều chỉnh được duyệt, khai báo v1 được kiểm theo snapshot của chính nó (`basis: "SNAPSHOT"`); các cột đó vẫn được bằng chứng kiểm nhận mới nhất bảo vệ trước việc sửa trái phép.
- **Lô đã huỷ** (`DISPOSED`): không sửa số lượng nhận; vẫn sửa được NSX/HSD.
- **Phát suất đã neo trước khi mẻ nấu được điều chỉnh**: bằng chứng phát suất giữ giá trị cũ của mẻ, là hạn chế đã biết của đợt 1. Liên kết vẫn hiện "nguồn đã có phiên bản điều chỉnh".
- **Hết thời hạn** (Clarification 2): trả 409, kèm thời hạn đã hết từ ngày nào.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Hệ thống MUST cho người có quyền ghi bản ghi gốc tạo yêu cầu điều chỉnh trên bản ghi đã niêm phong, thuộc phạm vi đợt 1 (kiểm nhận `RECEIVED`, mẻ nấu `COMPLETED`) và trong 7 ngày kể từ lúc niêm phong. Yêu cầu gồm: bản ghi, các trường và giá trị mới, lý do (bắt buộc, tối đa 255 ký tự).
- **FR-002**: Mỗi bản ghi MUST có tối đa một yêu cầu `PENDING`.
- **FR-003**: Yêu cầu MUST lưu ảnh chụp giá trị hiện tại lúc tạo và id bằng chứng phiên bản hiện tại, để phát hiện thay đổi giữa lúc yêu cầu và lúc duyệt.
- **FR-004**: Chỉ người có quyền duyệt điều chỉnh (quyền mới `record_correction.approve`, cấp mặc định cho `SCHOOL_MANAGEMENT_BOARD`) MUST được duyệt hoặc từ chối, và không được duyệt yêu cầu của chính mình.
- **FR-005**: Từ chối MUST có lý do.
- **FR-006**: Duyệt MUST chạy trong một transaction gồm: khoá dòng bản ghi; kiểm FR-003; kiểm ràng buộc chặng sau (Edge Cases); ghi giá trị mới; ghi biến động tồn kho; tạo bằng chứng phiên bản `n+1` với `previous_proof_id` và `change_reason`; cập nhật yêu cầu. Lỗi ở bất kỳ bước nào MUST huỷ cả transaction.
- **FR-007**: Bằng chứng cũ, snapshot và hash của nó MUST không bị sửa hay xoá bởi luồng này.
- **FR-008**: Ràng buộc `chk_blockchain_proofs_event` MUST được nới để `DELIVERY_INSPECTION`, `COOKING_BATCH` có `version >= 1`; `MEAL_DISTRIBUTION` giữ `version = 1` ở đợt này. `chk_blockchain_proofs_version` giữ nguyên (phiên bản > 1 phải có `previous_proof_id`). Bằng một migration mới, không sửa migration cũ.
- **FR-009**: Kiểm chứng MUST dùng snapshot (`basis: "SNAPSHOT"`) cho bằng chứng đã có phiên bản mới hơn, và dữ liệu sống cho phiên bản mới nhất.
- **FR-010**: Kiểm chứng MUST trả `INVALID_PROOF` cho phiên bản điều chỉnh không có hồ sơ duyệt `APPROVED` tương ứng.
- **FR-011**: Kết luận chuỗi (`chainResult`) MUST không bị hạ chỉ vì có điều chỉnh hợp lệ. `corrections` MUST liệt kê bản ghi đã điều chỉnh, số phiên bản và thời điểm duyệt.
- **FR-012**: Trang "Duyệt điều chỉnh" của BGH MUST hiện danh sách yêu cầu chờ duyệt; người yêu cầu xem được trạng thái yêu cầu của mình qua API danh sách. Thông báo email để đợt sau, vì hệ thống chưa có thông báo trong ứng dụng.
- **FR-013**: Hệ thống MUST cung cấp API lịch sử điều chỉnh theo bản ghi (FR của User Story 4) và API danh sách yêu cầu chờ duyệt theo trường. Cả hai lọc theo phạm vi trường từ `AuthPrincipal`.
- **FR-014** _(đợt sau)_: API chi tiết của kiểm nhận và mẻ nấu trả thêm `correction: { pending, version }`. Đợt này FE dùng API lịch sử theo bản ghi thay thế.
- **FR-016**: Người yêu cầu MUST rút được yêu cầu `PENDING` của chính mình (`WITHDRAWN`).
- **FR-015**: Mọi thông báo lỗi MUST bằng tiếng Việt, theo quy ước `validation` hiện có.

### Key Entities

- **Yêu cầu điều chỉnh** (bảng mới `record_corrections`):
  - loại bản ghi, id bản ghi, trường;
  - id bằng chứng phiên bản gốc;
  - giá trị trước (JSON), giá trị mới (JSON), lý do;
  - trạng thái `PENDING` / `APPROVED` / `REJECTED` / `WITHDRAWN`;
  - người yêu cầu, thời điểm;
  - người quyết định, thời điểm, lý do từ chối;
  - id bằng chứng phiên bản mới (khi `APPROVED`).
- **Bằng chứng blockchain** (bảng `blockchain_proofs`, có sẵn): dùng `version`, `previous_proof_id`, `change_reason`. Không thêm cột bắt buộc.
- **Quyền** `record_correction.approve` (mới). Người yêu cầu dùng quyền ghi sẵn có của từng loại: `delivery.inspect`, `cooking_batch.complete`.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Một lỗi nhập ở bản ghi đã niêm phong được sửa hoàn toàn trong ứng dụng, từ lúc gửi yêu cầu tới lúc hash mới lên chain, không cần ai chạm DB.
- **SC-002**: 100% điều chỉnh được duyệt cho kết quả kiểm chứng chuỗi không đỏ; 100% sửa thẳng DB (không có hồ sơ duyệt) vẫn cho kết quả đỏ. Kiểm bằng test cho cả 2 loại bản ghi của đợt 1.
- **SC-003**: Mọi bằng chứng phiên bản cũ vẫn kiểm chứng `MATCH` sau bất kỳ số lần điều chỉnh nào.
- **SC-004**: Với mỗi bản ghi đã điều chỉnh, người điều tra trả lời được 4 câu trong một màn hình: ai yêu cầu, ai duyệt, đổi gì từ gì sang gì, vì sao.
- **SC-005**: Không bằng chứng hay snapshot nào có sẵn trước tính năng này bị đổi hash.

## Assumptions

- Người yêu cầu cùng trường với bản ghi. Không có điều chỉnh xuyên trường hay từ NCC.
- Một yêu cầu điều chỉnh một bản ghi. Điều chỉnh nhiều bản ghi cùng lúc ngoài phạm vi.
- Trang "Duyệt điều chỉnh" cho BGH thuộc `fe`, làm ở PR riêng theo spec này.
- Nút "Yêu cầu điều chỉnh" ở màn kiểm nhận và màn bếp là của thành viên khác; họ gọi `POST /api/record-corrections`.
- Dữ liệu cũ trên Azure không cần điền gì thêm: mọi bằng chứng hiện có là phiên bản 1 không có hồ sơ điều chỉnh, và vẫn hợp lệ.
