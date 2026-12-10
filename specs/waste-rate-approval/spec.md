# Duyệt tỷ lệ hao hụt và bỏ bước NCC xác nhận lưu mẫu

Nguồn: `.task_specs/TASK-30-waste-rate-approval-and-supplier-step3-removal.md` (FoodPrint root).

## A. Tỷ lệ hao hụt cần BGH duyệt

- FR-001: Bếp (`ingredient_waste_rate.manage`) không sửa trực tiếp; gửi một đề xuất gồm nhiều nguyên liệu kèm lý do. Mỗi trường tối đa một đề xuất `PENDING`. Bếp huỷ được đề xuất đang chờ.
- FR-002: BGH (`ingredient_waste_rate.approve`) duyệt hoặc từ chối cả đề xuất; từ chối bắt buộc ghi lý do.
- FR-003: Khoá theo nguyên liệu: có ngày D >= hôm nay đã có đơn hoặc mẻ dùng nguyên liệu mà mọi bữa có thực đơn của D chưa `ALLOCATED` trở lên.
- FR-004: Duyệt khi không khoá thì áp dụng ngay; khi khoá thì dòng ở `WAITING`, áp dụng khi mở khoá (job 5 phút, lúc tạo đơn Đợt 1, lúc duyệt). Chưa duyệt thì dùng số cũ.
- FR-005: Duyệt đề xuất mới hơn làm dòng `WAITING` cũ cùng nguyên liệu thành `SUPERSEDED`; nguyên liệu ngừng dùng cũng `SUPERSEDED`.
- FR-006: Lịch sử ai gửi, ai duyệt, lúc nào, cũ → mới; mỗi lần áp dụng ghi nhật ký `CONFIGURATION_CHANGE`.
- FR-007: Bỏ `PATCH /ingredient-entries/:id/waste-rate`. `GET /ingredient-entries/waste-rates` trả thêm `locked`, `lockedUntilDay`, `pendingRate`, `approvedWaitingRate`.

## B. Bỏ bước 3 của NCC

- FR-010: Khi mọi món của chuyến đã có mẻ, hệ thống tự cộng phần lấy thêm cho lưu mẫu vào lô/dòng giao/dòng đơn (một lần, nhờ `topUpConfirmedAt`) và chuyển chuyến sang `READY_TO_DISPATCH`. Chuyến cũ đang `TOP_UP_PENDING` cũng được chuyển.
- FR-011: Bỏ `POST /supplier-orders/:id/top-up` và `POST /supply-rounds/:id/dishes/:dishId/approve`.
- FR-012: Chi tiết chuyến có `sampleNotice` (M1–M5) và `dispatchItems`. Không nêu tên NCC khác.
- FR-013: Email cho NCC gửi khi chuyến sẵn sàng giao, phân biệt có / không có phần lưu mẫu.
