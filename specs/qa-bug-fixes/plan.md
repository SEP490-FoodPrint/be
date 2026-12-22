# Plan: Sửa lỗi QA đợt 22/12/2026

- Migration dữ liệu phân quyền (idempotent):
  - `20270114000100_revoke_school_admin_menu_view`
  - `20270114000200_revoke_supplier_staff_contract_source_request`
  - `20270114000300_grant_supplier_enforcement_view_own`
  - `20270114000400_grant_supplier_staff_ingredient_view`
- `permission-catalog.ts`: đồng bộ danh mục quyền với các migration.
- `resource-access.ts`: thêm `ingredientCatalogViewScope`; `ingredient.routes.ts` và `ingredient.service.ts` dùng phạm vi xem cho GET, phạm vi quản lý cho ghi.
- `material-allocation-history.ts`: thêm `mealAllocationId` vào `distribution.demands`.
- `record-correction.validation.ts`: so sánh có sai số cho `portionCount`.
- `contract-termination.apply.ts`: lọc `menuDayDish` đã có mẻ nấu khỏi danh sách xóa; `contract-termination.service.ts` ghi log kèm lỗi.
- `supplier-onboarding.*`: thay route `/:id/:action` bằng `/:id/resume`, service `resumeRelationship`.
- Email: sửa đường dẫn trong `supplier-enforcement.service.ts`, `incident-sample-assessment.service.ts`, `food-safety-incident.service.ts`.
- Test: `contract-termination`, `ingredient-management`, `record-correction`, `email-links`, `supplier-onboarding.integration`.
