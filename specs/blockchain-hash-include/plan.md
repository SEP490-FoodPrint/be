# Implementation Plan: Hash Include — ghim nguồn của mỗi bằng chứng blockchain

**Branch**: `feat/blockchain-hash-include` | **Spec**: [spec.md](./spec.md)

## Summary

Nhúng proof id của dòng bằng chứng nguồn cạnh mỗi hash nguồn trong payload (định dạng mới, builder giữ nhánh cũ qua tham số `refs` tùy chọn), thêm `sampleQuantity` vào payload mẻ nấu, chặn worker neo khi nguồn chưa `CONFIRMED`/bị trôi/bị xóa, và cho `linkChecks` đối chiếu đúng phiên bản nguồn kèm `sourceState`. Không migration, không đổi contract, không đổi `verifyRow`.

## Technical Context

- Express 4, TypeScript strict, Prisma 7, ethers 6 — không thêm thư viện.
- Tái dùng: `canonicalizeJson` bỏ key `undefined` → một builder phục vụ cả hai định dạng; `proofRecordId`; `chain.read`; harness test chain giả.

## Constitution Check

- **I. Phân lớp**: truy vấn mới (`findByDataHash`, `markWaiting`, select thêm `id`/`dataHash`/`sampleQuantity`) đều trong repository; builder thuần trong `blockchain-proof.payload.ts`; service giữ logic.
- **II. Phân quyền**: không đổi — kiểm nguồn chạy trong worker với scope hệ thống (`null`), không nhận gì từ request.
- **III. An toàn DB**: chỉ đọc + update trạng thái dòng bằng chứng của chính worker; không migration (G4 hoãn theo Q3/Q7).
- **IV. Transaction**: `prepare*` vẫn chạy trong transaction nghiệp vụ của service gọi; bước kiểm nguồn chỉ trong worker, ngoài transaction nghiệp vụ, nên bếp không bị chặn khi RPC lỗi.
- **V. Hợp đồng HTTP**: `ProofLinkCheckDTO` thêm trường `sourceState` (additive, không breaking); không endpoint mới.
- **VI. Spec-driven**: `specs/blockchain-hash-include/`.
- **VII. Mã nghiệp vụ**: không áp dụng.

Không vi phạm.

## Research

### R1. Một builder, hai định dạng

`canonicalizeJson` lọc key có giá trị `undefined`, nên nhánh cũ/mới gói trong một hàm: `refs` vắng mặt ⇒ không thêm key ⇒ chuỗi canonical và hash giữ nguyên từng byte. `rebuild` quyết định `refs` theo `snapshot.v` đã đóng băng (`SOURCE_REF_VERSIONS`), đọc giá trị proof id từ chính snapshot — không truy vấn lại, đúng nguyên tắc 6. `prepare*` luôn truyền `refs` → mọi bằng chứng mới là định dạng mới (payload_version tăng).

### R2. Vì sao proof id (không phải chỉ hash)

Khóa on-chain là `keccak256("foodprint:blockchain_proofs:" + proofId)`. Proof id trong snapshot hạ nguồn (được hash bảo vệ) cho phép gọi `getHash` trên Sepolia kể cả khi dòng nguồn trong DB đã mất — đường khôi phục mà hash đơn thuần không có, và ghim đúng một phiên bản nguồn cho AC14.

### R3. Bảng xử lý kiểm nguồn trong `anchorVersion`

| Nguồn                                         | Xử lý                                                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Tham chiếu `null`                             | Neo bình thường                                                                                      |
| `PREPARED`/`SUBMITTED`                        | `markWaiting` "Chờ bằng chứng nguồn được xác nhận"                                                   |
| `FAILED`                                      | `markWaiting` "Bằng chứng nguồn đang lỗi gửi, chờ gửi lại"                                           |
| `CONFIRMED`, hash DB = tham chiếu             | Neo (không RPC phụ)                                                                                  |
| `CONFIRMED`, hash DB ≠ tham chiếu             | `chain.read` nguồn: chain = tham chiếu → neo; khác → `markFailed` "Hash nguồn không khớp blockchain" |
| Dòng nguồn mất, có proof id                   | `chain.read` theo proof id: khớp → neo; không → `markFailed` "Thiếu bằng chứng nguồn"                |
| Dòng nguồn mất, không proof id (định dạng cũ) | Tra `findByDataHash(kind, hash)`; không thấy → `markFailed` "Thiếu bằng chứng nguồn"                 |
| RPC lỗi khi kiểm nguồn                        | `markWaiting` "Chưa kiểm tra được bằng chứng nguồn, thử lại sau"                                     |

