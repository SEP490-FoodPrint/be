# Feature Specification: Báo cáo ngộ độc tập trung vào nguyên liệu và nguồn cung

**Feature Branch**: `feat/update-tree-map`

**Created**: 2026-12-22

**Status**: Approved

**Thay thế một phần**: `specs/incident-sample-assessment` (lỗi tại bếp, `food-trace`, quy tắc hiển thị), `specs/food-safety-incident-v2` (trường liên đới, điều kiện chế tài), `specs/simplified-inspection-result` (`inspection-suppliers`). Phần không nhắc tới ở đây giữ nguyên.

## Bối cảnh

Trang báo cáo ngộ độc đang hiện tên nhà cung cấp (NCC), nguồn cung và trường liên đới ngay từ đầu, khi cơ quan ATTP chưa kết luận. Cán bộ cũng chế tài được trước khi có kết quả. Báo cáo cần tập trung vào hướng ngộ độc do nguyên liệu và nguồn cung: điều tra trên mẻ nấu và mẫu lưu trước, chỉ khi ATTP kết luận mẫu nào là nguyên nhân thì mới cho biết NCC và nguồn cung của lô nguyên liệu liên quan.

"Có kết quả" trong spec này là hồ sơ ở `INSPECTION_COMPLETED` hoặc `CLOSED`.

## Thuật ngữ

Theo Điều 3 Quy chế điều tra ngộ độc thực phẩm (Quyết định 39/2006/QĐ-BYT): "bữa ăn nguyên nhân", "thức ăn nguyên nhân", "căn nguyên"; Quy chế cũng dùng "số người ăn", "số người mắc".

| Không dùng                          | Dùng                                     |
| ----------------------------------- | ---------------------------------------- |
| thủ phạm                            | nguyên nhân                              |
| số suất ăn phơi nhiễm               | số suất ăn                               |
| mẫu "Có vấn đề" / "Không có vấn đề" | "Nguyên nhân" / "Không phải nguyên nhân" |
| NCC vi phạm (suy ra từ mẫu lưu)     | nhà cung cấp liên quan                   |
| mức độ liên đới (email cảnh báo)    | mức độ liên quan                         |

"Trường liên đới" và "chế tài" giữ nguyên. Tên trường API và giá trị enum giữ nguyên.

## User Scenarios & Testing

### User Story 1 - Chỉ thấy NCC và nguồn cung sau khi có kết luận (Priority: P1)

**Acceptance Scenarios**:

1. **Given** hồ sơ chưa có kết quả, **When** bất kỳ vai trò nào (kể cả cán bộ ATTP) xem cây truy xuất, **Then** cây dừng ở lô nguyên liệu, không có nút NCC hay nguồn cung.
2. **Given** hồ sơ có kết quả và một mẫu lưu là nguyên nhân do lô A, **When** xem cây, **Then** NCC và nguồn cung chỉ xuất hiện dưới lô A ở nhánh của mẫu đó; lô khác không có.
3. **Given** hồ sơ có kết quả nhưng không mẫu nào là nguyên nhân, **When** xem cây, **Then** không có tên NCC hay nguồn cung nào.
4. **Given** hồ sơ chưa có kết quả, **When** xem dữ liệu snapshot, **Then** danh sách NCC và nguồn cung rỗng, và `hashMatches` vẫn tính trên payload đã lưu.

### User Story 2 - Trường liên đới chỉ có sau kết quả (Priority: P1)

**Acceptance Scenarios**:

1. **Given** hồ sơ chưa có kết quả, **When** cán bộ ATTP xem trường liên đới hoặc gửi cảnh báo, **Then** nhận `409`, không ghi gì.
2. **Given** hồ sơ có kết quả, **When** xem trường liên đới, **Then** danh sách chỉ tính từ các lô được kết luận là nguyên nhân.
3. **Given** không lô nào là nguyên nhân, **Then** danh sách rỗng.

### User Story 3 - Chế tài chỉ sau kết quả (Priority: P1)

**Acceptance Scenarios**:

