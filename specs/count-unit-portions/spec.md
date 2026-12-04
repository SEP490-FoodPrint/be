# Spec: Mốc chuẩn món và lưu mẫu theo đơn vị đếm

Nguồn yêu cầu đã chốt: `.task_specs/TASK-18-count-units-samples-portions.md` và plan đi kèm ở repo gốc (User duyệt ngày 2026-12-04).

## Bối cảnh

Mốc chuẩn món (`dishes.standard_unit`), kế hoạch mẫu ở bếp (`cooking_batch_dishes.sample_unit`) và API lưu mẫu đang khóa cứng `g`/`ml`. Món kiểu "1 hộp sữa", "1 cái bánh" phải quy đổi gượng hoặc làm tròn để lách ràng buộc. Đây là tiền đề cho bữa ăn do trường cấu hình (TASK-19).

## Yêu cầu chức năng

- **FR-001**: Mốc chuẩn món nhận mọi đơn vị đang hoạt động trong `measurement_units` (khối lượng, thể tích, đếm), so khớp qua `measurement_unit_aliases`. Bỏ CHECK `dishes.standard_unit IN ('g','ml')`, chỉ yêu cầu không rỗng.
- **FR-002**: Tỉ lệ khối `portion_quantity / standard_quantity` áp dụng cho mọi dòng nguyên liệu, kể cả đơn vị đếm. Tổng đơn vị đếm được làm tròn lên ở bước đặt hàng/chế biến (logic có sẵn). Dữ liệu đã chốt (đơn đã đặt, phân bổ đã xác nhận, mẻ đã lập) giữ nguyên.
- **FR-003**: Dòng nguyên liệu đơn vị đếm cho phép số lẻ, tối đa 3 chữ số thập phân.
- **FR-004**: Mốc chuẩn là đơn vị đếm thì mốc phải bằng tổng các dòng cùng đơn vị; không có dòng cùng đơn vị thì chỉ cần lớn hơn 0. Mốc g/ml giữ luật cũ.
- **FR-005**: `school_sample_policies` thêm `sample_count_units numeric(14,3) NOT NULL DEFAULT 1 CHECK (> 0)`. Nhỏ hơn 1 chỉ cảnh báo.
- **FR-006**: Kế hoạch mẫu với mốc đếm dùng tỉ lệ M/S, không làm tròn. Mốc g/ml giữ cách làm tròn hiện tại. Nới CHECK `cooking_batch_dishes.sample_unit`.
- **FR-007**: API lưu mẫu nhận đơn vị trong danh mục. g/ml kiểm tra tối thiểu 100 g / 150 ml (QĐ 1246/QĐ-BYT); đơn vị đếm kiểm tra không nhỏ hơn `sample_count_units` của trường (chưa cấu hình thì 1).
- **FR-008**: Phân bổ giữ cách tính suất hiện tại; khối lượng quy kg chỉ cộng dòng khối lượng, không cộng đơn vị đếm; trả `standardUnit` để FE hiển thị.
- **FR-009**: Payload niêm phong blockchain không đổi định dạng; bằng chứng cũ vẫn kiểm tra được.

## Tiêu chí nghiệm thu

- Tạo được món mốc "1 hộp" / "1 cái" và đưa vào thực đơn; món g/ml cũ không đổi hành vi.
- Lưu mẫu nhận đơn vị đếm; g/ml vẫn kiểm tra mức tối thiểu QĐ 1246.
- Bằng chứng blockchain cũ vẫn xem và kiểm tra được.
- Có unit test cho `sampleAmountFor` theo nhóm đơn vị, `standardQuantityIssue` với mốc đếm, validation lưu mẫu, solver phân bổ với món đếm.

Đặc tả đầy đủ, không còn điểm chưa làm rõ.
