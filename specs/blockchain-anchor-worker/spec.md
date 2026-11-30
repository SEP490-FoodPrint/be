# Feature Specification: Gửi giao dịch blockchain qua một hàng đợi duy nhất

**Feature Branch**: `feat/blockchain-anchor-worker`

**Created**: 2026-11-30

**Status**: Draft — chờ nhóm duyệt

**Input**: Nhiều bằng chứng `FAILED` do trùng nonce. Nhóm chọn cách 3: API chỉ tạo bằng chứng `PREPARED`; việc ký và gửi giao dịch chuyển sang hàng đợi BullMQ chỉ chạy một job tại một thời điểm trên toàn hệ thống; bằng chứng lỗi được tự gửi lại.

## Bối cảnh

`specs/unified-blockchain-proofs` tạo bằng chứng trong transaction nghiệp vụ, rồi `scheduleAnchor` gửi giao dịch ngay trong tiến trình API. Các lần gửi xếp hàng bằng một chuỗi Promise trong bộ nhớ (`enqueue` trong `blockchain-proof.service.ts`). Chuỗi này chỉ có tác dụng trong **một** tiến trình.

Hiện trạng gây lỗi:

- **Trùng nonce giữa các tiến trình.** Hai tiến trình dùng chung `BLOCKCHAIN_WRITER_PRIVATE_KEY` đều hỏi RPC "nonce tiếp theo" và nhận cùng một số. Giao dịch sau lỗi `nonce too low` hoặc `replacement transaction underpriced`, và bằng chứng chuyển `FAILED`. Ví dụ: hai instance API, API cộng thêm một tiến trình worker, hoặc nhiều máy dev cùng bật Sepolia.
- **Không tự gửi lại.** Bằng chứng `FAILED` nằm yên cho tới khi có người bấm "Gửi lại lên blockchain". Ví dụ ngày 13/12: 21 bằng chứng `FAILED` vì thiếu file deployment. Sửa cấu hình xong vẫn phải bấm tay từng cái.
- **Mất việc khi tiến trình dừng.** Bằng chứng `PREPARED` được tạo nhưng tiến trình dừng trước khi gửi (deploy lại, `tsx watch` khởi động lại) thì không bao giờ được gửi.
- **API gửi lại chặn request.** `POST …/anchor` chờ receipt ngay trong request HTTP, có thể tới 120 giây (`BLOCKCHAIN_RECEIPT_TIMEOUT_MS`).

`anchorVersion` hiện đã an toàn khi chạy lại: đọc chain trước, dùng lại giao dịch cũ nếu đã có `transaction_hash`, không gửi chồng khi giao dịch cũ còn chờ. Spec này giữ nguyên logic đó và chỉ đổi **ai gọi nó, gọi khi nào**.

## Clarifications

### Session 2026-11-30

- **Hàng đợi nào?** BullMQ trên Redis sẵn có, cùng cách với email outbox (`src/utils/email-outbox.ts`): prefix `foodprint:queue`, `jobId` bằng id bằng chứng để không trùng job.
- **Một job tại một thời điểm trên toàn hệ thống?** Dùng giới hạn đồng thời toàn cục của BullMQ (`queue.setGlobalConcurrency(1)`). Mọi tiến trình dùng chung Redis chỉ chạy một job gửi tại một thời điểm, nên chỉ một nơi hỏi nonce.
- **Bảng `blockchain_proofs` là nguồn sự thật, không phải Redis.** Một vòng quét định kỳ đọc DB để đưa job vào hàng đợi. Redis mất job, hoặc API không đẩy được job, thì vòng quét sau vẫn tìm ra. Không thêm cột, không migration: dùng `transaction_status`, `attempt_count`, `updated_at` sẵn có.
- **Tự gửi lại bao nhiêu lần?** `FAILED` tự gửi lại tối đa 6 lần tính theo `attempt_count`. Khoảng chờ tăng dần: 1, 2, 4, 8, 16, 30 phút. Quá 6 lần thì dừng tự động, người có quyền `anchor` vẫn bấm gửi lại được.
- **Bấm "Gửi lại" làm gì?** API chuyển bằng chứng `FAILED` về `PREPARED`, đánh thức vòng quét, rồi trả ngay bằng chứng ở trạng thái `PREPARED`. API không chờ receipt. FE hiện có sẵn: `PREPARED` hiện "Đang niêm phong" và tự tải lại 8 giây một lần, nên FE không phải đổi.
- **Nhiều môi trường dùng chung một ví (mỗi môi trường một Redis)?** Hàng đợi không chặn được trường hợp này. Lỗi trùng nonce lúc đó được ghi rõ nguyên nhân và tự gửi lại theo lịch ở trên. Quy tắc vận hành "mỗi môi trường một ví writer" được ghi vào `blockchain/README.md`.
- **Blockchain tắt?** Không tạo hàng đợi, không quét, không kết nối RPC. Hành vi như hiện tại.

## Phạm vi

