# Plan: Báo "Không còn duyệt được"

- `record-correction.service.ts`:
  - Tách các kiểm tra của `approve` thành `planSupplierApproval` / `planSchoolApproval(db, row, scope, lock)`: kiểm tra rồi trả về hàm ghi. `approve` gọi với `lock = true` trong transaction rồi chạy hàm ghi; thứ tự đọc, khoá và ghi không đổi.
  - `approvalBlocker(db, row)` gọi cùng hàm với `lock = false`, bắt `HttpError` và trả câu lỗi.
  - `toDTO` nhận thêm lý do; `toDTOs` tính lý do cho `list`, `get`, `history`.
- `record-correction.response.dto.ts`: thêm `approvalBlockedReason: string | null`.
- Không migration, không đổi repository hay validation.
- Test: thêm một test vào `tests/record-correction.test.ts`.
