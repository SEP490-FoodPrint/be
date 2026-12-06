# Implementation Plan: Đối chiếu nội dung giao dịch khi tra cứu blockchain

**Branch**: `fix/blockchain-tx-verification` | **Spec**: [spec.md](./spec.md)

## Summary

Mở rộng `ProofChain.lookup` để giải mã log `HashConfirmed` của giao dịch đã mined và kiểm tra `to` là contract đang cấu hình; dùng hai thông tin này trong `lookupChecks` để lớp `transaction` không còn `PASS` khi mã giao dịch bị gán sang một giao dịch khác (dù đúng block). Kèm ba việc dọn dẹp độc lập đã ghi trong spec (mảng rỗng của `buildChain`, hàm chết trong `utils/blockchain.ts`, router mount hai lần). Không migration, không đổi contract, không đổi payload hay `verifyRow`.

## Technical Context

- Express 4, TypeScript strict, Prisma 7, ethers 6.17 — không thêm thư viện.
- Tái dùng: `getContractInstance` (đã có trong `utils/blockchain.ts`, đã import sẵn trong `blockchain-proof.service.ts`), `same()` (so hash không phân biệt hoa thường, đã có trong `blockchain-proof.service.ts`), `proofRecordId`.

## Constitution Check

- **I. Phân lớp**: Không đổi tầng; `lookupChecks` là hàm nội bộ của service đã có, không thêm route/controller/DTO mới.
- **II. Phân quyền**: Không đổi — `lookup` vẫn qua `assertPermission(traceability.view)` và `blockchainProofScope` như hiện tại; thay đổi chỉ ở nội dung đối chiếu, không ở ai được gọi.
- **III. An toàn DB**: Không migration, không truy cập DB khác ngoài các truy vấn đã có.
- **IV. Transaction**: Không ghi gì mới; `lookupChecks` vẫn chỉ đọc.
- **V. Hợp đồng HTTP**: `BlockchainProofLookupCheckDTO` không đổi hình dạng (`key`/`status`/`message`), chỉ đổi điều kiện `FAIL` và nội dung `message`. Không breaking change cho FE đang đọc `checks[].status`.
- **VI. Spec-driven**: `specs/blockchain-tx-verification/`.
- **VII. Mã định danh**: Không áp dụng (không bảng danh sách nghiệp vụ mới).

Không vi phạm.

## Research

### R1. Giải mã log `HashConfirmed` bằng `Interface.parseLog`

`FoodPrintHashRegistry.sol`: `event HashConfirmed(bytes32 indexed recordId, bytes32 dataHash, address indexed writer)`. Contract instance lấy qua `getContractInstance(provider, false)` đã có ABI từ file deployment (`deployment.abi`). Với mỗi `log` trong `receipt.logs`, gọi `contract.interface.parseLog(log)` trong `try/catch` (log của hợp đồng khác có thể không khớp bất kỳ event nào, hoặc không thuộc ABI này — `parseLog` của ethers v6 trả `null` hoặc ném lỗi tùy trường hợp không khớp selector/topic0, nên bọc try/catch để an toàn ở cả hai kiểu lỗi), lấy log đầu tiên có `parsed.name === "HashConfirmed"`.

### R2. `toContract`

So sánh `receipt.to` (địa chỉ gửi giao dịch tới, `string | null` ở ethers v6) với `deployment.address` bằng `same()` đã có (null-safe, không phân biệt hoa thường — địa chỉ Ethereum không phân biệt hoa thường ở tầng so sánh này; EIP-55 checksum không được kiểm ở đây vì `same()` đã hạ về lowercase, giữ nguyên quy ước của mọi so sánh hash/address khác trong file).

### R3. Thứ tự điều kiện trong `lookupChecks`

Giữ nguyên thứ tự ưu tiên lỗi đã có (sai block → điều kiện mới) để thông điệp cụ thể nhất luôn hiện trước: sai block (đã có) → sai contract (mới) → sai nội dung log (mới) → `PASS`. Không gọi `getContractInstance` (và do đó không có 2 lệnh RPC phụ trội `getNetwork`/`getCode`) khi `sent.state !== "mined"`, vì `defaultChain.lookup` chỉ gọi nó trong nhánh `mined`.

### R4. Vì sao không sửa `verifyRow`

`verifyRow` không dùng `transaction_hash` ở bất kỳ bước nào (đọc hash qua `chain.read(proofRecordId)`, không qua `chain.lookup`). Thêm đối chiếu giao dịch vào đó đòi một lõi kiểm chứng dùng chung đang được thiết kế riêng (ngoài phạm vi spec này — xem Out of scope). Sửa nửa vời ở đây sẽ phải viết lại khi lõi đó xong nên không làm.

### R5. `intact` trên mảng rỗng

`buildChain` dòng tính `intact` hiện là `nodes.every(predicate)`. `Array.prototype.every` trả `true` trên mảng rỗng theo đặc tả ECMA-262 (vacuous truth) — đây chính là lỗi R2/R11 của audit. Sửa tối thiểu: thêm `nodes.length > 0 &&` phía trước, không đổi `predicate`. Không mở rộng sang "coverage" từng phần (ví dụ 2/3 bước có bằng chứng) vì ngữ nghĩa đó cần các nhãn trạng thái mới (`PARTIALLY_VERIFIED`…) đang được thiết kế ở một spec khác; thêm ở đây sẽ xung đột khi spec đó chốt.

## Thiết kế

```
defaultChain.lookup(txHash)
  ├─ receipt = provider.getTransactionReceipt(txHash)
  ├─ không có receipt            → pending | missing (không đổi)
  ├─ receipt.status !== 1        → missing (không đổi)
  └─ mined:
       ├─ { contract, deployment } = getContractInstance(provider, false)
       ├─ toContract = same(receipt.to, deployment.address)
       ├─ event = log đầu tiên trong receipt.logs khớp "HashConfirmed", giải mã bằng contract.interface
       └─ return { state: "mined", blockNumber, toContract, event }

lookupChecks(row)
  └─ transactionCheck:
       sent = chain.lookup(row.transactionHash)
       sent.state === "mined":
         block khác lưu        → FAIL "block khác"          (không đổi)
         !sent.toContract      → FAIL "không gửi tới hợp đồng FoodPrint"      (mới)
         event null/không khớp recordId+dataHash
                                → FAIL "không xác nhận đúng mã băm của bằng chứng này"  (mới)
         else                   → PASS
```

Tệp:

- `blockchain-proof.service.ts`: kiểu `ProofChain.lookup`, `defaultChain.lookup`, `lookupChecks`'s `transactionCheck`, `buildChain`'s `intact`.
- `utils/blockchain.ts`: bỏ `anchorHashOnChain`, `verifyHashOnChain`, `BlockchainAnchorResult`, `BlockchainVerificationResult`; sửa `resolveDeploymentPath`.
- `routes/index.ts`: bỏ mount `meal-traceability` thứ hai.

## Test

- `tests/blockchain-proof.test.ts`: cập nhật fixture `ProofChain` giả (`chain.anchor` tự sinh `toContract: true` + `event` đúng cho luồng neo bình thường, để các test hiện có không phải sửa assertion); mở rộng test "lookup reports each failing layer as a mismatch" với 2 kịch bản mới (nội dung log sai, `toContract = false`); test `buildChain` với `nodes` rỗng (mới) cạnh test đã có với `nodes` không rỗng.
- Không thêm file test mới — các test trên đã nằm trong `tests/blockchain-proof.test.ts`, đã có trong danh sách `test:unit` của `package.json`.
