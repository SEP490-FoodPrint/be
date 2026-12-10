# Feature Specification: Kiểm tra dị ứng cho món thay thế trong thực đơn

**Feature Branch**: `fix/substitute-dish-allergy-check`
**Status**: Approved
**Liên quan**: [specs/menu-create-allergies](../menu-create-allergies/spec.md)

## Bối cảnh

Khi thực đơn có món chứa nguyên liệu mà học sinh dị ứng, nhân viên dinh dưỡng chọn món thay thế bằng một nhóm suất riêng. Báo cáo dị ứng coi xung đột là "đã được nhóm suất riêng che" chỉ cần có nhóm riêng tránh nguyên liệu đó, không xét các món trong nhóm có còn chứa nguyên liệu gây dị ứng hay không. Món thay thế có nguyên liệu trùng tên với dị ứng (mã nguyên liệu khác, ví dụ "Tôm nõn" và "Tôm nõn tươi") vì vậy lọt qua.

## Yêu cầu

- **FR-001**: Trong báo cáo dị ứng của thực đơn (`reviewMenuAllergies`), một xung đột chỉ được coi là đã che (`coveredBySeparateGroup`) khi có nhóm suất riêng của bữa tránh nguyên liệu đó **và** không món nào trong nhóm đó chứa nguyên liệu gây xung đột (khớp theo mã nguyên liệu hoặc theo tên với dị ứng).
- **FR-002**: Không đổi API, không đổi schema, không có migration.

### Tiêu chí thành công

- **SC-001**: `npm run test:unit`, typecheck, lint qua; có test món thay thế vẫn chứa nguyên liệu dị ứng thì xung đột chưa được che.
