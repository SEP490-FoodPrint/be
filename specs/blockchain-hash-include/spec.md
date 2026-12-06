# Feature Specification: Hash Include — ghim nguồn của mỗi bằng chứng blockchain

**Feature Branch**: `feat/blockchain-hash-include`

**Created**: 2026-12-06

**Status**: Draft — chờ nhóm duyệt

**Input**: Đề bài BC-02 (Hash Include) và `docs/BC_01_AUDIT_REPORT.md`; kế hoạch phân tích `docs/BC_02_PHASE_A_PLAN.md`. Người dùng đã chốt: gia vị dùng chung **chưa** Include (Q2), worker **hoãn neo** khi nguồn chưa xác nhận (Q5), migration CHECK của phát suất ăn **hoãn** vì chưa có PostgreSQL local (Q3/Q7).

## Bối cảnh

Cả 5 liên kết nghiệp vụ đã nhúng Data Hash của bước nguồn vào payload được băm (khai báo → kiểm nhận → mẻ nấu → mẫu lưu/phát suất → tiêu hủy mẫu). Còn ba khoảng trống:

- **G1**: payload chỉ mang _hash_ nguồn, không mang _định danh dòng bằng chứng nguồn_. Không ghim được phiên bản; dòng nguồn trong DB mất là không còn đường tra `getHash` trên chain (khóa on-chain dẫn xuất từ id của dòng bằng chứng).
- **G2**: `linkChecks` so hash tham chiếu với **phiên bản mới nhất** của bước nguồn — bằng chứng neo theo phiên bản cũ sẽ bị báo sai dù đúng tại thời điểm neo.
- **G3**: worker neo bằng chứng hạ nguồn mà không nhìn nguồn: nguồn đang `PREPARED`/`FAILED`, bị sửa hash hay bị xóa đều neo như thường — "đã kiểm nhận" trên chain có thể trỏ về một kiểm nhận chưa từng lên chain.
- **G5**: payload mẻ nấu thiếu `sampleQuantity` (lượng trích cho mẫu lưu) trong khi kho bị trừ `quantityUsed + sampleQuantity`.

## Clarifications

### Session 2026-12-06

- **Gia vị dùng chung (G6)?** Chưa Include — người dùng chốt. Ghi vào Remaining Issues.
- **Nguồn chưa `CONFIRMED` (Q5)?** Hoãn neo hạ nguồn (giữ `PREPARED`, không tính attempt), không chặn luồng bếp.
- **Migration CHECK `MEAL_DISTRIBUTION` (G4, Q3/Q7)?** Hoãn — cần test tích hợp trên PostgreSQL local, môi trường hiện không có. Payload v3 của phát suất vẫn nhúng `previousProofId`/`previousHash` (không cần migration).
- **Tên trường?** Giữ các tên hash sẵn có; trường id mới: `declarationProofId`, `lots[].inspectionProofId`, `cookingCompletedProofId`, `batches[].cookingCompletedProofId`, `previousProofId`.
- **Bằng chứng lịch sử (AC17)?** Không sửa, không neo lại. Builder nhận `refs` tùy chọn: thiếu `refs` là định dạng cũ, `rebuild` truyền `refs` theo `snapshot.v` đã đóng băng nên hash cũ giữ nguyên.

## Phạm vi

- Trong phạm vi:
  - Payload mới (số phiên bản mới) nhúng proof id nguồn cạnh mỗi hash nguồn cho 5 loại bước; mẻ nấu thêm `sampleQuantity` mỗi lô; phát suất thêm chuỗi `previousProofId`/`previousHash` giữa các phiên bản của cùng trường-ngày.
  - `prepare*` luôn phát định dạng mới; `rebuild` chọn nhánh theo `snapshot.v`.
  - Worker: bước kiểm tra nguồn trước `confirmHash`; trạng thái "chờ nguồn" (`markWaiting`); `listDueAnchors` sắp theo `updated_at`.
  - `linkChecks`: ghim theo proof id; định dạng cũ khớp theo _bất kỳ phiên bản nào_ có hash trùng; thêm `sourceState` vào `ProofLinkCheckDTO`.
