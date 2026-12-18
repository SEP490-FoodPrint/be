# Spec: Mốc "bước 3 chưa bắt đầu" cho điều chỉnh khai báo và kiểm nhận (BC-04)

## Bối cảnh

Commit 3c0ef83 (11/12/2026) chốt 4 luồng điều chỉnh, hạn 2 ngày. Ngày 18/12/2026 nhóm chốt lại điều kiện của hai luồng đầu theo mốc "bước 3 chưa bắt đầu":

- B1 khai báo giao hàng (NCC): trước đây chỉ sửa được khi xe chưa tới trường (`IN_TRANSIT`, `arrivedAt = null`) và sửa được cả số lượng lô.
- B2 kiểm nhận: trước đây Không đạt -> Đạt bị chặn khi phiếu đã có chuyến giao thay thế hoặc đơn đặt có chuyến giao khác đang hoạt động.

"Bước 3 chưa bắt đầu" nghĩa là: không lô nào của chuyến giao đã vào mẻ nấu, và không lô dùng được nào đã bị trừ kho (tồn khả dụng còn bằng số lượng nhận). Lô bị chặn (`BLOCKED`, phiếu Không đạt) có tồn 0 theo thiết kế nên không tính là đã trừ kho.

## Yêu cầu

- FR-001: NCC gửi và duyệt điều chỉnh khai báo khi chuyến ở `IN_TRANSIT`, `ARRIVED`, `PENDING_APPROVAL`, `APPROVED`, `RECEIVED` hoặc `REJECTED` và bước 3 chưa bắt đầu. Chuyến chưa khai báo hoặc đã hủy bị từ chối (409).
- FR-002: Khi bước 3 đã bắt đầu, gửi hoặc duyệt điều chỉnh khai báo bị từ chối (409, "đã đưa vào mẻ nấu").
- FR-003: Điều chỉnh khai báo không còn nhận số lượng lô (`receivedQuantity`). Request có trường này bị validation từ chối (400). Sai số lượng đi luồng từ chối nguyên liệu ở kiểm nhận.
- FR-004: Yêu cầu khai báo đang chờ duyệt có thay đổi số lượng (gửi trước bản này) bị từ chối khi duyệt (409); người duyệt từ chối yêu cầu đó.
- FR-005: Kiểm nhận Không đạt -> Đạt được gửi và duyệt bất kể bước 3 hay chuyến giao thay thế.
- FR-006: Kiểm nhận Đạt -> Không đạt chỉ khi bước 3 chưa bắt đầu (giữ như cũ).
- FR-007: Các điều kiện chung giữ nguyên: hạn 2 ngày kể từ lúc niêm phong, một yêu cầu chờ duyệt mỗi bản ghi, bằng chứng hiện tại phải đã ghi lên blockchain.

## Ngoài phạm vi

- Mẻ nấu, lưu mẫu, phân bổ: không đổi.
- Màn NCC (`fe/src/pages/SUPPLIER/SupplierDeliveries`): nút "Điều chỉnh khai báo" và ô số lượng thuộc phần NCC của nhóm, sửa ở PR FE riêng.
- Không tự hủy chuyến giao thay thế khi phiếu gốc đổi sang Đạt.

## Tiêu chí chấp nhận

- SC-001: Test `record-correction`: NCC sửa khai báo được sau khi trường đã kiểm nhận; bị chặn khi lô đã vào mẻ nấu, khi lô đã trừ kho, khi chuyến đã hủy.
- SC-002: Test `record-correction`: phiếu Không đạt đổi sang Đạt được BGH duyệt, lô về `AVAILABLE` với đủ tồn.
