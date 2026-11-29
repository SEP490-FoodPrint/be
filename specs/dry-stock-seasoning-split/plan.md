# Plan

1. Prisma: enum `DryStockKind`; cột `dryStockKind` trên `IngredientEntry` và `SupplierContractItem`. Hai migration: `20261213000100_dry_stock_kind_enum` (tạo enum) và `20261213000200_dry_stock_kind` (thêm cột, phân loại dữ liệu cũ, đổi vai trò dòng công thức, thêm CHECK).
2. `supplier-onboarding`: validation `dryStockKind` (bắt buộc với `DRY_STOCK`, cấm với `DIRECT_USE`), lưu ở hồ sơ, `contractHandlingItems` chặn kích hoạt khi thiếu loại con, `syncIngredientEntries` so sánh cặp (handlingType, dryStockKind), khóa chỉ khi đổi handlingType, sự kiện ghi nhãn đầy đủ. Response `SuppliedIngredient` thêm `dryStockKind`; `changes.from/to` thành `{ handlingType, dryStockKind }`.
3. `ingredient-entry`: select thêm `dryStockKind`.
4. `dish`: `isSeasoningEntry`; `assertRecipeEntry(strictKind)` bật khi lưu món; options trả `dryStockKind`, `mainAllowed`, `seasoningAllowed` theo FR-004.
5. `menu`: `seasoningWhere` và `activeSeasoningEntries` lọc `dryStockKind = SEASONING`; options trả `dryStockKind`.
6. Test: cập nhật test có sẵn bị ảnh hưởng, thêm ca TC1–TC10 của task.
