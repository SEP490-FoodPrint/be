# Implementation Plan: Lô nấu phục vụ nhiều thực đơn (PR 1)

**Branch**: `feat/cooking-batch-menu-dishes` | **Spec**: [spec.md](./spec.md)

## Thiết kế dữ liệu

```text
cooking_batches (thêm school_id, service_date; giữ menu_day_id = thực đơn chính)
  └─ cooking_batch_dishes (cooking_batch_id, dish_id)   ← mẫu lưu, lô dùng, phân bổ giữ FK tới đây
       └─ cooking_batch_menu_dishes (..., menu_day_id, meal_type, planned_portions)   ← MỚI
            └─ FK → menu_day_dishes (menu_day_id, dish_id, meal_type)
cooking_batch_groups (thêm school_id, service_date)
```

## Migration `prisma/migrations/<timestamp>_cooking_batch_menu_dishes/migration.sql`

1. Thêm `school_id uuid NULL`, `service_date date NULL` cho `cooking_batches` và `cooking_batch_groups`.
2. Backfill từ `menu_days` + `weekly_menus`; `SET NOT NULL`; FK `school_id` → `schools`; index `(school_id, service_date, meal_type)` cho lô, `(school_id, service_date)` cho nhóm.
3. Tạo `cooking_batch_menu_dishes` + FK + CHECK + index (FR-001).
4. `INSERT ... SELECT` từ `cooking_batch_dishes` (FR-003).
5. `lock_timeout`/`statement_timeout` như các migration khác; một transaction.

`prisma/schema.prisma`: model `CookingBatchMenuDish`, trường `schoolId`/`serviceDate` + quan hệ; giữ `menuDayId` (chú thích "thực đơn chính").

## Ghi (FR-004)

- `kitchen.repository.createPlanGroup` / `createPlannedChild`: nhận `schoolId`, `serviceDate`; tạo dòng nối cho mỗi món của lô (PR 1: một thực đơn).
- `round-dish-planning.planRoundDish`: truyền `schoolId`, ngày giao.
- `kitchen.service` (đường tạo nhóm/lô thủ công còn lại), `scripts/seed-week.ts`: ghi tương tự.
- Xóa lô (`supply-round.repository.cleanupRejectedDelivery`, `resetRound2Dish`): dòng nối xóa theo CASCADE từ `cooking_batch_dishes`.

## Đọc (FR-005)

| Module                                                                                                                     | Chỗ đọc hiện tại                                 | Đổi sang                                                                      |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------- |
| meal-allocation `material-allocation.service.ts` (`buildMaterialPlan`)                                                     | `batches.filter(b => b.menuDayId === menu.id)`   | lô có dòng nối `menu_day_id = menu.id` cho món                                |
| meal-allocation `meal-allocation.service.ts` (lô nhận lớp, `menuStats`, nhãn phạm vi, kiểm tra lô thuộc thực đơn đã duyệt) | `batch.menuDayId`                                | thực đơn trong dòng nối; suất theo thực đơn = `planned_portions` của dòng nối |
| meal-allocation `material-allocation-history.ts`                                                                           | `b.menuDayId === menu.id`                        | dòng nối                                                                      |
| meal-allocation `meal-allocation.repository.ts`                                                                            | `MenuDay: { menuDate, WeeklyMenu.schoolId }`     | `schoolId`, `serviceDate`; select thêm dòng nối                               |
| kitchen repository/service (danh sách, tiến độ ngày, khung giờ, suất bữa, gia vị dùng chung)                               | `menuDayId`, `MenuDay`                           | `schoolId`/`serviceDate`; thực đơn và suất từ dòng nối                        |
| retained-sample repository/service                                                                                         | phạm vi trường qua `MenuDay.WeeklyMenu.schoolId` | `schoolId` của lô                                                             |
| meal-traceability repository                                                                                               | lô → thực đơn                                    | dòng nối                                                                      |
| food-safety-incident                                                                                                       | lô → thực đơn                                    | dòng nối                                                                      |
| warehouse repository + stock-alerts                                                                                        | lô theo ngày/trường qua `MenuDay`                | `schoolId`/`serviceDate`                                                      |
| meal-attendance, menu, dish                                                                                                | kiểm tra lô tồn tại theo thực đơn                | dòng nối                                                                      |
| supply-round, pipeline-lock                                                                                                | lô theo bữa/thực đơn                             | giữ `menuDayId` ở PR 1; chuyển ở PR 2                                         |
| blockchain-proof payload/repository                                                                                        | thực đơn trong payload                           | giữ nguyên định dạng (thực đơn chính)                                         |
| `utils/resource-access.ts`                                                                                                 | phạm vi lô qua `MenuDay`                         | `schoolId`                                                                    |

## Kiểm thử

- Test migration (SC-001).
- Cập nhật fixture/fake DB của test unit tạo lô để có dòng nối (không đổi kỳ vọng).
- Test mới: lập lô ghi dòng nối + `schoolId`/`serviceDate`; phân bổ đọc lô qua dòng nối.

## Constitution Check

Controller/service/repository giữ phân lớp; truy vấn Prisma chỉ trong repository. Phạm vi trường lấy từ `AuthPrincipal`. Migration mới, không sửa migration đã áp dụng, không seed/reset/`db push`; migration chỉ được áp lên Azure qua CD sau khi merge vào `dev`. Không đổi API, quyền, thông báo lỗi.

## Rủi ro

- Backfill trên dữ liệu thật: chạy `test:migrations` local trước; migration chỉ thêm, không xóa.
- Bỏ sót một chỗ đọc: PR 1 vẫn đúng vì `menu_day_id` (thực đơn chính) trùng dòng nối; lỗi chỉ lộ ở PR 2, nên PR 2 phải rà lại toàn bộ `menuDayId` của lô.
