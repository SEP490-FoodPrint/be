# Feature Specification: Truy xuôi lô nguyên liệu → lớp bị ảnh hưởng

**Feature Branch**: `feat/lot-forward-trace`

**Created**: 2026-11-29

**Status**: Draft — chờ nhóm duyệt

**Input**: Phân tích BA "truy xuất có nên theo mô hình graph": giữ PostgreSQL, coi chuỗi truy xuất là đồ thị có hướng ở tầng nghiệp vụ; bổ sung chiều **truy xuôi** (từ lô nguyên liệu hoặc phiếu giao có vấn đề tìm ra mẻ nấu, món, khối, lớp và số suất đã/sắp ăn) cho BGH khi điều tra sự cố ATTP.

## Bối cảnh

Hệ thống đã có chiều **truy ngược** (suất ăn/khối → mẻ → lô → NCC): `specs/meal-traceability`, `specs/traceability-chain-view`, và snapshot truy xuất của hồ sơ sự cố (`specs/food-safety-incident-trace-snapshots`). Chưa có chiều ngược lại. Khi NCC báo thu hồi một lô, kết quả kiểm nghiệm mẫu lưu/lô không đạt (`food_analysis_results`), hay giáo viên phản ánh một món có vấn đề, BGH phải tự lần qua từng mẻ nấu để biết:

- Lô này đã đi vào những món, mẻ nào, ngày nào, bữa nào?
- Những khối, lớp nào đã ăn, khoảng bao nhiêu suất?
- Còn suất nào **chưa phát** để chặn kịp không? Lô còn tồn trong kho hay đang được giữ cho mẻ sau không?
- Mẫu lưu nào cần đem kiểm nghiệm?

Dữ liệu cần thiết đã có đủ, không cần bảng mới:

```
ingredient_lots ─┬─ cooking_batch_lots (cooking_batch_id, dish_id) ─ cooking_batches / dishes
                 │        └─ meal_allocation_materials (lượng lô thực tế theo từng lớp)
                 │        └─ meal_allocation_batches ─ meal_allocations ─ daily_meal_portions ─ classes ─ school_grades
                 ├─ menu_meal_seasoning_lots (gia vị dùng chung cả bữa: menu_day + meal_type)
                 ├─ cooking_batch_round_part_lots (lô của phần bù đợt 2, chưa gộp vào mẻ)
                 └─ supply_round_leftovers (phần dư giữ lại cho đợt 2 — vẫn là cùng lô)
retained_food_samples (cooking_batch_id, dish_id)
```

Lô không bao giờ được biến đổi thành lô mới (phần dư, phần bù vẫn trỏ về cùng `ingredient_lot_id`), nên độ sâu truy xuôi là cố định, không cần truy vấn đệ quy hay CSDL đồ thị.

## Clarifications

### Session 2026-11-29 (mặc định BA đề xuất, chờ nhóm xác nhận)

- **Người dùng**: chỉ nhân sự nhà trường có quyền `traceability.view` (BGH, cán bộ dinh dưỡng, nhân viên bếp) trong trường của mình. Không mở công khai và không mở cho phụ huynh, vì kết quả có thể gây hoang mang trước khi xác minh. GVCN không xem toàn trường; GVCN vẫn báo sự cố theo luồng sẵn có.
- **Điểm bắt đầu**: một lô (theo ID, `lot_code` hoặc quét QR `qr_token`), hoặc cả một phiếu giao (mọi lô của phiếu). Không truy theo NCC + khoảng ngày ở phiên bản này.
- **Phạm vi trường**: chỉ lô do phiếu giao của chính trường nhận (`deliveries.school_id`). Truy xuôi liên trường (một lô NCC giao nhiều trường) thuộc phía ATTP, ngoài phạm vi.
- **Độ chính xác số suất**: ưu tiên `meal_allocation_materials` (lượng lô thực tế từng lớp nhận). Khi không có dòng vật liệu (dữ liệu cũ), lấy `meal_allocation_batches.allocated_portions` của mẻ có dùng lô và gắn cờ "ước tính theo mẻ".
- **Gia vị**: lô gia vị (`menu_meal_seasoning_lots`) ảnh hưởng mọi lớp có suất ăn của bữa đó (`menu_day_id`, `meal_type`). Hiển thị mức "toàn bữa", không chia theo mẻ.
- **Không hành động**: tính năng chỉ đọc. Khóa lô, hủy suất, tạo hồ sơ sự cố đều dùng chức năng sẵn có. Kết quả chỉ cung cấp danh sách `mealAllocationId` để gắn vào hồ sơ sự cố qua `POST /api/food-safety-incidents/:id/allocations` đã có.

## Phạm vi

