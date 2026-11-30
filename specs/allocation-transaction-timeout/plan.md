# Implementation Plan: Nâng giới hạn thời gian transaction phân bổ suất

**Branch**: `fix/allocation-transaction-timeout` | **Spec**: [spec.md](./spec.md)

## Thiết kế

1. `src/utils/read-transaction.ts`: thêm `maxWait: 10_000`, `timeout: 30_000` vào `$transaction` (FR-001, FR-003).
2. `src/modules/meal-allocation/material-allocation-runtime.ts`: hằng `DRAFT_TX_LIMITS = { maxWait: 10_000, timeout: 60_000 }` dùng cho transaction đọc và ghi trong `processNextAllocationDraft` (FR-002).

## Constitution Check

Không đổi schema, quyền hay API; không migration, seed.
