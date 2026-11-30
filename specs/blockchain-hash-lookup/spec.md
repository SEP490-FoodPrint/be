# Feature Specification: Truy xuất ngược theo mã giao dịch blockchain

**Feature Branch**: `feat/blockchain-hash-lookup`

**Created**: 2026-12-01

**Status**: Draft — chờ nhóm duyệt

**Input**: Ban Giám hiệu (BGH) dán một mã giao dịch blockchain (hoặc record ID) vào ô tìm kiếm ở mục "Truy xuất ngược" trên thanh bên, và xem lại dữ liệu đã niêm phong của bước đó, kèm kết quả đối chiếu on-chain / off-chain. Ghi chú nháp: `scratch/BLOCKCHAIN_HASH_LOOKUP_FLOW.md`.

## Bối cảnh

`specs/unified-blockchain-proofs` niêm phong 6 loại bước nghiệp vụ vào `blockchain_proofs`. Mọi đường truy xuất hiện có (`specs/traceability-chain-view`, `specs/meal-traceability`) đi **xuôi từ suất ăn**: suất ăn → mẻ → lô → NCC. Chưa có đường đi ngược lại: có một mã giao dịch trên Etherscan hoặc trên nhãn "Đã niêm phong" thì không biết nó là dữ liệu nào.

Hai cột để tra đã có sẵn index duy nhất: `blockchain_proofs.transaction_hash` và `blockchain_proofs.record_id`. Spec này không cần migration.

Sau `specs/sealed-record-lock`, dữ liệu đã niêm phong không sửa được, nên nút "Kiểm tra toàn vẹn" bằng cách dựng lại dữ liệu nghiệp vụ không còn cần. Spec này đối chiếu ở mức khác: **bằng chứng đã lưu** so với **bản ghi trên chain**.

## Clarifications

### Session 2026-12-01

- **Tra bằng mã nào?** Mã giao dịch (`transaction_hash`) là chính. Record ID (`record_id`, khóa trên contract) tra được cùng ô vì cùng dạng `0x` + 64 hex và đã có index. Data hash (`data_hash`) **ngoài phạm vi**: chưa có index, cần migration.
- **Ai dùng?** BGH và các vai có quyền `traceability.view` (cùng cổng với `chains/*`). **Không có API công khai** trong spec này.
- **Trường khác?** Mã thuộc trường khác trả 404 "Không tìm thấy", không trả 403, để không lộ mã đó có tồn tại.
- **Hồ sơ đăng ký?** Không bao giờ tra ra được (chỉ System Admin xem, và là luồng riêng).
- **Đối chiếu gì?** Ba lớp, đều không dựng lại dữ liệu nghiệp vụ:
  1. `snapshot` lưu trong DB băm lại ra đúng `data_hash`;
  2. `data_hash` bằng hash đọc từ contract (`getHash(record_id)`);
  3. giao dịch có trên chain, thành công, đúng block đã lưu.
- **RPC lỗi?** Kết quả là "Chưa kiểm tra được", không bao giờ là "Không khớp".
- **Dữ liệu thô?** API không trả `snapshot` nguyên bản. Trả bản **tóm tắt đọc được** (tên NCC, nguyên liệu, món, lô, số lượng…) dựng từ `snapshot`.
- **Mã của một đơn giao hàng ra cả đơn, món nào dùng gì?** Bản ghi kiểm nhận và khai báo chứa **mọi** mặt hàng của đơn, nên tra bằng mã đó thấy cả những lô món đang xem không dùng. Với loại này, mỗi mặt hàng kèm **"đã dùng cho"**: món, mẻ, bữa, ngày (từ `cooking_batch_lots`), hoặc "Gia vị dùng chung" của bữa (từ `menu_meal_seasoning_lots`). Mặt hàng chưa vào món nào có danh sách rỗng. Đây là phần truy xuôi theo lô của `specs/lot-forward-trace`, nhưng chỉ lấy tên món, mẻ, bữa và ngày; không tính số suất hay lớp ảnh hưởng.
- **Bước liên quan?** Trả các bằng chứng trước đó (theo hash trong `snapshot`), cùng bản ghi (các phiên bản khác) và, với mẻ nấu, các mẫu lưu của mẻ. Mỗi bước kèm mã giao dịch để tra tiếp.
- **Cache?** Không cache trong spec này. API chỉ cho người đã đăng nhập, nằm dưới rate limit chung của `/api`.

## Phạm vi

