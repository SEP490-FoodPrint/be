# Feature Specification: Sửa lỗi đặt hàng, lập mẻ, nhập tự động và tải tệp (đợt QA 21–22/12)

**Feature Branch**: `fix/supply-round-qa-fixes`

**Created**: 2026-12-22

**Status**: Approved (User duyệt 21–22/12/2026)

**Input**: Gộp các bản sửa phát hiện khi thử luồng ngày 21–22/12 trên DB local thành một nhánh. Mỗi phần giữ nguyên yêu cầu và tiêu chí của bản sửa tương ứng.

## Phần A - Tự cộng lưu mẫu ghi cả người xác nhận (Đợt 2 kẹt lập mẻ)

**Created**: 2026-12-22

**Status**: Approved (User duyệt 22/12/2026)

**Input**: Đợt 2 ngày 22/12 (DB local, trường nấu riêng): NCC thấy "Đang chờ: Trường xử lý kế hoạch món Sữa ngô; Bánh bí đỏ mặn" dù cả hai NCC đã khai báo lô. Khi chuyến đủ điều kiện sẵn sàng giao, `applySampleTopUp` ghi `top_up_confirmed_at` mà không ghi `top_up_confirmed_by_user_id`, vi phạm `deliveries_top_up_confirmed_check`; transaction lập mẻ bị hủy, món kẹt `WAITING_SUPPLIERS`.

### Requirements _(mandatory)_

- **FR-A001**: `applySampleTopUp(db, deliveryId, confirmedAt, actorId)` ghi cả `topUpConfirmedByUserId = actorId` cùng `topUpConfirmedAt`.
- **FR-A002**: `refreshStages` nhận `actorId` từ bước gọi (NCC khai báo lô, kho duyệt hoặc đồng bộ kế hoạch).

### Success Criteria _(mandatory)_

- **SC-A001**: `tests/supplier-order-creation.test.ts` kiểm tra có người xác nhận; test lập mẻ qua; `npm run test:unit`, `tsc`, ESLint, Prettier sạch.
- **SC-A002**: Chạy đồng bộ Đợt 2 ngày 22/12 trên DB local: Bánh bí đỏ mặn, Sữa ngô `APPROVED`, hai chuyến `READY_TO_DISPATCH`.

## Phần B - Đợt 1 tối thiểu 1 đơn vị và lập mẻ khi dị ứng chỉ ở Đợt 2

**Created**: 2026-12-21

**Status**: Approved (User duyệt 21/12/2026)

**Input**: Ngày 21/12 (DB local) Đợt 1 nhận đủ hàng nhưng vòng Đợt 1 kẹt `IN_REVIEW`, không tạo được đơn Đợt 2: "Thịt kho tàu" (món riêng nhóm dị ứng) báo "Chưa có số suất của đợt cho món trong thực đơn"; "bánh mì kẹp thịt" báo "Không đủ nguyên liệu trong kho: Thịt viên sạch" vì Thịt viên 0,8 kg bị làm tròn xuống 0 ở Đợt 1.

### Clarifications

#### Session 2026-12-21

- Đợt 1 vẫn làm tròn xuống số nguyên của đơn vị đặt; riêng khi kết quả là 0 mà Đợt 1 có nhu cầu thì đặt 1 đơn vị (1 đơn vị đã bao phần mẫu đặt thêm). Đợt 2 trừ lại phần dư.
- Món không có suất Đợt 1 (dị ứng tính ở Đợt 2, specs/allergy-batch2-only) được bỏ qua khi lập mẻ Đợt 1; Đợt 2 lập mẻ cho món.
- Nấu chung: món chỉ có mẻ Đợt 2 mà mẻ quá nhỏ để cắt mẫu thì đơn Đợt 2 đặt thêm phần mẫu và lập mẻ giữ trước phần đó (trước đây Đợt 1 làm việc này). Nấu riêng có NCC lấy thêm mẫu trên lô (TOP_UP).

### User Scenarios & Testing _(mandatory)_

1. **Given** Đợt 1 cần 0,8 kg thịt viên, **When** tính đơn Đợt 1, **Then** đặt 1 kg, phần lẻ chuyển Đợt 2 là 0, phần dư 0,2 kg.
2. **Given** Đợt 1 đã đặt 1 kg, **When** tính đơn Đợt 2, **Then** lượng Đợt 2 trừ 0,2 kg (không âm). Đơn cũ Đợt 1 đặt 0 kg thì không trừ.
3. **Given** món thay thế chỉ thuộc nhóm suất riêng, **When** lập mẻ Đợt 1, **Then** không báo lỗi, không có mẻ; vòng Đợt 1 lên `READY` khi các món khác xong.
4. **Given** trường nấu chung, món thay thế 1 suất ở Đợt 2, **When** tính đơn Đợt 2, **Then** đặt thêm một phần mẫu; món đã có mẻ Đợt 1 thì không.

