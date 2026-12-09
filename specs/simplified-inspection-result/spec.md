# Feature Specification: Đoàn kiểm tra và kết quả kiểm tra ATTP rút gọn

**Feature Branch**: `feat/simplified-inspection-result`

**Created**: 2026-12-09

**Status**: Implemented

**Input**: Yêu cầu người dùng 2026-12-09: "phần ATTP đưa kết quả lên thì chỉ cần import file kết quả và tóm tắt phần kết luận của ATTP"; giao diện ATTP hiện tại "quá nhiều chữ". Bổ sung cùng ngày: "phần đoàn kiểm tra ko phải là text area, nó sẽ gồm 2 trường là: 1. text input là họ và tên 2. text input là chức vụ, ở dưới sẽ có nút thêm người trong đoàn kiểm tra, bỏ trường thời gian kiểm tra đi"; "ko phải là lập đợt kiểm tra mà là lập đoàn kiểm tra".

## Bối cảnh

Form ghi kết quả đợt kiểm tra (`specs/food-safety-inspections`, PR6a) bắt cán bộ ATTP chọn kết luận chung, nhập tóm tắt, lập bảng đánh giá từng NCC (NCC / kết luận `AT_FAULT|CLEARED|INCONCLUSIVE` / ghi chú) và khớp chéo giữa kết luận chung với bảng NCC; file biên bản lại không bắt buộc. Thực tế cán bộ ATTP đã có biên bản kiểm tra (file), chỉ cần đưa file lên và tóm tắt kết luận. Danh sách NCC có lỗi vẫn cần giữ vì đề nghị khóa tài khoản NCC (`specs/supplier-enforcement`) dựa vào kết luận `AT_FAULT` của đợt kiểm tra.

## Clarifications

### Session 2026-12-09

- Q: Form ghi kết quả gồm những gì? → A: File kết quả + tóm tắt kết luận + chọn NCC vi phạm (nếu có). Bỏ ô kết luận chung và bảng đánh giá từng NCC (kết luận, ghi chú).
- Q: File kết quả có bắt buộc không? → A: Bắt buộc ít nhất 1 file, tối đa 5 file (loại/dung lượng file giữ như hiện tại: JPG/PNG/WEBP/PDF, ≤ 5 MiB/file).
- Q: File đính kèm ở khiếu nại và sự cố (người gửi) có đổi không? → A: Giữ nguyên hiện tại.
- Q: Lập đoàn kiểm tra nhập gì? → A: Danh sách người trong đoàn, mỗi người gồm họ và tên + chức vụ, có nút thêm người; bỏ trường thời gian kiểm tra. Giao diện gọi là "lập đoàn kiểm tra" (không phải "lập đợt kiểm tra").
- Q (người dùng 2026-12-09): "khi lập đoàn rồi thì sẽ ko có nút lập đoàn kiểm tra nữa, muốn sửa thì sửa chỗ phần đoàn kiểm tra, đẩy nút ghi kết quả lên trên góc phải màn hình, sửa đoàn thì chỉ sửa được trong lúc đang kiểm tra, đã kiểm tra thì sẽ ko sửa được"; timeline ATTP chỉ gồm tiếp nhận, đang kiểm tra, đã kiểm tra, đã đóng. → A: Mỗi hồ sơ một đoàn kiểm tra; lập đoàn chỉ khi `AUTHORITY_ACKNOWLEDGED`; sửa thành viên đoàn khi hồ sơ `UNDER_INSPECTION` và đoàn chưa có kết quả; nút ghi kết quả và timeline là thay đổi giao diện (repo frontend), backend cung cấp `allowedActions`.
- Quyết định mặc định:
  - `allowedActions` của cán bộ đơn vị nhận: `PLAN_INSPECTION` (`AUTHORITY_ACKNOWLEDGED`), `RECORD_INSPECTION_RESULT` + `UPDATE_INSPECTION_TEAM` (`UNDER_INSPECTION`), `CLOSE` (`INSPECTION_COMPLETED`). Hồ sơ cũ đã có nhiều đợt vẫn đọc và ghi kết quả từng đợt như cũ.
  - Sửa đoàn không ghi lịch sử trạng thái (không đổi trạng thái hồ sơ), chỉ cập nhật `team_description` và `updated_at`.
  - Đoàn kiểm tra 1–20 người; họ và tên, chức vụ đều bắt buộc, 1–150 ký tự sau khi cắt khoảng trắng; giữ thứ tự nhập.
  - Không thêm bảng (người dùng 2026-12-09: "phần member ko cần bảng đâu"): thành viên lưu trong cột có sẵn `team_description` (`text NOT NULL`) dưới dạng chuỗi JSON mảng `[{ "fullName", "jobTitle" }]` theo thứ tự nhập. Khi đọc, chuỗi JSON mảng thành viên hợp lệ được tách thành `members` (`teamDescription = null`); giá trị khác là mô tả tự do của đợt cũ (`members = []`). Phần đoàn kiểm tra không cần migration.
  - Không nhận thời điểm kiểm tra: `scheduled_at` (vẫn `NOT NULL`) đặt bằng thời điểm lập đoàn. Response giữ `scheduledAt` và `teamDescription` (`null` với đoàn mới), thêm `members` (đợt cũ trả `[]`).
  - Người báo (PH/GVCN) không thấy `members`, như `teamDescription` (Q23).
  - Body lập đoàn cũ (`teamDescription`, `scheduledAt`) bị 400 (breaking, frontend cập nhật cùng đợt).
  - Tóm tắt giữ giới hạn 10–4000 ký tự.
  - NCC vi phạm lưu thành dòng `food_safety_inspection_supplier_findings` với `finding = AT_FAULT`, `evidence_note = NULL`; không ghi dòng `CLEARED`/`INCONCLUSIVE` cho kết quả mới.
  - `overall_conclusion` của kết quả mới để `NULL`: không suy ra từ danh sách NCC để không ghi một kết luận mà cán bộ ATTP không đưa ra. Kết quả đã ghi trước đây giữ nguyên `overall_conclusion` và mọi dòng finding.
  - Hình dạng response giữ nguyên (`overallConclusion` vốn đã nullable, `findings` vẫn là danh sách).
  - Thay đổi request là breaking: body cũ có `overallConclusion`/`findings` bị 400 (trường không được hỗ trợ); frontend cập nhật cùng đợt (đã chấp nhận breaking change ở Q28).
  - Multipart gửi `atFaultSupplierIds` dạng chuỗi JSON mảng (như `findings` trước đây); chuỗi rỗng = không có NCC vi phạm.

