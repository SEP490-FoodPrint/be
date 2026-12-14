# Kế hoạch backend phiên bản món

1. Migration `20261231000200_dish_versions`:
   - thêm `dishes.previous_dish_id` (FK `ON DELETE RESTRICT`), unique partial `uq_dishes_previous_dish_id`, CHECK `chk_dishes_previous_not_self`;
   - bỏ `dishes_school_id_name_key`, thay bằng unique `uq_dishes_school_active_name` chỉ cho món `ACTIVE`.
   - Prisma: quan hệ tự tham chiếu `previousDish`/`nextDish`, `@@unique` có `where: raw(...)`.
2. `dish.repository`:
   - `editModes` thay `editLocks`, truy vấn theo lô qua menu, mẻ nấu, kế hoạch đợt, phần dư;
   - `forkDish`: khóa dòng `FOR UPDATE`; món cũ không còn `ACTIVE` thì trả 409 sửa đồng thời;
   - `versionChain`, `latestActive`: CTE đệ quy;
   - `dishWriteError` phân biệt unique chuỗi phiên bản với unique tên;
   - `dishByName` chỉ xét món `ACTIVE`.
3. `dish.service.save`:
   - `LOCKED` trả 409;
   - `IN_PLACE` giữ luồng cũ;
   - `NEW_VERSION` gọi `forkDish`, chép bữa áp dụng và khẩu phần theo khối, gọi `replaceDishInEditableMenus` trong cùng transaction, rồi tính lại `editMode` của món mới.
   - Thêm route và controller `versions`.
4. `menu`:
   - module mới `menu-dish-replacement.ts` chứa `canEditMenuDay` và `replaceDishInEditableMenus` (nhận hàm đọc công thức qua tham số để tránh import vòng);
   - `menu.service` map `dishId` qua `latestActive` cho ngày còn sửa được;
   - `namedSchoolDish` chỉ xét món `ACTIVE`.
5. Test:
   - unit `tests/dish-versions.test.ts`;
   - test migration: FK, unique chuỗi, CHECK, unique tên theo trạng thái;
   - cập nhật mock các test liên quan.
   - Chạy typecheck, build, lint, `test:unit`, `test:migrations`, `prisma migrate diff`.

## Constitution Check

- Phân quyền giữ nguyên:
  - sửa món cần `menu.update`, xem phiên bản cần `menu.view`;
  - `schoolId` lấy từ token, mọi truy vấn lọc theo trường.
- Validation ở zod và service, truy vấn ở repository, response chiếu DTO tường minh.
- Migration chỉ thêm cột và ràng buộc, đổi unique tên thành partial, không xoá dữ liệu. Đã chạy thử trên bản restore dữ liệu local.
- Không đổi payload truy xuất hay blockchain. Spec theo nhánh `feat/dish-versions`.

## Bổ sung TASK-28

- `supply-round/pipeline-lock.repository.ts`: `readIngredientSchoolLinks` gồm 3 truy vấn đọc (hợp đồng, món, gia vị chung), trả về tên trường đã bỏ trùng.
- `supply-round/pipeline-lock.ts`: `assertSupplierIngredientUnlocked(…, "status")` gọi kiểm tra liên kết sau khóa cũ, trong cùng transaction và sau khi đã khóa dòng nguyên liệu.
- Không đổi schema, không thêm migration, không đổi API contract (chỉ thêm trường hợp 409).

## Bổ sung BUG-7

- `menu/menu.repository.ts`: `insertMealSeasonings` chỉ ghi `menuDayId`, `schoolMealId`, `ingredientEntryId`, `quantityPerPortion`, `unit`; không spread cả dòng. Mọi nơi gọi đều an toàn khi dữ liệu có thêm field (ví dụ `name` từ `readDatabaseMealRecipe`).
- `tests/dish-versions.test.ts`: mock `menuMealSeasoning.createMany` ghi nguyên dòng; assert đúng tập cột.
- Không đổi schema, không thêm migration, không đổi API contract.
