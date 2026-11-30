# Implementation Plan: Gửi giao dịch blockchain qua một hàng đợi duy nhất

**Branch**: `feat/blockchain-anchor-worker` | **Spec**: [spec.md](./spec.md)

## Summary

Bỏ hàng đợi Promise trong bộ nhớ của `blockchain-proof.service.ts`. Thêm runtime `blockchain-anchor.runtime.ts` gồm ba phần, theo đúng mẫu email outbox:

- hàng đợi BullMQ `blockchain-anchor` với giới hạn đồng thời toàn cục là 1;
- worker gọi `anchorVersion` có sẵn;
- vòng quét đọc `blockchain_proofs` để đưa bằng chứng cần gửi vào hàng đợi.

API `anchor` chỉ chuyển `FAILED` về `PREPARED` rồi đánh thức vòng quét. Không migration, không đổi contract, không đổi FE.

## Technical Context

- BullMQ 6.5.0 (`Queue.setGlobalConcurrency`), `redis` 6.3, ethers 6.17, Prisma 7.
- Tái sử dụng:
  - `anchorVersion` (đọc chain trước, dùng lại `transaction_hash`, không gửi chồng);
  - cách tạo kết nối Redis cho hàng đợi trong `email-outbox.ts`;
  - cấu trúc start/stop có thể tiêm phụ thuộc của `email-runtime.ts`.

## Constitution Check

- **I. Phân lớp**:
  - Truy vấn vòng quét (`listDueAnchors`) và chuyển trạng thái (`requeue`) nằm trong repository.
  - Lịch gửi lại là hàm thuần trong service.
  - Runtime chỉ điều phối hàng đợi.
  - Controller không đổi.
- **II. Phân quyền**: API `anchor` giữ `scopedVersion(..., "anchor")`; worker chạy nền, không có principal và không trả dữ liệu ra ngoài.
- **III. An toàn DB và Redis**:
  - Không migration, không seed, không thao tác Azure.
  - Chỉ thêm khóa Redis dưới prefix `foodprint:queue` của hàng đợi mới; không xóa khóa wildcard, không flush.
- **IV. Transaction**: tạo bằng chứng vẫn trong transaction nghiệp vụ. Mọi thay đổi trạng thái gửi dùng `updateMany` có điều kiện trạng thái (đã có), nên các worker chạy đè nhau không ghi đè `CONFIRMED`.
- **V. Hợp đồng HTTP**: `POST …/anchor` giữ đường dẫn, quyền, dạng phản hồi. Chỉ đổi thời điểm: trả `PREPARED` ngay thay vì chờ `CONFIRMED`. FE đã xử lý trạng thái `PREPARED` (thăm dò 8 giây).
- **VI. Spec-driven**: `specs/blockchain-anchor-worker/`.

Không có vi phạm.

## Research

### R1. Chặn trùng nonce ở đâu?

**Quyết định**: giới hạn đồng thời toàn cục của BullMQ bằng 1.

- **Lý do**: Redis là thành phần dùng chung duy nhất giữa các instance. Khi chỉ một job chạy tại một thời điểm và job đó chờ receipt xong mới kết thúc, ethers luôn đọc nonce `pending` mới nhất. Vì vậy không cần tự quản lý nonce.
- **Phương án loại**:
  - `NonceManager` của ethers: chỉ đúng trong một tiến trình.
  - Khóa Redis tự viết (`SET NX`): BullMQ đã làm việc này.
  - Gom nhiều hash vào một giao dịch: phải đổi contract.

### R2. Nguồn job: đẩy từ API hay quét DB?

**Quyết định**: quét DB định kỳ, và API đánh thức vòng quét trong cùng tiến trình.

- **Lý do**: bằng chứng được tạo trong transaction nghiệp vụ. Đẩy job sau commit có thể mất nếu Redis lỗi hoặc tiến trình dừng. Quét DB bảo đảm không bỏ sót bằng chứng nào và không cần bảng outbox mới: chính `blockchain_proofs` đóng vai outbox.
- Đánh thức trong tiến trình giữ độ trễ thấp như hiện nay. Không có runtime (test, script) thì không có gì xảy ra, và lượt quét sau sẽ tìm ra.

### R3. Lịch tự gửi lại không cần cột mới

Chờ sau lần lỗi thứ `n` (`attempt_count = n`, n ≥ 1) là `min(2^(n−1), 30)` phút, tính từ `updated_at`. Dừng tự động khi `n ≥ 6`.

