# Implementation Plan: Khóa sửa dữ liệu sau khi niêm phong blockchain

**Branch**: `feat/sealed-record-lock` | **Spec**: [spec.md](./spec.md)

## Summary

Gom quy tắc "đã qua mốc niêm phong thì không sửa" vào một module dùng chung (vị từ thuần theo trạng thái nghiệp vụ + lỗi 409 chuẩn). Gắn kiểm tra phòng vệ vào các đường ghi chưa tự kiểm tra trạng thái mẻ. Trả cờ `seal` trong 5 API chi tiết để FE khóa ô nhập. Bỏ kiểm tra toàn vẹn trên giao diện truy xuất. Không migration, không đổi contract, không đổi API verify.

## Technical Context

- Express 4, TypeScript strict (CommonJS), Prisma 7, PostgreSQL.
- Tái sử dụng:
  - `blockchainProofService` và repository `blockchain-proof` (đã có `latestDeliveryHashes`, `cookingBatchHashes`, `findSampleVersion`, `hasDistributionVersion`);
  - cách dựng `explorerUrl` hiện có trong service `blockchain-proof`;
  - `HttpError`, transaction do service sở hữu.
- FE: React 19 + Vite, `src/components/Traceability/*`, `src/services/BlockchainProofService`.

## Constitution Check

- **I. Phân lớp**:
  - Vị từ khóa là logic nghiệp vụ thuần, đặt trong `src/modules/blockchain-proof/sealed-record.ts`, không có truy vấn Prisma.
  - Truy vấn bằng chứng mới nằm trong `blockchain-proof.repository.ts`.
  - Controller không đổi.
- **II. Phân quyền**: không quyền mới. Cờ `seal` chỉ thêm vào API đã có kiểm tra phạm vi; tra bằng chứng theo ID đã được service xác thực phạm vi.
- **III. An toàn DB**: không migration, không trigger, không seed, không thao tác Azure.
- **IV. Transaction**: kiểm tra khóa đọc trạng thái trên dòng đã `FOR UPDATE` trong cùng transaction ghi (các service hiện đã khóa dòng: `lockedBatch`, `assertDeliveryContinuation`, khóa lô).
- **V. Hợp đồng HTTP**: chỉ thêm trường (`seal`, `declarationSeal`, `inspectionSeal`), không đổi trường cũ. Lỗi 409 dùng thông điệp tiếng Việt thống nhất.
- **VI. Spec-driven**: spec, plan, tasks trong `specs/sealed-record-lock/`.

Không có vi phạm.

## Research

### R1. Khóa theo trạng thái hay theo sự tồn tại của bằng chứng?

**Quyết định**: theo trạng thái nghiệp vụ (mốc).

- **Lý do**: bằng chứng `PREPARED` được tạo trong cùng transaction với mốc, nên hai cách cho cùng kết quả khi blockchain bật. Khi blockchain tắt thì không có bằng chứng, nhưng spec vẫn yêu cầu khóa. Khóa theo trạng thái cũng không cần thêm truy vấn ở đường ghi.
- **Phương án loại**: kiểm tra `blockchain_proofs` trước mỗi lần ghi. Cách này tốn thêm truy vấn và không khóa khi blockchain tắt.

Vị từ theo mốc:

| Bước               | Đã khóa khi                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Khai báo giao hàng | `delivery.status ∉ {CREATED, PREPARING, CANCELLED}`; phiếu bị hủy khi đang giao vẫn khóa vì đã có bằng chứng (xem R3) |
| Kiểm nhận          | `delivery.status ∈ {RECEIVED, REJECTED}`                                                                              |
| Mẻ nấu             | `cooking_batch.status = COMPLETED`                                                                                    |
| Mẫu lưu            | Bản ghi tồn tại (`STORED`). Chỉ cho phép một chuyển tiếp `STORED → DISPOSED`; sau `DISPOSED` khóa hoàn toàn           |
| Phát suất          | `meal_allocation.status ∈ {DISTRIBUTED, FINALIZED}`                                                                   |

### R2. Rà soát đường ghi (FR-003)

Rà ngày 30/11/2026 trên `dev`, bằng cách tìm mọi lệnh `create/update/upsert/delete*` lên các bảng bị khóa trong `src/modules`.

