# Implementation Plan: Mức lưu mẫu riêng cho từng đơn vị đếm

**Branch**: `feat/sample-policy-per-count-unit` | **Spec**: [spec.md](./spec.md)

## Technical Context

TypeScript, Express, Prisma 7, zod. Thêm một bảng và một migration; không seed, reset hay `db push`.

## Thiết kế

1. Prisma: model `SchoolSampleCountUnitPolicy` (`@@id([schoolId, measurementUnitId])`), quan hệ tới `SchoolSamplePolicy` và `MeasurementUnit`; bỏ `sampleCountUnits` (FR-001).
2. Migration `20270113000100_school_sample_count_unit_policies`: tạo bảng, chép mức chung khác 1 sang mọi đơn vị nhóm `COUNT`, xóa ràng buộc và cột cũ, chạy trong một transaction (FR-002).
3. `sample-planner.ts`: `countUnitSampleAmount(policy, unit)` trả mức theo ký hiệu, mặc định `DEFAULT_COUNT_UNIT_SAMPLE` = 1; `samplePolicyWarnings` liệt kê đơn vị dưới 1 (FR-004, FR-005).
4. `organization` (validation, repository, service, DTO): đọc đơn vị đếm đang dùng, kiểm tra `unitId` thuộc nhóm đếm, khóa thay đổi khi bữa đã khóa, upsert từng dòng (FR-003).
5. `retained-sample.service.ts`: mức tối thiểu khi ghi mẫu theo đơn vị đếm (FR-004).

## Constitution Check

Nghiệp vụ ở service, truy vấn ở repository, lỗi tiếng Việt qua `HttpError`. Cô lập trường bằng `schoolId` từ token.
