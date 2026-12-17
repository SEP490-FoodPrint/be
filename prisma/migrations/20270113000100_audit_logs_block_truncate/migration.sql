-- BC-07: nhật ký chỉ thêm dòng. Trigger theo dòng không chạy khi TRUNCATE,
-- nên chặn thêm ở mức câu lệnh bằng cùng hàm.
CREATE TRIGGER "audit_logs_no_truncate"
  BEFORE TRUNCATE ON "foodprint"."audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "foodprint"."audit_logs_append_only"();
