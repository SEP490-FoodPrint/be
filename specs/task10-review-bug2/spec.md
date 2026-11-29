# Feature Specification: Rà soát luồng Task 10 (BUG-2)

**Feature Branch**: `fix/task10-review-bug2`

**Created**: 2026-11-29

**Status**: Implemented (chờ review)

**Input**: Nguồn quyết định đầy đủ ở `.task_specs/BUG-2-task10-review.md` (thư mục gốc của dự án). Spec này tóm tắt yêu cầu phía Backend.

## Clarifications

### Session 2026-11-28/29

- Khóa sửa món khi món nằm trong ngày thực đơn `PENDING_APPROVAL` hoặc `APPROVED` có ngày ăn từ hôm nay; khóa toàn bộ, không có tạo bản sao.
- Nhãn món đang chờ chỉ đổi phần hiển thị (`waitingStage`), không thêm enum; tự đồng bộ bằng `POST /supply-rounds/sync`, `GET` giữ chỉ đọc.
- Giữ quy tắc: chỉ có bước NCC xác nhận bổ sung lưu mẫu khi chuyến có lượng lấy thêm > 0. Món Đợt 2 nấu riêng không cần bổ sung thì hệ thống tự duyệt; mẫu lấy từ tồn kho không tính là cần bổ sung.
- Kho chỉ duyệt/lập lại kế hoạch của đợt có ngày giao là hôm nay; hook tự động không bị giới hạn.
- Tiến độ duyệt của xe chưa có snapshot: chưa đến trường hoặc đã hủy theo cấu hình trường; LEGACY chỉ cho dữ liệu cũ đã qua kiểm tra.
- Ngày D đang chạy quy trình suất ăn: từ khi có đơn đồ tươi Đợt 1 (khác DRAFT/CANCELLED) đến khi mọi bữa có suất của ngày D đã bàn giao; qua ngày D thì mở. Khóa số suất, khối, trạng thái lớp và tạo/import/sao chép lớp có suất > 0 của năm học chứa D, cả trường.
- Mail Đợt 2 nấu riêng gửi thẳng sau commit (giống mail duyệt thực đơn), có khóa chống trùng; Kho nhận một mail gộp theo lần lập mẻ; NCC nhận khi chuyến sang bước 3 hoặc sang bước 4 không qua bước 3.
- Màn đơn của kho lấy trạng thái "cần/không cần bổ sung" từ `GET /supply-rounds` (trường `sampleTopUp`) thay vì thêm vào `/supply-requests`.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Không sửa món đang dùng trong thực đơn đã chốt (Priority: P1)

**Acceptance Scenarios**:

1. **Given** món nằm trong ngày `APPROVED` hoặc `PENDING_APPROVAL` từ hôm nay, **When** lưu bất kỳ thay đổi nào, **Then** API trả 409 kèm ngày được sửa lại.
2. **Given** món chỉ còn trong ngày đã qua hoặc thực đơn nháp/cần chỉnh sửa, **When** lưu, **Then** thành công.

### User Story 2 - Kho thấy đúng tiến độ và chỉ xử lý đợt hôm nay (Priority: P1)

**Acceptance Scenarios**:

1. **Given** món còn chờ, **When** xem kế hoạch, **Then** món có `waitingStage` `DECLARE`/`DELIVER`/`RECEIVE`/`PLANNING` và danh sách NCC đang ở giai đoạn đó; món không chờ có danh sách rỗng.
2. **Given** đợt có ngày giao khác hôm nay, **When** gọi duyệt hoặc lập lại, **Then** API trả 409; `actionable = false`.
3. **Given** hook sau khai báo lô lỗi, **When** kho gọi `POST /supply-rounds/sync` cho đợt hôm nay, **Then** món đủ NCC khai báo được lập mẻ; gọi lại nhiều lần không lập trùng.

### User Story 3 - Không bắt kho duyệt khi không cần bổ sung lưu mẫu (Priority: P1)

**Acceptance Scenarios**:

