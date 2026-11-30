# Tasks: feat/traceability-ux-progressive-flow

- [x] T001: Bổ sung `batchNo` và `orderType` vào `meal-traceability.response.dto.ts`, repository và service.
- [x] T002: Giữ ảnh kiểm nhận theo vai trò `PRIMARY` tại `meal-traceability.service.ts` và bổ sung test.
- [x] T003: Hỗ trợ truy xuất lũy tiến từng bước (`findProgressiveGradeContext`, `buildProgressiveDishes`, `extraSubjects` ở `publicGradeMealChain`).
- [x] T004: Tạo tiện ích `src/utils/school-code.ts` và tích hợp vào `onboardingRepository.createSchool`.
- [x] T005: Chạy `npm run typecheck`, unit test (`school-code.test.ts`, `meal-traceability.test.ts`, `onboarding.test.ts`, `blockchain-proof.test.ts`, `organization.test.ts`), ESLint và Prettier.
