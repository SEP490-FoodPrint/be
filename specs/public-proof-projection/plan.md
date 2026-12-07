# Plan

## Tiếp cận

Hai hàm thuần trong `blockchain-proof.service.ts`, không đổi tầng nào khác. Phần lọc là phép biến đổi trên DTO phản hồi nên không cần repository, không cần truy vấn thêm.

Lý do tách thành hai hàm thay vì thêm một cờ: hai trục quyết định độc lập nhau, và một cờ boolean trên cùng một hàm sẽ lại dẫn tới việc một đường mới quên bật nó — đúng cách lỗi này đã xảy ra.

## Bước

1. `publicProofDetail(chain)`: `corrections[].recordId = null`; mỗi node `lastError = null`, `links[].sourceRecordId = null`, `links[].sourceProofId = null`, `verification → publicVerification(...)`.
2. `publicView(chain)` gọi `publicProofDetail` rồi xoá mã phiếu giao, biển số, mã mẻ.
3. `publicGradeMealChain` trả `publicProofDetail(chain)` thay vì chỉ xoá `lastError`.
4. Nhánh `showOperational` của `publicMealAllocationChain` trả `publicProofDetail(chain)`.
5. Test.

## Rủi ro

Giao diện đọc các trường bị lọc sẽ nhận `null` hoặc mảng rỗng. Đã kiểm trên `fe` tại commit `992097e`:

- `sourceRecordId`, `sourceProofId`: **không màn nào đọc**. Hai trường này mới có từ BC-03; giao diện chỉ dùng `result`, `sourceVersion`, `supersededBy`.
- `changedFields`: **có đọc**, nhưng chỉ ở `pages/SCHOOL/ReverseTrace` — màn của BGH, sau đăng nhập, và lấy dữ liệu từ `trace` / `lookup`. Thay đổi này chỉ chạm hai đường chuỗi công khai nên không ảnh hưởng. Trên đường `/public/schools/...` thì `publicVerification` đã làm rỗng `changedFields` từ trước, nên cũng không có gì mới.

Không có migration. Không chạm cơ sở dữ liệu.
