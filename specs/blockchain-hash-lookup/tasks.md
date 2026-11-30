# Tasks: Truy xuất ngược theo mã giao dịch blockchain

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

`[P]` = làm song song được (khác file, không phụ thuộc). `[US1]`, `[US2]`, `[US3]` = user story trong spec.

## Phase 1: Hợp đồng và hàm thuần

- [x] T001 Request/validation: `lookupQuerySchema` (`hash` đúng dạng `0x` + 64 hex, đổi chữ thường) trong `blockchain-proof.validation.ts` và `blockchain-proof.request.dto.ts` (FR-002).
- [x] T002 [P] `blockchain-proof.response.dto.ts`: `BlockchainProofLookupResponseDTO` và kiểu con (FR-004).
- [x] T003 [P] `blockchain-proof.lookup.ts`: `collectNameIds`, `summarize` cho 6 loại payload, `relatedRefs`, `verdictOf` (FR-006, FR-007, FR-008).

## Phase 2: Repository và service

- [x] T004 Repository: `findByHash` (giao dịch trước, record ID sau; phạm vi theo plan R2; loại `REGISTRATION`), `lookupNames`, `relatedProofs` (FR-003, FR-008).
- [x] T005 Service: `lookup` gồm kiểm quyền, ba lớp đối chiếu, tóm tắt, bước liên quan; 404 khi không thấy (FR-001, FR-005, FR-009, FR-010) [US1][US2][US3].
- [x] T006 Controller và route `GET /blockchain-proofs/lookup` đặt trước `/:kind/:recordId/versions` (FR-001).

## Phase 3: Test

- [x] T007 [P] `tests/blockchain-proof-lookup.test.ts` cho T003; thêm vào `test:unit` (SC-001, SC-002).
- [x] T008 [P] Cập nhật `tests/blockchain-proof.test.ts` cho T004 và T005 (SC-002, SC-003, SC-004).

## Phase 4: Lô đã dùng cho món nào (FR-011)

- [x] T009 Repository `lotUsage` và hàm thuần `lotIdsOf`, `usedBy`, `overview` trong `summarize`; DTO `usedBy`, `overview`.
- [x] T010 Service `lookup` gọi `lotUsage` cho đơn giao hàng.
- [x] T011 [P] Test thuần (`usedBy`, `overview`, giới hạn 20, không có dữ liệu) và test service (SC-006).

- [x] T012 `children` cho đơn giao hàng (lô) và mẻ nấu (nguyên liệu theo món) để giao diện cho mở từng dòng (FR-012).

**Checkpoint**: `npm run validate`, `npm run test:unit`.
