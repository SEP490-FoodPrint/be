# Plan: Lõi kiểm chứng blockchain dùng chung (đợt 1)

## Cách tiếp cận

Tách phần "đọc kết quả có nghĩa là gì" ra khỏi phần "đi đọc". Một module thuần nhận vào những gì một lượt kiểm chứng đã đọc được (hash dựng lại, hash trên chain, bản sao hash trong DB, trạng thái giao dịch) và trả về kết luận. Service giữ toàn bộ I/O.

Lý do: ba nơi đang tự định nghĩa "đã kiểm chứng" theo cách riêng. Khi từ vựng nằm ở một chỗ, `POST …/verify`, trang chuỗi bằng chứng và `lookup` không thể nói ngược nhau nữa. Module thuần cũng test được không cần Prisma hay RPC.

## Tệp

### Mới

- `src/modules/blockchain-proof/blockchain-proof.verification.ts` — `DataResult` (7 giá trị), `TransactionCheck`, `DataVerification`, `classifyData`, `classifyTransaction`, `storedStatus`, `worstDataResult`, `isViolation`, `unreadableResult`, `unverifiable`, `ChainReadCache`.
- `tests/blockchain-proof-verification.test.ts` — 21 test thuần.

### Sửa

- `blockchain-proof.service.ts`
  - `verifyRow`: thay toàn bộ khối phân loại bằng `classifyData`; thêm đọc giao dịch qua `chain.lookup`; nhận thêm tham số `cache`.
  - `rebuild`: thêm tham số ra `meta` để báo lượt đó dựng từ dữ liệu sống hay chỉ băm lại ảnh chụp.
  - `buildChain`: tạo một `ChainReadCache` cho mỗi lượt; gắn `verification` cho cả node không kiểm chứng được (`unreadableResult`) và node bị chặn bởi lỗi 409 (`unverifiable`).
  - `trace`: dùng chung một `ChainReadCache` cho tối đa 60 proof của một lượt.
- `blockchain-proof.response.dto.ts` — thêm `verification?: DataVerification`.
- `tests/blockchain-proof.test.ts` — 5 test mới, 1 test cũ sửa theo nghĩa mới.
- `docs/AUTHORIZATION.md` — ghi lại 7 giá trị và cách map xuống enum DB.

## Quyết định thiết kế

### Giữ nguyên cột DB, mở rộng ở tầng API

Không thêm giá trị vào enum `verification_status`. Lý do: thêm giá trị vào enum PostgreSQL là migration không thể đảo, và ba giá trị mới (`PENDING`, `MISSING_PROOF`, `NOT_ANCHORED`) mô tả **sự thiếu vắng** một bằng chứng dùng được — không có dòng nào để ghi chúng lên. `storedStatus` trả `null` cho đúng ba giá trị đó và service bỏ qua việc ghi.

Đổi lại, cột DB mất thông tin so với phản hồi API. Đó là đánh đổi có ý thức: cột dùng để lọc và báo cáo, `verification` dùng để giải thích cho người đọc.

### Đối chiếu giao dịch lấy hash từ chain, không lấy từ DB

`classifyTransaction` nhận `expected.dataHash = onChainHash`, không phải `row.dataHash`. Nếu lấy bản sao trong DB thì một bản sao bị sửa sẽ làm giao dịch thành `WRONG_RECORD` → `INVALID_PROOF`, tức là lại tố cáo sai lần nữa — đúng cái lỗi V1 nhưng đi đường khác.

### `ChainReadCache` chỉ sống trong một lượt

Một bằng chứng nguồn được nhiều mẻ nấu dùng chung sẽ bị đọc lại nhiều lần trong cùng một lượt trace. Memo theo lượt bỏ được phần lặp đó. Không cache giữa các request: một lượt kiểm chứng phải thật sự đọc chain ít nhất một lần, nếu không thì nó không còn là kiểm chứng.

### Không ghi khi không có kết luận lưu được

`persist && stored !== null`. Trước đây mọi lượt đều ghi; giờ một lượt không đi tới kết luận lưu được thì không để lại dấu trong DB, tránh ghi đè một kết quả cũ còn giá trị bằng một kết quả rỗng.

## Thứ tự làm

1. Module thuần + test thuần (không phụ thuộc gì, chạy được ngay).
2. DTO.
3. `rebuild` nhận `meta`.
4. `verifyRow` dùng lõi chung.
5. `buildChain` và `trace` truyền cache.
6. Test service, sửa test cũ theo nghĩa mới.
7. Tài liệu.

## Rủi ro

- **Test cũ đổi kỳ vọng.** Câu "Hash trên blockchain khác hash đã lưu trong hệ thống" không còn tồn tại — đó chính là nhánh so sai. Test cũ phải sửa, và việc sửa một test đang xanh cần nói rõ lý do, nên lý do được viết thành comment ngay tại chỗ.
- **Thêm một lượt đọc chain mỗi proof** (`chain.lookup`). Với trace 60 proof là tối đa 120 lượt đọc, giảm bớt nhờ memo. Chỉ đọc giao dịch khi contract có bản ghi, nên trường hợp mồ côi không tốn thêm.
- **`rebuild` có tham số ra.** Không thuận quy ước, nhưng rẻ hơn nhiều so với đổi 10 điểm `return` sang trả về cặp giá trị, và chỉ có một nơi gọi.

## Không làm ở đợt này

Kiểm chứng liên kết đọc từ chain, so tập quan hệ, tổng hợp 4 chiều cho cả chuỗi, `lookup` và `publicView` chuyển sang lõi chung. Tất cả thuộc đợt 2.
