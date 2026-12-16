import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { getGradeMealTraceabilitySchema } from "../src/modules/meal-traceability/meal-traceability.validation";
import {
  mealTraceabilityService,
  PUBLIC_VERIFY_TTL_SECONDS,
} from "../src/modules/meal-traceability/meal-traceability.service";
import { buildCacheKey, cache } from "../src/utils/cache";
import {
  mealTraceabilityRepository,
  type MealAllocationTraceRecord,
} from "../src/modules/meal-traceability/meal-traceability.repository";
import { blockchainProofService } from "../src/modules/blockchain-proof/blockchain-proof.service";
import { documentStorage } from "../src/utils/onboarding-documents";
import { ROLES } from "../src/constants/roles";

void describe("getGradeMealTraceabilitySchema validation", () => {
  const base = {
    gradeId: "123e4567-e89b-12d3-a456-426614174000",
    date: "2026-11-16",
    mealType: "LUNCH",
  };

  void it("accepts a full grade/date/meal key with schoolCode and verify", () => {
    const result = getGradeMealTraceabilitySchema.safeParse({
      ...base,
      schoolCode: "TH-001",
      verify: "true",
    });
    assert.equal(result.success, true);
    assert.equal(result.success && result.data.verify, true);
  });

  void it("rejects a missing or invalid key part", () => {
    for (const invalid of [
      { date: base.date, mealType: base.mealType },
      { ...base, gradeId: "grade-1" },
      { ...base, date: "16/11/2026" },
      { ...base, date: "2026-02-30" },
      { ...base, mealType: "meal_3" },
      { ...base, verify: "yes" },
      { ...base, classId: base.gradeId },
    ]) {
      assert.equal(
        getGradeMealTraceabilitySchema.safeParse(invalid).success,
        false,
      );
    }
  });

  void it("TC19-29 accepts MEAL_3 and reports the field for meal_3", () => {
    const accepted = getGradeMealTraceabilitySchema.parse({
      ...base,
      mealType: "MEAL_3",
    });
    assert.equal(accepted.mealType, "MEAL_3");
    const rejected = getGradeMealTraceabilitySchema.safeParse({
      ...base,
      mealType: "meal_3",
    });
    assert.deepEqual(
      rejected.error?.issues.map(({ path, message }) => ({ path, message })),
      [{ path: ["mealType"], message: "Mã bữa ăn không hợp lệ" }],
    );
  });
});

void it("TC19-28 returns the school meal code on an allocation", async (context) => {
  const date = "2026-11-18";
  const gradeId = "123e4567-e89b-12d3-a456-426614174000";
  context.mock.method(
    mealTraceabilityRepository,
    "findGradeAllocationRecords",
    () =>
      Promise.resolve([
        {
          DailyMealPortion: {
            mealDate: new Date(date),
            mealType: "LUNCH",
            schoolMeal: { code: "MEAL_3", name: "Bữa sáng" },
            Class: {
              School: { id: "s1", name: "School 1", code: "S1", address: null },
              grade: { name: "Grade 1" },
            },
          },
          mealAllocationBatches: [],
        },
      ]),
  );
  context.mock.method(blockchainProofService, "publicGradeMealChain", () =>
    Promise.resolve(null),
  );
  const result = await mealTraceabilityService.getGradeMealTraceability({
    gradeId,
    date,
    mealType: "LUNCH",
  });
  assert.equal(result?.meal.mealType, "MEAL_3");
  assert.equal(result?.meal.mealName, "Bữa sáng");
});

