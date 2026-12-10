# Feature Specification: Bật/tắt blockchain theo từng trường (BC-08, đợt A)

**Feature Branch**: `feat/school-blockchain-policy`

**Created**: 2026-12-10

**Status**: Đợt A: lịch sử chính sách theo trường, API cho Quản trị trường và BGH, cổng chặn tạo bằng chứng mới, kiểm chứng tách khỏi công tắc ghi

**Input**: Lộ trình blockchain BC-08 "Blockchain ON/OFF theo trường". Phân tích Phase A ở `docs/BLOCKCHAIN_TRUY_XUAT_NGUOC_VA_BC07_PHAN_TICH.doc` (Phần C và Phần D, nhóm 3).

## Bối cảnh

Hiện chỉ có một công tắc toàn hệ thống là biến môi trường `BLOCKCHAIN_ENABLED`. Công tắc này gộp ba việc làm một:

- tạo bằng chứng mới;
- gửi bằng chứng lên chuỗi;
- kiểm chứng.

Khi nó tắt, mọi bằng chứng cũ đã `CONFIRMED` đều thành "không kiểm chứng được". Chưa có công tắc theo từng trường, và chưa có lịch sử nào cho biết trường đã bật hay tắt vào giai đoạn nào.

## Clarifications

Các câu D10–D22 chưa được trả lời từng câu. Ngày 10/12/2026 chủ dự án yêu cầu làm tiếp theo cột "Đề xuất". Câu hỏi "ai bật/tắt" (phương án A/B/C) chưa được trả lời, nên dùng phương án A (đề xuất D2, D21). Nhóm có thể đổi các quyết định sau:

- **Ai đổi:** Quản trị trường, quyền mới `school_blockchain_policy.manage`. BGH và Quản trị trường xem được, quyền `school_blockchain_policy.view`. Không tạo vai trò mới.
- **Công tắc hệ thống (D22):** giữ nguyên ý nghĩa "hạ tầng ghi sẵn sàng", không có API.
  - Hệ thống tắt thì không trường nào ghi.
  - Hệ thống bật mà trường chưa đổi lần nào thì trường đó mặc định ghi.
- **Hiệu lực (D10, D11):**
  - Lần đổi luôn có hiệu lực từ Thứ Hai tuần sau, giờ Việt Nam. Không chọn được ngày trong quá khứ hay trong tuần hiện tại.
  - Mỗi tuần tối đa một lần đổi còn hiệu lực.
  - Huỷ được lịch chưa tới ngày hiệu lực.
  - Mỗi lúc chỉ có một lịch chờ. Đang có lịch chờ thì không đặt thêm lịch: đặt cùng chiều bị từ chối (409); đặt ngược chiều cũng bị từ chối (400) vì chỉ cần huỷ lịch chờ là trạng thái được giữ nguyên. Màn hình chỉ cho "Huỷ lịch" khi đang có lịch chờ.
- **Đơn vị gắn chính sách (D12, D13, D18):** theo ngày nghiệp vụ của từng khâu, và theo trường sở hữu dữ liệu.
  - Phiếu giao, khai báo của NCC và kiểm nhận: theo ngày giao dự kiến của trường nhận hàng. Không theo lúc NCC bấm.
  - Mẻ nấu: theo ngày phục vụ (`service_date`). Mẫu lưu: theo ngày của mẻ nấu.
  - Phát suất: theo ngày của trường.
  - Đăng ký trường/NCC: ngoài phạm vi trường, chỉ theo công tắc hệ thống.
  - Bằng chứng ghi kèm `policy_id`, là lần đổi đã cho phép tạo nó. `policy_id` rỗng nghĩa là trường chưa đổi lần nào (mặc định ghi).
- **Quy trình đang chạy (D14, D15):** bản ghi đã niêm phong thì các phiên bản tiếp nối vẫn được ghi kể cả khi trường đã tắt (phương án A), để không báo sai lệch oan. Gồm:
  - điều chỉnh BC-04;
  - khai báo lại của NCC;
  - tiêu huỷ mẫu;
  - đợt phát suất sau trong ngày đã có bằng chứng.
