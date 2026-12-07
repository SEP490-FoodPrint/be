# Implementation Plan: Điểm danh trước mốc tạo Đợt 1

**Branch**: `feat/next-day-attendance` | **Spec**: [spec.md](spec.md)

## Summary

Đợt 1 của ngày D tạo đúng ngày D theo mốc BGH. Trường có bữa sáng điểm danh mọi bữa của D từ lúc ngày học trước D phân bổ xong tới mốc tạo Đợt 1 của D − 30 phút. Không đổi schema, không migration.

## Technical Context

- `src/modules/school-time-window/batch1-meal.ts`: `BATCH1_ATTENDANCE_LEAD_MINUTES` = 30; `batch1AttendanceDeadline` tính trên chính ngày ăn (bỏ −1 ngày).
- `src/modules/class/class-meal-lock.ts`: `isMealDayDone`/`readMealDayDone` nhận tập trạng thái xong (mặc định đã bàn giao như cũ); thêm `MEAL_ALLOCATED_STATUSES`.
- `src/modules/meal-attendance/meal-attendance.repository.ts`: `isMealDayServed(db, schoolId, date)` = bữa cuối đã phân bổ.
- `src/modules/meal-attendance/meal-attendance.service.ts`: `nextDayWindow` chọn ngày học sớm nhất từ hôm nay chưa quá hạn, `opened` theo ngày học liền trước; `assertDeclarableDay` báo chưa mở/quá hạn; `getMySchedule` trả `opened`; job tự chốt mọi bữa.
- `src/modules/school-time-window/process-reminder.ts`, `school-process.ts`: mốc nhắc rơi vào ngày ăn, nội dung email, nhãn.
- `src/modules/supply-order/auto-send.service.ts`: `dueAutoSends` gửi Đợt 1 của hôm nay (ngày học) ở mốc tạo Đợt 1 hôm nay.
- FE `src/pages/SCHOOL/DailyMealConfirm/index.jsx`.

## Constitution Check

Không đổi DB, không quyền mới; repository giữ truy vấn, service giữ nghiệp vụ.