// specs/verification-differences: the page verifies on open, so one verified chain is shared.
void it("verify=true reads the chain through a short shared cache keyed by school and meal", async (context) => {
  const date = "2026-11-18";
  const gradeId = "123e4567-e89b-12d3-a456-426614174000";
  context.mock.method(
    mealTraceabilityRepository,
    "findGradeAllocationRecords",
    () =>
      Promise.resolve([
        {
          DailyMealPortion: {
            mealDate: new Date(date),
            mealType: "LUNCH",
            schoolMeal: { code: "LUNCH", name: "Bữa trưa" },
            Class: {
              School: { id: "s1", name: "School 1", code: "S1", address: null },
              grade: { name: "Grade 1" },
            },
          },
          mealAllocationBatches: [],
        },
      ]),
  );
  const chain = { nodes: [], steps: {}, verification: {} };
  const verifyFlags: boolean[] = [];
  context.mock.method(
    blockchainProofService,
    "publicGradeMealChain",
    (_query: unknown, verify: boolean) => {
      verifyFlags.push(verify);
      return Promise.resolve(chain);
    },
  );
  const cached: { key: string; ttlSeconds: number }[] = [];
  context.mock.method(
    cache,
    "getOrSet",
    async (options: {
      key: string;
      ttlSeconds: number;
      load: () => Promise<unknown>;
    }) => {
      cached.push({ key: options.key, ttlSeconds: options.ttlSeconds });
      return options.load();
    },
  );

  const query = { gradeId, date, mealType: "LUNCH" };
  const plain = await mealTraceabilityService.getGradeMealTraceability(query);
  assert.equal(cached.length, 0, "a plain view does not touch the cache");
  assert.equal(plain?.blockchainProof, chain);

  const verified = await mealTraceabilityService.getGradeMealTraceability({
    ...query,
    verify: true,
  });
  assert.equal(verified?.blockchainProof, chain);
  assert.deepEqual(verifyFlags, [false, true]);
  assert.deepEqual(cached, [
    {
      key: buildCacheKey("meal-traceability:verified-chain", {
        schoolId: "s1",
        gradeId,
        date,
        mealType: "LUNCH",
      }),
      ttlSeconds: PUBLIC_VERIFY_TTL_SECONDS,
    },
  ]);
  assert.equal(PUBLIC_VERIFY_TTL_SECONDS, 60);
});

void describe("primary inspection photo in meal traceability", () => {
  const kitchen = ROLES.SCHOOL_KITCHEN_STAFF;
  const warehouse = ROLES.INGREDIENT_MANAGEMENT;
  const nutrition = ROLES.SCHOOL_NUTRITION_OFFICER;
  const parents = ROLES.PARENTS_COMMITTEE;
  const inspectedAt = new Date("2026-11-18T01:00:00.000Z");
  const tiers = (primary: string) =>
    [kitchen, warehouse, nutrition].map((code) => ({
      tier: code === primary ? "PRIMARY" : "OPTIONAL",
      Role: { code },
    }));
  const approvals = [kitchen, parents, nutrition, warehouse].map((code) => ({
    Role: { code, name: code },
    decision: "APPROVE",
    reason: null,
    decidedAt: inspectedAt,
    photoPublicId: `inspection/${code}.png`,
    photoHash: "a".repeat(64),
  }));

  async function readApprovals(
    context: TestContext,
    overrides: Record<string, unknown> = {},
  ) {
    const delivery = {
      id: "delivery-1",
      deliveryNo: "FP-DE-12345",
      status: "RECEIVED",
      receivedAt: inspectedAt,
      Supplier: {
        id: "supplier-1",
        name: "Supplier",
        supplierCertifications: [],
      },
      SupplyRequest: { orderType: "DIRECT_USE", batchNo: 1 },
      inspectionRoles: [],
      School: { deliveryInspectionRoles: tiers(warehouse) },
      deliveryApprovals: approvals,
      ...overrides,
    };
    const record = {
      id: "allocation-1",
      allocatedAt: inspectedAt,
      distributedAt: inspectedAt,
      DailyMealPortion: {
        mealDate: new Date("2026-11-18T00:00:00.000Z"),
        schoolMeal: { code: "LUNCH", name: "Bữa trưa" },
        Class: {
          grade: { name: "Grade 1" },
          School: { id: "school-1", name: "School 1", code: "FP-SCHOOL-01" },
        },
      },
      mealAllocationBatches: [
        {
          dishId: "dish-1",
          CookingBatch: {
            id: "batch-1",
            batchCode: "FP-CB-00021",
            status: "COMPLETED",
            dishes: [
              {
                dishId: "dish-1",
                Dish: { id: "dish-1", name: "Rice", schoolCategory: null },
                retainedFoodSamples: [],
              },
            ],
            cookingBatchLots: [
              {
                dishId: "dish-1",
                quantityUsed: 1,
                unit: "kg",
                IngredientLot: {
                  id: "lot-1",
                  lotCode: "LOT-1",
                  DeliveryItem: {
                    Ingredient: { name: "Rice" },
                    Delivery: delivery,
                  },
                },
              },
            ],
          },
        },
      ],
    } as unknown as MealAllocationTraceRecord;
    context.mock.method(
      mealTraceabilityRepository,
      "findGradeAllocationRecords",
      () => Promise.resolve([record]),
    );
    context.mock.method(blockchainProofService, "publicGradeMealChain", () =>
      Promise.reject(
        new Error("Blockchain unavailable in this database-free test"),
      ),
    );
    context.mock.method(
      documentStorage,
      "download",
      (document: { publicId: string }) =>
        `https://example.test/${document.publicId}`,
    );
    const result = await mealTraceabilityService.getGradeMealTraceability({
      gradeId: "123e4567-e89b-12d3-a456-426614174000",
      date: "2026-11-18",
      mealType: "LUNCH",
    });
    assert.ok(result);
    return result.dishes[0].suppliers[0].deliveries[0].approvals;
  }

  for (const primary of [warehouse, nutrition]) {
    void it(`uses school configuration for ${primary} without dropping decisions`, async (context) => {
      const result = await readApprovals(context, {
        School: { deliveryInspectionRoles: tiers(primary) },
      });
      assert.equal(result.length, approvals.length);
      assert.deepEqual(
        result.filter((approval) => approval.photoUrl).map((a) => a.roleCode),
        [primary],
      );
      for (const approval of result) {
        assert.equal(approval.decision, "APPROVE");
        assert.equal(approval.decidedAt, inspectedAt.toISOString());
        assert.equal(
          approval.photoHash,
          approval.roleCode === primary ? "a".repeat(64) : null,
        );
      }
    });
  }

  void it("keeps the delivery snapshot primary after school configuration changes", async (context) => {
    const result = await readApprovals(context, {
      inspectionRoles: tiers(kitchen),
    });
    assert.deepEqual(
      result.filter((approval) => approval.photoUrl).map((a) => a.roleCode),
      [kitchen],
    );
  });

  void it("does not substitute another role's photo when the primary has none", async (context) => {
    const result = await readApprovals(context, {
      deliveryApprovals: approvals.map((approval) =>
        approval.Role.code === warehouse
          ? { ...approval, photoPublicId: null, photoHash: null }
          : approval,
      ),
    });
    assert.ok(result.every((a) => a.photoUrl === null && a.photoHash === null));
  });

  void it("uses the default kitchen primary when the school has no configuration", async (context) => {
    const result = await readApprovals(context, {
      School: { deliveryInspectionRoles: [] },
    });
    assert.deepEqual(
      result.filter((approval) => approval.photoUrl).map((a) => a.roleCode),
      [kitchen],
    );
  });

  void it("keeps warehouse as primary for dry-stock orders without a snapshot", async (context) => {
    const result = await readApprovals(context, {
      SupplyRequest: { orderType: "DRY_STOCK", batchNo: null },
      School: { deliveryInspectionRoles: tiers(kitchen) },
    });
    assert.deepEqual(
      result.filter((approval) => approval.photoUrl).map((a) => a.roleCode),
      [warehouse],
    );
  });
});

