# Công việc backend phiên bản món

- [x] Migration `previous_dish_id`, ràng buộc chuỗi phiên bản, unique tên chỉ cho món `ACTIVE`; cập nhật Prisma.
- [x] `editMode` cho danh mục món; `forkDish`, `versionChain`, `latestActive`; 409 khi sửa đồng thời.
- [x] Tự đổi món trong thực đơn còn sửa được; map `dishId` cũ khi lưu thực đơn.
- [x] Route `GET /api/dishes/:id/versions`.
- [x] Test unit, test migration, tài liệu module; chạy kiểm tra chất lượng.
- [x] TASK-28: khóa NCC ẩn nguyên liệu/gia vị khi còn hợp đồng hiệu lực, món đang dùng hoặc gia vị chung sắp tới; test `supplier-ingredient-hide-lock.test.ts`.
- [x] BUG-7: `insertMealSeasonings` chỉ ghi đúng cột của `menu_meal_seasonings` (đổi món trong thực đơn nháp có gia vị không còn 503); siết test `dish-versions.test.ts`.
