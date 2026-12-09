# Feature Specification: Danh sách và tổng hợp yêu cầu điều chỉnh dữ liệu đã niêm phong

**Feature Branch**: `feat/record-correction-list-and-summary`

**Created**: 2026-12-09

**Status**: Đã chốt (09/12/2026)

**Input**: Phản hồi của chủ dự án khi xem màn "Duyệt điều chỉnh": danh sách khó dùng khi có hàng chục yêu cầu, và Ban Giám hiệu cần thấy việc cần xử lý ngay trên trang tổng quan.

## Bối cảnh

Spec `specs/blockchain-correction-workflow` (BC-04) đã có `GET /api/record-corrections` nhận `status`, `page`, `limit` và chỉ trả `hasNext`. Hệ quả:

- Màn duyệt không lọc được theo loại hay từ khoá trên **toàn bộ** danh sách, chỉ lọc được trong trang đang tải.
- Không biết tổng số yêu cầu nên không hiện được "Trang 2/5" và bộ đếm chờ duyệt phải đếm tối đa 100 bản ghi.
- Trang tổng quan trường (`/api/school-overview`) không cho biết còn bao nhiêu yêu cầu chờ duyệt.

## Yêu cầu

- **FR-001**: `GET /api/record-corrections` nhận thêm `kind` (`DELIVERY_INSPECTION` | `COOKING_BATCH`) và `q` (1 đến 100 ký tự sau khi bỏ khoảng trắng đầu cuối). Tham số lạ vẫn bị từ chối.
- **FR-002**: `q` không phân biệt hoa thường và khớp một trong: lý do, tên người gửi, số phiếu giao, tên NCC, mã mẻ, tên món của mẻ.
- **FR-003**: Phản hồi `pagination` có thêm `total` và `totalPages` (tối thiểu 1); `hasNext` tính từ `total`.
- **FR-004**: Phạm vi xem không đổi: người có quyền duyệt xem mọi yêu cầu của trường, người gửi chỉ xem yêu cầu của mình; bộ lọc mới áp dụng sau phạm vi này.
- **FR-005**: `GET /api/record-corrections/summary` trả số yêu cầu theo trạng thái (`byStatus`), số yêu cầu chờ duyệt theo loại (`pendingByKind`) và `oldestPendingAt` (null khi không có). Cùng quyền truy cập và phạm vi như danh sách; không trả nội dung yêu cầu.
- **FR-006**: `GET /api/school-overview` có thêm `corrections` (cùng dạng với FR-005 nhưng chỉ đếm yêu cầu chờ duyệt của trường). Giá trị `null` khi tài khoản không có quyền `record_correction.approve`, theo cách các khối khác của trang tổng quan ẩn khi thiếu quyền.

## Ngoài phạm vi

Không đổi nghiệp vụ duyệt, không migration, không đổi DB. Bản ghi mẻ nấu hiển thị tên món kèm mã mẻ như hiện tại.

## Tiêu chí nghiệm thu

- Lọc theo loại và từ khoá đúng trên toàn bộ danh sách, không chỉ trang đầu.
- `total`, `totalPages` đúng khi có nhiều hơn một trang.
- Tài khoản không có quyền duyệt không thấy `corrections` ở trang tổng quan và không đếm được yêu cầu của người khác.