void describe("progressive meal traceability before allocation", () => {
  void it("returns stage 1-2 delivery data and blockchain proofs even without cooking batches or allocations", async (context) => {
    context.mock.method(
      mealTraceabilityRepository,
      "findGradeAllocationRecords",
      () => Promise.resolve([]),
    );
    context.mock.method(
      mealTraceabilityRepository,
      "findProgressiveGradeContext",
      () =>
        Promise.resolve({
          school: {
            id: "school-1",
            name: "Trường Tiểu học Minh Khai",
            code: "thminhkhai",
            address: null,
          },
          grade: { id: "grade-1", name: "Khối 1" },
          mealName: "Bữa trưa",
          menuDayDishes: [
            {
              dishId: "dish-1",
              dishName: "Thịt kho trứng",
              dishCategory: "Món mặn",
              ingredientIds: ["ing-1"],
            },
          ],
          cookingBatches: [],
          deliveries: [
            {
              id: "del-1",
              deliveryNo: "FP-DE-10001",
              status: "IN_TRANSIT",
              vehiclePlate: "29C-123.45",
              expectedArrivalAt: new Date("2026-11-30T01:00:00.000Z"),
              arrivedAt: null,
              receivedAt: null,
              Supplier: {
                id: "sup-1",
                name: "NCC Thực Phẩm Sạch",
                taxCode: "0101234567",
                address: "Hà Nội",
                supplierCertifications: [],
              },
              SupplyRequest: { batchNo: 1, orderType: "DIRECT_USE" },
              inspectionRoles: [],
              School: { deliveryInspectionRoles: [] },
              deliveryApprovals: [],
              deliveryItems: [
                {
                  ingredientId: "ing-1",
                  ingredientNameSnapshot: "Thịt lợn",
                  sourceFacilityNameSnapshot: "Trang trại Ba Vì",
                  sourceFacilityCodeSnapshot: "FP-SF-001",
                  Ingredient: { id: "ing-1", name: "Thịt lợn" },
                  SourceFacility: null,
                  ingredientLots: [
                    {
                      id: "lot-1",
                      lotCode: "FP-LO-00011",
                      manufactureDate: null,
                      expiryDate: null,
                      SourceFacility: null,
                    },
                  ],
                },
              ],
            },
          ],
        } as unknown as Awaited<
          ReturnType<
            typeof mealTraceabilityRepository.findProgressiveGradeContext
          >
        >),
    );

    let capturedExtra: unknown = null;
    context.mock.method(
      blockchainProofService,
      "publicGradeMealChain",
      (arg: { extraSubjects?: unknown }) => {
        capturedExtra = arg.extraSubjects;
        return Promise.resolve({
          mealAllocationId: null,
          schoolId: "school-1",
          date: "2026-11-30",
          meal: {
            gradeId: "grade-1",
            gradeName: "Khối 1",
            mealType: "LUNCH",
            portions: 0,
            status: "PLANNED",
            distributedAt: null,
            classes: [],
          },
          steps: {
            deliveries: [],
            cookingBatches: [],
            retainedSamples: [],
            distribution: { recordId: null },
          },
          intact: true,
          nodes: [
            {
              id: "proof-1",
              kind: "delivery-declarations",
              recordId: "del-1",
              version: 1,
              eventType: "DECLARED",
              dataHash: "0x" + "a".repeat(64),
              transactionStatus: "CONFIRMED",
              transactionHash: "0x" + "b".repeat(64),
              blockNumber: 123,
              explorerUrl:
                "https://sepolia.etherscan.io/tx/0x" + "b".repeat(64),
              recordedAt: "2026-11-30T00:30:00.000Z",
              verificationStatus: "NOT_VERIFIED",
              verificationResult: null,
              verifiedAt: null,
              createdAt: "2026-11-30T00:29:00.000Z",
              lastError: null,
              links: [],
            },
          ],
        });
      },
    );

    const result = await mealTraceabilityService.getGradeMealTraceability({
      gradeId: "123e4567-e89b-12d3-a456-426614174000",
      date: "2026-11-30",
      mealType: "LUNCH",
    });

    assert.ok(result);
    assert.equal(result.dishes.length, 1);
    assert.equal(result.dishes[0].dishName, "Thịt kho trứng");
    assert.equal(
      result.dishes[0].suppliers[0].deliveries[0].deliveryNo,
      "FP-DE-10001",
    );
    assert.equal(result.dishes[0].batches.length, 0);
    assert.equal(result.dishes[0].process.deliver.distributed, false);
    assert.deepEqual((capturedExtra as { deliveryIds: string[] }).deliveryIds, [
      "del-1",
    ]);
    assert.equal(result.blockchainProof?.nodes.length, 1);
  });
});