- Bằng chứng đã `PREPARED`, `SUBMITTED` hoặc `FAILED` vẫn được worker gửi tiếp. Worker không đọc chính sách của trường.
- **Sự cố ATTP (D19):** trường còn sự cố chưa ở trạng thái `CLOSED` hoặc `CANCELLED_BY_SCHOOL` thì không được tắt. Vẫn được bật.
- **Kiểm chứng (D3):** chỉ cần có hợp đồng để đọc, không còn phụ thuộc `BLOCKCHAIN_ENABLED`. Riêng gửi lại thủ công (`anchor`) vẫn cần hệ thống bật.
- **Dữ liệu trước BC-08 (D20):** không gán bật hay tắt, không tạo lịch sử giả. Lần đổi đầu tiên là mốc bắt đầu.

## User Scenarios

1. **Quản trị trường tắt từ tuần sau.** Hôm nay là thứ Năm 10/12; tắt thì có hiệu lực từ thứ Hai 14/12. Tuần này vẫn ghi bằng chứng. Nhật ký thao tác có dòng "Đặt lịch tắt blockchain từ 14/12/2026" kèm lý do.
2. **NCC khai báo sớm.** NCC bấm khai báo ngày 11/12 cho chuyến giao ngày 15/12. Chuyến này thuộc tuần tắt nên không có bằng chứng.
3. **Đổi ý trước khi có hiệu lực.** Quản trị trường huỷ lịch tắt. Nhật ký có dòng "Huỷ lịch …". Lịch sử vẫn còn lần đổi, ghi là đã huỷ.
4. **Đang có sự cố.** Trường còn một sự cố chưa đóng: yêu cầu tắt bị từ chối (409) kèm lý do, yêu cầu bật vẫn được nhận.
5. **BGH xem.** BGH thấy trạng thái hiện hành, lịch chờ và lịch sử. BGH không đặt hay huỷ lịch được (403).

## Functional Requirements

- **FR-001:** Bảng `school_blockchain_policies`.
  - Cột: `school_id`, `blockchain_enabled`, `effective_from`, `reason`, `requested_by_user_id`, `requested_at`, `cancelled_by_user_id`, `cancelled_at`.
  - CHECK:
    - `effective_from` là Thứ Hai;
    - lý do từ 10 ký tự;
    - người huỷ và giờ huỷ cùng có hoặc cùng không.
  - Unique `(school_id, effective_from)` cho các dòng chưa huỷ.
  - Trigger chặn DELETE, chặn sửa nội dung, chỉ cho huỷ một dòng chưa huỷ.
- **FR-002:** Cột `blockchain_proofs.policy_id`, khoá ngoại tới bảng trên.
- **FR-003:** Chính sách của một ngày nghiệp vụ là lần đổi chưa huỷ mới nhất có `effective_from <= ngày`. Không có lần đổi nào thì mặc định ghi.
- **FR-004:** Các hàm tạo bằng chứng mới hỏi chính sách trong cùng giao dịch nghiệp vụ. Chính sách là tắt thì không tạo bằng chứng (trả `null`), và nghiệp vụ vẫn chạy bình thường. Áp cho: kiểm nhận, khai báo giao hàng, mẻ nấu, lưu mẫu, phát suất đầu tiên của ngày.
- **FR-005:** API dưới `/api/school-blockchain-policy`, đều gửi `Cache-Control: private, no-store`:
  - `GET /me`: xem; cần quyền view hoặc manage.
  - `POST /me/changes` với `{ enabled, reason }`: cần quyền manage.
  - `DELETE /me/changes/:id`: cần quyền manage.
- **FR-006:** Mỗi lần đặt lịch và huỷ lịch ghi một dòng nhật ký thao tác, `entity_type = BLOCKCHAIN_POLICY`, trong cùng giao dịch.
- **FR-007:** Kiểm chứng (`verify`, chuỗi truy xuất, truy xuất ngược, tra cứu) chỉ chặn khi không có hợp đồng để đọc. `anchor` vẫn chặn khi hệ thống tắt.

## Ngoài phạm vi (đợt B)

- Phân loại khâu thiếu bằng chứng trên chuỗi truy xuất:
  - "không ghi theo chính sách" (`NOT_ANCHORED` kèm lý do);
  - "thiếu bất thường" (`MISSING_PROOF`);
  - "chưa xác định" (trước BC-08).
- Chuỗi có khâu tắt luôn là `PARTIALLY_VERIFIED`.
- Màn FE cho Quản trị trường; hiển thị trên truy xuất của BGH và phụ huynh.
