# Implementation Plan: Kiểm tra dị ứng cho món thay thế

- `menu.service.ts` (`reviewMenuAllergies`): điều kiện `coveredBySeparateGroup` thêm: không món nào của nhóm riêng chứa nguyên liệu xung đột (so mã nguyên liệu hoặc `allergenMatches` theo tên).
- Test `tests/menu-create-allergies.test.ts`: món thay thế vẫn chứa nguyên liệu dị ứng thì không được che.
- Không đổi schema, không migration.
