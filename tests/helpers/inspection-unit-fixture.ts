import { Prisma } from "../../src/generated/prisma/client";
import type { AuthPrincipal } from "../../src/types/auth";
import { ROLES, ROLE_LABELS } from "../../src/constants/roles";
import { createDeliveryInspectionService as createInspectionServiceBase } from "../../src/modules/delivery/delivery.service";
import { withInspectionPhoto } from "./inspection-photo";

// Mock dùng chung cho Unit Test xác nhận xe đến (arrive) và nghiệm thu (decide), không cần PostgreSQL.

export type Tier = "PRIMARY" | "REQUIRED" | "OPTIONAL";
export type TierRow = { roleCode: string; tier: Tier };

export const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const schoolId = uid(1);
/** 2026-11-19 13:00 giờ Việt Nam. */
export const NOW = new Date("2026-11-19T06:00:00Z");

function staff(n: number, role: string, fullName: string): AuthPrincipal {
  return {
    id: uid(n),
    username: `user_${n}`,
    fullName,
    roleId: uid(n + 1),
    role,
    orgType: "SCHOOL",
    schoolId,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    permissions: ["delivery.view", "delivery.inspect"],
  };
}

export const kitchen = staff(20, ROLES.SCHOOL_KITCHEN_STAFF, "Nhân viên Bếp");
export const warehouse = staff(30, ROLES.INGREDIENT_MANAGEMENT, "Ban QL NL");
export const nutrition = staff(
  40,
  ROLES.SCHOOL_NUTRITION_OFFICER,
  "Nhân viên Dinh dưỡng",
);
export const parents = staff(50, ROLES.PARENTS_COMMITTEE, "Ban Phụ huynh");
export const ALL_STAFF = [kitchen, warehouse, nutrition, parents];

/** Cấu hình mặc định của trường: Bếp duyệt chính, Ban QL NL và Dinh dưỡng bắt buộc. */
export const DEFAULT_SCHOOL_TIERS: TierRow[] = [
  { roleCode: ROLES.SCHOOL_KITCHEN_STAFF, tier: "PRIMARY" },
  { roleCode: ROLES.INGREDIENT_MANAGEMENT, tier: "REQUIRED" },
  { roleCode: ROLES.SCHOOL_NUTRITION_OFFICER, tier: "REQUIRED" },
];

/** Snapshot lúc xe đến: 3 bộ phận theo cấu hình + Phụ huynh luôn tùy chọn. */
export function snapshotOf(
  k: Tier,
  w: Tier,
  n: Tier,
  p: Tier = "OPTIONAL",
): TierRow[] {
  return [
    { roleCode: ROLES.SCHOOL_KITCHEN_STAFF, tier: k },
    { roleCode: ROLES.INGREDIENT_MANAGEMENT, tier: w },
    { roleCode: ROLES.SCHOOL_NUTRITION_OFFICER, tier: n },
    { roleCode: ROLES.PARENTS_COMMITTEE, tier: p },
  ];
}

export type ApprovalSeed = {
  roleCode: string;
  decision: "APPROVE" | "REJECT";
  userId?: string;
  reason?: string | null;
};

