-- TASK-13 (.task_specs/TASK-13-dry-stock-seasoning-split.md) — phần enum, tách riêng như các migration enum trước.
-- Chỉ thêm kiểu mới, không đổi dữ liệu.
CREATE TYPE "foodprint"."dry_stock_kind" AS ENUM ('SEASONING', 'DRY_GOODS');