## Phạm vi

- Trong phạm vi: migration nới CHECK `food_safety_inspections_result`; validation và service của `POST /api/food-safety-incidents/:id/inspections` và `POST /api/food-safety-incidents/:id/inspections/:inspectionId/result`; `members` trong chi tiết hồ sơ; kiểm thử; tài liệu module/phân quyền.
- Ngoài phạm vi: giao diện (repo frontend riêng), quyền, luồng chế tài NCC, sửa/xóa kết quả hoặc thành viên đoàn đã ghi, chuyển đổi dữ liệu cũ (kết quả, `team_description`), thay đổi schema cho đoàn kiểm tra.

### Thay thế spec cũ

- `specs/food-safety-inspections/` (PR6a): body lập đợt (`teamDescription` tự do + `scheduledAt`) được thay bằng FR-006/FR-007 dưới đây; mục Clarifications "Ghi kết quả" (`resultSummary`, `overallConclusion`, `findings[]` và luật khớp chéo `AT_FAULT` ⇔ `SUPPLIER_AT_FAULT|MIXED_FAULT`) được thay bằng FR-002/FR-003 dưới đây; FR-002 cũ (CHECK `COMPLETED` ⇒ 4 cột kết quả `NOT NULL`) được thay bằng FR-001 dưới đây.
- `specs/food-safety-incident-attachments/` (PR-G): file bước `INSPECTION_RESULT` chuyển từ tùy chọn sang bắt buộc 1–5 file; request JSON (không có file) của endpoint ghi kết quả không còn hợp lệ.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - ATTP ghi kết quả bằng file và tóm tắt (Priority: P1)

Cán bộ ATTP của đơn vị nhận hồ sơ đưa biên bản kiểm tra lên, tóm tắt kết luận và (nếu có) chọn NCC vi phạm.

**Acceptance Scenarios**:

