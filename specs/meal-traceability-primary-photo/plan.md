# Kế hoạch

- Repository truy xuất lấy snapshot nhóm kiểm nhận và cấu hình của chính trường sở hữu phiếu giao, chỉ chọn mã vai trò và tier cần thiết.
- Service dùng `resolveDeliveryTiers`, `resolveSchoolTiers` và chính sách đồ lưu kho hiện có để xác định `PRIMARY`. Chỉ tạo URL và trả hash ảnh cho vai trò này. Mọi quyết định kiểm nhận vẫn nằm trong phản hồi.
- Frontend tiếp tục lọc ảnh có URL trong chặng kiểm nhận; phần lịch sử an toàn thực phẩm chỉ dựng ảnh khi API có URL, giữ quyết định của các bộ phận khác.
- Bổ sung kiểm thử service không hạ tầng trong file kiểm thử truy xuất hiện có, kiểm tra snapshot, cấu hình trường, ảnh chính bị thiếu, mặc định và đơn lưu kho.

## Constitution Check

- I: Truy vấn và Prisma include nằm trong repository; quyết định chọn ảnh và DTO mapping nằm trong service.
- II: Dùng trường gắn với phiếu giao đã nằm trong phạm vi truy xuất. Không nhận trường hoặc vai trò chính từ frontend.
- III: Chỉ đọc dữ liệu hiện có. Không schema, migration, seed hay ghi DB.
- IV: Không đổi rate limit, Redis hoặc xử lý cache.
- V: Giữ envelope và hợp đồng nullable của trường ảnh; quyết định và mốc thời gian giữ nguyên.
- VI: Spec, plan và tasks cùng nhánh tính năng. Kiểm tra lint, định dạng, typecheck/build và unit test phù hợp.
- VII: Không tạo hoặc đổi mã nghiệp vụ.
