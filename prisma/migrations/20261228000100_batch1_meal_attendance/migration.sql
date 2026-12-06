-- specs/batch1-meal-attendance: quy trình nhắc "Điểm danh bữa sáng hôm sau" (bữa giữa Đợt 1 và Đợt 2).
-- Mốc không do trường nhập: = mốc "Tạo yêu cầu nhập hàng đợt 1" của hôm trước trừ 60 phút. Chỉ thêm giá trị enum.
ALTER TYPE "foodprint"."school_process" ADD VALUE IF NOT EXISTS 'BATCH1_MEAL_ATTENDANCE';
