-- TASK-19 Đợt 2 (specs/school-meal-time-rules): quy trình nhắc việc chung "Bữa ăn" cho mọi bữa của trường.
-- Tách riêng vì giá trị enum mới không được dùng trong cùng transaction đã thêm nó. Chỉ thêm, không đổi dữ liệu.
ALTER TYPE "foodprint"."school_process" ADD VALUE IF NOT EXISTS 'MEAL';