### Requirements _(mandatory)_

- **FR-B001**: `computeFreshDemand` Đợt 1: làm tròn xuống ra 0 mà nhu cầu > 0 (và không có phần bữa đặt đủ) thì đặt 1 đơn vị, ghi `batch1ExcessQuantity`. Đợt 2 (`loadFreshDemand`, `loadForecastDemand`) trừ phần dư qua `batch1ExcessByEntry` + `applyBatch1Excess`, chỉ khi lượng Đợt 1 đã đặt thật đủ phần làm tròn lên (dự trù chưa có đơn thì giả định có).
- **FR-B002**: `planRoundDish` Đợt 1: món 0 suất được bỏ qua (`deferredToBatch2`), kế hoạch món xong không có mẻ.
- **FR-B003**: Nấu chung: `CalcInput.batch2SampleExtras` cho Đợt 2 đặt thêm mẫu với món không có suất Đợt 1; `demandContext` Đợt 2 giữ trước suất + mẫu cho các người dùng đó (`smallBatchReservations`).
- **FR-B004**: Lưu mẫu mỗi nguồn cung (cơ sở cung ứng) của nguyên liệu trong mẻ một phần mẫu, thay cho mỗi lô một mẫu: hai lô cùng nguồn (vd. Đợt 1 và Đợt 2 gộp một mẻ) chung một mẫu, lô không khai cơ sở là một nguồn riêng (người dùng chốt 23/12/2026).

### Ngoài phạm vi

- Không đổi dữ liệu ngày 21/12 đã giao: sau khi chạy bản sửa, mở lại màn Đợt 1/Đợt 2 để hệ thống lập lại các món lỗi (bánh mì vẫn thiếu Thịt viên ở Đợt 1 vì đơn cũ đã đặt 0 kg).

### Success Criteria _(mandatory)_

- **SC-B001**: `tests/fresh-demand.test.ts`, `tests/batch1-meal-sample.test.ts` và các test lập mẻ, đặt hàng qua; `npm run test:unit`, `tsc`, ESLint, Prettier sạch.

## Phần C - Nhập tự động hẹn lại khi giờ máy bị chỉnh

**Created**: 2026-12-22

**Status**: Approved (User duyệt 22/12/2026)

**Input**: Thử mốc "Tạo yêu cầu nhập hàng đợt 2" 08:00 bằng cách chỉnh giờ máy về 07:56: tới 07:58 không có đơn Đợt 2. Runtime hẹn lượt kế tiếp bằng `setTimeout` (đếm thời gian trôi thật, tối đa 30 phút) nên giờ máy đổi thì lượt hẹn cũ lỡ khoảng [mốc − 2 phút, mốc] và không gửi bù sau mốc.

### Requirements _(mandatory)_

- **FR-C001**: `startAutoSendRuntime` có nhịp mỗi 1 phút so thời gian trôi theo giờ máy với thời gian trôi thật (`performance.now()`); lệch quá 1 phút thì hủy lượt hẹn cũ, chạy một lượt ngay (chỉ gửi nếu đang trong khoảng mốc) và hẹn lại theo giờ mới.
- **FR-C002**: Nhịp so giờ không đọc DB; giờ không đổi thì không làm gì; đang có lượt chạy thì để lượt đó hẹn lại theo giờ mới; `stop()` hủy cả nhịp.
- **FR-C003**: Không đổi nghiệp vụ gửi đơn (`auto-send.service.ts`): vẫn chỉ gửi trong [mốc − 2 phút, mốc], không gửi sau mốc.

### Success Criteria _(mandatory)_

- **SC-C001**: `tests/auto-send.test.ts` (chỉnh giờ lùi về 07:56 thì chạy lại và hẹn 2 phút tới 07:58) qua; `npm run test:unit`, `tsc`, ESLint, Prettier sạch.

## Phần D - Log lỗi tải tệp và ký Cloudinary theo giờ Cloudinary

**Created**: 2026-12-22

**Status**: Approved (User duyệt 22/12/2026)

**Input**: Kiểm tra nguyên liệu báo "Chưa lưu được tệp. Vui lòng thử lại sau." trên bản local dù cấu hình Cloudinary đúng; lỗi gốc bị nuốt nên không biết nguyên nhân.

