# Kế hoạch backend điều chỉnh dữ liệu đã niêm phong (BC-04, đợt 1)

1. Migration `20270102000100_record_corrections`:
   - Bảng `record_corrections`, gắn với đúng một chủ thể: `delivery_id` cho `DELIVERY_INSPECTION`, `cooking_batch_id` cho `COOKING_BATCH`.
     - Lưu `changes` (JSON mảng, không rỗng), `reason`, trạng thái, người yêu cầu, người quyết định, `base_proof_id`, `new_proof_id`.
   - CHECK:
     - `kind` và trạng thái thuộc tập cho phép;
     - chủ thể khớp `kind`;
     - đã quyết định thì có `decided_at`;
     - `APPROVED`/`REJECTED` có người quyết định;
     - `REJECTED` có ghi chú;
     - người quyết định khác người yêu cầu;
     - `new_proof_id` chỉ có khi `APPROVED`.
   - Unique partial: tối đa một `PENDING` cho mỗi phiếu giao, một cho mỗi mẻ. Unique `new_proof_id`.
   - Tạo lại `chk_blockchain_proofs_event` để `DELIVERY_INSPECTION`, `COOKING_BATCH` có `version >= 1`. `MEAL_DISTRIBUTION` giữ `version = 1`.
   - Thêm quyền `record_correction.approve`, cấp cho `SCHOOL_MANAGEMENT_BOARD`. Cập nhật `permission-catalog.ts` cho khớp.
   - Prisma: model `RecordCorrection`, các quan hệ ngược.
2. `blockchain-proof`:
   - `proofSelect` đọc thêm `nextProofs` (có phiên bản mới hơn chưa) và `correctionRecord.status`.
   - `rebuild`: kiểm nhận và mẻ nấu đã có phiên bản mới hơn thì đối chiếu với snapshot (`basis: "SNAPSHOT"`) (FR-009).
   - `classifyData`: thêm `unapprovedCorrection`. Phiên bản > 1 không có hồ sơ `APPROVED` cho ra `INVALID_PROOF` (FR-010).
   - `prepareCorrection`: tạo phiên bản `n+1` từ dữ liệu đã ghi, `previous_proof_id` là bản mới nhất, `change_reason` là lý do. Chạy trong transaction duyệt; `scheduleAnchor` sau commit.
3. Module `record-correction`, route `/api/record-corrections`:
   - `POST /`: gửi yêu cầu. Chạy trong `withSchoolTransaction` với quyền `delivery.inspect` hoặc `cooking_batch.complete` theo loại bản ghi.
     - Khoá dòng bản ghi; kiểm đã niêm phong và còn trong 7 ngày.
     - Kiểm bằng chứng mới nhất đã `CONFIRMED`, và chưa có yêu cầu `PENDING`.
     - Kiểm từng giá trị:
       - không giảm số lượng nhận dưới lượng đã dùng;
       - HSD không trước NSX;
       - đủ tồn kho để tăng lượng dùng.
     - Lưu `from`/`to` kèm nhãn lô.
   - `POST /:id/approve`, quyền `record_correction.approve`, trong một transaction:
     - không cho tự duyệt;
     - khoá bản ghi; bằng chứng mới nhất vẫn là `base_proof_id`; giá trị hiện tại vẫn bằng `from`;
     - ghi giá trị mới cùng biến động tồn kho có điều kiện tồn không âm, kèm `inventory_transactions` `ADJUSTMENT_IN`/`ADJUSTMENT_OUT`;
     - chuyển trạng thái có điều kiện `PENDING`;
     - `prepareCorrection`; gắn `new_proof_id`.
   - `POST /:id/reject`: ghi chú bắt buộc, không tự từ chối.
   - `POST /:id/withdraw`: chỉ người gửi.
   - `GET /`: BGH xem cả trường, người gửi xem yêu cầu của mình; lọc theo trạng thái, phân trang.
   - `GET /:id`.
   - `GET /records/:kind/:recordId`: lịch sử yêu cầu và mọi phiên bản bằng chứng của bản ghi.
4. Test:
   - unit `tests/record-correction.test.ts`, gồm:
     - gửi, duyệt, từ chối, rút yêu cầu;
     - không tự duyệt; giới hạn 7 ngày; dữ liệu đổi sau khi gửi;
     - tồn kho; kiểm tra đầu vào;
     - bộ phân loại `unapprovedCorrection`.
   - Chạy typecheck, build, lint, `test:unit`, `prisma validate`, `prisma migrate diff`.

## Constitution Check

- Phân quyền:
  - phạm vi trường lấy từ `AuthPrincipal` qua `withSchoolTransaction`;
  - không dùng id trường từ query hoặc body;
  - quyền được nạp lại trong transaction.
- Transaction: mọi đọc kiểm tra và ghi của một lần duyệt dùng cùng `tx`; khoá dòng bản ghi tránh duyệt song song.
- Không sửa migration cũ; ràng buộc CHECK nằm trong migration SQL.
- Bằng chứng cũ không bị sửa; thêm phiên bản bằng `createVersion` sẵn có.
- Thông báo lỗi tiếng Việt.
