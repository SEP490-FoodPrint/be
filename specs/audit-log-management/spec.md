# Feature Specification: Nhật ký thao tác của trường (BC-07, đợt A)

**Feature Branch**: `feat/audit-log-management`

**Created**: 2026-12-10

**Status**: Đợt A: hạ tầng nhật ký, quyền xem, API đọc, ghi nhật ký cho điều chỉnh BC-04 và các thao tác quản trị của trường

**Input**: Lộ trình blockchain BC-07 "Audit Log". Phân tích Phase A ở `docs/BLOCKCHAIN_TRUY_XUAT_NGUOC_VA_BC07_PHAN_TICH.doc` (Phần B và Phần D).

## Bối cảnh

Hệ thống chưa có nhật ký thao tác dùng chung. Chỉ có lịch sử riêng lẻ theo nghiệp vụ:

- `record_corrections` (BC-04);
- snapshot của `blockchain_proofs`;
- lịch sử trạng thái của tài khoản, khiếu nại, sự cố.

Vì vậy chưa trả lời được các câu như "ai khoá quyền tài khoản kia", "ai đổi mốc thời gian quy trình" hay "ai duyệt điều chỉnh này".

Quyền hiện tại của `SCHOOL_ADMINISTRATION` chỉ có `dashboard.view`, `school.manage`, `school_user.manage`, `school_time_windows.view`.

## Clarifications

Các câu D1–D9 trong tài liệu phân tích chưa được trả lời từng câu. Ngày 10/12/2026 chủ dự án yêu cầu làm tiếp theo cột "Đề xuất". Các quyết định dưới đây là đề xuất mặc định, nhóm có thể đổi:

- **D1:** BC-07 làm trước BC-08.
- **D2:** Thêm quyền `audit_log.view`. Chỉ cấp cho `SCHOOL_ADMINISTRATION`, qua migration. BGH không có quyền này. Không tạo vai trò mới.
- **D4:** School Admin xem được giá trị trước/sau. Riêng dữ liệu nhạy cảm (khiếu nại, sự cố, dị ứng) chỉ ghi tên trường đã đổi (`masked`), không ghi giá trị. Đợt A chưa chạm vào nhóm nhạy cảm, nhưng cơ chế che đã có sẵn.
- **D5:** Phạm vi đợt A gồm:
  - điều chỉnh BC-04;
  - tài khoản của trường: tạo, sửa, khoá/mở khoá;
  - tắt/bật quyền của tài khoản;
  - mốc thời gian quy trình của trường.
  - Thực đơn, món, kiểm nhận, kho, mẻ nấu… để các đợt sau.
- **D6:** Service nghiệp vụ gọi hàm ghi một cách tường minh, trong cùng giao dịch với thao tác. Không dùng Prisma extension, không dùng trigger để tự bắt thay đổi.
- **D7:** Không dựng lại nhật ký cho quá khứ. Nhật ký bắt đầu từ ngày triển khai.
- **D8:** Chặn UPDATE/DELETE bằng trigger ngay trong migration này. Trigger chỉ chặn ở mức ứng dụng: người có quyền chủ DB vẫn gỡ được, nên không tuyên bố nhật ký bất biến tuyệt đối. Phương án pgAudit trên Azure để sau, vì cần kiểm tra Azure trước.
- **D9:** Không ghi thao tác bị từ chối quyền. Nhật ký lưu vô thời hạn.

## User Scenarios

1. **Quản trị trường xem nhật ký.** Màn nhật ký liệt kê thời gian, người làm, vai trò lúc làm, hành động, loại đối tượng, mã và tóm tắt.
   - Lọc theo hành động, loại đối tượng, người làm và khoảng ngày (giờ Việt Nam).
   - Tìm theo tóm tắt, mã, lý do hoặc tên người làm.
   - Mở chi tiết thì thấy từng trường đã đổi, dạng "trước → sau", và các dòng khác của cùng thao tác.
2. **BGH duyệt một điều chỉnh BC-04.** Nhật ký có hai dòng, gom chung theo mã yêu cầu: "Gửi yêu cầu điều chỉnh kiểm nhận …" và "Duyệt điều chỉnh …". Mỗi dòng ghi "Gạo tẻ · Số lượng nhận: 10 kg → 8 kg".
3. **Quản trị trường tắt một quyền của giáo viên.** Nhật ký ghi `Tắt quyền "…" của Nguyễn Thị Lan`, giá trị "Được dùng → Bị tắt".
4. **Thao tác lỗi rồi rollback.** Không còn dòng nhật ký nào, vì nhật ký nằm trong cùng giao dịch.

## Functional Requirements

- **FR-001:** Bảng `audit_logs` chỉ cho thêm dòng.
  - Cột: `school_id`, `actor_user_id`, `actor_role` (vai trò lúc làm), `action`, `entity_type`, `entity_id`, `entity_code`, `summary`, `changes` (mảng JSON), `reason`, `correlation_id`, `occurred_at` (mặc định `now()` của DB).
  - Trigger `audit_logs_append_only` chặn UPDATE và DELETE.
- **FR-002:** Người làm và thời điểm không bao giờ lấy từ client. Người làm lấy từ `AuthPrincipal` đã được đọc lại trong giao dịch; thời điểm do DB đặt.
- **FR-003:** Chỉ ghi các trường đã khai báo và thật sự đã đổi.
  - Trường nhạy cảm, hoặc có tên giống bí mật (password, token, secret, key, connection, credential), chỉ ghi `masked: true`.
  - Giá trị dài quá 200 ký tự thì bị cắt.
- **FR-004:** Ghi nhật ký trong cùng giao dịch với thao tác: thao tác rollback thì nhật ký cũng mất.
- **FR-005:** API chỉ đọc, đặt dưới `/api/audit-logs`:
  - `GET /` (danh sách, phân trang, lọc);
  - `GET /filters` (danh mục hành động, loại đối tượng, người làm);
  - `GET /:id` (chi tiết kèm các dòng cùng `correlation_id`).
  - Cả ba yêu cầu quyền `audit_log.view`, chỉ trả dữ liệu của trường trong phiên và gửi `Cache-Control: private, no-store`.
  - Không có API sửa hay xoá.
- **FR-006:** Ghi nhật ký cho các thao tác sau:
  - `record-correction`: gửi (`SUBMIT`), duyệt (`APPROVE`), từ chối (`REJECT`, kèm ghi chú làm lý do), rút (`WITHDRAW`). `correlation_id` là mã yêu cầu.
  - Tài khoản trường:
    - `CREATE`;
    - `UPDATE`, chỉ khi có trường đổi;
    - `STATUS_CHANGE`, chỉ khi trạng thái đổi.
    - Không bao giờ ghi mật khẩu.
  - Tắt/bật quyền của tài khoản trường: `PERMISSION_CHANGE`, chỉ khi trạng thái quyền thật sự đổi. Tài khoản nhà cung cấp chưa ghi, vì chưa có màn xem.
  - Mốc thời gian quy trình và hạn dùng tối thiểu của hàng khô: `CONFIGURATION_CHANGE`, chỉ khi có mốc đổi.
- **FR-007:** Danh mục `entity_type` có sẵn `BLOCKCHAIN_POLICY` để BC-08 dùng.

## Ngoài phạm vi

- Các nhóm nghiệp vụ của đợt sau: thực đơn, món, kiểm nhận, kho, mẻ nấu, lưu mẫu, phát suất, sĩ số, dị ứng, khiếu nại, sự cố.
- pgAudit trên Azure; hash chain cho nhật ký; ghi nhận thao tác bị từ chối quyền.
- Màn FE (làm ở repo `fe`, PR riêng).
