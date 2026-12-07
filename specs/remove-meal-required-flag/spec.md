# Bỏ phân loại bữa bắt buộc/tùy chọn

Thay thế một phần `specs/optional-meals-per-grade/`. Bữa của trường không còn loại bắt buộc hay tùy chọn. Mỗi thực đơn (khối hoặc toàn trường) tự chọn các bữa áp dụng cho cả tuần.

## Quyết định đã chốt (07/12/2026)

1. Mọi bữa đang hoạt động đều do từng thực đơn tự chọn, tối thiểu 1 bữa.
2. Xoá cột `school_meals.is_required`.
3. Giữ nguyên bảng `weekly_menu_optional_meals` và trường API `optionalMealIds`; nghĩa mới là danh sách bữa thực đơn đã chọn.
4. D3 của timeline bữa: cần ít nhất một bữa đang hoạt động có giờ bắt đầu từ giờ nhận hàng đợt 2, tính trên mọi bữa đang hoạt động.
5. Không thêm ràng buộc bữa sau đợt 2 ở bước tạo thực đơn.
6. `LUNCH` và `AFTERNOON` vẫn không được ẩn hoặc xoá.

## API

- `GET`, `POST`, `PATCH /api/school-meals`: không còn `isRequired`. Body gửi `isRequired` bị 400 (schema strict). Bỏ mã `DEFAULT_MEAL_REQUIRED`.
- Menu create/update/grade-batch: `optionalMealIds` tối thiểu 1 phần tử, mỗi id là bữa đang hoạt động, chưa xoá, cùng trường. Không gửi: thực đơn mới chọn mọi bữa đang hoạt động; thực đơn có sẵn giữ lựa chọn cũ.
- Gửi duyệt đòi đủ món cho mọi bữa đã chọn; không được có món ở bữa chưa chọn. Danh sách chọn rỗng → 422 `Thực đơn cần chọn ít nhất một bữa.`
- Thông báo D3: `Cần ít nhất một bữa đang hoạt động có giờ bắt đầu từ {giờ} (giờ nhận hàng đợt 2) trở đi.`
- `GET /api/v1/kitchen/context` và `GET /api/menus/context` bỏ `isRequired` trong `meals`.

## Dữ liệu cũ

Migration điền sẵn lựa chọn cho thực đơn đã có: mọi bữa có món hoặc gia vị; với tuần chưa kết thúc, thêm các bữa từng là bắt buộc đang hoạt động. Sau đó xoá cột. Payload và hash truy xuất, blockchain không đổi.
