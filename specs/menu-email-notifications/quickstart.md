# Validation guide

1. Node theo `.nvmrc`, npm 11 và dependencies đã cài. Dùng URL PostgreSQL giả cho generate/typecheck; không kết nối database.
2. Chạy Prisma validate/generate, `npm run validate`, `npm run test:unit`; unit dùng fake DB/sender, không gửi email thật.
3. Với database disposable local được cho phép riêng: áp toàn bộ migration rồi kiểm tra cột menu_event_key, unique và CHECK nguồn với các nguồn cũ/menu; rollback dữ liệu thử.
4. Nghiệm thu được cho phép riêng: cấu hình Resend và DB đã migration, gửi duyệt một/nhóm thực đơn, kiểm tra outbox PENDING → ACCEPTED; lặp pending không thêm; sửa/gửi lại tạo phiên bản mới.
5. Tra cứu `npm run email:outbox:status -- <UUID>`. Chỉ retry FAILED; quá 24 giờ cần đối soát và cờ xác nhận hiện có. Không dùng ACCEPTED để khẳng định email đã vào inbox.

Kết quả thực tế sẽ cập nhật sau khi triển khai code; migration và gửi thật chưa được chạy.
