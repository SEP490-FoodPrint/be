# Feature Specification: NCC sửa chuyến Đợt 1 theo tuần, suất riêng dị ứng và các sửa lỗi tìm thấy khi chạy E2E luồng nhập tự động

**Feature Branch**: `feat/weekly-delivery-day-edit`

**Created**: 2026-12-08

**Status**: Approved (User duyệt 08/12/2026)

**Input**: Ở chế độ đặt Đợt 1 theo tuần (`specs/weekly-batch1-order`), NCC chọn cơ sở cung ứng cho từng nguyên liệu, biển số, tài xế, SĐT **một lần** khi tiếp nhận tuần; hệ thống tạo sẵn chuyến giao và lô (BLOCKED) cho từng ngày, rồi đầu ngày giao tự chuyển chuyến sang "Đang giao" và niêm phong bản khai báo (`DELIVERY_DECLARED`). Thực tế NCC có thể đổi nguồn hoặc xe giữa tuần, nhưng hiện không sửa được.

## Clarifications

### Session 2026-12-08

- Chỉ áp dụng cho chuyến Đợt 1 thuộc yêu cầu tuần (`supply_requests.week_id IS NOT NULL`). Chuyến theo ngày và Đợt 2 NCC tự khai báo mỗi ngày nên không cần.
- NCC sửa được tới khi trường bấm "Xác nhận xe đến" (`arrived_at IS NULL`, trạng thái `PREPARING` hoặc `IN_TRANSIT`).
- Sửa sau khi đã niêm phong khai báo thì ghi **bản khai báo lại** (phiên bản kế tiếp, trỏ về bản trước); bản cũ giữ nguyên để truy vết.
- Tài xế, SĐT lưu theo từng chuyến (cột mới trên `deliveries`); chuyến chưa sửa lấy theo tuần.
- Biển số sửa khi chuyến còn "Đang chuẩn bị" lưu ở cột riêng `planned_vehicle_plate`: luồng xuất hàng thủ công coi `vehicle_plate` khác null là đã xuất, nên không ghi sớm vào cột đó.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Đổi nguồn cung một ngày (Priority: P1)

1. **Given** tuần 21–25/12 thịt lợn lấy từ "Trang trại A", **When** NCC đổi thịt lợn ngày 23/12 sang "Trang trại B", **Then** chỉ chuyến 23/12 đổi: dòng giao và lô của thịt lợn mang cơ sở B; các ngày khác vẫn A.
2. **Given** cơ sở B ngừng hoạt động hoặc không thuộc NCC, **Then** 409/404, không đổi gì.

### User Story 2 - Đổi xe, tài xế, SĐT một ngày (Priority: P1)

1. **When** NCC sửa biển số/tài xế/SĐT cho chuyến 23/12 trước ngày giao, **Then** sáng 23/12 chuyến tự sang "Đang giao" với thông tin đã sửa.
2. **When** sửa trong ngày 23/12 khi chuyến đang giao, **Then** BQL thấy thông tin mới ở màn tiếp nhận.

### User Story 3 - Khai báo lại sau niêm phong (Priority: P1)

1. **Given** chuyến 23/12 đã "Đang giao" (đã niêm phong phiên bản 1), **When** NCC đổi nguồn hoặc biển số, **Then** hệ thống tạo bản khai báo phiên bản 2 trỏ về phiên bản 1; tra cứu và đối chiếu lúc kiểm tra tiếp nhận dùng bản mới nhất; lịch sử hiện cả hai.
2. **When** chỉ đổi tài xế/SĐT, **Then** không tạo bản mới (tài xế/SĐT không nằm trong bản niêm phong).

### User Story 4 - Khóa sau khi xe đến (Priority: P1)

1. **Given** trường đã bấm "Xác nhận xe đến", **Then** nút sửa ẩn, API trả 409 "Trường đã xác nhận xe đến, không sửa được chuyến".

### Edge Cases

- Đổi nguồn trùng nguồn hiện tại: bỏ qua, không tạo bản mới.
- Hai người cùng sửa: khóa dòng chuyến, người sau nhận thông tin mới nhất.
- Chuyến đã hủy/bị từ chối: 409.
- Không có thay đổi nào: 400.

## Requirements _(mandatory)_

