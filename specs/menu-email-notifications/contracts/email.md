# Email contract

Không thêm/chỉnh hợp đồng HTTP. Bốn đường submit hiện hành phải enqueue sau thay đổi trạng thái trong cùng transaction; quyết định duyệt/yêu cầu sửa cũng enqueue trước commit. Dispatcher chỉ thấy row đã commit.

Mail BGH có tên người nhận, trường, tuần, khối, người lập, thời điểm/phiên bản và link `/school/menu-approval?week=<YYYY-MM-DD>`. Link phải khớp router FE trước khi triển khai.

Mail quyết định giữ feedback và link planning; mail bếp khi APPROVED link tới lịch thực đơn. Reminder giữ thời gian và nội dung hiện có, thêm BGH khi còn pending. Nội dung động escape qua branded-email.

Provider idempotency: menu-email/UUID; registration-review/UUID và complaint-email/UUID giữ nguyên. CLI `email:outbox:status -- UUID`, `email:outbox:retry -- UUID` giữ các guard remote/24h.