- Trong phạm vi: API đọc truy xuôi theo lô hoặc phiếu giao; phân loại mức ảnh hưởng (đã phát / chưa phát / dự kiến); tồn kho còn lại của lô; mẫu lưu liên quan; trang nội bộ cho BGH.
- Ngoài phạm vi: migration hay bảng mới; tự khóa lô hoặc hủy suất; gửi thông báo cho phụ huynh/ATTP; truy xuôi liên trường; neo blockchain kết quả truy xuôi; truy theo NCC + khoảng ngày.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Truy xuôi một lô (Priority: P1)

NCC gọi điện báo lô thịt `L-2026-1128-03` có nguy cơ nhiễm khuẩn. BGH tìm lô theo mã (hoặc quét QR trên bao bì) và thấy ngay lô đã vào món nào, mẻ nào, những khối và lớp nào đã ăn, tổng số suất ảnh hưởng.

**Why this priority**: Đây là câu hỏi đầu tiên và khẩn cấp nhất khi có thu hồi hoặc nghi ngộ độc. Hiện BGH không có cách trả lời nhanh.

**Independent Test**: Tạo một lô dùng cho hai mẻ của hai món, phân bổ cho ba lớp thuộc hai khối. Gọi truy xuôi và kiểm tra đúng hai mẻ, ba lớp, số suất khớp dữ liệu phân bổ.

**Acceptance Scenarios**:

1. **Given** lô đã dùng trong mẻ đã phân bổ cho các lớp, **When** BGH truy xuôi lô, **Then** kết quả liệt kê từng ngày và bữa → món → mẻ → khối → lớp, kèm số suất và lượng lô từng lớp đã nhận, cùng tổng số lớp, khối và suất ảnh hưởng.
2. **Given** một mẻ dùng lô và được chia cho nhiều lớp, đồng thời một lớp ăn hai món cùng dùng lô, **When** truy xuôi, **Then** mỗi lớp chỉ được đếm một lần trong tổng số lớp, và số suất của lớp không bị cộng trùng.
3. **Given** lô là gia vị được giữ cho cả bữa, **When** truy xuôi, **Then** mọi lớp có suất ăn của bữa đó xuất hiện với nhãn "toàn bữa".
4. **Given** lô thuộc phiếu giao của trường khác, hoặc không tồn tại, **When** truy xuôi, **Then** trả "không tìm thấy" (không tiết lộ lô có tồn tại ở trường khác).

---

### User Story 2 - Biết chỗ nào còn chặn kịp (Priority: P1)

Cùng tình huống trên, BGH cần biết những suất **chưa phát** và lượng lô **còn tồn hoặc đang được giữ** để dừng lại trước khi học sinh ăn.

**Why this priority**: Giá trị lớn nhất của truy xuôi là ngăn thiệt hại tiếp theo, không chỉ đếm thiệt hại đã xảy ra.

**Independent Test**: Lô có một lớp đã phát, một lớp đã phân bổ nhưng chưa phát, một mẻ ngày mai đang giữ lô. Kết quả phải tách đúng ba nhóm và hiển thị tồn kho.

**Acceptance Scenarios**:

1. **Given** suất ăn ở trạng thái `DISTRIBUTED`/`FINALIZED`, **Then** gắn mức "đã phát", kèm giờ phát.
2. **Given** suất ăn `ALLOCATED` (chưa phát), **Then** gắn mức "chưa phát — có thể chặn".
3. **Given** mẻ nấu chưa hoàn thành, hoặc phần bù đợt 2, phần dư, gia vị đang giữ lô nhưng chưa phân bổ cho lớp, **Then** liệt kê ở nhóm "dự kiến sử dụng" (ngày, bữa, món, lượng giữ).
4. **Given** suất ăn `CANCELLED`, **Then** không tính vào ảnh hưởng.
5. **Given** bất kỳ lô nào, **Then** kết quả có trạng thái lô và lượng còn tồn (`available_quantity`, đơn vị).

---

### User Story 3 - Mẫu lưu cần kiểm nghiệm (Priority: P2)

BGH cần biết mẫu lưu nào tương ứng với các mẻ đã dùng lô, và mẫu đang ở tủ nào, để giao cho cơ quan kiểm nghiệm.

**Why this priority**: Cần cho bước xác minh, nhưng chỉ sau khi đã biết ai bị ảnh hưởng.

**Independent Test**: Mẻ dùng lô có mẫu lưu, và một mẻ khác không có. Kết quả hiện mẫu, vị trí lưu và cảnh báo mẻ thiếu mẫu.

**Acceptance Scenarios**:

