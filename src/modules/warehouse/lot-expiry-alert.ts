import { createHash } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import {
  readEmailAppUrl,
  readEmailLogoUrl,
  renderLetterEmail,
  type LetterEmail,
} from "../../utils/branded-email";
import {
  formatDateDMY,
  isoDateOnly,
  vietnamToday,
} from "../../utils/date-time";
import {
  lotExpiryAlertRepository,
  type AlertRecipientRow,
  type DueLotRow,
  type LotExpiryAlertRepository,
  type LotExpiryOutboxRow,
} from "./lot-expiry-alert.repository";

/**
 * Cảnh báo đồ kho sắp hết hạn (specs/school-time-windows FR-012, FR-014): từ 07:00 giờ Việt Nam mỗi
 * ngày (kể cả cuối tuần), mỗi trường nhận MỘT email tổng hợp các lô đồ lưu kho (`DRY_STOCK`) còn tồn
 * sẽ hết hạn vào ngày mai; đồ tươi không được báo.
 * Nhật ký theo lô (UNIQUE) và `EmailOutbox` ghi cùng một transaction cho mỗi trường nên mỗi lô chỉ
 * được báo một lần, kể cả khi chạy lặp hoặc song song nhiều tiến trình. Email chỉ được ghi vào outbox
 * như bộ nhắc thực đơn; worker outbox lo việc gửi.
 */

export const LOT_EXPIRY_ALERT_HOUR = 7;
export const LOT_EXPIRY_ALERT_INTERVAL_MS = 5 * 60 * 1000;

const DAY_MS = 86_400_000;
const VIETNAM_OFFSET_MS = 7 * 3_600_000;

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * Ngày hết hạn cần báo: ngày mai theo giờ Việt Nam (00:00 UTC để so với cột `@db.Date`);
 * `null` khi chưa tới 07:00 giờ Việt Nam.
 */
export function lotExpiryAlertDate(now: Date): Date | null {
  const vietnamHour = new Date(now.getTime() + VIETNAM_OFFSET_MS).getUTCHours();
  if (vietnamHour < LOT_EXPIRY_ALERT_HOUR) return null;
  return new Date(vietnamToday(now).getTime() + DAY_MS);
}

/**
 * Loại xử lý của lô, suy ra như luồng tiếp nhận: mục nguyên liệu của dòng giao, rồi tới mục của dòng
 * yêu cầu nhập; không xác định được thì coi là đồ tươi dùng trong ngày.
 */
export function lotHandlingType(lot: DueLotRow): "DRY_STOCK" | "DIRECT_USE" {
  return (
    lot.DeliveryItem.IngredientEntry?.handlingType ??
    lot.DeliveryItem.SupplyRequestItem?.IngredientEntry.handlingType ??
    "DIRECT_USE"
  );
}

/**
 * Lô đồ lưu kho (`DRY_STOCK`) còn tồn trong kho (`AVAILABLE`, còn hàng, chuyến đã nhận), hết hạn đúng
 * ngày cần báo, chưa có nhật ký.
 */
export function isDueLot(lot: DueLotRow, expiryDate: Date): boolean {
  return (
    lotHandlingType(lot) === "DRY_STOCK" &&
    lot.status === "AVAILABLE" &&
    lot.availableQuantity.gt(0) &&
    lot.expiryDate !== null &&
    isoDateOnly(lot.expiryDate) === isoDateOnly(expiryDate) &&
    !lot.expiryAlertDispatch &&
    lot.DeliveryItem.Delivery.status === "RECEIVED"
  );
}

export interface SchoolExpiringLots {
  schoolId: string;
  schoolName: string;
  lots: DueLotRow[];
}

const ingredientName = (lot: DueLotRow) =>
  lot.DeliveryItem.ingredientNameSnapshot ?? lot.DeliveryItem.Ingredient.name;

