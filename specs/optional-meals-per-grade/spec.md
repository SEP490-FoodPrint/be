# Bữa bắt buộc, bữa tùy chọn và bữa riêng theo khối

Bữa của trường chia hai loại:

- **Bắt buộc:** có trong thực đơn của mọi khối.
- **Tùy chọn:** từng thực đơn chọn hoặc không chọn.

Ví dụ: a, b bắt buộc; c, d tùy chọn. Khối 1 có a, b, c; khối 2 có a, b, d.

## Quyết định đã chốt

1. Thực đơn toàn trường được thêm bữa tùy chọn. Bữa tùy chọn được chọn áp cho mọi khối.
2. Bữa tùy chọn chọn một lần cho cả tuần theo từng thực đơn, không đổi theo ngày.
3. `LUNCH` và `AFTERNOON` luôn là bữa bắt buộc.
4. Luật D3 của timeline bữa (`meal-timeline-rules`) chỉ tính bữa bắt buộc.
5. Không đổi được loại bữa khi còn thực đơn chưa qua ngày đang dùng bữa đó.
6. Không giới hạn số bữa tùy chọn của một thực đơn.
7. Thực đơn toàn trường và thực đơn khối của cùng một tuần loại trừ nhau.

## Phân loại bữa (PR 1)

- Cột `school_meals.is_required boolean NOT NULL DEFAULT true`. Bữa có sẵn thành bắt buộc.
- `GET`, `POST`, `PATCH /api/school-meals` trả `isRequired`. Body tạo/sửa nhận `isRequired`. Khi tạo mà không gửi, giá trị là `true`.
- Gửi `isRequired: false` cho `LUNCH`/`AFTERNOON` → HTTP 422, mã `DEFAULT_MEAL_REQUIRED`, thông báo `Bữa mặc định luôn là bữa bắt buộc.`
- Bữa đang được thực đơn chưa qua tuần dùng thì không sửa được, gồm cả đổi loại (409 như hiện có).
- D3 chỉ đếm bữa bắt buộc đang hoạt động. Thông báo: `Cần ít nhất một bữa bắt buộc đang hoạt động có mốc nấu từ {giờ} (giờ nhận hàng đợt 2) trở đi.` D2 vẫn xét mọi bữa đang hoạt động.

## Thực đơn chọn bữa tùy chọn (PR 2)

- Bảng `weekly_menu_optional_meals` lưu bữa tùy chọn đã chọn của từng thực đơn.
- Gửi duyệt chỉ đòi đủ món cho bữa áp dụng, gồm bữa bắt buộc và bữa tùy chọn đã chọn. Không được có món ở bữa tùy chọn chưa chọn.
- Luật 7 có khóa theo trường và tuần để hai request đồng thời không tạo được cả hai loại thực đơn.

## Các luồng sau thực đơn (PR 3)

Khối không chọn bữa tùy chọn thì không bị đòi điểm danh, phân bổ, nhập hàng, mẻ nấu hay nhắc việc cho bữa đó. Payload và hash truy xuất, blockchain cũ không đổi.
