# Kế hoạch: nêu rõ dữ liệu đã thay đổi, kiểm chứng khi mở trang

1. `blockchain-proof.differences.ts` (mới, hàm thuần):
   - `payloadDifferences`: so sánh đệ quy; mảng ghép theo khoá định danh; tối đa 30 mục.
   - `describeDifferences`: nhãn tiếng Việt và định dạng giá trị; tên tra từ `Names`.
   - `publicDifferences`: bỏ giá trị và khoá, gộp dòng trùng.
   - `materialLotIds`: lô trong vật liệu phát suất cần tra tên.
2. `blockchain-proof.verification.ts`:
   - `DataVerification` thêm `differences?` và `differencesTruncated?`;
   - `publicVerification` dùng `publicDifferences`.
3. `blockchain-proof.service.ts`, `dataVerificationOf`:
   - sau `classifyData`, nếu là `MISMATCH` thì gọi `differencesOf`;
   - `differencesOf` kiểm tra mã băm của `snapshot` so với blockchain, so sánh, rồi tra tên qua `repo.lookupNames` có sẵn (gộp id của cả hai phía).
   - Mọi đường kiểm chứng dùng chung hàm này (verify, chuỗi, truy xuất ngược, lookup), nên không phải sửa từng nơi.
4. `meal-traceability.service.ts`: `verify=true` đi qua `cache.getOrSet` với TTL 60 giây (`PUBLIC_VERIFY_TTL_SECONDS`).
5. Test:
   - `tests/blockchain-proof-differences.test.ts` (mới, thêm vào `test:unit`);
   - `tests/blockchain-proof.test.ts`: hai ca verify;
   - `tests/meal-traceability.test.ts`: khoá cache và TTL.
