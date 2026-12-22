-- BUG-01: Quản trị viên Nhà trường (SCHOOL_ADMINISTRATION) không truy cập danh mục món ăn và thực đơn.
-- Thu hồi quyền menu.view còn sót trong role_permissions (permission-catalog.ts đã bỏ).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

DELETE FROM "foodprint"."role_permissions"
WHERE "role_id" IN (
  SELECT "id" FROM "foodprint"."roles" WHERE "code" = 'SCHOOL_ADMINISTRATION'
)
AND "permission_id" IN (
  SELECT "id" FROM "foodprint"."permissions" WHERE "code" = 'menu.view'
);

COMMIT;