- Ngoài phạm vi:
  - Gia vị dùng chung (Q2 — chốt chưa làm); migration CHECK `MEAL_DISTRIBUTION` (Q3/Q7 — chờ PostgreSQL local); đổi `recordId` on-chain (B1); sửa `verifyRow`/UI (BC-03/05/06); cố định locale canonicalization (Q6); contract, FE, bảng mới.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Mỗi bằng chứng ghim đúng dòng nguồn của nó (Priority: P1)

**Independent Test**: tạo chuỗi khai báo → kiểm nhận bằng chain giả; snapshot kiểm nhận phải có `declarationProofId` = id dòng khai báo và `v = 3`.

**Acceptance Scenarios**:

1. **Given** khai báo đã có bằng chứng, **When** kiểm nhận niêm phong, **Then** snapshot kiểm nhận có `declarationHash` + `declarationProofId` của đúng dòng khai báo.
2. Tương tự cho mẻ nấu (`lots[].inspectionProofId`, `lots[].sampleQuantity`), mẫu lưu (`cookingCompletedProofId`), tiêu hủy (`previousProofId`), phát suất (`batches[].cookingCompletedProofId`, `previousProofId`/`previousHash` của phiên bản trước cùng trường-ngày).
3. **Given** bằng chứng cũ (v1/v2) đã `CONFIRMED`, **When** verify, **Then** `rebuild` băm ra đúng hash cũ → `VERIFIED` (AC17).

### User Story 2 - Không neo hạ nguồn khi nguồn chưa đáng tin (Priority: P1)

**Acceptance Scenarios**:

1. **Given** nguồn `PREPARED`/`SUBMITTED`, **Then** hạ nguồn giữ `PREPARED`, `last_error` "Chờ bằng chứng nguồn được xác nhận", không tăng `attempt_count`, không gửi giao dịch.
2. **Given** nguồn `FAILED`, **Then** chờ như trên với thông điệp riêng.
3. **Given** nguồn `CONFIRMED` nhưng hash DB của nguồn bị sửa khác tham chiếu, hash on-chain vẫn khớp tham chiếu, **Then** vẫn neo (tham chiếu đúng; dòng DB nguồn mới là thứ bị sửa).
4. **Given** hash on-chain của nguồn khác tham chiếu, **Then** hạ nguồn `FAILED` "Hash nguồn không khớp blockchain".
5. **Given** dòng nguồn đã bị xóa khỏi DB nhưng snapshot ghim proof id và `getHash` trên chain khớp tham chiếu, **Then** vẫn neo (đường khôi phục của Scenario 06).
6. **Given** dòng nguồn bị xóa và chain không chứng thực được, **Then** `FAILED` "Thiếu bằng chứng nguồn".
7. **Given** RPC lỗi khi kiểm nguồn, **Then** chờ ("Chưa kiểm tra được..."), không bao giờ coi là sai.
8. Dòng "chờ nguồn" bị đẩy về cuối hàng đợi (`updated_at` bump + `listDueAnchors` sắp theo `updated_at`), không ghim cửa sổ 200 dòng của dispatcher.

### User Story 3 - Liên kết đối chiếu đúng phiên bản và lộ trạng thái nguồn (Priority: P2)

**Acceptance Scenarios**:

1. **Given** bằng chứng hạ nguồn ghim proof id của phiên bản cũ và nguồn đã có phiên bản mới hơn, **Then** liên kết vẫn `MATCH` (AC14, Scenario 08).
2. **Given** nguồn chưa `CONFIRMED`, **Then** liên kết `MATCH` nhưng `sourceState = PENDING` — `MATCH` không còn ngầm hiểu "nguồn đã on-chain" (AC12).
3. `sourceState` ∈ `CONFIRMED | PENDING | FAILED | MISSING | NOT_LINKED`; proof id ghim tới dòng không còn trong chuỗi → `MISMATCH` + `MISSING`.
4. Định dạng cũ (không proof id): khớp theo bất kỳ phiên bản nào của đúng bản ghi nguồn có hash trùng, không lấy "mới nhất".

### Edge Cases

