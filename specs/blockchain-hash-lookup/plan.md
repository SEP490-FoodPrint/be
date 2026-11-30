# Implementation Plan: Truy xuất ngược theo mã giao dịch blockchain

**Branch**: `feat/blockchain-hash-lookup` | **Spec**: [spec.md](./spec.md)

## Summary

Thêm một API đọc `GET /blockchain-proofs/lookup` vào module `blockchain-proof`. Repository tìm bằng chứng theo `transaction_hash` hoặc `record_id`, lọc theo phạm vi trường, và lấy các bằng chứng liên quan cùng bảng tên hiển thị. Service đối chiếu ba lớp (tái dùng `hashPayload`, `chain.read`, `chain.lookup`), dựng bản tóm tắt bằng một hàm thuần đặt trong file riêng `blockchain-proof.lookup.ts`. Không migration, không đổi contract, không đổi `verify`.

## Technical Context

- Express 4, TypeScript strict, Prisma 7, Zod 4. Không thêm thư viện.
- Tái dùng: `proofSelect`, `toVersion`, `scopeWhere`, `toDTO`, `proofRecordId`, `hashPayload`, `ProofChain`, `blockchainProofScope`.

## Constitution Check

- **I. Phân lớp**:
  - Truy vấn nằm trong `blockchain-proof.repository.ts`.
  - Dựng tóm tắt là hàm thuần trong `blockchain-proof.lookup.ts` (không Prisma).
  - Controller chỉ gọi service; validation bằng Zod `strictObject`.
- **II. Phân quyền**: `assertPermission(traceability.view)` và phạm vi trường từ `blockchainProofScope` (không lấy từ query). Mã ngoài phạm vi trả 404 như không tồn tại.
- **III. An toàn DB**: chỉ đọc. Không migration, seed, hay thao tác Azure.
- **IV. Transaction**: không ghi nên không cần transaction.
- **V. Hợp đồng HTTP**: endpoint mới, response dùng `sendSuccess`, thông điệp tiếng Việt, DTO response ở `blockchain-proof.response.dto.ts`.
- **VI. Spec-driven**: `specs/blockchain-hash-lookup/`.

Không có vi phạm.

## Research

### R1. Tìm một mã nằm ở hai cột

`transaction_hash` và `record_id` đều có unique index. Hai truy vấn `findFirst` lần lượt (giao dịch trước) rẻ hơn một `OR` và cho biết ngay `matchedBy`.

### R2. Phạm vi trên nhiều loại bằng chứng

`scopeWhere(kind, scope)` đã có cho từng loại. Tìm theo mã không biết trước `kind`, nên điều kiện là `OR` của `{ entityType, ...scopeWhere(kind) }` cho 5 loại (bỏ `registrations`). Vai hệ thống (`scope = null`) thì chỉ thêm `entityType ≠ REGISTRATION`. Cùng điều kiện này dùng cho `related`.

### R3. Ba lớp đối chiếu

| Lớp           | Cách làm                                                                             | Gọi RPC |
| ------------- | ------------------------------------------------------------------------------------ | ------- |
| `snapshot`    | `hashPayload(snapshot) === dataHash`                                                 | không   |
| `chain`       | `chain.read(proofRecordId(id))`, so với `dataHash`                                   | có      |
| `transaction` | `chain.lookup(transactionHash)`: `mined` và `blockNumber` bằng `block_number` đã lưu | có      |

Không giải mã input giao dịch (`confirmHash(recordId, dataHash)`): cần thêm một hàm vào `ProofChain` và vào wrapper `blockchain.ts`. Lớp `chain` đã chứng minh `getHash(record_id) = data_hash`, nên giải mã input chỉ thêm giá trị khi chống mã giao dịch bị gán nhầm bản ghi, mà `transaction_hash` đã duy nhất (unique index).

`verdict`: có `FAIL` → `MISMATCH`. Không có `FAIL`: chưa `CONFIRMED` → `NOT_ON_CHAIN`; RPC lỗi hay khác mạng/contract → `UNCHECKED`; còn lại `MATCH`. Khác mạng/contract dùng đúng điều kiện của `verifyRow` (`networkName` khác cấu hình, hoặc `contractAddress` khác contract cấu hình).

### R4. Tóm tắt đọc được

Mỗi loại payload (`DELIVERY_DECLARED`, `DELIVERY_INSPECTED`, `COOKING_COMPLETED`, `SAMPLE_STORED`, `SAMPLE_DISPOSED`, `MEAL_DISTRIBUTED`) có một nhánh trong `summarize(snapshot, names)`.

