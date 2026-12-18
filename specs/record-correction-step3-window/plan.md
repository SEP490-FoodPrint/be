# Plan: Mốc "bước 3 chưa bắt đầu"

- `record-correction.service.ts`:
  - Thêm `stepThreeStarted(lots)` và `assertDeclarationCorrectable(delivery)` (danh sách trạng thái cho phép + bước 3).
  - `createSupplierCorrection` và nhánh duyệt NCC trong `approve` dùng `assertDeclarationCorrectable` thay cho chặn `arrivedAt`/`IN_TRANSIT`.
  - `buildDeclarationChanges` bỏ thay đổi `receivedQuantity`; nhánh duyệt NCC từ chối yêu cầu cũ có `receivedQuantity`.
  - `assertInspectionCorrectable` thành hàm đồng bộ: chỉ chặn `RECEIVED` -> `REJECT` khi bước 3 đã bắt đầu; bỏ chặn chuyến giao thay thế.
- `record-correction.repository.ts`: `readDeliveryForSupplier` lấy thêm `availableQuantity`, `status`, `cookingBatchLots` của lô; bỏ `replacements` khỏi `readDeliveryForInspection`; xoá `countActiveRequestDeliveries`; `applyDeclaration` bỏ nhánh ghi số lượng và tính lại `actualQuantity`.
- `record-correction.validation.ts`: bỏ `receivedQuantity` khỏi `declarationLotChange`.
- Không migration, không đổi schema Prisma, không đổi payload băm.
- Test: cập nhật `tests/record-correction.test.ts`.
