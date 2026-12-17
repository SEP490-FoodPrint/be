# Plan

- `record-correction.notification.ts`: thêm `queueRecordCorrectionDecisionNotification(tx, dto, { resubmitUntil, now })`, đọc người gửi bằng `user.findFirst` (`ACTIVE`), dựng email bằng `renderLetterEmail`, đường dẫn theo `REQUESTER_PATHS`.
- `record-correction.service.ts`: tùy chọn `notifyDecision` (mặc định notifier thật, `null` khi test truyền repository giả, giống `notify`). Gọi sau khi quyết định ở `approve` và `reject`, cả nhánh trường và NCC. Nhánh trường khi từ chối tính `resubmitUntil` bằng `correctionWindowStart` (phân bổ đọc `readMealDistribution`).
- Test trong `tests/record-correction.test.ts` (đã có trong `test:unit`).
