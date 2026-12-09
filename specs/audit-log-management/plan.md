# Kế hoạch backend nhật ký thao tác (BC-07, đợt A)

1. Migration `20270105000100_audit_logs`:
   - Bảng `audit_logs`, các CHECK sau:
     - `action` và `entity_type` là mã chữ hoa;
     - `summary` không rỗng;
     - `changes` là mảng;
     - người làm và vai trò cùng có hoặc cùng không.
   - FK tới `schools` và `users`, `ON DELETE RESTRICT`.
   - Bốn index: theo thời gian, theo đối tượng, theo người làm, theo hành động. Tất cả bắt đầu bằng `school_id`.
   - Trigger `audit_logs_append_only` chặn UPDATE/DELETE.
   - Quyền `audit_log.view`, cấp cho `SCHOOL_ADMINISTRATION`; cập nhật `permission-catalog.ts` cho khớp.
   - Prisma: model `AuditLog` và các quan hệ ngược ở `School`, `User`.
2. Module `audit-log`:
   - `catalog`:
     - danh mục hành động, loại đối tượng, nhãn vai trò;
     - `diffFields`: so trước/sau theo danh sách khai báo, che dữ liệu nhạy cảm và bí mật, cắt giá trị dài;
     - `readChanges`: đọc lại an toàn.
   - `repository`: `insert`, `list`, `count`, `find`, `related`, `actors`. Mọi truy vấn đều lọc `schoolId`.
   - `service`:
     - `record(tx, actor, schoolId, entry)` cho các service nghiệp vụ (kiểu `AuditLogWriter`);
     - `list`, `get`, `filters`: kiểm `audit_log.view`, lấy trường từ phiên, đổi khoảng ngày giờ Việt Nam sang UTC.
   - Lớp còn lại: validation (Zod strict), request/response DTO, controller, routes. Đăng ký `/api/audit-logs`.
3. Gọi `record` trong các giao dịch sẵn có:
   - `record-correction.service`: `create`, `approve`, `reject`, `withdraw`. Ghi `changes` dạng "giá trị + đơn vị". Writer truyền qua `options.audit`.
   - `user.service`: `createSchoolAccount`, `updateSchoolAccount`, `toggleAccountStatus`. Writer là tham số cuối.
   - `permission.service.toggle`: ghi khi tác nhân thuộc trường và trạng thái quyền đổi.
   - `school-time-window.service.replaceMine`: đọc mốc cũ trước khi ghi, rồi so theo từng quy trình.
4. Test:
   - `tests/audit-log.test.ts`: so trường, che, đọc lại, phạm vi trường, quyền, khoảng ngày, kiểm truy vấn.
   - Mở rộng `record-correction.test.ts` và `school-time-windows.test.ts` bằng writer giả.
