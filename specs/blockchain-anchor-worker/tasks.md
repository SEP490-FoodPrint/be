# Tasks: Gửi giao dịch blockchain qua một hàng đợi duy nhất

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

`[P]` = làm song song được (khác file, không phụ thuộc). `[US1]`, `[US2]`, `[US3]` = user story trong spec.

## Phase 1: Repository và service

- [x] T001 Repository `blockchain-proof`: thêm `listDueAnchors(db, { maxAttempts, failedBefore, submittedBefore, take })` và `requeue(db, id)` (`FAILED` → `PREPARED`). Gán `updatedAt` tường minh trong `markSubmitted`, `markFailed`, `requeue` (FR-004, plan R3).
- [x] T002 Service: bỏ `enqueue`; `scheduleAnchor` gọi listener đánh thức; thêm `onAnchorScheduled` (FR-001).
- [x] T003 Service: `anchor()` xử lý theo FR-005, không chờ receipt (US3).
- [x] T004 Service: hàm thuần `retryDelayMs`, `dueAnchors(now)` theo FR-003 (US2).
- [x] T005 Service: hàm thuần `anchorError` cho lỗi trùng nonce, dùng trong `anchorVersion` (FR-006).

## Phase 2: Runtime

- [x] T006 `blockchain-anchor.runtime.ts`: hàng đợi `blockchain-anchor` có `setGlobalConcurrency(1)`; worker có `concurrency: 1` và `maxStalledCount: 1`; `dispatchAnchors`; `startBlockchainAnchorRuntime` có thể tiêm phụ thuộc. Tắt blockchain thì không tạo gì (FR-002, FR-003, FR-007).
- [x] T007 `server.ts`: khởi động và đóng runtime; `src/scripts/blockchain-worker.ts` và script `worker:blockchain` (FR-008).

## Phase 3: Test

- [x] T008 [P] Cập nhật `tests/blockchain-proof.test.ts`: `scheduleAnchor`, `anchor` mới, `dueAnchors`, `anchorError` (SC-002, SC-003).
- [x] T009 [P] Thêm `tests/blockchain-anchor-runtime.test.ts` vào `test:unit` (SC-001).

## Phase 4: Tài liệu

- [x] T010 [P] `blockchain/README.md`, `.env.example`: mỗi môi trường một ví writer, cần Redis, lịch tự gửi lại (FR-009). Spec `blockchain-anchoring` giữ nguyên (spec gate chỉ cho sửa spec của nhánh); phần gửi ngầm ở đó được spec này thay thế.

**Checkpoint**: `npm run validate`, `npm run test:unit`.
