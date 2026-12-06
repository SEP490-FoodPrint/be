# Feature Specification: Nấu bữa sáng ngay khi nhận đủ Đợt 1

**Feature Branch**: `feat/batch1-mid-meal`

**Created**: 2026-12-05 (viết lại 2026-12-06)

**Status**: Approved (User duyệt 06/12/2026)

**Input**: Bữa giữa Đợt 1 và Đợt 2 ("bữa sáng") đã có điểm danh hôm trước (`specs/batch1-meal-attendance`). Bữa này cũng đã được đặt đủ ở Đợt 1 và lập mẻ Đợt 1 đủ suất (`specs/batch1-meal-full-order`). Tuy vậy, mẻ bữa sáng vẫn chỉ chuyển "chính thức" khi xong cả Đợt 2. Mẫu lưu của bữa sáng khi nấu chung cũng vẫn chờ Đợt 2 đặt bù. Hệ quả là bếp không nấu được bữa sáng trước khi Đợt 2 về. Spec này bổ sung phần còn thiếu để bữa sáng nấu được bằng hàng Đợt 1.

## Clarifications

### Session 2026-12-06

- Bản đầu của spec này (05/12, đặt 100% sĩ số đăng ký và chốt vào bảng `supply_batch1_meal_portions`) được thay bằng hai spec trên. Bản này bỏ bảng chốt riêng, vì điểm danh bữa sáng đã khóa sau hạn.
- "Bữa sáng" theo đúng định nghĩa của `specs/batch1-meal-attendance`: bữa đang hoạt động có giờ bắt đầu phát sau mốc "Nhận đơn hàng đợt 1" và trước mốc "Nhận đơn hàng đợt 2" của trường. Code dùng `loadFullBatch1Meals`.
- Mẻ bữa sáng chuyển chính thức khi thỏa cả hai điều kiện:
  - mọi đơn Đợt 1 của ngày đã nhận đủ;
  - mọi mẻ của bữa sáng đó đã duyệt Đợt 1.

  Mẻ không chờ Đợt 2 hay quyết định "không cần Đợt 2". Kiểm tồn kho giữ chỗ và gia vị như khi chuyển chính thức bình thường. Luật giờ nấu của bữa giữ nguyên.

- Mẫu lưu của bữa sáng cắt ngay trong mẻ Đợt 1, cả khi trường nấu riêng theo lô lẫn nấu chung, vì bữa sáng không có Đợt 2 để đặt hay bù mẫu. Phần dư lô Đợt 1 của bữa sáng dồn vào mẻ, không để lại cho Đợt 2.
- Mẫu đã cắt của bữa sáng không tính vào phần bù mẫu của Đợt 2, và không được trả lại bằng tồn kho khi Đợt 2 về.
- Các bữa khác giữ nguyên quy trình hai đợt. Ngày không đồ tươi (`ROUND1_NO_FRESH`) giữ nguyên.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Bếp nấu bữa sáng trước khi Đợt 2 về (Priority: P1)

1. **Given** trường có bữa sáng 07:00, mốc nhận Đợt 1 là 06:00 và Đợt 2 là 09:00, **When** kho nhận đủ mọi đơn Đợt 1 và mẻ Đợt 1 được lập, **Then** mẻ bữa sáng chuyển chính thức ngay; mẻ bữa trưa vẫn chờ Đợt 2.
2. **Given** còn một đơn Đợt 1 chưa nhận, **Then** mẻ bữa sáng chưa chính thức.

### User Story 2 - Mẫu lưu bữa sáng lấy ở Đợt 1 (Priority: P1)

1. **Given** trường nấu chung, **When** lập mẻ Đợt 1 cho bữa sáng, **Then** mẫu cắt ngay trong mẻ và Đợt 2 không đặt hay bù mẫu cho bữa sáng.

## Requirements _(mandatory)_

- **FR-001**: Khi Đợt 1 sẵn sàng và mọi đơn Đợt 1 đã nhận đủ, mẻ Đợt 1 của bữa sáng chuyển chính thức. Điều kiện là cả bữa đó đều ở trạng thái đã duyệt Đợt 1. Bước này chạy trước khi xét chuyển chính thức cả ngày.
- **FR-002**: Lập mẻ Đợt 1 cho bữa sáng như sau:
  - cắt mẫu trong mẻ (`CUT`) ở mọi chế độ nấu;
  - đảm bảo lượng tối thiểu cho mẫu;
  - dồn phần dư lô vào mẻ, không tạo phần dư chờ Đợt 2.
- **FR-003**: Phần bù mẫu Đợt 2 bỏ mẫu đã cắt của bữa sáng, kể cả gia vị dùng chung. Việc trả mẫu bằng tồn kho khi Đợt 2 về cũng bỏ bữa sáng.

## Success Criteria _(mandatory)_

- **SC-001**: `tests/batch1-mid-meal.test.ts` qua.
- **SC-002**: `tsc`, ESLint, Prettier sạch; `npm run test:unit` không giảm số test qua.