1. **Given** mẻ dùng lô có mẫu lưu, **Then** mỗi mẻ/món kèm mẫu lưu (mã, trạng thái, vị trí lưu, hạn giữ).
2. **Given** mẻ đã phát nhưng không có mẫu lưu, **Then** đánh dấu "thiếu mẫu lưu".

---

### User Story 4 - Truy xuôi cả phiếu giao và gắn vào hồ sơ sự cố (Priority: P2)

Khi nghi cả chuyến hàng (ví dụ xe lạnh hỏng), BGH truy xuôi theo phiếu giao để gộp mọi lô của phiếu. Sau đó BGH chọn các lớp đã phát để gắn vào hồ sơ sự cố đang mở.

**Why this priority**: Mở rộng của US1 và nối truy xuôi với luồng sự cố sẵn có.

**Independent Test**: Phiếu giao có hai lô dùng cho các lớp giao nhau. Kết quả gộp lớp không trùng, ghi rõ lớp nhận từ lô nào. Các `mealAllocationId` gắn được vào hồ sơ bằng API sự cố hiện có.

**Acceptance Scenarios**:

1. **Given** phiếu giao của trường có nhiều lô, **When** truy xuôi theo phiếu, **Then** kết quả gộp theo lớp, mỗi lớp liệt kê các lô liên quan; tổng không cộng trùng lớp.
2. **Given** kết quả truy xuôi, **When** BGH chọn lớp và gắn vào hồ sơ sự cố, **Then** dùng các `mealAllocationId` trả về; quy tắc snapshot của hồ sơ chạy như hiện có.

### Edge Cases

- Lô chưa được dùng cho mẻ nào: trả kết quả rỗng phần ảnh hưởng, vẫn có thông tin lô và tồn kho (không phải lỗi).
- Lô vừa nằm trong phần dư đợt 1 vừa được dùng ở đợt 2: tính theo các mẻ thực dùng. Phần dư đã `released_at` không hiện ở nhóm "dự kiến".
- Lớp chưa xếp khối: gom vào nhóm "Chưa xếp khối" (giống `traceability-chain-view`).
- Lượng mẫu lưu (`sample_quantity`) không tính là học sinh ăn.
- Nhân viên trường A dùng `lotCode` trùng với lô trường B: chỉ thấy lô của trường A.
- `lotCode` không duy nhất trong trường (khác phiếu giao): trả danh sách lô khớp để chọn, không gộp ngầm.
- Lô dùng trải nhiều ngày: kết quả sắp xếp theo ngày, bữa tăng dần.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Hệ thống MUST cho người dùng có quyền `traceability.view` tra cứu lô trong trường của mình theo `lotCode` hoặc `qrToken`, trả danh sách lô khớp (mã lô, nguyên liệu, NCC, phiếu giao, ngày nhận, hạn dùng, trạng thái).
- **FR-002**: Hệ thống MUST trả kết quả truy xuôi cho đúng một điểm bắt đầu: một lô (`lotId`) hoặc một phiếu giao (`deliveryId`). Điểm bắt đầu phải thuộc phiếu giao có `school_id` là trường của người dùng (lấy từ `AuthPrincipal`, không nhận `schoolId` từ query với tài khoản trường). Thiếu hoặc thừa tham số trả 400; ngoài phạm vi hoặc không tồn tại trả 404.
- **FR-003**: Kết quả MUST gồm phần **lô**: thông tin lô, NCC, cơ sở nguồn (nếu có), phiếu giao, trạng thái lô, `available_quantity` và đơn vị.
- **FR-004**: Kết quả MUST gồm phần **ảnh hưởng** gom theo ngày, bữa → món → mẻ nấu (mã mẻ, trạng thái, lượng lô dùng) → khối → lớp (tên lớp, số suất của lớp, lượng lô lớp nhận, trạng thái suất ăn, giờ phát), dựa trên `cooking_batch_lots`, `meal_allocation_materials` và `meal_allocation_batches`. Suất ăn `CANCELLED` bị loại.
- **FR-005**: Khi lớp không có dòng `meal_allocation_materials` cho lô, hệ thống MUST lấy số suất theo `meal_allocation_batches` của mẻ và gắn `precision = ESTIMATED_BY_BATCH`; có dòng vật liệu thì `precision = EXACT`.
- **FR-006**: Lô gia vị trong `menu_meal_seasoning_lots` MUST ảnh hưởng tới mọi suất ăn không hủy của bữa (`menu_day_id`, `meal_type`), gắn `scope = WHOLE_MEAL`.
- **FR-007**: Mỗi lớp MUST có mức ảnh hưởng: `SERVED` (`DISTRIBUTED`/`FINALIZED`) hoặc `NOT_SERVED` (`ALLOCATED`).
- **FR-008**: Kết quả MUST có nhóm **dự kiến sử dụng**: lượng lô đang giữ nhưng chưa phân bổ cho lớp nào, gồm mẻ nấu chưa phân bổ, phần bù đợt 2 chưa gộp (`cooking_batch_round_part_lots`), phần dư chưa giải phóng (`supply_round_leftovers.released_at IS NULL`), và gia vị chưa dùng (`menu_meal_seasoning_lots.used_at IS NULL`). Mỗi dòng gồm ngày, bữa, món (nếu có), lượng, đơn vị.
- **FR-009**: Mỗi mẻ/món MUST kèm mẫu lưu liên quan (`retained_food_samples`: mã, trạng thái, vị trí lưu, hạn giữ) hoặc cờ `missingRetainedSample = true` khi mẻ đã có lớp `SERVED` mà không có mẫu.
- **FR-010**: Kết quả MUST có phần **tổng hợp**: số lớp, số khối, tổng suất `SERVED`, tổng suất `NOT_SERVED`, số mẻ, số mẫu lưu, số mẻ thiếu mẫu. Mỗi lớp chỉ đếm một lần, kể cả khi nhận từ nhiều mẻ, món hoặc lô. Số suất của lớp lấy từ `daily_meal_portions.total_portions`.
- **FR-011**: Với điểm bắt đầu là phiếu giao, mỗi lớp MUST liệt kê các lô của phiếu mà lớp đã nhận.
- **FR-012**: Kết quả MUST trả danh sách `mealAllocationId` cho từng lớp để gắn vào hồ sơ sự cố qua API sự cố hiện có; tính năng này không ghi dữ liệu.
- **FR-013**: Kết quả MUST KHÔNG chứa tên hay ID người dùng (người nấu, người phát, người nhận hàng).
- **FR-014**: Trang nội bộ `/school/traceability/forward` (BGH, cán bộ dinh dưỡng) MUST có: ô tìm mã lô hoặc quét QR, chọn phiếu giao; thẻ tổng hợp nổi bật số suất "chưa phát — có thể chặn"; danh sách lớp theo khối có lọc theo mức ảnh hưởng; khu "dự kiến sử dụng" và "mẫu lưu"; hành động chọn lớp để gắn vào hồ sơ sự cố.

