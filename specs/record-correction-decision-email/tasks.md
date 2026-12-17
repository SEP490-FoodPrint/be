# Tasks: Báo kết quả duyệt điều chỉnh cho người gửi

- [x] T001 Notifier `queueRecordCorrectionDecisionNotification` với lý do từ chối, hạn gửi lại và đường dẫn theo quy trình (FR-001–FR-006).
- [x] T002 Service: `notifyDecision` ở `approve`/`reject` (trường và NCC); `resubmitUntil` khi BGH từ chối.
- [x] T003 Test: notifier (duyệt, từ chối, quá hạn, bỏ qua) và service (từ chối báo người gửi kèm hạn; gửi lại được ngay).
- [x] T004 `npm run validate`, `npm run test:unit`.
