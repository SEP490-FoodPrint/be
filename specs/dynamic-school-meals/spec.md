# Spec: Bữa ăn do trường cấu hình (Đợt 1)

Nguồn yêu cầu đã chốt: `.task_specs/TASK-19-dynamic-school-meals.md` và plan đi kèm ở repo gốc (User duyệt ngày 2026-12-04). Tiền đề: `specs/count-unit-portions/`.

## Bối cảnh

Hệ thống chỉ có hai bữa cố định `LUNCH`/`AFTERNOON` (enum `MealType`), gắn cứng vào thực đơn, điểm danh, phân bổ, mẻ nấu, lưu mẫu, truy xuất và bằng chứng blockchain. Trường cần tự khai báo thêm bữa (ví dụ bữa phụ sáng) với tên và giờ riêng.

## Yêu cầu chức năng

- **FR-001**: Bảng `school_meals` (mã cố định `^[A-Z][A-Z0-9_]{1,39}$` duy nhất trong trường kể cả bữa đã xóa mềm, tên, giờ phát, hạn nấu, thứ tự, trạng thái, xóa mềm). Hai bữa mặc định giữ mã vĩnh viễn `LUNCH`/`AFTERNOON`, được seed cho mọi trường và trigger tạo cho trường mới; không xóa hay tắt được.
- **FR-002**: API `/api/school-meals` (GET/POST/PATCH/DELETE). Chỉ Ban giám hiệu (`school_meal.manage`) được ghi; bữa mới sinh mã `MEAL_n`.
- **FR-003**: Món ăn gắn bữa qua `dish_school_meals` thay dần `dishes.meal_type`.
- **FR-004**: 13 bảng nghiệp vụ có `school_meal_id` bắt buộc (backfill từ `meal_type`); khóa composite và FK chuyển từ `meal_type` sang `school_meal_id`; `meal_type` còn lại nullable, bữa mới ghi NULL.
- **FR-005**: Thực đơn, điểm danh, phân bổ, mẻ nấu, hàng đợi tự động và kiểm tra đầy đủ thực đơn chạy theo mọi bữa đang hoạt động của trường. Luật khung giờ hiện hành chỉ áp dụng cho `LUNCH`/`AFTERNOON` (bữa mới chờ Đợt 2).
- **FR-006**: Response có `mealName` (tên trong `school_meals` theo `(schoolId, code)`, kể cả bữa đã xóa mềm) ở sự cố ATTP, khiếu nại cơ quan, truy xuất, mẫu lưu, góp ý/khiếu nại, duyệt thực đơn, bằng chứng blockchain; thực đơn công khai trả `meals`. Field cũ giữ nguyên.
- **FR-007**: Payload niêm phong blockchain, hash và `payloadVersion` không đổi; bằng chứng cũ kiểm tra lại được.

## Ngoài phạm vi

- Bỏ cột `meal_type`, enum `MealType`, `schools.lunch_time/afternoon_meal_time` (PR8, sau khi Đợt 1 chạy ổn).
- Luật khung giờ theo cấu hình từng bữa (Đợt 2).

## Tiêu chí nghiệm thu

- Trường thêm, sửa, tắt, xóa mềm được bữa mới; hai bữa mặc định không xóa/tắt được.
- Thực đơn, điểm danh, phân bổ, mẻ nấu ghi được cho bữa mới; dữ liệu hai bữa cũ cho kết quả như trước.
- Bằng chứng blockchain cũ dựng lại payload cho kết quả giống trước migration.

Đặc tả đầy đủ, không còn điểm chưa làm rõ.
