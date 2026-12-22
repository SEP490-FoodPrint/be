# Dừng hoạt động bữa ăn và tôn trọng đợt tạm dừng bán trú

## Bối cảnh

Ban Giám hiệu cần dừng hẳn một bữa ở màn "Khung giờ vận hành". Khi trường tạm dừng bán trú (chấm dứt hợp đồng khẩn), điểm danh của GVCN và lịch cung cấp của NCC phải phản ánh đúng các ngày nghỉ.

## Yêu cầu

- **FR-001**: BGH dừng hẳn (`isActive = false`) hoặc bật lại bất kỳ bữa nào, kể cả bữa mặc định `LUNCH`, `AFTERNOON`. Xóa bữa mặc định vẫn bị chặn.
- **FR-002**: Sau khi dừng, trường phải còn ít nhất một bữa đang hoạt động (409). Khi đã cấu hình giờ nhận hàng Đợt 2, phải còn ít nhất một bữa đang hoạt động sau Đợt 2 (kiểm tra khung giờ hiện có, 400 `timeline`).
- **FR-003**: Không dừng được bữa đang được thực đơn dùng từ tuần chưa kết thúc trở đi: 409 kèm hướng dẫn. Thực đơn và dữ liệu quá khứ không chặn và giữ nguyên.
- **FR-004**: GVCN không lưu nháp, không chốt suất ăn ngày trường đang tạm dừng bán trú (đợt `ACTIVE` phủ ngày đó): 422. Khung điểm danh bỏ qua ngày tạm dừng; hệ thống không tự chốt đủ sĩ số vào ngày tạm dừng.
- **FR-005**: Lịch cung cấp NCC: tóm tắt tuần trả `MEAL_PAUSED` khi mọi ngày Thứ Hai–Thứ Sáu trong hạn hợp đồng của tuần đều thuộc đợt tạm dừng; tạm dừng một phần tuần giữ cách tính theo thực đơn.

## Ngoài phạm vi

- Không tạm dừng bữa theo khoảng ngày; không đổi schema; không sửa dữ liệu suất ăn đã chốt trước khi có bản sửa.