- Trong phạm vi:
  - `GET /blockchain-proofs/lookup?hash=0x…`.
  - Đối chiếu ba lớp.
  - Bản tóm tắt đọc được cho 5 loại bước.
  - Danh sách bước liên quan.
- Ngoài phạm vi:
  - API công khai.
  - Tra theo `data_hash`.
  - Cache kết quả.
  - Truy xuôi từ lô sang khối, lớp và số suất ảnh hưởng (thuộc `specs/lot-forward-trace`). Spec này chỉ cho biết lô đã vào món, mẻ, bữa nào.
  - Giải mã input giao dịch.
  - Đổi contract, migration, đổi cách tạo payload hay hash.
  - Đổi API `verify`.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Dán mã giao dịch, xem lại dữ liệu đã niêm phong (Priority: P1)

BGH dán mã giao dịch lấy từ Etherscan hoặc từ nhãn "Đã niêm phong". Hệ thống cho biết đó là bước nào, của đơn, mẻ hay mẫu nào, và những gì đã được niêm phong.

**Why this priority**: Đây là chức năng cốt lõi, tạo đường truy xuất từ blockchain về dữ liệu.

**Independent Test**: Với mỗi loại trong 5 loại bước, tạo bằng chứng `CONFIRMED`, gọi API bằng `transaction_hash`, kiểm tra phần tóm tắt có đúng các thông tin chính.

**Acceptance Scenarios**:

1. **Given** bằng chứng kiểm nhận của một đơn, **When** tra bằng mã giao dịch, **Then** trả loại bước "Kiểm nhận đơn giao hàng", số đơn, tên NCC, các mặt hàng và lô (tên nguyên liệu, mã lô, số lượng nhận), kết quả nhận hoặc từ chối.
2. **Given** bằng chứng mẻ nấu, **Then** trả mã mẻ, bữa, số suất, các món (tên món), các lô đã dùng kèm lượng.
3. **Given** bằng chứng mẫu lưu (lưu hoặc huỷ), **Then** trả món, lượng, vị trí lưu, giờ lấy mẫu, và với huỷ thì giờ và ghi chú huỷ.
4. **Given** bằng chứng phát suất, **Then** trả trường, ngày, các lớp (tên lớp), bữa và số suất.
5. **Given** mã là `record_id` thay vì mã giao dịch, **Then** vẫn tìm ra đúng bằng chứng.
6. **Given** mã không đúng dạng `0x` + 64 hex, **Then** 400 với thông điệp tiếng Việt.
7. **Given** mã không có, thuộc trường khác, hoặc thuộc hồ sơ đăng ký, **Then** 404 "Không tìm thấy mã này trong hệ thống".
8. **Given** người dùng không có quyền `traceability.view`, **Then** 403 như các API truy xuất khác.
9. **Given** bằng chứng khai báo hoặc kiểm nhận của một đơn có nhiều mặt hàng, **Then** mỗi mặt hàng có `usedBy` (món, mẻ, bữa, ngày; gia vị dùng chung ghi "Gia vị dùng chung") và `summary.overview` đếm số mặt hàng đã dùng và chưa dùng. Mặt hàng chưa dùng có `usedBy = []`.
10. Các loại bằng chứng khác (mẻ nấu, mẫu lưu, phát suất) không có `usedBy` và `overview`.

---

### User Story 2 - Đối chiếu on-chain / off-chain (Priority: P1)

Cùng kết quả tra cứu, hệ thống cho biết dữ liệu đã lưu có khớp với blockchain không.

**Why this priority**: Đây là lý do để tra bằng mã blockchain: chứng minh dữ liệu đúng như lúc niêm phong.

**Independent Test**: Dùng chain giả lập, cho từng lớp đúng hoặc sai và kiểm tra `verdict` và `checks`.

**Acceptance Scenarios**:

1. **Given** bằng chứng `CONFIRMED`, snapshot băm đúng, hash trên chain khớp, giao dịch đúng block, **Then** `verdict = MATCH`, cả ba lớp `PASS`.
2. **Given** `snapshot` đã bị đổi trong DB nên băm ra khác `data_hash`, **Then** `verdict = MISMATCH`, lớp `snapshot` `FAIL`.
3. **Given** hash trên chain khác `data_hash`, hoặc chain không có bản ghi, **Then** `MISMATCH`, lớp `chain` `FAIL`.
4. **Given** giao dịch không tìm thấy, bị revert, hoặc ở block khác với block đã lưu, **Then** `MISMATCH`, lớp `transaction` `FAIL`.
5. **Given** bằng chứng `PREPARED`, `SUBMITTED` hoặc `FAILED`, **Then** `verdict = NOT_ON_CHAIN`; chỉ kiểm lớp `snapshot`, hai lớp kia `SKIPPED`. Không gọi RPC.
6. **Given** RPC lỗi, hoặc bằng chứng thuộc mạng hay contract khác với cấu hình hiện tại, **Then** `verdict = UNCHECKED`, không bao giờ `MISMATCH`.
7. **Given** blockchain tắt (`BLOCKCHAIN_ENABLED` khác `true`), **Then** vẫn tra và tóm tắt được; `verdict` là `NOT_ON_CHAIN` hoặc `UNCHECKED`, không gọi RPC.

