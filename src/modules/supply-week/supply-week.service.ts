import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "../../generated/prisma/client";
import type { PrismaClient } from "../../generated/prisma/client";
import { ORG_TYPES, ROLES } from "../../constants/roles";
import { readPublicTraceOrigin } from "../../config/env";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  authorizationTransaction,
  databaseOperation,
  loadPrincipal,
  withSchoolTransaction,
} from "../../utils/authorization";
import { formatDateDMY, vietnamToday } from "../../utils/date-time";
import { getDeliveryStatusLabel } from "../../utils/delivery-status";
import { HttpError } from "../../utils/http-error";
import {
  buildDeliveryTraceUrl,
  generateDeliveryQrToken,
  renderDeliveryQrBatch,
} from "../../utils/qr-code";
import { listScopes } from "../../utils/resource-access";
import { shortList } from "../../utils/short-list";
import {
  assertSourceFacilitiesAllowedForSupply,
  assertSourceFacilitiesNotSuspended,
  findContractApprovedSourcesByIngredient,
  findSuspendedSourceFacilityIds,
  type SourceGuardDb,
  type SupplySourceCheckItem,
} from "../../utils/source-facility-guard";
import { createIntakeAccessService } from "../account-lifecycle/intake-access.service";
import {
  blockchainProofService,
  type ProofRef,
} from "../blockchain-proof/blockchain-proof.service";
import { supplierOrderRepository as orderIntakeRepository } from "../supplier-onboarding/supplier-onboarding.repository";
import { contractIssues } from "../supplier-onboarding/supplier-onboarding.rules";
import {
  supplierOrderRepository as deliveryRepository,
  type SupplierOrderRepository,
} from "../supplier-order/supplier-order.repository";
import {
  loadFreshDemand,
  saveBatch1Snapshot,
  type FreshDemandResult,
} from "../supply-order/fresh-demand.service";
import { createSupplyOrderRepository } from "../supply-order/supply-order.repository";
import {
  supplyWeekRepository,
  type SupplyWeekRepository,
  type SupplyWeekRow,
} from "./supply-week.repository";
import type {
  SupplyWeekAcceptRequestDTO,
  SupplyWeekCreateRequestDTO,
  SupplyWeekDayParamsRequestDTO,
  SupplyWeekDayUpdateRequestDTO,
  SupplyWeekDeliveryParamsRequestDTO,
  SupplyWeekDeliveryUpdateRequestDTO,
  SupplyWeekListQueryRequestDTO,
  SupplyWeekParamsRequestDTO,
  SupplyWeekQueryRequestDTO,
} from "./supply-week.request.dto";
import type {
  SupplyWeekDayDTO,
  SupplyWeekDemandDayDTO,
  SupplyWeekDemandResponseDTO,
  SupplyWeekResponseDTO,
  SupplyWeekStatus,
  SupplyWeekSupplierTotalDTO,
} from "./supply-week.response.dto";

type Tx = Prisma.TransactionClient;

/** Giờ dự phòng khi đọc đơn cũ chưa có giờ giao. Yêu cầu tuần mới luôn dùng mốc của BGH. */
export const DEFAULT_BATCH1_DELIVERY_TIME = "06:30";
/** Yêu cầu tuần: mọi ngày giao dùng chung mốc "Nhận đơn hàng đợt 1" của BGH (specs/batch1-weekly-shared-time). */
export const RECEIPT_TIME_MISSING =
  'Ban Giám hiệu chưa cấu hình mốc "Nhận đơn hàng đợt 1" ở màn Lịch nhắc việc. Nhờ Ban Giám hiệu cấu hình rồi tạo yêu cầu tuần.';

const DAY_MS = 24 * 60 * 60 * 1000;
export const dateOnly = (value: string) => new Date(`${value}T00:00:00.000Z`);
export const isoDay = (value: Date) => value.toISOString().slice(0, 10);
export const addDays = (value: Date, days: number) =>
  new Date(value.getTime() + days * DAY_MS);
/** Cột `time` của Prisma là Date ngày 1970-01-01 (UTC). */
export const timeValue = (hhmm: string) =>
  new Date(`1970-01-01T${hhmm}:00.000Z`);
export const timeText = (value: Date | null | undefined) =>
  value ? value.toISOString().slice(11, 16) : DEFAULT_BATCH1_DELIVERY_TIME;
/** Giờ giao (giờ Việt Nam, UTC+7) của ngày giao → thời điểm UTC. */
export function arrivalAt(date: Date, time: Date | null) {
  const [hours, minutes] = timeText(time).split(":").map(Number);
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      hours - 7,
      minutes,
    ),
  );
}
const dmy = (value: Date) => formatDateDMY(value).slice(0, 5);
const round3 = (value: number) => Number(value.toFixed(3));

const REQUEST_STATUS_LABELS: Record<string, string> = {
  DRAFT: "Nháp",
  SENT: "Chờ NCC tiếp nhận",
  ACCEPTED: "NCC đã tiếp nhận",
  IN_PROGRESS: "NCC đã tiếp nhận",
  COMPLETED: "Đã nhận hàng",
  CANCELLED: "Đã hủy",
};
const WEEK_STATUS_LABELS: Record<SupplyWeekStatus, string> = {
  WAITING_SUPPLIER: "Chờ NCC tiếp nhận",
  ACCEPTED: "NCC đã tiếp nhận",
  COMPLETED: "Đã hoàn tất",
};
const OPEN_REQUEST_STATUSES = ["SENT", "ACCEPTED", "IN_PROGRESS"];

/** Lượng đặt Đợt 1 của một dòng (đơn vị đếm Đợt 2 mới làm tròn trần; Đợt 1 đã là số nguyên). */
const orderQuantity = (item: FreshDemandResult["items"][number]) =>
  round3(item.roundedOrderQuantity ?? item.orderQuantity);

type ContractRow = Awaited<
  ReturnType<SupplyWeekRepository["activeContracts"]>
>[number];

/** Vấn đề của hợp đồng tại một ngày giao (cùng quy tắc với gửi đơn theo ngày). */
export function contractIssuesOn(contract: ContractRow, on: Date) {
  const issues = contractIssues(contract, on);
  if (contract.items.some((item) => item.ingredient.status !== "ACTIVE"))
    issues.push("Có nguyên liệu trong hợp đồng đã ngừng hoạt động.");
  return issues;
}

