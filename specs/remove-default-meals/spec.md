# Bỏ bữa ăn mặc định

## Bối cảnh

Bữa trưa (`LUNCH`) và bữa xế (`AFTERNOON`) từng là bữa mặc định: không xóa được và hiện chip "Mặc định". Trường cần cấu hình bữa tự do; chỉ giữ ràng buộc về khung giờ.

## Yêu cầu

- **FR-001**: Không còn khái niệm bữa mặc định. Mọi bữa, kể cả `LUNCH`, `AFTERNOON`, được sửa, dừng hoặc xóa theo cùng quy tắc. API `GET /school-meals` bỏ trường `isDefault`.
- **FR-002**: Sau giờ nhận hàng Đợt 2 phải còn ít nhất một bữa đang hoạt động (kiểm tra khung giờ hiện có, 400 `timeline`), áp dụng khi dừng và khi xóa.
- **FR-003**: Trường luôn còn ít nhất một bữa đang hoạt động sau khi dừng hoặc xóa (409).
- **FR-004**: Bữa đang có trong thực đơn từ tuần chưa kết thúc trở đi vẫn không sửa, dừng hoặc xóa được (409).

## Ngoài phạm vi

- Không đổi schema; mã bữa cũ (`isLegacyMealCode`) vẫn dùng để đọc dữ liệu lịch sử ở trang công khai và đợt cung ứng.
