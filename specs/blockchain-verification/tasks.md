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

---

## Đợt 2a

### T9 — `summariseChain` — xong

Hàm thuần gộp node thành bốn chiều và một `chainResult`. Nhận `ChainNodeView` (tập con của DTO) nên test được không cần Prisma.

### T10 — `verification` trong DTO chuỗi — xong

`BlockchainProofChainResponseDTO.verification: ChainSummary`. `intact` giữ nguyên nghĩa cũ, có chú thích nói rõ `chainResult` là giá trị nên đọc.

### T11 — Lọc cho route công khai — xong

`corrections[].recordId → null`; `publicVerification` bỏ tên cột đã đổi và câu liệt kê chúng.

### T12 — Test — xong

11 test mới trong `tests/blockchain-proof-verification.test.ts` (tổng 32), phủ TC11–TC15.

---

## Đợt 2b

### T13 — Hash nguồn đọc từ contract — xong

`classifyLink` nhận `sourceOnChainHash` và so hash Include với nó. `verifyLinks` trong service đọc `getHash(proofRecordId(sourceProofId))` qua `ChainReadCache` của cùng lượt, rồi thay kết quả cấu trúc bằng kết quả đã kiểm chứng. Lượt không `verify=true` để `sourceOnChainHash = null` và `live = false`.

### T14 — `WRONG_SOURCE` — xong

`sourceOf` tìm bằng chứng theo proof id nhưng trước đây không kiểm bằng chứng đó có thuộc đúng bản ghi nguồn hay không, nên một proof id trỏ sang bằng chứng của bản ghi khác vẫn qua nếu hash trùng. `check` nay nhận `expectedRecordId` và so `source.recordId` với nó.

### T15 — `supersededBy` — xong

Nếu bản ghi nguồn có phiên bản mới hơn phiên bản được pin, liên kết **vẫn hợp lệ** và trả thêm `{ proofId, version }`. Pin một phiên bản cũ là đúng, và điều chỉnh không phải vi phạm.

### T16 — DTO liên kết — xong

`ProofLinkCheckDTO` thêm `result`, `reason`, `sourceKind`, `sourceRecordId`, `sourceProofId`, `sourceVersion`, `includedHash`, `sourceOnChainHash`, `supersededBy`, `live`; giữ `field`, `status`, `sourceState` để giao diện hiện tại không vỡ.

### T17 — `summariseChain` đọc kết quả liên kết — xong

`linkIntegrity` thêm `unverifiable`. `MISMATCH` và `WRONG_SOURCE` là vi phạm; `SOURCE_PENDING` / `SOURCE_MISSING` / `UNVERIFIABLE` giữ chuỗi ở `PARTIALLY_VERIFIED`; `VERIFIED` nay đòi `unverifiable === 0`.

### T18 — Test — xong

8 test mới trong `tests/blockchain-proof-verification.test.ts` (tổng 40), phủ TC16–TC20. 2 test mới ở tầng service: liên kết đứt khi contract giữ hash nguồn khác dù hai bản sao trong DB vẫn trùng nhau; và lượt không `verify=true` không bao giờ nhận là đã kiểm. 1 test cũ đổi kỳ vọng (xem spec).

---

## Đợt 2c

### T19 — `compareRelationSet` — xong

So tập quan hệ snapshot đã neo với tập nghiệp vụ hiện tại → `MISSING_LINK` / `EXTRA_LINK`. Áp dụng cho (mẻ → lô) và (bữa → mẻ). `actual: null` trả rỗng để không biến "chưa đọc được" thành một loạt vi phạm.

### T20 — `batchLots` từ repository — xong

`mealSubjects` trả thêm `batchLots: Map<batchId, Set<lotId>>`. `lotDeliveries` làm phẳng quan hệ nên không dùng được cho việc này.

### T21 — `dataVerificationOf` dùng chung — xong

Tách khỏi `verifyRow` thành đường không ghi, không ném lỗi. `verifyRow` giữ các lỗi 409 của nó rồi gọi vào đây; `lookup` gọi trực tiếp.

### T22 — `verification` trong DTO của `lookup` — xong

Ba `checks` cũ giữ nguyên.

**Sửa lại mô tả trong đợt này** (câu cũ: "chúng chỉ so các bản sao bên trong hệ thống"): câu đó sai. Hai trong ba phép **có** đọc blockchain — phép `chain` so hash đã lưu với hash trong hợp đồng, phép `transaction` so sự kiện của giao dịch với hash đã lưu — nên một bản sao hash bị sửa thì chúng báo `FAIL`.

Điều không phép nào trong ba làm được là **băm lại dữ liệu nghiệp vụ đang sống**. Cả ba chỉ đối chiếu những thứ đã niêm phong với nhau: snapshot, hash đã lưu, giao dịch. Nên nếu ai sửa bảng nghiệp vụ (phiếu giao, mẻ nấu) mà không chạm snapshot thì cả ba vẫn `PASS` — đó là khoảng trống mà `verification` lấp, vì `rebuild` đọc dữ liệu hiện tại.

Kết luận cũ ("không kiểm nào phát hiện được dữ liệu bị sửa sau khi neo") đúng; lý do tôi viết kèm thì sai, và nó đã lan sang mô tả PR và một câu trên giao diện.

### T23 — Test — xong

6 test mới trong `tests/blockchain-proof-verification.test.ts` (tổng 46), phủ TC23–TC25. 2 test mới ở tầng service cho `lookup` (TC26–TC28). Ba fake `chainSubjects` bổ sung `batchLots`.

## Hết BC-03

Không còn mục nào của kế hoạch BC-03 chưa làm, ngoài những phần mục 5.7 đã ghi là không thay đổi và các hạn chế nêu ở đầu spec.
