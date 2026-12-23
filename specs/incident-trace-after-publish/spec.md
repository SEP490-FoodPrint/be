# Feature Specification: Cây truy xuất chỉ hiện sau khi công bố kết quả, lấy mẫu lưu làm gốc

**Feature Branch**: `feat/incident-trace-after-publish`

**Created**: 2026-12-23

**Status**: Approved

**Thay thế một phần**: `specs/update-tree-map` (cấu trúc cây, quyền xem trước kết quả), `specs/incident-sample-assessment` (thứ tự tầng, tô đỏ theo đường đi), `specs/food-safety-incident-trace-snapshots` (BGH xem snapshot). Phần không nhắc tới ở đây giữ nguyên.

## Bối cảnh

Giáo viên, phụ huynh và Ban giám hiệu (BGH) đang xem được cây truy xuất ngay khi vừa tạo báo cáo ngộ độc, lúc cơ quan ATTP chưa kết luận. Cây cũng bắt đầu từ lớp học nên khó trả lời hai câu hỏi chính sau khi có kết luận: mẫu lưu vi phạm đã tới những lớp nào, và lô nguyên liệu vi phạm đến từ đâu.

**Công bố kết quả** trong spec này là lúc hồ sơ chuyển sang `INSPECTION_COMPLETED` (ATTP ghi xong kết quả của mọi đợt kiểm tra) và giữ nguyên khi `CLOSED`. Không thêm nút hay trạng thái công bố riêng.

**Vai trò trường** là mọi tài khoản thuộc tổ chức `SCHOOL` xem được hồ sơ: BGH, giáo viên chủ nhiệm, Ban đại diện phụ huynh.

## Quyết định đã chốt (2026-12-23)

- **D1**: Cây lớp liên đới gồm mọi lớp trong trường nhận món từ cùng mẻ nấu, không chỉ lớp người báo đã chọn.
- **D2**: Sau khi công bố, hai cây chỉ có mẫu lưu được kết luận là nguyên nhân.
- **D3**: Trước khi công bố, cán bộ ATTP nhận hồ sơ và System Admin vẫn xem được cây để điều tra; NCC và nguồn cung vẫn ẩn như hiện tại. Cây này giữ như trước: một cây từ lớp học tới lô nguyên liệu; chỉ sau kết quả mới chia hai tab (bổ sung 2026-12-23, thay cách hiện hai tab trước kết quả ở bản đầu).
- **D4**: Tầng thứ hai của tab "Lô vi phạm" là nguyên liệu, không phải từng lô. Mã lô bị kết luận là thông tin trên nút nguyên liệu.

## User Scenarios & Testing

### User Story 1 - Trường không thấy cây trước khi công bố (Priority: P1)

**Acceptance Scenarios**:

1. **Given** hồ sơ chưa có kết quả, **When** BGH, GVCN hoặc phụ huynh gọi API cây truy xuất, **Then** nhận `409`, response không có dữ liệu truy xuất.
2. **Given** hồ sơ chưa có kết quả, **When** BGH gọi API snapshot, **Then** nhận `409`. Phụ huynh và GVCN vẫn nhận `403` ở mọi trạng thái như hiện tại.
3. **Given** hồ sơ chưa có kết quả, **When** vai trò trường mở trang chi tiết, **Then** giao diện không gọi hai API trên, không có cây và khối snapshot, chỉ có dòng "Cây truy xuất sẽ hiển thị khi cơ quan ATTP công bố kết quả".
4. **Given** hồ sơ bị trường hủy, **When** vai trò trường mở trang chi tiết, **Then** không có cây và cũng không có dòng chờ công bố.
5. **Given** ATTP vừa ghi xong kết quả, **When** vai trò trường mở lại trang, **Then** thấy đủ hai tab.

### User Story 2 - Tab "Lớp liên đới" (Priority: P1)

Cây: mẫu lưu → mẻ nấu → món ăn → bữa ăn → lớp học.

