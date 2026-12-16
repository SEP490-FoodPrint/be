import { mealCodeOf } from "../../utils/school-meal-code";
import type { GetGradeMealTraceabilityRequestDto } from "./meal-traceability.request.dto";
import type {
  SourceFacilityDto,
  GradeMealTraceabilityResponseDto,
  GradeDishTraceDto,
  GradeSupplierDto,
  GradeDeliveryDto,
  GradeDeliveryLotDto,
  GradeBatchDto,
  GradeBatchLotDto,
  GradeAllocationClassDto,
  RetainedSampleDto,
  DeliveryApprovalDto,
} from "./meal-traceability.response.dto";
import {
  mealTraceabilityRepository,
  type MealAllocationTraceRecord,
  type ProgressiveCookingBatchRecord,
  type ProgressiveDayDeliveryRecord,
  type ProgressiveGradeContext,
} from "./meal-traceability.repository";
import { blockchainProofService } from "../blockchain-proof/blockchain-proof.service";
import type { BlockchainProofChainResponseDTO } from "../blockchain-proof/blockchain-proof.response.dto";
import { buildCacheKey, cache } from "../../utils/cache";
import { recordPhotoUrl } from "../../utils/record-photo";
import { HttpError } from "../../utils/http-error";
import {
  DRY_STOCK_INSPECTION_TIERS,
  resolveDeliveryTiers,
  resolveSchoolTiers,
  type DeliveryInspectionRoleCode,
} from "../../constants/delivery-inspection";

/**
 * Trang truy xuất tự kiểm chứng khi mở (specs/verification-differences). Một lượt kiểm
 * chứng của một bữa được dùng chung cho mọi người xem trong khoảng này, để lượt xem của
 * phụ huynh không thành lượt gọi RPC và ghi DB mới.
 */
export const PUBLIC_VERIFY_TTL_SECONDS = 60;

const isChain = (value: unknown): value is BlockchainProofChainResponseDTO =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray((value as { nodes?: unknown }).nodes);

type BatchLot = ProgressiveCookingBatchRecord["cookingBatchLots"][number];
type DeliveryWithMeta = BatchLot["IngredientLot"]["DeliveryItem"]["Delivery"];
type CookingBatchDish = ProgressiveCookingBatchRecord["dishes"][number];

const iso = (value: Date | null | undefined) =>
  value ? value.toISOString() : null;
/** `@db.Date` được lưu tại 00:00 UTC. */
const day = (value: Date | null | undefined) =>
  value ? value.toISOString().slice(0, 10) : null;

function photoUrl(publicId: string | null): string | null {
  try {
    return recordPhotoUrl(publicId);
  } catch {
    return null;
  }
}

/** Cơ sở của lô, nếu không có thì của dòng giao hàng; cơ sở bị ẩn không công khai. */
function resolveSourceFacility(
  facility: {
    id: string;
    name: string;
    facilityCode: string | null;
    address: string | null;
    isVisible: boolean;
  } | null,
  fallbackName: string | null,
  fallbackCode: string | null,
): SourceFacilityDto | null {
  if (facility) {
    return facility.isVisible
      ? {
          id: facility.id,
          name: facility.name,
          facilityCode: facility.facilityCode,
          address: facility.address,
        }
      : null;
  }
  if (fallbackName) {
    return {
      id: null,
      name: fallbackName,
      facilityCode: fallbackCode,
      address: null,
    };
  }
  return null;
}

function sourceFacilityOf(
  lot: BatchLot["IngredientLot"],
): SourceFacilityDto | null {
  const item = lot.DeliveryItem;
  return resolveSourceFacility(
    lot.SourceFacility ?? item.SourceFacility,
    item.sourceFacilityNameSnapshot,
    item.sourceFacilityCodeSnapshot,
  );
}

