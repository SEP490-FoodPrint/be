# Sửa món đã dùng thì tạo phiên bản mới

Món ăn từng xuất hiện trong thực đơn đã chốt hoặc đã dùng ở bếp không được sửa đè. Nếu sửa đè, trang thực đơn công khai của ngày cũ sẽ hiện thông tin món mới. Khi sửa món như vậy, hệ thống tạo một món mới, chuyển món cũ sang `INACTIVE` và nối hai bản bằng `previous_dish_id`.

## Quyết định đã chốt (08/12/2026)

1. Sửa trực tiếp (`IN_PLACE`) khi món chưa dùng ở bếp hay đợt cung ứng (mẻ nấu, kế hoạch món theo đợt, phần dư), và:
   - chưa có trong thực đơn nào; hoặc
   - chỉ nằm trong đúng một thực đơn tuần, với mọi ngày chứa món đều còn sửa được (`DRAFT`/`REVISION_REQUIRED`).
2. Khóa (`LOCKED`) khi món nằm trong ngày `PENDING_APPROVAL`/`APPROVED` có ngày ăn từ hôm nay trở đi. Giữ thông báo khóa hiện có.
3. Các trường hợp còn lại là `NEW_VERSION`: khóa dòng món cũ, chuyển sang `INACTIVE`, tạo món mới (công thức, khẩu phần theo khối, bữa áp dụng lấy từ input) với `previous_dish_id` trỏ bản ngay trước.
4. Chuỗi phiên bản là danh sách liên kết: mỗi bản có tối đa một bản kế tiếp, và không trỏ vào chính nó.
5. Khi tạo bản mới, mọi ngày thực đơn còn sửa được chứa món cũ tự đổi sang món mới:
   - giữ thứ tự hiển thị, khẩu phần và nhóm suất;
   - tính lại nguyên liệu và gia vị của bữa bằng đúng hàm đọc công thức của nhánh `useDishRecipes`.
6. Lưu một ngày thực đơn còn sửa được mà vẫn gửi `dishId` đã bị thay (kể cả khi sao chép tuần trước) thì tự map sang bản `ACTIVE` mới nhất của chuỗi. Món `INACTIVE` không có bản kế tiếp vẫn bị từ chối như cũ.
7. Tên món chỉ cần duy nhất trong các món `ACTIVE` của trường.
8. Ngoài phạm vi: nguyên liệu, gia vị, nhóm món, người sửa, so sánh khác biệt giữa các phiên bản.

## API

- `GET /api/dishes/catalog`: mỗi món thêm
  - `editMode: "IN_PLACE" | "NEW_VERSION" | "LOCKED"`;
  - `previousDishId: string | null`;
  - `hasVersions: boolean`.

  `editLock` giữ nguyên.

- `PUT /api/dishes/:id`: body không đổi.
  - Response là DTO của món kết quả (id mới khi tạo phiên bản), thêm `replacedDishId: string | null` và `updatedMenuIds: string[]`.
  - Lỗi:
    - 409 thông báo khóa (`LOCKED`);
    - 409 `Món vừa được người khác sửa. Tải lại để sửa bản mới nhất.` khi một lần sửa đồng thời đã thay món;
    - 409 `Tên món đã có. Đặt tên khác.`;
    - 404 khi món không còn `ACTIVE`.
- `GET /api/dishes/:id/versions` (quyền `menu.view`, phạm vi trường): `{ items: [{ id, name, status, createdAt, isCurrent }] }`, sắp từ mới đến cũ. Gọi từ bản nào trong chuỗi cũng được. Món không thuộc trường trả 404.

## Dữ liệu cũ

Migration không điền dữ liệu: mọi món hiện có là bản đầu chuỗi (`previous_dish_id = NULL`). Lịch sử chỉ bắt đầu từ thay đổi này. Payload, hash truy xuất và blockchain không đổi, vì payload chỉ chứa `dishId`.