- Repository trả `names` là các `Map<id, name>` cho NCC, trường, nguyên liệu, món, lớp, người dùng, gom id từ `snapshot` bằng hàm thuần `collectNameIds(snapshot)`.
- Thiếu tên thì dùng 8 ký tự đầu của id.
- Chỉ các trường được chọn mới vào tóm tắt; không có biển số của phương tiện nào ngoài trường "Biển số xe" của đơn giao hàng, không có id người dùng.

### R5. Bước liên quan

- Bước trước: bằng chứng có `data_hash` nằm trong các hash tham chiếu của `snapshot` (`declarationHash`, `deliveryInspectionHash` của từng lô, `cookingCompletedHash` của mẫu lưu và của từng mẻ trong phát suất, `previousHash`). `data_hash` chưa có index; bảng nhỏ (một dòng cho mỗi bước niêm phong) nên chấp nhận.
- Cùng bản ghi: cùng `delivery_id` (cả khai báo lẫn kiểm nhận), `cooking_batch_id`, `retained_food_sample_id`, hoặc cùng `school_id` + `subject_date`, trừ chính bằng chứng đang xem.
- Bước sau: với mẻ nấu, các bằng chứng mẫu lưu có `RetainedFoodSample.cookingBatchId` bằng mẻ đó.
- Loại trùng theo `id`, cắt còn 30.

### R6. Một đơn giao hàng chứa nhiều mặt hàng

Mã giao dịch của khai báo hoặc kiểm nhận là mã của **cả đơn**, nên bản tóm tắt liệt kê mọi mặt hàng, kể cả những lô món đang xem không dùng. Để người dùng không phải tự đối chiếu:

- `lotIdsOf(snapshot)` lấy id các lô trong đơn.
- Repository `lotUsage(db, lotIds)` đọc `cooking_batch_lots` (món, mẻ, bữa, ngày) và `menu_meal_seasoning_lots` (gia vị dùng chung của bữa, ngày). Hai truy vấn chạy song song, mỗi truy vấn tối đa 500 dòng, kết quả sắp theo ngày.
- `summarize(snapshot, names, usage)` gắn `usedBy` cho từng mặt hàng (không trùng, tối đa 20) và `overview`. `usage = null` (loại bằng chứng khác) thì không có hai trường này.
- Dùng cùng các bảng với `specs/lot-forward-trace` nên sau này có thể gộp truy vấn; spec này không tính số suất hay lớp ảnh hưởng.

## Thiết kế

```
GET /blockchain-proofs/lookup?hash=0x…
  controller.lookup ─ validateLookupQuery
  service.lookup(query, principal)
    ├─ assertPermission(traceability.view); scope = blockchainProofScope
    ├─ repo.findByHash(hash, scope)         → row, matchedBy | 404
    ├─ checks(row)                          → snapshot / chain / transaction (R3)
    ├─ repo.lookupNames(ids)                → names
    ├─ repo.lotUsage(lotIds)                → món, mẻ, bữa đã dùng lô (đơn giao hàng)
    ├─ summarize(row.snapshot, names)       → summary (R4)
    └─ repo.relatedProofs(refs, scope)      → related (R5)
```

Tệp:

- `blockchain-proof.validation.ts`, `blockchain-proof.request.dto.ts`: query.
- `blockchain-proof.response.dto.ts`: `BlockchainProofLookupResponseDTO` và các kiểu con.
- `blockchain-proof.lookup.ts` (mới): `collectNameIds`, `summarize`, `relatedRefs`, `verdictOf`. Hàm thuần.
- `blockchain-proof.repository.ts`: `findByHash`, `lookupNames`, `relatedProofs`.
- `blockchain-proof.service.ts`: `lookup`.
- `blockchain-proof.controller.ts`, `blockchain-proof.routes.ts`: route `/lookup` đặt **trước** `/:kind/:recordId/versions`.

## Test

- `tests/blockchain-proof-lookup.test.ts` (mới, thêm vào `test:unit`): tóm tắt cho 6 loại payload, `collectNameIds`, `relatedRefs`, `verdictOf` và bảng tổ hợp ba lớp.
- `tests/blockchain-proof.test.ts`: service `lookup` với harness sẵn có (chain giả): khớp, lệch từng lớp, chưa lên chain, RPC lỗi, blockchain tắt, 404 theo phạm vi, 403, và phản hồi không chứa `snapshot`.
