# Spec: Luật giờ bữa ăn và cảnh báo quá giờ (TASK-19 Đợt 2)

Nguồn yêu cầu đã chốt: `.task_specs/TASK-19-dynamic-school-meals.md`, mục "Đợt 2: câu hỏi và quyết định", và plan `TASK-19-dynamic-school-meals.dot2.plan.md` ở repo gốc (User duyệt ngày 2026-12-04). Tiền đề: `specs/dynamic-school-meals/`.

## Bối cảnh

Đợt 1 cho trường tự cấu hình N bữa (`school_meals`), nhưng luật giờ vẫn chỉ áp cho `LUNCH`/`AFTERNOON` theo `schools.lunch_time`, và nhắc việc vẫn đọc hai cột giờ của `schools`. Đợt 2 áp luật giờ cho mọi bữa theo `school_meals`.

## Yêu cầu chức năng

- **FR-001**: Trạng thái 5 bước của mỗi bữa trong ngày: (1) NCC khai báo giao mọi đơn hàng tươi của ngày; (2) kiểm nhận mọi đơn hàng tươi của ngày; (3) mọi mẻ của bữa nấu xong; (4) mọi mẻ của bữa có mẫu lưu; (5) bữa đã xác nhận giao suất. Ngày không có đơn hàng tươi thì bước 1–2 coi như xong. Bữa "quá giờ" khi đã qua `serving_end` mà chưa xong bước 5; bữa thiếu `serving_end` không quá giờ.
- **FR-002**: API `GET /api/school-meals/overdue?date=` trả các bữa quá giờ kèm bước đang dở. Trường xem của trường mình; NCC xem bữa đang dở ở bước 1–2 của các trường có đơn trong ngày.
- **FR-003**: Lập mẻ thủ công và bấm "Nấu" của bữa M bị chặn (409) khi: M thiếu `serving_start` hoặc `serving_end`; đã qua `serving_end` của M; bữa liền trước M trong ngày (theo `sort_order`, trong các bữa có món ở thực đơn ngày đó) chưa xác nhận giao suất hoặc chưa qua `serving_end` của nó. Thay luật khung giờ theo `lunch_time`. Ghi nhận nấu xong, lưu mẫu, xác nhận giao không bị chặn theo giờ.
- **FR-004**: Nhắc việc bữa ăn dùng quy trình chung `MEAL` (migration gộp quy tắc và vai trò của `LUNCH`/`AFTERNOON_MEAL`). Mốc = `serving_start` của mỗi bữa đang hoạt động, có giờ, có món trong thực đơn ngày đó. Nhật ký gửi có `school_meal_id`, không gửi trùng.
- **FR-005**: Payload niêm phong blockchain không đổi.

## Ngoài phạm vi

- Bỏ `meal_type`, enum `MealType`, giá trị enum `LUNCH`/`AFTERNOON_MEAL` của `school_process`, `schools.lunch_time/afternoon_meal_time` (PR8).
- Gửi thông báo khi quá giờ (chỉ banner trên màn, phía FE).

## Tiêu chí nghiệm thu

- Bữa quá giờ trả đúng bước đang dở; bữa đã giao hoặc chưa tới giờ kết thúc không có trong danh sách.
- Không lập/bắt đầu được mẻ mới cho bữa quá giờ, thiếu giờ, hoặc khi bữa liền trước chưa giao/chưa qua giờ kết thúc; mẻ đã bắt đầu vẫn nấu xong được.
- Nhắc việc theo `serving_start` từng bữa, không trùng; quy tắc/vai trò cũ gộp đúng vào `MEAL`.

Đặc tả đầy đủ, không còn điểm chưa làm rõ.
