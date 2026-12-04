# Implementation Plan: Lượng đặt đồ tươi tính từ định lượng chưa làm tròn

**Spec**: [spec.md](./spec.md)

## Thay đổi

- `src/utils/dish-portion.ts`: thêm `exactDishQuantity`; `scaleDishQuantity` gọi lại hàm này rồi làm tròn 3 chữ số; `scaleDishLines(..., { exact })`.
- `src/modules/supply-order/fresh-demand.service.ts`:
  - Hai chỗ dựng công thức theo khối gọi `scaleDishLines(..., { exact: true })`.
  - `computeFreshDemand` và phần kiểm tra đủ hàng: định lượng sống 1 suất = `grossFromNet(...) × factor`, không qua `mul` (làm tròn 6 chữ số); chỉ làm tròn khi nhân số suất.
  - `details[].quantityPerPortion` làm tròn 3 chữ số để hiển thị.
- Test: `tests/fresh-demand.test.ts`, `tests/dish-recipes.test.ts`.
