# Spec: Trang truy xuất công khai hiện giá trị trước → sau khi dữ liệu bị sửa

## Bối cảnh

Theo `specs/verification-differences`, khi bằng chứng không khớp blockchain, trang truy xuất công khai (phụ huynh tra theo tên trường, không đăng nhập) chỉ nói phần nào bị sửa ("Số lượng giao của Gạo tẻ"), còn giá trị lúc niêm phong và hiện tại chỉ tài khoản có `traceability.verify` mới xem được. Ngày 22/12/2026 chủ dự án quyết định phụ huynh phải thấy cả giá trị, và chọn công khai cho mọi người (không cần đăng nhập), thay quyết định cũ (BC-05 Q4 về không công khai khối lượng không còn áp dụng cho phần "đã thay đổi gì").

## Yêu cầu

- FR-001: `publicVerification` giữ `differences[].before` và `differences[].after` như phản hồi nội bộ; mỗi thay đổi vẫn là một dòng (không gộp dòng trùng nhãn).
- FR-002: Vẫn bỏ khỏi phản hồi công khai: tên khoá payload (`differences[].field = null`), `changedFields`, câu lý do liệt kê tên cột, và `differencesSource`.
- FR-003: `differences = null` (không xác định được giá trị lúc niêm phong) và trường hợp không có `differences` giữ nguyên như cũ.

## Ngoài phạm vi

- Không đổi quyền của API kiểm chứng nội bộ, không thêm endpoint, không migration.
- FE không cần sửa logic: `ProofChanges` đã hiện giá trị khi API trả về.
- Các thông tin khác của trang công khai (định lượng mẻ ↔ lô, giá trị điều chỉnh hợp lệ) giữ nguyên.

## Tiêu chí chấp nhận

- SC-001: Test `blockchain-proof-differences`: `publicDifferences` giữ đủ các thay đổi với giá trị trước/sau và `field = null`; `publicVerification` giữ "15 kg" → "16 kg", `changedFields` rỗng, giữ `null` và không thêm khoá khi không có.
- SC-002: `npm run test:unit`, `npm run validate` đạt.