### Requirements _(mandatory)_

- **FR-D001**: `documentStorage.upload` (ảnh hồ sơ, ảnh ghi nhận như kiểm tra nguyên liệu) giữ lỗi gốc của Cloudinary và ghi log `[upload] document upload failed` gồm tên lỗi, mã HTTP, thông điệp, trường, kích thước, loại tệp.
- **FR-D002**: `cloudinaryTransport` ghi log khi thiếu cấu hình, lỗi tải lên và quá thời gian.
- **FR-D003**: Log che `CLOUDINARY_API_SECRET`, `CLOUDINARY_API_KEY`; thông điệp tối đa 500 ký tự. Câu báo cho người dùng giữ nguyên.

- **FR-D004**: Log cho thấy nguyên nhân là `400 Stale request` do giờ máy lệch (chỉnh lùi để thử mốc thời gian). Server đo độ lệch giờ với Cloudinary (header `Date`, khi khởi động và tối đa 10 phút một lần, chạy nền) và cho SDK ký mọi yêu cầu (tải lên, xóa, link tải có hạn) theo giờ Cloudinary; lệch dưới 1 phút coi như không lệch. Test không bật nên không gọi mạng.
- **FR-D005**: `npm run test:local` dùng `.env` khi không có `.env.test.local`: chỉ đọc `DATABASE_URL`, `REDIS_URL` (loopback), không nạp khóa khác. Suite `unit` chạy thẳng `node --import tsx --test` thay vì spawn `npm` (không chạy trên Windows).

### Success Criteria _(mandatory)_

- **SC-D001**: `tests/upload-error-log.test.ts`, `tests/cloudinary-clock.test.ts`, `tests/local-test-database.test.ts` qua; `npm run test:local` (unit, migrations, authorization, lifecycle, supplier-orders) qua; `tsc`, ESLint, Prettier sạch.

## Phần E - Đợt 1 theo tuần quá giờ giao vẫn nhận

**Input**: Đơn Đợt 1 theo tuần có hạn giao (ngày giao + giờ giao của đơn, mặc định mốc "Nhận đơn hàng đợt 1"); quá hạn thì không xác nhận xe đến nên không kiểm tra được. Người dùng muốn như Đợt 2: quá giờ vẫn nhận và kiểm tra bình thường (23/12/2026).

### Requirements _(mandatory)_

- **FR-E001**: `arrive` không còn chặn đơn có `weekId` khi quá giờ giao; bỏ `deliveryDeadlineMissed`.
- **FR-E002**: Kiểm tra nguyên liệu sau khi xe đến không phụ thuộc giờ giao (như cũ).

### Success Criteria _(mandatory)_

- **SC-E001**: `tests/delivery-inspection-tiers.test.ts`, `tests/ut-confirm-delivery-arrival.test.ts`: đơn tuần đến trễ giờ giao vẫn `ARRIVED`.

## Phần G - Điều chỉnh khai báo giao hàng tới khi mẻ vào nấu

**Input**: Quản trị NCC không thấy nút "Điều chỉnh khai báo" ở màn Chi tiết đơn giao hàng (dùng chung với nhân viên NCC) vì nút bị ẩn sau 2 ngày kể từ niêm phong; BE còn chặn ngay khi lô được đưa vào mẻ hoặc giữ kho. Người dùng chốt (23/12/2026): sửa được tới khi mẻ dùng hàng của chuyến vào nấu (bếp bấm bắt đầu nấu), bỏ giới hạn 2 ngày; quản trị NCC sửa thì áp dụng ngay.

### Requirements _(mandatory)_