1. **Given** hồ sơ `UNDER_INSPECTION` có đợt `PLANNED`, **When** cán bộ ATTP gửi multipart `resultSummary` + 1–5 file, không có `atFaultSupplierIds`, **Then** 200, đợt `COMPLETED`, `overallConclusion = null`, `findings = []`, `attachments` gồm các file bước `INSPECTION_RESULT`.
2. **Given** như trên, **When** gửi thêm `atFaultSupplierIds = ["A","B"]` (đều thuộc danh sách `GET /:id/inspection-suppliers`), **Then** `findings` có 2 dòng `AT_FAULT`, `evidenceNote = null`.
3. **Given** không có file, 6 file, NCC trùng, NCC không phải UUID, **Then** 400 (trường `files` / `atFaultSupplierIds`), không ghi gì, không lưu file.
4. **Given** NCC không thuộc danh sách NCC của hồ sơ, **Then** 400 tại `atFaultSupplierIds.<index>`, file vừa upload bị xóa.
5. **Given** body còn `overallConclusion` hoặc `findings`, **Then** 400 (trường không được hỗ trợ).
6. **Given** đợt đã có kết quả hoặc hồ sơ không ở `UNDER_INSPECTION`, **Then** 409 như cũ, file vừa upload bị xóa.

### User Story 3 - ATTP lập đoàn kiểm tra bằng danh sách người (Priority: P1)

Cán bộ ATTP nhập từng người trong đoàn (họ và tên, chức vụ), bấm thêm người khi cần; không nhập thời gian kiểm tra.

**Acceptance Scenarios**:

1. **Given** hồ sơ `AUTHORITY_ACKNOWLEDGED`, **When** gửi `members = [{fullName: "Nguyễn Văn An", jobTitle: "Trưởng đoàn"}, {fullName: "Trần Thị Bình", jobTitle: "Cán bộ Trạm Y tế"}]`, **Then** 201, hồ sơ `UNDER_INSPECTION`, response có `members` đúng thứ tự, `teamDescription = null`, `scheduledAt` = thời điểm lập.
2. **Given** `members` rỗng, quá 20 người, thiếu/trống họ tên hoặc chức vụ, chuỗi quá 150 ký tự, **Then** 400 tại `members` / `members.<i>.fullName` / `members.<i>.jobTitle`, không ghi gì.
3. **Given** body cũ có `teamDescription` hoặc `scheduledAt`, **Then** 400 (trường không được hỗ trợ).
4. **Given** người báo (PH/GVCN) xem chi tiết hồ sơ, **Then** không có `members` lẫn `teamDescription`; BGH/ATTP/System Admin thấy `members`.
5. **Given** đợt cũ có `teamDescription`, **Then** vẫn trả `teamDescription` và `members = []`.
6. **Given** hồ sơ đã có đoàn (`UNDER_INSPECTION` trở đi), **When** lập đoàn nữa, **Then** 409; `allowedActions` không còn `PLAN_INSPECTION`.
7. **Given** hồ sơ `UNDER_INSPECTION`, đoàn chưa có kết quả, **When** `PATCH /:id/inspections/:inspectionId` với `members` mới, **Then** 200, response trả `members` mới, trạng thái hồ sơ không đổi.
8. **Given** hồ sơ không ở `UNDER_INSPECTION` hoặc đoàn đã có kết quả, **When** sửa đoàn, **Then** 409; đoàn không thuộc hồ sơ → 404; không phải cán bộ ATTP đơn vị nhận → 403/404 như các thao tác khác.

### User Story 2 - Chế tài NCC vẫn dựa trên NCC vi phạm (Priority: P1)

**Acceptance Scenarios**:

1. **Given** NCC A được chọn vi phạm ở đợt X, **When** cán bộ ATTP đề nghị `LOCK_ACCOUNT` cho A với `inspectionId = X`, **Then** tạo được yêu cầu như trước.
2. **Given** NCC B không được chọn vi phạm ở đợt X, **When** đề nghị `LOCK_ACCOUNT` cho B với đợt X, **Then** 409 như trước.

### Edge Cases

