-- BUG-03 (UC-63-3): nhân viên NCC xem, tìm danh mục nguyên liệu của chính NCC (chỉ đọc).
-- Quyền ingredient.view đã có trong danh mục; chỉ gán thêm cho INGREDIENT_SUPPLIER_STAFF.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

INSERT INTO "foodprint"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "foodprint"."roles" r
JOIN "foodprint"."permissions" p ON p."code" = 'ingredient.view'
WHERE r."code" = 'INGREDIENT_SUPPLIER_STAFF'
ON CONFLICT DO NOTHING;

COMMIT;
