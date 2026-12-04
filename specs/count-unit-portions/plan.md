# Plan: count-unit-portions

1. Migration `prisma/migrations/20261219000100_count_unit_standard_portions`: bỏ CHECK `dishes.standard_unit`, nới CHECK `cooking_batch_dishes.sample_unit`, thêm `school_sample_policies.sample_count_units`, cập nhật COMMENT; cập nhật `prisma/schema.prisma`.
2. `src/utils/dish-portion.ts`: `scaleDishLines` nhân mọi dòng; tra đơn vị từ `measurement_units`; `standardQuantityIssue` thêm nhánh mốc đếm. Cập nhật `src/modules/dish/dish.validation.ts`, `dish.service.ts`, `src/modules/measurement-unit/*`.
3. `src/modules/kitchen/sample-planner.ts`: `sampleCountUnits`, `sampleAmountFor` theo nhóm đơn vị, `sampleRatio`/`sampleLines` không làm tròn mốc đếm; truyền đơn vị mốc ở `src/modules/supply-round/round-dish-planning.ts`.
4. Cấu hình mẫu trường: `src/modules/organization/organization.{validation,service,repository,response.dto}.ts`.
5. `src/modules/retained-sample/retained-sample.{validation,service}.ts`: kiểm tra mức tối thiểu theo nhóm đơn vị.
6. `src/modules/meal-allocation/material-allocation.{service,response.dto}.ts`, `meal-allocation.repository.ts`: không quy kg cho đơn vị đếm, trả `standardUnit`.
7. Unit test trong `tests/` cho các thay đổi trên; chạy typecheck, build, lint, `test:unit`.

Kế hoạch đầy đủ, không còn điểm chưa làm rõ.