- Trong phạm vi:
  - Hàng đợi và worker gửi giao dịch, chạy trong tiến trình API.
  - Script `worker:blockchain` để chạy worker riêng nếu muốn.
  - Vòng quét bằng chứng cần gửi.
  - Tự gửi lại có giới hạn.
  - API `anchor` trả ngay.
  - Thông báo lỗi trùng nonce dễ hiểu.
  - Tài liệu vận hành.
- Ngoài phạm vi:
  - Đổi contract.
  - Migration.
  - Gom nhiều hash vào một giao dịch.
  - Quản lý nonce thủ công.
  - Đổi FE.
  - Đổi cách tạo payload và hash.
  - Đổi API `verify`.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Không còn lỗi trùng nonce trong cùng một hệ thống (Priority: P1)

Nhiều tiến trình BE dùng chung Redis và ví writer vẫn ghi bằng chứng lên chain lần lượt từng cái, không lỗi nonce.

**Why this priority**: Đây là nguyên nhân chính của các bằng chứng `FAILED`.

**Independent Test**: Khởi động runtime với hàng đợi giả lập. Hàng đợi được đặt giới hạn đồng thời toàn cục là 1, và đánh thức liên tục không làm các lượt quét chạy chồng nhau.

**Acceptance Scenarios**:

1. **Given** 2 NCC xác nhận giao cùng lúc trên hai instance API, **When** worker xử lý, **Then** hai giao dịch được gửi lần lượt và cả hai `CONFIRMED`.
2. **Given** API vừa tạo bằng chứng `PREPARED`, **When** transaction nghiệp vụ commit, **Then** request HTTP trả về ngay, và tiến trình API không tự gọi RPC để ký.
3. **Given** tiến trình chết giữa lúc chờ receipt (đang `SUBMITTED`), **When** job được chạy lại, **Then** worker dùng lại `transaction_hash` cũ, không gửi giao dịch thứ hai.

---

### User Story 2 - Tự gửi lại bằng chứng lỗi (Priority: P1)

Sau sự cố tạm thời (RPC lỗi, thiếu file deployment rồi được bổ sung, trùng nonce từ môi trường khác), các bằng chứng `FAILED` tự chuyển `CONFIRMED`, không cần ai bấm.

**Why this priority**: Không ai phải bấm "Gửi lại" cho từng bằng chứng sau mỗi sự cố.

**Independent Test**: Cho bằng chứng `FAILED` với `attempt_count` và `updated_at` khác nhau, rồi chạy vòng quét ở các thời điểm khác nhau. Chỉ những bằng chứng đã hết thời gian chờ và chưa quá giới hạn mới được đưa vào hàng đợi.

**Acceptance Scenarios**:

1. **Given** bằng chứng `FAILED`, `attempt_count = 1`, cập nhật cách đây 30 giây, **When** quét, **Then** chưa gửi lại. Sau 1 phút, **Then** gửi lại.
2. **Given** `attempt_count = 6`, **When** quét, **Then** không tự gửi lại nữa.
3. **Given** bằng chứng `PREPARED` từ trước khi tiến trình khởi động lại, **When** quét lần đầu, **Then** được gửi.
4. **Given** bằng chứng `SUBMITTED` quá thời gian chờ receipt cộng 1 phút, **When** quét, **Then** được đưa vào hàng đợi để tra lại giao dịch cũ.
5. **Given** lỗi trùng nonce, **Then** `last_error` ghi rõ: "Ví ghi blockchain đang được dùng ở nơi khác (trùng nonce). Hệ thống sẽ tự gửi lại."

---

### User Story 3 - Bấm "Gửi lại" không phải chờ (Priority: P2)

Người có quyền `anchor` bấm "Gửi lại lên blockchain" thì nhận phản hồi ngay. Thẻ niêm phong chuyển "Đang niêm phong" và tự cập nhật khi xong.

**Why this priority**: Request không còn treo tới 2 phút, nhưng không ảnh hưởng tới tính đúng.

**Independent Test**: Gọi `anchor` trên bằng chứng `FAILED`. API trả `PREPARED` mà không gọi `chain.anchor`, và có một lần đánh thức vòng quét.

**Acceptance Scenarios**:

1. **Given** bằng chứng `FAILED`, **When** gọi `POST …/anchor`, **Then** trả 200 với `transactionStatus = PREPARED`, rồi worker gửi sau đó.
2. **Given** bằng chứng `CONFIRMED`, **Then** vẫn 409 như hiện tại.
3. **Given** bằng chứng `PREPARED` hoặc `SUBMITTED`, **Then** trả 200 với trạng thái hiện tại và không đổi gì, vì bằng chứng đang chờ hoặc đang gửi.
4. Quyền và phạm vi giữ nguyên.

### Edge Cases