| #   | Đường ghi                                                                             | Bảng / trường                                                                    | Hiện trạng                                                                                    | Việc cần làm                                                          |
| --- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1   | `supplierOrderService.dispatch` (`POST /supplier-orders/:id/dispatch`)                | `deliveries.expected_arrival_at`, `vehicle_plate`                                | Đã qua `IN_TRANSIT` chỉ cho replay khi dữ liệu khớp (`matchesMetadata`, `isReplay`)           | Thêm test: gửi lại với biển số khác → 409 thông điệp chuẩn            |
| 2   | `supplierOrderRepository.confirmLot` / `confirm` (`POST …/top-up`)                    | `ingredient_lots.received_quantity`, `delivery_items.actual_quantity`            | Chỉ khi `preparation_stage = TOP_UP_PENDING`, tức trước khi giao                              | Không đổi; thêm test sau giao → 409                                   |
| 3   | `deliveryRepository.markArrived` (`POST /deliveries/:id/arrival`)                     | `deliveries.arrived_at`                                                          | Chỉ `IN_TRANSIT` và `arrived_at IS NULL`; không thuộc payload khai báo                        | Không đổi                                                             |
| 4   | Kiểm nhận (`POST /deliveries/:id/inspection`): `setStatus`, phiếu duyệt, `receiveLot` | `deliveries.status/received_at`, `delivery_approvals`, `ingredient_lots`         | Chỉ `ARRIVED`/`PENDING_APPROVAL` (`delivery.service` dòng ~997)                               | Đổi lỗi khi đã `RECEIVED`/`REJECTED` sang thông điệp chuẩn; thêm test |
| 5   | `deliveryRepository.cancelRemainder`                                                  | `deliveries.status`                                                              | Bỏ qua phiếu `RECEIVED`/`REJECTED`; `status` không thuộc payload khai báo                     | Không đổi                                                             |
| 6   | `attachDeliveryItemEntry`, `blockDeliveryLots`, tiêu hao lô trong `kitchen.complete`  | `ingredient_entry_id`, `ingredient_lots.status/available_quantity`               | Không thuộc payload                                                                           | Không đổi (edge case trong spec)                                      |
| 7   | `kitchen.confirm` / `kitchen.complete`                                                | `cooking_batches`                                                                | `COMPLETED` → trả kết quả cũ (idempotent); `confirm` chỉ từ `UNCONFIRMED`                     | Không đổi; thêm test                                                  |
| 8   | `supplyRoundRepository.mergePart` (gọi từ `finalizeReceivedDay`)                      | `cooking_batch_dishes.planned_portions`, `cooking_batches`, `cooking_batch_lots` | Hàm gọi yêu cầu phần `APPROVED` và mẻ chưa chính thức; **repository không lọc trạng thái mẻ** | **Thêm kiểm tra phòng vệ**: mẻ đích `COMPLETED` → 409                 |
| 9   | `supplyRoundRepository.cleanupRejectedDelivery`                                       | hủy hoặc xóa `cooking_batches`, `cooking_batch_lots`, `cooking_batch_dishes`     | Chỉ mẻ `PENDING_APPROVAL`, `ROUND1_APPROVED`, `ROUND2_APPROVED`                               | Không đổi                                                             |
| 10  | Xóa mẻ khi lập lại kế hoạch (`supply-round.repository` ~1050)                         | như trên                                                                         | Chỉ `PENDING_APPROVAL`, `ROUND2_APPROVED`                                                     | Không đổi                                                             |
| 11  | `round-dish-planning.ts` (đổi hoặc upsert `cooking_batch_lots`)                       | `cooking_batch_lots.quantity_used/sample_quantity`                               | Chạy trong luồng lập kế hoạch đợt; chưa thấy kiểm tra trạng thái mẻ ngay tại chỗ ghi          | **Xác nhận khi làm và thêm kiểm tra phòng vệ**                        |
| 12  | `restoreStockCompensations`, `applyBatchSample` trong `finalizeReceivedDay`           | `cooking_batch_lots`, `cooking_batches.sample_strategy`                          | Như #11                                                                                       | **Xác nhận khi làm và thêm kiểm tra phòng vệ**                        |
| 13  | Ghi mẫu (`POST /cooking-batches/:id/food-samples`)                                    | `retained_food_samples`                                                          | Đã có mẫu và dữ liệu khác → 409 "Mẻ đã có mẫu lưu."; dữ liệu khớp → trả cũ                    | Đổi thông điệp sang chuẩn; thêm test                                  |
| 14  | Hủy mẫu (`POST /retained-samples/:id/dispose`)                                        | `retained_food_samples.status/disposed_*`                                        | `DISPOSED` → 409 "Mẫu đã tiêu hủy."                                                           | Giữ (chuyển tiếp hợp lệ một lần); thêm test                           |
| 15  | `writeAllocationDay`, `writeMaterialAllocation` (`PUT /meal-allocations`, `/draft`)   | `meal_allocation_batches`, `meal_allocation_materials`                           | Chỉ suất `ALLOCATED`                                                                          | Thêm test: phân bổ lại suất đã phát → 409                             |
| 16  | `confirmAllocationDistribution` (`POST /meal-allocations/confirm-distribution`)       | `meal_allocations.status`                                                        | Đã `DISTRIBUTED` → trả view cũ                                                                | Không đổi                                                             |