**Acceptance Scenarios**:

1. **Given** mẫu lưu M (mẻ B, món D) là nguyên nhân, phiếu chỉ có lớp 1A nhưng 1B cũng nhận món D từ mẻ B, **When** xem tab, **Then** nhánh M có cả 1A và 1B; 1A được đánh dấu "Có trong phiếu báo cáo".
2. **Given** lớp 1C chỉ nhận món D từ mẻ khác, **Then** 1C không có trong nhánh M.
3. **Given** lớp 1B đã phân bổ nhưng chưa phát suất ăn, **Then** 1B không có trong cây.
4. **Given** hai mẫu lưu đều là nguyên nhân, **Then** cây có hai gốc; một lớp có thể xuất hiện dưới cả hai.

### User Story 3 - Tab "Lô vi phạm" (Priority: P1)

Cây: mẫu lưu → nguyên liệu → nhà cung cấp → nguồn cung. Chỉ tính từ các lô ATTP đã kết luận.

**Acceptance Scenarios**:

1. **Given** món D dùng thịt heo (lô L1, L2) và cà rốt (lô L3), ATTP kết luận mẫu M là nguyên nhân do L1, **When** xem tab, **Then** dưới M chỉ có nút "Thịt heo" ghi mã lô L1, kèm NCC và nguồn cung của L1; không có L2 và cà rốt.
2. **Given** L1 và L2 cùng là thịt heo, cùng bị kết luận nhưng khác NCC, **Then** có một nút "Thịt heo" ghi cả hai mã lô, dưới đó là hai NCC, mỗi NCC ghi mã lô của mình.
3. **Given** lô vi phạm không ghi nguồn cung, **Then** nhánh dừng ở NCC.
4. **Given** NCC hoặc nguồn cung đang bị đình chỉ, **Then** nút tương ứng có dấu "Đình chỉ" như hiện tại.

### User Story 4 - ATTP điều tra trước khi có kết quả (Priority: P2)

**Acceptance Scenarios**:

1. **Given** hồ sơ chưa có kết quả, **When** cán bộ ATTP nhận hồ sơ xem cây, **Then** thấy một cây lớp học → bữa ăn → món ăn → mẻ nấu → mẫu lưu → lô nguyên liệu của các bữa trong phiếu, không chia tab, không có NCC, nguồn cung hay kết luận.
2. **Given** ATTP vừa ghi xong kết quả, **When** tải lại cây, **Then** cây điều tra được thay bằng hai tab.
3. **Given** ATTP sửa xác nhận mẫu lưu khi hồ sơ ở `INSPECTION_COMPLETED`, **When** tải lại cây, **Then** gốc, nguyên liệu và mã lô theo xác nhận mới nhất.

### Edge Cases

- Có kết quả nhưng không mẫu nào là nguyên nhân: hai cây rỗng, giao diện ghi "Kết quả kiểm tra không xác định mẫu lưu nào là nguyên nhân".
- Món trong mẻ không có mẫu lưu: vẫn là một gốc, nhãn "Không có mẫu lưu" (ATTP vẫn kết luận được cho món này).
- Hồ sơ cũ không có xác nhận mẫu lưu: gốc là mẫu của các (mẻ nấu, món) có dùng lô được đánh dấu, hoặc lô của NCC/nguồn cung được đánh dấu trong `food_safety_incident_culprits`.
- Bữa trong phiếu không gắn mẻ nấu: không có gốc nên không vào cây; vẫn có trong bảng "Bữa ăn nghi ngờ" và lý do thiếu của snapshot.
- Không có snapshot: mọi cây rỗng, giao diện ghi "Chưa có dữ liệu truy xuất".

## Requirements

