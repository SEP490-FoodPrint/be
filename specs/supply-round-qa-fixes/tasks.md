# Tasks: Sửa lỗi đặt hàng, lập mẻ, nhập tự động và tải tệp (đợt QA 21–22/12)

## Phần A - Tự cộng lưu mẫu ghi cả người xác nhận (Đợt 2 kẹt lập mẻ)

- [x] TA001 Ghi người xác nhận khi tự cộng lưu mẫu (FR-A001, FR-A002).
- [x] TA002 Cập nhật test (SC-A001).
- [x] TA003 Gỡ Đợt 2 ngày 22/12 trên DB local bằng đồng bộ (SC-A002).

## Phần B - Đợt 1 tối thiểu 1 đơn vị và lập mẻ khi dị ứng chỉ ở Đợt 2

- [x] TB001 Đợt 1 tối thiểu 1 đơn vị, Đợt 2 trừ phần dư (FR-B001).
- [x] TB002 Lập mẻ Đợt 1 bỏ qua món 0 suất (FR-B002).
- [x] TB003 Nấu chung: Đợt 2 đặt thêm và giữ trước mẫu cho món chỉ có mẻ Đợt 2 (FR-B003).
- [x] TB004 Test unit (SC-B001).

## Phần C - Nhập tự động hẹn lại khi giờ máy bị chỉnh

- [x] TC001 Nhịp so giờ mỗi phút, hẹn lại khi giờ máy đổi (FR-C001, FR-C002).
- [x] TC002 Test runtime và `clockJumped` (SC-C001).

## Phần D - Log lỗi tải tệp và ký Cloudinary theo giờ Cloudinary

- [x] TD001 Hàm mô tả và ghi log lỗi tải tệp (FR-D003).
- [x] TD002 Ghi log ở `documentStorage.upload` (FR-D001).
- [x] TD003 Ghi log ở `cloudinaryTransport` (FR-D002).
- [x] TD004 Test `tests/upload-error-log.test.ts` (SC-D001).
- [x] TD005 Ký Cloudinary theo giờ Cloudinary (`src/utils/cloudinary-clock.ts`) (FR-D004).
- [x] TD006 `test:local` dùng `.env`, suite unit chạy bằng node (FR-D005).