**Kết luận**:

- Các đường từ #1 đến #16 không có đường nào hiện cho sửa trường đã băm sau mốc.
- #8, #11 và #12 không tự kiểm tra trạng thái mẻ mà dựa vào hàm gọi, nên cần thêm kiểm tra phòng vệ.
- Phần còn lại cần test khóa hành vi lại, và đổi thông điệp 409 cho thống nhất ở các đường người dùng chạm tới (#1, #4, #13).

Kết quả xác nhận khi làm Phase 2 (30/11/2026):

- #8 `mergePart`: thêm chặn ngay trong repository (`updateMany` mẻ với `status <> COMPLETED`, không khớp → `sealedError()`), chạy trước mọi lệnh ghi khác.
- #11 `applyBatchSample`: đọc thêm `status` của mẻ và gọi `assertNotSealed` trước khi cắt mẫu.
- #12 `restoreStockCompensations`: đã được chặn từ nguồn (`cutSampleRows` loại mẻ `CANCELLED`, `COMPLETED`), không cần sửa.
- #1, #4, #13 dùng `sealedError()`. Hủy mẫu lần hai (#14) giữ thông điệp "Mẫu đã tiêu hủy." vì rõ nghĩa hơn với người dùng.

### R3. Lấy dữ liệu cho `seal`

**Quyết định**: thêm vào repository `blockchain-proof` một hàm đọc theo lô `sealProofs(db, subjects)`. Hàm trả bằng chứng phiên bản mới nhất cho mỗi chủ thể, gồm `transactionStatus`, `transactionHash`, `networkName`, `createdAt`. Service `blockchain-proof` cung cấp `sealView(sealed, proof)`, hàm này dựng `explorerUrl` bằng hàm sẵn có.

**Lý do**: một truy vấn cho mỗi API chi tiết, không lặp logic `explorerUrl`.

Đã làm (Phase 1):

- Repository `sealProofs(db, { deliveryIds, cookingBatchIds, sampleIds, distributions })`: một truy vấn cho khai báo, kiểm nhận, mẻ, mẫu; một truy vấn riêng cho phân phối (kèm `snapshot`).
- Service `sealProofs(query, db?)` trả các `Map` theo id. Phân phối là bằng chứng theo trường và ngày, mỗi lần xác nhận một bữa thêm một phiên bản, nên suất ăn được gán vào bằng chứng mới nhất có `snapshot.allocations[].mealAllocationId` chứa nó.
- Hàm thuần `sealView(sealedByStatus, proof)`: có bằng chứng thì `sealed = true` dù trạng thái chưa qua mốc (ví dụ phiếu bị hủy khi đang giao); không có bằng chứng thì theo trạng thái.
- Lỗi khóa dùng `code = "SEALED_RECORD"` để FE nhận diện, không phải so chuỗi thông điệp.

Đã làm (Phase 3):

- Phiếu giao, đơn NCC, mẻ nấu, mẫu lưu: đọc bằng chứng qua quan hệ lồng `blockchainProofs: recordSealProofsSelect` ngay trong select chi tiết (không thêm truy vấn), rồi gọi hàm thuần `recordSeal(sealedByStatus, proofs, entityType)` chọn bằng chứng mới nhất đúng loại.
- Kiểu record để `blockchainProofs` là tùy chọn, nên dữ liệu giả trong unit test không có trường này được hiểu là "chưa có bằng chứng".
- Phân phối suất: `getToday` chỉ gọi `sealProofs({ distributions })` khi có bữa đã phát; `SealProofs.meals` gán bằng chứng theo `mealType` trong `snapshot.allocations`.

## Thiết kế mã

### Backend

- `src/modules/blockchain-proof/sealed-record.ts` (mới, thuần):
  - các vị từ `isDeclarationSealed`, `isInspectionSealed`, `isCookingBatchSealed`, `isSampleSealed`, `isDistributionSealed`;
  - `SEALED_MESSAGE = "Dữ liệu đã niêm phong, không thể sửa."`;
  - `assertNotSealed(sealed: boolean)`, ném `HttpError(409, SEALED_MESSAGE)`.
- `blockchain-proof.repository.ts`: `sealProofs`.
- `blockchain-proof.service.ts`: `sealProofs(query, db?)`, `sealView`, `recordSeal`.
- `blockchain-proof.response.dto.ts`: kiểu `SealViewDTO`.
- Gắn `seal` vào DTO chi tiết:

  | API                                       | Trường thêm                         |
  | ----------------------------------------- | ----------------------------------- |
  | `GET /deliveries/:id/inspection` (trường) | `declarationSeal`, `inspectionSeal` |
  | `GET /supplier-orders/:id` (NCC)          | `declarationSeal`                   |
  | `GET /cooking-batches/:id`                | `seal`                              |
  | `GET /cooking-batches/:id/food-samples`   | `seal` cho từng mẫu                 |
  | `GET /meal-allocations`                   | `seal` cho từng suất ăn             |

- Kiểm tra phòng vệ: `supply-round` (#8, #11, #12) đọc trạng thái mẻ đã khóa dòng rồi gọi `assertNotSealed`.
- Đổi thông điệp 409 ở #1, #4, #13 sang `SEALED_MESSAGE`. Giữ nguyên các nhánh replay hoặc idempotent.

### Frontend

- **Trang truy xuất** (phần của người phụ trách truy xuất):
  - `TraceabilityView`, `TraceSummary`: bỏ `verify`, `checked`, `verifyError` và nút "Kiểm tra toàn vẹn".
  - `TraceStopProofs`: bỏ pill kết quả kiểm tra và khối `verificationResult`, `links`. Nhãn theo `transactionStatus` ("Đã ghi lên blockchain", "Đang ghi", "Ghi chưa thành công"); bước chưa có bằng chứng hiện "Chưa có bằng chứng". Mã giao dịch có link và nút sao chép đã làm trước đó.
  - `BlockchainProofService`: bỏ tham số `verify` ở `getGradeChain` và `getPublicGradeChain` phía FE.
- **Màn hình khác** (giao cho người phụ trách):
  - `SCHOOL/IngredientInspect/component/DeliveryDetailView.jsx`, `SCHOOL/KitchenCooking/BatchDetail`, `SCHOOL/MealTraceability/component/TraceabilityBlockchainCard.jsx`: bỏ nút kiểm tra, khóa ô theo `seal`.
  - Màn hình NCC khai báo giao (`SUPPLIER/SupplierDeliveries`) và phân bổ suất: khóa ô theo `seal`.
  - Thành phần dùng chung `src/components/SealBadge` (nhãn + mã giao dịch) để các màn hình hiển thị giống nhau.
  - Khi nhận 409 có `SEALED_MESSAGE`: hiện `Notice` rồi tải lại chi tiết.

## Kiểm thử

- **Unit** `tests/sealed-record.test.ts` (mới, thêm vào script `test:unit`):
  - vị từ cho mọi trạng thái của từng bước;
  - `assertNotSealed`;
  - `sealView` với các `transactionStatus`, khi blockchain tắt và khi chưa có bằng chứng.
- **Unit theo module** (fake repository như test hiện có): các trường hợp "Việc cần làm" có test ở R2. Tối thiểu:
  - dispatch đổi biển số;
  - top-up sau giao;
  - kiểm nhận lại sau khi `RECEIVED`;
  - `mergePart` vào mẻ `COMPLETED`;
  - ghi mẫu khác dữ liệu;
  - hủy mẫu hai lần;
  - phân bổ lại suất đã phát.
- **DB-backed**: `npm run test:local -- supplier-orders` cho dispatch replay và đổi biển số; `lifecycle` nếu chạm luồng kiểm nhận.
- **SC-002**: trong test module, sau các thao tác hợp lệ (tiêu hao lô, hủy mẫu, từ chối phiếu), dựng lại payload và so với `data_hash` đã lưu.
- **FE**: `npm run build`; kiểm tra tay trang truy xuất nội bộ và công khai (không có nút kiểm tra, không có request `verify=true`).

## Rollback

Không có thay đổi schema. Rollback bằng revert PR. Cờ `seal` là trường thêm vào nên FE cũ bỏ qua được.

## Complexity Tracking

Không có vi phạm hiến chương.