- `markFailed` đã tăng `attempt_count`.
- `markSubmitted`, `markFailed` và `requeue` gán `updatedAt` tường minh, để không phụ thuộc vào cách Prisma xử lý `@updatedAt` trong `updateMany`.

Repository lọc thô:

- `PREPARED`;
- `FAILED` có `attempt_count < 6` và `updated_at ≤ now − 1 phút`;
- `SUBMITTED` có `updated_at ≤ now − (receipt timeout + 1 phút)`.

Service lọc tiếp theo mốc chính xác.

### R4. Job chạy lại khi tiến trình chết

Worker có `maxStalledCount: 1`. Job bị treo do tiến trình chết sẽ được chạy lại một lần. Sau đó, nếu cần, vòng quét gặp lại bằng chứng ở trạng thái `SUBMITTED` quá hạn. Nhánh `SUBMITTED` của `anchorVersion` tra `transaction_hash` cũ, nên không gửi hai giao dịch cho cùng một bằng chứng.

### R5. Lỗi trùng nonce

Ethers v6 gán `code`: `NONCE_EXPIRED` cho nonce quá thấp, `REPLACEMENT_UNDERPRICED` cho trùng nonce với giao dịch đang chờ. Một số RPC chỉ trả thông điệp, nên bắt thêm `nonce too low` và `nonce has already been used`. Hàm thuần `anchorError(error)` đổi các lỗi này sang thông điệp tiếng Việt ở spec. Các lỗi khác giữ `safeError`.

## Thiết kế

```
Nghiệp vụ (tx) ── prepare*() ──> blockchain_proofs: PREPARED
      │ commit
      └─ scheduleAnchor(ref) ──> wake() (trong tiến trình)
                                   │
Vòng quét (15 giây hoặc khi wake) ─ listDueAnchors ─> queue.add({kind,id}, jobId=id)
                                   │
Worker BullMQ (toàn cục 1 job) ─── anchorVersion(ref) ─> chain.anchor → CONFIRMED / FAILED
```

Tệp:

- `src/modules/blockchain-proof/blockchain-anchor.runtime.ts` (mới):
  - `createAnchorQueue`, `createAnchorWorker`, `dispatchAnchors`;
  - `startBlockchainAnchorRuntime(db, deps)` trả `{ stop }`.
- `blockchain-proof.service.ts`:
  - bỏ `enqueue`;
  - `scheduleAnchor` gọi các listener đánh thức; thêm `onAnchorScheduled(listener)`;
  - `anchor()` dùng `requeue`;
  - thêm `dueAnchors(now)` và hàm thuần `retryDelayMs(attempts)`;
  - thêm `anchorError`.
- `blockchain-proof.repository.ts`: `listDueAnchors`, `requeue`; gán `updatedAt` trong `markSubmitted`/`markFailed`.
- `src/server.ts`: khởi động và đóng runtime.
- `src/scripts/blockchain-worker.ts`, script `worker:blockchain` trong `package.json`.
- Tài liệu: `blockchain/README.md`, `.env.example`. Spec `blockchain-anchoring` giữ nguyên; spec này thay phần "gửi ngầm sau khi commit" của nó.

## Test

Tất cả unit, không cần Redis hay DB thật. Hàng đợi và worker là đối tượng giả, tiêm vào runtime như `email-runtime.test.ts`.

- `tests/blockchain-proof.test.ts`:
  - `scheduleAnchor` không gửi, chỉ đánh thức;
  - `anchor` chuyển `FAILED` → `PREPARED`, không gọi chain; `PREPARED`/`SUBMITTED` trả nguyên trạng; `CONFIRMED` trả 409;
  - `dueAnchors` theo lịch R3;
  - `anchorError` với các lỗi nonce.
- `tests/blockchain-anchor-runtime.test.ts` (mới, thêm vào `test:unit`):
  - tắt blockchain thì không tạo gì;
  - đặt giới hạn đồng thời toàn cục 1;
  - vòng quét thêm job đúng `jobId` và bỏ qua job đang chờ hoặc đang chạy;
  - đánh thức chạy vòng quét ngay, không chạy chồng;
  - thứ tự đóng;
  - các lượt quét không chạy chồng; đánh thức giữa lượt chạy thêm đúng một lượt (SC-001).