- Redis không kết nối được khi vòng quét đưa job vào hàng đợi: nghiệp vụ vẫn thành công (API không phụ thuộc hàng đợi), bằng chứng nằm ở `PREPARED`, và vòng quét gửi sau khi Redis hoạt động lại.
- Vòng quét chạy trên nhiều instance cùng lúc: `jobId` bằng id bằng chứng nên không tạo job trùng. Nếu có hai job chạy liên tiếp cho cùng một bằng chứng, job sau thấy `CONFIRMED` hoặc thấy hash đã có trên chain, nên không gửi lại.
- Hash trên chain khác hash đã lưu: vẫn `FAILED` như hiện tại. Gửi lại chỉ tốn một lần đọc chain, không gửi giao dịch. Bằng chứng dừng sau 6 lần.
- Bật blockchain nhưng thiếu cấu hình (file deployment, RPC): mỗi lần gửi `FAILED` với lỗi cấu hình. Sửa cấu hình xong thì lần tự gửi kế tiếp thành công.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Tiến trình API MUST NOT ký hay gửi giao dịch trong `scheduleAnchor`. `scheduleAnchor` chỉ báo cho vòng quét trong cùng tiến trình chạy sớm, và không bao giờ ném lỗi ra luồng nghiệp vụ.
- **FR-002**: Việc gửi MUST chạy trong worker BullMQ của hàng đợi `blockchain-anchor` (prefix `foodprint:queue`). Hàng đợi đặt giới hạn đồng thời toàn cục là 1, và mỗi worker có `concurrency: 1`. Job chỉ chứa `{ kind, id }` của bằng chứng; worker gọi `anchorVersion` với logic hiện có.
- **FR-003**: Vòng quét MUST chạy định kỳ 15 giây một lần, và ngay khi được đánh thức. Mỗi lần lấy tối đa 50 bằng chứng, cũ nhất trước, gồm:
  - `PREPARED`;
  - `FAILED` có `attempt_count < 6` và `updated_at` cách hiện tại ít nhất `min(2^(attempt_count−1), 30)` phút;
  - `SUBMITTED` có `updated_at` cách hiện tại hơn thời gian chờ receipt cộng 1 phút.

  Mỗi bằng chứng tìm được đưa vào hàng đợi với `jobId` là id bằng chứng. Job đang chờ hoặc đang chạy thì bỏ qua.

- **FR-004**: Mọi truy vấn của vòng quét MUST nằm trong `blockchain-proof.repository.ts`. Không thêm cột, không migration.
- **FR-005**: `POST /blockchain-proofs/:kind/versions/:versionId/anchor` MUST giữ quyền và phạm vi hiện tại, và xử lý theo trạng thái:
  - `CONFIRMED` → 409 như cũ;
  - `FAILED` → chuyển về `PREPARED` (giữ `last_error`, `attempt_count`), đánh thức vòng quét, trả 200 với bằng chứng sau cập nhật;
  - `PREPARED`, `SUBMITTED` → trả 200 với trạng thái hiện tại.

  API không chờ receipt.

- **FR-006**: Lỗi gửi do trùng nonce (mã ethers `NONCE_EXPIRED`, `REPLACEMENT_UNDERPRICED`, hoặc thông điệp chứa `nonce too low` / `nonce has already been used`) MUST được ghi vào `last_error` bằng thông điệp ở US2 kịch bản 5. Các lỗi khác giữ cách ghi hiện tại.
- **FR-007**: Khi `BLOCKCHAIN_ENABLED` khác `true`, runtime MUST NOT tạo hàng đợi, worker hay vòng quét.
- **FR-008**: Runtime MUST khởi động cùng API (`server.ts`) và đóng đúng thứ tự khi tắt: dừng vòng quét, chờ lượt quét đang chạy, đóng worker, đóng hàng đợi. Script `npm run worker:blockchain` chạy cùng runtime trong tiến trình riêng.
- **FR-009**: Tài liệu (`blockchain/README.md`, `.env.example`) MUST ghi rõ:
  - mỗi môi trường dùng một ví writer riêng;
  - gửi giao dịch cần Redis;
  - lịch tự gửi lại.

### Key Entities

Không có thực thể mới, không có migration.

- **BlockchainProof**: `transaction_status`, `attempt_count`, `updated_at`, `last_error` quyết định khi nào gửi hoặc gửi lại.

## Success Criteria _(mandatory)_

- **SC-001**: Test runtime xác nhận hàng đợi đặt giới hạn đồng thời toàn cục là 1 và các lượt quét không bao giờ chạy chồng nhau. Worker tạo với `concurrency: 1`.
- **SC-002**: Test vòng quét chọn đúng bằng chứng theo FR-003 ở mọi mốc `attempt_count` (0 tới 6) và mọi trạng thái.
- **SC-003**: `scheduleAnchor` và API `anchor` không gọi `chain.anchor` trong test.
- **SC-004**: `npm run validate` và `test:unit` pass. Không có migration, contract không đổi, FE không đổi.

## Assumptions

- Mọi instance API và worker của cùng một môi trường dùng chung một Redis, đúng với cấu hình hiện tại (rate limit và email outbox đều cần Redis).
- BullMQ 6.5 hỗ trợ `setGlobalConcurrency`.
- Lịch gửi lại tính từ `updated_at`. Repository gán cột này tường minh mỗi khi đổi trạng thái gửi, không dựa vào `@updatedAt` của Prisma.