- Kết quả cũ (có `overallConclusion`, finding `CLEARED`/`INCONCLUSIVE`, ghi chú) vẫn đọc và hiển thị như cũ.
- Hai cán bộ ghi kết quả cùng một đợt: một bên thành công, bên kia 409 (giữ `updateMany … WHERE status = 'PLANNED'`).
- Vai trò/quyền sai bị chặn trước khi upload (giữ như PR-G).

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Migration mới MUST thay CHECK `food_safety_inspections_result`: `PLANNED` ⇒ `result_summary`, `overall_conclusion`, `recorded_by_user_id`, `completed_at` đều `NULL`; `COMPLETED` ⇒ `result_summary` không rỗng, `recorded_by_user_id`, `completed_at` `NOT NULL`, `overall_conclusion` tùy chọn. Không sửa migration cũ, không đổi dữ liệu.
- **FR-002**: Body ghi kết quả MUST là `{ resultSummary (10–4000), atFaultSupplierIds? (UUID, 0–50, không trùng; multipart: chuỗi JSON mảng, chuỗi rỗng = không có), files (1–5, bắt buộc) }`; không nhận `overallConclusion`, `findings`.
- **FR-003**: Service MUST kiểm tra mỗi NCC trong `atFaultSupplierIds` thuộc danh sách NCC của hồ sơ (như `GET /:id/inspection-suppliers`), ghi kết quả với `overall_conclusion = NULL`, tạo finding `AT_FAULT` cho từng NCC và file `INSPECTION_RESULT` trong cùng transaction; luật trạng thái, khóa dòng, 409 và chuyển hồ sơ sang `INSPECTION_COMPLETED` giữ nguyên.
- **FR-004**: Response ghi kết quả và chi tiết hồ sơ MUST giữ nguyên hình dạng.
- **FR-005**: Quyền, phạm vi và luồng chế tài NCC MUST giữ nguyên.
- **FR-006**: Đoàn kiểm tra MUST không đổi schema: thành viên lưu trong `food_safety_inspections.team_description` dạng chuỗi JSON mảng `[{ fullName, jobTitle }]` theo thứ tự nhập; đọc lại bằng một helper dùng chung (`src/utils/inspection-team.ts`) cho module đợt kiểm tra và chi tiết hồ sơ.
- **FR-007**: Body lập đoàn MUST là `{ members: [{ fullName, jobTitle }] }` (1–20 người, mỗi trường 1–150 ký tự sau cắt khoảng trắng); không nhận `teamDescription`, `scheduledAt`. Service MUST tạo đợt với `scheduled_at` = thời điểm lập và `team_description` = JSON thành viên theo thứ tự nhập; luật trạng thái giữ nguyên.
- **FR-009**: Mỗi hồ sơ MUST chỉ có một đoàn kiểm tra mới: lập đoàn chỉ khi `AUTHORITY_ACKNOWLEDGED` (khóa dòng hồ sơ như cũ nên hai yêu cầu đồng thời chỉ một bên thành công); `UNDER_INSPECTION` → 409.
- **FR-010**: `PATCH /api/food-safety-incidents/:id/inspections/:inspectionId` (quyền `food_safety_inspection.manage`, cán bộ ATTP đơn vị nhận) MUST nhận body như lập đoàn và thay thành viên đoàn khi hồ sơ `UNDER_INSPECTION` và đoàn `PLANNED`; khác → 409 (404 nếu đoàn không thuộc hồ sơ).
- **FR-011**: `allowedActions` của cán bộ đơn vị nhận MUST là `PLAN_INSPECTION` (`AUTHORITY_ACKNOWLEDGED`), `RECORD_INSPECTION_RESULT` + `UPDATE_INSPECTION_TEAM` (`UNDER_INSPECTION`), `CLOSE` (`INSPECTION_COMPLETED`).
- **FR-008**: Response lập đoàn, ghi kết quả và chi tiết hồ sơ (projection đầy đủ) MUST có `members` (đợt cũ `[]`) và `teamDescription` (`null` với đoàn mới, mô tả tự do với đợt cũ); projection người báo MUST không có `members` lẫn `teamDescription`.

### Key Entities

- **FoodSafetyInspection**: đoàn (đợt) kiểm tra; đoàn mới lưu thành viên (họ và tên, chức vụ) dạng JSON trong `team_description`, `scheduled_at` = lúc lập; kết quả mới gồm tóm tắt + file, không có kết luận chung.
- **FoodSafetyInspectionSupplierFinding**: với kết quả mới, chỉ là danh sách NCC vi phạm (`AT_FAULT`).

## Success Criteria _(mandatory)_

- **SC-001**: Unit test validation (file bắt buộc, NCC vi phạm, trường cũ bị từ chối) và service (finding `AT_FAULT`, `overallConclusion = null`, NCC ngoài danh sách) qua; `npm run validate` và `npm run test:unit` qua.
- **SC-003**: Unit test validation lập đoàn (thành viên hợp lệ/không hợp lệ, body cũ bị từ chối), service (JSON thành viên đúng thứ tự, `scheduledAt` = lúc lập), helper đọc/ghi (JSON ↔ mô tả tự do cũ) và projection (người báo không thấy `members`) qua.
- **SC-002**: Migration test chứng minh `COMPLETED` không có `overall_conclusion` được nhận và `PLANNED` có `overall_conclusion` vẫn bị chặn (chạy trên PostgreSQL local khi được phép, hoặc CI).
