# Feature Specification: Khiếu nại bữa ăn không bắt buộc gắn suất ăn

**Feature Branch**: `fix/fix-meal-optional`
**Created**: 2026-12-13
**Status**: Implemented

## Problem & Clarifications

1. **Không gửi được góp ý chung**: Spec 019 (`specs/019-meal-complaint-submission/`) và quyết định Q8 trong `docs/complaint_db_design_plan_v3.md` bắt buộc mỗi khiếu nại bữa ăn (C01 của GVCN, C03 của đại diện phụ huynh) gắn một `DailyMealPortion` hôm nay đã `DISTRIBUTED`/`FINALIZED`; cột `meal_complaints.daily_meal_portion_id` là `NOT NULL`. Người gửi không gửi được phản ánh chung về bếp ăn (vệ sinh, dụng cụ, góp ý thực đơn…) khi không có bữa cụ thể nào, hoặc khi bữa hôm nay chưa được xác nhận giao.
2. **Quyết định**: `dailyMealPortionId` trở thành tùy chọn khi tạo đơn. Nếu người gửi chọn suất ăn thì giữ nguyên toàn bộ kiểm tra phạm vi và trạng thái giao của Spec 019; nếu không chọn thì đơn được lưu không có liên kết suất ăn. Spec này thay thế yêu cầu "luôn gắn DailyMealPortion" của Spec 019 và Q8, chỉ trong phạm vi bắt buộc/tùy chọn của liên kết; các quy tắc khác của Spec 019 giữ nguyên.

## Requirements

- **FR-001 (Validation)**: `createComplaintSchema` trong `src/modules/feedback/feedback.validation.ts` nhận `dailyMealPortionId` tùy chọn. Chuỗi rỗng `""` và `null` được chuẩn hóa thành không có giá trị; nếu có giá trị thì vẫn phải là UUID hợp lệ (sai định dạng trả 400 theo field `dailyMealPortionId`). Schema vẫn là `z.strictObject` và giữ nguyên các field, giới hạn và thông báo lỗi còn lại.
- **FR-002 (Service)**: Khi `POST /api/meal-complaints` có `dailyMealPortionId`, service giữ nguyên kiểm tra hiện có: suất ăn không thuộc phạm vi được gửi hôm nay → 404 "Suất ăn không thuộc phạm vi được gửi hôm nay"; bữa chưa được xác nhận giao → 409 "Bữa ăn chưa được xác nhận giao". Khi không có `dailyMealPortionId`, service bỏ qua hai kiểm tra này và lưu đơn với liên kết suất ăn `NULL`. Trường (`schoolId`), người gửi, vai trò và quyền `meal_complaint.submit` vẫn lấy từ principal; cấp mã `FP-MC-NNNNN`, đính kèm và vòng đời ticket không đổi.
- **FR-003 (Database)**: Migration mới `20270111000100_meal_complaint_optional_portion` bỏ `NOT NULL` của `foodprint.meal_complaints.daily_meal_portion_id`. Khóa ngoại tới `daily_meal_portions` (`ON DELETE RESTRICT`) giữ nguyên. `prisma/schema.prisma`: `MealComplaint.dailyMealPortionId` thành `String?` và quan hệ `DailyMealPortion` thành tùy chọn. Không sửa migration đã áp dụng, không chuyển đổi dữ liệu (đơn cũ vẫn có suất ăn).
- **FR-004 (Response)**: Trong `ComplaintResponseDTO` (`feedback.response.dto.ts`), `meal` có kiểu `{…} | null` và là `null` khi đơn không gắn suất ăn. Trong chi tiết khiếu nại ATTP (`AuthorityComplaintSourceDTO.meal`, `authority-complaint.response.dto.ts`), `escalatedFrom.meal` cũng là `null` khi đơn C03 nguồn không gắn suất ăn. Khi có suất ăn, các field trả về giữ nguyên như trước. Đây là thay đổi hợp đồng: frontend phải xử lý `meal = null`.
- **FR-005 (Danh sách & tìm kiếm)**: Bộ lọc `search` theo tên lớp trong `feedback.repository.ts` dùng `DailyMealPortion: { is: … }` cho quan hệ tùy chọn. Đơn không gắn suất ăn không khớp điều kiện tên lớp nhưng vẫn được tìm theo mã, nội dung và tên người gửi; phạm vi đọc theo trường/người gửi không đổi.
- **FR-006 (Chuyển ATTP)**: Đơn C03 không gắn suất ăn vẫn được phụ huynh "Chuyển ATTP" theo đúng điều kiện hiện có của `specs/authority-complaints/`; không thêm điều kiện mới.
- **FR-007 (Kiểm thử)**: `tests/meal-complaint.test.ts` kiểm tra tạo đơn không có `dailyMealPortionId` và với `dailyMealPortionId: ""` đều cho kết quả validation không có liên kết. Các test đang truy cập `meal` (`tests/authority-complaint.test.ts`, `tests/authorization.integration.test.ts`) cập nhật theo kiểu nullable.

## Out of Scope

- Không thêm mã quyền, vai trò hay endpoint mới; `docs/AUTHORIZATION.md` không đổi.
- Không thay đổi `GET /api/meal-complaints/meal-options` và quy tắc "bữa hôm nay đã phân phối/chốt" khi người gửi có chọn suất ăn.
- Không thay đổi khiếu nại nguyên liệu (`ingredient-quality-feedback`), sự cố ATTP hay khiếu nại hệ thống.
- Giao diện frontend nằm ở repo riêng.
