# Implementation Plan: `feat/health-delete-draft-menu`

**Branch**: `feat/health-delete-draft-menu` | **Date**: 2026-12-13 | **Spec**: [spec.md](./spec.md)

## Technical Scope

- **Backend (`src/modules/supply-week/` & `tests/supply-week.test.ts`)**:
  - Loại bỏ hàm/route/validation/repository method phục vụ `updateDay`.
  - Cập nhật `SupplyWeekDayDTO` (`editable: false`) và hàm `mapSupplyWeek(row, _today, sourceContext)` tương thích với kiểm tra nguồn cung ứng trên `dev`.
  - Cập nhật bộ test `tests/supply-week.test.ts` kiểm thử không nhận giờ giao tùy chỉnh theo ngày.
- **Verification**:
  - Chạy `npx tsx --test tests/supply-week.test.ts` (18/18 test pass).
  - Chạy `npx tsc --noEmit`, `eslint --max-warnings=0`, `prettier --check`, và `node .github/scripts/spec-gate.mjs`.
