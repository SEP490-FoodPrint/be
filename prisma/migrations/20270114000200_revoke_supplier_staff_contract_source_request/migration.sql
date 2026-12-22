-- Thu hồi quyền contract_source.request khỏi INGREDIENT_SUPPLIER_STAFF:
-- chỉ quản trị viên nhà cung cấp (INGREDIENT_SUPPLIER_ADMIN) được xem/gửi/hủy yêu cầu bổ sung nguồn cung HĐ.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

DELETE FROM "foodprint"."role_permissions"
WHERE "role_id" IN (
  SELECT "id" FROM "foodprint"."roles" WHERE "code" = 'INGREDIENT_SUPPLIER_STAFF'
)
AND "permission_id" IN (
  SELECT "id" FROM "foodprint"."permissions" WHERE "code" = 'contract_source.request'
);

COMMIT;