- **FR-G001**: `deliveryCookingStarted` (src/utils/delivery-cooking.ts): chuyến có lô nằm trong mẻ có `cookingStartedAt` hoặc `COMPLETED` (kể cả lô Đợt 2 đã gộp vào mẻ qua phần gộp) là đã vào nấu.
- **FR-G002**: Tạo yêu cầu `DELIVERY_DECLARATION` bỏ giới hạn 2 ngày và bỏ chặn "lô đã vào mẻ / đã giữ kho"; chặn khi đã vào nấu (409). Quản trị NCC duyệt yêu cầu của nhân viên cũng chặn khi đã vào nấu.
- **FR-G003**: Chi tiết chuyến giao cho NCC trả `cookingStarted`; FE hiện nút khi trạng thái cho phép và chưa vào nấu, đã vào nấu thì hiện nhãn "Đã vào nấu · khóa điều chỉnh".
- **FR-G004**: Quản trị NCC (có quyền duyệt) điều chỉnh thì áp dụng ngay như trước; điều chỉnh phía trường (kiểm nhận, mẫu lưu, phân bổ) giữ giới hạn 2 ngày.
- **FR-G005**: Đổi nguồn cập nhật cả tên/mã nguồn lưu sẵn của dòng hàng (`sourceFacilityNameSnapshot`, `sourceFacilityCodeSnapshot`); mẻ giữ nguyên trừ trường hợp FR-G008.
- **FR-G006**: Điều chỉnh khai báo chỉ được đổi nguồn sang cơ sở khác, không tách một nguồn thành nhiều nguồn (các dòng cùng nguyên liệu, cùng nguồn cũ phải về cùng cơ sở).
- **FR-G007**: Chuyến giao lại thay chuyến bị từ chối, theo từng mặt hàng: cùng tổng lượng (lượng gốc không tính phần lấy thêm cho mẫu); số cơ sở không nhiều hơn; giữ số cơ sở thì lượng từng nguồn giữ nguyên, chỉ đổi cơ sở; gộp về ít cơ sở hơn được.
- **FR-G008**: Điều chỉnh khai báo làm hai nguồn thành một: gộp các mẻ (nấu riêng) cùng món, cùng bữa có cùng khóa nguồn thành một (giữ mẻ số nhỏ nhất, chuyển dòng lô, suất theo thực đơn, phần gộp Đợt 2, phân bổ; phần mẫu đã giữ để nguyên, không hiện phần dư; mẻ bị gộp hủy). Mẻ nào trong nhóm đã vào nấu thì chặn cả điều chỉnh.

### Success Criteria _(mandatory)_

- **SC-G002**: `tests/source-change-rules.test.ts` (chặn tách nguồn, quy tắc giao lại, gộp mẻ và chặn khi mẻ đã nấu), `tests/supply-round.test.ts` (cùng nguồn một mẫu) qua.
- **SC-G001**: `tests/record-correction.test.ts` (lô vào mẻ chưa nấu vẫn sửa; đã vào nấu chặn tạo và duyệt), `tests/delivery-cooking.test.ts` qua.

## Phần H - Tiến độ chế biến bỏ món suất riêng khối không có suất

Món riêng cho nhóm dị ứng nằm trong thực đơn mọi khối, nhưng chỉ khối có học sinh dị ứng (theo điểm danh, Đợt 2) mới có suất và mẻ. Cảnh báo tiến độ trước đây đếm món đó ở khối 0 suất là "chưa nấu" mãi.

### Requirements _(mandatory)_

- **FR-H001**: `summarizeDayProgress` bỏ món chỉ thuộc nhóm suất riêng (không thuộc nhóm mặc định), không có lô và điểm danh đã chốt 0 suất cho mọi nhóm chứa món ở thực đơn khối đó. Chưa điểm danh (chưa có dòng suất theo nhóm) thì vẫn tính như cũ.
- **FR-H002**: `findDayProgress` lấy thêm nhóm suất của món (`isDefault`, suất đã chốt theo nhóm).

### Success Criteria _(mandatory)_

- **SC-H001**: `tests/kitchen-day-progress.test.ts` (khối 0 suất bỏ món riêng; khối có suất vẫn tính; chưa điểm danh vẫn tính) qua.

## Phần I - Thực đơn soạn chung nhiều khối bỏ suất riêng ở khối không có dị ứng

Thực đơn soạn chung nhiều khối lưu cùng nội dung cho từng khối, kể cả nhóm suất riêng dị ứng và món thay, nên khối không có học sinh dị ứng vẫn hiện "Món cho các em bị dị ứng" khi BGH duyệt và có nhóm suất luôn 0 suất.

### Requirements _(mandatory)_

- **FR-I001**: `saveGradeBatch` soạn chung nhiều khối (lưu riêng từng khối): với mỗi khối, bỏ nhóm suất riêng không khớp dị ứng đã đăng ký của lớp trong khối (khớp theo mã nguyên liệu hoặc theo tên như `allergenMatches`) và bỏ món chỉ thuộc các nhóm bị bỏ. Khối có dị ứng khớp giữ nguyên. Thực đơn chung đã lưu chung nhiều khối, thực đơn toàn trường và thực đơn một khối không đổi.
- **FR-I002**: Nội dung các khối có thể khác nhau sau khi lưu; mở lại soạn chung, sửa khi bị trả về hoặc sao chép tuần trước theo nhiều khối khi nội dung khác nhau thì soạn riêng từng khối (người dùng chấp nhận, hướng 2a).

