-- specs/simplified-inspection-result FR-001: kết quả kiểm tra mới chỉ gồm tóm tắt + file
-- (+ NCC vi phạm), không còn kết luận chung. COMPLETED không bắt buộc overall_conclusion;
-- PLANNED vẫn chưa có cột kết quả nào. Điều kiện mới lỏng hơn nên dữ liệu cũ vẫn hợp lệ.
ALTER TABLE "foodprint"."food_safety_inspections"
  DROP CONSTRAINT "food_safety_inspections_result";

ALTER TABLE "foodprint"."food_safety_inspections"
  ADD CONSTRAINT "food_safety_inspections_result" CHECK (
    CASE "status"
      WHEN 'PLANNED' THEN "result_summary" IS NULL AND "overall_conclusion" IS NULL
        AND "recorded_by_user_id" IS NULL AND "completed_at" IS NULL
      ELSE "result_summary" IS NOT NULL AND length(btrim("result_summary")) > 0
        AND "recorded_by_user_id" IS NOT NULL AND "completed_at" IS NOT NULL
    END
  );
