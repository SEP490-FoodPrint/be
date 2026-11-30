# Kế hoạch kỹ thuật: Truy xuất lũy tiến & Mã trường chuẩn

Branch: `feat/traceability-ux-progressive-flow`

## Thay đổi chính

1. **Truy xuất lũy tiến theo từng chặng (`src/modules/meal-traceability/`, `src/modules/blockchain-proof/`)**:
   - Bổ sung `findProgressiveGradeContext` trong `meal-traceability.repository.ts` để truy vấn `SchoolGrade`, `MenuDayDish`, `CookingBatch` và `Delivery` trong ngày khi chưa có `MealAllocation`.
   - Hợp nhất logic dựng `GradeDishTraceDto` trong `meal-traceability.service.ts` cho cả luồng đã phân bổ và luồng lũy tiến; bổ sung `batchNo`, `orderType` vào DTO giao hàng.
   - Mở rộng `blockchainProofService.publicGradeMealChain` nhận thêm `extraSubjects` để tải đầy đủ bằng chứng blockchain cho các chặng đã ghi nhận trước bước phân bổ.

2. **Chuẩn hóa sinh mã trường (`src/utils/school-code.ts`, `src/modules/auth/onboarding.repository.ts`)**:
   - Thêm `generateBaseSchoolCode`, `pickUniqueSchoolCode`, `resolveSchoolCodeForCreate`.
   - Gắn vào `onboardingRepository.createSchool` để cấp mã duy nhất khi duyệt hồ sơ trường học.

3. **Kiểm tra & Dữ liệu**:
   - Không thay đổi schema Prisma hay migration.
   - Bổ sung unit test tại `tests/meal-traceability.test.ts` và `tests/school-code.test.ts`.
