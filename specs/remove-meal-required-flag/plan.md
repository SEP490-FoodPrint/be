# Kế hoạch backend bỏ phân loại bữa bắt buộc/tùy chọn

1. Migration `20261231000100_remove_school_meal_is_required`: điền `weekly_menu_optional_meals` cho thực đơn cũ (theo món/gia vị; tuần chưa kết thúc thêm bữa bắt buộc đang hoạt động), rồi `DROP COLUMN is_required`. Prisma bỏ `SchoolMeal.isRequired`.
2. `utils/menu-meals.ts`: `applicableMeals` chỉ lấy bữa đang hoạt động đã chọn; `assertNoUnselectedMealDishes` áp mọi bữa. `utils/menu-week.ts`: chặn danh sách chọn rỗng.
3. `menu`: validation `optionalMealIds` min 1; `prepareOptionalMeals` nhận mọi bữa đang hoạt động, mặc định mọi bữa cho thực đơn mới.
4. `school-meal`, `school-time-window`, `kitchen`: bỏ `isRequired` khỏi validation, select, DTO. `meal-timeline`: D3 trên mọi bữa đang hoạt động.
5. Đổi chuỗi trang cấu hình mốc thành "Lịch nhắc việc" trong `supply-week`.
6. Cập nhật test unit, test migration, tài liệu module. Chạy typecheck, build, lint, `test:unit`, `test:migrations`, test integration.

## Constitution Check

- Giữ phân quyền: chỉ BGH được ghi, `schoolId` lấy từ token.
- Validation đặt ở zod và service; truy vấn trong repository; response chiếu DTO tường minh.
- Migration có xoá cột sau khi điền dữ liệu; đã chạy thử trên bản sao dữ liệu dev. Không đổi payload truy xuất hay blockchain. Spec theo nhánh `refactor/remove-meal-required-flag`.
