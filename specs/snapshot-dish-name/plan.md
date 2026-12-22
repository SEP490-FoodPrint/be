# Plan: Niêm phong tên món trong bằng chứng nấu

- `blockchain-proof.payload.ts`: thêm `DISH_NAME_VERSIONS.COOKING_COMPLETED = 4`; `CookingCompletedInput` có `dishes[].name` và cờ `withDishNames`; khi có `refs` và cờ bật thì `v = 4` và mỗi món ghi `name`.
- `blockchain-proof.repository.ts`: `readCookingBatch` đọc thêm `Dish.name` của từng món trong mẻ.
- `blockchain-proof.service.ts`: `batchPayload` nhận `withDishNames`; hai chỗ chuẩn bị bằng chứng mới truyền `true`; `rebuild` truyền `anchoredV >= 4`.
- `blockchain-proof.differences.ts`: nhãn `name` → "Tên món".
- Test: thêm một test vào `tests/blockchain-proof.test.ts`; harness có `Dish.name`.