- **FR-001**: API `PATCH /api/supply-request-weeks/:id/deliveries/:deliveryId` (quyền `delivery.manage`, chỉ NCC sở hữu) nhận `sources[] {ingredientEntryId, sourceFacilityId}`, `vehiclePlate`, `driverName`, `driverPhone` (đều tùy chọn, cùng kiểm tra như lúc tiếp nhận tuần).
- **FR-002**: Chỉ sửa khi chuyến thuộc yêu cầu tuần, chưa hủy/từ chối, `arrived_at IS NULL`.
- **FR-003**: Đổi nguồn cập nhật `delivery_items.source_facility_id` + snapshot tên/mã cơ sở và `ingredient_lots.source_facility_id` của lô thuộc dòng đó.
- **FR-004**: Chuyến `PREPARING`: biển số lưu ở `planned_vehicle_plate`, tài xế/SĐT ở `driver_name`/`driver_phone`; job đầu ngày dùng biển số của chuyến, thiếu thì lấy theo tuần.
- **FR-005**: Chuyến `IN_TRANSIT` đã có bản khai báo: đổi nguồn hoặc biển số thì tạo bản khai báo phiên bản kế tiếp (`previous_proof_id` = bản trước) và xếp hàng neo blockchain.
- **FR-006**: Đọc bản khai báo ở mọi nơi (tra cứu, đối chiếu kiểm tra, truy xuất) lấy phiên bản mới nhất.
- **FR-007**: Migration: thêm `deliveries.planned_vehicle_plate VARCHAR(40)`, `deliveries.driver_name VARCHAR(100)`, `deliveries.driver_phone VARCHAR(20)` (nullable); sửa `chk_blockchain_proofs_event` cho `DELIVERY_DECLARATION` nhận `version >= 1`.
- **FR-008**: FE NCC (tab yêu cầu tuần): mỗi ngày có nút "Sửa chuyến" khi chưa xe đến; FE trường hiện xe, tài xế, SĐT theo chuyến; API danh sách/chi tiết chuyến giao trả `driverName`, `driverPhone` (chuyến, thiếu thì theo tuần).

### Phần B - Nhiều phiên bản niêm phong giao bữa trong một ngày

Khi bật niêm phong (`BLOCKCHAIN_ENABLED=true`), mỗi lần bếp xác nhận giao một bữa, `prepareMealDistributed` tạo một phiên bản niêm phong mới cho ngày đó của trường (bữa đầu phiên bản 1, bữa thứ hai phiên bản 2 trỏ về phiên bản 1…), trong cùng transaction với xác nhận giao. Ràng buộc `chk_blockchain_proofs_event` chỉ cho `MEAL_DISTRIBUTION` có `version = 1`, nên xác nhận giao bữa thứ hai trong ngày bị DB từ chối và cả thao tác thất bại.

- **FR-009**: Migration `20270103000100_meal_distribution_proof_versions` thay `chk_blockchain_proofs_event`: `MEAL_DISTRIBUTION` nhận `version >= 1`; giữ `DELIVERY_INSPECTION`, `COOKING_BATCH` `version >= 1` của `20270102000100_record_corrections`; các nhánh khác giữ nguyên. Ràng buộc `chk_blockchain_proofs_version` (phiên bản > 1 phải có bản trước) giữ nguyên.
- **FR-010**: Giao Bữa trưa rồi Bữa xế (hoặc Bữa sáng, Bữa trưa, Bữa xế) lần lượt tạo phiên bản 1, 2 (, 3), mỗi bản trỏ về bản trước; không đổi code, các chỗ đọc đã lấy theo `version desc`.

### Phần D - Câu cảnh báo khóa đặt Đợt 1 theo tuần

- **FR-011**: Bữa ăn khai báo theo trường, nên chỉ cần một khối có bữa sáng là cả trường bị khóa "Đặt theo tuần" (logic giữ nguyên). Lỗi 409 khi lưu "theo tuần" đổi thành câu dễ hiểu: "Không chọn được “Đặt theo tuần”: trường có bữa sáng nên Đợt 1 phải đặt theo ngày, theo số suất GVCN chốt mỗi ngày. Chỉ cần một khối có bữa sáng là cả trường áp dụng." (`organization.service.ts`).

### Phần C - Suất riêng dị ứng khi đặt hàng, lập mẻ và duyệt thực đơn

E2E luồng ghi trên DB local phát hiện: món riêng cho học sinh dị ứng bị đặt hàng và lập mẻ cho cả khối; Đợt 2 bị chặn "Món có chất gây dị ứng" dù thực đơn đã có nhóm suất riêng; cảnh báo đồ lưu kho tính cả lô hết hạn; cùng các lỗi lập mẻ, lưu mẫu, phân bổ liên quan.

Làm rõ:

- Số suất từng món trong bữa có nhóm suất riêng: món của nhóm thường = suất bữa − suất các nhóm riêng không có món đó; món chỉ có ở nhóm riêng = suất các nhóm riêng có món đó (không vượt suất bữa). Món không gắn nhóm nào (dữ liệu cũ) giữ đủ suất.
- Suất nhóm riêng dự kiến (Đợt 1, chưa điểm danh) lấy từ dị ứng khai của lớp (`class_allergies`), quy vào nhóm riêng theo `allergyGroupTarget`. Suất đã chốt lấy từ `daily_meal_portion_groups`; lớp chốt chưa có dòng nhóm thì quy từ `daily_allergy_portions`.
- Đợt 2 của một món = suất món theo số chốt − suất món của mốc Đợt 1.
- Chặn lập mẻ vì dị ứng chỉ khi một nhóm dị ứng đã chốt chứa nguyên liệu của món mà không được chuyển sang nhóm suất riêng không có món đó.
- Cảnh báo đồ lưu kho: "kho còn" không tính lô đã hết hạn trước hôm nay.

