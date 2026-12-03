# Plan: Nới ngưỡng dung sai làm tròn phân bổ nguyên liệu

## Thay đổi

- Sửa hằng số `MEASURED_ROUNDING_PER_LOT` tại `src/modules/meal-allocation/material-allocation.ts` từ `new D("0.5")` thành `new D("1")`.

## Kiểm thử

- Chạy `npm run typecheck` và `npm run test:spec-gate`.

## Trạng thái

- Đầy đủ, không còn điểm chưa làm rõ.