Chỉ gọi RPC ở hai nhánh hiếm (DB trôi, dòng mất); đường vui vẻ chỉ tốn một `findVersion`. `markWaiting` giữ `PREPARED`, không tăng `attempt_count` (không phải lỗi gửi), bump `updated_at`; `listDueAnchors` đổi sang sắp theo `updated_at` để dòng chờ xoay về cuối cửa sổ 200 dòng thay vì ghim nó. Nguồn trùng nhau trong một bằng chứng chỉ kiểm một lần; nguồn chặn đầu tiên quyết định.

Tiêu hủy mẫu và phát suất còn chuỗi cùng-bản-ghi (`previousHash`): proof id lấy `snapshot.previousProofId ?? row.previousVersionId` nên bằng chứng cũ (chưa có trường mới) vẫn được ghim qua cột FK sẵn có.

### R4. `linkChecks` theo phiên bản

`sourceOf(kind, recordId, proofId, hash)`: có proof id → đúng dòng đó trong tập rows của chuỗi; không có → phiên bản bất kỳ của đúng bản ghi có hash trùng, rồi mới rơi về "mới nhất" chỉ để báo `MISMATCH` có đối chứng. `sourceState` suy từ `transactionStatus` của dòng nguồn tìm được (`CONFIRMED`/`PENDING`/`FAILED`), `MISSING` khi không tìm thấy, `NOT_LINKED` theo `status`.

### R5. Những gì cố tình không làm

- `verifyRow` và UI: thuộc lõi kiểm chứng BC-03 / giao diện BC-05, BC-06.
- Migration CHECK `MEAL_DISTRIBUTION` (G4): cần tái hiện trên PostgreSQL local trước (Q3/Q7); payload v3 đã sẵn `previousProofId`/`previousHash` nên migration sau này không đổi định dạng.
- Gia vị dùng chung (G6): người dùng chốt chưa Include.
- Ghi chú `last_error` khi "DB nguồn trôi nhưng chain khớp" (bảng R3 dòng 5): neo im lặng; phát hiện trôi thuộc kiểm chứng định kỳ của BC-03.

## Thiết kế

```
prepare*(tx, ...)                           anchorVersion(ref)  [worker]
  repo.<nguồn>  → { hash, proofId }           row = findVersion(ref)
  builder(..., refs)   → payload v mới         for ref of sourceRefsOf(row):   ← mới
  createVersion(...)                             sourceBlocked(ref)? wait/fail : tiếp
                                               chain.read / chain.anchor (như cũ)
rebuild(db, row)
  anchoredV = snapshot.v
  refs = anchoredV >= SOURCE_REF_VERSIONS[...]
    ? (đọc proof id đóng băng từ snapshot) : undefined
  builder(..., refs) → đúng hash gốc
```

Tệp:

- `blockchain-proof.payload.ts`: `SOURCE_REF_VERSIONS`; `refs` cho 5 builder; `lots[].sampleQuantity`.
- `blockchain-proof.repository.ts`: `hashesBy`/`declarationHash`/`latestCookingBatchHash` trả `{hash, proofId}`; `latestDistributionVersion` chọn thêm `dataHash`; `readCookingBatch` chọn `sampleQuantity`; `findByDataHash`; `markWaiting`; `listDueAnchors` sắp theo `updated_at`.
- `blockchain-proof.service.ts`: wrapper payload truyền `refs`; `prepare*`; `rebuild`; `sourceRefsOf` + `sourceBlocked` + bước kiểm trong `anchorVersion`; `linkChecks` viết lại theo R4.
- `blockchain-proof.response.dto.ts`: `ProofLinkCheckDTO.sourceState`.

## Test

- `tests/blockchain-proof.test.ts` (đã trong `test:unit`): fake repo trả shape mới + `markWaiting`; test mới: ghim proof id trong snapshot kiểm nhận; chờ nguồn PREPARED (trong test phát suất) và FAILED; DB trôi + chain khớp → neo; chain lệch → FAILED; nguồn xóa + chain chứng thực → neo; nguồn xóa hẳn → FAILED; `linkChecks` ghim phiên bản cũ vẫn MATCH khi có phiên bản mới, `sourceState` PENDING/CONFIRMED/MISSING; AC17 verify VERIFIED cho snapshot bị tước về v2/v1.
- Test hash cố định sẵn có (builder không `refs`) giữ nguyên làm chốt hồi quy định dạng cũ.
