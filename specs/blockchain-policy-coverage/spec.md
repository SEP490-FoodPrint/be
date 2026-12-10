# Feature Specification: Khâu không có bằng chứng trên chuỗi truy xuất (BC-08, đợt B)

**Feature Branch**: `feat/blockchain-policy-coverage`

**Created**: 2026-12-10

**Status**: Đợt B của BC-08. Cần `specs/school-blockchain-policy` (đợt A).

**Input**: Phân tích BC-08, mục C5 "Chuỗi hỗn hợp ON/OFF" trong `docs/BLOCKCHAIN_TRUY_XUAT_NGUOC_VA_BC07_PHAN_TICH.doc`.

## Bối cảnh

`summariseChain` hiện chỉ đếm các khâu đã có dòng bằng chứng. Một khâu đã niêm phong mà không có bằng chứng thì không xuất hiện ở đâu trong kết quả. Hệ quả:

- chuỗi trông như "Toàn bộ khớp";
- người xem không biết khâu đó thiếu vì trường tắt blockchain, vì lỗi, hay vì dữ liệu có từ trước BC-08.

## Clarifications

Các câu D16, D17, D20 lấy theo cột "Đề xuất":

- **Không đổi payload:** tình trạng của nguồn được suy ra lúc đọc, không ghi thêm vào mã băm.
- **Không thêm giá trị enum:** dùng một danh sách `coverage.gaps` có lý do riêng (`POLICY_OFF`, `MISSING`, `UNKNOWN`), không dùng lại `NOT_ANCHORED` (nghĩa cũ là "chưa tới mốc niêm phong").
- **Dữ liệu trước BC-08:** ngày không có lần đổi nào phủ tới thì là `UNKNOWN`. Không gán bật hay tắt.
- **Phụ huynh** thấy câu "không ghi theo chính sách", không thấy lý do của lần đổi. Lý do vốn không nằm trong chuỗi.

## Functional Requirements

- **FR-001:** Một khâu được coi là đã niêm phong khi:
  - phiếu giao: đã nhận hàng (`receivedAt`);
  - mẻ nấu: đã hoàn thành (`completedAt`);
  - mẫu lưu: đã lấy mẫu (`sampledAt`).
- **FR-002:** Khâu đã niêm phong mà không có dòng bằng chứng nào thì được phân loại theo chính sách của trường ở ngày nghiệp vụ, cùng quy tắc với lúc ghi (phiếu giao theo ngày giao dự kiến, mẻ nấu và mẫu lưu theo ngày của bữa ăn):
  - tắt → `POLICY_OFF`;
  - bật → `MISSING`;
  - không có lần đổi nào → `UNKNOWN`.
- **FR-003:** `verification.coverage.gaps` liệt kê `{ kind, recordId, reason, message }` cho mọi API chuỗi: truy xuất BGH, truy xuất công khai, truy xuất theo suất.
- **FR-004:** Kết quả toàn chuỗi:
  - Có khâu thiếu thì chuỗi không bao giờ là `VERIFIED`. Mọi bằng chứng đều khớp thì là `PARTIALLY_VERIFIED`, kèm câu nêu rõ là do chính sách hay do thiếu.
  - Khâu thiếu không che sai lệch: có sai lệch thì vẫn là `INTEGRITY_VIOLATION`.
  - Chuỗi không có bằng chứng nào và mọi khâu đều `POLICY_OFF` thì là `UNVERIFIABLE`, với câu "Trường không ghi blockchain cho bữa ăn này theo chính sách của trường".

## Ngoài phạm vi

- Truy xuất ngược (`trace`) chưa liệt kê khâu thiếu.
- Phát suất không được tính là khâu thiếu, vì chưa có mốc niêm phong rõ trong `steps`.