### Success Criteria _(mandatory)_

- **SC-I001**: `tests/grade-portion-groups.test.ts` (khối không có dị ứng bỏ nhóm và món thay; khớp theo mã hoặc tên giữ nguyên; dị ứng không liên quan không giữ nhóm) và `tests/menu-create-allergies.test.ts` qua.

## Phần J - Phần gộp Đợt 2 chia cho thực đơn khối theo suất món

Phần gộp Đợt 2 vào mẻ nấu chung nhiều thực đơn khối chia theo suất cả bữa của từng khối. Dị ứng chỉ tính ở Đợt 2 nên suất trừ cho học sinh dị ứng bị rải cho mọi khối; bếp bấm nấu bị chặn "số suất đã thay đổi (253.61 → 254)".

### Requirements _(mandatory)_

- **FR-J001**: `round2MenuPortions` trả trọng số theo món: món → (thực đơn → suất Đợt 2 của món), tính như lập lô Đợt 2 (`dishMealPortions`, có suất riêng dị ứng). Thực đơn không có món thì trọng số 0.
- **FR-J002**: Gộp phần Đợt 2 (`mergePart`) dùng trọng số của đúng món của phần gộp.
- **FR-J003**: Trọng số tính theo từng cặp ngày thực đơn × bữa (trưa và xế dùng chung ngày thực đơn); món chỉ lấy trọng số ở bữa có món, bữa không có món không ghi đè thành 0 (trước đây chỉ tính bữa gặp đầu tiên, món bữa xế rơi về chia theo tỉ lệ cũ: "253.22 → 254").

### Success Criteria _(mandatory)_

- **SC-J001**: Dữ liệu 21/12 (chỉ đọc): phần Đợt 2 Nui nấu tôm 323 suất chia 127/196, cộng Đợt 1 (127/199) bằng suất đã chốt 254/395. `npm run test:unit` qua.

## Phần K - Dự báo nguồn cung của NCC hiện trạng thái Đã giao

Màn Dự báo nguồn cung theo tuần của NCC chỉ có "Dự trù" và "Đã đặt"; đợt đã được bộ phận quản lý nguyên liệu của trường kiểm tra xong vẫn hiện "Đã đặt".

### Requirements _(mandatory)_

- **FR-K001**: Thẻ đợt trong tuần (`getSchoolWeek`) có trạng thái `DELIVERED` khi mọi đơn của đợt có chuyến được trường kiểm tra nhận (`RECEIVED`) và không còn chuyến đang chuẩn bị, đang giao hoặc chờ kiểm tra. Chuyến bị từ chối không tính; bị từ chối mà chưa giao lại thì vẫn `ORDERED`. Chuyến hủy bỏ qua.
- **FR-K002**: FE hiện nhãn "Đã giao" màu xanh lá, "Đã đặt" đổi sang xanh nước biển; chú thích thêm "Đã giao · Trường đã kiểm tra xong"; thẻ Đã giao vẫn có nút xem đơn và mã đơn như Đã đặt.

### Success Criteria _(mandatory)_

- **SC-K001**: `tests/supplier-supply-forecast.test.ts` (nhận đủ → Đã giao; còn chuyến chờ kiểm tra, chỉ bị từ chối hoặc chưa có chuyến → Đã đặt; từ chối rồi giao lại nhận → Đã giao) qua.

## Phần L - Dọn khoá kiểm tra hàng đợi khi khởi động

Giờ máy bị chỉnh lùi làm khoá `stalled-check` của BullMQ sống nhiều ngày; job gửi blockchain bị bỏ dở không được trả về hàng chờ, cả hàng đợi đứng im (bằng chứng mãi "đang ghi nhận", email không gửi).

### Requirements _(mandatory)_

- **FR-L001**: `clearQueueStalledChecks` (src/utils/queue-stalled-check.ts) xoá mọi khoá `foodprint:queue:*:stalled-check`; không đụng job hay dữ liệu.
- **FR-L002**: `server.ts` gọi sau khi kết nối Redis; lỗi chỉ ghi log, không chặn khởi động.
- **FR-L003**: Worker hàng đợi blockchain và email kiểm tra job bỏ dở mỗi 5 giây (`QUEUE_STALLED_INTERVAL_MS`, mặc định BullMQ 30 giây): khởi động lại BE thì job kẹt được trả về hàng chờ sau khoảng 5 giây.

### Success Criteria _(mandatory)_

- **SC-L001**: `tests/queue-stalled-check.test.ts` (xoá đủ, khoá trùng xoá một lần, không có khoá thì không gọi xoá) qua.
