# Feature Specification: Đối chiếu nội dung giao dịch khi tra cứu blockchain

**Feature Branch**: `fix/blockchain-tx-verification`

**Created**: 2026-12-06

**Status**: Draft — chờ nhóm duyệt

**Input**: `docs/BC_01_AUDIT_REPORT.md` (read-only audit của ba repo `be/fe/blockchain`), mục R4 "Transaction Hash không được đối chiếu nội dung" và việc sửa S4 trong mục 8.2. Đây không phải một BC-task được giao mới; đây là gói **G1/G2/G6-một phần** mà audit tự xếp "nên làm đầu tiên" vì không cần quyết định nghiệp vụ nào.

## Bối cảnh

`specs/blockchain-hash-lookup` (đã triển khai) dựng lớp `transaction` của tra cứu ngược bằng cách gọi `chain.lookup(transactionHash)` và chỉ so `blockNumber` đã mined với `block_number` đã lưu. Lúc viết spec đó, lý do bỏ qua việc giải mã nội dung giao dịch được ghi lại ở `specs/blockchain-hash-lookup/plan.md` R3: _"`transaction_hash` đã duy nhất (unique index)"_.

BC-01 (audit đọc code, không sửa gì) chỉ ra lý do đó không đủ: unique index trên `transaction_hash` chỉ ngăn **hai dòng DB** trùng mã giao dịch; nó không ngăn một người có quyền ghi DB **sửa** cột `transaction_hash` và `block_number` của một dòng đã có sang một giao dịch _thật_, _đã mined_, _đúng block_ nhưng xác nhận một `recordId`/`dataHash` khác (của bằng chứng khác, hoặc không liên quan gì tới FoodPrint). Lớp `transaction` hiện tại không có cách phát hiện việc này.

Cùng lúc audit đọc thấy ba việc dọn dẹp không tranh cãi, không cần quyết định nghiệp vụ, nằm cùng file hoặc file liền kề:

- `buildChain`'s `intact` dùng `nodes.every(...)` trên mảng có thể rỗng → `true` một cách vô nghĩa khi bằng chứng bị xóa hết (R2/R11, mục 8.2 S5 một phần — chỉ phần "mảng rỗng", chưa đụng tới phần "coverage" lớn hơn mà BC-03 đang thiết kế).
- `src/utils/blockchain.ts` có hai hàm chết (`anchorHashOnChain`, `verifyHashOnChain`, không ai gọi), nhãn mạng sai ("Polygon Amoy" cho mọi chain khác Hardhat), và một đường dẫn mặc định trỏ tới thư mục không tồn tại trong workspace này (S8 một phần).
- Router `meal-traceability` được `router.use` hai lần giống hệt nhau trong `src/routes/index.ts` (mục 6, R12).

Bốn việc trên được gộp vào một spec vì cùng nguồn gốc (audit BC-01), cùng mức rủi ro thấp (không bảng mới, không đổi contract, không đổi payload, không cần quyết định nghiệp vụ), và không việc nào đủ lớn để tách PR riêng.

## Phạm vi

- Trong phạm vi:
  - `ProofChain.lookup` trả thêm `toContract` (giao dịch gửi tới đúng contract đang cấu hình) và `event` (nội dung `recordId`/`dataHash` giải mã từ log `HashConfirmed`, khi có) cho trạng thái `mined`.
  - `lookupChecks` (tra cứu ngược, `GET /blockchain-proofs/lookup`) dùng hai trường trên để lớp `transaction` FAIL khi giao dịch không gửi tới contract FoodPrint hoặc không xác nhận đúng bằng chứng đang xem.
  - `buildChain`'s `intact` trả `false` khi không có bằng chứng nào (`nodes.length === 0`), thay vì vô tình `true`.
  - Dọn `anchorHashOnChain`, `verifyHashOnChain`, nhãn "Polygon Amoy", đường dẫn deployment mặc định trong `utils/blockchain.ts`.
  - Bỏ lần `router.use("/meal-traceability", ...)` thứ hai trong `routes/index.ts`.
