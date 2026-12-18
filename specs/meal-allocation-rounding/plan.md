# Implementation Plan: Phân bổ suất chấp nhận làm tròn lượng lô và dùng chung nguyên liệu giữa các mẻ

**Spec**: [spec.md](./spec.md)

## Thay đổi

- `src/modules/meal-allocation/material-allocation.ts`:
  - `roundingTolerances`, `chargeRoundingShortfall`, `supportablePortions`, `takeMaterials`.
  - `planMaterialAllocation`: khi lần giải đầu không khả thi, thêm biến hụt `s` cho mỗi nhu cầu (ràng buộc nhu cầu `Σx + s = suất`), ràng buộc hụt từng nguyên liệu ≤ mức làm tròn; giải cực tiểu `Σs`, cố định rồi giải tiếp mục tiêu ít liên kết.
  - Khi dựng dòng phân bổ: giới hạn suất lý thuyết theo lượng còn của lô, ghi phần hụt vào mức cho phép; `allocatedPortions` chia theo tỉ lệ để tổng đúng nhu cầu.
- `material-allocation.ts`: `planPooledAllocation` (dùng chung nguyên liệu giữa các mẻ khi ghép theo mẻ không khả thi); `verifyStoredMaterialAllocations` kiểm theo lớp × món.
- `src/modules/meal-allocation/material-allocation.service.ts`: `allocateEditedRows` dùng cùng quy tắc.
- `tests/material-allocation.test.ts`: 6 test mới (làm tròn, dùng chung giữa mẻ, thiếu thật, kiểm tra khi lưu).
