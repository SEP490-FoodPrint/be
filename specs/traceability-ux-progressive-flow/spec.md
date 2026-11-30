# Truy xuất nguồn gốc bữa ăn lũy tiến & Chuẩn hóa mã trường

Branch: `feat/traceability-ux-progressive-flow`

## Yêu cầu

- FR-001: Truy xuất bữa ăn theo khối (`GET /meal-traceability/grade`) hỗ trợ hiển thị lũy tiến theo từng chặng đã hoàn thành (NCC xuất hàng, kiểm nhận, chế biến, lưu mẫu, phân bổ suất), không bắt buộc chờ bước cuối (`MealAllocation`) mới trả dữ liệu.
- FR-002: Khi chưa có `MealAllocation`, hệ thống lấy món từ `MenuDayDish` đã duyệt và `CookingBatch` của ngày/bữa/khối; khớp các đơn giao hàng trong ngày theo nguyên liệu của món, đồng thời tổng hợp `blockchainProof` cho các chặng đã có bằng chứng.
- FR-003: Ảnh kiểm nhận trên từng phiếu giao chỉ cung cấp `photoUrl` và `photoHash` của vai trò `PRIMARY` theo snapshot tại thời điểm kiểm nhận hoặc cấu hình trường (`DRY_STOCK` mặc định bộ phận kho).
- FR-004: Mở rộng `DeliveryTraceDto` và `GradeDeliveryDto` thêm `batchNo` và `orderType` từ `SupplyRequest` để phân biệt đợt nhập hàng.
- FR-005: Tự động sinh mã trường chuẩn không dấu theo cấp học + tên (ví dụ `thminhkhai`, `thminhkhai-01`, `mgminhkhai`) và tránh trùng không phân biệt hoa/thường khi tạo trường mới.

## Nghiệm thu

1. Khi chưa có `MealAllocation` nhưng đã có đơn giao hoặc mẻ nấu, `getGradeMealTraceability` vẫn trả dữ liệu các bước đã thực hiện kèm blockchain proofs tương ứng.
2. Ảnh kiểm nhận giữ đúng quy tắc `PRIMARY` theo snapshot/cấu hình trường, không lấy ảnh vai trò khác thay thế.
3. Sinh mã trường tự động đúng định dạng và đảm bảo duy nhất khi trùng mã.
