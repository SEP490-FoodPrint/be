# Timeline bữa ăn và đợt nhập hàng

Tính năng này ràng buộc giờ bữa của trường theo các mốc nhập hàng trong `school_process_windows`.

## Định nghĩa

- Đợt n gồm hai mốc:
  - bắt đầu là `SUPPLY_REQUEST_BATCH_n`;
  - kết thúc là `DELIVERY_RECEIPT_BATCH_n`.
- Mốc nấu của bữa là `cook_cutoff`. Nếu bữa không có `cook_cutoff` thì lấy `serving_start`.

## Luật khi lưu

Các luật dưới đây chỉ xét bữa đang hoạt động, chưa xóa. Bữa không có mốc nấu không tính vào luật D2 và D3.

- **D2:** khi có `DELIVERY_RECEIPT_BATCH_1`, mọi bữa phải có mốc nấu từ giờ đó trở đi.
- **D3:** khi có `DELIVERY_RECEIPT_BATCH_2`, phải còn ít nhất một bữa có mốc nấu từ giờ đó trở đi.
- **D5:** thiếu mốc nhận hàng của đợt nào thì bỏ qua luật của đợt đó.
- **D6:** chỉ kiểm bữa đang được lưu, khi bữa đó đang hoạt động sau khi lưu. Bữa phải có cả giờ bắt đầu phát và giờ kết thúc phát.
- **D10:** các mốc đợt đã cấu hình phải theo thứ tự `SR1 < DR1 ≤ SR2 < DR2`.
  - Bỏ mốc trống khỏi chuỗi, rồi so từng cặp mốc có giá trị liền nhau.
  - Chỉ cặp DR1–SR2 được bằng nhau.

## Phạm vi áp dụng

- Thêm, sửa, ẩn hoặc xóa bữa, và `PUT /api/school-time-windows/me` chỉ được chấp nhận khi toàn bộ dữ liệu của trường sau khi lưu thỏa D2 và D3. Trang mốc kiểm thêm D10.
- Vi phạm có sẵn không được tự sửa. Vi phạm có sẵn cũng không chặn thực đơn hay mẻ nấu.

## Thứ tự bữa

Mỗi lần thêm, sửa hoặc xóa bữa, máy chủ đánh lại `sort_order` từ 1 đến N cho các bữa chưa xóa, theo giờ bắt đầu phát.

- Bữa chưa có giờ xếp cuối, theo thứ tự cũ rồi theo mã.
- `sortOrder` trong body vẫn được nhận để client cũ không lỗi, nhưng máy chủ bỏ qua giá trị này.

## Lỗi trả về

Lỗi luật trả HTTP 400 với `fields`. Field được gắn như sau:

- Trang bữa: `servingStart`, `servingEnd`, `cookCutoff`, và `timeline` cho vi phạm ở bữa khác hoặc D3.
- Trang mốc: `windows.<index>.time`.

Không đổi schema và không có migration.
