# Kế hoạch backend bật/tắt blockchain theo trường (BC-08, đợt A)

1. Migration `20270107000100_school_blockchain_policies`:
   - Bảng, CHECK, unique một lần đổi mỗi tuần, trigger chỉ cho huỷ.
   - Cột `blockchain_proofs.policy_id` kèm khoá ngoại và index.
   - Quyền `school_blockchain_policy.manage` (Quản trị trường) và `school_blockchain_policy.view` (Quản trị trường, BGH).
   - Prisma: model `SchoolBlockchainPolicy`, quan hệ ngược; cập nhật `permission-catalog.ts`.
2. Module `school-blockchain-policy`:
   - `repository`:
     - `list`;
     - `at(school, day)`;
     - `findScheduled`, `create`, `cancel` (`updateMany` có điều kiện);
     - `countOpenIncidents`;
     - đọc trường và ngày nghiệp vụ của phiếu giao, mẻ nấu, mẫu lưu.
   - `service`:
     - `getMine`: trạng thái hiện hành, lịch chờ, lịch sử, ngày hiệu lực tiếp theo, lý do chưa được tắt.
     - `requestChange`: chạy trong `withSchoolTransaction`; tính Thứ Hai tuần sau; kiểm trùng, kiểm sự cố; thay lịch chờ; ghi nhật ký.
     - `cancelChange`: huỷ lịch chờ, ghi nhật ký.
     - `decide(tx, subject)`: cổng cho bên blockchain (`ProofPolicyGate`).
   - Validation `z.strictObject`, DTO, controller, routes. Đăng ký `/api/school-blockchain-policy`.
3. `blockchain-proof`:
   - Option `policy` (mặc định là cổng thật).
   - Hàm `allowed` gọi trong `prepareDeliveryInspected`, `prepareDeliveryDeclared`, `prepareCookingCompleted`, `prepareSampleStored` và `prepareMealDistributed` (lần đầu trong ngày). Ghi `policyId` vào phiên bản.
   - Các phiên bản tiếp nối giữ nguyên.
   - `readable()` (có hợp đồng) thay `enabled()` trên đường kiểm chứng. `requireReadable` thay `requireEnabled`, trừ `anchor`.
4. Test:
   - `tests/school-blockchain-policy.test.ts`: Thứ Hai kế tiếp, mặc định bật, đặt/thay/huỷ lịch, sự cố, quyền, tra theo ngày nghiệp vụ, kiểm đầu vào.
   - `tests/blockchain-proof.test.ts`: cổng tắt thì không tạo bằng chứng; cổng bật thì ghi `policyId`; kiểm chứng không còn phụ thuộc công tắc ghi.
   - Các DB giả trong test kiểm nhận thêm bảng chính sách rỗng.