function deliveryApprovalsOf(
  delivery: DeliveryWithMeta,
): DeliveryApprovalDto[] {
  const inspectionTiers =
    resolveDeliveryTiers(delivery.inspectionRoles) ??
    (delivery.SupplyRequest?.orderType === "DRY_STOCK"
      ? DRY_STOCK_INSPECTION_TIERS
      : resolveSchoolTiers(delivery.School.deliveryInspectionRoles));
  return delivery.deliveryApprovals.map((approval) => {
    const isPrimary =
      inspectionTiers[approval.Role.code as DeliveryInspectionRoleCode] ===
      "PRIMARY";
    return {
      roleCode: approval.Role.code,
      roleName: approval.Role.name,
      decision: approval.decision,
      reason: approval.reason,
      decidedAt: approval.decidedAt.toISOString(),
      photoUrl: isPrimary ? photoUrl(approval.photoPublicId) : null,
      photoHash: isPrimary ? approval.photoHash : null,
    };
  });
}

function ensureSupplierDelivery(
  suppliers: Map<string, GradeSupplierDto>,
  deliveries: Map<string, GradeDeliveryDto>,
  delivery: DeliveryWithMeta,
  mealDate: Date,
): GradeDeliveryDto {
  const supplier = delivery.Supplier;
  let supplierDto = suppliers.get(supplier.id);
  if (!supplierDto) {
    supplierDto = {
      id: supplier.id,
      name: supplier.name,
      taxCode: supplier.taxCode,
      address: supplier.address,
      // Chỉ chứng nhận còn hiệu lực vào ngày phục vụ bữa ăn.
      certifications: supplier.supplierCertifications
        .filter((c) => !c.expiryDate || c.expiryDate >= mealDate)
        .map((c) => ({
          certificationType: c.certificationType,
          certificateNo: c.certificateNo,
          issuedDate: day(c.issuedDate),
          expiryDate: day(c.expiryDate),
        })),
      deliveries: [],
    };
    suppliers.set(supplier.id, supplierDto);
  }

  let deliveryDto = deliveries.get(delivery.id);
  if (!deliveryDto) {
    deliveryDto = {
      id: delivery.id,
      deliveryNo: delivery.deliveryNo,
      status: delivery.status,
      batchNo: delivery.SupplyRequest?.batchNo ?? null,
      orderType: delivery.SupplyRequest?.orderType ?? null,
      vehiclePlate: delivery.vehiclePlate,
      expectedArrivalAt: iso(delivery.expectedArrivalAt),
      arrivedAt: iso(delivery.arrivedAt),
      receivedAt: iso(delivery.receivedAt),
      approvals: deliveryApprovalsOf(delivery),
      lots: [],
    };
    deliveries.set(delivery.id, deliveryDto);
    supplierDto.deliveries.push(deliveryDto);
  }
  return deliveryDto;
}

function appendLotIfMissing(
  deliveryDto: GradeDeliveryDto,
  lot: GradeDeliveryLotDto,
) {
  if (
    !deliveryDto.lots.some((l) => l.ingredientLotId === lot.ingredientLotId)
  ) {
    deliveryDto.lots.push(lot);
  }
}

function retainedSampleOf(cbd: CookingBatchDish): RetainedSampleDto | null {
  // Một mẫu lưu cho mỗi (mẻ, món) — unique trong schema.
  const sample = cbd.retainedFoodSamples[0];
  if (!sample) return null;
  return {
    id: sample.id,
    status: sample.status,
    quantity: sample.quantity === null ? null : Number(sample.quantity),
    unit: sample.unit,
    storageLocation: sample.storageLocation,
    storageUnit: sample.storageUnit,
    photoUrl: photoUrl(sample.photoPublicId),
    photoHash: sample.photoHash,
    sampledAt: sample.sampledAt.toISOString(),
    disposedAt: iso(sample.disposedAt),
  };
}

const earliestOf = (values: (Date | null | undefined)[]) =>
  values
    .filter((v): v is Date => Boolean(v))
    .reduce<Date | null>((min, v) => (!min || v < min ? v : min), null);
const latestOf = (values: (Date | null | undefined)[]) =>
  values
    .filter((v): v is Date => Boolean(v))
    .reduce<Date | null>((max, v) => (!max || v > max ? v : max), null);
const byTime = (a: string | null, b: string | null) =>
  (a ?? "9999").localeCompare(b ?? "9999");

interface DishBuildInput {
  dishId: string;
  dishName: string;
  dishCategory: string | null;
  suppliers: Map<string, GradeSupplierDto>;
  deliveries: Map<string, GradeDeliveryDto>;
  batches: Array<{ cb: ProgressiveCookingBatchRecord; cbd: CookingBatchDish }>;
  allocations: MealAllocationTraceRecord[];
}

