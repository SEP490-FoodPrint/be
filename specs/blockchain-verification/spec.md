# Spec: Lõi kiểm chứng blockchain dùng chung

## Bối cảnh

Hiện mỗi nơi tự định nghĩa "đã kiểm chứng" theo cách riêng: `POST …/verify`, trang chuỗi bằng chứng và `lookup` dùng ba đoạn logic khác nhau. Cột `verification_status` trong DB chỉ có 4 giá trị (`NOT_VERIFIED | VERIFIED | MISMATCH | FAILED`), không phân biệt được "RPC chết" với "dữ liệu bị sửa" — hai việc có ý nghĩa pháp lý hoàn toàn khác nhau.

Đợt 1 giải quyết phần kiểm chứng **dữ liệu của một bằng chứng**. Kiểm chứng liên kết và tổng hợp 4 chiều cho cả chuỗi thuộc đợt 2.

## Vấn đề phải sửa

### V1 — So sai đối tượng (dừng sớm)

`verifyRow` hiện so theo thứ tự:

1. `onChainHash === null` → MISMATCH
2. `onChainHash ≠ dataHash` (bản sao trong DB) → **MISMATCH, dừng tại đây**
3. `recomputed ≠ onChainHash` → MISMATCH
4. còn lại → VERIFIED

Bước 2 là lỗi. Nếu ai đó sửa **bản sao hash trong DB** mà không sửa dữ liệu nghiệp vụ, hệ thống báo MISMATCH — tức là tố cáo dữ liệu bị sửa, trong khi dữ liệu còn nguyên. Ngược lại nếu kẻ tấn công sửa cả dữ liệu lẫn bản sao hash cho khớp nhau, bước 2 vẫn so bản sao với chain nên vẫn phát hiện được — nhưng thông điệp trả về sai bản chất.

Blockchain là nguồn đáng tin duy nhất. Phải so **hash dựng lại từ dữ liệu hiện tại** với **hash trên chain**, không bao giờ so với bản sao trong DB. Bản sao lệch là một phát hiện riêng (`storedHashDiverged`), không phải kết luận dữ liệu bị sửa.

### V2 — Không kiểm giao dịch neo

`verifyRow` chỉ đọc `getHash(recordId)`. Nếu `transaction_hash` lưu trong DB bị đổi sang một giao dịch khác (giao dịch thật, đã mined, nhưng ghi bản ghi khác hoặc gửi tới hợp đồng khác), `verifyRow` vẫn trả VERIFIED vì hash trong contract vẫn đúng. Đường dẫn explorer khi đó dẫn người xem tới một giao dịch không liên quan.

`chain.lookup(txHash)` đã có sẵn (do BC-01 thêm) và trả về `toContract` + log `HashConfirmed` đã decode. Phải dùng nó.

### V3 — Lỗi hạ tầng bị đọc thành vi phạm

Khi RPC không kết nối được, outcome hiện tại là `FAILED` với câu "Không kết nối được blockchain" — đúng, nhưng `FAILED` cũng được dùng cho "không tải được tài liệu để đối chiếu". Phía đọc không tách được hai nhóm, và không có giá trị nào nói "chưa kiểm chứng được" một cách rõ ràng.

## Giải pháp

### 7 giá trị `DataResult` trong phản hồi API

| Giá trị         | Nghĩa                                                                     | Lưu vào DB |
| --------------- | ------------------------------------------------------------------------- | ---------- |
| `MATCH`         | Dữ liệu khớp bản ghi trên chain                                           | `VERIFIED` |
| `MISMATCH`      | Dữ liệu hiện tại khác dữ liệu đã neo                                      | `MISMATCH` |
| `INVALID_PROOF` | Bằng chứng trên chain không hợp lệ (không có bản ghi, hoặc giao dịch sai) | `MISMATCH` |
| `UNVERIFIABLE`  | Chưa kiểm chứng được (RPC chết, không dựng lại được dữ liệu)              | `FAILED`   |
| `PENDING`       | Đang chờ ghi lên chain                                                    | không lưu  |
| `MISSING_PROOF` | Thiếu bằng chứng cho công đoạn                                            | không lưu  |
| `NOT_ANCHORED`  | Công đoạn chưa tới mốc niêm phong                                         | không lưu  |

