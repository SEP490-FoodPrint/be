# PR8 — Hoàn tất chuyển sang bữa ăn do trường cấu hình

PR8 tiếp nối [bữa ăn do trường cấu hình](../dynamic-school-meals/spec.md), theo các quyết định P8-1 đến P8-5 và P8-7 trong kế hoạch TASK-19 đã duyệt.

- Các bản ghi nghiệp vụ dùng `school_meal_id` và mã của bữa liên kết. API đang dùng `mealType` tiếp tục trả và nhận mã bữa cùng tên trường này. Payload và phiên bản bằng chứng blockchain giữ nguyên.
- Món ăn gắn bữa qua `dish_school_meals`. Body tạo/sửa dùng `mealCodes` chứa các mã đang hoạt động của chính trường. Mã trùng, không tồn tại hoặc không hoạt động trả 400. Mảng rỗng xóa các liên kết, bỏ trường khi sửa giữ liên kết hiện tại. Response trả `schoolMeals` gồm `code` và `name`.
- Ngữ cảnh trường cho quyền `menu.view` và `cooking_batch.view` cùng trả danh sách `meals` với `code`, `name`, `sortOrder`, `servingStart`, `servingEnd`, `cookCutoff`.
- Giờ bữa do module school-meal quản lý. Hồ sơ trường và API organization bỏ giờ trưa/xế. Cảnh báo nhắc việc dùng quy trình `MEAL` theo bữa. Lập mẻ theo đợt kiểm tra giờ phục vụ của bữa đang lập.
- Trường mới có hai bữa mặc định chưa cấu hình giờ. Migration và schema của T19-30 cung cấp ràng buộc và chuyển đổi dữ liệu.