/** Gom lô theo trường của chuyến giao; trong mỗi trường sắp theo tên nguyên liệu rồi mã lô. */
export function groupLotsBySchool(lots: DueLotRow[]): SchoolExpiringLots[] {
  const groups = new Map<string, SchoolExpiringLots>();
  for (const lot of lots) {
    const delivery = lot.DeliveryItem.Delivery;
    const group = groups.get(delivery.schoolId) ?? {
      schoolId: delivery.schoolId,
      schoolName: delivery.School.name,
      lots: [],
    };
    group.lots.push(lot);
    groups.set(delivery.schoolId, group);
  }
  for (const group of groups.values())
    group.lots.sort(
      (a, b) =>
        ingredientName(a).localeCompare(ingredientName(b), "vi") ||
        a.lotCode.localeCompare(b.lotCode),
    );
  return [...groups.values()].sort((a, b) =>
    a.schoolId.localeCompare(b.schoolId),
  );
}

/** Người nhận hợp lệ: email đã chuẩn hoá (trim, chữ thường), đúng định dạng, không trùng. */
export function alertRecipients(
  users: AlertRecipientRow[],
): { email: string; fullName: string }[] {
  const seen = new Set<string>();
  return users.flatMap((user) => {
    const email = user.email?.trim().toLowerCase();
    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ||
      seen.has(email)
    )
      return [];
    seen.add(email);
    return [{ email, fullName: user.fullName }];
  });
}

const quantityText = (lot: DueLotRow) =>
  `${lot.availableQuantity.toNumber().toLocaleString("vi-VN", {
    maximumFractionDigits: 3,
  })} ${lot.unit}`;

/** Một dòng trong email: tên nguyên liệu, mã lô, lượng tồn + đơn vị, hạn dùng (dd/mm/yyyy). */
export function lotExpiryLine(lot: DueLotRow): string {
  const expiry = lot.expiryDate ? formatDateDMY(lot.expiryDate) : "";
  return `${ingredientName(lot)} — lô ${lot.lotCode}: còn ${quantityText(lot)} — hạn dùng ${expiry}`;
}

export function lotExpirySubject(
  group: SchoolExpiringLots,
  expiryDate: Date,
): string {
  return `[FoodPrint] Cảnh báo ${group.lots.length} lô nguyên liệu trong kho hết hạn ngày ${formatDateDMY(expiryDate)}`;
}

export function buildLotExpiryEmail(
  group: SchoolExpiringLots,
  expiryDate: Date,
  fullName: string,
  appUrl: string | null,
): LetterEmail {
  const date = formatDateDMY(expiryDate);
  return {
    title: lotExpirySubject(group, expiryDate),
    preheader: `${group.lots.length} lô nguyên liệu trong kho của ${group.schoolName} sẽ hết hạn dùng vào ngày ${date}.`,
    greeting: `Kính gửi ${fullName},`,
    intro: [
      "Các lô nguyên liệu dưới đây còn tồn trong kho và sẽ hết hạn dùng vào ngày mai. Vui lòng kiểm tra kho và sắp xếp sử dụng hoặc xử lý kịp thời.",
    ],
    fields: [
      { label: "Trường", value: group.schoolName },
      { label: "Hạn dùng", value: date },
      { label: "Số lô", value: String(group.lots.length) },
    ],
    bullets: group.lots.map(lotExpiryLine),
    action: appUrl
      ? {
          label: "Mở kho nguyên liệu",
          url: new URL("/school/warehouse-management", appUrl).toString(),
        }
      : null,
  };
}

/** Dòng outbox cho từng người nhận; khoá sự kiện gắn với trường, ngày hết hạn và đúng tập lô. */
export function lotExpiryOutboxRows(
  group: SchoolExpiringLots,
  expiryDate: Date,
  recipients: { email: string; fullName: string }[],
  options: { logoUrl: string | null; appUrl: string | null },
): LotExpiryOutboxRow[] {
  const subject = Array.from(lotExpirySubject(group, expiryDate))
    .slice(0, 255)
    .join("");
  const lotsKey = hash(
    group.lots
      .map((lot) => lot.id)
      .sort()
      .join("|"),
  ).slice(0, 24);
  return recipients.map((recipient) => {
    const { html, text } = renderLetterEmail(
      buildLotExpiryEmail(
        group,
        expiryDate,
        recipient.fullName,
        options.appUrl,
      ),
      { logoUrl: options.logoUrl },
    );
    return {
      menuEventKey: `lot-expiry/${group.schoolId}/${isoDateOnly(expiryDate)}/${lotsKey}/${hash(recipient.email)}`,
      recipientEmail: recipient.email,
      subject,
      text,
      html,
    };
  });
}

