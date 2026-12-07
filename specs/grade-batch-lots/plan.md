# Plan

## Bước

1. `GradeBatchLotDto` trong `meal-traceability.response.dto.ts`; `lots` trên `GradeBatchDto`.
2. `batchLotsOf(cb, dishId)` trong service: lọc theo `dishId`, chống trùng theo `lot.id`, sắp theo `lotCode`.
3. Gọi trong `buildDishTraceDto` tại chỗ dựng `batches`.
4. Test.

## Rủi ro

`item.Delivery.Supplier` là quan hệ bắt buộc trong `cookingBatchTraceInclude`, nên `Supplier.name` không cần fallback. Tôi đã thử viết fallback `supplierNameSnapshot ?? Supplier?.name ?? "Không rõ"` và TypeScript bác: `Delivery` không có cột snapshot nào, và `Supplier` không nullable. Để fallback lại sẽ là phòng một trường hợp không tồn tại.

Giao diện cũ không đọc `lots` nên thêm trường không làm vỡ gì.

## Không làm trong đợt này

Mục 2 và 4 của BC-05 đợt 2 đã xong ở fe #227 (đọc `chainResult`/`coverage`, phân biệt `INVALID_PROOF` với bản sao hash sai). Projection công khai cho các trường mới của BC-03 đã xong ở be #274.
