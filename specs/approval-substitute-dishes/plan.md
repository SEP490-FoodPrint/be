# Implementation Plan: Món thay thế dưới món bị thay

- `menu-approval.service.ts`: hàm thuần `pairSubstituteDishes` và dùng trong `mapDetail`; bỏ dòng riêng của món thay đã ghép; thêm `substituteDishes` vào món bị thay.
- `menu-approval.response.dto.ts`: thêm `substituteDishes` (tùy chọn).
- Test `tests/menu-approval-substitutes.test.ts`, thêm vào `test:unit`.
- Không đổi schema, không migration.

## Phần gộp: nút dẫn vào web trong email

- `utils/branded-email.ts`: `appLink`, `appAction`, nút mặc định khi `action` bỏ trống, `action: null` để bỏ nút.
- Truyền nút theo màn trong `contract-termination.service.ts`, `meal-pause.service.ts`, `process-reminder.ts`, `auto-send.service.ts`, `lot-expiry-alert.ts`, `complaint-email.ts` (+ `complaint-ticket.service.ts` truyền id đơn).
- Test `tests/email-action-buttons.test.ts`.
