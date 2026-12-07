# Spec: Mẻ nấu nói ra các lô đã dùng

BC-05 đợt 2, mục 1 và 3.

> **Yêu cầu này là suy luận, chưa được xác nhận.** `docs/BC_05_PHASE_A_PLAN.md` do tôi viết, suy ra từ `docs/BC_01_AUDIT_REPORT.md` — chính audit đó ghi định nghĩa BC-02 đến BC-08 không có trong ba repo. Mục Q4 của plan ("công khai quan hệ mẻ ↔ lô, không kèm khối lượng") đã được người phụ trách đồng ý; phần còn lại vẫn là suy luận.

## Vấn đề

Phản hồi của `GET /api/meal-traceability/grade` có hai nhánh nói về nguyên liệu, và không chỗ nào nối chúng:

- `dishes[].suppliers[].deliveries[].lots[]` — nhà cung cấp nào đã giao lô nào.
- `dishes[].batches[]` — mẻ nấu nào, mẫu lưu nào.

Người đọc thấy một mẻ nấu đã nấu món đó, và thấy một danh sách lô đã về trường, nhưng **không truy được mẻ đó dùng lô nào của ai**. Với trang dành cho phụ huynh thì đó đúng là câu họ muốn hỏi: bữa con tôi ăn hôm nay nấu từ nguyên liệu của ai.

## Yêu cầu

**P1.** Mỗi mẻ nấu liệt kê các lô đã dùng **cho món đang xem**. Lô của món khác trong cùng mẻ không được lẫn vào.

**P2.** Mỗi lô trong danh sách đó đọc được mà không cần tự nối sang `suppliers[]`: nó mang mã lô, tên nguyên liệu, số phiếu giao và tên nhà cung cấp.

**P3.** Một lô ghi nhiều dòng (thêm nguyên liệu nhiều lần trong cùng mẻ) chỉ hiện một lần.

**P4.** **Không mang khối lượng.** Trang này để truy nguồn gốc; định lượng từng lô cho từng mẻ là số liệu vận hành. Theo Q4 của plan BC-05.

## Thiết kế

`GradeBatchLotDto` mới, `lots: GradeBatchLotDto[]` trên `GradeBatchDto`.

**Không truy vấn thêm.** Quan hệ `cookingBatchLots → IngredientLot → DeliveryItem → Delivery` đã nằm trong `cookingBatchTraceInclude`, cùng chỗ mà `attachCookingBatchLots` dùng để dựng cây nhà cung cấp. Hàm mới `batchLotsOf(cb, dishId)` chỉ đọc lại dữ liệu đã có trong record.

Một chỗ dựng duy nhất (`buildDishTraceDto`), và cả hai đường — đã phân bổ suất (`gradeDishesOf`) và trước phân bổ (`buildProgressiveDishes`) — đều đi qua nó.

## Vì sao đặt `deliveryNo` và `supplierName` ngay trong lô

Có thể để trống hai trường này và yêu cầu giao diện tự nối theo `ingredientLotId` sang `suppliers[].deliveries[].lots[]`. Không làm vậy vì nếu phiếu giao của một lô không nằm trong cây nhà cung cấp của món (ví dụ cây bị cắt, hoặc lô về qua một đường khác), phép nối trả về rỗng và giao diện **im lặng** không hiện gì. Mang theo hai trường thì lô vẫn nói được nguồn gốc của nó.

## Không thay đổi

- Cây `suppliers[]` giữ nguyên; đây là thêm một hướng đọc, không thay hướng cũ.
- Không migration, không đổi schema.
- Route vẫn công khai và vẫn chỉ đọc.

## Hạn chế

Chưa kiểm trên trình duyệt với dữ liệu thật: không có backend nội bộ. Bằng chứng là test đơn vị với fixture, không phải một lượt xem thật.
