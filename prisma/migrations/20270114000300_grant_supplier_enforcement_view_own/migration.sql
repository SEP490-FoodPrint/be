-- BUG-02 (E23): NCC xem quyết định chế tài của chính mình (/supplier/enforcement-decisions).
-- Quyền supplier_enforcement.view_own có trong permission-catalog.ts nhưng chưa từng được đưa vào DB:
-- bootstrap-authorization không gán quyền mới cho vai trò đã tồn tại, nên NCC Admin/Staff bị 403 và mất mục sidebar.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

INSERT INTO "foodprint"."permissions" ("code", "name", "module", "action", "description")
VALUES (
  'supplier_enforcement.view_own',
  'Xem quyết định chế tài của nhà cung cấp',
  'supplier_enforcement',
  'view_own',
  'Tài khoản nhà cung cấp xem chỉ đọc các quyết định chế tài đã áp dụng và hạn chế đang hoặc đã hiệu lực của chính nhà cung cấp, không kèm thông tin phiếu sự cố.'
)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "foodprint"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "foodprint"."roles" r
JOIN "foodprint"."permissions" p ON p."code" = 'supplier_enforcement.view_own'
WHERE r."code" IN ('INGREDIENT_SUPPLIER_ADMIN', 'INGREDIENT_SUPPLIER_STAFF')
ON CONFLICT DO NOTHING;

COMMIT;
