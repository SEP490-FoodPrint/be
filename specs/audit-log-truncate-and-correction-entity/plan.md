# Plan: Gia cố nhật ký thao tác

- Migration mới `20270113000100_audit_logs_block_truncate`: `CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ... FOR EACH STATEMENT` dùng lại hàm `audit_logs_append_only()`. Không đổi schema Prisma.
- `record-correction.service.ts` → `auditOf`: `entityType: "RECORD_CORRECTION"`, thêm `correlationId: row.id`.
- Test: cập nhật `tests/record-correction.test.ts` kiểm hai trường trên.