- Ngoài phạm vi:
  - `verifyRow` (API `POST …/verify` và các chuỗi `verify=true`) chưa dùng `transaction_hash` để đối chiếu gì cả (audit mục R4 cũng ghi nhận riêng). Đưa việc này vào `verifyRow` cần một lõi kiểm chứng dùng chung đang được thiết kế ở một task khác (ký hiệu nội bộ "BC-03"); sửa `verifyRow` ở đây sẽ phải làm lại khi lõi đó xong. Giữ nguyên `verifyRow`.
  - "Coverage" đầy đủ của `intact` (phân biệt thiếu một phần với thiếu toàn bộ, gộp theo mức nghiêm trọng) — cũng thuộc lõi kiểm chứng ở trên.
  - Đổi cách sinh `recordId` (B1 của audit) — cần quyết định nghiệp vụ, ảnh hưởng mọi bằng chứng đã neo.
  - Migration CHECK constraint của `MEAL_DISTRIBUTION` (R1 của audit) — cần test tích hợp trên PostgreSQL thật, hiện không có PostgreSQL local trong môi trường triển khai (xem Assumptions).
  - Mọi thay đổi FE, contract, migration, payload.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Mã giao dịch bị gán sang bằng chứng khác không còn được coi là khớp (Priority: P1)

Một người có quyền ghi DB sửa `transaction_hash` (và `block_number` cho khớp) của một dòng `blockchain_proofs` sang một giao dịch thật đã `confirmHash` cho một `recordId`/`dataHash` khác. Trước thay đổi này, tra cứu ngược vẫn báo lớp `transaction` là `PASS` vì giao dịch có thật, đã mined, đúng block. Sau thay đổi, lớp `transaction` phải `FAIL`.

**Why this priority**: Đây là lỗ hổng R4 duy nhất audit đánh giá có thể khai thác ngay với dữ liệu hiện có (giao dịch thật trên Sepolia), không cần kịch bản phức tạp.

**Independent Test**: Chain giả trả `state: "mined"` với `event.recordId`/`event.dataHash` khác bằng chứng đang tra; lớp `transaction` phải `FAIL`, verdict `MISMATCH`.

**Acceptance Scenarios**:

1. **Given** bằng chứng `CONFIRMED` có `transaction_hash` trỏ tới một giao dịch mined, đúng block đã lưu, log `HashConfirmed` của giao dịch đó có `recordId` hoặc `dataHash` khác bằng chứng đang tra, **When** tra cứu ngược bằng mã giao dịch hoặc record id của bằng chứng, **Then** lớp `transaction` = `FAIL`, verdict = `MISMATCH`.
2. **Given** giao dịch mined, đúng block, nhưng `to` không phải địa chỉ contract đang cấu hình, **Then** lớp `transaction` = `FAIL` với thông điệp riêng ("không gửi tới hợp đồng FoodPrint"), verdict = `MISMATCH`.
3. **Given** giao dịch mined, đúng block, `to` đúng contract, log `HashConfirmed` khớp đúng `recordId` và `dataHash` của bằng chứng, **Then** lớp `transaction` = `PASS` (hành vi không đổi so với trước).
4. **Given** giao dịch mined nhưng ở block khác với block đã lưu (hành vi đã có từ `blockchain-hash-lookup`), **Then** vẫn `FAIL` vì sai block, không cần xét tới `toContract`/`event`.
5. **Given** RPC lỗi khi gọi `chain.lookup`, **Then** lớp `transaction` = `SKIPPED`, verdict không bao giờ là `MISMATCH` chỉ vì lỗi RPC (hành vi không đổi).

### User Story 2 - Chuỗi không còn bằng chứng nào không tự nhận là nguyên vẹn (Priority: P2)

**Independent Test**: Gọi chuỗi (`buildChain`) với tập bằng chứng rỗng (mọi dòng đã bị xóa hoặc chưa từng tồn tại); `intact` phải là `false`.

**Acceptance Scenarios**:

1. **Given** `listChain` trả về mảng rỗng, **Then** `intact = false`.
2. **Given** `listChain` trả về ít nhất một dòng không có liên kết sai và (khi `verify=true`) đã `VERIFIED`, **Then** `intact = true` (hành vi không đổi).

### Edge Cases

