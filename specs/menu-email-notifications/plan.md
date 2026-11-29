# Implementation Plan: Email luồng thực đơn

**Branch**: `feat/menu-email-notifications` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md)

## Summary

Ghi email thực đơn vào EmailOutbox trong transaction nghiệp vụ. Dùng worker hiện hành để gửi sau commit và retry; khóa sự kiện unique ngăn lặp qua retry/khởi động lại. Gom submit theo tuần; quyết định báo dinh dưỡng và bếp; lịch nhắc báo thêm BGH.

## Technical Context

TypeScript strict/CommonJS, Node 24, Prisma/PostgreSQL, BullMQ/Redis, Resend, Node test runner. Không thêm dependency hoặc endpoint. Thêm một cột nullable unique và mở rộng CHECK nguồn của EmailOutbox bằng migration mới; không áp migration trong tác vụ.

## Constitution Check

I PASS: query/persistence trong menu-notification.repository.ts, service render/orchestrate; DTO nội bộ tách file. II PASS: scope school + role/quyền hiệu lực trừ denial. III PASS: migration mới, không chạy DDL trên DB thành viên/Azure. IV PASS: outbox cùng transaction; không mạng trong transaction, không flush Redis. V PASS: HTTP DTO/envelope giữ nguyên. VI PASS: spec/plan/tasks cùng feature. VII PASS: outbox hạ tầng không phải danh sách nghiệp vụ mới, giữ UUID nội bộ. Kiểm tra lại sau thiết kế: PASS, không có ngoại lệ.

## Project Structure

- `src/modules/menu-notification/{menu-notification.service.ts,menu-notification.repository.ts,menu-notification.request.dto.ts,menu-notification.response.dto.ts}`.
- `src/modules/menu/menu.service.ts`, `src/modules/menu-approval/menu-approval.service.ts`: gọi enqueue trong transaction.
- `prisma/schema.prisma`, migration mới; `src/utils/email-outbox.ts`, `src/scripts/email-outbox.ts`: nhận diện nguồn menu, giữ các nguồn cũ.
- `tests/menu-notification.test.ts`, `tests/menu-create-allergies.test.ts`, `tests/menu-weekly-approval.test.ts`, `tests/registration-review.test.ts`, `tests/migrations.test.ts`.

## Validation

Prisma validate/generate, lint, format, typecheck/build, toàn bộ unit; bổ sung kiểm thử dedupe/retry, recipient scope, nhóm submit và hooks transaction. Kiểm thử migration trên PostgreSQL disposable ghi hướng dẫn riêng, không tự thực thi. Spec gate đối chiếu working tree vì chưa có yêu cầu commit.

## Complexity Tracking

Không có vi phạm. Script setup-plan Bash không truy cập được đường dẫn sandbox Windows; dùng template đã đọc và tạo artifact tương đương bằng file API trong workspace.
