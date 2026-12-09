# Tasks: nêu rõ dữ liệu đã thay đổi, kiểm chứng khi mở trang

- [x] T001 Hàm thuần so sánh và mô tả thay đổi (`blockchain-proof.differences.ts`).
- [x] T002 `DataVerification.differences`; `publicVerification` chỉ giữ phần bị sửa.
- [x] T003 `dataVerificationOf` gắn `differences` khi MISMATCH, chỉ khi `snapshot` còn khớp blockchain.
- [x] T004 Cache 60 giây cho `verify=true` của `/api/meal-traceability/grade`.
- [x] T005 Test hàm thuần, verify ở service, khoá cache.
- [x] T006 FE: tự kiểm chứng khi mở các màn truy xuất; popup nêu "đã thay đổi gì" (PR riêng ở `fe`, nhánh `feat/traceability-auto-verify`).