### Key Entities

Không có thực thể mới. Tính năng đọc các thực thể sẵn có:

- **IngredientLot**: điểm bắt đầu; tồn kho và trạng thái.
- **Delivery / DeliveryItem**: phạm vi trường; điểm bắt đầu theo phiếu.
- **CookingBatchLot, MealAllocationMaterial, MealAllocationBatch**: các cạnh lô → mẻ → lớp.
- **MenuMealSeasoningLot, CookingBatchRoundPartLot, SupplyRoundLeftover**: lô được giữ hoặc dùng ngoài mẻ thường.
- **MealAllocation, DailyMealPortion, Class, SchoolGrade**: đối tượng bị ảnh hưởng.
- **RetainedFoodSample**: bằng chứng kiểm nghiệm.

## Success Criteria _(mandatory)_

- **SC-001**: Từ mã lô, BGH trả lời được "lớp nào đã ăn, bao nhiêu suất, còn suất nào chưa phát" trong một màn hình, không cần mở màn hình khác.
- **SC-002**: Trên bộ dữ liệu kiểm thử (một lô, nhiều mẻ, nhiều món, nhiều khối, có gia vị, phần bù, phần dư, suất hủy), số lớp và suất trả về khớp 100% với tính tay, không đếm trùng.
- **SC-003**: Người dùng trường A không nhận được bất kỳ dữ liệu nào của lô hay phiếu giao trường B.
- **SC-004**: Truy xuôi một lô dùng trong một tuần học (khoảng 20 mẻ, 40 lớp) phản hồi dưới 2 giây.
- **SC-005**: `npm run validate`, `test:unit` và bộ test DB-backed liên quan pass; không có migration mới.

## Assumptions

- Không thêm quyền mới; dùng `traceability.view` đã cấp cho BGH, cán bộ dinh dưỡng, nhân viên bếp. FE chỉ đưa mục menu cho BGH và cán bộ dinh dưỡng.
- Phần bù đợt 2 sau khi gộp (`merged_at` có giá trị) đã phản ánh trong `cooking_batch_lots`; chỉ phần chưa gộp mới xét riêng ở FR-008.
- Không dùng cache: kết quả phục vụ điều tra, cần dữ liệu mới nhất.
- Định dạng trả về theo dạng cây (ngày/bữa → món → mẻ → khối → lớp) và có thể bổ sung dạng `nodes`/`edges` ở kế hoạch nếu FE cần vẽ sơ đồ; việc này quyết định ở `plan.md`.
