# Tasks: Khóa sửa dữ liệu sau khi niêm phong blockchain

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

`[P]` = làm song song được (khác file, không phụ thuộc). `[US1]`, `[US2]`, `[US3]` = user story trong spec.

## Phase 1: Nền tảng dùng chung

- [x] T001 Tạo `src/modules/blockchain-proof/sealed-record.ts`: các vị từ theo mốc (plan R1), `SEALED_MESSAGE`, `assertNotSealed` (FR-001, FR-002).
- [x] T002 [P] Thêm `tests/sealed-record.test.ts` cho T001; thêm file vào script `test:unit` trong `package.json`.
- [x] T003 Repository `blockchain-proof`: `sealProofs(db, query)` lấy bằng chứng phiên bản mới nhất theo lô chủ thể (plan R3).
- [x] T004 Service `blockchain-proof`: `sealProofs`, hàm thuần `sealView` và kiểu `SealViewDTO` trong `blockchain-proof.response.dto.ts`, dùng lại cách dựng `explorerUrl` (FR-004).
- [x] T005 [P] Unit test `sealView`/`sealProofs` (gộp trong `tests/sealed-record.test.ts`): `PREPARED`, `SUBMITTED`, `CONFIRMED`, `FAILED`, blockchain tắt, chưa có bằng chứng.

**Checkpoint**: `npm run typecheck`, `npm run test:unit`.

## Phase 2: Backend chặn sửa (US1)