// specs/grade-batch-lots: trang truy xuất cho thấy "mẻ này có mẫu lưu" ở một
// nhánh và "nhà cung cấp này đã giao những lô này" ở nhánh khác, nhưng không
// chỗ nào nối hai việc. Người đọc thấy một mẻ nấu mà không truy được nó dùng lô
// nào của ai.
void it("mẻ nấu nói ra các lô đã dùng, kèm phiếu giao và nhà cung cấp", async (context) => {
  const at = new Date("2026-11-18T03:00:00.000Z");
  const lotOf = (id: string, code: string, ingredient: string) => ({
    dishId: "dish-1",
    quantityUsed: 1,
    unit: "kg",
    IngredientLot: {
      id,
      lotCode: code,
      DeliveryItem: {
        Ingredient: { name: ingredient },
        Delivery: {
          id: "delivery-1",
          deliveryNo: "FP-DE-12345",
          status: "RECEIVED",
          receivedAt: at,
          Supplier: {
            id: "supplier-1",
            name: "Rau Sạch",
            supplierCertifications: [],
          },
          SupplyRequest: { orderType: "DIRECT_USE", batchNo: 1 },
          inspectionRoles: [],
          School: { deliveryInspectionRoles: [] },
          deliveryApprovals: [],
        },
      },
    },
  });
  const record = {
    id: "allocation-1",
    portions: 10,
    status: "DISTRIBUTED",
    allocatedAt: at,
    distributedAt: at,
    DailyMealPortion: {
      mealDate: new Date("2026-11-18T00:00:00.000Z"),
      schoolMeal: { code: "LUNCH", name: "Bữa trưa" },
      Class: {
        grade: { name: "Grade 1" },
        School: { id: "school-1", name: "School 1", code: "FP-SCHOOL-01" },
      },
    },
    mealAllocationBatches: [
      {
        dishId: "dish-1",
        CookingBatch: {
          id: "batch-1",
          batchCode: "FP-CB-00021",
          status: "COMPLETED",
          dishes: [
            {
              dishId: "dish-1",
              Dish: { id: "dish-1", name: "Canh cải", schoolCategory: null },
              retainedFoodSamples: [],
            },
          ],
          cookingBatchLots: [
            lotOf("lot-2", "LOT-B", "Cải ngọt"),
            lotOf("lot-1", "LOT-A", "Thịt lợn"),
            // Cùng một lô ghi hai dòng (hai lần thêm nguyên liệu) chỉ hiện một lần.
            lotOf("lot-1", "LOT-A", "Thịt lợn"),
            // Lô của món khác không được lẫn vào mẻ của món này.
            { ...lotOf("lot-9", "LOT-Z", "Gạo"), dishId: "dish-9" },
          ],
        },
      },
    ],
  } as unknown as MealAllocationTraceRecord;

  context.mock.method(
    mealTraceabilityRepository,
    "findGradeAllocationRecords",
    () => Promise.resolve([record]),
  );
  context.mock.method(blockchainProofService, "publicGradeMealChain", () =>
    Promise.reject(
      new Error("Blockchain unavailable in this database-free test"),
    ),
  );

  const result = await mealTraceabilityService.getGradeMealTraceability({
    gradeId: "123e4567-e89b-12d3-a456-426614174000",
    date: "2026-11-18",
    mealType: "LUNCH",
  });
  assert.ok(result);
  const batch = result.dishes[0].batches[0];
  assert.deepEqual(
    batch.lots.map((lot) => [
      lot.lotCode,
      lot.ingredientName,
      lot.deliveryNo,
      lot.supplierName,
    ]),
    [
      ["LOT-A", "Thịt lợn", "FP-DE-12345", "Rau Sạch"],
      ["LOT-B", "Cải ngọt", "FP-DE-12345", "Rau Sạch"],
    ],
  );
  // Không mang khối lượng: trang này để truy nguồn gốc, định lượng từng lô cho
  // từng mẻ là số liệu vận hành (BC-05 Q4).
  assert.deepEqual(Object.keys(batch.lots[0]).sort(), [
    "deliveryNo",
    "ingredientLotId",
    "ingredientName",
    "lotCode",
    "supplierName",
  ]);
  assert.deepEqual(result.dishes[0].process.deliver.classes, []);
});

