# Spec: Báo "Không còn duyệt được" cho yêu cầu điều chỉnh chờ duyệt (BC-04)

## Bối cảnh

Yêu cầu điều chỉnh gửi trong hạn vẫn nằm ở trạng thái Chờ duyệt cho tới khi có người xử lý. Trong lúc chờ, bước sau có thể đã chạy (lô đã xuất nấu, mẫu đã huỷ, bản ghi đã có phiên bản mới...). Hiện người duyệt chỉ biết điều này khi bấm Duyệt và nhận lỗi 409; danh sách vẫn hiện yêu cầu như còn duyệt được. Ngày 21/12/2026 chủ dự án yêu cầu hiện rõ "Không còn duyệt được" kèm lý do.

## Yêu cầu

- FR-001: Phản hồi của danh sách, chi tiết và lịch sử yêu cầu điều chỉnh có thêm `approvalBlockedReason`: với yêu cầu `PENDING` mà nếu duyệt lúc này sẽ bị chặn, đây là đúng câu lỗi mà thao tác Duyệt trả về; ngược lại là `null`.
- FR-002: Điều kiện dùng để tính `approvalBlockedReason` là chính các kiểm tra của thao tác Duyệt (cùng một hàm), đọc không khoá dòng. Không có điều kiện mới, không đổi điều kiện cũ.
- FR-003: Khi `approvalBlockedReason` khác `null`, `allowedActions` bỏ `APPROVE` nhưng giữ `REJECT` (người duyệt) và `WITHDRAW` (người gửi).
- FR-004: Thao tác Duyệt giữ nguyên hành vi: vẫn kiểm tra lại dưới khoá trong transaction và trả 409 nếu bị chặn.
- FR-005: Không tự đổi trạng thái yêu cầu (không thêm trạng thái hết hạn hay tự huỷ); người duyệt từ chối hoặc người gửi rút như trước.
- FR-006: Kiểm tra theo người xem (không tự duyệt yêu cầu của mình, quyền duyệt) không nằm trong `approvalBlockedReason`; vẫn do `allowedActions` thể hiện.

## Ngoài phạm vi

- Hạn 2 ngày chỉ áp dụng lúc gửi, không áp dụng lúc duyệt: giữ nguyên.
- Bộ đếm `summary` vẫn đếm mọi yêu cầu `PENDING`.
- Không migration, không đổi schema Prisma, không đổi payload băm.

## Tiêu chí chấp nhận

- SC-001: Test `record-correction`: yêu cầu kiểm nhận Đạt -> Không đạt chờ duyệt; khi lô vào mẻ nấu, chi tiết trả lý do "đã xuất nấu", `allowedActions` của BGH chỉ còn `REJECT`, của người gửi còn `WITHDRAW`; Duyệt trả 409; Từ chối vẫn được và lý do về `null`.
- SC-002: Màn duyệt của BGH hiện nhãn "Không còn duyệt được" kèm lý do và ẩn nút Duyệt (PR FE riêng).
