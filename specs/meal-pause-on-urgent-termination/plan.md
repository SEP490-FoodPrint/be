# Implementation Plan: Tạm dừng bán trú khi chấm dứt khẩn

- Migration `20270104000100_school_meal_pause`: bảng `school_meal_pauses` (CHECK khoảng ngày, trạng thái; UNIQUE theo yêu cầu chấm dứt) và migration `20270104000200_school_meal_pause_resume` (to_date rỗng được, ngày trở lại).
- Module `src/modules/meal-pause/`: rules thuần (mô tả khoảng ngày, ngày trở lại, kiểm tra khoảng, mẫu thư), repository (tạo, hủy, đánh dấu đã gửi, hủy đơn/mẻ/phân bổ), service (gửi thông báo, danh sách), routes `/meal-pauses`.
- `contract-termination`: payload `pause`, tạo đợt tạm dừng trong giao dịch chấm dứt khẩn, hủy khi rút, áp dụng khi hoàn tất, trả `pause` ở chi tiết.
- Test: `tests/meal-pause.test.ts`.

## Phần gộp: tự duyệt món lưu mẫu

- `supply-round.service.ts` (`planOne`): bỏ nhánh `PENDING_WAREHOUSE`; mọi món đi `approveDishPlan`; sau khi lập mẻ quét món còn chờ kho duyệt và tự duyệt. Bỏ `isAutoSentDish` và `autoSent` ở `supply-round.repository.ts`. Không đổi schema.