/** Hợp đồng đầu tiên còn hiệu lực ở mọi ngày giao và phủ đủ nguyên liệu; null nếu không có. */
export function pickContract(
  contracts: readonly ContractRow[],
  dates: readonly Date[],
  ingredientIds: readonly string[],
) {
  const issues: string[] = [];
  for (const contract of contracts) {
    const scope = new Set(contract.items.map((item) => item.ingredientId));
    const missing = ingredientIds.filter((id) => !scope.has(id));
    const found = dates.flatMap((date) => contractIssuesOn(contract, date));
    if (missing.length) found.push("Có nguyên liệu ngoài phạm vi hợp đồng.");
    if (!found.length) return { contract, issues: [] };
    issues.push(...found);
  }
  return { contract: null, issues: [...new Set(issues)] };
}

export function weekStatus(statuses: readonly string[]): SupplyWeekStatus {
  if (statuses.some((status) => status === "SENT")) return "WAITING_SUPPLIER";
  if (
    statuses.every((status) => status === "COMPLETED" || status === "CANCELLED")
  )
    return "COMPLETED";
  return "ACCEPTED";
}

/** NCC sửa được chuyến tuần tới khi trường xác nhận xe đến (specs/weekly-delivery-day-edit). */
function supplierCanEdit(delivery: { status: string; arrivedAt: Date | null }) {
  return (
    (delivery.status === "PREPARING" || delivery.status === "IN_TRANSIT") &&
    delivery.arrivedAt === null
  );
}

export interface SupplyWeekSourceContext {
  approvedByIngredient?: ReadonlyMap<string, ReadonlySet<string>>;
  suspendedIds?: ReadonlySet<string>;
}

export function mapSupplyWeek(
  row: SupplyWeekRow,
  today: Date,
  sourceContext?: SupplyWeekSourceContext,
): SupplyWeekResponseDTO {
  const days: SupplyWeekDayDTO[] = row.requests.flatMap((request) => {
    if (!request.requestedDeliveryDate) return [];
    const replacedIds = new Set(
      request.deliveries
        .map((item) => item.replacesDeliveryId)
        .filter((id): id is string => Boolean(id)),
    );
    const activeDeliveries = request.deliveries.filter(
      (item) => !replacedIds.has(item.id),
    );
    const delivery =
      activeDeliveries.find((item) => item.status !== "REJECTED") ??
      activeDeliveries[0] ??
      request.deliveries[0] ??
      null;
    const rejectedCount = request.deliveries.filter(
      (item) => item.status === "REJECTED",
    ).length;
    return [
      {
        requestId: request.id,
        requestNo: request.requestNo,
        date: isoDay(request.requestedDeliveryDate),
        deliveryTime: timeText(request.requestedDeliveryTime),
        status: request.status,
        statusLabel:
          delivery && request.status !== "SENT"
            ? getDeliveryStatusLabel(delivery.status)
            : (REQUEST_STATUS_LABELS[request.status] ?? request.status),
        note: request.note,
        editable:
          request.requestedDeliveryDate > today &&
          OPEN_REQUEST_STATUSES.includes(request.status) &&
          (!delivery || delivery.status === "PREPARING"),
        delivery: delivery
          ? {
              id: delivery.id,
              deliveryNo: delivery.deliveryNo,
              status: delivery.status,
              expectedArrivalAt:
                delivery.expectedArrivalAt?.toISOString() ?? null,
              vehiclePlate:
                delivery.vehiclePlate ??
                delivery.plannedVehiclePlate ??
                row.vehiclePlate,
              driverName: delivery.driverName ?? row.driverName,
              driverPhone: delivery.driverPhone ?? row.driverPhone,
              arrivedAt: delivery.arrivedAt?.toISOString() ?? null,
              supplierEditable: supplierCanEdit(delivery),
              ...(delivery.status === "REJECTED"
                ? {
                    canRedeliver:
                      OPEN_REQUEST_STATUSES.includes(request.status) &&
                      !replacedIds.has(delivery.id) &&
                      rejectedCount <= 2,
                  }
                : {}),
              sources: delivery.deliveryItems.map((item) => ({
                ingredientEntryId: item.ingredientEntryId ?? "",
                sourceFacilityId: item.sourceFacilityId,
                sourceFacilityName: item.sourceFacilityNameSnapshot,
              })),
            }
          : null,
        items: request.supplyRequestItems.map((item) => ({
          ingredientEntryId: item.ingredientEntryId,
          ingredientId: item.IngredientEntry.ingredientId,
          name: item.IngredientEntry.Ingredient.name,
          unit: item.unit,
          quantity: item.requestedQuantity.toString(),
        })),
      },
    ];
  });
  const totals = new Map<
    string,
    {
      ingredientEntryId: string;
      ingredientId: string;
      name: string;
      unit: string;
      total: Prisma.Decimal;
    }
  >();
  for (const request of row.requests)
    for (const item of request.supplyRequestItems) {
      const current = totals.get(item.ingredientEntryId);
      if (current) current.total = current.total.add(item.requestedQuantity);
      else
        totals.set(item.ingredientEntryId, {
          ingredientEntryId: item.ingredientEntryId,
          ingredientId: item.IngredientEntry.ingredientId,
          name: item.IngredientEntry.Ingredient.name,
          unit: item.unit,
          total: new Prisma.Decimal(item.requestedQuantity),
        });
    }
  const status = weekStatus(row.requests.map((request) => request.status));
  const items = [...totals.values()]
    .sort((a, b) => a.name.localeCompare(b.name, "vi"))
    .map((item) => {
      const source = row.sources.find(
        (s) => s.ingredientEntryId === item.ingredientEntryId,
      );
      const sourceFacilityId = source?.sourceFacilityId ?? null;
      const approvedSet = sourceContext?.approvedByIngredient?.get(
        item.ingredientId,
      );
      return {
        ingredientEntryId: item.ingredientEntryId,
        ingredientId: item.ingredientId,
        name: item.name,
        unit: item.unit,
        total: item.total.toString(),
        sourceFacilityId,
        sourceFacilityName: source?.sourceFacility.name ?? null,
        ...(sourceContext?.suspendedIds
          ? {
              sourceSuspended: sourceFacilityId
                ? sourceContext.suspendedIds.has(sourceFacilityId)
                : false,
            }
          : {}),
        ...(sourceContext?.approvedByIngredient
          ? {
              approvedSourceIds: approvedSet ? [...approvedSet] : [],
              missingApprovedSources: !approvedSet || approvedSet.size === 0,
            }
          : {}),
      };
    });
  return {
    id: row.id,
    code: row.code,
    school: row.school,
    supplier: row.supplier,
    weekStart: isoDay(row.weekStartDate),
    weekEnd: isoDay(addDays(row.weekStartDate, 6)),
    note: row.note,
    vehiclePlate: row.vehiclePlate,
    driverName: row.driverName,
    driverPhone: row.driverPhone,
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    acceptedByName: row.acceptedByUser?.fullName ?? null,
    status,
    statusLabel: WEEK_STATUS_LABELS[status],
    createdAt: row.createdAt.toISOString(),
    ...(sourceContext?.approvedByIngredient
      ? {
          missingApprovedSources: items.some(
            (item) => item.missingApprovedSources === true,
          ),
        }
      : {}),
    days,
    items,
  };
}

