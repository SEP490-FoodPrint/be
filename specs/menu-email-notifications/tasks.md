# Tasks: Email luồng thực đơn

## Phase 1: Setup

- [x] T001 Tạo spec/checklist/research/plan trong `specs/menu-email-notifications/`.

## Phase 2: Foundation

- [ ] T002 Thêm unique event key và migration CHECK nguồn trong `prisma/schema.prisma`, `prisma/migrations/`; cập nhật worker/CLI tại `src/utils/email-outbox.ts`, `src/scripts/email-outbox.ts`.
- [ ] T003 Tách persistence, recipient scope và DTO tại `src/modules/menu-notification/`.

## Phase 3: US1 - Submit notifications

- [ ] T004 [US1] Enqueue nhóm theo tuần trong bốn đường submit tại `src/modules/menu/menu.service.ts`.
- [ ] T005 [US1] Kiểm thử nháp/pending/resubmit/nhóm/rollback tại `tests/menu-create-allergies.test.ts`, `tests/menu-notification.test.ts`.

## Phase 4: US2 - Durable delivery

- [ ] T006 [US2] Kiểm thử event key, retry và tương thích namespace cũ tại `tests/registration-review.test.ts`, `tests/menu-notification.test.ts`.
- [ ] T007 [US2] Bổ sung kiểm chứng migration nguồn/unique trong `tests/migrations.test.ts`.

## Phase 5: US3 - Decisions and reminders

- [ ] T008 [US3] Chuyển decision vào transaction và thêm bếp trong `src/modules/menu-approval/menu-approval.service.ts`, `src/modules/menu-notification/menu-notification.service.ts`.
- [ ] T009 [US3] Thêm nhắc BGH và daily durable dedupe trong `src/modules/menu-notification/menu-notification.service.ts`.
- [ ] T010 [US3] Kiểm thử scope/denial, decision, lịch VN/restart trong `tests/menu-notification.test.ts`, `tests/menu-weekly-approval.test.ts`.

## Phase 6: Verification

- [ ] T011 Chạy quality/unit và cập nhật kết quả tại `specs/menu-email-notifications/quickstart.md`.

## Dependencies and implementation strategy

T001 → T002/T003 → US1 và US2 → US3 → T011. MVP là US1 + US2; hoàn thành cả US3 trong tác vụ. Có thể đọc/test template và migration độc lập; giữ chỉnh sửa service theo thứ tự để tránh xung đột file. Mỗi US có acceptance riêng trong spec; không tự commit/push hoặc triển khai DB.
