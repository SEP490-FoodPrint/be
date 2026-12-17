# Báo kết quả duyệt điều chỉnh cho người gửi

Nối tiếp `specs/blockchain-correction-workflow` (BC-04). Người gửi yêu cầu điều chỉnh dữ liệu đã niêm phong ở phía trường (kiểm nhận, lưu mẫu, phân bổ) không có màn hình nào cho biết BGH đã duyệt hay từ chối, và lý do từ chối chỉ BGH thấy. Người gửi vẫn sửa và gửi lại được trong thời hạn, nhưng không biết cần sửa gì và còn đến khi nào.

## Yêu cầu

- FR-001: Khi người duyệt (BGH với `record_correction.approve`, Quản trị NCC với `supplier_delivery_correction.approve`) duyệt hoặc từ chối một yêu cầu, hệ thống xếp một email vào `email_outbox` cho người gửi, trong cùng transaction với quyết định.
- FR-002: Email từ chối có quy trình, bản ghi, lý do điều chỉnh, người từ chối và lý do từ chối (`decisionNote`). Email duyệt nói dữ liệu đã cập nhật và bằng chứng blockchain phiên bản mới đang được ghi.
- FR-003: Email từ chối nêu hạn cuối gửi lại = mốc niêm phong + `CORRECTION_WINDOW_DAYS` (2 ngày), cùng mốc dùng khi tạo yêu cầu: kiểm nhận = lúc nhận hàng, lưu mẫu = lúc lấy mẫu, phân bổ = lúc bàn giao sớm nhất của bữa, mẻ nấu = lúc hoàn tất. Đã quá hạn thì báo hết thời hạn và liên hệ Ban giám hiệu. Không xác định được mốc (khai báo của NCC, kiểm nhận chưa có lúc nhận hàng) thì ghi "trong thời hạn cho phép".
- FR-004: Nút trong email mở màn làm việc của người gửi: kiểm nhận `/school/ingredient-inspection`, lưu mẫu `/school/samples`, phân bổ `/school/meal-allocation`, mẻ nấu `/school`, khai báo NCC `/supplier/record-corrections`.
- FR-005: Không gửi khi người gửi tự quyết định (Quản trị NCC tự sửa), người gửi không còn `ACTIVE` hoặc không có email hợp lệ. Rút yêu cầu (`WITHDRAWN`) không gửi email.
- FR-006: Khoá chống trùng `menu_event_key` = `record-correction/<id>/decision/<sha256(email)>`, tách với email báo BGH lúc tạo yêu cầu.

## Ngoài phạm vi

- Không đổi quy tắc gửi lại: bị từ chối không khoá bản ghi, chỉ chặn khi đang có yêu cầu `PENDING` hoặc đã quá thời hạn.
- Không thêm màn "Yêu cầu của tôi" ở FE.
- Không thêm migration.
