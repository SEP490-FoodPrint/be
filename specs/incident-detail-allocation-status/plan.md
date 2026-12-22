# Implementation Plan: Bỏ trạng thái phát của bữa nghi ngờ trong chi tiết hồ sơ sự cố

**Branch**: `fix/incident-detail-allocation-status` | **Date**: 2026-12-20 | **Spec**: [spec.md](./spec.md)

## Summary

Bỏ `status` khỏi `allocations[]` trong response chi tiết hồ sơ sự cố (projection `FULL`). Repository thôi đọc trường này. Không đổi schema và không đổi snapshot.

## Technical Context

TypeScript strict, Express 5, Prisma (CJS). Module `food-safety-incident`.

## Constitution Check

- Spec-driven: spec này.
- Phân tầng như hiện tại: service map DTO theo allowlist, repository giữ `select`.
- Không có migration, seed hay thao tác Azure. Quyền không đổi.

## Design

1. `food-safety-incident.response.dto.ts`: bỏ `status` khỏi `FoodSafetyIncidentFullDetailDTO.allocations` (FR-001).
2. `food-safety-incident.service.ts` (`mapFullDetail`): không map `link.MealAllocation.status` (FR-001).
3. `food-safety-incident.repository.ts` (`detailSelect`): bỏ `status: true` trong `foodSafetyIncidentAllocations.MealAllocation` (FR-002).
4. `src/modules/README.md`: ghi rõ bữa nghi ngờ trong chi tiết không có trạng thái phát.

## Testing

- Unit: `tests/food-safety-incident.test.ts`, test chi tiết hồ sơ có một bữa nghi ngờ và khẳng định `allocations` không có `status`.
- `npm run validate`, `npm run test:unit`.
