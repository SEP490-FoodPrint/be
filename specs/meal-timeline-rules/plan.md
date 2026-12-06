# Kế hoạch backend timeline bữa ăn

1. Thêm module thuần `src/utils/meal-timeline.ts`. Module này đọc mốc đợt, tính mốc nấu, kiểm thứ tự mốc, liệt kê vi phạm D2/D3 và tạo thông báo dùng chung.
2. Trong `school-meal.service.ts`:
   - Thêm, sửa, ẩn và xóa bữa đọc mốc của trường trong cùng transaction đã khóa dòng `schools`.
   - Kiểm D6 cho bữa đang lưu và D2/D3 trên toàn bộ bữa như sẽ ghi.
   - Sau khi ghi, đánh lại `sort_order` và chỉ cập nhật các dòng có giá trị đổi.
3. Trong `school-time-window`:
   - Schema thêm kiểm D10.
   - `replaceMine` kiểm D2/D3 với mốc mới trước khi ghi, gắn lỗi vào ô mốc nhận hàng tương ứng.
4. Cập nhật test unit và mô tả module trong `src/modules/README.md`. Chạy typecheck, build, lint và `test:unit`.

## Constitution Check

- Giữ phân quyền và phạm vi trường hiện hành: chỉ BGH được ghi, dùng `schoolId` lấy từ token.
- Validation đặt ở zod và service. Truy vấn đặt trong repository hiện có. Response giữ phép chiếu DTO tường minh.
- Không đổi schema, không có migration. Spec theo nhánh `feat/meal-timeline-rules`.
