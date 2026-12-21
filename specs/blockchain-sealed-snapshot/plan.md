# Kế hoạch: niêm phong bản chụp đã mã hoá lên blockchain

1. Repo `blockchain` (PR riêng, nhánh từ `main`):
   - `contracts/FoodPrintSnapshotVault.sol` theo FR-001. Gọi registry qua interface `getHash`; bắt revert `RecordNotFound` để trả lỗi `RecordNotAnchored(recordId)`.
   - `scripts/deploy-vault.ts`: đọc địa chỉ registry từ `deployments/<network>/FoodPrintHashRegistry.json`, ghi `deployments/<network>/FoodPrintSnapshotVault.json` (cùng định dạng `contractName`, `chainId`, `address`, `abi`).
   - `test/FoodPrintSnapshotVault.ts`: các ca ở tiêu chí nghiệm thu.
   - README: lệnh `npm run deploy:vault:local`.
2. `src/utils/snapshot-seal.ts` (mới, hàm thuần cộng đọc cấu hình):
   - `loadSealConfig()`: đọc FR-003, trả `null` khi tắt;
   - `sealSnapshot(recordId, snapshot, config)`: canonical JSON → deflate → AES-256-GCM (AAD = `recordId`) → `blob` theo FR-002;
   - `openSealed(recordId, blob, config)`: tách `keyId`, chọn khoá (hiện tại hoặc cũ), giải mã, inflate, `JSON.parse`; lỗi bất kỳ trả `null`.
3. `src/utils/blockchain.ts`: `loadVaultDeployment()`, `getVaultInstance(provider, withSigner)` giống `getContractInstance`.
4. `blockchain-proof.service.ts`:
   - `ProofChain` thêm `seal(recordId, blob)` và `readSealed(recordId)`; `defaultChain` cài theo FR-004, FR-005;
   - `anchorVersion`: sau `markConfirmed`, gọi hàm nội bộ `sealConfirmed(row)` (FR-004), bọc try/catch, chỉ `warn`;
   - tách hàm `trustedBefore(row, onChainHash)`: trả `{ payload, source }` với `source` là `SNAPSHOT`, `SEALED` hoặc `null`; `ChainReadCache` nhớ kết quả `readSealed` theo `recordId` trong một lượt;
   - `dataVerificationOf`: tính `changedFields` từ `trustedBefore` (FR-008);
   - `differencesOf`: dùng `trustedBefore` thay cho kiểm tra `snapshot` trực tiếp, gắn `differencesSource` (FR-006, FR-007);
   - `lookupChecks`: thêm dòng `sealed` (FR-011).
5. `blockchain-proof.verification.ts`:
   - `DataVerification` thêm `differencesSource?: "SNAPSHOT" | "SEALED"`;
   - `publicVerification` bỏ khoá này (FR-009);
   - thêm lý do `SNAPSHOT_TAMPERED` cho FR-008.
6. Response DTO: thêm `differencesSource` vào DTO nội bộ; `BlockchainProofLookupCheckDTO.key` thêm `"sealed"` (trạng thái `SKIPPED` đã có sẵn).
7. `scripts/seal-backfill.ts` và script `blockchain:seal-backfill` trong `package.json` (FR-010). Dùng `prisma` và `defaultChain`, không đi qua HTTP.
8. `.env.example`: bốn biến FR-003, kèm chú thích "tắt khi để trống".
9. Test (thêm file mới vào `test:unit`):
   - `tests/snapshot-seal.test.ts`: mã hoá/giải mã khứ hồi, sai khoá, sai `recordId` (AAD), blob cắt cụt, khoá cũ qua `keyId`, cấu hình thiếu;
   - `tests/blockchain-proof.test.ts`: chain giả có `seal`/`readSealed`:
     - niêm phong sau khi xác nhận; lỗi niêm phong không đổi trạng thái;
     - `snapshot` bị sửa có bản mã: `differences` đúng, nguồn `SEALED`;
     - bản mã giả: `differences: null`;
     - dòng lý do không lấy từ `snapshot` chưa đối chiếu (FR-008);
     - công khai không có giá trị và không có `differencesSource`.
10. Kiểm tra local theo tiêu chí nghiệm thu:
    - deploy vault;
    - chạy niêm phong bù trên `foodprint_blockchain_demo`;
    - sửa DB và `snapshot`, xem phản hồi nội bộ và công khai.
