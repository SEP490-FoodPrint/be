# Plan

- `record-correction.notification.ts`: thêm `queueRecordCorrectionDecisionNotification(tx, dto, { resubmitUntil, now })`, đọc người gửi bằng `user.findFirst` (`ACTIVE`), dựng email bằng `renderLetterEmail`, đường dẫn theo `REQUESTER_PATHS`.
- `record-correction.service.ts`: tùy chọn `notifyDecision` (mặc định notifier thật, `null` khi test truyền repository giả, giống `notify`). Gọi sau khi quyết định ở `approve` và `reject`, cả nhánh trường và NCC. Nhánh trường khi từ chối tính `resubmitUntil` bằng `correctionWindowStart` (phân bổ đọc `readMealDistribution`).
- Test trong `tests/record-correction.test.ts` (đã có trong `test:unit`).

## Constitution Check

PASS, kèm một ngoại lệ có sẵn. Quyết định và email ghi trong cùng `withSchoolTransaction`/`withSupplierTransaction`; email đi qua `email_outbox`, không gửi trực tiếp và không ghi địa chỉ email vào log. Không migration, seed, reset hay `db push`. Ngoại lệ: `record-correction.notification.ts` truy vấn Prisma ngoài repository (đọc người gửi), theo đúng cách notifier sẵn có trong cùng file đang đọc người duyệt; tách sang repository để PR riêng nếu cần.