- **FR-001**: `GET /:id/trace-tree` và `GET /:id/trace-snapshots/:version` trả `409` cho vai trò trường khi hồ sơ chưa có kết quả. Kiểm tra phạm vi (`404`) và quyền (`403`) đi trước để không lộ hồ sơ ngoài phạm vi.
- **FR-002**: Response `trace-tree` bỏ `nodes`, thay bằng `affectedClassTree` và `violatingLotTree`, mỗi trường là mảng nút gốc `RETAINED_SAMPLE`. Các trường khác ở cấp ngoài giữ nguyên.
- **FR-003**: Một gốc ứng với đúng một cặp (mẻ nấu, món). Nút gốc có tên món, mã mẻ nấu, thời điểm lấy mẫu, trạng thái mẫu, kết luận và mô tả vấn đề.
- **FR-004**: Lớp trong `affectedClassTree` là hợp của lớp trong snapshot và lớp cùng trường có suất ăn `DISTRIBUTED`/`FINALIZED` nhận món từ mẻ đó. Nút lớp có `portionCount` (số suất món đó từ mẻ đó) và `reported` (lớp và bữa có trong phiếu).
- **FR-005**: Sau khi có kết quả, `affectedClassTree` và `violatingLotTree` chỉ có mẫu nguyên nhân; `violatingLotTree` chỉ dựng từ lô nguyên nhân của chính mẫu đó: mỗi nguyên liệu một nút `INGREDIENT` kèm danh sách lô, dưới là NCC rồi nguồn cung của các lô đó, không trùng nút. Lô không bị kết luận không xuất hiện ở bất kỳ nút nào.
- **FR-006**: `flagged` chỉ còn đúng với đối tượng được kết luận (mẫu nguyên nhân, nguyên liệu có lô nguyên nhân; NCC, nguồn cung được đánh dấu ở hồ sơ cũ), không lan theo đường đi. Bỏ `directCulprit`.
- **FR-007**: Snapshot đã lưu, payload và hash không đổi. Lớp bổ sung ở FR-004 đọc từ dữ liệu phân bổ lúc xem, không ghi vào snapshot.
- **FR-008**: Giao diện sau kết quả: hai tab trong khối cây truy xuất và trong chế độ toàn màn hình; bỏ nút "Chỉ nhánh nguyên nhân" vì cây sau kết quả chỉ còn nhánh nguyên nhân.

- **FR-009**: Response `trace-tree` có thêm `investigationTree`, gốc `CLASS`, dựng từ snapshot. Trước kết quả chỉ trường này có dữ liệu; sau kết quả chỉ `affectedClassTree` và `violatingLotTree` có dữ liệu. Giao diện trước kết quả hiện một cây, không có tab.
- **FR-010**: Số suất ăn của một lớp trong một bữa (`exposedPortionCount` ở danh sách, chi tiết, cây truy xuất và `portionCount` của nút `CLASS` trong `investigationTree`) không vượt số suất đã chốt của bữa đó (`totalPortions`), kể cả khi một món bị ghi đủ suất ở nhiều mẻ nấu. Số suất trên từng nút mẻ nấu giữ đúng số đã ghi.

## Success Criteria

- **SC-001**: Trước khi công bố, không API nào của module `food-safety-incident` trả lô nguyên liệu hay cây truy xuất cho vai trò trường.
- **SC-002**: Mọi lớp đã nhận món từ mẻ có mẫu nguyên nhân đều có trong tab "Lớp liên đới".
- **SC-003**: Tab "Lô vi phạm" không có lô nào ngoài các lô ATTP đã kết luận.

## Assumptions

- Không migration, không đổi quyền hay role grant.
- BE và FE phát hành cùng lúc vì `nodes` bị bỏ.
- Sau khi công bố, phụ huynh và GVCN thấy tên và số suất của các lớp khác ăn chung mẻ, kể cả lớp ngoài phiếu.
- Màn "Truy xuất ngược" của BGH (`/blockchain-proofs/trace`) và trang truy xuất bữa ăn công khai là công cụ riêng, không đổi.
