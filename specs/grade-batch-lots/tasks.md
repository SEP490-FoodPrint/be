# Tasks

## T1 — `GradeBatchLotDto` — xong

Năm trường: `ingredientLotId`, `lotCode`, `ingredientName`, `deliveryNo`, `supplierName`. Không có khối lượng (P4).

## T2 — `batchLotsOf` — xong

Lọc `entry.dishId === dishId` (P1), `Set` theo `lot.id` (P3), sắp theo `lotCode` bằng `localeCompare(..., "vi")`. Không truy vấn thêm.

## T3 — Gắn vào `buildDishTraceDto` — xong

Một chỗ duy nhất; cả hai đường (đã phân bổ và trước phân bổ) đều qua đây.

## T4 — Test — xong

1 test trong `tests/meal-traceability.test.ts` (tổng 12), phủ cả bốn yêu cầu:

- P1: một lô `dishId: "dish-9"` trong cùng mẻ không xuất hiện.
- P2: assert đủ `deliveryNo` và `supplierName`.
- P3: cùng một lô ghi hai dòng chỉ hiện một lần.
- P4: `Object.keys` của một lô đúng năm trường, không có `quantityUsed`.

## Chưa làm

Phần giao diện (hiện mẻ ↔ lô ↔ NCC ↔ đợt nhập trên trang truy xuất) ở PR riêng của `fe`, sau khi PR này vào `dev`.
