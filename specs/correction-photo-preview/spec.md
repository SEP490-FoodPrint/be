# Spec: Xem ảnh thật khi duyệt điều chỉnh ảnh (BC-04)

## Bối cảnh

Khi người kiểm nhận chính hoặc bếp gửi yêu cầu điều chỉnh có đổi ảnh (ảnh kiểm nhận, ảnh mẫu lưu), thay đổi chỉ lưu mã băm ảnh và hai dòng chữ "Ảnh hiện tại" → "Ảnh mới đính kèm". Màn duyệt của BGH vì vậy chỉ hiện chữ, người duyệt không nhìn thấy ảnh mình đang duyệt. Ngày 22/12/2026 chủ dự án yêu cầu hiện ảnh thật.

## Yêu cầu

- FR-001: Mỗi thay đổi `photoHash` trong phản hồi yêu cầu điều chỉnh (danh sách, chi tiết, lịch sử, phản hồi của gửi/duyệt/từ chối/rút) có thêm `fromPhotoUrl` và `toPhotoUrl`: link xem ảnh trước và sau khi sửa, tạo bằng `recordPhotoUrl` như các màn kiểm nhận và lưu mẫu; `null` khi phía đó không có ảnh.
- FR-002: Khi gửi yêu cầu, thay đổi ảnh lưu thêm `meta.previousPhotoPublicId` (publicId ảnh đang gắn trên bản ghi), để sau khi duyệt vẫn xem lại được ảnh cũ.
- FR-003: Yêu cầu gửi trước thay đổi này (không có `previousPhotoPublicId`) thì ảnh cũ được tra theo mã băm `from` trên chính phiếu kiểm nhận / mẫu lưu của yêu cầu, chỉ ở danh sách, chi tiết và lịch sử. Ảnh đã bị thay thì không tìm thấy, `fromPhotoUrl = null`.
- FR-004: Không tạo được link (kho ảnh chưa cấu hình) thì trả `null`, không làm lỗi phản hồi; `fromDisplay`/`toDisplay` giữ nguyên.

## Ngoài phạm vi

- Không đổi cách lưu ảnh, cách tính mã băm hay nội dung băm lên blockchain.
- Không migration, không đổi schema Prisma, không thêm endpoint.
- Giao diện hiển thị ảnh làm ở PR FE riêng.

## Tiêu chí chấp nhận

- SC-001: Test `record-correction`: gửi điều chỉnh ảnh kiểm nhận trả `fromPhotoUrl` của ảnh cũ và `toPhotoUrl` của ảnh mới, `meta.previousPhotoPublicId` được lưu; bỏ `previousPhotoPublicId` thì chi tiết vẫn tra ra ảnh cũ theo mã băm; kho ảnh chưa cấu hình thì link là `null` và không lỗi.
- SC-002: `npm run test:unit`, `npm run validate` đạt.