export function createInspectionFixture(options?: {
  schoolTiers?: TierRow[];
  snapshot?: TierRow[];
  status?: string;
  approvals?: ApprovalSeed[];
  supplyRequest?: Record<string, unknown>;
  /** Xe chỉ chở đồ lưu kho (orderType DRY_STOCK). */
  dry?: boolean;
  expiryDate?: Date;
  traceabilityVersion?: number;
  /** Đợt giao không thuộc trường (lock không tìm thấy). */
  missing?: boolean;
}) {
  const deliveryId = uid(100);
  const handlingType = options?.dry ? "DRY_STOCK" : "DIRECT_USE";
  const schoolTiers = options?.schoolTiers ?? DEFAULT_SCHOOL_TIERS;

  let currentStatus = options?.status ?? "IN_TRANSIT";
  let arrivedAt: Date | null =
    currentStatus === "IN_TRANSIT" || currentStatus === "PREPARING"
      ? null
      : NOW;
  const approvals = (options?.approvals ?? []).map((a, idx) => ({
    ...a,
    userId: a.userId ?? uid(500 + idx),
    reason: a.reason ?? (a.decision === "REJECT" ? "Hỏng" : null),
  }));
  const snapshot = options?.snapshot ? [...options.snapshot] : [];
  let receivedLots = 0;
  let blockedLots = false;

  const roles = [
    { id: kitchen.roleId, code: ROLES.SCHOOL_KITCHEN_STAFF },
    { id: warehouse.roleId, code: ROLES.INGREDIENT_MANAGEMENT },
    { id: nutrition.roleId, code: ROLES.SCHOOL_NUTRITION_OFFICER },
    { id: parents.roleId, code: ROLES.PARENTS_COMMITTEE },
  ];

  const entry = {
    id: uid(402),
    schoolId,
    ingredientId: uid(401),
    status: "ACTIVE",
    handlingType,
  };
  const ingredient = {
    name: options?.dry ? "Gạo tẻ" : "Thịt lợn",
    supplierId: uid(90),
    ingredientCategory: null,
  };

  const row = () => ({
    id: deliveryId,
    deliveryNo: "DEL-001",
    schoolId,
    supplierId: uid(90),
    supplyRequestId: uid(91),
    creationMode: "REQUEST",
    traceabilityVersion: options?.traceabilityVersion ?? 1,
    status: currentStatus,
    expectedArrivalAt: NOW,
    arrivedAt,
    receivedAt: currentStatus === "RECEIVED" ? NOW : null,
    vehiclePlate: "29A-12345",
    note: null,
    Supplier: { name: "NCC A" },
    SupplyRequest: {
      requestNo: "SR-001",
      schoolId,
      supplierId: uid(90),
      status: "IN_PROGRESS",
      orderType: options?.dry ? "DRY_STOCK" : null,
      _count: {
        deliveries: approvals.filter((a) => a.decision === "REJECT").length,
      },
      ...options?.supplyRequest,
    },
    inspectionRoles: snapshot.map((s) => ({
      tier: s.tier,
      Role: { code: s.roleCode },
    })),
    deliveryApprovals: approvals.map((a, idx) => ({
      id: uid(200 + idx),
      roleId: roles.find((r) => r.code === a.roleCode)!.id,
      userId: a.userId,
      decision: a.decision,
      reason: a.reason,
      photoPublicId: null,
      photoHash: null,
      decidedAt: NOW,
      Role: {
        code: a.roleCode,
        name: ROLE_LABELS[a.roleCode as keyof typeof ROLE_LABELS] ?? a.roleCode,
      },
      User: { fullName: a.roleCode },
    })),
    deliveryItems: [
      {
        id: uid(400),
        ingredientId: uid(401),
        ingredientEntryId: uid(402),
        supplyRequestItemId: uid(403),
        sourceFacilityId: uid(88),
        actualQuantity: new Prisma.Decimal("10"),
        unit: "kg",
        Ingredient: ingredient,
        IngredientEntry: entry,
        SupplyRequestItem: {
          id: uid(403),
          supplyRequestId: uid(91),
          ingredientEntryId: uid(402),
          requestedQuantity: new Prisma.Decimal("10"),
          unit: "kg",
          IngredientEntry: { ...entry, Ingredient: ingredient },
        },
        ingredientLots: [
          {
            id: uid(300),
            lotCode: "LOT1",
            qrToken: "QR1",
            receivedQuantity: new Prisma.Decimal("10"),
            availableQuantity: new Prisma.Decimal("0"),
            unit: "kg",
            status: "BLOCKED",
            manufactureDate: null,
            expiryDate: options?.expiryDate ?? new Date("2027-01-01"),
            sourceFacilityId: uid(88),
            SourceFacility: { name: "Cơ sở A", supplierId: uid(90) },
          },
        ],
      },
    ],
  });

  const txMock = {
    schoolDeliveryInspectionRole: {
      findMany: () =>
        Promise.resolve(
          schoolTiers.map((r) => ({
            tier: r.tier,
            updatedAt: NOW,
            Role: { code: r.roleCode },
          })),
        ),
    },
    deliveryInspectionRole: {
      createMany: ({ data }: { data: { roleId: string; tier: Tier }[] }) => {
        for (const item of data) {
          const r = roles.find((role) => role.id === item.roleId);
          snapshot.push({ roleCode: r?.code ?? "", tier: item.tier });
        }
        return Promise.resolve({ count: data.length });
      },
      findMany: () => Promise.resolve([]),
    },
    role: {
      findMany: ({ where }: { where: { code: { in: string[] } } }) =>
        Promise.resolve(roles.filter((r) => where.code.in.includes(r.code))),
    },
    user: {
      findUnique: ({ where }: { where: { id: string } }) => {
        const u = ALL_STAFF.find((p) => p.id === where.id);
        return Promise.resolve(
          u
            ? {
                ...u,
                status: "ACTIVE",
                Role: {
                  code: u.role,
                  type: u.orgType,
                  rolePermissions: u.permissions.map((p) => ({
                    permission: { code: p, isActive: true },
                  })),
                },
                permissionDenials: [],
              }
            : null,
        );
      },
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    $queryRaw: () => Promise.resolve([]),
    ingredientEntry: { findMany: () => Promise.resolve([]) },
    delivery: {
      updateMany: ({
        data,
      }: {
        data: { status?: string; arrivedAt?: Date };
      }) => {
        if (data.status) currentStatus = data.status;
        if (data.arrivedAt) arrivedAt = data.arrivedAt;
        return Promise.resolve({ count: 1 });
      },
      update: ({ data }: { data: { status?: string } }) => {
        if (data.status) currentStatus = data.status;
        return Promise.resolve({});
      },
      findFirst: () => Promise.resolve(options?.missing ? null : row()),
      count: () => Promise.resolve(currentStatus === "REJECTED" ? 1 : 0),
    },
    deliveryApproval: {
      create: ({
        data,
      }: {
        data: {
          roleId: string;
          userId: string;
          decision: "APPROVE" | "REJECT";
          reason: string | null;
        };
      }) => {
        const r = roles.find((role) => role.id === data.roleId);
        approvals.push({
          roleCode: r?.code ?? "",
          decision: data.decision,
          userId: data.userId,
          reason: data.reason,
        });
        return Promise.resolve({});
      },
    },
    ingredientLot: {
      updateMany: ({ data }: { data: { status?: string } }) => {
        if (data.status !== "AVAILABLE") blockedLots = true;
        else receivedLots += 1;
        return Promise.resolve({ count: 1 });
      },
      count: () => Promise.resolve(0),
    },
    inventoryTransaction: {
      create: () => Promise.resolve({}),
      count: () => Promise.resolve(0),
    },
    supplyRequest: { update: () => Promise.resolve({}) },
    deliveryItem: {
      findMany: () => Promise.resolve([]),
      update: () => Promise.resolve({}),
    },
    supplyRequestItem: {
      findMany: () =>
        Promise.resolve([
          {
            id: uid(403),
            supplyRequestId: uid(91),
            ingredientEntryId: uid(402),
            requestedQuantity: new Prisma.Decimal("10"),
            unit: "kg",
            IngredientEntry: { ...entry, Ingredient: { supplierId: uid(90) } },
          },
        ]),
    },
    schoolBlockchainPolicy: { findFirst: () => Promise.resolve(null) },
    blockchainProof: {
      count: () => Promise.resolve(0),
      findFirst: () => Promise.resolve(null),
      create: () => Promise.resolve({ id: uid(99) }),
    },
  };

  const clientMock = {
    ...txMock,
    $transaction: (fn: (tx: unknown) => unknown) => fn(txMock),
  };

  const service = withInspectionPhoto(
    createInspectionServiceBase(
      () => Promise.resolve(clientMock as never),
      () => NOW,
      {
        prepareDeliveryInspected: () => Promise.resolve(null),
        scheduleAnchor: () => {},
      },
    ),
  );

  return {
    deliveryId,
    service,
    getStatus: () => currentStatus,
    getSnapshot: () => snapshot,
    getApprovals: () => approvals,
    receivedLots: () => receivedLots,
    lotsBlocked: () => blockedLots,
  };
}
