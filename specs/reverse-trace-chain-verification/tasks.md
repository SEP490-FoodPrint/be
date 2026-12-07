# Tasks: Kết luận toàn phạm vi cho lượt truy xuất ngược

## T1 — Đảo thứ tự trong `trace` — xong

Dựng `links` trước khối verify, để có liên kết mà kiểm lại.

## T2 — Quan hệ nghiệp vụ cho `trace` — xong

`traceBatchLots` dựng từ `batchLinks` mà quá trình duyệt đã đọc; không thêm truy vấn. So tập quan hệ nhờ đó hoạt động cả ở `trace`, không chỉ ở API chuỗi.

## T3 — `verifyLinks` trong `trace` — xong

Chạy cho từng bằng chứng được kiểm, chung `ChainReadCache` của lượt. Hash Include nhờ đó so với hash của nguồn **trên contract** thay vì bản sao trong cơ sở dữ liệu — lỗi V4 của BC-03 còn sót ở đường này.

## T4 — `verification.scope` — xong

`summariseChain` trên danh sách `proofs`; null khi không `verify=true`.

## T5 — Test — xong

Mở rộng test `trace verify` có sẵn: bốn chiều, `chainResult`, và `notLinked` của fixture. Một `deepEqual` cũ đổi sang kiểm từng trường vì `verification` có trường mới.

## T6 — Tài liệu — xong

`docs/AUTHORIZATION.md`: `scope` và `truncated` phải đọc cùng nhau khi phạm vi vượt trần 60 bằng chứng.
