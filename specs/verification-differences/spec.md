# Feature Specification: Nêu rõ dữ liệu đã thay đổi khi bằng chứng không khớp, và kiểm chứng khi mở trang truy xuất

**Feature Branch**: `feat/verification-differences`

**Created**: 2026-12-09

**Status**: Đã chốt (09/12/2026)

**Input**: Chủ dự án xem trang truy xuất của phụ huynh và màn bằng chứng của Ban Giám hiệu (BGH). Hai vấn đề được nêu:

1. Các chặng đều hiện "Chưa kiểm chứng". Phụ huynh không biết phải bấm nút Kiểm chứng; trang phải tự kiểm chứng.
2. Popup bằng chứng chỉ nói "Dữ liệu đã bị sửa sau khi niêm phong: danh sách hàng" kèm mã băm, không cho biết đổi gì.

## Bối cảnh

- `specs/blockchain-verification` đã có `changedFields`: tên các khoá cấp cao nhất của payload bị lệch, ví dụ `items`. Không biết mặt hàng nào, trường nào, từ giá trị nào sang giá trị nào.
- `publicVerification` bỏ hẳn `changedFields` khỏi phản hồi công khai, nên trang phụ huynh không có gì để nói.
- BC-05 Q2 từng chốt "chỉ kiểm chứng khi bấm" vì mỗi lượt kiểm chứng gọi RPC và ghi kết quả vào DB. Quyết định này được đảo: trang tự kiểm chứng khi mở. Phần giao diện thuộc FE; phía BE cần giới hạn chi phí của lượt kiểm chứng trên API công khai.

## Quyết định đã chốt (09/12/2026)

- **Phụ huynh** (trang không đăng nhập) chỉ thấy **phần nào bị sửa**, ví dụ "Số lượng giao của Gạo tẻ", **không thấy giá trị**. Lý do: trang công khai không hiện khối lượng (BC-05 Q4), và điều chỉnh BC-04 chỉ công khai dấu "Đã điều chỉnh".
- **BGH** (API nội bộ) thấy đủ giá trị lúc niêm phong và hiện tại, ví dụ "15 kg → 16 kg".

## Yêu cầu

- **FR-001**: Khi kết quả kiểm chứng dữ liệu của một bằng chứng là `MISMATCH`, `DataVerification` có thêm `differences`. Đây là danh sách thay đổi, mỗi mục gồm:
  - `subject`: mục bị đổi, bằng chữ, ví dụ "Gạo tẻ · lô LO-GAOTE-01"; `null` khi ở cấp bản ghi;
  - `field`: khoá payload, `null` khi cả mục được thêm hoặc bị xoá;
  - `label`: tên tiếng Việt của trường;
  - `change`: `CHANGED`, `ADDED` hoặc `REMOVED`;
  - `before`, `after`: chữ hiển thị.

  Các kết quả khác không có khoá này.

- **FR-002**: So sánh bản chụp đã niêm phong (`snapshot`) với payload dựng lại từ dữ liệu hiện tại:
  - phần tử trong mảng được ghép theo khoá định danh (mặt hàng, lô, món, lớp, vai trò duyệt), không theo vị trí;
  - khoá định dạng `v` và `type` không bao giờ được tính là thay đổi.
- **FR-003**: Giá trị lúc niêm phong chỉ được đưa ra khi mã băm của `snapshot` vẫn khớp mã trên blockchain. Nếu không khớp, nghĩa là bản lưu cũng đã bị sửa: `differences` là `null` và không đoán giá trị gốc.
- **FR-004**: Cách hiển thị giá trị:
  - số lượng bỏ số 0 thừa, dùng dấu phẩy thập phân, kèm đơn vị của chính mục đó;
  - ngày theo dạng dd/mm/yyyy;
  - giờ theo giờ Việt Nam (UTC+7);
  - người, nguyên liệu, món, lớp, lô hiện bằng tên;
  - mã băm, mã bằng chứng và các id tham chiếu khác không hiện giá trị (`before` và `after` là `null`).

  Tra tên lỗi thì vẫn trả danh sách thay đổi, chỉ thiếu tên.

- **FR-005**: Tối đa 30 thay đổi; còn nhiều hơn thì `differencesTruncated: true`.
- **FR-006**: `publicVerification`, dùng cho mọi phản hồi công khai, giữ `differences` nhưng bỏ `before`, `after` và `field`, và gộp các dòng trùng mục và nhãn. `null` vẫn là `null`.
- **FR-007**: `GET /api/meal-traceability/grade?verify=true` dùng chung một lượt kiểm chứng của cùng trường, khối, ngày, bữa trong 60 giây (Redis, `cache.getOrSet`):
  - khoá cache gồm `schoolId` lấy từ dữ liệu và mọi tham số truy vấn;
  - Redis không sẵn sàng thì kiểm chứng trực tiếp như cũ;
  - không đổi hành vi khi `verify` vắng hoặc `false`.

## Ngoài phạm vi

- Không migration, không đổi DB và không đổi cách tính mã băm.
- API nội bộ (`POST /api/blockchain-proofs/:kind/versions/:id/verify`, chuỗi nội bộ, truy xuất ngược) không thêm cache: số người dùng ít và cần kết quả mới nhất.
- Giao diện (tự kiểm chứng khi mở, popup dễ hiểu) làm ở repo `fe`.

## Tiêu chí nghiệm thu

- Kiểm nhận có số lượng gạo bị sửa từ 15 kg thành 16 kg:
  - BGH thấy "Gạo tẻ · Số lượng giao: 15 kg → 16 kg";
  - trang công khai thấy "Gạo tẻ · Số lượng giao" và không có số.
- Khi `snapshot` cũng bị sửa, không hiện giá trị lúc niêm phong.
- Gọi lại `verify=true` trong 60 giây không gọi blockchain lần nữa. Đo local: lần đầu khoảng 0,95 giây, các lần sau khoảng 0,035 giây.