Ba giá trị cuối mô tả **sự thiếu vắng** một bằng chứng dùng được, nên không có dòng nào để ghi và không lưu gì.

### Thứ tự phân loại (`classifyData`)

1. `chainUnreachable` → `UNVERIFIABLE`
2. không dựng lại được dữ liệu → `UNVERIFIABLE`
3. không có bản ghi trên chain → `INVALID_PROOF`
4. giao dịch neo sai (`MISSING` / `WRONG_CONTRACT` / `WRONG_RECORD`) → `INVALID_PROOF`
5. `recomputed ≠ onChain` → `MISMATCH` kèm danh sách trường đã đổi
6. còn lại → `MATCH`, kèm `storedHashDiverged` nếu bản sao trong DB lệch

Thứ tự này là toàn bộ nội dung của V1 và V2: bước 5 so với chain chứ không so với DB, và bước 4 chặn trước bước 5.

### `basis`: đối chiếu trên dữ liệu sống hay trên ảnh chụp

Với hồ sơ đăng ký đã nộp lại, `rebuild` chỉ có thể băm lại ảnh chụp đã lưu, không có dữ liệu sống để dựng. Một lượt kiểm chứng như vậy chứng minh ít hơn, nên phải nói rõ là `SNAPSHOT` thay vì `LIVE_DATA`.

## Tiêu chí nghiệm thu

- **TC1** Bản sao hash trong DB bị sửa, dữ liệu nghiệp vụ còn nguyên → `MATCH`, `storedHashDiverged = true`, DB ghi `VERIFIED`, câu trả về nói rõ là bản sao bị sửa chứ không phải dữ liệu.
- **TC2** Dữ liệu nghiệp vụ bị sửa → `MISMATCH`, câu trả về liệt kê tên trường đã đổi.
- **TC3** RPC không kết nối được → `UNVERIFIABLE`, DB ghi `FAILED`, **không** phải `MISMATCH`.
- **TC4** Contract không có bản ghi cho `recordId` → `INVALID_PROOF`.
- **TC5** `transaction_hash` trỏ tới giao dịch gửi hợp đồng khác → `INVALID_PROOF`, dù hash trong contract vẫn khớp.
- **TC6** `transaction_hash` trỏ tới giao dịch ghi bản ghi khác → `INVALID_PROOF`.
- **TC7** Giao dịch chưa mined → `PENDING` ở mức giao dịch, không kết luận dữ liệu sai.
- **TC8** Một bằng chứng nguồn dùng cho nhiều mẻ chỉ đọc chain một lần trong cùng lượt (`ChainReadCache`).
- **TC9** `worstDataResult` lấy giá trị nặng nhất; `MISMATCH` và `INVALID_PROOF` nặng hơn `MISSING_PROOF`, nặng hơn `UNVERIFIABLE`, nặng hơn `PENDING`, nặng hơn `NOT_ANCHORED`, nặng hơn `MATCH`.
- **TC10** Tài liệu hồ sơ lệch làm `verificationStatus` thành `MISMATCH` thì `dataResult` cũng phải thành `MISMATCH`, không được để hai giá trị nói ngược nhau.

## Ngoài phạm vi đợt này

- Kiểm chứng liên kết đọc từ chain, so tập quan hệ (`MISSING_LINK` / `EXTRA_LINK`).
- Tổng hợp 4 chiều cho cả chuỗi (`dataIntegrity` / `linkIntegrity` / `coverage` / `corrections`) và `chainResult`.
- `lookup` và `publicView` chuyển sang dùng lõi chung.

## Hạn chế đã biết (không sửa ở đây)

- `recordId = keccak256("foodprint:blockchain_proofs:" + proofId)` gắn với id hàng trong DB, không gắn với nội dung nghiệp vụ. Nếu hàng bị xoá và tạo lại với id mới thì bằng chứng cũ thành mồ côi. Thiết kế lại `recordId` là việc riêng (BC-01 R3/B1).
- Chưa cảnh báo khi thời điểm neo lệch xa thời điểm nghiệp vụ (block time). Ghi vào phần rủi ro còn lại.