function assertSupplierActor(
  principal: AuthPrincipal,
): asserts principal is AuthPrincipal & { supplierId: string } {
  if (
    principal.orgType !== ORG_TYPES.SUPPLIER ||
    !principal.supplierId ||
    principal.schoolId !== null ||
    (principal.role !== ROLES.INGREDIENT_SUPPLIER_ADMIN &&
      principal.role !== ROLES.INGREDIENT_SUPPLIER_STAFF)
  )
    throw new HttpError(
      403,
      "Thao tác yêu cầu admin hoặc nhân viên nhà cung cấp",
    );
}

interface WeekPlan {
  weekStart: Date;
  dates: Date[];
  skipped: { date: string; reason: string }[];
  days: { date: Date; demand: FreshDemandResult }[];
}

type Dependencies = {
  repository: SupplyWeekRepository;
  connect: () => Promise<PrismaClient>;
  guard: Pick<ReturnType<typeof createIntakeAccessService>, "assertAccess">;
  loadDemand: typeof loadFreshDemand;
  saveBatch1: typeof saveBatch1Snapshot;
  now: () => Date;
  readOrigin: () => string;
  generateToken: () => string;
  renderQrBatch: (urls: readonly string[]) => Promise<unknown>;
  proofs: Pick<
    typeof blockchainProofService,
    "prepareDeliveryDeclared" | "prepareDeliveryRedeclared" | "scheduleAnchor"
  >;
  /** Kho dữ liệu dùng chung với luồng theo ngày: danh mục nguyên liệu trường, tiếp nhận đơn, phiếu giao. */
  intake: Pick<typeof orderIntakeRepository, "findEntries">;
  acceptRequest: ReturnType<typeof createSupplyOrderRepository>["accept"];
  deliveries: Pick<
    SupplierOrderRepository,
    | "lockSourceFacilities"
    | "findSourceFacilitiesByIds"
    | "allocateDeliveryNo"
    | "createDeliveryWithItems"
    | "markSupplyRequestInProgress"
    | "dispatchDelivery"
  >;
  assertSourceAllowed: (
    db: SourceGuardDb,
    input: {
      schoolId: string;
      supplierId: string;
      items: readonly SupplySourceCheckItem[];
      actionDescription?: string;
    },
  ) => Promise<void>;
};

function hasDbDelegateMethod(
  db: unknown,
  key: "supplierRestriction" | "supplierContract",
  method: "findMany" | "findFirst",
): boolean {
  if (!db || typeof db !== "object") return false;
  const delegate = (db as Record<string, unknown>)[key];
  return (
    Boolean(delegate) &&
    typeof (delegate as Record<string, unknown>)[method] === "function"
  );
}

async function defaultAssertSupplyWeekSourceAllowed(
  db: SourceGuardDb,
  input: {
    schoolId: string;
    supplierId: string;
    items: readonly SupplySourceCheckItem[];
    actionDescription?: string;
  },
): Promise<void> {
  const hasRestriction = hasDbDelegateMethod(
    db,
    "supplierRestriction",
    "findMany",
  );
  const hasContract = hasDbDelegateMethod(db, "supplierContract", "findFirst");
  if (hasRestriction && hasContract) {
    await assertSourceFacilitiesAllowedForSupply(db, input);
    return;
  }
  if (hasRestriction) {
    await assertSourceFacilitiesNotSuspended(
      db,
      input.items.flatMap((item) => item.sourceFacilityIds),
      input.actionDescription,
    );
  }
}

