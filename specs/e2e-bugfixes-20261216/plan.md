# Implementation Plan: Tổng hợp sửa lỗi E2E L6, L9, L13 và L15

**Branch**: `fix/e2e-bugfixes-20261216`

## Kiến trúc & Phạm vi thay đổi

1. **Món ăn & Nhãn tủ lưu mẫu (`dish`, `retained-sample`, `record-correction`, `utils/storage-unit-label.ts`)**:
   - Bổ sung kiểm tra danh sách khối của trường trong `dish.repository.ts` & `dish.service.ts` trước khi lưu món.
   - Tách helper chuẩn hóa nhãn tủ `storage-unit-label.ts` để tránh lặp `"Tủ Tủ"`.
2. **Chấm dứt hợp đồng, Tạm dừng bán trú & Nhật ký thao tác (`contract-termination`, `meal-pause`, `audit-log`)**:
   - Thêm cờ `onlyNoticed` vào `mealPauseRepository.activeOfSchool` khi caller là `PARENTS_COMMITTEE`.
   - Thêm `noticesForSupplier` và `noticeTarget` để hỗ trợ cả `SCHOOL` và `SUPPLIER`, đồng thời mở rộng quyền `noticeParty` cho `INGREDIENT_MANAGEMENT_DEPARTMENT`.
   - Siết điều kiện `convertible` ngay trong `suggestTarget` và `autoTarget`, bổ sung `compatibleCandidateIds` ở `buildDetail`.
   - Thêm `CONTRACT_TERMINATION`, `SCHOOL_MEAL_PAUSE` vào `audit-log.catalog.ts` và gọi `deps.audit.record(...)` trong transaction các thao tác L13.
3. **Thực đơn công khai & Truy xuất nguồn gốc (`organization`, `meal-traceability`, `blockchain-proof`)**:
   - Truy vấn `findActiveMealPausesInRange` và `expandMenuHolidays` trong `getPublicDailyMenu` / `getPublicWeeklyMenu`.
   - Tổng hợp `process.deliver.classes` từ `MealAllocation` trong `meal-traceability.service.ts` và đính kèm `mealAllocationId` trong `blockchain-proof.trace.ts`.
