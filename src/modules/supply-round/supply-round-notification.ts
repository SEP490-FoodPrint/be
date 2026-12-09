import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { readClientOrigin } from "../../config/env";
import { getPrisma } from "../../utils/database";
import { formatDateDMY } from "../../utils/date-time";
import { sendMail, type MailOptions } from "../../utils/mailer";
import { convertQuantity } from "../../utils/quantity-conversion";
import {
  readEmailLogoUrl,
  renderLetterEmail,
  type LetterEmail,
} from "../../utils/branded-email";
import { emailConfigured } from "../menu-notification/menu-notification.service";
import type { RoundEvents } from "./round-events";
import {
  TOP_UP_APPROVED_STATUSES,
  TOP_UP_PREVIEW_STATUSES,
  incomingLotWhere,
  topUpLineWhere,
} from "./top-up";

/**
 * Mail thông báo của Đợt 2 nấu riêng (BUG-2 mục 7), gửi thẳng sau khi commit:
 * - E1: Kho — có món mới chờ duyệt bổ sung lưu mẫu (gộp theo đợt);
 * - E2: NCC — chuyến chuyển sang bước xác nhận bổ sung lưu mẫu;
 * - E3: NCC — chuyến sang bước vận chuyển mà không cần bổ sung lưu mẫu.
 * Gửi mail không bao giờ làm hỏng nghiệp vụ: lỗi chỉ ghi log, không ghi địa chỉ email.
 */

type Sender = (mail: MailOptions) => Promise<{ id: string }>;
type Logger = (message: string) => void;
type Recipient = { email: string; fullName: string };
export type RoundKeyForMail = {
  schoolId: string;
  deliveryDate: Date;
  batchNo: number;
};

const quantityText = (value: Prisma.Decimal | number | string, unit: string) =>
  `${Number(value).toLocaleString("vi-VN", { maximumFractionDigits: 3 })} ${unit}`;
const shortHash = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 24);

function appLink(path: string): string | undefined {
  try {
    return `${readClientOrigin()}${path}`;
  } catch {
    return undefined;
  }
}

/** Người nhận theo quyền: tài khoản đang hoạt động của đơn vị có quyền `permission`, có email, không trùng. */
export async function recipientsWithPermission(
  db: Pick<PrismaClient, "user">,
  scope: { schoolId: string } | { supplierId: string },
  permission: string,
): Promise<Recipient[]> {
  const users = await db.user.findMany({
    where: {
      ...scope,
      status: "ACTIVE",
      Role: {
        rolePermissions: {
          some: { permission: { code: permission, isActive: true } },
        },
      },
    },
    select: { email: true, fullName: true },
  });
  const seen = new Set<string>();
  return users.flatMap((user) => {
    const key = user.email?.trim().toLowerCase();
    if (!user.email || !key || seen.has(key)) return [];
    seen.add(key);
    return [{ email: user.email, fullName: user.fullName }];
  });
}

export type SupplierStageNotice = {
  deliveryId: string;
  kind: "TOP_UP" | "NO_TOP_UP";
};

/** Sự kiện chuyến cần báo NCC khi sẵn sàng giao (TASK-30: hệ thống tự cộng phần lưu mẫu, không còn bước xác nhận). */
export function supplierStageNotices(
  events: RoundEvents,
): SupplierStageNotice[] {
  const latest = new Map<string, RoundEvents["stageChanges"][number]>();
  for (const change of events.stageChanges)
    latest.set(change.deliveryId, change);
  const notices: SupplierStageNotice[] = [];
  for (const change of latest.values()) {
    if (change.to !== "READY_TO_DISPATCH") continue;
    notices.push({
      deliveryId: change.deliveryId,
      kind: change.topUp ? "TOP_UP" : "NO_TOP_UP",
    });
  }
  return notices;
}