1. **Given** món Đợt 2 nấu riêng lập xong không có dòng lấy thêm trên lô đang về của đợt, **When** lập mẻ, **Then** món `APPROVED`, mẻ mới `ROUND2_APPROVED`, phần gộp `APPROVED`, `topUpRequired = false`.
2. **Given** món có lượng lấy thêm, **When** lập mẻ, **Then** món chờ kho duyệt; sau khi duyệt, chuyến có lấy thêm sang `TOP_UP_PENDING`, chuyến không có sang `READY_TO_DISPATCH`.
3. **Given** chuyến không gắn món nào, **When** đợt còn món chưa duyệt, **Then** chuyến không tự nhảy bước.

### User Story 4 - Tiến độ duyệt xe đúng cấu hình (Priority: P2)

1. **Given** xe đồ tươi `PREPARING` chưa snapshot, **When** xem danh sách, **Then** tổng bộ phận bắt buộc theo cấu hình trường (mặc định 3).

### User Story 5 - Không đổi số suất lớp giữa quy trình suất ăn (Priority: P2)

1. **Given** ngày D đang chạy, **When** sửa số suất/khối/trạng thái hoặc tạo/import/sao chép lớp có suất > 0 của năm học chứa D, **Then** 409; đổi tên vẫn được; lớp năm học khác không bị chặn.

### User Story 6 - Mail thông báo Đợt 2 nấu riêng (Priority: P2)

1. **Given** có món mới chờ kho duyệt, **Then** Kho (quyền `cooking_plan.approve`) nhận một mail gộp E1.
2. **Given** chuyến sang `TOP_UP_PENDING`, **Then** NCC (quyền `delivery.manage`) nhận E2; sang `READY_TO_DISPATCH` không qua bước 3 thì nhận E3; NCC tự xác nhận lấy thêm thì không gửi.
3. **Given** email chưa cấu hình hoặc gửi lỗi, **Then** nghiệp vụ vẫn thành công, log không chứa địa chỉ email.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: `PUT /dishes/:id` MUST trả 409 khi món bị khóa; DTO món MUST có `editLock { locked, lockedUntil }`.
- **FR-002**: Tiến độ duyệt MUST dùng `resolveInspectionTiers` cho danh sách, chi tiết và quyết định duyệt.
- **FR-003**: Sửa số suất/khối/trạng thái và tạo/import/sao chép lớp có suất > 0 MUST bị chặn (409) khi năm học có ngày đang chạy; `GET /classes/meal-portion-lock?academicYear=` MUST trả trạng thái khóa.
- **FR-004**: Lượng lấy thêm MUST dùng một định nghĩa chung (`supply-round/top-up.ts`) cho danh sách lô của NCC, bước chuyển `TOP_UP_PENDING` và quyết định tự duyệt.
- **FR-005**: Món Đợt 2 nấu riêng không có lượng lấy thêm MUST được tự duyệt; `GET /supply-rounds` MUST trả `topUpRequired` từng món và `sampleTopUp` của đợt.
- **FR-006**: `GET /supply-rounds` MUST trả `waitingStage`, `waitingSuppliers` theo giai đoạn và `actionable`; `approve`/`retry` MUST trả 409 ngoài ngày giao hôm nay.
- **FR-007**: `POST /supply-rounds/sync` (quyền `cooking_plan.approve`) MUST chạy lại bước tự động cho đợt hôm nay và trả kế hoạch; ngày khác chỉ đọc.
- **FR-008**: Mail E1/E2/E3 MUST gửi sau commit, có khóa chống trùng, không làm hỏng nghiệp vụ.

## Success Criteria _(mandatory)_

- **SC-001**: Unit test cho từng FR qua; typecheck, ESLint, Prettier sạch trên file đã sửa; không lỗi mới trong `test:unit`.
- **SC-002**: Demo kịch bản 3.R (30/12): món cùng nguồn tự duyệt và NCC sang bước 4 không cần kho; món đổi nguồn chờ kho rồi sang bước 3.
