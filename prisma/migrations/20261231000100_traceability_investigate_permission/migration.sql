BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

-- Investigation tooling (reverse trace) is the school management board's alone
-- (specs/reverse-trace-graph). Administrator-disabled permissions and per-user
-- denials are preserved: only the catalog rows below are inserted.
INSERT INTO foodprint.permissions (code, name, module, action, description)
VALUES ('traceability.investigate', 'Điều tra truy xuất ngược', 'traceability', 'investigate',
        'Tra cứu mã giao dịch và mã nghiệp vụ, duyệt quan hệ nguồn - đích và xem phạm vi ảnh hưởng khi điều tra sự cố.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO foodprint.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM foodprint.roles role
JOIN foodprint.permissions permission ON permission.code = 'traceability.investigate'
WHERE role.code = 'SCHOOL_MANAGEMENT_BOARD'
ON CONFLICT DO NOTHING;
COMMIT;
