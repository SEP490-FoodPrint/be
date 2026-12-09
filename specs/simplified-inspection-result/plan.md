# Implementation Plan: Đoàn kiểm tra và kết quả kiểm tra ATTP rút gọn

**Branch**: `feat/simplified-inspection-result` | **Date**: 2026-12-09 | **Spec**: [spec.md](./spec.md)

## Summary

Đổi body ghi kết quả đợt kiểm tra thành `resultSummary` + `atFaultSupplierIds?` + `files` (bắt buộc 1–5); kết quả mới không còn `overall_conclusion` nên nới CHECK bằng một migration mới. Finding chỉ còn `AT_FAULT` cho NCC vi phạm để luồng chế tài giữ nguyên. Lập đoàn kiểm tra nhận danh sách thành viên (họ tên, chức vụ) lưu dạng JSON trong cột `team_description` có sẵn (không thêm bảng, không migration), bỏ thời điểm kiểm tra khỏi request.

## Technical Context

- TypeScript strict, Express 5, Prisma (CJS), PostgreSQL, Zod 4, multer (memory), Cloudinary (`src/utils/evidence-files.ts`).
- `overall_conclusion` đã nullable trong Prisma; CHECK nằm trong SQL migration nên `schema.prisma` không đổi.

## Constitution Check

- Spec-driven: spec này; migration mới, không sửa migration đã áp dụng.
- Controller → validation (Zod `strictObject`, lỗi tiếng Việt) → service (Request DTO, transaction, upload) → repository (Prisma).
- Không seed, không chạy migration trên Azure; CD triển khai sau khi merge `dev`. Không đổi quyền ⇒ không có bước vận hành azure-dev.

## Design

1. **Migration** `20270104000100_simplified_inspection_result`: `DROP CONSTRAINT food_safety_inspections_result` rồi `ADD CONSTRAINT` cùng tên với điều kiện mới (FR-001). Dữ liệu cũ thỏa điều kiện mới (điều kiện mới lỏng hơn).
2. **`evidence-files.ts`**: thêm `requiredEvidenceFilesSchema` (1–5 file) dùng chung với `evidenceFilesSchema`.
3. **Validation**: `recordFoodSafetyInspectionResultSchema` = `{ resultSummary, atFaultSupplierIds, files }`; bỏ `superRefine` khớp chéo và `SUPPLIER_FAULT_CONCLUSIONS`. Giữ `INSPECTION_CONCLUSIONS`/`SUPPLIER_FINDINGS` cho kiểu response (dữ liệu cũ).
4. **Repository**: `recordResult` không ghi `overallConclusion`; `createFindings` giữ nguyên.
5. **Service**: kiểm tra NCC vi phạm theo `supplierOptions`, lỗi tại `atFaultSupplierIds.<index>`; tạo finding `AT_FAULT`, `evidenceNote = null`.
6. **Lập đoàn** (FR-006–FR-008): validation `members` 1–20 `{ fullName, jobTitle }` (`strictObject`, lỗi tại `members.<i>.<field>`); `src/utils/inspection-team.ts` có `serializeInspectionTeam` (JSON mảng) và `parseInspectionTeam` (JSON mảng thành viên hợp lệ → `members`, còn lại → `teamDescription` của đợt cũ); service ghi `teamDescription = serializeInspectionTeam(members)`, `scheduledAt = at` qua `createInspection` giữ nguyên chữ ký; mapping của module đợt kiểm tra và projection đầy đủ của chi tiết hồ sơ dùng `parseInspectionTeam`; projection người báo không có thông tin đoàn.
7. **Một đoàn mỗi hồ sơ, sửa đoàn** (FR-009–FR-011): `plan` chỉ nhận `AUTHORITY_ACKNOWLEDGED`; thêm route `PATCH /:id/inspections/:inspectionId` → controller `updateTeam` → service `updateTeam` (`officerAction`, kiểm tra `UNDER_INSPECTION` + đoàn `PLANNED`) → repository `updateTeam` (`updateMany … WHERE status = 'PLANNED'`); `allowedIncidentActions` trả `RECORD_INSPECTION_RESULT`/`UPDATE_INSPECTION_TEAM` khi `UNDER_INSPECTION`.
8. **Tài liệu**: `src/modules/README.md`, `docs/AUTHORIZATION.md`.

## Testing

- Unit: cập nhật `tests/food-safety-inspection.test.ts`, `tests/food-safety-incident-attachments.test.ts` (body mới, file bắt buộc, trường cũ bị từ chối, finding `AT_FAULT`).
- Migration: cập nhật `tests/migrations.test.ts` (COMPLETED không có `overall_conclusion` hợp lệ; PLANNED có `overall_conclusion` bị chặn).
- Unit: lập đoàn (validation thành viên, body cũ bị từ chối, JSON thành viên đúng thứ tự, `scheduledAt` = lúc lập), helper đọc/ghi đoàn và projection `members`.
- Unit: một đoàn mỗi hồ sơ (`UNDER_INSPECTION` → 409), sửa đoàn (trạng thái, đoàn đã có kết quả, 404/403), `allowedActions`.
- Integration: cập nhật `tests/authorization.integration.test.ts` (body mới, một đoàn, sửa đoàn trước/sau khi có kết quả, `allowedActions`).
- `npm run validate`, `npm run test:unit`, `npm run prisma:validate`; `test:local:migrations`/`test:local:authorization` khi được phép, nếu không thì CI.