export interface LotExpiryAlertOptions {
  now?: Date;
  repository?: LotExpiryAlertRepository;
  logError?: (message: string) => void;
}

export interface LotExpiryAlertResult {
  /** Số trường đã ghi nhật ký + outbox ở lượt này. */
  schools: number;
  lots: number;
  emails: number;
}

/**
 * Một lượt quét: trước 07:00 giờ Việt Nam không làm gì. Mỗi trường một transaction; trường không có
 * người nhận thì không ghi nhật ký; vi phạm UNIQUE của nhật ký nghĩa là tiến trình khác đã gửi nên bỏ
 * qua trường đó. Lỗi khác chỉ ghi log (không ghi địa chỉ email) rồi chuyển sang trường tiếp theo.
 */
export async function runLotExpiryAlerts(
  db: PrismaClient,
  options: LotExpiryAlertOptions = {},
): Promise<LotExpiryAlertResult> {
  const result: LotExpiryAlertResult = { schools: 0, lots: 0, emails: 0 };
  const expiryDate = lotExpiryAlertDate(options.now ?? new Date());
  if (!expiryDate) return result;
  const repository = options.repository ?? lotExpiryAlertRepository;
  const logError = options.logError ?? console.error;
  const lots = (await repository.findDueLots(db, expiryDate)).filter((lot) =>
    isDueLot(lot, expiryDate),
  );
  if (!lots.length) return result;
  const emailOptions = {
    logoUrl: readEmailLogoUrl(),
    appUrl: readEmailAppUrl(),
  };
  for (const group of groupLotsBySchool(lots)) {
    try {
      const recipients = alertRecipients(
        await repository.recipients(db, group.schoolId),
      );
      if (!recipients.length) continue;
      const rows = lotExpiryOutboxRows(
        group,
        expiryDate,
        recipients,
        emailOptions,
      );
      const lotIds = group.lots.map((lot) => lot.id);
      const queued = await db.$transaction(async (tx) => {
        await repository.recordDispatches(tx, lotIds);
        return repository.queueEmails(tx, rows);
      });
      result.schools += 1;
      result.lots += lotIds.length;
      result.emails += queued;
    } catch (error) {
      if (repository.isDuplicateDispatch(error)) continue;
      logError(
        `Chưa ghi được cảnh báo đồ kho sắp hết hạn cho một trường (${error instanceof Error ? error.name : "unknown"}), sẽ thử lại ở lượt sau.`,
      );
    }
  }
  return result;
}

export interface LotExpiryAlertRuntimeDependencies {
  run: (db: PrismaClient) => Promise<unknown>;
  schedule: (tick: () => void) => () => void;
  logError: (message: string) => void;
}

function scheduleEvery(tick: () => void) {
  const timer = setInterval(tick, LOT_EXPIRY_ALERT_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Chạy job cảnh báo đồ kho sắp hết hạn định kỳ (mỗi 5 phút) trong tiến trình API; không chạy chồng;
 * `stop()` chờ lượt đang chạy.
 */
export function startLotExpiryAlertRuntime(
  db: PrismaClient,
  dependencies: Partial<LotExpiryAlertRuntimeDependencies> = {},
): { stop(): Promise<void> } {
  const logError = dependencies.logError ?? console.error;
  const run =
    dependencies.run ??
    ((client: PrismaClient) => runLotExpiryAlerts(client, { logError }));
  const schedule = dependencies.schedule ?? scheduleEvery;
  let closing = false;
  let active: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const tick = () => {
    if (closing || active) return;
    active = Promise.resolve()
      .then(() => run(db))
      .then(() => undefined)
      .catch(() =>
        logError("Job cảnh báo đồ kho sắp hết hạn tạm thời không hoạt động."),
      )
      .finally(() => {
        active = undefined;
      });
  };
  const cancel = schedule(tick);
  tick();
  return {
    stop(): Promise<void> {
      stopping ??= (async () => {
        closing = true;
        cancel();
        await active;
      })();
      return stopping;
    },
  };
}