export function createRoundNotifier(
  deps: {
    connect?: () => Promise<PrismaClient>;
    send?: Sender;
    configured?: () => boolean;
    log?: Logger;
  } = {},
) {
  const connect = deps.connect ?? getPrisma;
  const send = deps.send ?? sendMail;
  const configured = deps.configured ?? emailConfigured;
  const log = deps.log ?? ((message: string) => console.warn(message));

  async function sendToEach(
    recipients: Recipient[],
    subject: string,
    build: (fullName: string) => LetterEmail,
    key: string,
  ) {
    const logoUrl = readEmailLogoUrl();
    for (const recipient of recipients) {
      const { html, text } = renderLetterEmail(build(recipient.fullName), {
        logoUrl,
      });
      try {
        await send({
          to: recipient.email,
          subject,
          html,
          text,
          idempotencyKey: `${key}:${shortHash(recipient.email.toLowerCase())}`,
        });
      } catch {
        log(`Chưa gửi được email "${subject}" tới một người nhận.`);
      }
    }
  }

  async function warehouseApprovals(
    db: PrismaClient,
    key: RoundKeyForMail,
    pending: RoundEvents["pendingDishes"],
  ) {
    const byDish = new Map(pending.map((row) => [row.dishId, row]));
    if (!byDish.size) return;
    const roundId = pending[0].roundId;
    const [school, dishes, lines, recipients] = await Promise.all([
      db.school.findUnique({
        where: { id: key.schoolId },
        select: { name: true },
      }),
      db.dish.findMany({
        where: { id: { in: [...byDish.keys()] } },
        select: { id: true, name: true },
      }),
      db.cookingBatchLot.findMany({
        where: {
          ...topUpLineWhere(TOP_UP_PREVIEW_STATUSES, {
            BatchGroup: { supplyRoundId: roundId },
          }),
          dishId: { in: [...byDish.keys()] },
          IngredientLot: incomingLotWhere(key),
        },
        select: {
          sampleQuantity: true,
          unit: true,
          IngredientLot: {
            select: {
              DeliveryItem: {
                select: {
                  ingredientNameSnapshot: true,
                  Ingredient: { select: { name: true } },
                  Delivery: {
                    select: { Supplier: { select: { name: true } } },
                  },
                },
              },
            },
          },
        },
      }),
      recipientsWithPermission(
        db,
        { schoolId: key.schoolId },
        "cooking_plan.approve",
      ),
    ]);
    if (!recipients.length) return;
    const totals = new Map<string, Prisma.Decimal>();
    for (const line of lines) {
      const item = line.IngredientLot.DeliveryItem;
      const label = `${item.ingredientNameSnapshot ?? item.Ingredient.name} · ${item.Delivery.Supplier.name}`;
      const groupKey = JSON.stringify([label, line.unit]);
      totals.set(
        groupKey,
        (totals.get(groupKey) ?? new Prisma.Decimal(0)).add(
          line.sampleQuantity,
        ),
      );
    }
    const date = formatDateDMY(key.deliveryDate);
    const names = dishes.map((dish) => dish.name).sort();
    const subject = `[FoodPrint] Đợt ${key.batchNo} ngày ${date} cần duyệt bổ sung lưu mẫu (${names.length} món)`;
    const isoDate = key.deliveryDate.toISOString().slice(0, 10);
    const url = appLink(
      `/school/supply-round-plan?date=${isoDate}&batchNo=${key.batchNo}`,
    );
    const idempotency = `bug2-e1:${shortHash(
      [
        roundId,
        ...[...byDish.values()]
          .map((row) => `${row.dishId}:${row.planVersion}`)
          .sort(),
      ].join("|"),
    )}`;
    await sendToEach(
      recipients,
      subject,
      (fullName) => ({
        title: subject,
        preheader: `${names.length} món Đợt ${key.batchNo} ngày ${date} chờ kho duyệt bổ sung lưu mẫu.`,
        greeting: `Kính gửi ${fullName},`,
        intro: [
          `Hệ thống đã lập mẻ Đợt ${key.batchNo} và các món dưới đây cần nhà cung cấp giao thêm nguyên liệu để lưu mẫu. Vui lòng duyệt để nhà cung cấp xác nhận bổ sung.`,
        ],
        fields: [
          { label: "Trường", value: school?.name ?? "Không có thông tin" },
          { label: "Ngày giao", value: `${date} · Đợt ${key.batchNo}` },
          { label: "Món cần duyệt", value: names.join(", "), block: true },
        ],
        bullets: [...totals].map(([groupKey, total]) => {
          const [label, unit] = JSON.parse(groupKey) as [string, string];
          return `${label}: ${quantityText(total, unit)}`;
        }),
        ...(url
          ? { action: { label: `Mở kế hoạch mẻ Đợt ${key.batchNo}`, url } }
          : {}),
      }),
      idempotency,
    );
  }

  async function supplierStage(
    db: PrismaClient,
    deliveryId: string,
    kind: "TOP_UP" | "NO_TOP_UP",
  ) {
    const delivery = await db.delivery.findUnique({
      where: { id: deliveryId },
      select: {
        deliveryNo: true,
        supplierId: true,
        supplyRequestId: true,
        School: { select: { name: true } },
        SupplyRequest: {
          select: { requestedDeliveryDate: true, batchNo: true },
        },
      },
    });
    if (!delivery) return;
    const recipients = await recipientsWithPermission(
      db,
      { supplierId: delivery.supplierId },
      "delivery.manage",
    );
    if (!recipients.length) return;
    const lots =
      kind === "TOP_UP"
        ? (
            await db.ingredientLot.findMany({
              where: { DeliveryItem: { deliveryId } },
              orderBy: { id: "asc" },
              select: {
                lotCode: true,
                unit: true,
                DeliveryItem: {
                  select: {
                    ingredientNameSnapshot: true,
                    Ingredient: { select: { name: true } },
                  },
                },
                cookingBatchLots: {
                  where: topUpLineWhere(TOP_UP_APPROVED_STATUSES),
                  select: { sampleQuantity: true, unit: true },
                },
              },
            })
          ).flatMap((lot) => {
            const total = lot.cookingBatchLots.reduce(
              (sum, line) =>
                sum.add(
                  convertQuantity(line.sampleQuantity, line.unit, lot.unit),
                ),
              new Prisma.Decimal(0),
            );
            return total.gt(0)
              ? [
                  `${lot.DeliveryItem.ingredientNameSnapshot ?? lot.DeliveryItem.Ingredient.name} · lô ${lot.lotCode}: ${quantityText(total, lot.unit)}`,
                ]
              : [];
          })
        : [];
    const batchNo = delivery.SupplyRequest?.batchNo ?? 2;
    const date = delivery.SupplyRequest?.requestedDeliveryDate
      ? formatDateDMY(delivery.SupplyRequest.requestedDeliveryDate)
      : "Không có thông tin";
    const subject =
      kind === "TOP_UP"
        ? `[FoodPrint] Chuyến ${delivery.deliveryNo} sẵn sàng vận chuyển, nhà trường cần thêm nguyên liệu lưu mẫu`
        : `[FoodPrint] Chuyến ${delivery.deliveryNo} sẵn sàng vận chuyển, không cần bổ sung lưu mẫu`;
    const url = delivery.supplyRequestId
      ? appLink(`/supplier/supply-orders/${delivery.supplyRequestId}`)
      : undefined;
    await sendToEach(
      recipients,
      subject,
      (fullName) => ({
        title: subject,
        preheader:
          kind === "TOP_UP"
            ? `Nhà trường cần thêm nguyên liệu để bổ sung lưu mẫu cho chuyến ${delivery.deliveryNo}.`
            : `Chuyến ${delivery.deliveryNo} không cần bổ sung lưu mẫu.`,
        greeting: `Kính gửi ${fullName},`,
        intro: [
          kind === "TOP_UP"
            ? `Kế hoạch mẻ Đợt ${batchNo} đã chốt. Nhà trường cần thêm nguyên liệu để bổ sung lưu mẫu: hệ thống đã cộng phần dưới đây vào số lượng giao. Vui lòng chuẩn bị đủ, nhập giờ dự kiến đến trường và biển số xe để bắt đầu giao.`
            : `Kế hoạch mẻ Đợt ${batchNo} đã chốt và chuyến này không cần bổ sung lưu mẫu. Vui lòng nhập giờ dự kiến đến trường và biển số xe để bắt đầu giao.`,
        ],
        fields: [
          { label: "Trường", value: delivery.School.name },
          { label: "Ngày giao", value: `${date} · Đợt ${batchNo}` },
          { label: "Chuyến", value: delivery.deliveryNo },
        ],
        ...(lots.length ? { bullets: lots } : {}),
        ...(url ? { action: { label: "Mở đơn hàng", url } } : {}),
      }),
      `bug2-${kind === "TOP_UP" ? "e2" : "e3"}:${deliveryId}`,
    );
  }

  return async function notifyRoundEvents(
    key: RoundKeyForMail,
    events: RoundEvents,
  ): Promise<void> {
    const notices = supplierStageNotices(events);
    if (!events.pendingDishes.length && !notices.length) return;
    if (!configured()) return;
    try {
      const db = await connect();
      await warehouseApprovals(db, key, events.pendingDishes);
      for (const notice of notices)
        await supplierStage(db, notice.deliveryId, notice.kind);
    } catch (error) {
      log(
        `Không gửi được thông báo đợt giao (${error instanceof Error ? error.name : "unknown"}).`,
      );
    }
  };
}

export const notifyRoundEvents = createRoundNotifier();