- [x] T006 [US1] `supply-round`: thêm `assertNotSealed` theo trạng thái mẻ đã khóa dòng trước `mergePart` (R2 #8).
- [x] T007 [US1] `supply-round`: xác nhận và thêm kiểm tra phòng vệ ở `round-dish-planning.ts`, `restoreStockCompensations`, `applyBatchSample` (R2 #11, #12). Ghi kết quả xác nhận vào plan R2.
- [x] T008 [US1] [P] `supplier-order.dispatch`: nhánh đã giao mà dữ liệu khác trả `SEALED_MESSAGE` (R2 #1).
- [x] T009 [US1] [P] `delivery` kiểm nhận: phiếu đã `RECEIVED`/`REJECTED` trả `SEALED_MESSAGE` (R2 #4). Test hành vi chưa có (cần DB, làm ở T011).
- [x] T010 [US1] [P] `retained-sample`: ghi mẫu khác dữ liệu trả `SEALED_MESSAGE`; hủy lần hai giữ 409 (R2 #13, #14).
- [ ] T011 [US1] Unit test cho T006 đến T010 (đã có: `mergePart`, `applyBatchSample`, dispatch đổi biển số/giờ, mẫu lưu khác dữ liệu, hủy mẫu lần hai; còn: kiểm nhận lại phiếu đã xong qua `test:local -- lifecycle`) và các đường "chỉ thêm test" ở R2: top-up sau giao, `kitchen.complete` idempotent, phân bổ lại suất đã phát (SC-001).
- [ ] T012 [US1] Test SC-002: sau tiêu hao lô, hủy mẫu, từ chối phiếu, dựng lại payload và so khớp `data_hash`.

**Checkpoint**: `npm run test:unit`; `npm run test:local -- supplier-orders`.

## Phase 3: Cờ `seal` trong API chi tiết (US2)

- [x] T013 [US2] [P] `GET /deliveries/:id/inspection`: thêm `declarationSeal`, `inspectionSeal`.
- [x] T014 [US2] [P] `GET /supplier-orders/:id`: thêm `declarationSeal`.
- [x] T015 [US2] [P] `GET /cooking-batches/:id` thêm `seal`; `GET /cooking-batches/:id/food-samples` thêm `seal` cho từng mẫu.
- [x] T016 [US2] [P] `GET /meal-allocations`: thêm `seal` cho từng suất ăn.
- [x] T017 [US2] Unit test mapping `seal` cho T013 đến T016, gồm trường hợp blockchain tắt.

## Phase 4: Frontend

### Trang truy xuất (US3)

> Đã được FE PR #187 thay thế: trang `SCHOOL/Traceability` mới không có nút kiểm tra, mã giao dịch có link và nút sao chép qua `FingerprintValue`. `components/Traceability/*` không còn được dùng. T018 đến T021 bỏ, không làm.

- [x] ~~T018~~ [US3] (bỏ, xem ghi chú trên) `fe/src/components/Traceability/TraceabilityView.jsx`, `TraceSummary.jsx`: bỏ `verify`, `checked`, `verifyError` và nút "Kiểm tra toàn vẹn" (FR-007).
- [x] ~~T019~~ [US3] (bỏ, xem ghi chú trên) `TraceStopProofs.jsx`: bỏ pill kiểm tra, `verificationResult`, `links`; nhãn theo `transactionStatus`.
- [x] ~~T020~~ [US3] (bỏ, xem ghi chú trên) `fe/src/services/BlockchainProofService`: bỏ tham số `verify` phía FE; dọn `CHECK_STATES` nếu không còn dùng.
- [x] ~~T021~~ [US3] (bỏ, xem ghi chú trên) `npm run build`; kiểm tra tay trang nội bộ và công khai: không có nút kiểm tra, không có request `verify=true`.

### Màn hình nghiệp vụ (US2, giao cho người phụ trách)

> Đã làm ở FE PR #188 (nhánh `feat/sealed-record-lock` của `fe/`). Thêm: bỏ chức năng "Cập nhật mẫu lưu" ở `KitchenSamples` (chỉ sửa trên giao diện, không có API). Màn NCC đọc `declarationSeal` qua `GET /deliveries/management/:id` (cùng router supplier-order).

- [x] T022 [US2] Thành phần `fe/src/components/SealBadge` (nhãn, mã giao dịch có link và nút sao chép) cùng file `.module.scss`.
- [x] T023 [US2] [P] `src/components/BlockchainProof/BlockchainProofCard.jsx`: bỏ nút "Kiểm tra toàn vẹn" (dùng ở `IngredientInspect/DeliveryDetailView`, `KitchenCooking/BatchDetail`, `SYSTEM/OrgApprovalDetail/RegistrationDetail`); kiểm nhận khóa ô theo `inspectionSeal`.
- [x] T024 [US2] [P] Mẻ nấu và mẫu lưu (`SCHOOL/KitchenCooking/BatchDetail`): khóa ô theo `seal` (nút kiểm tra bỏ ở T023).
- [x] T025 [US2] [P] `SCHOOL/Traceability/component/TraceabilityBlockchainCard`: chỉ hiện nhãn theo `transactionStatus`, không hiện kết quả kiểm tra cũ.
- [x] T026 [US2] [P] NCC khai báo giao (`SUPPLIER/SupplierDeliveries`): khóa ô theo `declarationSeal`.
- [x] T027 [US2] [P] Phân bổ suất ăn: khóa suất đã phát theo `seal`.
- [x] T028 [US2] Xử lý chung khi nhận 409 `SEALED_MESSAGE`: hiện `Notice` rồi tải lại chi tiết.

## Phase 5: Tài liệu và kiểm tra cuối

- [x] T029 Ghi chú FR-10, FR-11 và tiêu chí "phát hiện thay đổi" của `specs/traceability-chain-view` đã được thay: ghi ở mục "Thay thế spec cũ" của `spec.md` này (spec gate không cho PR sửa spec của tính năng khác).
- [x] T030 Cập nhật `src/modules/README.md` (quy tắc khóa sau niêm phong, `sealed-record.ts`).
- [ ] T031 BE: `npm run validate`, `npm run test:unit`, `npm run spec:check`, `npm run test:local -- supplier-orders` (và `lifecycle` nếu T009 chạm luồng kiểm nhận); ghi kết quả thật vào PR.

## Phụ thuộc

- Phase 1 xong mới làm Phase 2 và 3.
- T018 đến T021 đã bỏ (FE PR #187).
- Phase 3 (BE) và Phase 4 (FE PR #188) đã xong.
- BE (Phase 1 đến 3, T029 đến T031) đi một PR vào `dev` của `be/`. FE đi PR riêng vào `main` của `fe/`, merge sau khi BE đã lên `dev`.