- **FR-C001**: Đặt hàng đồ tươi (Đợt 1, Đợt 2, bữa đặt đủ) tính định lượng theo suất từng món như trên.
- **FR-C002**: Lập mẻ theo đợt giao (số suất mẻ, trọng số chia lô, phần thiếu Đợt 1) tính theo suất từng món.
- **FR-C003**: Lập mẻ không chặn món khi học sinh dị ứng đã được chuyển sang nhóm suất riêng không có món đó.
- **FR-C004**: API duyệt tuần (`GET /menus/approval-week`) trả `specialPortionGroups` cho món chỉ thuộc nhóm suất riêng.
- **FR-C005**: `onHand` của cảnh báo đồ lưu kho bỏ lô hết hạn.
- **FR-C006**: "Thử lập lại"/duyệt Đợt 2 thành công, hoặc đồng bộ Đợt 2 khi đã nhận đủ hàng, thì chốt lô của ngày (`afterDayProgress` → `finalizeReceivedDay`). Trước đây chỉ chốt khi nhận hàng, nên lô kẹt ở "Đã duyệt Đợt 1" nếu Đợt 2 lập lại sau khi đã nhận đủ hàng.
- **FR-C007**: Phân bổ suất ăn (`meal-allocation`) nhận lớp có suất nhóm riêng khi Σ suất các nhóm = tổng suất và có số suất nhóm thường; suất cấp theo món chỉ tính các món của nhóm thường cho phần nhóm thường. Trước đây trang báo "Chưa xác định được số suất nhóm chung riêng cho từng lô" khi lớp có suất dị ứng.
- **FR-C008**: BGH được điền giờ phục vụ còn trống của bữa đang dùng (không đổi tên, trạng thái hay giờ đã có). Trước đây bữa đang dùng thiếu `serving_end` thì không sửa được và bếp không "Xác nhận nấu" được.
- **FR-C009**: Lưu mẫu thức ăn so thời điểm lấy mẫu với phút hoàn thành mẻ (form nhập theo phút), không từ chối khi lưu mẫu ngay trong phút nấu xong.
- **FR-C010**: Mẻ đồ tươi quá nhỏ để cắt phần mẫu (món riêng vài suất) lấy phần mẫu từ phần dư Đợt 1 trong ngày (ưu tiên của chính món, Đợt 2 bù), rồi tới tồn còn trống; chỉ báo lỗi khi cả hai đều không đủ.
- **FR-C011**: Đặt hàng Đợt 1: với mỗi món × bữa × nguyên liệu tươi, nếu lượng của mẻ không lớn hơn phần mẫu của mẻ (cùng công thức mẫu lúc lập mẻ: chính sách mẫu, mốc chuẩn, hao hụt) thì đặt thêm đủ phần mẫu (`sampleExtraQuantity`, đơn vị đếm làm tròn lên). Khi lập mẻ, mẫu lấy từ phần này qua phần dư (FR-C010). Quyết định Đợt 2 trừ phần mẫu đã lấy từ hàng Đợt 1 ngoài mẻ (dòng lô chỉ có phần mẫu) khỏi lượng đã đặt.
- **FR-C012**: Lượng mẫu M* của mẻ bằng đúng lượng mẫu BGH cấu hình khi tỉ lệ không phải nâng theo dòng đơn vị đếm; khi nâng thì M* = r × S tính từ r chưa làm tròn. Trước đây r lưu 9 chữ số làm tròn lên nên mốc chuẩn không chia hết (81 g, 83 g, 96 g, 33 g) ra 100,001 g.
- **FR-C013**: Lập mẻ Đợt 1: món × bữa thuộc FR-C011 (đã đặt thêm phần mẫu) được giữ trước đủ suất + phần mẫu khi chia lô đồ tươi; phần còn lại của lô mới chia theo trọng số cho các món khác. Phần mẫu này không ghi bù sang Đợt 2. Phần dư Đợt 1 dùng hết cho mẫu (FR-C010) thì xóa dòng phần dư.
- **FR-C014**: Đợt 2: món đã đủ suất ở Đợt 1 (0 suất còn lại, vd. suất riêng vài em) được coi là đã lập xong, không tạo mẻ và không báo lỗi.
- **FR-C015**: Chia lô Đợt 1 dùng cùng một lượng lô ở mọi lần lập mẻ: lô đã nhận nhưng chưa tiêu hao vẫn trừ phần NCC lấy thêm cho mẫu bữa sáng (TOP_UP), để mẻ trưa không chia lại phần đó.
- **FR-C016**: Thực đơn khối có mọi lớp chốt 0 suất ở một bữa và không có mẻ thì phân bổ không chờ khối đó (không khóa "Chưa có đủ số suất giáo viên đã chốt").

