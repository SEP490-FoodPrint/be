# Hiển thị tên bữa đã xóa trong dữ liệu cũ

## Bối cảnh

Khi BGH xóa một bữa (xóa mềm), thực đơn, suất ăn, lô nấu và phân bổ cũ vẫn mang mã bữa (vd. `MEAL_3`). `GET /school-meals` chỉ trả bữa chưa xóa nên giao diện không tra được tên và hiện mã thay vì "Bữa sáng".

## Yêu cầu

- **FR-001**: `GET /school-meals?includeDeleted=true` trả thêm bữa đã xóa với `isDeleted: true`, `inUse: false`. Không truyền tham số: giữ kết quả cũ (chỉ bữa chưa xóa), mọi bữa có `isDeleted: false`. Giá trị khác `true`/`false`: 400.
- **FR-002**: Giao diện dùng tên bữa đã xóa để hiển thị dữ liệu cũ; bữa đã xóa không vào danh sách bữa đang dùng, ô chọn bữa và màn cấu hình bữa.

- **FR-003**: Thứ tự bữa trên giao diện theo giờ bắt đầu phục vụ, gồm cả bữa đã xóa: thực đơn cũ có Bữa sáng hiện Bữa sáng ở đầu; bữa thêm lại cũng xếp theo giờ. Bộ lọc ca ăn ở màn thực đơn chỉ hiện bữa đang cấu hình và bữa có trong thực đơn của tuần đang xem; các bữa cùng tên gộp thành một lựa chọn.

## Ngoài phạm vi

- Không khôi phục bữa đã xóa; không đổi schema.