1. **Given** hồ sơ không ở `INSPECTION_COMPLETED`, **When** đình chỉ nguồn cung hoặc đề nghị tạm dừng tiếp nhận/khóa tài khoản NCC, **Then** `409`.
2. **Given** yêu cầu chế tài đang chờ duyệt của hồ sơ chưa có kết quả (dữ liệu cũ), **When** System Admin duyệt, **Then** `409`; từ chối vẫn được.
3. **Given** hồ sơ đã đóng, **When** đề nghị khôi phục NCC, **Then** vẫn thực hiện được.
4. **Given** hồ sơ ở bất kỳ trạng thái nào, **When** gửi `RESTORE_SOURCE`, **Then** `400`: đình chỉ nguồn cung dựa trên kết luận nên không có bước gỡ. Quyết định gỡ cũ vẫn xem và lọc được.

### User Story 4 - Bỏ hướng ngộ độc do bếp (Priority: P1)

**Acceptance Scenarios**:

1. **Given** cán bộ ghi hoặc sửa kết quả, **When** gửi `mealAssessments`, **Then** `400` (trường không được nhận).
2. **Given** hồ sơ cũ có lỗi tại bếp, **When** xem cây hoặc nhận email kết quả, **Then** không có thông tin lỗi tại bếp và bữa không bị đánh dấu vì lỗi tại bếp.

### Edge Cases

- Hồ sơ cũ không có xác nhận mẫu lưu: dùng nguyên nhân đã đánh dấu trong `food_safety_incident_culprits`. NCC/nguồn cung hiện dưới lô được đánh dấu, hoặc dưới lô có NCC/nguồn cung được đánh dấu.
- Hồ sơ còn đợt kiểm tra chưa có kết quả vẫn ở `UNDER_INSPECTION`: chưa coi là có kết quả.

## Requirements

- **FR-001**: Nút `SUPPLIER`, `SOURCE_FACILITY` chỉ có trong cây khi hồ sơ có kết quả và lô cha là nguyên nhân. Quy tắc như nhau cho mọi vai trò.
- **FR-002**: `culprits`, trạng thái xác nhận mẫu lưu và `inspections[].findings` chỉ trả khi hồ sơ có kết quả, cho mọi vai trò.
- **FR-003**: Snapshot chỉ trả `suppliers`, `sourceFacilities` thuộc nguyên nhân đã kết luận; trước kết quả là mảng rỗng. Payload và hash đã lưu không đổi.
- **FR-004**: `GET /:id/related-schools` và gửi cảnh báo trả `409` khi chưa có kết quả; sau đó chỉ tính từ lô nguyên nhân. Bỏ `linkedToIssue`.
- **FR-005**: `SUSPEND_SOURCE`, `PAUSE_INTAKE`, `LOCK_ACCOUNT` chỉ nhận khi hồ sơ `INSPECTION_COMPLETED`; duyệt hai loại sau cần hồ sơ có kết quả. `RESTORE` và từ chối không đổi. Không nhận `RESTORE_SOURCE` nữa; giá trị enum giữ lại để đọc dữ liệu cũ.
- **FR-006**: Bỏ lỗi tại bếp khỏi request, response, kết luận bữa, cây và email. Bảng `food_safety_incident_meal_assessments` giữ nguyên dữ liệu, không đọc, không ghi.
- **FR-007**: Bỏ `GET /:id/food-trace` và `GET /:id/inspection-suppliers`.
- **FR-008**: Cây bỏ `portionCountNote` và trạng thái phát của bữa (`meta.status`).
- **FR-009**: Thông báo và email dùng thuật ngữ ở mục trên.
- **FR-010**: Giao diện: bỏ khối "Truy xuất thực phẩm" phía trên cây, bỏ chế độ danh sách và các chú thích do FE tự tạo; mỗi trường dữ liệu có cột hoặc nhãn riêng, không dùng dòng phụ dưới tên.

## Success Criteria

- **SC-001**: Trước kết quả, response cây, snapshot và chi tiết hồ sơ không chứa tên NCC hay nguồn cung với mọi vai trò.
- **SC-002**: Mọi thao tác chế tài mới và cảnh báo trường trước kết quả đều bị từ chối ở API.
- **SC-003**: Không còn thông tin lỗi tại bếp ở API, email và giao diện báo cáo ngộ độc.

## Assumptions

- BE và FE phát hành cùng lúc vì form cũ còn gửi `mealAssessments`.
- Không có migration, không đổi quyền.
