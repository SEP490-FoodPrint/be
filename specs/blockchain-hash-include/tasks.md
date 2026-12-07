# Tasks: Hash Include — ghim nguồn của mỗi bằng chứng blockchain

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

`[P]` = làm song song được. `[US1]`–`[US3]` = user story trong spec.

## Phase 1: Payload (G1, G5)

- [x] T001 `SOURCE_REF_VERSIONS` + tham số `refs` cho 5 builder trong `blockchain-proof.payload.ts`; `lots[].sampleQuantity` ở mẻ nấu (FR-001, FR-004) [US1].
- [x] T002 Repository trả proof id cạnh hash nguồn: `hashesBy`, `declarationHash`, `latestCookingBatchHash` → `{hash, proofId}`; `latestDistributionVersion` thêm `dataHash`; `readCookingBatch` thêm `sampleQuantity` (FR-002).

## Phase 2: Service

- [x] T003 Wrapper payload + `prepare*` truyền `refs`; `prepareMealDistributed` đọc `latest` trước để chuỗi `previousProofId`/`previousHash` (FR-002) [US1].
- [x] T004 `rebuild` chọn nhánh theo `snapshot.v`, đọc proof id đóng băng từ snapshot (FR-003) [US1].

## Phase 3: Worker (G3)

- [x] T005 `sourceRefsOf` + `sourceBlocked` + bước kiểm nguồn đầu `anchorVersion` theo bảng plan R3 (FR-005) [US2].
- [x] T006 [P] Repository `markWaiting`, `findByDataHash`; `listDueAnchors` sắp theo `updated_at` (FR-005, FR-006) [US2].

## Phase 4: Liên kết (G2)

- [x] T007 `linkChecks` ghim theo proof id, định dạng cũ khớp theo hash bất kỳ phiên bản; `ProofLinkCheckDTO.sourceState` (FR-007) [US3].

## Phase 5: Test

- [x] T008 Fake repo theo shape mới + `markWaiting`; cập nhật kỳ vọng `payloadVersion` 3 và test phát suất chờ nguồn (SC-001).
- [x] T009 [P] Test mới: ghim proof id; bảng kiểm nguồn (chờ FAILED, DB trôi + chain khớp → neo, chain lệch → FAILED, nguồn xóa ± chain chứng thực); `linkChecks` phiên bản cũ MATCH + `sourceState`; AC17 verify snapshot v cũ (SC-002, SC-003, SC-004).

**Checkpoint**: `npm run typecheck`, `npm run test:unit` — pass (5 lỗi pre-existing `sample-storage` không thuộc PR).

Hoãn (ghi nhận, ngoài PR): G4 migration CHECK `MEAL_DISTRIBUTION` (chờ PostgreSQL local); G6 gia vị dùng chung (Q2 chốt chưa làm).
