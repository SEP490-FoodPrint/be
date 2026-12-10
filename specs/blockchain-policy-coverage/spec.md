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
- **Dữ liệu trước BC-08:** ngày không có lần đổi nào phủ tới, và trước thứ Hai 14/12/2026, thì là `UNKNOWN`. Không gán bật hay tắt.
- **Sửa sau kiểm thử (2026-12-10):** từ thứ Hai 14/12/2026 — thứ Hai đầu tiên một lần đổi có thể có hiệu lực — ngày không có lần đổi nào phủ tới được coi là đang bật (mặc định ghi, như lúc ghi). Nếu không, trường chưa từng đổi chính sách sẽ thấy "chưa xác định" mãi mãi cho mọi khâu thiếu, không bao giờ thấy "thiếu bằng chứng".
- **Sửa sau kiểm thử (2026-12-10):** liên kết của một bằng chứng tới khâu nguồn không được ghi vì trường tắt (ví dụ mẻ nấu tuần bật dùng lô nhận ở tuần tắt) trước đây đọc là "Bản ghi được tạo trước khi có liên kết bằng chứng" và kéo câu tổng kết về "phần còn lại chưa kiểm chứng được". Nay có kết quả riêng `SOURCE_POLICY_OFF`.
- **Phụ huynh** thấy câu "không ghi theo chính sách", không thấy lý do của lần đổi. Lý do vốn không nằm trong chuỗi.

## Functional Requirements

- **FR-001:** Một khâu được coi là đã niêm phong khi:
  - phiếu giao: đã nhận hàng (`receivedAt`);
  - mẻ nấu: đã hoàn thành (`completedAt`);
  - mẫu lưu: đã lấy mẫu (`sampledAt`).
- **FR-002:** Khâu đã niêm phong mà không có dòng bằng chứng nào thì được phân loại theo chính sách của trường ở ngày nghiệp vụ, cùng quy tắc với lúc ghi (phiếu giao theo ngày giao dự kiến, mẻ nấu và mẫu lưu theo ngày của bữa ăn):
  - tắt → `POLICY_OFF`;
  - bật → `MISSING`;
  - không có lần đổi nào: từ 14/12/2026 → `MISSING` (mặc định bật); trước đó → `UNKNOWN`.
- **FR-003:** `verification.coverage.gaps` liệt kê `{ kind, recordId, reason, message }` cho mọi API chuỗi: truy xuất BGH, truy xuất công khai, truy xuất theo suất.
- **FR-004:** Kết quả toàn chuỗi:
  - Có khâu thiếu thì chuỗi không bao giờ là `VERIFIED`. Mọi bằng chứng đều khớp thì là `PARTIALLY_VERIFIED`, kèm câu nêu rõ là do chính sách hay do thiếu.
  - Khâu thiếu không che sai lệch: có sai lệch thì vẫn là `INTEGRITY_VIOLATION`.
  - Chuỗi không có bằng chứng nào và mọi khâu đều `POLICY_OFF` thì là `UNVERIFIABLE`, với câu "Trường không ghi blockchain cho bữa ăn này theo chính sách của trường".

- **FR-005:** Liên kết không ghim hash nguồn, không có dòng bằng chứng nguồn, và nguồn là một khâu `POLICY_OFF` của cùng chuỗi thì có `result = SOURCE_POLICY_OFF`, câu "Công đoạn nguồn không ghi blockchain theo chính sách của trường".
  - Không phải sai lệch, và không tính là "chưa liên kết" hay "chưa kiểm được": đếm riêng ở `linkIntegrity.policyOff`, không chặn câu tổng kết nêu chính sách. Khâu nguồn đã là một gap nên chuỗi vẫn không thể `VERIFIED`.
  - Liên kết đã ghim hash mà nguồn biến mất vẫn là `SOURCE_MISSING`.

## Ngoài phạm vi

- Truy xuất ngược (`trace`) chưa liệt kê khâu thiếu.
- Phát suất không được tính là khâu thiếu, vì chưa có mốc niêm phong rõ trong `steps`.