---

### User Story 3 - Đi tiếp theo chuỗi (Priority: P2)

Từ một bước, BGH thấy các bước liên quan và bấm sang tra tiếp bằng mã giao dịch của chúng.

**Why this priority**: Giúp lần ngược từ mẻ nấu về đơn giao hàng và NCC, nhưng không cần cho lần tra đầu tiên.

**Independent Test**: Tạo chuỗi kiểm nhận → mẻ nấu → mẫu lưu. Tra mẻ nấu phải thấy kiểm nhận ở "bước trước" và mẫu lưu ở "bước sau".

**Acceptance Scenarios**:

1. **Given** bằng chứng mẻ nấu, **Then** `related` có các kiểm nhận mà hash nằm trong `snapshot` (bước trước), các mẫu lưu của mẻ (bước sau), các phiên bản khác của cùng mẻ.
2. **Given** bằng chứng kiểm nhận, **Then** `related` có khai báo giao hàng của cùng đơn.
3. **Given** mẫu lưu, **Then** `related` có mẻ nấu cha và bản huỷ hoặc bản lưu còn lại.
4. **Given** phát suất, **Then** `related` có các mẻ nấu đã cấp suất và các phiên bản khác của cùng ngày.
5. Mỗi mục `related` có loại, phiên bản, trạng thái, mã giao dịch (có thể `null` nếu chưa gửi) và thời điểm. Chỉ có bước thuộc phạm vi của người dùng.

### Edge Cases

- Mã giao dịch của bằng chứng `FAILED` đã đổi giữa các lần gửi: chỉ tìm được mã đang lưu.
- Cùng một mã khớp vừa `transaction_hash` vừa `record_id`: không xảy ra vì hai giá trị là hai hash khác nhau; nếu xảy ra thì ưu tiên `transaction_hash`.
- Bằng chứng cũ không có `contract_address`: lớp `chain` đọc từ contract hiện tại, như `verify`.
- Tên NCC, nguyên liệu, món, lớp đã bị xoá hoặc không tìm thấy: hiện mã rút gọn thay vì lỗi.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: `GET /blockchain-proofs/lookup?hash=<0x + 64 hex>` MUST yêu cầu đăng nhập và quyền `traceability.view`. Phạm vi lấy từ `blockchainProofScope`: vai thuộc trường chỉ tra bằng chứng của trường mình; vai hệ thống không bị lọc.
- **FR-002**: Query MUST được kiểm tra bằng Zod `strictObject`: `hash` được cắt khoảng trắng, đúng dạng `0x` + 64 hex (không phân biệt hoa thường), đổi sang chữ thường.
- **FR-003**: Tìm theo `transaction_hash` trước, không thấy thì tìm theo `record_id`. Mọi truy vấn nằm trong `blockchain-proof.repository.ts`. Loại `REGISTRATION` MUST luôn bị loại. Không thấy, hoặc ngoài phạm vi, trả 404.
- **FR-004**: Phản hồi MUST gồm:
  ```
  {
    proof: { id, kind, version, eventType, dataHash, transactionStatus, transactionHash,
             blockNumber, networkName, contractAddress, explorerUrl, recordedAt, createdAt },
    chainRecordId: string,                      // record_id trên contract
    matchedBy: "TRANSACTION_HASH" | "RECORD_ID",
    verdict: "MATCH" | "MISMATCH" | "NOT_ON_CHAIN" | "UNCHECKED",
    checks: [{ key: "snapshot" | "chain" | "transaction",
               status: "PASS" | "FAIL" | "SKIPPED",
               message: string }],
    summary: { title, subtitle, facts: [{ label, value }],
               sections: [{ title, rows: [{ primary, secondary }] }] },
    related: [{ relation: "UPSTREAM" | "SAME_RECORD" | "DOWNSTREAM",
                kind, eventType, version, title,
                transactionStatus, transactionHash, recordedAt }]
  }
  ```
