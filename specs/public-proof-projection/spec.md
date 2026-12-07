# Spec: Chuỗi bằng chứng trên trang không đăng nhập không mang id nội bộ

## Vấn đề

`/api/meal-traceability/grade` được mount **không có `authenticate`** (`src/routes/index.ts`) — đây là trang phụ huynh quét QR. Nó lấy chuỗi bằng chứng qua `publicGradeMealChain`, và hàm này chỉ xoá `lastError` trước khi trả về.

Từ BC-03 (specs/blockchain-verification), mỗi liên kết mang thêm `sourceRecordId` và `sourceProofId`; mỗi node mang `verification.changedFields`; cả chuỗi mang `verification.corrections[].recordId`. Không trường nào trong số đó bị lọc trên đường ra trang công khai.

`ProofLinkCheckDTO.sourceRecordId` có chú thích **"null on the public page"**. Không chỗ nào trong code thực thi cam kết đó. Đây là lỗi tôi tạo ra ở BC-03 đợt 2a/2b: phần lọc được viết trong `publicView`, nhưng đường của trang theo khối không đi qua `publicView`, và bản thân `publicView` chưa bao giờ lọc `links`.

## Những gì đang lộ

| Trường                                | Nội dung                                     |
| ------------------------------------- | -------------------------------------------- |
| `links[].sourceRecordId`              | UUID bản ghi nghiệp vụ mà tham chiếu trỏ tới |
| `links[].sourceProofId`               | UUID bằng chứng nguồn                        |
| `verification.changedFields`          | Tên cột đã thay đổi so với bản đã neo        |
| `verification.corrections[].recordId` | UUID bản ghi đã được điều chỉnh              |

Hai đường bị ảnh hưởng: `publicGradeMealChain` (trang theo khối, dùng bởi endpoint không auth ở trên) và nhánh `showOperational` của `publicMealAllocationChain` (trang theo lớp).

Đường `/public/schools/:code/grade-meals/:gradeId` đã gọi `publicView` nên không bị.

## Yêu cầu

**P1.** Id nội bộ, tên cột đã đổi và lỗi gửi không xuất hiện trên bất kỳ phản hồi nào không yêu cầu đăng nhập.

**P2.** Kết luận kiểm chứng **phải** sống sót qua phần lọc. Nếu lọc cả `chainResult` thì trang công khai không còn gì để hiện, và mục đích của trang là cho phụ huynh tự kiểm.

**P3.** Mã phiếu giao, mã mẻ và biển số là **một trục khác**. Trang theo khối và theo lớp được phép hiện chúng (quyết định sản phẩm đã có, xem chú thích `publicMealAllocationChain`); trang công khai hoàn toàn thì không. Thay đổi này không chạm vào trục đó.

## Thiết kế

Tách `publicView` thành hai hàm theo hai trục:

- `publicProofDetail(chain)` — lọc id nội bộ, `changedFields`, `lastError`. Áp dụng cho **mọi** đường không đăng nhập.
- `publicView(chain)` = `publicProofDetail` + xoá mã phiếu giao, mã mẻ, biển số.

Một tham chiếu vẫn đọc được mà không cần id: `field` và `sourceKind` nói nó trỏ tới công đoạn nào, `result` nói kết quả. Id chỉ thêm thứ mà người đọc trang công khai không dùng được và là khoá của các endpoint nội bộ.

## Không thay đổi

- Trục mã phiếu / mã mẻ / biển số (P3).
- Các endpoint có đăng nhập: `chain`, `gradeChain` giữ đủ id — đó là việc của trang nhân viên.
- `publicVerification` giữ nguyên cách làm; chỉ nay được gọi ở cả hai đường.

## Hạn chế

Tôi không chạy được endpoint thật (không có PostgreSQL nội bộ), nên bằng chứng cho lỗ này là đọc code cộng một test khẳng định chuỗi của nhân viên **có** id khác null trước khi lọc. Chưa có ai xác nhận bằng một request thật tới môi trường đang chạy.