export function createSupplyWeekService(overrides: Partial<Dependencies> = {}) {
  const repository = overrides.repository ?? supplyWeekRepository;
  const supplyOrders = createSupplyOrderRepository();
  const deps: Dependencies = {
    repository,
    connect: overrides.connect ?? repository.connect,
    guard: overrides.guard ?? createIntakeAccessService(),
    loadDemand: overrides.loadDemand ?? loadFreshDemand,
    saveBatch1: overrides.saveBatch1 ?? saveBatch1Snapshot,
    now: overrides.now ?? (() => new Date()),
    readOrigin: overrides.readOrigin ?? (() => readPublicTraceOrigin()),
    generateToken: overrides.generateToken ?? generateDeliveryQrToken,
    renderQrBatch:
      overrides.renderQrBatch ?? ((urls) => renderDeliveryQrBatch(urls)),
    proofs: overrides.proofs ?? blockchainProofService,
    intake: overrides.intake ?? orderIntakeRepository,
    acceptRequest:
      overrides.acceptRequest ??
      ((tx, id, supplierId, actorId, acceptedAt) =>
        supplyOrders.accept(tx, id, supplierId, actorId, acceptedAt)),
    deliveries: overrides.deliveries ?? deliveryRepository,
    assertSourceAllowed:
      overrides.assertSourceAllowed ?? defaultAssertSupplyWeekSourceAllowed,
  };

  /** Ngày cần tạo đơn Đợt 1 của tuần và nhu cầu từng ngày. Chặn khi còn thực đơn chưa duyệt. */
  /** Mốc "Nhận đơn hàng đợt 1" (HH:mm) của trường; null nếu BGH chưa cấu hình. */
  async function receiptTime(tx: Tx, schoolId: string) {
    const time = await deps.repository.deliveryReceiptTime(tx, schoolId);
    return time ? timeText(time) : null;
  }

  async function planWeek(
    tx: Tx,
    schoolId: string,
    weekStartText: string,
  ): Promise<WeekPlan> {
    const weekStart = dateOnly(weekStartText);
    const weekEnd = addDays(weekStart, 6);
    const label = `${dmy(weekStart)} – ${formatDateDMY(addDays(weekStart, 4))}`;
    const menus = await deps.repository.weekMenus(tx, schoolId, weekStart);
    if (!menus.length)
      throw new HttpError(409, `Tuần ${label} chưa có thực đơn.`);
    const pending = menus.filter((menu) => menu.status !== "APPROVED");
    if (pending.length)
      throw new HttpError(
        409,
        `Còn ${pending.length} thực đơn tuần ${label} chưa được duyệt: ${shortList(
          pending.map((menu) => menu.title || "Thực đơn tuần"),
        )}. Thực đơn phải duyệt hết mới tạo được yêu cầu nhập hàng Đợt 1.`,
      );
    const dates = [
      ...new Set(
        menus.flatMap((menu) =>
          menu.menuDays
            .filter(
              (day) => day.menuDate >= weekStart && day.menuDate <= weekEnd,
            )
            .map((day) => isoDay(day.menuDate)),
        ),
      ),
    ]
      .sort()
      .map(dateOnly);
    const today = vietnamToday(deps.now());
    const ordered = await deps.repository.batch1Dates(tx, schoolId, dates);
    const plan: WeekPlan = { weekStart, dates, skipped: [], days: [] };
    for (const date of dates) {
      const iso = isoDay(date);
      if (date <= today) {
        plan.skipped.push({ date: iso, reason: "Đã qua hoặc là hôm nay" });
        continue;
      }
      if (ordered.has(iso)) {
        plan.skipped.push({ date: iso, reason: "Đã có đơn Đợt 1" });
        continue;
      }
      try {
        plan.days.push({
          date,
          demand: await deps.loadDemand(tx, schoolId, iso, 1),
        });
      } catch (error) {
        if (error instanceof HttpError)
          throw new HttpError(
            error.statusCode,
            `Ngày ${formatDateDMY(date)}: ${error.message}`,
          );
        throw error;
      }
    }
    return plan;
  }

  function demandDay(day: WeekPlan["days"][number]): SupplyWeekDemandDayDTO {
    return {
      date: isoDay(day.date),
      grades: day.demand.grades.map((grade) => ({
        gradeId: grade.gradeId,
        gradeName: grade.gradeName,
        plannedPortions: grade.plannedPortions,
        batch1Portions: grade.batch1Portions,
      })),
      items: day.demand.items
        .filter((item) => orderQuantity(item) > 0)
        .map((item) => ({
          ingredientEntryId: item.ingredientEntryId,
          name: item.name,
          unit: item.unit,
          supplierId: item.supplierId,
          supplierName: item.supplierName,
          quantity: orderQuantity(item),
          carryOverQuantity: round3(item.carryOverQuantity),
          ...(item.sampleExtraQuantity
            ? { sampleExtraQuantity: round3(item.sampleExtraQuantity) }
            : {}),
        })),
    };
  }

  function supplierTotals(
    days: readonly SupplyWeekDemandDayDTO[],
  ): SupplyWeekSupplierTotalDTO[] {
    const suppliers = new Map<string, SupplyWeekSupplierTotalDTO>();
    for (const day of days)
      for (const item of day.items) {
        const supplier = suppliers.get(item.supplierId) ?? {
          supplierId: item.supplierId,
          supplierName: item.supplierName,
          items: [],
        };
        let row = supplier.items.find(
          (r) => r.ingredientEntryId === item.ingredientEntryId,
        );
        if (!row) {
          row = {
            ingredientEntryId: item.ingredientEntryId,
            name: item.name,
            unit: item.unit,
            total: 0,
            byDate: {},
          };
          supplier.items.push(row);
        }
        row.total = round3(row.total + item.quantity);
        row.byDate[day.date] = item.quantity;
        if (item.sampleExtraQuantity) {
          row.sampleByDate = {
            ...row.sampleByDate,
            [day.date]: item.sampleExtraQuantity,
          };
          row.sampleTotal = round3(
            (row.sampleTotal ?? 0) + item.sampleExtraQuantity,
          );
        }
        suppliers.set(item.supplierId, supplier);
      }
    return [...suppliers.values()]
      .sort((a, b) => a.supplierName.localeCompare(b.supplierName, "vi"))
      .map((supplier) => ({
        ...supplier,
        items: supplier.items.sort((a, b) =>
          a.name.localeCompare(b.name, "vi"),
        ),
      }));
  }

  async function buildWeekSourceContext(
    db: Tx | PrismaClient,
    row: SupplyWeekRow,
  ): Promise<SupplyWeekSourceContext | undefined> {
    const canCheckContract = hasDbDelegateMethod(
      db,
      "supplierContract",
      "findFirst",
    );
    const canCheckSuspended = hasDbDelegateMethod(
      db,
      "supplierRestriction",
      "findMany",
    );
    if (!canCheckContract && !canCheckSuspended) return undefined;
    const [approvedByIngredient, suspendedIds] = await Promise.all([
      canCheckContract
        ? findContractApprovedSourcesByIngredient(
            db,
            row.schoolId,
            row.supplierId,
          )
        : Promise.resolve(undefined),
      canCheckSuspended
        ? findSuspendedSourceFacilityIds(
            db,
            row.sources.map((s) => s.sourceFacilityId),
          )
        : Promise.resolve(undefined),
    ]);
    return { approvedByIngredient, suspendedIds };
  }

  async function readWeek(
    db: Tx | PrismaClient,
    where: Prisma.SupplyRequestWeekWhereInput,
  ) {
    const row = await deps.repository.find(db, where);
    if (!row) throw new HttpError(404, "Không tìm thấy yêu cầu nhập hàng tuần");
    const sourceContext = await buildWeekSourceContext(db, row);
    return mapSupplyWeek(row, vietnamToday(deps.now()), sourceContext);
  }

  return {
    async demand(
      principal: AuthPrincipal,
      query: SupplyWeekQueryRequestDTO,
    ): Promise<SupplyWeekDemandResponseDTO> {
      const db = await databaseOperation(deps.connect);
      return withSchoolTransaction(
        db,
        principal,
        "supply_request.create",
        async (tx, _actor, schoolId) => {
          const weekStart = dateOnly(query.weekStart);
          const created =
            (await deps.repository.countSchoolWeeks(tx, schoolId, weekStart)) >
            0;
          const plan = created
            ? { weekStart, dates: [], skipped: [], days: [] }
            : await planWeek(tx, schoolId, query.weekStart);
          const days = plan.days.map(demandDay);
          return {
            weekStart: query.weekStart,
            weekEnd: isoDay(addDays(weekStart, 6)),
            deliveryTime: await receiptTime(tx, schoolId),
            created,
            skippedDates: plan.skipped,
            days,
            suppliers: supplierTotals(days),
          };
        },
      );
    },

    async create(
      principal: AuthPrincipal,
      body: SupplyWeekCreateRequestDTO,
    ): Promise<SupplyWeekResponseDTO[]> {
      const db = await databaseOperation(deps.connect);
      return withSchoolTransaction(
        db,
        principal,
        "supply_request.create",
        async (tx, actor, schoolId) => {
          const school = await tx.school.findUnique({
            where: { id: schoolId },
            select: { batch1OrderMode: true },
          });
          if (school?.batch1OrderMode === "DAILY_MANUAL")
            throw new HttpError(
              409,
              "Trường đang nhập hàng Đợt 1 theo từng ngày: tạo đơn Đợt 1 ở màn Đồ tươi.",
            );
          await deps.repository.lockSchoolWeek(tx, schoolId, body.weekStart);
          const weekStart = dateOnly(body.weekStart);
          if (await deps.repository.countSchoolWeeks(tx, schoolId, weekStart))
            throw new HttpError(409, "Tuần này đã có yêu cầu nhập hàng Đợt 1.");
          const plan = await planWeek(tx, schoolId, body.weekStart);
          if (!plan.days.length)
            throw new HttpError(
              409,
              "Không còn ngày nào trong tuần cần tạo đơn Đợt 1.",
            );
          const deliveryTime = await receiptTime(tx, schoolId);
          if (!deliveryTime) throw new HttpError(409, RECEIPT_TIME_MISSING);
          const chosen = new Set(body.days.map((day) => day.date));
          const needed = plan.days.map((day) => isoDay(day.date));
          const missing = needed.filter((date) => !chosen.has(date));
          if (missing.length)
            throw new HttpError(
              400,
              `Thiếu ngày giao ${shortList(missing.map((d) => formatDateDMY(dateOnly(d))))}. Tải lại trang.`,
            );
          const extra = body.days
            .map((day) => day.date)
            .filter((date) => !needed.includes(date));
          if (extra.length)
            throw new HttpError(
              400,
              `Ngày ${shortList(extra.map((d) => formatDateDMY(dateOnly(d))))} không cần tạo đơn Đợt 1. Tải lại trang.`,
            );

          // Mốc suất Đợt 1 và phần lẻ chuyển Đợt 2 lưu theo từng ngày như đơn theo ngày cũ.
          for (const day of plan.days)
            await deps.saveBatch1(
              tx,
              schoolId,
              isoDay(day.date),
              day.demand.grades,
              day.demand.items,
            );

          const bySupplier = new Map<
            string,
            {
              name: string;
              days: Map<string, FreshDemandResult["items"]>;
            }
          >();
          for (const day of plan.days)
            for (const item of day.demand.items) {
              if (orderQuantity(item) <= 0) continue;
              const supplier = bySupplier.get(item.supplierId) ?? {
                name: item.supplierName,
                days: new Map<string, FreshDemandResult["items"]>(),
              };
              const iso = isoDay(day.date);
              supplier.days.set(iso, [...(supplier.days.get(iso) ?? []), item]);
              bySupplier.set(item.supplierId, supplier);
            }
          if (!bySupplier.size)
            throw new HttpError(
              409,
              "Không có nguyên liệu tươi nào cần đặt ở Đợt 1 của tuần này.",
            );

          const sentAt = deps.now();
          const weekIds: string[] = [];
          for (const supplierId of [...bySupplier.keys()].sort()) {
            const supplier = bySupplier.get(supplierId)!;
            await deps.guard.assertAccess(tx, actor, {
              operation: "SCHOOL_CREATE_ORDER",
              supplierId,
            });
            const entryIds = [
              ...new Set(
                [...supplier.days.values()].flatMap((items) =>
                  items.map((item) => item.ingredientEntryId),
                ),
              ),
            ];
            const entries = await deps.intake.findEntries(
              tx,
              entryIds,
              schoolId,
              supplierId,
            );
            if (entries.length !== entryIds.length)
              throw new HttpError(
                409,
                `Có nguyên liệu không còn thuộc NCC ${supplier.name} hoặc đã ngừng hoạt động.`,
              );
            const dates = [...supplier.days.keys()].sort().map(dateOnly);
            const picked = pickContract(
              await deps.repository.activeContracts(tx, schoolId, supplierId),
              dates,
              [...new Set(entries.map((entry) => entry.ingredientId))],
            );
            if (!picked.contract)
              throw new HttpError(
                409,
                `NCC ${supplier.name} chưa có hợp đồng còn hiệu lực cho cả tuần${
                  picked.issues.length
                    ? `: ${shortList(picked.issues, " ")}`
                    : "."
                }`,
              );
            const code = await deps.repository.allocateCode(tx);
            const week = await deps.repository.createWeek(tx, {
              code,
              schoolId,
              supplierId,
              weekStartDate: weekStart,
              note: body.note ?? null,
              createdByUserId: actor.id,
            });
            weekIds.push(week.id);
            for (const date of dates) {
              const iso = isoDay(date);
              await deps.repository.createDayRequest(tx, {
                weekId: week.id,
                requestNo: `${code}-${iso.replaceAll("-", "")}`,
                schoolId,
                supplierId,
                createdByUserId: actor.id,
                deliveryDate: date,
                deliveryTime: timeValue(deliveryTime),
                note: body.note ?? null,
                contractId: picked.contract.id,
                contractSnapshot: {
                  contractId: picked.contract.id,
                  contract: picked.contract.snapshot,
                  deliveryDate: iso,
                },
                sentAt,
                items: supplier.days.get(iso)!.map((item) => ({
                  ingredientEntryId: item.ingredientEntryId,
                  quantity: orderQuantity(item),
                  unit: entries.find((e) => e.id === item.ingredientEntryId)!
                    .Ingredient.defaultUnit,
                })),
              });
            }
          }
          const rows = await deps.repository.list(tx, {
            id: { in: weekIds },
          });
          const today = vietnamToday(deps.now());
          return rows.map((row) => mapSupplyWeek(row, today));
        },
      );
    },

    async list(
      principal: AuthPrincipal,
      query: SupplyWeekListQueryRequestDTO,
    ): Promise<SupplyWeekResponseDTO[]> {
      const scope = listScopes["supply-week"](principal);
      const db = await databaseOperation(deps.connect);
      const rows = await databaseOperation(() =>
        deps.repository.list(db, {
          AND: [
            scope,
            query.weekStart ? { weekStartDate: dateOnly(query.weekStart) } : {},
          ],
        }),
      );
      const today = vietnamToday(deps.now());
      return Promise.all(
        rows.map(async (row) =>
          mapSupplyWeek(row, today, await buildWeekSourceContext(db, row)),
        ),
      );
    },

    async detail(
      principal: AuthPrincipal,
      params: SupplyWeekParamsRequestDTO,
    ): Promise<SupplyWeekResponseDTO> {
      const scope = listScopes["supply-week"](principal);
      const db = await databaseOperation(deps.connect);
      return databaseOperation(() =>
        readWeek(db, { AND: [scope, { id: params.id }] }),
      );
    },

    async updateDay(
      principal: AuthPrincipal,
      params: SupplyWeekDayParamsRequestDTO,
      body: SupplyWeekDayUpdateRequestDTO,
    ): Promise<SupplyWeekResponseDTO> {
      const db = await databaseOperation(deps.connect);
      return withSchoolTransaction(
        db,
        principal,
        "supply_request.create",
        async (tx, _actor, schoolId) => {
          const week = await deps.repository.find(tx, {
            id: params.id,
            schoolId,
          });
          if (!week)
            throw new HttpError(404, "Không tìm thấy yêu cầu nhập hàng tuần");
          await deps.repository.lockWeek(tx, week.id);
          const date = dateOnly(params.date);
          if (date <= vietnamToday(deps.now()))
            throw new HttpError(
              409,
              "Chỉ sửa được ngày giao chưa tới (từ ngày mai trở đi).",
            );
          const request = await deps.repository.findDayRequest(
            tx,
            week.id,
            date,
          );
          if (!request)
            throw new HttpError(404, "Yêu cầu tuần không có ngày giao này");
          if (!OPEN_REQUEST_STATUSES.includes(request.status))
            throw new HttpError(409, "Đơn của ngày này không còn sửa được.");
          const noteChanged =
            body.note !== undefined && body.note !== request.note;
          if (noteChanged) {
            const reopen = request.status !== "SENT";
            if (reopen) {
              if (
                request.deliveries.some(
                  (delivery) => delivery.status !== "PREPARING",
                )
              )
                throw new HttpError(
                  409,
                  "Phiếu giao của ngày này đã xuất, không sửa được.",
                );
              await deps.repository.cancelPreparingDeliveries(tx, request.id);
            }
            await deps.repository.updateDayRequest(tx, request.id, {
              note: body.note,
              reopen,
            });
          }
          return readWeek(tx, { id: week.id });
        },
      );
    },

    async accept(
      principal: AuthPrincipal,
      params: SupplyWeekParamsRequestDTO,
      body: SupplyWeekAcceptRequestDTO,
    ): Promise<SupplyWeekResponseDTO> {
      assertSupplierActor(principal);
      assertPermission(principal, "supply_request.accept");
      assertPermission(principal, "delivery.manage");
      const db = await databaseOperation(deps.connect);
      const today = vietnamToday(deps.now());
      // Ảnh QR tạo ngoài transaction (như tạo phiếu giao theo ngày); số dòng kiểm lại trong transaction.
      const preview = await databaseOperation(() =>
        deps.repository.countPendingItems(
          db,
          params.id,
          principal.supplierId,
          today,
        ),
      );
      const origin = deps.readOrigin();
      const candidates = Array.from({ length: preview }, () => {
        const qrToken = deps.generateToken();
        return { qrToken, qrUrl: buildDeliveryTraceUrl(origin, qrToken) };
      });
      if (candidates.length)
        try {
          await deps.renderQrBatch(candidates.map((c) => c.qrUrl));
        } catch {
          throw new HttpError(
            503,
            "Không thể tạo ảnh mã QR cho phiếu giao. Vui lòng thử lại sau.",
          );
        }

      return authorizationTransaction(db, async (tx) => {
        const actor = await loadPrincipal(principal.id, tx);
        assertSupplierActor(actor);
        if (actor.supplierId !== principal.supplierId)
          throw new HttpError(
            403,
            "Quyền tài khoản vừa thay đổi. Tải lại trang.",
          );
        assertPermission(actor, "supply_request.accept");
        assertPermission(actor, "delivery.manage");
        const supplierId = actor.supplierId;
        const week = await deps.repository.find(tx, {
          id: params.id,
          supplierId,
        });
        if (!week)
          throw new HttpError(404, "Không tìm thấy yêu cầu nhập hàng tuần");
        await deps.repository.lockSchool(tx, week.schoolId);
        await deps.repository.lockWeek(tx, week.id);
        const pending = await deps.repository.pendingRequests(
          tx,
          week.id,
          today,
        );
        if (!pending.length) return readWeek(tx, { id: week.id });
        const itemCount = pending.reduce(
          (sum, request) => sum + request.supplyRequestItems.length,
          0,
        );
        if (itemCount !== candidates.length)
          throw new HttpError(
            409,
            "Yêu cầu tuần vừa thay đổi. Tải lại trang rồi tiếp nhận lại.",
          );

        const weekEntries = new Set(
          await deps.repository.weekEntryIds(tx, week.id),
        );
        const unknown = body.sources.filter(
          (source) => !weekEntries.has(source.ingredientEntryId),
        );
        if (unknown.length)
          throw new HttpError(400, "Có nguyên liệu không thuộc yêu cầu tuần.");
        const sourceByEntry = new Map(
          body.sources.map((source) => [
            source.ingredientEntryId,
            source.sourceFacilityId,
          ]),
        );
        const missing = [
          ...new Map(
            pending
              .flatMap((request) => request.supplyRequestItems)
              .filter((item) => !sourceByEntry.has(item.ingredientEntryId))
              .map((item) => [
                item.ingredientEntryId,
                item.IngredientEntry.Ingredient.name,
              ]),
          ).values(),
        ];
        if (missing.length)
          throw new HttpError(
            422,
            `Chọn cơ sở cung ứng cho: ${shortList(missing)}`,
          );
        const facilityIds = [...new Set(sourceByEntry.values())];
        await deps.deliveries.lockSourceFacilities(tx, supplierId, facilityIds);
        const facilities = new Map(
          (
            await deps.deliveries.findSourceFacilitiesByIds(tx, facilityIds)
          ).map((facility) => [facility.id, facility]),
        );
        for (const id of facilityIds) {
          const facility = facilities.get(id);
          if (!facility || facility.supplierId !== supplierId)
            throw new HttpError(
              404,
              "Không tìm thấy cơ sở cung cấp thuộc nhà cung cấp",
            );
          if (facility.status !== "ACTIVE")
            throw new HttpError(409, "Cơ sở cung cấp đang ngừng hoạt động");
        }

        const sourceCheckByIngredient = new Map<
          string,
          {
            ingredientId: string;
            ingredientName: string;
            sourceFacilityIds: Set<string>;
          }
        >();
        for (const request of pending) {
          for (const item of request.supplyRequestItems) {
            const ingredientId = item.IngredientEntry.ingredientId;
            const facilityId = sourceByEntry.get(item.ingredientEntryId)!;
            const entry = sourceCheckByIngredient.get(ingredientId) ?? {
              ingredientId,
              ingredientName: item.IngredientEntry.Ingredient.name,
              sourceFacilityIds: new Set<string>(),
            };
            entry.sourceFacilityIds.add(facilityId);
            sourceCheckByIngredient.set(ingredientId, entry);
          }
        }
        await deps.assertSourceAllowed(tx, {
          schoolId: week.schoolId,
          supplierId,
          items: [...sourceCheckByIngredient.values()].map((item) => ({
            ingredientId: item.ingredientId,
            ingredientName: item.ingredientName,
            sourceFacilityIds: [...item.sourceFacilityIds],
          })),
          actionDescription: "chấp nhận yêu cầu cung ứng tuần",
        });

        const acceptedAt = deps.now();
        let candidateIndex = 0;
        for (const request of pending) {
          await deps.guard.assertAccess(tx, principal, {
            operation: "SUPPLIER_ACCEPT_ORDER",
            orderId: request.id,
          });
          if (
            (await deps.acceptRequest(
              tx,
              request.id,
              supplierId,
              actor.id,
              acceptedAt,
            )) !== 1
          )
            throw new HttpError(
              409,
              "Trạng thái yêu cầu vừa thay đổi. Tải lại trang.",
            );
          const requestFacilityIds = request.supplyRequestItems.map((item) =>
            sourceByEntry.get(item.ingredientEntryId)!,
          );
          await deps.guard.assertAccess(tx, principal, {
            operation: "START_ORDER_PROCESSING",
            orderId: request.id,
            requiredPermission: "delivery.manage",
            sourceFacilityIds: requestFacilityIds,
          });
          const deliveryDate = request.requestedDeliveryDate!;
          const items = request.supplyRequestItems.map((item) => {
            const facility = facilities.get(
              sourceByEntry.get(item.ingredientEntryId)!,
            )!;
            const candidate = candidates[candidateIndex++];
            return {
              id: randomUUID(),
              supplyRequestItemId: item.id,
              ingredientId: item.IngredientEntry.ingredientId,
              ingredientEntryId: item.ingredientEntryId,
              sourceFacilityId: facility.id,
              sourceFacilityNameSnapshot: facility.name,
              sourceFacilityCodeSnapshot: facility.facilityCode,
              ingredientNameSnapshot: item.IngredientEntry.Ingredient.name,
              qrToken: candidate.qrToken,
              qrUrl: candidate.qrUrl,
              actualQuantity: new Prisma.Decimal(item.requestedQuantity),
              unit: item.unit,
              note: item.note,
              manufactureDate: null,
              // Đồ tươi dùng trong ngày: hạn dùng là ngày giao.
              expiryDate: deliveryDate,
            };
          });
          const fingerprint = createHash("sha256")
            .update(
              JSON.stringify({
                weekId: week.id,
                supplyRequestId: request.id,
                sources: items.map((item) => [
                  item.supplyRequestItemId,
                  item.sourceFacilityId,
                ]),
              }),
            )
            .digest("hex");
          await deps.deliveries.createDeliveryWithItems(tx, {
            deliveryNo: await deps.deliveries.allocateDeliveryNo(tx),
            creationMode: "REQUEST",
            creationKey: randomUUID(),
            creationFingerprint: fingerprint,
            traceabilityVersion: 1,
            workflowVersion: 2,
            schoolId: request.schoolId,
            supplierId,
            supplyRequestId: request.id,
            createdByUserId: actor.id,
            expectedArrivalAt: null,
            vehiclePlate: null,
            note: null,
            status: "PREPARING",
            items,
          });
          if (
            (await deps.deliveries.markSupplyRequestInProgress(
              tx,
              request.id,
            )) !== 1
          )
            throw new HttpError(
              409,
              "Trạng thái yêu cầu vừa thay đổi. Tải lại trang.",
            );
        }
        await deps.repository.upsertSources(
          tx,
          week.id,
          body.sources.filter((source) =>
            pending.some((request) =>
              request.supplyRequestItems.some(
                (item) => item.ingredientEntryId === source.ingredientEntryId,
              ),
            ),
          ),
        );
        await deps.repository.markWeekAccepted(tx, week.id, {
          vehiclePlate: body.vehiclePlate,
          driverName: body.driverName,
          driverPhone: body.driverPhone,
          acceptedByUserId: actor.id,
          acceptedAt,
        });
        return readWeek(tx, { id: week.id });
      });
    },

    /**
     * NCC sửa nguồn cung, biển số, tài xế của chuyến một ngày (specs/weekly-delivery-day-edit) tới khi trường
     * xác nhận xe đến. Chuyến đã "đang giao" mà đổi nguồn hoặc biển số thì ghi bản khai báo lại.
     */
    async updateDelivery(
      principal: AuthPrincipal,
      params: SupplyWeekDeliveryParamsRequestDTO,
      body: SupplyWeekDeliveryUpdateRequestDTO,
    ): Promise<SupplyWeekResponseDTO> {
      assertSupplierActor(principal);
      assertPermission(principal, "delivery.manage");
      const db = await databaseOperation(deps.connect);
      const result = await authorizationTransaction(db, async (tx) => {
        const actor = await loadPrincipal(principal.id, tx);
        assertSupplierActor(actor);
        if (actor.supplierId !== principal.supplierId)
          throw new HttpError(
            403,
            "Quyền tài khoản vừa thay đổi. Tải lại trang.",
          );
        assertPermission(actor, "delivery.manage");
        const supplierId = actor.supplierId;
        const week = await deps.repository.find(tx, {
          id: params.id,
          supplierId,
        });
        if (!week)
          throw new HttpError(404, "Không tìm thấy yêu cầu nhập hàng tuần");
        await deps.repository.lockWeek(tx, week.id);
        const delivery = await deps.repository.findWeekDelivery(
          tx,
          week.id,
          params.deliveryId,
        );
        if (!delivery)
          throw new HttpError(404, "Không tìm thấy chuyến giao của tuần");
        if (delivery.arrivedAt !== null)
          throw new HttpError(
            409,
            "Trường đã xác nhận xe đến, không sửa được chuyến.",
          );
        if (delivery.status === "IN_TRANSIT")
          throw new HttpError(
            409,
            "Chuyến đang giao hàng đã niêm phong khai báo. Vui lòng gửi yêu cầu điều chỉnh (Admin NCC duyệt).",
            "SEALED_RECORD",
          );
        if (!supplierCanEdit(delivery))
          throw new HttpError(409, "Chuyến này không còn sửa được.");

        const itemByEntry = new Map(
          delivery.deliveryItems.map((item) => [item.ingredientEntryId, item]),
        );
        const sourceChanges = (body.sources ?? []).flatMap((source) => {
          const item = itemByEntry.get(source.ingredientEntryId);
          if (!item)
            throw new HttpError(400, "Có nguyên liệu không thuộc chuyến này.");
          return item.sourceFacilityId === source.sourceFacilityId
            ? []
            : [{ item, facilityId: source.sourceFacilityId }];
        });
        if (sourceChanges.length) {
          const facilityIds = [
            ...new Set(sourceChanges.map((change) => change.facilityId)),
          ];
          await deps.deliveries.lockSourceFacilities(
            tx,
            supplierId,
            facilityIds,
          );
          const facilities = new Map(
            (
              await deps.deliveries.findSourceFacilitiesByIds(tx, facilityIds)
            ).map((facility) => [facility.id, facility]),
          );
          for (const id of facilityIds) {
            const facility = facilities.get(id);
            if (!facility || facility.supplierId !== supplierId)
              throw new HttpError(
                404,
                "Không tìm thấy cơ sở cung cấp thuộc nhà cung cấp",
              );
            if (facility.status !== "ACTIVE")
              throw new HttpError(409, "Cơ sở cung cấp đang ngừng hoạt động");
          }
          const changeCheckByIngredient = new Map<
            string,
            {
              ingredientId: string;
              ingredientName: string | null;
              sourceFacilityIds: Set<string>;
            }
          >();
          for (const change of sourceChanges) {
            const ingId = change.item.ingredientId;
            if (!ingId) continue;
            const entry = changeCheckByIngredient.get(ingId) ?? {
              ingredientId: ingId,
              ingredientName: change.item.ingredientNameSnapshot,
              sourceFacilityIds: new Set<string>(),
            };
            entry.sourceFacilityIds.add(change.facilityId);
            changeCheckByIngredient.set(ingId, entry);
          }
          if (changeCheckByIngredient.size > 0) {
            await deps.assertSourceAllowed(tx, {
              schoolId: week.schoolId,
              supplierId,
              items: [...changeCheckByIngredient.values()].map((item) => ({
                ingredientId: item.ingredientId,
                ingredientName: item.ingredientName,
                sourceFacilityIds: [...item.sourceFacilityIds],
              })),
              actionDescription: "lập phiếu giao hàng",
            });
          }
          if (delivery.supplyRequestId)
            await deps.guard.assertAccess(tx, principal, {
              operation: "START_ORDER_PROCESSING",
              orderId: delivery.supplyRequestId,
              requiredPermission: "delivery.manage",
              sourceFacilityIds: facilityIds,
            });
          for (const change of sourceChanges)
            await deps.repository.updateItemSource(
              tx,
              change.item.id,
              facilities.get(change.facilityId)!,
            );
        }

        const currentPlate = delivery.plannedVehiclePlate ?? week.vehiclePlate;
        const plateChanged =
          body.vehiclePlate !== undefined && body.vehiclePlate !== currentPlate;
        const nameChanged =
          body.driverName !== undefined &&
          body.driverName !== (delivery.driverName ?? week.driverName);
        const phoneChanged =
          body.driverPhone !== undefined &&
          body.driverPhone !== (delivery.driverPhone ?? week.driverPhone);
        if (
          !sourceChanges.length &&
          !plateChanged &&
          !nameChanged &&
          !phoneChanged
        )
          throw new HttpError(400, "Không có thông tin nào thay đổi.");
        if (plateChanged || nameChanged || phoneChanged)
          await deps.repository.updateDeliveryTransport(tx, delivery.id, {
            ...(plateChanged ? { plannedVehiclePlate: body.vehiclePlate } : {}),
            ...(nameChanged ? { driverName: body.driverName } : {}),
            ...(phoneChanged ? { driverPhone: body.driverPhone } : {}),
          });
        return readWeek(tx, { id: week.id });
      });
      return result;
    },

    /**
     * Tới ngày giao: chuyển phiếu giao của yêu cầu tuần sang "đang giao" với giờ đến = giờ giao của ngày
     * và biển số NCC đã nhập; ghi bằng chứng khai báo như bước xuất hàng.
     */
    async dispatchDue(): Promise<number> {
      const db = await deps.connect();
      const rows = await deps.repository.dueDeliveries(
        db,
        vietnamToday(deps.now()),
      );
      let dispatched = 0;
      for (const row of rows) {
        const request = row.SupplyRequest;
        // Biển số NCC sửa riêng cho ngày này (specs/weekly-delivery-day-edit), thiếu thì theo tuần.
        const plate = row.plannedVehiclePlate ?? request?.week?.vehiclePlate;
        const actorId = request?.week?.acceptedByUserId;
        if (!request?.requestedDeliveryDate || !plate || !actorId) continue;
        let proof: ProofRef | null = null;
        await db.$transaction(async (tx) => {
          proof = null;
          const count = await deps.deliveries.dispatchDelivery(tx, {
            scope: { supplierId: row.supplierId },
            deliveryId: row.id,
            expectedArrivalAt: arrivalAt(
              request.requestedDeliveryDate!,
              request.requestedDeliveryTime,
            ),
            vehiclePlate: plate,
          });
          if (count !== 1) return;
          dispatched += 1;
          proof = await deps.proofs.prepareDeliveryDeclared(
            tx,
            row.id,
            actorId,
          );
        });
        deps.proofs.scheduleAnchor(proof);
      }
      return dispatched;
    },
  };
}

export const supplyWeekService = createSupplyWeekService();
export type SupplyWeekService = ReturnType<typeof createSupplyWeekService>;
