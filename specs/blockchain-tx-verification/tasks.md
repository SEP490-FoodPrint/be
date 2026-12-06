# Tasks: Đối chiếu nội dung giao dịch khi tra cứu blockchain

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

`[P]` = làm song song được (khác file, không phụ thuộc). `[US1]`, `[US2]` = user story trong spec.

## Phase 1: `ProofChain.lookup` và `defaultChain`

- [x] T001 Mở rộng kiểu `ProofChain.lookup` với `toContract`/`event` cho trạng thái `mined` (FR-001) trong `blockchain-proof.service.ts`.
- [x] T002 `defaultChain.lookup`: giải mã log `HashConfirmed` bằng `getContractInstance` + `Interface.parseLog`, trả `toContract`/`event` (FR-001, FR-003) [US1].

## Phase 2: `lookupChecks` và `buildChain`

- [x] T003 `lookupChecks`'s lớp `transaction`: FAIL khi `!toContract` hoặc `event` không khớp `recordId`/`dataHash` (FR-002) [US1].
- [x] T004 [P] `buildChain`: `intact = nodes.length > 0 && nodes.every(...)` (FR-004) [US2].

## Phase 3: Dọn dẹp độc lập (không phụ thuộc Phase 1–2)

- [x] T005 [P] `utils/blockchain.ts`: bỏ `anchorHashOnChain`, `verifyHashOnChain`, hai interface của chúng; sửa `resolveDeploymentPath` (FR-006).
- [x] T006 [P] `routes/index.ts`: bỏ mount `meal-traceability` thứ hai (FR-007).

## Phase 4: Test

- [x] T007 Cập nhật fixture `ProofChain` giả trong `tests/blockchain-proof.test.ts` (`chain.anchor` tự sinh `toContract`/`event` khớp, 4 chỗ set trạng thái `mined` thủ công cập nhật theo kiểu mới) để các test cũ không đổi ý nghĩa (SC-001, SC-002).
- [x] T008 [P] 2 test mới trong "lookup reports each failing layer as a mismatch": nội dung log sai (đúng block, đúng contract, sai recordId/dataHash), sai contract (`toContract: false`) (SC-001) [US1].
- [x] T009 [P] Test mới "a chain with no proof at all is not reported as intact": `listChain` trả rỗng → `intact = false` (SC-002) [US2].

**Checkpoint**: `npm run validate`, `npm run test:unit` — cả hai phải pass trước khi coi task này xong.
