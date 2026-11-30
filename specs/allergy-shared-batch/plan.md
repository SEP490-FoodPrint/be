# Implementation Plan: Đối soát dị ứng trên mẻ dùng chung giữa các khối

**Branch**: `fix/allergy-shared-batch` | **Spec**: [spec.md](./spec.md)

## Technical Context

TypeScript. Chỉ đổi điều kiện lọc mẻ trong `src/modules/meal-allocation/allergy-dish-demand.ts`; không đổi schema, migration hay bộ tính lượng.

## Thiết kế

1. Bỏ điều kiện `batch.menuDayId === menu.id`, giữ khớp bữa và món (FR-001). `data.batches` do repository phân bổ lọc theo `mealType` và `MenuDay { menuDate, WeeklyMenu.schoolId }`.
2. `tests/allergy-shared-batch.test.ts`: lớp khối khác dùng mẻ chung có lô chứa chất dị ứng; mẻ khác bữa không được dùng (SC-001).

## Constitution Check

Không đổi API, quyền hay dữ liệu. Không seed, reset, migration hay `db push`.
