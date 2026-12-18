import { mealCodeOf } from "../../utils/school-meal-code";
import { portionsOrNull } from "../../utils/portions";
import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import { queueAllocationDraft } from "../meal-allocation/material-allocation-runtime";
import { recordPhotoUrl, type RecordPhoto } from "../../utils/record-photo";
import {
  assertPermission,
  withSchoolTransaction,
} from "../../utils/authorization";
import { getPrisma } from "../../utils/database";
import {
  blockchainProofService,
  recordSeal,
  type ProofRef,
} from "../blockchain-proof/blockchain-proof.service";
import { HttpError } from "../../utils/http-error";
import { formatStorageUnitLabel } from "../../utils/storage-unit-label";
import { isSampleSealed, sealedError } from "../blockchain-proof/sealed-record";
import { listScopes } from "../../utils/resource-access";
import { countUnitSampleAmount } from "../kitchen/sample-planner";
import { resolveMeasurementUnit } from "../measurement-unit/measurement-unit.service";
import { organizationRepository } from "../organization/organization.repository";
import { minimumSampleQuantityError } from "./retained-sample.validation";
import type {
  FoodSampleInput,
  SampleDisposalInput,
  RetainedSampleListQuery,
} from "./retained-sample.request.dto";
import type {
  RetainedSampleResponseDTO,
  RetainedSampleListResponseDTO,
} from "./retained-sample.response.dto";
import {
  createRetainedSampleRepository,
  type ListReader,
  type SampleRow,
} from "./retained-sample.repository";

function mapSample(row: SampleRow): RetainedSampleResponseDTO {
  return {
    id: row.id,
    cookingBatchId: row.cookingBatchId,
    dishId: row.dishId,
    recordedByUserId: row.recordedByUserId,
    sampledAt: row.sampledAt.toISOString(),
    expiresAt: new Date(row.sampledAt.getTime() + 24 * 3600000).toISOString(),
    quantity: row.quantity?.toString() ?? null,
    unit: row.unit,
    storageLocation: row.storageLocation,
    storageUnitId: row.storageUnitId,
    storageUnitName: row.storageUnit?.name ?? null,
    photoUrl: recordPhotoUrl(row.photoPublicId),
    status: row.status,
    disposedAt: row.disposedAt?.toISOString() ?? null,
    disposalNote: row.disposalNote,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    seal: recordSeal(
      isSampleSealed(row.status),
      row.blockchainProofs,
      "RETAINED_SAMPLE",
    ),
    CookingBatch: {
      batchCode: row.CookingBatch.batchCode,
      mealType: mealCodeOf(row.CookingBatch),
      mealName: row.CookingBatch.schoolMeal.name ?? null,
      plannedPortions: portionsOrNull(row.CookingBatchDish.plannedPortions),
      BatchGroup: {
        id: row.CookingBatch.BatchGroup.id,
        batchCode: row.CookingBatch.BatchGroup.batchCode,
      },
      Dish: { name: row.CookingBatchDish.Dish.name },
    },
  };
}

