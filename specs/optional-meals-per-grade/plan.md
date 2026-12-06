# Kế hoạch backend bữa bắt buộc và bữa tùy chọn

## PR 1: phân loại bữa

1. Thêm `SchoolMeal.isRequired` và migration `20261226000100_school_meal_is_required`. Migration chỉ thêm cột có giá trị mặc định, không sửa dữ liệu.
2. `school-meal`: validation nhận `isRequired`, repository chọn và ghi field, response trả field. Bữa mặc định đặt tùy chọn → 422.
3. `meal-timeline`: D3 chỉ đếm bữa bắt buộc. Repository của `school-time-window` chọn thêm `isRequired` để trang mốc dùng cùng luật.
4. Test unit cho API và luật, thêm test migration. Chạy typecheck, build, lint và `test:unit`.

## PR 2 và PR 3

Thêm bảng bữa tùy chọn của thực đơn, đổi luật đủ bữa, thêm khóa cho luật 7 (PR 2). Sau đó rà các luồng sau thực đơn (PR 3). Mỗi PR cập nhật `tasks.md`.

## Constitution Check

- Giữ phân quyền: chỉ BGH được ghi, `schoolId` lấy từ token.
- Validation đặt ở zod và service. Truy vấn đặt trong repository. Response chiếu DTO tường minh.
- Có migration thêm cột, không phá dữ liệu. Không đổi payload truy xuất hay blockchain. Spec theo nhánh `feat/optional-meals-per-grade`.
