# Tasks: niêm phong bản chụp đã mã hoá lên blockchain

- [x] T001 Chủ dự án chốt D1–D6.
- [x] T002 `blockchain`: hợp đồng `FoodPrintSnapshotVault`, script deploy, test (PR riêng).
- [x] T003 `snapshot-seal.ts`: cấu hình, mã hoá, giải mã; test hàm thuần.
- [x] T004 `blockchain.ts`: nạp deployment vault và tạo instance.
- [x] T005 `ProofChain.seal` / `readSealed`; niêm phong sau `markConfirmed`, lỗi chỉ cảnh báo.
- [x] T006 `trustedBefore`; `differencesOf` và `changedFields` chỉ dùng nguồn đã đối chiếu chain (FR-006–FR-008).
- [x] T007 `differencesSource` trong DTO nội bộ; bỏ khỏi phản hồi công khai.
- [x] T008 Dòng kiểm tra `sealed` trong tra cứu bằng chứng.
- [x] T009 Script niêm phong bù `blockchain:seal-backfill`.
- [x] T010 `.env.example` và test service.
- [x] T011 Kiểm tra local theo tiêu chí nghiệm thu.
- [x] T012 FE: chú thích "Giá trị gốc khôi phục từ blockchain" (PR riêng ở `fe`).
