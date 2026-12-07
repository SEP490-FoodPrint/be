# Tasks: Lõi kiểm chứng blockchain dùng chung (đợt 1)

## T1 — Module thuần `blockchain-proof.verification.ts` — xong

- `DataResult` 7 giá trị, `VerificationBasis`, `TransactionCheck`, `DataVerification`.
- `classifyData` theo thứ tự: không đọc được chain → không dựng lại được dữ liệu → không có bản ghi trên chain → giao dịch sai → hash lệch → khớp.
- `classifyTransaction` đọc `{state, toContract, event}` thành một trong 6 giá trị.
- `storedStatus` map xuống enum DB, trả `null` cho ba giá trị không lưu.
- `worstDataResult`, `isViolation`, `unreadableResult`, `unverifiable`.
- `ChainReadCache` memo theo lượt cho cả `getHash` và `lookup`.

## T2 — `verification` trong DTO phản hồi — xong

`verification?: DataVerification` trong `BlockchainProofVersionResponseDTO`. Tuỳ chọn, nên chỉ xuất hiện khi thật sự có một lượt kiểm chứng — phía FE nhờ đó không hiện "đã kiểm chứng" cho dữ liệu chưa kiểm.

## T3 — `rebuild` báo cơ sở đối chiếu — xong

Tham số `meta?: { basis }`; nhánh hồ sơ đã nộp lại đặt `SNAPSHOT`.

## T4 — `verifyRow` dùng lõi chung — xong

- Bỏ khối `if/else` phân loại cũ (bao gồm nhánh so với bản sao trong DB).
- Thêm `chain.lookup(transactionHash)` khi contract có bản ghi, đối chiếu với `onChainHash`.
- `rebuild` lỗi → `recomputedHash = null` thay vì để lỗi nổi lên.
- Gấp kết quả tài liệu và ghi chú vào `verification` để hai giá trị không nói ngược nhau.
- Chỉ ghi DB khi `storedStatus` khác `null`.

## T5 — Cache theo lượt — xong

`buildChain` và `trace` mỗi lượt một `ChainReadCache`.

## T6 — Node không kiểm chứng được phải nói rõ là gì — xong

`buildChain` với `verify=true`: node chưa `CONFIRMED` nhận `unreadableResult(transactionStatus)`; node bị chặn bởi 409 nhận `unverifiable(message)`. Cả hai có `live: false`.

## T7 — Test — xong

- `tests/blockchain-proof-verification.test.ts`: 21 test, phủ TC1–TC10.
- `tests/blockchain-proof.test.ts`: thêm 5 test (bản sao hash bị sửa; giao dịch sai hợp đồng; giao dịch ghi bản ghi khác; chain không đọc được; node chưa neo trong chuỗi). Sửa 1 test cũ: nhánh "hash trên chain khác hash đã lưu" không còn, thay bằng kỳ vọng mới.
- Đăng ký file test mới vào `test:unit`.

## T8 — Tài liệu — xong

`docs/AUTHORIZATION.md`: 7 giá trị `DataResult`, cách map xuống enum DB, và việc giao dịch neo được đọc lại.

## Chưa làm (đợt 2)

- T9 kiểm chứng liên kết đọc từ chain.
- T10 so tập quan hệ (`MISSING_LINK` / `EXTRA_LINK`).
- T11 tổng hợp 4 chiều cho cả chuỗi và `chainResult`.
- T12 `lookup` và `publicView` chuyển sang lõi chung.
