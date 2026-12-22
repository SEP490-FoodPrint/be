# Feature Specification: Bỏ trạng thái phát của bữa nghi ngờ trong chi tiết hồ sơ sự cố

**Feature Branch**: `fix/incident-detail-allocation-status`

**Created**: 2026-12-20

**Status**: Implemented

**Input**: Ngày 2026-12-20 người dùng hỏi: "sao phần bữa ăn nghi ngờ đã gắn lúc tạo phiếu phần trạng thái phát là distributed là trạng thái gì vậy". Sau khi được giải thích, người dùng yêu cầu: "thế thì bỏ luôn trạng thái phát trong api đi".

## Bối cảnh

Chi tiết hồ sơ sự cố ATTP (`GET /api/food-safety-incidents/:id`, projection `FULL`) trả về `allocations[]`, là các bữa nghi ngờ đã gắn vào hồ sơ. Mỗi phần tử kèm `status`, tức trạng thái của suất ăn phân bổ (`ALLOCATED`/`DISTRIBUTED`/`FINALIZED`/`CANCELLED`). Giao diện hiển thị nguyên mã này ở cột "Trạng thái phát".

Hệ thống chỉ cho gắn suất ăn đã phát (`DISTRIBUTED`/`FINALIZED`). Điều này áp dụng cho cả bước báo cáo lẫn `POST /:id/allocations`. Vì vậy giá trị này gần như luôn là "đã phát" và không giúp ích gì cho người xem.

## Clarifications

### Session 2026-12-20

- Q: Bỏ trạng thái phát ở đâu? → A: Bỏ trường `status` của từng phần tử `allocations` trong response chi tiết hồ sơ (projection `FULL`).
- Quyết định mặc định:
  - Snapshot truy xuất (`payload.allocations[].status`, `distributedAt`, `finalizedAt`) giữ nguyên. Payload đã được băm và không sửa được (`specs/food-safety-incident-trace-snapshots`).
  - Danh sách bữa để chọn khi báo cáo (`GET .../meal-options`: `allocationStatus`, `distributedAt`) giữ nguyên, vì người dùng chỉ yêu cầu bỏ ở bữa nghi ngờ đã gắn.
  - Luật gắn bữa (chỉ nhận `DISTRIBUTED`/`FINALIZED`, khác thì `409`) giữ nguyên.
  - Đây là thay đổi breaking nhỏ ở response. Frontend bỏ cột "Trạng thái phát" cùng đợt.

## Phạm vi

- Trong phạm vi: DTO, mapping service và select repository của chi tiết hồ sơ; unit test; tài liệu module.
- Ngoài phạm vi:
  - snapshot truy xuất;
  - danh sách bữa để chọn khi báo cáo;
  - luật gắn bữa;
  - schema/migration;
  - quyền;
  - giao diện (repo frontend riêng).

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Xem bữa nghi ngờ không kèm trạng thái phát (Priority: P1)

BGH, cán bộ ATTP của đơn vị nhận hoặc System Admin mở chi tiết hồ sơ và thấy danh sách bữa nghi ngờ gồm lớp, ngày ăn và bữa ăn, không có trạng thái phát.

**Acceptance Scenarios**:

1. **Given** hồ sơ có một bữa nghi ngờ đã gắn, **When** BGH xem chi tiết, **Then** `view = "FULL"` và mỗi phần tử `allocations` chỉ gồm `mealAllocationId`, `mealDate`, `mealType`, `mealName`, `classId`, `className`, không có `status`.
2. **Given** hồ sơ đã chuyển ATTP, **When** xem snapshot `GET /:id/trace-snapshots/:version`, **Then** `payload.allocations[].status` vẫn còn như đã lưu và `hashMatches` không đổi.

### Edge Cases

- Hồ sơ chưa gắn bữa nào: `allocations = []` như cũ.
- Người báo (projection `REPORTER`) vốn không có `allocations`, nên không thay đổi.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Response chi tiết hồ sơ (projection `FULL`) MUST trả về `allocations[]` gồm `{ mealAllocationId, mealDate, mealType, mealName, classId, className }` và không có `status`.
- **FR-002**: Repository chi tiết hồ sơ MUST không đọc `meal_allocations.status` cho phần này.
- **FR-003**: Snapshot truy xuất, danh sách bữa để chọn khi báo cáo, luật gắn bữa và quyền MUST giữ nguyên.

### Key Entities

- **FoodSafetyIncidentAllocation**: liên kết hồ sơ với suất ăn phân bổ đã phát. Chi tiết hồ sơ chỉ hiển thị lớp, ngày ăn và bữa ăn.

## Success Criteria _(mandatory)_

- **SC-001**: Unit test chi tiết hồ sơ khẳng định `allocations` không có `status`. `npm run validate` và `npm run test:unit` đều qua.
