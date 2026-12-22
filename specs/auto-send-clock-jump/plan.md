# Implementation Plan: Nhập tự động hẹn lại khi giờ máy bị chỉnh

**Branch**: `fix/auto-send-clock-jump` | **Spec**: [spec.md](./spec.md)

1. `src/modules/supply-order/auto-send.runtime.ts`: `CLOCK_CHECK_MS`, `CLOCK_JUMP_TOLERANCE_MS`, `clockJumped`; dependency `setInterval`, `monotonic`; nhịp so giờ trong `startAutoSendRuntime`.
2. `tests/auto-send.test.ts`: test runtime khi giờ máy bị chỉnh và `clockJumped`.
