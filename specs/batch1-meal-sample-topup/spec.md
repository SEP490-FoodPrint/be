# Feature Specification: Bữa sáng ở trường nấu riêng lấy thêm mẫu trên lô và chốt mẻ sớm

**Feature Branch**: `fix/batch1-meal-sample-topup`

**Created**: 2026-12-06

**Status**: Approved (User duyệt 06/12/2026)

**Input**: Ở trường nấu riêng theo lô (`SEPARATE_BY_LOT`), món của bữa sáng (bữa giữa mốc "Nhận đơn hàng đợt 1" và "Nhận đơn hàng đợt 2", xem `specs/batch1-meal-full-order`) bị cắt mẫu trong mẻ rồi bù ở Đợt 2, và mẻ chỉ được chốt sau khi hàng Đợt 2 về. Bữa sáng nấu trước khi Đợt 2 về nên cả hai điều này sai.

## Clarifications

### Session 2026-12-06

- Bữa sáng đi luồng giống Đợt 2 nấu riêng: kho duyệt kế hoạch mẻ, nhà cung cấp lấy thêm phần lưu mẫu trên lô (`TOP_UP`) rồi mới vận chuyển.
- Luồng 4 bước chỉ áp dụng cho đơn nhà cung cấp Đợt 1 có ít nhất một nguyên liệu thuộc món bữa sáng; đơn chỉ có hàng cho các bữa sau Đợt 2 vẫn 3 bước.
- Chỉ món bữa sáng đi luồng sớm; các món khác của Đợt 1 giữ cách cũ (cắt mẫu trong mẻ, bù ở Đợt 2).
- Ngay khi nhận hàng Đợt 1, mẻ bữa sáng được chốt (`CONFIRMED`) để nấu, không chờ Đợt 2.
- Gia vị và đồ khô của món bữa sáng vẫn lấy từ kho.
- Đợt 2 không bù mẫu cho món bữa sáng.

### Ghép với `specs/batch1-mid-meal` (User quyết định 06/12/2026)

- Trường nấu riêng theo lô: theo spec này (`TOP_UP`, kho duyệt, đơn NCC 4 bước). Món bữa sáng chưa có mẻ sớm khi lập `ROUND1` thì cắt mẫu trong mẻ như `batch1-mid-meal`.
- Trường nấu chung: theo `batch1-mid-meal` (cắt mẫu bữa sáng trong mẻ Đợt 1, Đợt 2 không đặt hay bù mẫu bữa sáng).
- Một cơ chế chốt mẻ bữa sáng (`confirmFullMeals`): nấu chung chờ Đợt 1 sẵn sàng và mọi đơn Đợt 1 đã nhận; nấu riêng chốt sớm khi mọi lô của các mẻ bữa đó đã nhận. Một bữa chỉ chốt khi mọi mẻ còn mở của bữa đã duyệt Đợt 1.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Nhà cung cấp hàng bữa sáng có bước lưu mẫu (Priority: P1)

1. **Given** trường nấu riêng có bữa sáng, đơn Đợt 1 của NCC A có thịt bò dùng cho món bữa sáng, **When** NCC A tạo chuyến, **Then** chuyến ở bước khai báo lô và chi tiết đơn có `requiresSampleStep = true`.
2. **Given** đơn Đợt 1 của NCC B chỉ có hàng cho bữa trưa, **Then** `requiresSampleStep = false` (3 bước).
3. **Given** trường không có bữa sáng hoặc nấu chung, **Then** đơn Đợt 1 luôn 3 bước.

### User Story 2 - Kho duyệt và chốt mẻ bữa sáng sớm (Priority: P1)

1. **When** NCC khai báo lô Đợt 1 có hàng bữa sáng, **Then** hệ thống lập mẻ cho món bữa sáng với chiến lược `TOP_UP`, chờ kho duyệt.
2. **When** các lô của mẻ bữa sáng đã nhận, **Then** mẻ chuyển `CONFIRMED` mà không chờ Đợt 2.
3. **When** lập mẻ Đợt 2, **Then** lô đã nhận dùng tồn hiện tại (đã trừ phần nấu bữa sáng) và không bù mẫu cho món bữa sáng.

## Requirements _(mandatory)_

- **FR-001**: `requiresSupplyRoundSampleStep` quyết định luồng 4 bước: Đợt 2 nấu riêng, hoặc Đợt 1 nấu riêng có nguyên liệu món bữa sáng; dùng ở chi tiết đơn NCC và khi tạo chuyến.
- **FR-002**: Phase `ROUND1_BATCH1` chỉ lập món bữa sáng, chiến lược `TOP_UP`, gia vị/đồ khô giữ từ kho; `ROUND1` bỏ qua món bữa sáng đã có mẻ.
- **FR-003**: `confirmFullMeals` chốt mẻ bữa sáng (nấu riêng: khi mọi lô của bữa đã nhận; nấu chung: theo `batch1-mid-meal`); gọi khi nhận hàng, khi kho duyệt và khi lập lại mẻ.
- **FR-004**: `refreshCompensations`, `applySampleCompensation` và đánh giá Đợt 2 loại món/nguyên liệu chỉ thuộc bữa sáng.
- **FR-005**: `roundLots`: lô đang giao dùng lượng nhận trừ phần lấy thêm lưu mẫu; lô đã nhận dùng tồn hiện tại.
- **FR-006**: Thông báo kho/NCC ghi đúng số đợt thay vì cố định "Đợt 2".

## Success Criteria _(mandatory)_

- **SC-001**: `tests/batch1-meal-sample.test.ts`, `tests/batch1-mid-meal.test.ts`, `tests/cooking-batch-shared-planning.test.ts` qua; `npm run test:unit`, `tsc`, ESLint, Prettier sạch.