export function createRetainedSampleService(
  read?: ListReader,
  connect: () => Promise<PrismaClient> = getPrisma,
  proofs: Pick<
    typeof blockchainProofService,
    "prepareSampleStored" | "prepareSampleDisposed" | "scheduleAnchor"
  > = blockchainProofService,
) {
  const repository = createRetainedSampleRepository(read);
  return {
    async forBatch(
      cookingBatchId: string,
      principal: AuthPrincipal,
    ): Promise<RetainedSampleResponseDTO[]> {
      assertPermission(principal, "retained_sample.view");
      if (principal.orgType !== "SCHOOL" || !principal.schoolId)
        throw new HttpError(403, "Cần phạm vi trường");
      const db = await connect();
      if (!(await repository.findBatch(db, cookingBatchId, principal.schoolId)))
        throw new HttpError(404, "Không tìm thấy mẻ trong trường");
      const samples = await repository.listForBatch(db, cookingBatchId);
      return samples.map(mapSample);
    },
    async create(
      cookingBatchId: string,
      input: FoodSampleInput,
      principal: AuthPrincipal,
      photo: RecordPhoto | null = null,
    ): Promise<RetainedSampleResponseDTO & { created: boolean }> {
      let proof: ProofRef | null = null;
      const result = await withSchoolTransaction(
        await connect(),
        principal,
        "retained_sample.create",
        async (tx, actor, schoolId) => {
          const batch = await repository.findBatch(
            tx,
            cookingBatchId,
            schoolId,
          );
          if (!batch)
            throw new HttpError(404, "Không tìm thấy mẻ trong trường");
          if (batch.status !== "COMPLETED" || !batch.completedAt)
            throw new HttpError(409, "Chỉ lưu mẫu cho mẻ đã hoàn thành");
          const dishId =
            input.dishId ??
            (batch.dishes.length === 1 ? batch.dishes[0].dishId : undefined);
          if (!dishId)
            throw new HttpError(400, "Cần chọn đúng món trong mẻ để lưu mẫu");
          const dish = batch.dishes.find((d) => d.dishId === dishId);
          if (!dish)
            throw new HttpError(400, "Cần chọn đúng món trong mẻ để lưu mẫu");
          let quantity: string;
          let sampleUnit: string;
          if (dish.sampleQuantity != null && dish.sampleUnit != null) {
            if (input.quantity !== undefined || input.unit !== undefined)
              throw new HttpError(400, "Lượng mẫu đã được định sẵn.");
            quantity = dish.sampleQuantity.toString();
            sampleUnit = dish.sampleUnit;
          } else {
            if (input.quantity === undefined || input.unit === undefined)
              throw new HttpError(400, "Vui lòng nhập lượng mẫu và đơn vị");
            quantity = input.quantity;
            const { symbol, group } = await resolveMeasurementUnit(
              tx,
              input.unit,
            );
            sampleUnit = symbol;
            if (symbol === "g" || symbol === "ml") {
              const message = minimumSampleQuantityError(quantity, symbol);
              if (message) throw new HttpError(400, message);
            } else if (group === "COUNT") {
              const policy = await organizationRepository.findSamplePolicy(
                schoolId,
                tx,
              );
              // TASK-35: tối thiểu theo mức của đúng đơn vị đếm đang ghi mẫu.
              const minimum = new Prisma.Decimal(
                countUnitSampleAmount(policy, symbol),
              ).toString();
              if (new Prisma.Decimal(quantity).lt(minimum))
                throw new HttpError(
                  400,
                  `Mẫu theo đơn vị đếm tối thiểu ${minimum} ${symbol} theo cấu hình lưu mẫu của trường`,
                );
            } else {
              throw new HttpError(
                400,
                "Đơn vị mẫu lưu phải là g, ml hoặc đơn vị đếm (quả, hộp, cái…)",
              );
            }
          }
          const unit = await repository.lockStorageUnit(
            tx,
            input.storageUnitId,
            schoolId,
          );
          if (!unit)
            throw new HttpError(404, "Không tìm thấy tủ lưu mẫu của trường");
          const storageLocation = `${unit.name} – ${input.storageLocation}`;
          const existing = await repository.findForBatch(
            tx,
            cookingBatchId,
            dishId,
          );
          if (existing) {
            if (
              existing.quantity?.toString() !== String(Number(quantity)) ||
              existing.unit !== sampleUnit ||
              existing.storageUnitId !== unit.id ||
              (existing.storageLocation !== storageLocation &&
                existing.storageLocation !== input.storageLocation &&
                !existing.storageLocation?.endsWith(
                  ` – ${input.storageLocation}`,
                )) ||
              +existing.sampledAt !== +input.sampledAt ||
              (existing.photoHash ?? null) !== (photo?.photoHash ?? null)
            ) {
              // Mẫu đã lưu là đã niêm phong (specs/sealed-record-lock).
              throw sealedError();
            }
            return { ...mapSample(existing), created: false };
          }
          // Form nhập giờ lấy mẫu theo phút (datetime-local): so với phút hoàn thành mẻ,
          // tránh từ chối khi lưu mẫu ngay trong phút vừa nấu xong (14:30 < 14:30:25).
          const MINUTE = 60_000;
          if (
            +input.sampledAt <
              Math.floor(+batch.completedAt / MINUTE) * MINUTE ||
            +input.sampledAt > Date.now()
          )
            throw new HttpError(
              422,
              "Thời điểm lấy mẫu phải từ lúc hoàn thành mẻ đến hiện tại",
            );
          if (unit.status !== "ACTIVE")
            throw new HttpError(
              409,
              unit.status === "MAINTENANCE"
                ? `${formatStorageUnitLabel(unit.name)} đang bảo trì, hãy chọn tủ khác`
                : `${formatStorageUnitLabel(unit.name)} đã ngưng sử dụng, hãy chọn tủ khác`,
            );
          const compartmentNumber = Number(input.storageLocation.slice(5));
          if (
            !Number.isSafeInteger(compartmentNumber) ||
            compartmentNumber < 1 ||
            compartmentNumber > unit.compartmentCount ||
            input.storageLocation !== `Ngăn ${compartmentNumber}`
          )
            throw new HttpError(
              422,
              `${formatStorageUnitLabel(unit.name)} không có ${input.storageLocation}`,
            );
          // Cùng công thức với màn tủ lưu mẫu: max(số đã khai báo, số mẫu đang lưu).
          const stored = Math.max(
            unit.currentUsage,
            await repository.countStoredInUnit(tx, unit.id),
          );
          if (stored >= unit.capacity)
            throw new HttpError(
              409,
              `${formatStorageUnitLabel(unit.name)} đã đầy (${stored}/${unit.capacity} mẫu), hãy chọn tủ khác`,
            );
          if (
            await repository.findStoredInCompartment(
              tx,
              unit.id,
              input.storageLocation,
            )
          )
            throw new HttpError(
              409,
              `${input.storageLocation} của ${formatStorageUnitLabel(unit.name, true)} đã có mẫu lưu, hãy chọn ngăn khác`,
            );
          const sample = await repository.create(tx, cookingBatchId, actor.id, {
            dishId,
            quantity,
            unit: sampleUnit,
            storageUnitId: input.storageUnitId,
            storageLocation,
            sampledAt: input.sampledAt,
            ...photo,
          });
          if (batch.MenuDay)
            await queueAllocationDraft(
              tx,
              schoolId,
              batch.MenuDay.menuDate,
              mealCodeOf(batch),
            );
          proof = await proofs.prepareSampleStored(tx, sample.id, actor.id);
          return { ...mapSample(sample), created: true };
        },
      );
      proofs.scheduleAnchor(proof);
      return result;
    },
    async dispose(
      id: string,
      input: SampleDisposalInput,
      principal: AuthPrincipal,
    ): Promise<RetainedSampleResponseDTO> {
      let proof: ProofRef | null = null;
      const result = await withSchoolTransaction(
        await connect(),
        principal,
        "retained_sample.dispose",
        async (tx, actor, schoolId) => {
          const sample = await repository.findInSchool(tx, id, schoolId);
          if (!sample)
            throw new HttpError(404, "Không tìm thấy mẫu lưu của trường");
          if (sample.status === "DISPOSED") {
            if (
              Number(sample.disposedAt) !== +input.disposedAt ||
              sample.disposalNote !== input.disposalNote
            )
              throw new HttpError(409, "Mẫu đã tiêu hủy.");
            return mapSample(sample);
          }
          const expires = +sample.sampledAt + 24 * 3600000,
            now = Date.now();
          if (
            now < expires ||
            +input.disposedAt < expires ||
            +input.disposedAt > now
          )
            throw new HttpError(
              422,
              "Chỉ tiêu hủy mẫu sau ít nhất 24 giờ lưu thực tế",
            );
          const hold = await repository.findActiveIncident(
            tx,
            id,
            sample.cookingBatchId,
            schoolId,
          );
          if (hold)
            throw new HttpError(
              409,
              "Mẫu đang dùng điều tra sự cố, chưa được hủy.",
            );
          const disposed = await repository.dispose(tx, id, input);
          proof = await proofs.prepareSampleDisposed(tx, id, actor.id);
          return mapSample(disposed);
        },
      );
      proofs.scheduleAnchor(proof);
      return result;
    },
    async getAll(
      query: RetainedSampleListQuery,
      principal: AuthPrincipal,
    ): Promise<RetainedSampleListResponseDTO> {
      const scope = listScopes["retained-sample"](principal);
      try {
        const db = await connect();
        return await db.$transaction(
          async (tx) => {
            const [rows, totalItems] = await Promise.all([
              repository.list(tx, query, scope),
              repository.count(tx, query, scope),
            ]);
            return {
              items: rows.map(mapSample),
              pagination: {
                page: query.page,
                limit: query.limit,
                totalItems,
                hasNext: query.page * query.limit < totalItems,
              },
            };
          },
          { isolationLevel: "RepeatableRead" },
        );
      } catch {
        throw new HttpError(
          503,
          "Không thể tải danh sách. Vui lòng thử lại sau.",
        );
      }
    },
  };
}
export const retainedSampleService = createRetainedSampleService();
export type RetainedSampleService = ReturnType<
  typeof createRetainedSampleService
>;
