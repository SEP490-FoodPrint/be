# Feature Specification: System Admin nhập mã trường khi phê duyệt hồ sơ

**Feature Branch**: `fix/meal-detail`

**Created**: 2026-11-30

**Status**: Implemented

**Input**: Mã trường do System Admin nhập khi phê duyệt hồ sơ đăng ký trường, thay cho mã tự sinh từ tên trường hoặc mã trong hồ sơ.

## Bối cảnh

Mã trường dùng trong đường dẫn công khai `/school/{schoolCode}/daily-menu` của màn chi tiết bữa ăn. Mã tự sinh từ tên trường hoặc mã người đăng ký tự nhập dễ sai và khó kiểm soát, nên System Admin cần quyết định mã khi phê duyệt.

## Clarifications

### Session 2026-11-30

- Chỉ hồ sơ loại SCHOOL cần mã; luồng duyệt nhà cung cấp giữ nguyên.
- Mã trong `profileData.code` của hồ sơ không còn được dùng để tạo trường; FE chỉ dùng nó làm giá trị gợi ý.
- Không đổi schema Prisma hay migration; trùng mã vẫn do ràng buộc unique của CSDL phát hiện.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Phê duyệt hồ sơ trường kèm mã trường (Priority: P1)

System Admin nhập mã trường khi phê duyệt; trường được tạo với đúng mã đó.

**Acceptance Scenarios**:

1. **Given** hồ sơ trường PENDING, **When** duyệt với `schoolCode: "  thminhkhai  "`, **Then** API trả 200 và trường được tạo với mã `thminhkhai`.
2. **Given** hồ sơ trường PENDING, **When** duyệt thiếu `schoolCode` hoặc chỉ có khoảng trắng, **Then** API trả 400 "Nhập mã trường trước khi phê duyệt.", không tạo trường, hồ sơ vẫn PENDING.
3. **Given** mã trường đã tồn tại, **When** duyệt với mã đó, **Then** API trả 409 `ORGANIZATION_CONFLICT`.
4. **Given** hồ sơ có `profileData.code = "abc"`, **When** duyệt với `schoolCode: "xyz"`, **Then** trường được tạo với mã `xyz`.
5. **Given** hồ sơ nhà cung cấp, **When** duyệt không gửi `schoolCode`, **Then** duyệt thành công như cũ.
6. **Given** `schoolCode` dài hơn 80 ký tự, **When** duyệt, **Then** API trả 400.
7. **Given** yêu cầu từ chối hồ sơ có `schoolCode`, **When** gửi, **Then** validation trả 400.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Body duyệt hồ sơ MUST nhận `schoolCode` tùy chọn, được trim, dài 1–80 ký tự.
- **FR-002**: Duyệt hồ sơ SCHOOL thiếu mã MUST trả 400 trước khi tạo trường hoặc đổi trạng thái hồ sơ.
- **FR-003**: Trường MUST được tạo với mã System Admin nhập; bỏ bộ sinh mã tự động `src/utils/school-code.ts`.
- **FR-004**: Trùng mã MUST trả 409 `ORGANIZATION_CONFLICT`.
- **FR-005**: Body từ chối hồ sơ MUST NOT nhận `schoolCode`; duyệt nhà cung cấp MUST giữ nguyên hành vi.

## Success Criteria

- **SC-001**: Các ca kiểm thử trong `tests/onboarding.test.ts` cho FR-001–FR-005 đạt.
- **SC-002**: ESLint, `tsc --noEmit`, `npm run build` và `npm run test:unit` đạt.