- Giao dịch mined nhưng không có log `HashConfirmed` nào trong receipt (ví dụ giao dịch gọi một hàm khác của cùng contract, hoặc contract khác trùng ngẫu nhiên địa chỉ `to`): `event = null` → lớp `transaction` FAIL, cùng thông điệp với "không khớp nội dung".
- Một receipt có nhiều log (ví dụ do một giao dịch gọi nhiều lần — không xảy ra với `confirmHash` hiện tại nhưng code không giả định chỉ có một log): lấy log `HashConfirmed` đầu tiên tìm thấy.
- `chain.lookup` giờ gọi thêm `getContractInstance` (tải deployment, kiểm chain id và bytecode) khi giao dịch đã mined; tăng từ không RPC phụ trội lên 2 lần gọi RPC nền (`getNetwork`, `getCode`) mỗi lần tra cứu có giao dịch mined. Chấp nhận vì tra cứu ngược vốn đã không chạy hàng loạt (một người dùng tra một mã một lúc).

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: `ProofChain.lookup` trạng thái `mined` MUST kèm `toContract: boolean` (giao dịch có `to` bằng địa chỉ contract trong deployment đang cấu hình) và `event: { recordId: string; dataHash: string } | null` (giải mã từ log `HashConfirmed` của receipt, log đầu tiên khớp tên sự kiện; `null` nếu không log nào khớp).
- **FR-002**: `lookupChecks`'s lớp `transaction`, khi `sent.state === "mined"` và đúng block, MUST thêm hai điều kiện trước khi `PASS`: `sent.toContract === true`, và `sent.event` không null với `recordId`/`dataHash` khớp (so không phân biệt hoa thường) `proofRecordId(row.id)` và `row.dataHash`. Thiếu một trong hai → `FAIL` với thông điệp riêng cho từng nguyên nhân.
- **FR-003**: Không gọi `getContractInstance` khi giao dịch chưa mined hoặc không tìm thấy (giữ số lần gọi RPC như cũ cho các trường hợp đó).
- **FR-004**: `buildChain`'s `intact` MUST là `false` khi `nodes.length === 0`, giữ nguyên công thức cũ khi có ít nhất một node.
- **FR-005**: `verifyRow`, `anchorVersion`, và mọi API khác ngoài `lookupChecks` KHÔNG đổi hành vi.
- **FR-006**: `utils/blockchain.ts` MUST bỏ `anchorHashOnChain`, `verifyHashOnChain` và hai interface `BlockchainAnchorResult`/`BlockchainVerificationResult` của chúng (không còn nơi gọi — đã xác minh bằng tìm kiếm toàn repo `be/`); `resolveDeploymentPath` khi thiếu `BLOCKCHAIN_DEPLOYMENT_PATH` MUST trỏ tới `blockchain/FoodPrintHashRegistry.json` dưới `process.cwd()`, khớp `.env.example` và `be/blockchain/README.md`.
- **FR-007**: `routes/index.ts` MUST chỉ mount `"/meal-traceability"` một lần.

### Key Entities

Không có thực thể mới, không migration, không đổi contract.

## Success Criteria _(mandatory)_

- **SC-001**: Test cho cả 3 lý do `transaction` có thể `FAIL` sau thay đổi (nội dung sai, sai contract, đồng thời giữ test sai block đã có) và 1 test `PASS` khi mọi thứ khớp.
- **SC-002**: Test `buildChain` với `nodes` rỗng → `intact = false`; test có sẵn với `nodes` không rỗng tiếp tục `pass` không sửa assertion.
- **SC-003**: `npm run validate` (lint, format, typecheck, build) và `npm run test:unit` pass trên các file đã sửa; không file nào khác bị sửa hành vi.
- **SC-004**: `grep -rn "anchorHashOnChain\|verifyHashOnChain\|Polygon Amoy" src/` trong `be/` không còn kết quả.

## Assumptions

- Không có PostgreSQL local trong môi trường triển khai lúc viết spec này (`npm run test:local:check` báo thiếu `.env.test.local`/kết nối). Mọi test ở đây dùng repository và chain giả (`tests/blockchain-proof.test.ts`), không cần DB — đúng với cách `blockchain-proof` đã test từ trước.
- Không gọi Sepolia thật; hành vi của `defaultChain.lookup` (triển khai thật, dùng `ethers`) được viết theo đúng ABI của `FoodPrintHashRegistry.sol` nhưng chỉ được xác minh bằng test đơn vị với chain giả, chưa chạy trên RPC thật. Ghi rõ trong báo cáo triển khai là NOT TESTED cho phần này.
- `R4` của audit đã ghi "`verify` không dùng tx hash" là một gap riêng (xem Out of scope); spec này không đóng gap đó.