### Phần E - Xem đợt cung ứng của ngày đã qua không tự lập lại kế hoạch

Màn "Phiếu nhập & Đơn hàng" của Ban quản lý nguyên liệu tải hơn 20 giây: mỗi lần xem `GET /api/supply-rounds` của Đợt 2 các ngày đã qua mất 15–17 giây.

- Nguyên nhân: `get` luôn gọi `ensureRound1Planned`. Với ngày đã qua mà Đợt 1 còn `IN_REVIEW` nhưng hàng đã nhận đủ, hàm này chạy lại toàn bộ bước lập kế hoạch Đợt 1 ở mỗi lần xem, dù kế hoạch của ngày đã qua không duyệt hay lập lại được nữa (`isRoundActionable` chỉ nhận ngày hôm nay).
- Ngày đã qua = ngày giao trước hôm nay theo giờ Việt Nam. Hôm nay và ngày tới giữ nguyên hành vi cũ.
- Chỉ đổi đường xem (`GET`). `sync`, hook sau nhận hàng và auto-send giữ nguyên.

- **FR-E001**: `supplyRoundService.get` MUST bỏ qua `ensureRound1Planned` khi ngày giao trước hôm nay (giờ Việt Nam).
- **FR-E002**: Hàm `isRoundPast(deliveryDate, now)` MUST được export để kiểm thử, dùng `vietnamToday` như `isRoundActionable`.

### Phần F - Xác nhận giao bữa theo từng bữa (cập nhật mô tả spec 015)

Mô tả `specs/015-meal-distribution-confirmation` vẫn ghi xác nhận cả ngày; hành vi hiện tại là xác nhận theo bữa:

- Xác nhận giao theo từng bữa: tab thông tin có nút "Xác nhận giao <bữa>" cho mỗi bữa; một lần xác nhận áp dụng cho mọi lớp của bữa đó trong ngày, bất kể bộ lọc lô/lớp. Mọi lớp có nhu cầu dương của bữa phải đã chốt và được phân bổ đủ (bữa ở trạng thái sẵn sàng). Bữa đã giao không cần chờ các bữa sau trong ngày.
- Bếp chỉ bắt đầu nấu bữa sau khi bữa trước trong ngày (có món) đã xác nhận giao và đã qua giờ kết thúc của bữa trước (kiểm tra ở bước Xác nhận nấu).
- Yêu cầu vai trò SCHOOL_KITCHEN_STAFF và quyền meal_allocation.update. Trường và ngày Việt Nam do server xác định. Xác nhận nguyên tử, kiểm tra revision, ghi người và thời điểm giao, hỗ trợ gửi lại (bữa đã giao thì trả kết quả hiện tại) và khóa sửa phân bổ của bữa đã giao.
- **FR-F001**: `POST /api/meal-allocations/confirm-distribution` nhận `revision` và `mealType`, cập nhật các phân bổ ALLOCATED của bữa đó sang DISTRIBUTED trong một giao dịch; bữa đã giao gửi lại thì trả kết quả hiện tại.

## Success Criteria _(mandatory)_

- **SC-001**: Unit test FR-001..FR-006 pass; E2E trên `foodprint_e2e`: đổi nguồn một ngày trước và sau khi đang giao, BQL kiểm tra tiếp nhận không báo lệch khai báo.
- **SC-002**: Trên DB local đã chạy migration, ghi phiên bản 2 của niêm phong giao bữa không bị từ chối; phiên bản 2 không trỏ về bản trước vẫn bị `chk_blockchain_proofs_version` từ chối.
- **SC-003**: `tests/organization.test.ts` kiểm tra câu lỗi mới.
- **SC-C001**: Món "Thịt kho tàu" chỉ cho 2 học sinh dị ứng đậu phộng được đặt và lập mẻ 2 suất, không phải 199.
- **SC-C002**: Đợt 2 ngày có học sinh dị ứng đậu phộng đã chốt vào nhóm riêng lập mẻ được món "Đậu phộng rang muối".
- **SC-C003**: `tsc` và các test liên quan đều qua.
- **SC-E001**: Đo trên dữ liệu thật: `GET /supply-rounds` của Đợt 2 ngày đã qua giảm từ 15–17 giây xuống khoảng 2 giây.
- **SC-E002**: Test `isRoundPast` đạt; ESLint, Prettier và `npm run test:unit` đạt.
