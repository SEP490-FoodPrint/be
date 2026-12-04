# Plan: school-meal-time-rules

1. Migration `20261223000100_school_process_meal_enum`: thêm giá trị `MEAL` vào enum `school_process`.
2. Migration `20261223000200_meal_reminders`: gộp quy tắc/vai trò `LUNCH`/`AFTERNOON_MEAL` vào `MEAL`, chặn cấu hình lại quy trình cũ, `process_reminder_dispatches.school_meal_id` kèm unique `NULLS NOT DISTINCT`; cập nhật `prisma/schema.prisma`.
3. Hàm thuần tính trạng thái 5 bước của bữa và API `GET /api/school-meals/overdue`.
4. Luật mẻ theo `school_meals` trong `kitchen.service.ts` (lập mẻ, bấm "Nấu"), bỏ kiểm tra giờ khi nấu xong.
5. Nhắc việc `MEAL` theo `school_meals` trong `school-time-window`.
6. Unit test trong `tests/`; chạy typecheck, build, lint, `test:unit`, `test:migrations`.

Kế hoạch đầy đủ, không còn điểm chưa làm rõ.
