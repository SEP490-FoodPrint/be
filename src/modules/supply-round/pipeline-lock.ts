import type { Prisma } from "../../generated/prisma/client";
import { formatDateDMY, vietnamToday } from "../../utils/date-time";
import { HttpError } from "../../utils/http-error";
import {
  hasRunningMealDay,
  MEAL_ALLOCATED_STATUSES,
  readMealDayDone,
} from "../class/class-meal-lock";
import {
  readIngredientMenuDay,
  readIngredientOrderDays,
  readIngredientSchoolLinks,
  readOpenDeliveryDay,
  readRoundTwoOrder,
  readWasteRateBatchDays,
} from "./pipeline-lock.repository";

type Tx = Prisma.TransactionClient;

export async function assertSchoolMealSettingsUnlocked(
  tx: Tx,
  schoolId: string,
  setting: string,
) {
  const day =
    (await hasRunningMealDay(tx, schoolId, vietnamToday())) ??
    (await readOpenDeliveryDay(tx, { schoolId }))?.day;
  if (day)
    throw new HttpError(
      409,
      `Không thể đổi ${setting} khi quy trình suất ăn hoặc chuyến giao ngày ${formatDateDMY(day)} chưa hoàn tất.`,
    );
}

async function firstUnservedDay(
  tx: Tx,
  rows: { schoolId: string; requestedDeliveryDate: Date | null }[],
  done?: ReadonlySet<string>,
  doneCache?: Map<string, boolean>,
) {
  const checked = new Set<string>();
  for (const { schoolId, requestedDeliveryDate: day } of rows) {
    if (!day) continue;
    const key = `${schoolId}:${day.getTime()}`;
    if (checked.has(key)) continue;
    checked.add(key);
    let isDone = doneCache?.get(key);
    if (isDone === undefined) {
      isDone = await readMealDayDone(tx, schoolId, day, done);
      doneCache?.set(key, isDone);
    }
    if (!isDone) return day;
  }
  return null;
}

/**
 * Ngày đang khoá tỷ lệ hao hụt của một nguyên liệu, hoặc null (TASK-30 Q1/G1): khoá theo nguyên liệu
 * khi có ngày D >= hôm nay đã có đơn hoặc mẻ dùng nguyên liệu mà D chưa phân bổ xong bữa cuối
 * (mọi bữa có thực đơn ở ALLOCATED trở lên; không đợi bàn giao).
 */
export async function wasteRateLockedDay(
  tx: Tx,
  schoolId: string,
  entryId: string,
  /** Dùng chung khi kiểm tra nhiều nguyên liệu trong một lượt (ngày → đã phân bổ xong chưa). */
  doneCache?: Map<string, boolean>,
): Promise<Date | null> {
  const today = vietnamToday();
  const [orders, batches] = await Promise.all([
    readIngredientOrderDays(tx, today, { entryId, schoolId }),
    readWasteRateBatchDays(tx, schoolId, entryId, today),
  ]);
  return firstUnservedDay(
    tx,
    orders.concat(
      batches.map(({ menuDate }) => ({
        schoolId,
        requestedDeliveryDate: menuDate,
      })),
    ),
    MEAL_ALLOCATED_STATUSES,
    doneCache,
  );
}

export async function assertWasteRateUnlocked(
  tx: Tx,
  schoolId: string,
  entryId: string,
  ingredientName: string,
) {
  const day = await wasteRateLockedDay(tx, schoolId, entryId);
  if (day)
    throw new HttpError(
      409,
      `Không thể đổi tỷ lệ hao hụt vì nguyên liệu ${ingredientName} đang được dùng trong quy trình suất ăn ngày ${formatDateDMY(day)}.`,
    );
}

export async function assertIngredientHandlingUnlocked(
  tx: Tx,
  schoolId: string,
  ingredientIds: string[],
) {
  const delivery = await readOpenDeliveryDay(tx, {
    schoolId,
    ingredientIds,
  });
  if (delivery)
    throw new HttpError(
      409,
      `Không thể đổi loại xử lý nguyên liệu khi chuyến giao ${delivery.deliveryNo} ngày ${formatDateDMY(delivery.day)} chưa hoàn tất.`,
    );
  const day = await firstUnservedDay(
    tx,
    await readIngredientOrderDays(tx, vietnamToday(), {
      schoolId,
      ingredientIds,
    }),
  );
  if (day)
    throw new HttpError(
      409,
      `Không thể đổi loại xử lý nguyên liệu khi quy trình suất ăn hoặc chuyến giao ngày ${formatDateDMY(day)} chưa hoàn tất.`,
    );
}

export async function assertSupplierIngredientUnlocked(
  tx: Tx,
  ingredientId: string,
  change: "defaultUnit" | "status",
) {
  const today = vietnamToday();
  const unitChange = change === "defaultUnit";
  const day =
    (unitChange
      ? await readIngredientMenuDay(tx, ingredientId, today)
      : null) ??
    (
      await readOpenDeliveryDay(tx, {
        ingredientIds: [ingredientId],
        today: unitChange ? today : undefined,
      })
    )?.day ??
    (await firstUnservedDay(
      tx,
      await readIngredientOrderDays(tx, today, {
        ingredientIds: [ingredientId],
      }),
    ));
  if (day) {
    const action = unitChange ? "đổi đơn vị chuẩn" : "ngừng hoạt động";
    throw new HttpError(
      409,
      `Không thể ${action} vì nguyên liệu đang được dùng trong thực đơn, đơn hàng hoặc chuyến giao ngày ${formatDateDMY(day)}.`,
    );
  }
  if (!unitChange) await assertNoSchoolLinks(tx, ingredientId, today);
}

/** Nối tối đa 3 tên trường, phần còn lại ghi "và N trường khác". */
export function schoolList(names: string[]) {
  const shown = names.slice(0, 3).join(", ");
  const rest = names.length - 3;
  return rest > 0 ? `${shown} và ${rest} trường khác` : shown;
}

/** TASK-28: NCC không được ẩn nguyên liệu khi trường còn liên kết (L1 → L2 → L3). */
async function assertNoSchoolLinks(tx: Tx, ingredientId: string, today: Date) {
  const links = await readIngredientSchoolLinks(tx, ingredientId, today);
  if (links.contract.length)
    throw new HttpError(
      409,
      `Không thể ẩn nguyên liệu vì còn trong hợp đồng hiệu lực với trường ${schoolList(links.contract)}. Hãy chấm dứt hợp đồng trước.`,
    );
  if (links.dish.length)
    throw new HttpError(
      409,
      `Không thể ẩn nguyên liệu vì trường ${schoolList(links.dish)} đang dùng trong món. Trường cần chấm dứt hợp đồng hoặc thay nguyên liệu trong món trước.`,
    );
  if (links.seasoning.length)
    throw new HttpError(
      409,
      `Không thể ẩn nguyên liệu vì trường ${schoolList(links.seasoning)} đang dùng làm gia vị chung trong thực đơn sắp tới.`,
    );
}

export async function assertRoundTwoPortionGroupsUnlocked(
  tx: Tx,
  schoolId: string,
  day: Date,
  now: Date,
) {
  if (
    day >= vietnamToday(now) &&
    (await readRoundTwoOrder(tx, schoolId, day)) &&
    !(await readMealDayDone(tx, schoolId, day))
  )
    throw new HttpError(
      409,
      `Không thể sửa nhóm suất vì đã đặt đơn Đợt 2 cho ngày ${formatDateDMY(day)}.`,
    );
}
