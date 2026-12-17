# Spec: Gia cố nhật ký thao tác (BC-07)

## Bối cảnh

Kiểm thử ngày 16/12/2026 trên DB local tìm ra hai lỗi của nhật ký thao tác (`specs/audit-log-management`):

1. Trigger `audit_logs_append_only` khai báo `FOR EACH ROW` cho UPDATE/DELETE. `TRUNCATE foodprint.audit_logs` không kích hoạt trigger theo dòng nên xoá sạch được toàn bộ nhật ký.
2. Commit 3c0ef83 (11/12/2026) đổi `auditOf` trong `record-correction.service.ts`: dòng nhật ký điều chỉnh mang `entityType = SCHOOL_CONFIGURATION` và mất `correlationId`. Màn Nhật ký hiển thị "Cấu hình trường", lọc "Điều chỉnh hồ sơ" không ra, mất mục "Cùng hồ sơ".

## Yêu cầu

- FR-001: `TRUNCATE` bảng `foodprint.audit_logs` bị từ chối với cùng lỗi "audit_logs chỉ cho phép thêm dòng".
- FR-002: Nhật ký gửi, duyệt, từ chối, rút yêu cầu điều chỉnh ghi `entityType = RECORD_CORRECTION`.
- FR-003: Các dòng nhật ký của cùng một yêu cầu điều chỉnh có chung `correlationId` = id yêu cầu.

## Ngoài phạm vi

- Không sửa các dòng nhật ký đã ghi sai trước đây (bảng chỉ thêm dòng).
- Không thu hồi quyền TRUNCATE ở mức role DB; quyền role do hạ tầng quản lý.
- Không neo nhật ký lên blockchain.

## Tiêu chí chấp nhận

- SC-001: Trên DB đã áp migration, `TRUNCATE foodprint.audit_logs` báo lỗi và số dòng không đổi.
- SC-002: Test `record-correction` kiểm `entityType` và `correlationId` của bản ghi nhật ký.
