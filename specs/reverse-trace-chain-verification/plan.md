# Plan: Kết luận toàn phạm vi cho lượt truy xuất ngược

## Cách tiếp cận

Không viết logic mới. `summariseChain` và `verifyLinks` đã có từ BC-03; việc ở đây là gọi chúng trên đường `trace`, nơi bị bỏ sót.

## Thứ tự trong `trace`

Trước đây khối verify chạy **trước** khi dựng `links`, nên không có liên kết nào để kiểm lại. Nay:

1. dựng `lotDeliveries` và `traceBatchLots` từ `batchLinks`
2. `linkChecks(...)` với quan hệ nghiệp vụ
3. khối verify: `verifyRow` + `verifyLinks` cho từng bằng chứng, chung một `ChainReadCache`
4. dựng `proofs` (liên kết đã kiểm nếu có, nếu không thì bản cấu trúc)
5. `summariseChain(proofs)` → `verification.scope`

## Chi phí RPC

`verifyLinks` thêm một lượt đọc `getHash` cho mỗi liên kết có nguồn đã neo. Memo theo lượt gộp các liên kết trỏ về cùng một bằng chứng nguồn — trường hợp phổ biến nhất trong một lượt trace, vì nhiều mẻ cùng trỏ về một biên bản kiểm nhận. Không thêm truy vấn cơ sở dữ liệu nào: `batchLinks` đã được đọc.

## Rủi ro

- **`scope` tính trên `proofs` đã bị cắt trần.** Nếu phạm vi có hơn 60 bằng chứng đã neo, `scope` chỉ nói về phần được kiểm. `truncated` đã báo điều đó, nhưng hai trường phải được đọc cùng nhau — ghi rõ trong `docs/AUTHORIZATION.md`.
- **Một test cũ đổi kỳ vọng**: `deepEqual` trên toàn bộ `verification` không còn đúng vì có trường mới. Đổi sang kiểm từng trường và thêm kiểm `scope`.
