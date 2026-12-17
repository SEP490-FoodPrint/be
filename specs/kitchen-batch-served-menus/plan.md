# Implementation Plan: API mẻ nấu của bếp trả mọi thực đơn mẻ phục vụ

**Spec**: [spec.md](./spec.md)

## Thay đổi

- `src/modules/kitchen/kitchen.repository.ts`: `kitchenDetailSelect` và `kitchenSummarySelect` chọn thêm `dishes.menuDishes.menuDayId` (sắp xếp theo `menuDayId`).
- `src/modules/kitchen/kitchen.service.ts`: hàm `servedMenuDayIds` gom thực đơn từ dòng nối (không trùng, sắp xếp), dự phòng `[menuDayId]`; dùng trong `dto` và `getAll`.
- `src/modules/kitchen/kitchen.response.dto.ts`: thêm `menuDayIds` vào `CookingBatchDetailDTO`, `CookingBatchSummaryDTO`.
- `tests/kitchen-nutrition-lists.test.ts`: test mẻ nấu chung và mẻ cũ.

## Không đổi

Schema, migration, bộ lọc, quyền. FE dùng trường mới ở PR FE riêng (`fix/kitchen-shared-batch-menus`).
