# Spec: Nới ngưỡng dung sai làm tròn phân bổ nguyên liệu

## Tổng quan

- Tăng `MEASURED_ROUNDING_PER_LOT` trong `src/modules/meal-allocation/material-allocation.ts` từ `0.5` lên `1` (đơn vị chuẩn `g` / `ml`).
- Mục tiêu: cho phép sai số tối đa `1 g` (hoặc `1 ml`) cho mỗi lô khi chia suất ở khâu phân bổ, tương thích với việc làm tròn xuống 3 chữ số thập phân của đơn vị `kg` (`0.001 kg = 1 g`) ở khâu lập kế hoạch/nhập hàng.

## Trạng thái

- Đầy đủ, không còn điểm chưa làm rõ.
