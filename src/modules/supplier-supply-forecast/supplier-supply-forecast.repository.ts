import type { Prisma } from "../../generated/prisma/client";
import type { SchoolWindowProcessCode } from "../school-time-window/school-process";

const forecastProcesses = [
  "SUPPLY_REQUEST_BATCH_1",
  "DELIVERY_RECEIPT_BATCH_1",
  "SUPPLY_REQUEST_BATCH_2",
  "DELIVERY_RECEIPT_BATCH_2",
] satisfies SchoolWindowProcessCode[];

export type SupplierContractDates = {
  startsOn: Date | null;
  endsOn: Date | null;
};

export type SupplierForecastDb = Prisma.TransactionClient;

export async function loadSupplierSchoolScope(
  tx: Pick<SupplierForecastDb, "school" | "supplierRestriction">,
  supplierId: string,
  schoolId?: string,
) {
  const activeContract = { supplierId, status: "ACTIVE" };
  const [schools, pause] = await Promise.all([
    tx.school.findMany({
      where: {
        id: schoolId,
        supplierContracts: { some: activeContract },
      },
      select: {
        id: true,
        name: true,
        supplierContracts: {
          where: activeContract,
          select: { startsOn: true, endsOn: true },
        },
        schoolSupplierRelationships: {
          where: { supplierId, status: { in: ["ACTIVE", "SUSPENDED"] } },
          select: { status: true },
        },
        processWindows: {
          where: { process: { in: forecastProcesses } },
          select: { process: true, timeOfDay: true },
        },
      },
    }),
    tx.supplierRestriction.findFirst({
      where: {
        supplierId,
        restrictionType: "PAUSE_INTAKE",
        isActive: true,
        liftedAt: null,
      },
      select: { id: true },
    }),
  ]);

  return {
    intakePaused: pause !== null,
    schools: schools.map((school) => ({
      schoolId: school.id,
      schoolName: school.name,
      contracts: school.supplierContracts,
      relationshipStatus:
        school.schoolSupplierRelationships[0]?.status === "SUSPENDED"
          ? ("SUSPENDED" as const)
          : ("ACTIVE" as const),
      windows: new Map(
        school.processWindows.map(({ process, timeOfDay }) => [
          process,
          timeOfDay,
        ]),
      ),
    })),
  };
}

export async function loadSupplierSchoolWeekSummaries(
  tx: SupplierForecastDb,
  supplierId: string,
  schoolIds: string[],
  weekStart: Date,
  nextMonday: Date,
) {
  const inWeek = { gte: weekStart, lt: nextMonday };
  const [schools, orderedCells] = await Promise.all([
    tx.school.findMany({
      where: { id: { in: schoolIds } },
      select: {
        id: true,
        classes: {
          where: {
            status: "ACTIVE",
            registeredMealPortions: { gt: 0 },
            gradeId: { not: null },
          },
          select: { gradeId: true },
        },
        weeklyMenus: {
          where: { weekStartDate: weekStart, status: "APPROVED" },
          select: {
            isSchoolWide: true,
            grades: { select: { gradeId: true } },
            menuDays: {
              where: { menuDate: inWeek },
              select: { menuDate: true },
            },
          },
        },
        mealPauses: {
          where: {
            status: "ACTIVE",
            fromDate: { lt: nextMonday },
            OR: [{ toDate: null }, { toDate: { gte: weekStart } }],
          },
          select: { fromDate: true, toDate: true },
        },
      },
    }),
    tx.supplyRequest.groupBy({
      by: ["schoolId", "requestedDeliveryDate", "batchNo"],
      where: {
        supplierId,
        schoolId: { in: schoolIds },
        requestedDeliveryDate: inWeek,
        batchNo: { in: [1, 2] },
        orderType: "DIRECT_USE",
        status: { notIn: ["DRAFT", "CANCELLED"] },
      },
    }),
  ]);
  return { schools, orderedCells };
}

export async function findPreferredApprovedWeek(
  tx: SupplierForecastDb,
  schoolId: string,
  currentMonday: Date,
  nextMonday: Date,
) {
  return tx.weeklyMenu.findFirst({
    where: {
      schoolId,
      status: "APPROVED",
      OR: [
        { weekStartDate: nextMonday },
        { weekStartDate: { lte: currentMonday } },
      ],
    },
    orderBy: { weekStartDate: "desc" },
    select: { weekStartDate: true },
  });
}

export async function loadSupplierSchoolWeek(
  tx: SupplierForecastDb,
  supplierId: string,
  schoolId: string,
  weekStart: Date,
  nextMonday: Date,
) {
  const inWeek = { gte: weekStart, lt: nextMonday };
  const [school, orders] = await Promise.all([
    tx.school.findUnique({
      where: { id: schoolId },
      select: {
        classes: {
          where: { status: "ACTIVE", registeredMealPortions: { gt: 0 } },
          select: { gradeId: true },
        },
        weeklyMenus: {
          where: { menuDays: { some: { menuDate: inWeek } } },
          select: {
            status: true,
            isSchoolWide: true,
            grades: { select: { gradeId: true } },
            menuDays: {
              where: { menuDate: inWeek },
              select: { menuDate: true },
            },
          },
        },
        mealPauses: {
          where: {
            status: "ACTIVE",
            fromDate: { lt: nextMonday },
            OR: [{ toDate: null }, { toDate: { gte: weekStart } }],
          },
          select: { fromDate: true, toDate: true },
        },
      },
    }),
    tx.supplyRequest.findMany({
      where: {
        supplierId,
        schoolId,
        requestedDeliveryDate: inWeek,
        batchNo: { in: [1, 2] },
        orderType: "DIRECT_USE",
        status: { notIn: ["DRAFT", "CANCELLED"] },
      },
      select: {
        id: true,
        requestNo: true,
        requestedDeliveryDate: true,
        batchNo: true,
        // Chuyến giao của đơn: đợt "Đã giao" khi trường đã kiểm tra xong (RECEIVED).
        deliveries: {
          where: { status: { notIn: ["CANCELLED", "CANCELLED_MEAL"] } },
          select: { status: true },
        },
        supplyRequestItems: {
          where: { IngredientEntry: { schoolId, Ingredient: { supplierId } } },
          select: {
            ingredientEntryId: true,
            unit: true,
            requestedQuantity: true,
            IngredientEntry: {
              select: { Ingredient: { select: { name: true } } },
            },
          },
          orderBy: { ingredientEntryId: "asc" },
        },
      },
      orderBy: { requestNo: "asc" },
    }),
  ]);
  return { school, orders };
}