- **FR-005**: Ba lớp đối chiếu theo User Story 2. Lớp `chain` MUST đọc hash của `record_id` của bằng chứng (`proofRecordId`); lớp `transaction` dùng `chain.lookup(transaction_hash)` và so `blockNumber`. Chỉ gọi RPC khi bằng chứng `CONFIRMED`. Lỗi RPC cho `verdict = UNCHECKED`.
- **FR-006**: `verdict` được tính: có lớp `FAIL` → `MISMATCH`; bằng chứng chưa `CONFIRMED` → `NOT_ON_CHAIN`; lỗi RPC hoặc khác hệ thống → `UNCHECKED`; còn lại → `MATCH`. Lớp `FAIL` luôn thắng.
- **FR-007**: `summary` MUST dựng từ `snapshot` bằng hàm thuần (không truy vấn Prisma), cùng bảng tên do repository trả (NCC, trường, nguyên liệu, món, lớp, người thực hiện). Không có `snapshot` thô, id người dùng, hay biển số nào ngoài các trường được chọn trong tóm tắt.
- **FR-008**: `related` MUST gồm tối đa 30 mục, sắp xếp: bước trước, cùng bản ghi, bước sau; trong mỗi nhóm theo thời gian. Bước trước tìm theo hash nằm trong `snapshot` (`declarationHash`, `deliveryInspectionHash`, `cookingCompletedHash`, `previousHash`); cùng bản ghi tìm theo cùng đơn, mẻ, mẫu hoặc trường-ngày; bước sau của mẻ nấu là các mẫu lưu của mẻ. Mọi mục chịu cùng phạm vi FR-001.
- **FR-012**: Mỗi dòng của `summary.sections` MAY có `children` (dòng con hiện khi mở dòng): với đơn giao hàng là các lô của mặt hàng (mã lô, số lượng, hạn dùng), với mẻ nấu là các nguyên liệu của từng món (tên, lô, lượng). Mẻ nấu gộp "món" và "lô nguyên liệu" thành một danh sách món có `children`. Giao diện cho mở và đóng từng dòng.
- **FR-011**: Với bằng chứng `DELIVERY_DECLARED` và `DELIVERY_INSPECTED`, `summary` MUST kèm `overview` (dạng "7 mặt hàng · 5 đã dùng · 2 chưa dùng") và mỗi dòng mặt hàng MUST có `usedBy` (tối đa 20 mục, không trùng, theo ngày). Dữ liệu lấy bằng một truy vấn `lotUsage` ở repository theo các id lô trong `snapshot`. Id lô thuộc bằng chứng người dùng đã được phép xem nên không cần thêm bộ lọc phạm vi. Truy vấn không đổi dữ liệu và bị giới hạn 500 dòng mỗi nguồn.
- **FR-009**: API này MUST NOT thay đổi dữ liệu và MUST NOT ghi `verification_*`.
- **FR-010**: Khi blockchain tắt, API MUST NOT gọi RPC hay đọc file deployment.

### Key Entities

Không có thực thể mới, không migration.

- **BlockchainProof**: tra theo `transaction_hash` và `record_id` (unique index sẵn có).

## Success Criteria _(mandatory)_

- **SC-001**: Test cho cả 5 loại bước: tra bằng mã giao dịch và bằng `record_id`, nhận đúng bản tóm tắt.
- **SC-002**: Test cho từng tổ hợp lớp đối chiếu ở User Story 2, gồm lỗi RPC → `UNCHECKED`.
- **SC-003**: Test phạm vi: mã của trường khác, hồ sơ đăng ký, mã không tồn tại, đều 404; thiếu quyền 403; mã sai dạng 400.
- **SC-004**: Phản hồi không chứa `snapshot`, `createdByUserId`, `lastError`, hay id người dùng.
- **SC-005**: `npm run validate`, `test:unit` pass. Không migration, contract không đổi.
- **SC-006**: Test với đơn gồm lô dùng ở nhiều món, lô chỉ là gia vị dùng chung, và lô chưa dùng: `usedBy` và `overview` đúng; loại bằng chứng khác không có hai trường này; danh sách bị cắt ở 20.

## Assumptions

- `transaction_hash` và `record_id` được lưu chữ thường (ethers và `keccakId` trả chữ thường).
- Bảng `blockchain_proofs` đủ nhỏ để tìm theo `data_hash IN (...)` cho phần "bước trước" mà không cần index; nếu lớn lên thì thêm index ở spec riêng.
- FE (`fe/`, `src/pages/SCHOOL/ReverseTrace`) làm ở PR riêng, theo hợp đồng ở FR-004.