function buildDishTraceDto(input: DishBuildInput): GradeDishTraceDto {
  const {
    dishId,
    dishName,
    dishCategory,
    suppliers,
    deliveries,
    batches: batchList,
    allocations,
  } = input;

  const supplierList = Array.from(suppliers.values())
    .map((s) => ({
      ...s,
      deliveries: [...s.deliveries].sort((a, b) =>
        byTime(a.receivedAt, b.receivedAt),
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));

  const batches: GradeBatchDto[] = batchList
    .map(({ cb, cbd }) => ({
      cookingBatchId: cb.id,
      batchCode: cb.batchCode,
      status: cb.status,
      confirmedAt: iso(cb.confirmedAt),
      completedAt: iso(cb.completedAt),
      retainedSample: retainedSampleOf(cbd),
      lots: batchLotsOf(cb, dishId),
    }))
    .sort((a, b) => a.batchCode.localeCompare(b.batchCode));

  const samples = batches
    .map((b) => b.retainedSample)
    .filter((s): s is RetainedSampleDto => Boolean(s));

  const classMap = new Map<string, GradeAllocationClassDto>();
  for (const alloc of allocations) {
    const cls = alloc.DailyMealPortion?.Class as
      { id?: string | null; name?: string | null } | undefined;
    if (!cls?.name) continue;
    const key = cls.id || cls.name;
    const nextDist = iso(alloc.distributedAt);
    const existing = classMap.get(key);
    if (!existing) {
      classMap.set(key, {
        classId: cls.id || key,
        className: cls.name,
        status: (alloc as { status?: string }).status || "ALLOCATED",
        distributedAt: nextDist,
      });
    } else if (
      nextDist &&
      (!existing.distributedAt || nextDist > existing.distributedAt)
    ) {
      existing.distributedAt = nextDist;
    }
  }
  const classes = Array.from(classMap.values()).sort((a, b) =>
    a.className.localeCompare(b.className, "vi"),
  );

  return {
    dishId,
    dishName,
    dishCategory,
    process: {
      receive: Array.from(deliveries.values())
        .map((d) => ({
          deliveryId: d.id,
          deliveryNo: d.deliveryNo,
          supplierName:
            supplierList.find((s) => s.deliveries.some((x) => x.id === d.id))
              ?.name ?? "",
          vehiclePlate: d.vehiclePlate,
          arrivedAt: d.arrivedAt,
          receivedAt: d.receivedAt,
        }))
        .sort((a, b) =>
          byTime(a.arrivedAt ?? a.receivedAt, b.arrivedAt ?? b.receivedAt),
        ),
      prepare: {
        startedAt: iso(earliestOf(batchList.map(({ cb }) => cb.confirmedAt))),
        completedAt: iso(latestOf(batchList.map(({ cb }) => cb.completedAt))),
        batchCount: batchList.length,
      },
      sample: {
        sampledAt: samples.map((s) => s.sampledAt).sort(byTime)[0] ?? null,
        sampleCount: samples.length,
      },
      deliver: {
        allocatedAt: iso(earliestOf(allocations.map((a) => a.allocatedAt))),
        firstDistributedAt: iso(
          earliestOf(allocations.map((a) => a.distributedAt)),
        ),
        lastDistributedAt: iso(
          latestOf(allocations.map((a) => a.distributedAt)),
        ),
        distributed:
          allocations.length > 0 &&
          allocations.every((a) => Boolean(a.distributedAt)),
        classes,
      },
    },
    suppliers: supplierList,
    batches,
  };
}

/**
 * Các lô đã dùng cho một món trong một mẻ nấu. Không truy vấn thêm: quan hệ này
 * đã nằm trong `cookingBatchTraceInclude`, cùng chỗ mà `attachCookingBatchLots`
 * dùng để dựng cây nhà cung cấp.
 *
 * Trước đây trang chỉ nói "mẻ này có mẫu lưu" và, ở một nhánh khác, "nhà cung
 * cấp này đã giao những lô này" — không chỗ nào nối hai việc lại, nên người đọc
 * thấy một mẻ nấu mà không truy được nó dùng lô nào của ai.
 */
function batchLotsOf(
  cb: ProgressiveCookingBatchRecord,
  dishId: string,
): GradeBatchLotDto[] {
  const seen = new Set<string>();
  const lots: GradeBatchLotDto[] = [];
  for (const entry of cb.cookingBatchLots) {
    if (entry.dishId !== dishId) continue;
    const lot = entry.IngredientLot;
    if (seen.has(lot.id)) continue;
    seen.add(lot.id);
    const item = lot.DeliveryItem;
    lots.push({
      ingredientLotId: lot.id,
      lotCode: lot.lotCode,
      ingredientName: item.ingredientNameSnapshot ?? item.Ingredient.name,
      deliveryNo: item.Delivery.deliveryNo,
      supplierName: item.Delivery.Supplier.name,
    });
  }
  return lots.sort((a, b) => a.lotCode.localeCompare(b.lotCode, "vi"));
}

function attachCookingBatchLots(
  dishId: string,
  batchList: Array<{
    cb: ProgressiveCookingBatchRecord;
    cbd: CookingBatchDish;
  }>,
  mealDate: Date,
  suppliers: Map<string, GradeSupplierDto>,
  deliveries: Map<string, GradeDeliveryDto>,
) {
  for (const { cb } of batchList) {
    for (const entry of cb.cookingBatchLots) {
      if (entry.dishId !== dishId) continue;
      const lot = entry.IngredientLot;
      const item = lot.DeliveryItem;
      const deliveryDto = ensureSupplierDelivery(
        suppliers,
        deliveries,
        item.Delivery,
        mealDate,
      );
      appendLotIfMissing(deliveryDto, {
        ingredientLotId: lot.id,
        lotCode: lot.lotCode,
        ingredientName: item.ingredientNameSnapshot ?? item.Ingredient.name,
        manufactureDate: day(lot.manufactureDate),
        expiryDate: day(lot.expiryDate),
        sourceFacility: sourceFacilityOf(lot),
      });
    }
  }
}

/** Món của cả khối khi đã phân bổ suất ăn (`MealAllocation`). */
function gradeDishesOf(
  records: MealAllocationTraceRecord[],
  mealDate: Date,
): GradeDishTraceDto[] {
  type DishAcc = {
    dishId: string;
    dishName: string;
    dishCategory: string | null;
    batches: Map<
      string,
      { cb: ProgressiveCookingBatchRecord; cbd: CookingBatchDish }
    >;
    allocations: Map<string, MealAllocationTraceRecord>;
  };
  const dishes = new Map<string, DishAcc>();

  for (const record of records)
    for (const mab of record.mealAllocationBatches) {
      const cb = mab.CookingBatch;
      const cbd = cb.dishes.find((d) => d.dishId === mab.dishId);
      const dish = cbd?.Dish;
      if (!cbd || !dish) continue;
      let acc = dishes.get(dish.id);
      if (!acc) {
        acc = {
          dishId: dish.id,
          dishName: dish.name,
          dishCategory: dish.schoolCategory?.name ?? null,
          batches: new Map(),
          allocations: new Map(),
        };
        dishes.set(dish.id, acc);
      }
      acc.batches.set(cb.id, { cb, cbd });
      acc.allocations.set(record.id, record);
    }

  return Array.from(dishes.values()).map((acc) => {
    const batchList = Array.from(acc.batches.values());
    const suppliers = new Map<string, GradeSupplierDto>();
    const deliveries = new Map<string, GradeDeliveryDto>();
    attachCookingBatchLots(
      acc.dishId,
      batchList,
      mealDate,
      suppliers,
      deliveries,
    );
    return buildDishTraceDto({
      dishId: acc.dishId,
      dishName: acc.dishName,
      dishCategory: acc.dishCategory,
      suppliers,
      deliveries,
      batches: batchList,
      allocations: Array.from(acc.allocations.values()),
    });
  });
}

function attachMatchingDayDeliveries(
  ingredientIds: Set<string>,
  dayDeliveries: ProgressiveDayDeliveryRecord[],
  mealDate: Date,
  suppliers: Map<string, GradeSupplierDto>,
  deliveries: Map<string, GradeDeliveryDto>,
  lotDeliveries: Map<string, string>,
) {
  if (ingredientIds.size === 0) return;
  for (const del of dayDeliveries) {
    const matchingItems = del.deliveryItems.filter((item) =>
      ingredientIds.has(item.ingredientId),
    );
    if (matchingItems.length === 0) continue;

    const deliveryDto = ensureSupplierDelivery(
      suppliers,
      deliveries,
      del,
      mealDate,
    );
    for (const item of matchingItems) {
      for (const lot of item.ingredientLots) {
        lotDeliveries.set(lot.id, del.id);
        appendLotIfMissing(deliveryDto, {
          ingredientLotId: lot.id,
          lotCode: lot.lotCode,
          ingredientName: item.ingredientNameSnapshot ?? item.Ingredient.name,
          manufactureDate: day(lot.manufactureDate),
          expiryDate: day(lot.expiryDate),
          sourceFacility: resolveSourceFacility(
            lot.SourceFacility ?? item.SourceFacility,
            item.sourceFacilityNameSnapshot,
            item.sourceFacilityCodeSnapshot,
          ),
        });
      }
    }
  }
}

/**
 * Xây dựng dữ liệu từng món khi chưa có `MealAllocation`:
 * xong bước nào (NCC xuất hàng, kiểm nhận, chế biến, lưu mẫu) thì hiển thị ngay bước đó.
 */
function buildProgressiveDishes(
  ctx: ProgressiveGradeContext,
  mealDate: Date,
): {
  dishes: GradeDishTraceDto[];
  extraSubjects: {
    cookingBatchIds: string[];
    sampleIds: string[];
    deliveryIds: string[];
    lotDeliveries: Map<string, string>;
  };
} {
  const dishEntries = new Map<
    string,
    {
      dishId: string;
      dishName: string;
      dishCategory: string | null;
      ingredientIds: Set<string>;
      batches: Map<
        string,
        { cb: ProgressiveCookingBatchRecord; cbd: CookingBatchDish }
      >;
    }
  >();

  for (const mdd of ctx.menuDayDishes) {
    dishEntries.set(mdd.dishId, {
      dishId: mdd.dishId,
      dishName: mdd.dishName,
      dishCategory: mdd.dishCategory,
      ingredientIds: new Set(mdd.ingredientIds),
      batches: new Map(),
    });
  }

  for (const cb of ctx.cookingBatches) {
    for (const cbd of cb.dishes) {
      if (!cbd.Dish) continue;
      let entry = dishEntries.get(cbd.dishId);
      if (!entry) {
        entry = {
          dishId: cbd.dishId,
          dishName: cbd.Dish.name,
          dishCategory: cbd.Dish.schoolCategory?.name ?? null,
          ingredientIds: new Set(),
          batches: new Map(),
        };
        dishEntries.set(cbd.dishId, entry);
      }
      entry.batches.set(cb.id, { cb, cbd });
    }
  }

  const cookingBatchIds = new Set<string>();
  const sampleIds = new Set<string>();
  const deliveryIds = new Set<string>();
  const lotDeliveries = new Map<string, string>();

  const dishes = Array.from(dishEntries.values()).map((entry) => {
    const batchList = Array.from(entry.batches.values());
    const suppliers = new Map<string, GradeSupplierDto>();
    const deliveries = new Map<string, GradeDeliveryDto>();

    if (batchList.length > 0) {
      attachCookingBatchLots(
        entry.dishId,
        batchList,
        mealDate,
        suppliers,
        deliveries,
      );
      for (const { cb, cbd } of batchList) {
        cookingBatchIds.add(cb.id);
        for (const s of cbd.retainedFoodSamples) {
          sampleIds.add(s.id);
        }
        for (const lot of cb.cookingBatchLots) {
          lotDeliveries.set(
            lot.ingredientLotId,
            lot.IngredientLot.DeliveryItem.Delivery.id,
          );
        }
      }
    }

    // Gắn thêm các đơn giao hàng trong ngày theo nguyên liệu của món khi chưa tạo mẻ nấu
    if (batchList.length === 0) {
      attachMatchingDayDeliveries(
        entry.ingredientIds,
        ctx.deliveries,
        mealDate,
        suppliers,
        deliveries,
        lotDeliveries,
      );
    }

    for (const delId of deliveries.keys()) {
      deliveryIds.add(delId);
    }

    return buildDishTraceDto({
      dishId: entry.dishId,
      dishName: entry.dishName,
      dishCategory: entry.dishCategory,
      suppliers,
      deliveries,
      batches: batchList,
      allocations: [],
    });
  });

  return {
    dishes,
    extraSubjects: {
      cookingBatchIds: Array.from(cookingBatchIds),
      sampleIds: Array.from(sampleIds),
      deliveryIds: Array.from(deliveryIds),
      lotDeliveries,
    },
  };
}

export const mealTraceabilityService = {
  /**
   * Truy xuất chung một bữa của cả khối: món nào, nguyên liệu do nhà cung cấp
   * nào giao, các mốc phục vụ và chuỗi bằng chứng blockchain của khối.
   * Hỗ trợ hiển thị lũy tiến theo từng bước đã thực hiện (kể cả khi chưa phân bổ).
   */
  async getGradeMealTraceability(
    query: GetGradeMealTraceabilityRequestDto,
  ): Promise<GradeMealTraceabilityResponseDto | null> {
    const records = await mealTraceabilityRepository.findGradeAllocationRecords(
      {
        gradeId: query.gradeId,
        date: query.date,
        mealType: query.mealType,
        schoolCode: query.schoolCode,
      },
    );
    const first = records[0];
    const mealType = first
      ? mealCodeOf(first.DailyMealPortion)
      : query.mealType;

    let school: {
      id: string;
      name: string;
      code: string | null;
      address: string | null;
    };
    let gradeName: string | null;
    let mealName: string | null;
    let dishes: GradeDishTraceDto[];
    let extraSubjects:
      | {
          cookingBatchIds: string[];
          sampleIds: string[];
          deliveryIds: string[];
          lotDeliveries: Map<string, string>;
        }
      | undefined;

    if (first) {
      const klass = first.DailyMealPortion.Class;
      school = klass.School;
      gradeName = klass.grade?.name ?? null;
      mealName = first.DailyMealPortion.schoolMeal.name ?? null;
      dishes = gradeDishesOf(records, first.DailyMealPortion.mealDate);
    } else {
      const ctx = await mealTraceabilityRepository.findProgressiveGradeContext({
        gradeId: query.gradeId,
        date: query.date,
        mealType: query.mealType,
        schoolCode: query.schoolCode,
      });
      if (
        !ctx ||
        (ctx.menuDayDishes.length === 0 && ctx.cookingBatches.length === 0)
      ) {
        return null;
      }
      school = ctx.school;
      gradeName = ctx.grade.name;
      mealName = ctx.mealName ?? null;
      const progressive = buildProgressiveDishes(
        ctx,
        new Date(`${query.date}T00:00:00.000Z`),
      );
      dishes = progressive.dishes;
      extraSubjects = progressive.extraSubjects;
    }

    let blockchainProof = null;
    let blockchainProofError: string | null = null;
    try {
      const subjects = {
        schoolId: school.id,
        gradeId: query.gradeId,
        date: query.date,
        mealType,
        ...(extraSubjects ? { extraSubjects } : {}),
      };
      blockchainProof = query.verify
        ? await cache.getOrSet({
            // Trường lấy từ dữ liệu (không từ client) cùng mọi tham số truy vấn;
            // `extraSubjects` suy ra từ chính các tham số đó.
            key: buildCacheKey("meal-traceability:verified-chain", {
              schoolId: school.id,
              gradeId: query.gradeId,
              date: query.date,
              mealType,
            }),
            ttlSeconds: PUBLIC_VERIFY_TTL_SECONDS,
            load: () =>
              blockchainProofService.publicGradeMealChain(subjects, true),
            isValid: isChain,
          })
        : await blockchainProofService.publicGradeMealChain(subjects, false);
    } catch (error) {
      blockchainProofError =
        error instanceof HttpError
          ? error.message
          : "Không tải được chuỗi bằng chứng blockchain";
    }

    return {
      school: {
        id: school.id,
        name: school.name,
        code: school.code,
        address: school.address,
      },
      grade: { id: query.gradeId, name: gradeName },
      meal: { mealDate: query.date, mealType, mealName },
      dishes,
      blockchainProof,
      blockchainProofError,
    };
  },
};
