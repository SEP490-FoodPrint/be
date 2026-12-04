import type { Prisma } from "../../generated/prisma/client";
import { mealCodeSelect, mealCodeWhere } from "../../utils/school-meal-code";

export function findDraftForMeal(
  tx: Prisma.TransactionClient,
  schoolId: string,
  mealDate: Date,
  code: string,
) {
  return tx.mealAllocationDraft.findFirst({
    where: { schoolId, mealDate, ...mealCodeWhere(code) },
  });
}

export function listUnappliedDrafts(
  tx: Prisma.TransactionClient,
  schoolId: string,
  mealDate: Date,
) {
  return tx.mealAllocationDraft.findMany({
    where: { schoolId, mealDate, state: "DRAFT" },
    select: mealCodeSelect,
  });
}

export async function findDraftSchoolMealId(
  tx: Prisma.TransactionClient,
  schoolId: string,
  code: string,
) {
  const meal = await tx.schoolMeal.findUnique({
    where: { schoolId_code: { schoolId, code } },
    select: { id: true },
  });
  return meal?.id;
}

type DraftKey = Pick<
  Prisma.MealAllocationDraftUncheckedCreateInput,
  "schoolId" | "mealDate" | "schoolMealId"
>;

export function findQueuedDraft(tx: Prisma.TransactionClient, key: DraftKey) {
  return tx.mealAllocationDraft.findUnique({
    where: { schoolId_mealDate_schoolMealId: key },
    select: { state: true },
  });
}

export function enqueueDraft(
  tx: Prisma.TransactionClient,
  key: DraftKey,
  mealType: Prisma.MealAllocationDraftUncheckedCreateInput["mealType"],
  revision: string,
) {
  return tx.mealAllocationDraft.createMany({
    data: { ...key, mealType, state: "PENDING", revision },
    skipDuplicates: true,
  });
}

export function saveDraft(
  tx: Prisma.TransactionClient,
  key: DraftKey,
  draft: {
    mealType: Prisma.MealAllocationDraftUncheckedCreateInput["mealType"];
    revision: string;
    sourceRevision: string;
    plan: Prisma.InputJsonValue;
  },
) {
  const { mealType, ...contents } = draft;
  const values = { ...contents, state: "DRAFT", error: null };
  return tx.mealAllocationDraft.upsert({
    where: { schoolId_mealDate_schoolMealId: key },
    update: values,
    create: { ...key, mealType, ...values },
  });
}

export function deleteDraftForMeal(
  tx: Prisma.TransactionClient,
  schoolId: string,
  mealDate: Date,
  code: string,
) {
  return tx.mealAllocationDraft.deleteMany({
    where: { schoolId, mealDate, ...mealCodeWhere(code) },
  });
}

export function retryDraftForMeal(
  tx: Prisma.TransactionClient,
  schoolId: string,
  mealDate: Date,
  code: string,
  revision: string,
) {
  return tx.mealAllocationDraft.updateMany({
    where: { schoolId, mealDate, ...mealCodeWhere(code), state: "FAILED" },
    data: { state: "PENDING", revision, error: null },
  });
}