void it("process.deliver.classes lists classes without exposing portion counts", async (context) => {
  const date = "2026-11-18";
  const gradeId = "123e4567-e89b-12d3-a456-426614174000";
  const dishObj = {
    id: "dish-1",
    name: "Thịt kho",
    schoolCategory: null,
  };
  context.mock.method(
    mealTraceabilityRepository,
    "findGradeAllocationRecords",
    () =>
      Promise.resolve([
        {
          id: "alloc-1",
          status: "DISTRIBUTED",
          allocatedAt: new Date("2026-11-18T03:00:00.000Z"),
          distributedAt: new Date("2026-11-18T04:15:00.000Z"),
          totalPortions: 35,
          DailyMealPortion: {
            mealDate: new Date(date),
            mealType: "LUNCH",
            schoolMeal: { code: "LUNCH", name: "Bữa trưa" },
            Class: {
              id: "cls-2a",
              name: "2A",
              School: { id: "s1", name: "School 1", code: "S1", address: null },
              grade: { name: "Khối 2" },
            },
          },
          mealAllocationBatches: [
            {
              dishId: "dish-1",
              CookingBatch: {
                id: "cb-1",
                batchCode: "CB-01",
                status: "COMPLETED",
                confirmedAt: null,
                completedAt: null,
                dishes: [
                  {
                    dishId: "dish-1",
                    Dish: dishObj,
                    retainedFoodSamples: [],
                  },
                ],
                cookingBatchLots: [],
              },
            },
          ],
        },
      ]),
  );
  context.mock.method(blockchainProofService, "publicGradeMealChain", () =>
    Promise.resolve(null),
  );
  const res = await mealTraceabilityService.getGradeMealTraceability({
    gradeId,
    date,
    mealType: "LUNCH",
  });
  assert.deepEqual(res?.dishes[0].process.deliver.classes, [
    {
      classId: "cls-2a",
      className: "2A",
      status: "DISTRIBUTED",
      distributedAt: "2026-11-18T04:15:00.000Z",
    },
  ]);
});
