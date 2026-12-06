# Implementation Plan: Hệ thống tự gửi đơn đồ tươi đúng mốc BGH

**Branch**: `feat/batch1-auto-send-run` | **Spec**: [spec.md](./spec.md)

## Technical Context

- Migration `prisma/migrations/20261230000100_supply_request_auto_sent` (FR-001).
- `src/modules/supply-order/auto-send.repository.ts`: trường bật tự động kèm mốc và năm học, kiểm tra đơn đã có, trạng thái Đợt 2, người ghi nhận, BQL NL nhận email, xếp email, tạo đơn SENT.
- `src/modules/supply-order/auto-send.service.ts`: `dueAutoSends` (thuần), `runDue`; dùng `loadFreshDemand`, `saveBatch1Snapshot`, `pickContract`, `supplyWeekRepository.activeContracts`, `supplierOrderRepository.findEntries`, `supplyRoundService.ensureRound1Planned`.
- `src/modules/supply-order/auto-send.runtime.ts`, nối vào `src/server.ts`.
- `meal-attendance.service.ts`: tách `finalizeWithRegistered` dùng chung cho tự chốt bữa sáng và `autoFinalizeDay` (FR Đợt 2).
- `supply-order` repository/service/DTO: `autoSent` ở danh sách phía trường (FR-007).
- `supplier-onboarding.service.ts` `createOrderDraft`: chặn tạo tay (FR-008).

- `src/modules/supply-order/auto-send-milestones.ts` (thuần) dùng chung cho `organization.service.ts` và job (FR-009).

## Constitution Check

- Không đổi API phía NCC; cột mới có mặc định, đơn cũ không đổi.
- Mọi ghi của một đợt nằm trong một transaction; kiểm tra lại đơn đã có trong transaction.
- Email qua `email_outbox` với khóa duy nhất, không gửi lặp.
