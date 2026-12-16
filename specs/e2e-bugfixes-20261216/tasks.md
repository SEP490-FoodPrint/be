# Tasks: Tổng hợp sửa lỗi E2E L6, L9, L13 và L15

- [x] T001 Kiểm tra đầy đủ khẩu phần các khối khi tạo/sửa món ăn (`dish.service.ts`, `dish.repository.ts`).
- [x] T002 Chuẩn hóa nhãn tủ lưu mẫu (`storage-unit-label.ts`, `record-correction.service.ts`, `retained-sample.service.ts`).
- [x] T003 Ẩn đợt tạm dừng chưa gửi thông báo khỏi phụ huynh (`meal-pause.repository.ts`, `meal-pause.service.ts`).
- [x] T004 Mở rộng cảnh báo chấm dứt hợp đồng cho `BQL` và `SUPPLIER` (`contract-termination.repository.ts`, `contract-termination.service.ts`).
- [x] T005 Chặn gợi ý nguyên liệu thay thế khác đơn vị tính (`suggestTarget`, `autoTarget`, `buildDetail`).
- [x] T006 Bổ sung ghi `audit_logs` cho các thao tác chấm dứt hợp đồng và tạm dừng bán trú (`audit-log.catalog.ts`, `contract-termination.service.ts`, `meal-pause.service.ts`).
- [x] T007 Bổ sung trạng thái tạm dừng / ngày nghỉ trên thực đơn công khai và danh sách lớp / `mealAllocationId` ở truy xuất (`organization.*`, `meal-traceability.*`, `blockchain-proof.*`).
- [x] T008 Cập nhật unit test và chạy xác nhận `prettier`, `tsc`, `eslint`, `tsx --test`.
