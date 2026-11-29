# Implementation Plan: Phạm vi danh mục nguyên liệu của trường

**Branch**: `fix/school-ingredient-scope` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md)

## Summary

Giới hạn phạm vi truy vấn nguyên liệu cho tài khoản trường (`listScopes.ingredient` và `mainIngredientWhere`) theo `ingredientEntries` của trường, giúp API `GET /ingredients` và `GET /menus/ingredient-options/main` khớp đúng danh mục nguyên liệu thực tế của từng trường.

## Technical Context

TypeScript strict/CommonJS, Prisma/PostgreSQL, Node test runner. Không thay đổi schema Prisma, migration hay hợp đồng HTTP DTO.

## Constitution Check

I PASS: giữ tách biệt scope trong `resource-access.ts` và query tại `menu.repository.ts`. II PASS: không nới lỏng phân quyền hoặc bỏ qua `schoolId`. III PASS: không đổi schema/migration. IV–VII PASS: giữ nguyên envelope HTTP, bổ sung unit test và thư mục `specs/school-ingredient-scope/` tương ứng với nhánh.

## Project Structure

- `src/utils/resource-access.ts`: bổ sung điều kiện `ingredientEntries` (`ACTIVE`) vào `listScopes.ingredient` cho `SCHOOL`.
- `src/modules/menu/menu.repository.ts`: bổ sung điều kiện `ingredientEntries` (`schoolId`) vào `mainIngredientWhere`.
- `tests/authorization.test.ts`: kiểm thử `listScopes.ingredient` cho phạm vi trường.

## Validation

Chạy `npx tsx --test tests/authorization.test.ts tests/menu-create-allergies.test.ts tests/ingredient-management.test.ts`, `npm run typecheck`, `eslint`, `prettier --check` và `node .github/scripts/spec-gate.mjs`.
