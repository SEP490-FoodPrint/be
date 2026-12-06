# Kế hoạch PR8 backend

1. Dùng schema và migration do T19-30 bàn giao. Dọn các phép chiếu, sắp xếp và lệnh ghi Prisma còn dựa vào cột cũ.
2. Kiểm tra mã bữa của món trong cùng transaction ghi món. Xóa cấu hình giờ trùng lặp khỏi organization và dùng danh mục bữa trong ngữ cảnh trường và lập mẻ theo đợt.
3. Cập nhật kiểm thử và tài liệu module. Kiểm tra kiểu, build, lint, định dạng, bộ test unit và payload blockchain.

## Constitution Check

Giữ phân quyền và phạm vi trường hiện hành, validation ở schema, truy vấn trong các repository hiện có và ghi liên kết món trong transaction của service. Áp dụng phép chiếu DTO tường minh. Giữ migration đã áp dụng bất biến, dùng spec theo nhánh dự kiến `feat/drop-meal-type` và giữ mã nghiệp vụ hiện hành.
