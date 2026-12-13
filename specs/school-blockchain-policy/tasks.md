# Tasks: Bật/tắt blockchain theo trường (BC-08, đợt A)

- [x] T001 Migration `20270107000100_school_blockchain_policies`: bảng, CHECK, unique theo tuần, trigger, `blockchain_proofs.policy_id`, hai quyền mới.
- [x] T002 Prisma model `SchoolBlockchainPolicy`, quan hệ ngược; `permission-catalog.ts`; `migrate diff` rỗng với DB local.
- [x] T003 Module `school-blockchain-policy`: repository, service (xem, đặt lịch, huỷ, cổng), validation, DTO, controller, routes.
- [x] T004 Ghi nhật ký thao tác cho đặt và huỷ lịch.
- [x] T005 `blockchain-proof`: cổng chính sách ở các hàm tạo bằng chứng mới, `policyId` trên phiên bản, kiểm chứng tách khỏi `BLOCKCHAIN_ENABLED`.
- [x] T006 Test mới và cập nhật test cũ; thêm `tests/school-blockchain-policy.test.ts` vào `test:unit`.
- [x] T007 Chạy thật trên DB local: BGH xem được nhưng đặt lịch bị 403; Quản trị trường đặt và huỷ lịch được; nhật ký có đủ hai dòng; sửa thẳng trong DB bị trigger chặn.
- [x] T008 Đợt B (làm ở `specs/blockchain-policy-coverage`): phân loại khâu thiếu bằng chứng trên chuỗi truy xuất (theo chính sách, thiếu bất thường, chưa xác định); `PARTIALLY_VERIFIED`.
- [x] T009 FE (fe#255): màn bật/tắt cho Quản trị trường, xem cho BGH, hiển thị trên truy xuất (PR riêng ở `fe`).
- [x] T010 Sửa sau kiểm thử: spec ghi "đặt lịch ngược chiều thì thay lịch cũ" nhưng API luôn từ chối khi đang có lịch chờ. Giữ hành vi từ chối (khớp màn hình), sửa spec, bỏ nhánh code thay lịch không bao giờ chạy tới.
