# Feature Specification: Phạm vi danh mục nguyên liệu của trường

**Feature Branch**: `fix/school-ingredient-scope`
**Created**: 2026-11-29
**Status**: Approved for implementation
**Input**: Người dùng phản ánh danh mục nguyên liệu hiển thị cho nhà trường bị lệch và nhiều hơn số nguyên liệu cấu hình sử dụng từ các nhà cung cấp liên kết.

## User Scenarios & Testing

### User Story 1 - Đồng bộ danh mục nguyên liệu theo trường (Priority: P1)

Người dùng trường học khi xem danh mục nguyên liệu (`GET /ingredients`) và chọn nguyên liệu chính trong thực đơn (`GET /menus/ingredient-options/main`) chỉ thấy các nguyên liệu `ACTIVE` thuộc các nhà cung cấp liên kết `ACTIVE` và đã có bản ghi cấu hình `ingredient_entries` cho trường đó.

**Independent Test**: Tạo nguyên liệu ở nhà cung cấp đã liên kết với trường nhưng chỉ cấu hình `ingredient_entries` cho một phần; gọi `GET /ingredients` và `GET /menus/ingredient-options/main` để xác nhận số lượng khớp đúng danh mục của trường.

**Acceptance Scenarios**:

1. **Given** nhà cung cấp liên kết có nguyên liệu chưa cấu hình `ingredient_entries` cho trường, **When** trường tải danh sách nguyên liệu (`GET /ingredients`) hoặc danh sách nguyên liệu chính (`GET /menus/ingredient-options/main`), **Then** nguyên liệu chưa cấu hình không xuất hiện.
2. **Given** trường đã có `ingredient_entries` `ACTIVE` thuộc nhà cung cấp liên kết `ACTIVE`, **When** trường tải danh sách nguyên liệu, **Then** nguyên liệu xuất hiện bình thường; khi `ingredient_entries` chuyển sang `INACTIVE`, `GET /ingredients` không trả về bản ghi đó còn `GET /menus/ingredient-options/main` giữ nguyên tương thích lịch sử/tùy chọn chính.

## Requirements

### Functional Requirements

- **FR-001**: `listScopes.ingredient` cho `orgType === "SCHOOL"` phải lọc thêm `ingredientEntries: { some: { schoolId, status: "ACTIVE" } }`.
- **FR-002**: `mainIngredientWhere` trong `menu.repository.ts` phải lọc thêm `ingredientEntries: { some: { schoolId } }` để giới hạn nguyên liệu chính theo danh mục của trường.
- **FR-003**: Giữ nguyên phạm vi `SYSTEM`, `SUPPLIER` và toàn bộ quy tắc phân quyền hiện hành.

### Key Entities

- **Ingredient**: Nguyên liệu thuộc nhà cung cấp (`ingredients`).
- **IngredientEntry**: Bản ghi cấu hình sử dụng nguyên liệu theo từng trường (`ingredient_entries`).
- **SchoolSupplierRelationship**: Quan hệ liên kết trường – nhà cung cấp (`school_supplier_relationships`).
