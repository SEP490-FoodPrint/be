# Ảnh kiểm nhận của người kiểm tra chính

Branch: `fix/meal-traceability-primary-photo`

## Yêu cầu

- FR-001: Truy xuất bữa ăn chỉ cung cấp ảnh kiểm nhận và hash ảnh của vai trò `PRIMARY` trên từng phiếu giao. Giữ các quyết định, vai trò và thời gian kiểm nhận khác để trình bày lịch sử.
- FR-002: Ưu tiên cấu hình nhóm kiểm nhận được chụp tại thời điểm phiếu giao đến trường (`delivery_inspection_roles`). Thay đổi cấu hình BGH về sau không đổi vai trò chính của phiếu đã có snapshot.
- FR-003: Với phiếu cũ chưa có snapshot, dùng cấu hình kiểm nhận của trường tương ứng. Trường chưa cấu hình dùng mặc định hiện có. Đơn `DRY_STOCK` tiếp tục lấy bộ phận quản lý nguyên liệu làm vai trò chính theo chính sách đồ lưu kho.
- FR-004: Nếu người kiểm tra chính chưa có ảnh, không lấy ảnh của vai trò khác để thay thế. Vai trò `REQUIRED` hoặc `OPTIONAL` trả `photoUrl: null`, `photoHash: null`.
- FR-005: Không ghi lại ảnh, quyết định, cấu hình, chứng thực blockchain hay dữ liệu DB. Không đổi schema, quyền hoặc quy trình duyệt. Giữ nhãn tiếng Việt, mã lô của mẫu và cửa sổ xem ảnh không hiện SHA-256.

## Nghiệm thu

1. Trường cấu hình kho làm `PRIMARY`: chỉ ảnh kho xuất hiện dù ảnh bếp/phụ huynh có trước.
2. Snapshot của phiếu chỉ định bếp, cấu hình hiện tại chỉ định kho: chỉ ảnh bếp của phiếu đó xuất hiện.
3. Vai trò chính không có ảnh nhưng vai trò phụ có ảnh: không hiển thị ảnh phụ thay thế.
4. Cấu hình mặc định và đơn đồ lưu kho giữ đúng vai trò chính tương ứng.
