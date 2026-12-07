# Implementation Plan: NCC/trường yêu cầu chấm dứt hợp đồng

**Branch**: `feat/supplier-contract-termination` | **Spec**: [spec.md](spec.md)

## Summary

Thêm yêu cầu chấm dứt hợp đồng hai chiều (trường hoặc NCC), hiệu lực hết Chủ nhật tuần kế tiếp bằng cách đặt `endsOn` (các kiểm tra đơn hàng hiện có tự chặn sau ngày đó). Bảng ghép nguyên liệu NCC cũ → NCC mới, áp dụng khi hết hiệu lực cho món, bản chụp thực đơn, gia vị bữa, dị ứng lớp, tránh dị ứng, suất dị ứng của các ngày sau. Job 15 phút đóng hợp đồng tới hạn và gửi nhắc.

## Technical Context

- Migration `20270101000100_supplier_contract_termination`: bảng `supplier_contract_terminations` (một PENDING mỗi hợp đồng), `supplier_ingredient_replacements`; quyền `supplier_contract.terminate` cho `INGREDIENT_SUPPLIER_ADMIN`.
- `src/modules/contract-termination/`: `rules` (ngày hiệu lực, nhắc, chuẩn hóa tên, xếp hạng đề xuất), `repository`, `apply` (kiểm tra + áp dụng bảng ghép), `service` (gửi, rút, xác nhận, ghép, chi tiết, danh sách, job), `validation`, `controller`, `routes` (`/contract-terminations`), `runtime` (15 phút).
- `supplier-onboarding`: `POST /supplier-contracts/:id/close` gọi yêu cầu chấm dứt; bỏ `closeContract` đóng ngay.
- `permission-catalog.ts`, `routes/index.ts`, `server.ts`.

- Bổ sung (FR-015..FR-020): migration `20270101000200_supplier_contract_termination_urgent` thêm cột `urgent`, `outcome` (jsonb) cho yêu cầu chấm dứt, bảng `supplier_termination_notice_dismissals` (tắt cảnh báo theo người dùng) và `class_allergy_archives` (dị ứng bị ẩn). `rules`: ngày hiệu lực theo ngày học cuối tuần (`isSchoolDay`), điều kiện hoàn tất. `apply`: `removeEntries` (ngừng món, bỏ khỏi thực đơn, mở lại thực đơn, ẩn dị ứng), `returnStock`, `cancelOrders`. Kiểm tra ngày đã phân bổ xong dùng `readMealDayDone` với `MEAL_ALLOCATED_STATUSES`.

## Constitution Check

Repository giữ truy vấn, service giữ nghiệp vụ; ghi trong giao dịch Serializable có khóa cặp trường–NCC; email qua outbox có khóa chống trùng.