- Nguồn tham chiếu `null` (bản ghi có trước khi bật anchoring): không kiểm nguồn, liên kết `NOT_LINKED` như cũ.
- Một bằng chứng tham chiếu nhiều nguồn (mẻ nấu nhiều lô, phát suất nhiều mẻ): kiểm từng nguồn _khác nhau_ một lần; nguồn chặn đầu tiên quyết định trạng thái.
- Bằng chứng cũ còn `PREPARED`/`FAILED` (không proof id): tra nguồn theo loại + hash (`findByDataHash`).
- `canonicalizeJson` bỏ key có giá trị `undefined`, nên builder cũ/mới chung một hàm: thiếu `refs` ⇒ không thêm key ⇒ hash cũ giữ nguyên.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: 5 builder trong `blockchain-proof.payload.ts` MUST nhận `refs` tùy chọn; có `refs` thì phát phiên bản mới (`SOURCE_REF_VERSIONS`: INSPECTED 3, COOKING 3, STORED 2, DISPOSED 2, DISTRIBUTED 3) kèm các trường proof id; thiếu `refs` giữ nguyên byte định dạng cũ.
- **FR-002**: `prepare*` MUST luôn truyền `refs` với id lấy từ cùng truy vấn trả hash nguồn (`declarationHash`, `latestDeliveryHashes`, `cookingBatchHashes`, `latestCookingBatchHash` trả thêm `proofId`; tiêu hủy dùng `stored.id`; phát suất dùng `latestDistributionVersion.id/dataHash`).
- **FR-003**: `rebuild` MUST chọn nhánh theo `snapshot.v` đã đóng băng và đọc proof id từ snapshot, không truy vấn lại (nguyên tắc 6).
- **FR-004**: Mẻ nấu v3: mỗi `lots[]` MUST thêm `sampleQuantity` (3 chữ số thập phân như `quantityUsed`), đọc từ `cooking_batch_lots.sample_quantity` (G5, AC02).
- **FR-005**: `anchorVersion` MUST kiểm mọi nguồn khác nhau trước khi gửi `confirmHash`, xử lý theo bảng ở User Story 2; "chờ" dùng `markWaiting` (giữ `PREPARED`, không tăng `attempt_count`, bump `updated_at`); sai thật dùng `markFailed`.
- **FR-006**: `listDueAnchors` MUST sắp theo `updated_at` tăng dần (thay `created_at`).
- **FR-007**: `linkChecks` MUST ghim theo proof id khi snapshot có; định dạng cũ khớp theo bất kỳ phiên bản nào có hash trùng của đúng bản ghi; `ProofLinkCheckDTO` MUST thêm `sourceState` như User Story 3. Không đổi `verifyRow`.
- **FR-008**: Không sửa, không neo lại bằng chứng đã có; không migration; không đổi contract.

### Key Entities

Không bảng mới, không cột mới, không migration. Chỉ dữ liệu mới trong `blockchain_proofs.snapshot` theo định dạng mới.

## Success Criteria _(mandatory)_

- **SC-001**: Test snapshot v3/v2 có đủ trường proof id + `sampleQuantity` cho cả 5 loại bước.
- **SC-002**: Test AC17: bằng chứng định dạng cũ (snapshot bị "tước" về v1/v2) verify `VERIFIED`; các test hash cố định sẵn có không đổi.
- **SC-003**: Test đủ các nhánh của bảng kiểm nguồn (chờ PREPARED, chờ FAILED, DB trôi + chain khớp → neo, chain lệch → FAILED, nguồn xóa + chain chứng thực → neo, nguồn xóa hẳn → FAILED).
- **SC-004**: Test `linkChecks`: ghim phiên bản cũ vẫn `MATCH` khi có phiên bản mới; `sourceState` đúng cho PENDING/CONFIRMED/MISSING.
- **SC-005**: `npm run typecheck`, `npm run test:unit` pass (trừ 5 lỗi pre-existing ở `tests/sample-storage.test.ts`, không thuộc PR này).

## Assumptions

- Không có PostgreSQL local trong môi trường triển khai; mọi test dùng repo + chain giả như harness sẵn có. Nhóm test `test:local` nếu có hạ tầng sẽ chạy thêm nhưng không bắt buộc cho PR này.
- Branch này xếp chồng trên `fix/blockchain-tx-verification` (PR #264) vì cùng sửa `blockchain-proof.service.ts`; merge #264 trước.
- Gia vị dùng chung và migration CHECK `MEAL_DISTRIBUTION` ghi ở Remaining Issues, không thuộc PR này.
