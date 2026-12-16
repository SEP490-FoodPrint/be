/**
 * Chấm dứt hợp đồng trường – NCC (specs/supplier-contract-termination).
 * - Trường hoặc NCC gửi yêu cầu; hợp đồng còn hiệu lực tới hết ngày học cuối của tuần hiện tại (đặt `endsOn`, các
 *   kiểm tra đơn hàng hiện có tự chặn ngày giao sau đó). BGH chấm dứt khẩn: hiệu lực hôm nay. Bên kia xác nhận đã
 *   nhận trong 2 ngày (không ảnh hưởng hiệu lực).
 * - Chỉ hoàn tất khi ngày hiệu lực đã phân bổ xong mọi bữa: tự ghép nguyên liệu trùng tên, ngừng món không còn
 *   nguồn và mở lại thực đơn các ngày sau, ẩn dị ứng lớp, trả tồn kho NCC cũ, hủy đơn NCC cũ sau ngày hiệu lực.
 * - Bên gửi được rút trước ngày hiệu lực (khôi phục `endsOn`).
 * - Trường ghép nguyên liệu của NCC cũ sang NCC khác; hết ngày hiệu lực job áp dụng bảng ghép, đóng hợp đồng,
 *   hủy liên kết nếu không còn hợp đồng nào. Ghép sau ngày hiệu lực áp dụng ngay.
 */
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  authorizationTransaction,
  databaseOperation,
  loadPrincipal,
} from "../../utils/authorization";
import { appAction, renderLetterEmail } from "../../utils/branded-email";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import {
  auditLogWriter,
  type AuditLogWriter,
} from "../audit-log/audit-log.service";
import {
  mealPauseRepository,
  type PauseRow,
} from "../meal-pause/meal-pause.repository";
import { createMealPauseService } from "../meal-pause/meal-pause.service";
import { pauseStartError, weekdayDate } from "../meal-pause/meal-pause.rules";
import { addDays, vietnamDate } from "../school-time-window/batch1-meal";
import { lockSupplier } from "../supplier-onboarding/supplier-onboarding.repository";
import {
  assertContractManager,
  schoolScope,
} from "../supplier-onboarding/supplier-onboarding.service";
import {
  applyReplacement,
  cancelOrders,
  convertible,
  removeEntries,
  replacementIssues,
  restoreAfterLateMapping,
  returnStock,
  type ReplacementPlan,
  type TerminationOutcome,
} from "./contract-termination.apply";
import {
  contractTerminationRepository,
  type ContractTerminationRepository,
  type EntryRow,
  type TerminationRow,
} from "./contract-termination.repository";
import {
  REPLACEMENT_REMINDER_AFTER_DAYS,
  acknowledgeDeadline,
  formatDay,
  isReminderHour,
  isTerminationDue,
  normalizeIngredientName,
  otherSide,
  rankSuggestions,
  terminationEffectiveOn,
  type TerminationSide,
  type TerminationStatus,
} from "./contract-termination.rules";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

export type Party =
  | { side: "SCHOOL"; schoolId: string }
  | { side: "SUPPLIER"; supplierId: string };

/** Nút trong email tới yêu cầu chấm dứt hợp đồng, đúng màn của bên nhận (trường hoặc NCC). */
const termLink = (label: string, side: TerminationSide, id: string) =>
  appAction(
    label,
    side === "SCHOOL"
      ? `/school/contract-terminations/${id}`
      : `/supplier/contract-terminations/${id}`,
  );

const SIDE_LABEL: Record<TerminationSide, string> = {
  SCHOOL: "Nhà trường",
  SUPPLIER: "Nhà cung cấp",
};

function supplierParty(principal: AuthPrincipal, ...permissions: string[]) {
  if (
    principal.orgType !== "SUPPLIER" ||
    principal.role !== ROLES.INGREDIENT_SUPPLIER_ADMIN ||
    !principal.supplierId
  )
    throw new HttpError(
      403,
      "Chỉ quản trị viên nhà cung cấp hoặc Ban Giám hiệu được thao tác.",
    );
  assertPermission(principal, ...permissions);
  return { side: "SUPPLIER" as const, supplierId: principal.supplierId };
}

/** Bên được gửi, rút, xác nhận yêu cầu. */
export function writeParty(principal: AuthPrincipal): Party {
  if (principal.orgType === "SCHOOL")
    return { side: "SCHOOL", schoolId: assertContractManager(principal) };
  return supplierParty(principal, "supplier_contract.terminate");
}

/** Bên được xem yêu cầu. */
export function readParty(principal: AuthPrincipal): Party {
  if (principal.orgType === "SCHOOL")
    return {
      side: "SCHOOL",
      schoolId: schoolScope(
        principal,
        "supplier_relationship.view",
        "supplier_relationship.manage",
        "menu.update",
      ),
    };
  return supplierParty(
    principal,
    "supplier_relationship.view",
    "supplier_contract.terminate",
  );
}

/** Bên được sửa bảng ghép: chỉ Ban Giám hiệu của trường (FR-020). */
export function mappingParty(principal: AuthPrincipal): Party {
  if (
    principal.orgType === "SCHOOL" &&
    principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD
  )
    throw new HttpError(
      403,
      "Chỉ Ban Giám hiệu mới có quyền chọn nguyên liệu thay thế.",
    );
  const party = writeParty(principal);
  if (party.side !== "SCHOOL")
    throw new HttpError(
      403,
      "Chỉ Ban Giám hiệu mới có quyền chọn nguyên liệu thay thế.",
    );
  return party;
}

/** Người xem cảnh báo chấm dứt: BGH, nhân viên dinh dưỡng (FR-019) và Ban quản lý nguyên liệu (chỉ xem). */
const NOTICE_ROLES: readonly string[] = [
  ROLES.SCHOOL_MANAGEMENT_BOARD,
  ROLES.SCHOOL_NUTRITION_OFFICER,
  ROLES.INGREDIENT_MANAGEMENT,
];

export function noticeParty(principal: AuthPrincipal) {
  if (principal.orgType !== "SCHOOL" || !NOTICE_ROLES.includes(principal.role))
    throw new HttpError(
      403,
      "Chỉ Ban Giám hiệu, nhân viên dinh dưỡng và Ban quản lý nguyên liệu xem cảnh báo này.",
    );
  return schoolScope(
    principal,
    "supplier_relationship.view",
    "supplier_relationship.manage",
    "menu.view",
    "menu.update",
  );
}

/** Người xem/tắt cảnh báo chấm dứt: phía trường (BGH, dinh dưỡng, BQL) và quản trị NCC. */
export function noticeTarget(principal: AuthPrincipal): Party {
  if (principal.orgType === "SUPPLIER")
    return supplierParty(
      principal,
      "supplier_relationship.view",
      "supplier_contract.terminate",
    );
  return { side: "SCHOOL", schoolId: noticeParty(principal) };
}

const owns = (
  party: Party,
  row: { schoolId: string; supplierId: string },
): boolean =>
  party.side === "SCHOOL"
    ? row.schoolId === party.schoolId
    : row.supplierId === party.supplierId;

const sameParty = (a: Party, b: Party) =>
  a.side === b.side &&
  (a.side === "SCHOOL"
    ? a.schoolId === (b as { schoolId: string }).schoolId
    : a.supplierId === (b as { supplierId: string }).supplierId);

const notFound = () =>
  new HttpError(404, "Không tìm thấy yêu cầu chấm dứt hợp đồng.");

const entryView = (entry: EntryRow) => ({
  entryId: entry.id,
  ingredientId: entry.ingredientId,
  name: entry.Ingredient.name,
  unit: entry.Ingredient.defaultUnit,
  category: entry.Ingredient.ingredientCategory?.categoryName ?? null,
  handlingType: entry.handlingType,
  dryStockKind: entry.dryStockKind,
  supplierId: entry.Ingredient.supplierId,
  supplierName: entry.Ingredient.Supplier.name,
});

const planOf = (
  schoolId: string,
  lastDay: Date,
  from: EntryRow,
  to: EntryRow,
): ReplacementPlan => ({
  schoolId,
  lastDay,
  from: {
    entryId: from.id,
    ingredientId: from.ingredientId,
    name: from.Ingredient.name,
    defaultUnit: from.Ingredient.defaultUnit,
  },
  to: {
    entryId: to.id,
    ingredientId: to.ingredientId,
    name: to.Ingredient.name,
    defaultUnit: to.Ingredient.defaultUnit,
  },
});

const sameHandling = (a: EntryRow, b: EntryRow) =>
  a.handlingType === b.handlingType &&
  (a.dryStockKind ?? null) === (b.dryStockKind ?? null);

/**
 * Gợi ý nguyên liệu đích (người dùng xác nhận): trùng tên, rồi tên này là phần đầu của tên kia ("Tôm" – "Tôm xú"),
 * rồi cùng danh mục; cùng cách xử lý và quy đổi được đơn vị tính (tránh lỗi 422 khi lưu).
 */
export function suggestTarget(from: EntryRow, candidates: EntryRow[]) {
  const usable = candidates.filter(
    (row) =>
      sameHandling(row, from) &&
      convertible(from.Ingredient.defaultUnit, row.Ingredient.defaultUnit),
  );
  const name = normalizeIngredientName(from.Ingredient.name);
  const category = from.Ingredient.ingredientCategory?.categoryName ?? null;
  return (
    usable.find(
      (row) => normalizeIngredientName(row.Ingredient.name) === name,
    ) ??
    usable.find((row) => {
      const other = normalizeIngredientName(row.Ingredient.name);
      return other.startsWith(`${name} `) || name.startsWith(`${other} `);
    }) ??
    usable.find(
      (row) =>
        category !== null &&
        row.Ingredient.ingredientCategory?.categoryName === category,
    ) ??
    null
  );
}

/** Tự ghép khi hoàn tất: chỉ nguyên liệu trùng tên (sau chuẩn hóa), cùng cách xử lý và quy đổi được đơn vị. */
export function autoTarget(from: EntryRow, candidates: EntryRow[]) {
  const name = normalizeIngredientName(from.Ingredient.name);
  return (
    candidates.find(
      (row) =>
        sameHandling(row, from) &&
        convertible(from.Ingredient.defaultUnit, row.Ingredient.defaultUnit) &&
        normalizeIngredientName(row.Ingredient.name) === name,
    ) ?? null
  );
}

/** Câu cảnh báo dị ứng lớp bị tạm ẩn (email + cảnh báo trên màn hình). */
export function hiddenAllergyMessage(
  item: { className: string; ingredient: string; affectedCount: number },
  supplierName: string,
) {
  return `Lớp ${item.className}: thông tin dị ứng “${item.ingredient}” (${item.affectedCount} học sinh) đã được tạm ẩn, vì hợp đồng với ${supplierName} đã chấm dứt và hiện không nhà cung cấp nào đang hợp tác với trường có nguyên liệu này. Thực đơn từ nay không còn món dùng “${item.ingredient}” của ${supplierName}. Khi trường liên kết được nhà cung cấp có nguyên liệu tương ứng, vui lòng khai báo lại dị ứng cho lớp ${item.className}.`;
}

/** Câu cảnh báo thực đơn bị bỏ bớt món. */
export function reopenedMenuMessage(day: string) {
  return `Thực đơn ngày ${formatDay(new Date(`${day}T00:00:00.000Z`))} bị bỏ bớt món: nhân viên dinh dưỡng chọn món khác thay vào và gửi Ban Giám hiệu duyệt lại.`;
}

/** Câu báo nguyên liệu trong món đã đổi sang nhà cung cấp khác. */
export function replacedMessage(item: TerminationOutcome["replaced"][number]) {
  return `Các món dùng “${item.from}” nay dùng “${item.to}” của ${item.supplierName}${item.auto ? " (hệ thống tự đổi vì trùng tên)" : ""}, định lượng giữ nguyên.`;
}

/** Câu cảnh báo món bị ngừng sử dụng. */
export function removedDishMessage(name: string, supplierName: string) {
  return `Món “${name}” đã ngừng sử dụng và được bỏ khỏi thực đơn các ngày sau, vì hợp đồng với ${supplierName} đã chấm dứt và hiện không nhà cung cấp nào đang hợp tác với trường có nguyên liệu thay thế cho món này.`;
}

/** Số ngày BGH/nhân viên dinh dưỡng còn thấy cảnh báo kết quả chấm dứt. */
export const NOTICE_DAYS = 30;

export interface ContractTerminationDependencies {
  connect: () => Promise<PrismaClient>;
  now: () => Date;
  repository: ContractTerminationRepository;
  logError: (message: string) => void;
  audit: AuditLogWriter;
}

export function createContractTerminationService(
  overrides: Partial<ContractTerminationDependencies> = {},
) {
  const deps: ContractTerminationDependencies = {
    connect: getPrisma,
    now: () => new Date(),
    repository: contractTerminationRepository,
    logError: (message) => console.error(message),
    audit: auditLogWriter,
    ...overrides,
  };
  const repo = deps.repository;

  async function write<T>(
    principal: AuthPrincipal,
    pair: { schoolId: string; supplierId: string },
    operation: (tx: Tx, actor: AuthPrincipal, party: Party) => Promise<T>,
    resolve: (principal: AuthPrincipal) => Party = writeParty,
  ): Promise<T> {
    const party = resolve(principal);
    const db = await databaseOperation(deps.connect);
    return authorizationTransaction(db, async (tx) => {
      await lockSupplier(tx, pair.schoolId, pair.supplierId);
      const actor = await loadPrincipal(principal.id, tx);
      const current = resolve(actor);
      if (!sameParty(current, party))
        throw new HttpError(
          403,
          "Phạm vi tài khoản đã thay đổi. Vui lòng tải lại trang.",
        );
      return operation(tx, actor, party);
    });
  }

  async function email(
    db: Db,
    recipients: { email: string | null; fullName: string }[],
    key: string,
    message: {
      subject: string;
      /** Nút dẫn tới màn chi tiết của bên nhận thư (trường hoặc NCC). */
      action?: { label: string; url: string } | null;
      intro: string[];
      fields?: { label: string; value: string }[];
      bullets?: string[];
    },
  ) {
    for (const recipient of recipients) {
      if (!recipient.email) continue;
      const { html, text } = renderLetterEmail({
        title: message.subject,
        action: message.action,
        preheader: message.intro[0] ?? message.subject,
        greeting: `Kính gửi ${recipient.fullName},`,
        intro: message.intro,
        fields: message.fields,
        bullets: message.bullets,
        outro: ["Email này được gửi tự động từ FoodPrint."],
      });
      const recipientKey = createHash("sha256")
        .update(recipient.email.toLowerCase())
        .digest("hex")
        .slice(0, 24);
      await repo.queueEmail(db, {
        menuEventKey: `contract-termination:${key}:${recipientKey}`.slice(
          0,
          255,
        ),
        recipientEmail: recipient.email,
        subject: message.subject,
        text,
        html,
      });
    }
  }

  const recipientsOf = (db: Db, side: TerminationSide, row: TerminationRow) =>
    side === "SCHOOL"
      ? repo.schoolRecipients(db, row.schoolId)
      : repo.supplierRecipients(db, row.supplierId);

  const baseFields = (row: TerminationRow) => [
    { label: "Trường", value: row.contract.school.name },
    { label: "Nhà cung cấp", value: row.contract.supplier.name },
    { label: "Hợp đồng", value: row.contract.number ?? row.contractId },
    { label: "Ngày cuối của hợp đồng", value: formatDay(row.effectiveOn) },
  ];

  /** Gửi email, lỗi thì ghi log, không làm hỏng thao tác chính. */
  async function notify(work: () => Promise<void>) {
    try {
      await work();
    } catch {
      deps.logError("Chưa xếp được email về chấm dứt hợp đồng.");
    }
  }

  async function notifyRequested(db: Db, id: string) {
    const row = await repo.find(db, id);
    if (!row) return;
    const side = row.initiatedBy as TerminationSide;
    const other = otherSide(side);
    const affected = await repo.affectedEntries(db, row);
    const supplier = row.contract.supplier.name;
    const school = row.contract.school.name;
    const lastDay = formatDay(row.effectiveOn);
    const nextDay = formatDay(addDays(row.effectiveOn, 1));
    const when = row.urgent
      ? `Hợp đồng kết thúc ngay hôm nay (${lastDay}), sau khi bếp phân bổ suất ăn xong bữa cuối cùng trong ngày. Các đơn giao từ ngày ${nextDay} trở đi sẽ bị hủy.`
      : `Hợp đồng vẫn dùng được đến hết ngày ${lastDay}: các đơn giao đến hết ngày này vẫn giao bình thường. Các đơn giao từ ngày ${nextDay} trở đi sẽ bị hủy.`;
    const fields = baseFields(row);

    await email(db, await recipientsOf(db, other, row), `${id}:requested`, {
      action: termLink("Xem yêu cầu chấm dứt hợp đồng", other, id),
      subject: row.urgent
        ? `[FoodPrint] ${school} chấm dứt khẩn hợp đồng với ${supplier}`
        : `[FoodPrint] ${SIDE_LABEL[side]} đề nghị hủy liên kết giữa ${school} và ${supplier}`,
      intro: [
        row.urgent
          ? `${school} đã chấm dứt khẩn hợp đồng với ${supplier}.`
          : `${SIDE_LABEL[side]} đã đề nghị hủy liên kết giữa ${school} và ${supplier}.`,
        `Lý do: ${row.reason}`,
        when,
        row.urgent
          ? "Đây là chấm dứt khẩn nên không cần bấm xác nhận. Vui lòng ngừng chuẩn bị các đơn giao từ ngày mai và liên hệ nhà trường để nhận lại hàng còn trong kho của trường."
          : `Vui lòng vào FoodPrint, mở mục "Chấm dứt hợp đồng" và bấm "Đã nhận thông báo" trước ngày ${formatDay(vietnamDate(acknowledgeDeadline(row.requestedAt)))}.`,
      ],
      fields,
    });
    if (!affected.length) return;
    const names = affected.map((entry) => entry.Ingredient.name);

    // BGH, BQL NL: cần tìm nhà cung cấp khác.
    await email(
      db,
      await repo.schoolRecipients(db, row.schoolId),
      `${id}:replace`,
      {
        action: termLink("Xem yêu cầu chấm dứt hợp đồng", "SCHOOL", id),
        subject: row.urgent
          ? `[FoodPrint] Chấm dứt khẩn với ${supplier}: cần nhà cung cấp khác cho ${names.length} nguyên liệu`
          : `[FoodPrint] Hủy liên kết với ${supplier}: cần nhà cung cấp khác cho ${names.length} nguyên liệu`,
        intro: [
          row.urgent
            ? `Nhà trường đã chấm dứt khẩn hợp đồng với ${supplier}. Lý do: ${row.reason}`
            : `${SIDE_LABEL[side]} đã đề nghị hủy liên kết với ${supplier}. Lý do: ${row.reason}`,
          when,
          `Từ ngày ${nextDay}, trường không đặt được các nguyên liệu dưới đây từ ${supplier} nữa. Vui lòng liên kết nhà cung cấp khác có các nguyên liệu này để bữa ăn các ngày sau không bị gián đoạn.`,
          "Sau khi hợp đồng kết thúc và Ban Giám hiệu liên kết nhà cung cấp mới, Ban Giám hiệu sẽ chọn nguyên liệu thay thế từ nhà cung cấp mới.",
        ],
        fields,
        bullets: names,
      },
    );

    // Nhân viên dinh dưỡng: thông báo danh sách nguyên liệu ngừng cung cấp; việc chọn thay thế do Ban Giám hiệu thực hiện sau khi hợp đồng kết thúc và liên kết NCC mới.
    await email(
      db,
      await repo.nutritionRecipients(db, row.schoolId),
      `${id}:nutrition`,
      {
        action: termLink("Xem yêu cầu chấm dứt hợp đồng", "SCHOOL", id),
        subject: `[FoodPrint] Hợp đồng với ${supplier} ${row.urgent ? "chấm dứt hôm nay" : "sắp kết thúc"}: danh sách nguyên liệu bị ảnh hưởng`,
        intro: [
          when,
          `Từ ngày ${nextDay}, các nguyên liệu dưới đây không còn được ${supplier} cung cấp.`,
          "Sau khi hợp đồng kết thúc và Ban Giám hiệu liên kết, kích hoạt hợp đồng với nhà cung cấp mới, Ban Giám hiệu sẽ chọn nguyên liệu thay thế trực tiếp từ nhà cung cấp mới đó.",
          "Nguyên liệu nào có tên giống hệt bên nhà cung cấp khác đang hợp tác, hệ thống sẽ tự đổi khi kết thúc hợp đồng; các nguyên liệu còn lại do Ban Giám hiệu chọn sau khi liên kết nhà cung cấp mới.",
        ],
        fields,
        bullets: names,
      },
    );
  }

  async function detail(principal: AuthPrincipal, id: string) {
    const party = readParty(principal);
    const db = await databaseOperation(deps.connect);
    const row = await repo.find(db, id);
    if (!row || !owns(party, row)) throw notFound();
    return buildDetail(db, row, party);
  }

  async function buildDetail(db: Db, row: TerminationRow, party: Party) {
    const now = deps.now();
    const today = vietnamDate(now);
    const side = row.initiatedBy as TerminationSide;
    const status = row.status as TerminationStatus;
    const pending = status === "PENDING";
    const orders = await repo.openOrders(
      db,
      row.schoolId,
      row.supplierId,
      today,
    );
    const base = {
      id: row.id,
      status,
      initiatedBy: side,
      urgent: row.urgent,
      reason: row.reason,
      requestedAt: row.requestedAt.toISOString(),
      requestedBy: row.requestedBy.fullName,
      effectiveOn: formatIso(row.effectiveOn),
      previousEndsOn: formatIso(row.previousEndsOn),
      acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
      acknowledgedBy: row.acknowledgedBy?.fullName ?? null,
      acknowledgeDeadline: acknowledgeDeadline(row.requestedAt).toISOString(),
      withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      contract: {
        id: row.contract.id,
        number: row.contract.number,
        startsOn: row.contract.startsOn
          ? formatIso(row.contract.startsOn)
          : null,
        school: row.contract.school,
        supplier: row.contract.supplier,
      },
      canWithdraw: pending && party.side === side && today <= row.effectiveOn,
      canAcknowledge:
        pending &&
        !row.urgent &&
        party.side !== side &&
        row.acknowledgedAt === null,
      openOrders: orders.map((order) => ({
        id: order.id,
        requestNo: order.requestNo,
        deliveryDate: formatIso(order.requestedDeliveryDate!),
        status: order.status,
        orderType: order.orderType,
        batchNo: order.batchNo,
        afterEffective: order.requestedDeliveryDate! > row.effectiveOn,
      })),
    };
    const pauseRow =
      party.side === "SCHOOL"
        ? await mealPauseRepository.byTermination(db, row.id)
        : null;
    const pause = pauseRow ? pauseView(pauseRow) : null;
    if (party.side !== "SCHOOL" || status === "WITHDRAWN")
      return { ...base, pause };

    const [affected, candidates, replacements] = await Promise.all([
      repo.affectedEntries(db, row),
      repo.candidateEntries(db, row.schoolId, row.supplierId, row.effectiveOn),
      repo.replacements(db, row.id),
    ]);
    const usage = await repo.usage(
      db,
      row.schoolId,
      affected.map((entry) => entry.id),
    );
    const byEntry = new Map(candidates.map((entry) => [entry.id, entry]));
    // Xem trước (FR-020): nguyên liệu chưa ghép và không tự ghép được thì món dùng nó sẽ bị ngừng.
    const mappedIds = new Set(replacements.map((item) => item.fromEntryId));
    const orphanIds = affected
      .filter(
        (entry) => !mappedIds.has(entry.id) && !autoTarget(entry, candidates),
      )
      .map((entry) => entry.id);
    const removedDishes = pending
      ? await repo.dishesUsing(db, row.schoolId, orphanIds)
      : [];
    const affectedView = affected.map((entry) => {
      const replacement = replacements.find(
        (item) => item.fromEntryId === entry.id,
      );
      const target = replacement ? byEntry.get(replacement.toEntryId) : null;
      const compatible = candidates.filter(
        (candidate) =>
          sameHandling(candidate, entry) &&
          convertible(
            entry.Ingredient.defaultUnit,
            candidate.Ingredient.defaultUnit,
          ),
      );
      return {
        ...entryView(entry),
        dishCount: usage.dishes.get(entry.id) ?? 0,
        allergyCount: usage.allergies.get(entry.id) ?? 0,
        stockQuantity: Number((usage.stock.get(entry.id) ?? 0).toFixed(3)),
        replacement: replacement
          ? {
              toEntryId: replacement.toEntryId,
              name: target?.Ingredient.name ?? null,
              supplierName: target?.Ingredient.Supplier.name ?? null,
              appliedAt: replacement.appliedAt?.toISOString() ?? null,
            }
          : null,
        suggestedToEntryId: suggestTarget(entry, compatible)?.id ?? null,
        autoToEntryId: autoTarget(entry, compatible)?.id ?? null,
        compatibleCandidateIds: compatible.map((candidate) => candidate.id),
      };
    });
    return {
      ...base,
      pause,
      affected: affectedView,
      dishesToRemove: removedDishes.map((dish) => ({
        name: dish.name,
        ingredients: dish.dishIngredientEntries
          .map(
            (line) =>
              affected.find((entry) => entry.id === line.ingredientEntryId)
                ?.Ingredient.name ?? "",
          )
          .filter(Boolean),
      })),
      outcome: (row.outcome as TerminationOutcome | null) ?? null,
      unmappedCount: affectedView.filter((row) => !row.replacement).length,
      candidates: candidates.map(entryView),
      suggestions: await suggestions(db, row, affected, today),
    };
  }

  function pauseView(row: PauseRow) {
    const service = createMealPauseService({ connect: deps.connect });
    return { ...service.view(row, "SCHOOL"), preview: service.preview(row) };
  }

  async function suggestions(
    db: Db,
    row: TerminationRow,
    affected: EntryRow[],
    today: Date,
  ) {
    if (!affected.length) return [];
    const [suppliers, schoolLocation] = await Promise.all([
      repo.suggestionSuppliers(db, row.supplierId, row.schoolId),
      repo.schoolLocation(db, row.contract.school.locationId),
    ]);
    const province = (
      location: { id: string; parentId: string | null } | null,
    ) => (location ? (location.parentId ?? location.id) : null);
    const schoolProvince = province(schoolLocation);
    return rankSuggestions(
      affected.map((entry) => ({
        name: entry.Ingredient.name,
        category: entry.Ingredient.ingredientCategory?.categoryName ?? null,
      })),
      suppliers.map((supplier) => ({
        supplierId: supplier.id,
        supplierName: supplier.name,
        sameProvince:
          schoolProvince !== null &&
          province(supplier.location) === schoolProvince,
        validCertification: supplier.supplierCertifications.some(
          (cert) => !cert.expiryDate || cert.expiryDate >= today,
        ),
        ingredients: supplier.ingredients.map((ingredient) => ({
          name: ingredient.name,
          category: ingredient.ingredientCategory?.categoryName ?? null,
        })),
      })),
    );
  }

  async function request(
    principal: AuthPrincipal,
    input: {
      contractId: string;
      reason: string;
      urgent?: boolean;
      pause?: { fromDate: Date } | null;
    },
  ) {
    const party = writeParty(principal);
    const urgent = input.urgent === true;
    if (
      urgent &&
      (party.side !== "SCHOOL" ||
        principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD)
    )
      throw new HttpError(403, "Chỉ Ban Giám hiệu được chấm dứt khẩn.");
    const db = await databaseOperation(deps.connect);
    const contract = await repo.contract(db, input.contractId);
    if (!contract || !owns(party, contract))
      throw new HttpError(404, "Không tìm thấy hợp đồng.");
    const id = await write(principal, contract, async (tx, actor) => {
      const current = await repo.contract(tx, input.contractId);
      const now = deps.now();
      if (
        !current ||
        current.status !== "ACTIVE" ||
        !current.relationshipId ||
        !current.endsOn
      )
        throw new HttpError(409, "Chỉ chấm dứt được hợp đồng đang dùng.");
      if (current.endsOn < vietnamDate(now))
        throw new HttpError(409, "Hợp đồng đã hết hạn.");
      if (await repo.pendingOf(tx, current.id))
        throw new HttpError(
          409,
          "Hợp đồng này đã có yêu cầu chấm dứt đang chờ.",
        );
      if (urgent && actor.role !== ROLES.SCHOOL_MANAGEMENT_BOARD)
        throw new HttpError(403, "Chỉ Ban Giám hiệu được chấm dứt khẩn.");
      const today = vietnamDate(now);
      const effectiveOn = terminationEffectiveOn(
        now,
        current.endsOn,
        await repo.academicYears(
          tx,
          current.schoolId,
          today,
          addDays(today, 7),
        ),
        urgent,
      );
      const pauseError = urgent
        ? pauseStartError(input.pause?.fromDate ?? null, today)
        : null;
      if (pauseError) throw new HttpError(422, pauseError);
      const created = await repo.create(tx, {
        contractId: current.id,
        schoolId: current.schoolId,
        supplierId: current.supplierId,
        initiatedBy: party.side,
        urgent,
        requestedByUserId: actor.id,
        reason: input.reason,
        requestedAt: now,
        effectiveOn,
        previousEndsOn: current.endsOn,
      });
      if (urgent && input.pause)
        await mealPauseRepository.create(tx, {
          schoolId: current.schoolId,
          terminationId: created.id,
          fromDate: input.pause.fromDate,
          createdByUserId: actor.id,
        });
      await repo.setContractEndsOn(tx, current.id, effectiveOn);
      await repo.event(tx, {
        relationshipId: current.relationshipId,
        contractId: current.id,
        actorId: actor.id,
        actorName: actor.fullName,
        action: "CONTRACT_TERMINATION_REQUESTED",
        reason: `${SIDE_LABEL[party.side]} ${urgent ? "chấm dứt khẩn" : "đề nghị hủy liên kết"}, hợp đồng dùng đến hết ngày ${formatDay(effectiveOn)}. Lý do: ${input.reason}`,
      });
      await deps.audit.record(tx, actor, current.schoolId, {
        action: "SUBMIT",
        entityType: "CONTRACT_TERMINATION",
        entityId: created.id,
        entityCode: current.number,
        summary: `${SIDE_LABEL[party.side]} ${urgent ? "chấm dứt khẩn" : "đề nghị hủy liên kết"} hợp đồng với ${current.supplier.name}`,
        reason: input.reason,
        changes: [
          {
            field: "effectiveOn",
            label: "Ngày cuối của hợp đồng",
            before: formatIso(current.endsOn),
            after: formatIso(effectiveOn),
          },
          {
            field: "urgent",
            label: "Chấm dứt khẩn",
            before: null,
            after: urgent ? "Có" : "Không",
          },
        ],
      });
      return created.id;
    });
    await notify(() => notifyRequested(db, id));
    return detail(principal, id);
  }

  async function loadOwned(
    principal: AuthPrincipal,
    id: string,
    resolve: (principal: AuthPrincipal) => Party = writeParty,
  ) {
    const party = resolve(principal);
    const db = await databaseOperation(deps.connect);
    const row = await repo.find(db, id);
    if (!row || !owns(party, row)) throw notFound();
    return { db, row };
  }

  async function withdraw(principal: AuthPrincipal, id: string) {
    const { db, row } = await loadOwned(principal, id);
    await write(principal, row, async (tx, actor, party) => {
      const current = await repo.find(tx, id);
      if (!current || current.status !== "PENDING")
        throw new HttpError(
          409,
          "Yêu cầu chấm dứt đã được rút hoặc hợp đồng đã kết thúc.",
        );
      if (current.initiatedBy !== party.side)
        throw new HttpError(403, "Chỉ bên gửi yêu cầu được rút.");
      if (vietnamDate(deps.now()) > current.effectiveOn)
        throw new HttpError(
          409,
          "Hợp đồng đã kết thúc, không rút yêu cầu được nữa.",
        );
      const sentPause = await mealPauseRepository.byTermination(tx, id);
      if (sentPause?.status === "ACTIVE" && sentPause.noticeSentAt)
        throw new HttpError(
          409,
          "Đã gửi thông báo tạm dừng bán trú cho nhà cung cấp và phụ huynh nên không rút yêu cầu chấm dứt khẩn được.",
        );
      await mealPauseRepository.cancel(tx, id);
      const now = deps.now();
      await repo.update(tx, id, {
        status: "WITHDRAWN",
        withdrawnAt: now,
        withdrawnByUserId: actor.id,
      });
      await tx.supplierIngredientReplacement.deleteMany({
        where: { terminationId: id, appliedAt: null },
      });
      await repo.setContractEndsOn(
        tx,
        current.contractId,
        current.previousEndsOn,
      );
      if (current.contract.relationshipId)
        await repo.event(tx, {
          relationshipId: current.contract.relationshipId,
          contractId: current.contractId,
          actorId: actor.id,
          actorName: actor.fullName,
          action: "CONTRACT_TERMINATION_WITHDRAWN",
          reason: `${SIDE_LABEL[party.side]} rút yêu cầu chấm dứt; hợp đồng dùng lại đến hết ngày ${formatDay(current.previousEndsOn)}.`,
        });
      await deps.audit.record(tx, actor, current.schoolId, {
        action: "WITHDRAW",
        entityType: "CONTRACT_TERMINATION",
        entityId: id,
        entityCode: current.contract.number,
        summary: `${SIDE_LABEL[party.side]} rút yêu cầu chấm dứt hợp đồng với ${current.contract.supplier.name}`,
        changes: [
          {
            field: "status",
            label: "Trạng thái",
            before: "PENDING",
            after: "WITHDRAWN",
          },
          {
            field: "effectiveOn",
            label: "Ngày cuối của hợp đồng",
            before: formatIso(current.effectiveOn),
            after: formatIso(current.previousEndsOn),
          },
        ],
      });
    });
    await notify(async () => {
      const current = await repo.find(db, id);
      if (!current) return;
      const other = otherSide(current.initiatedBy as TerminationSide);
      await email(
        db,
        await recipientsOf(db, other, current),
        `${id}:withdrawn`,
        {
          action: termLink("Xem yêu cầu chấm dứt hợp đồng", other, id),
          subject:
            `[FoodPrint] Đã rút yêu cầu chấm dứt hợp đồng ${current.contract.number ?? ""}`.trim(),
          intro: [
            `${SIDE_LABEL[current.initiatedBy as TerminationSide]} đã rút yêu cầu chấm dứt. Hợp đồng vẫn dùng bình thường đến hết ngày ${formatDay(current.previousEndsOn)}.`,
          ],
          fields: baseFields(current).slice(0, 3),
        },
      );
    });
    return detail(principal, id);
  }

  async function acknowledge(principal: AuthPrincipal, id: string) {
    const { db, row } = await loadOwned(principal, id);
    let changed = false;
    await write(principal, row, async (tx, actor, party) => {
      const current = await repo.find(tx, id);
      if (!current || current.status !== "PENDING")
        throw new HttpError(
          409,
          "Yêu cầu chấm dứt đã được rút hoặc hợp đồng đã kết thúc.",
        );
      if (current.initiatedBy === party.side)
        throw new HttpError(403, "Bên nhận yêu cầu mới xác nhận được.");
      if (current.urgent)
        throw new HttpError(409, "Chấm dứt khẩn không cần xác nhận.");
      if (current.acknowledgedAt) return;
      const ackNow = deps.now();
      await repo.update(tx, id, {
        acknowledgedAt: ackNow,
        acknowledgedByUserId: actor.id,
      });
      await deps.audit.record(tx, actor, current.schoolId, {
        action: "APPROVE",
        entityType: "CONTRACT_TERMINATION",
        entityId: id,
        entityCode: current.contract.number,
        summary: `${SIDE_LABEL[party.side]} xác nhận đã nhận thông báo chấm dứt hợp đồng với ${current.contract.supplier.name}`,
        changes: [
          {
            field: "acknowledgedAt",
            label: "Xác nhận nhận thông báo",
            before: null,
            after: ackNow.toISOString(),
          },
        ],
      });
      changed = true;
    });
    if (changed)
      await notify(async () => {
        const current = await repo.find(db, id);
        if (!current) return;
        const side = current.initiatedBy as TerminationSide;
        await email(
          db,
          await recipientsOf(db, side, current),
          `${id}:acknowledged`,
          {
            action: termLink("Xem yêu cầu chấm dứt hợp đồng", side, id),
            subject: `[FoodPrint] ${SIDE_LABEL[otherSide(side)]} đã xác nhận yêu cầu chấm dứt hợp đồng`,
            intro: [
              `${SIDE_LABEL[otherSide(side)]} đã xác nhận nhận được yêu cầu chấm dứt hợp đồng.`,
            ],
            fields: baseFields(current),
          },
        );
      });
    return detail(principal, id);
  }

  /** Lưu bảng ghép; hợp đồng đã chấm dứt thì áp dụng ngay. `toEntryId` null = bỏ ghép (chưa áp dụng). */
  async function saveReplacements(
    principal: AuthPrincipal,
    id: string,
    items: { fromEntryId: string; toEntryId: string | null }[],
  ) {
    const { row } = await loadOwned(principal, id, mappingParty);
    await write(
      principal,
      row,
      async (tx, actor) => {
        const current = await repo.find(tx, id);
        if (!current || current.status === "WITHDRAWN")
          throw new HttpError(
            409,
            "Yêu cầu chấm dứt đã được rút, không cần chọn nguyên liệu thay thế.",
          );
        if (current.status !== "COMPLETED")
          throw new HttpError(
            409,
            "Chỉ chọn nguyên liệu thay thế sau khi hợp đồng cũ đã kết thúc và trường liên kết nhà cung cấp mới.",
          );
        const [affected, candidates, saved] = await Promise.all([
          repo.affectedEntries(tx, current),
          repo.candidateEntries(
            tx,
            current.schoolId,
            current.supplierId,
            current.effectiveOn,
          ),
          repo.replacements(tx, id),
        ]);
        const completed = current.status === "COMPLETED";
        const outcome = completed
          ? (current.outcome as unknown as TerminationOutcome | null)
          : null;
        const applied = new Set(
          saved
            .filter((item) => item.appliedAt)
            .map((item) => item.fromEntryId),
        );
        const targetById = new Map(
          candidates.map((entry) => [entry.id, entry]),
        );
        const auditChanges: {
          field: string;
          label: string;
          before: string | null;
          after: string | null;
        }[] = [];
        for (const item of items) {
          const from = affected.find((entry) => entry.id === item.fromEntryId);
          if (!from)
            throw new HttpError(
              422,
              "Nguyên liệu không thuộc hợp đồng đang chấm dứt.",
            );
          const existing = saved.find((row) => row.fromEntryId === from.id);
          if (existing?.appliedAt)
            throw new HttpError(
              409,
              `“${from.Ingredient.name}” đã được đổi sang nguyên liệu thay thế, không chọn lại được.`,
            );
          if (item.toEntryId === null) {
            if (existing) {
              await tx.supplierIngredientReplacement.delete({
                where: {
                  terminationId_fromEntryId: {
                    terminationId: id,
                    fromEntryId: from.id,
                  },
                },
              });
              const prevTarget = targetById.get(existing.toEntryId);
              auditChanges.push({
                field: "replacement",
                label: from.Ingredient.name,
                before: prevTarget
                  ? `${prevTarget.Ingredient.name} (${prevTarget.Ingredient.Supplier.name})`
                  : existing.toEntryId,
                after: null,
              });
            }
            continue;
          }
          const to = candidates.find((entry) => entry.id === item.toEntryId);
          if (!to)
            throw new HttpError(
              422,
              `Nguyên liệu thay thế cho “${from.Ingredient.name}” phải của một nhà cung cấp khác mà trường vẫn còn hợp đồng sau ngày ${formatDay(current.effectiveOn)}.`,
            );
          if (!sameHandling(to, from))
            throw new HttpError(
              422,
              `“${from.Ingredient.name}” và “${to.Ingredient.name}” không cùng loại (đồ tươi, đồ khô hay gia vị) nên không thay thế cho nhau được.`,
            );
          const plan = planOf(current.schoolId, current.effectiveOn, from, to);
          const issues = await replacementIssues(tx, plan);
          if (issues.length) throw new HttpError(422, issues.join(" "));
          const prevTarget = existing
            ? targetById.get(existing.toEntryId)
            : null;
          auditChanges.push({
            field: "replacement",
            label: from.Ingredient.name,
            before: prevTarget
              ? `${prevTarget.Ingredient.name} (${prevTarget.Ingredient.Supplier.name})`
              : null,
            after: `${to.Ingredient.name} (${to.Ingredient.Supplier.name})`,
          });
          await tx.supplierIngredientReplacement.upsert({
            where: {
              terminationId_fromEntryId: {
                terminationId: id,
                fromEntryId: from.id,
              },
            },
            create: {
              terminationId: id,
              fromEntryId: from.id,
              toEntryId: to.id,
              schoolId: current.schoolId,
              createdByUserId: actor.id,
            },
            update: { toEntryId: to.id, createdByUserId: actor.id },
          });
          if (completed) {
            await applyReplacement(tx, plan);
            await repo.markApplied(tx, id, from.id, deps.now());
            applied.add(from.id);
            if (outcome) {
              const restored = await restoreAfterLateMapping(tx, {
                terminationId: id,
                schoolId: current.schoolId,
                fromEntryId: from.id,
                toEntryId: to.id,
                removedDishIds: outcome.removedDishIds ?? [],
                orphanEntryIds: affected
                  .filter((entry) => !applied.has(entry.id))
                  .map((entry) => entry.id),
              });
              const restoredIds = new Set(restored.restoredDishIds);
              const keep = (outcome.removedDishIds ?? []).map(
                (dishId) => !restoredIds.has(dishId),
              );
              outcome.removedDishes = outcome.removedDishes.filter(
                (_name, index) => keep[index] ?? true,
              );
              outcome.removedDishIds = (outcome.removedDishIds ?? []).filter(
                (dishId) => !restoredIds.has(dishId),
              );
              outcome.hiddenAllergies = outcome.hiddenAllergies.filter(
                (allergy) => allergy.ingredient !== from.Ingredient.name,
              );
              outcome.replaced.push({
                from: from.Ingredient.name,
                to: to.Ingredient.name,
                supplierName: to.Ingredient.Supplier.name,
                auto: false,
              });
            }
          }
        }
        if (outcome)
          await repo.update(tx, id, {
            outcome: JSON.parse(
              JSON.stringify(outcome),
            ) as Prisma.InputJsonValue,
          });
        if (auditChanges.length)
          await deps.audit.record(tx, actor, current.schoolId, {
            action: "UPDATE",
            entityType: "CONTRACT_TERMINATION",
            entityId: id,
            entityCode: current.contract.number,
            summary: `Cập nhật ${auditChanges.length} nguyên liệu thay thế cho hợp đồng với ${current.contract.supplier.name}`,
            changes: auditChanges,
          });
      },
      mappingParty,
    );
    return detail(principal, id);
  }

  async function list(principal: AuthPrincipal, status?: string) {
    const party = readParty(principal);
    if (status && !["PENDING", "WITHDRAWN", "COMPLETED"].includes(status))
      throw new HttpError(400, "Trạng thái yêu cầu không hợp lệ.");
    const db = await databaseOperation(deps.connect);
    const rows = await repo.list(db, {
      ...(party.side === "SCHOOL"
        ? { schoolId: party.schoolId }
        : { supplierId: party.supplierId }),
      ...(status ? { status } : {}),
    });
    return rows.map((row) => ({
      id: row.id,
      status: row.status as TerminationStatus,
      initiatedBy: row.initiatedBy as TerminationSide,
      urgent: row.urgent,
      reason: row.reason,
      requestedAt: row.requestedAt.toISOString(),
      effectiveOn: formatIso(row.effectiveOn),
      acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
      contract: {
        id: row.contract.id,
        number: row.contract.number,
        school: row.contract.school,
        supplier: row.contract.supplier,
      },
    }));
  }

  /** Tới ngày hiệu lực và ngày đó đã phân bổ xong mọi bữa: hoàn tất chấm dứt (FR-017, FR-018). */
  async function completeDue(): Promise<number> {
    const db = await deps.connect();
    const today = vietnamDate(deps.now());
    let done = 0;
    for (const { id } of await repo.dueTerminations(db, today)) {
      try {
        const outcome = await completeOne(db, id);
        if (outcome === null) continue;
        done++;
        await notify(() => notifyCompleted(db, id, outcome));
      } catch {
        deps.logError(`Chưa hoàn tất chấm dứt hợp đồng ${id}.`);
      }
    }
    return done;
  }

  async function completeOne(
    db: PrismaClient,
    id: string,
  ): Promise<TerminationOutcome | null> {
    const row = await repo.find(db, id);
    if (!row) return null;
    return authorizationTransaction(db, async (tx) => {
      await lockSupplier(tx, row.schoolId, row.supplierId);
      const current = await repo.find(tx, id);
      if (!current || current.status !== "PENDING") return null;
      const now = deps.now();
      const lastDay = current.effectiveOn;
      const dayDone =
        vietnamDate(now).getTime() === lastDay.getTime() &&
        (await repo.mealDayDone(tx, current.schoolId, lastDay));
      if (!isTerminationDue(lastDay, now, dayDone)) return null;

      const [saved, affected, candidates] = await Promise.all([
        repo.replacements(tx, id),
        repo.affectedEntries(tx, current),
        repo.candidateEntries(
          tx,
          current.schoolId,
          current.supplierId,
          lastDay,
        ),
      ]);
      const entries = await repo.entries(tx, current.schoolId, [
        ...new Set(saved.flatMap((item) => [item.fromEntryId, item.toEntryId])),
      ]);
      const outcome: TerminationOutcome = {
        replaced: [],
        removedDishes: [],
        removedDishIds: [],
        reopenedMenuDays: [],
        hiddenAllergies: [],
        returnedLots: [],
        cancelledOrders: [],
        keptOrders: [],
        skipped: [],
      };
      const replacedIds = new Set<string>();
      const replace = async (from: EntryRow, to: EntryRow, auto: boolean) => {
        const plan = planOf(current.schoolId, lastDay, from, to);
        const issues = await replacementIssues(tx, plan);
        if (issues.length) {
          outcome.skipped.push(
            `“${from.Ingredient.name}”: ${issues.join(" ")}`,
          );
          return;
        }
        await applyReplacement(tx, plan);
        if (auto)
          await repo.saveReplacement(tx, {
            terminationId: id,
            fromEntryId: from.id,
            toEntryId: to.id,
            schoolId: current.schoolId,
            createdByUserId: current.requestedByUserId,
            appliedAt: now,
          });
        else await repo.markApplied(tx, id, from.id, now);
        replacedIds.add(from.id);
        outcome.replaced.push({
          from: from.Ingredient.name,
          to: to.Ingredient.name,
          supplierName: to.Ingredient.Supplier.name,
          auto,
        });
      };
      // 1. Bảng ghép đã lưu, rồi tự ghép nguyên liệu trùng tên.
      for (const item of saved) {
        if (item.appliedAt) {
          replacedIds.add(item.fromEntryId);
          continue;
        }
        const from = entries.find((entry) => entry.id === item.fromEntryId);
        const to = entries.find((entry) => entry.id === item.toEntryId);
        if (from && to) await replace(from, to, false);
      }
      const savedIds = new Set(saved.map((item) => item.fromEntryId));
      for (const entry of affected) {
        if (savedIds.has(entry.id)) continue;
        const target = autoTarget(entry, candidates);
        if (target) await replace(entry, target, true);
      }
      // 2. Không ghép được: ngừng món, mở lại thực đơn, ẩn dị ứng.
      const orphans = affected.filter((entry) => !replacedIds.has(entry.id));
      Object.assign(
        outcome,
        await removeEntries(tx, {
          schoolId: current.schoolId,
          terminationId: id,
          lastDay,
          entryIds: orphans.map((entry) => entry.id),
          ingredientIds: orphans.map((entry) => entry.ingredientId),
        }),
      );
      // 3. Tồn kho của NCC cũ trả lại; đơn giao sau ngày hiệu lực hủy.
      const affectedIds = affected.map((entry) => entry.id);
      outcome.returnedLots = await returnStock(tx, {
        terminationId: id,
        supplierName: current.contract.supplier.name,
        entryIds: affectedIds,
      });
      Object.assign(
        outcome,
        await cancelOrders(tx, {
          schoolId: current.schoolId,
          supplierId: current.supplierId,
          lastDay,
          entryIds: affectedIds,
        }),
      );

      // 4. Tạm dừng bán trú (chấm dứt khẩn): hủy đơn, mẻ nấu, phân bổ của các ngày nghỉ.
      const pause = await mealPauseRepository.byTermination(tx, id);
      if (pause && pause.status === "ACTIVE" && !pause.appliedAt) {
        const effects = await mealPauseRepository.cancelMealDays(
          tx,
          current.schoolId,
          pause.fromDate,
          pause.toDate,
        );
        await mealPauseRepository.markApplied(tx, pause.id, now, effects);
        outcome.cancelledOrders.push(
          ...effects.cancelledOrders.filter(
            (requestNo) => !outcome.cancelledOrders.includes(requestNo),
          ),
        );
        outcome.keptOrders.push(
          ...effects.keptOrders.filter(
            (requestNo) => !outcome.keptOrders.includes(requestNo),
          ),
        );
      }
      await tx.supplierContract.update({
        where: { id: current.contractId },
        data: {
          status: "CLOSED",
          closedAt: now,
          closeReason: `${SIDE_LABEL[current.initiatedBy as TerminationSide]} ${current.urgent ? "chấm dứt khẩn hợp đồng" : "hủy liên kết"}: ${current.reason}`,
          revision: { increment: 1 },
        },
      });
      await repo.update(tx, id, {
        status: "COMPLETED",
        completedAt: now,
        outcome: JSON.parse(JSON.stringify(outcome)) as Prisma.InputJsonValue,
      });
      const relationshipId = current.contract.relationshipId;
      if (relationshipId) {
        await repo.event(tx, {
          relationshipId,
          contractId: current.contractId,
          actorId: current.requestedByUserId,
          actorName: "Hệ thống",
          action: "CONTRACT_CLOSED",
          reason: `Hợp đồng kết thúc sau ngày ${formatDay(lastDay)} theo yêu cầu chấm dứt.`,
        });
        if (!(await repo.otherActiveContracts(tx, current))) {
          const relationship = await tx.schoolSupplierRelationship.findUnique({
            where: { id: relationshipId },
            select: { status: true },
          });
          if (relationship && relationship.status !== "UNLINKED") {
            await tx.schoolSupplierRelationship.update({
              where: { id: relationshipId },
              data: {
                status: "UNLINKED",
                unlinkedAt: now,
                unlinkReason: "Hết hợp đồng theo yêu cầu chấm dứt.",
              },
            });
            await repo.event(tx, {
              relationshipId,
              contractId: current.contractId,
              actorId: current.requestedByUserId,
              actorName: "Hệ thống",
              action: "UNLINKED",
              reason: "Không còn hợp đồng nào đang dùng sau khi chấm dứt.",
            });
          }
        }
      }
      await deps.audit.record(tx, null, current.schoolId, {
        action: "STATUS_CHANGE",
        entityType: "CONTRACT_TERMINATION",
        entityId: id,
        entityCode: current.contract.number,
        summary: `Hoàn tất chấm dứt hợp đồng với ${current.contract.supplier.name} (tự đổi ${outcome.replaced.length} nguyên liệu, ngừng ${outcome.removedDishes.length} món, hủy ${outcome.cancelledOrders.length} đơn)`,
        changes: [
          {
            field: "status",
            label: "Trạng thái",
            before: "PENDING",
            after: "COMPLETED",
          },
        ],
      });
      return outcome;
    });
  }

  /** Câu mô tả từng thay đổi về món, thực đơn, dị ứng (email + cảnh báo). */
  function mealLines(outcome: TerminationOutcome, supplierName: string) {
    return [
      ...outcome.reopenedMenuDays.map(reopenedMenuMessage),
      ...outcome.removedDishes.map((name) =>
        removedDishMessage(name, supplierName),
      ),
      ...outcome.hiddenAllergies.map((item) =>
        hiddenAllergyMessage(item, supplierName),
      ),
      ...outcome.replaced.map(replacedMessage),
    ];
  }

  /** Câu mô tả kết quả chấm dứt cho BGH, BQL NL (FR-018). */
  function outcomeLines(outcome: TerminationOutcome, supplierName: string) {
    return [
      ...mealLines(outcome, supplierName),
      ...outcome.returnedLots.map(
        (lot) =>
          `Hàng còn trong kho của ${supplierName} không dùng nữa, cần trả lại: "${lot.ingredient}" lô ${lot.lotCode}, ${lot.quantity} ${lot.unit}.`,
      ),
      ...outcome.cancelledOrders.map(
        (requestNo) =>
          `Đã hủy đơn ${requestNo} (giao sau ngày cuối của hợp đồng).`,
      ),
      ...outcome.keptOrders.map(
        (requestNo) =>
          `Đơn ${requestNo} giao sau ngày cuối của hợp đồng nhưng hệ thống chưa hủy được (hàng đang trên đường giao, hoặc đơn có cả nguyên liệu của hợp đồng khác). Vui lòng liên hệ ${supplierName} để xử lý.`,
      ),
      ...outcome.skipped.map(
        (line) => `Chưa đổi được sang nguyên liệu thay thế: ${line}`,
      ),
    ];
  }

  async function notifyCompleted(
    db: Db,
    id: string,
    outcome: TerminationOutcome,
  ) {
    const row = await repo.find(db, id);
    if (!row) return;
    const supplier = row.contract.supplier.name;
    const school = row.contract.school.name;
    const ended = `Hợp đồng giữa ${school} và ${supplier} đã kết thúc sau ngày ${formatDay(row.effectiveOn)}.`;
    const fields = baseFields(row);
    await email(
      db,
      await repo.supplierRecipients(db, row.supplierId),
      `${id}:completed`,
      {
        action: termLink("Xem hợp đồng đã kết thúc", "SUPPLIER", id),
        subject: `[FoodPrint] Hợp đồng với ${school} đã kết thúc`,
        intro: [
          ended,
          ...(outcome.cancelledOrders.length
            ? ["Các đơn dưới đây đã bị hủy, vui lòng không giao."]
            : []),
          ...(outcome.returnedLots.length
            ? ["Nhà trường sẽ trả lại số hàng còn trong kho dưới đây."]
            : []),
        ],
        fields,
        bullets: [
          ...outcome.cancelledOrders.map((requestNo) => `Đơn ${requestNo}.`),
          ...outcome.returnedLots.map(
            (lot) =>
              `"${lot.ingredient}" lô ${lot.lotCode}: ${lot.quantity} ${lot.unit}.`,
          ),
        ],
      },
    );
    await email(
      db,
      await repo.schoolRecipients(db, row.schoolId),
      `${id}:completed-school`,
      {
        action: termLink("Xem kết quả chấm dứt hợp đồng", "SCHOOL", id),
        subject: `[FoodPrint] Hợp đồng với ${supplier} đã kết thúc`,
        intro: [
          ended,
          "Dưới đây là những thay đổi hệ thống đã thực hiện về món ăn, thực đơn, dị ứng của các lớp, hàng trong kho và đơn hàng.",
        ],
        fields,
        bullets: outcomeLines(outcome, supplier),
      },
    );
    const nutritionLines = mealLines(outcome, supplier);
    if (nutritionLines.length)
      await email(
        db,
        await repo.nutritionRecipients(db, row.schoolId),
        `${id}:completed-nutrition`,
        {
          action: termLink("Chọn lại món", "SCHOOL", id),
          subject: `[FoodPrint] Cần chọn lại món: hợp đồng với ${supplier} đã kết thúc`,
          intro: [
            ended,
            "Món ăn, thực đơn và dị ứng của các lớp đã thay đổi như dưới đây. Vui lòng chọn món khác cho các thực đơn bị bỏ bớt món và gửi Ban Giám hiệu duyệt lại.",
            `Nếu sau này trường có nhà cung cấp mới có nguyên liệu còn thiếu, Ban Giám hiệu sẽ chọn nguyên liệu thay thế khi liên kết nhà cung cấp mới (hoặc tại mục "Chấm dứt hợp đồng"). Khi đó món đã ngừng sẽ dùng được trở lại và thông tin dị ứng đã tạm ẩn sẽ hiện lại. Riêng các món đã bị bỏ khỏi thực đơn, bạn cần thêm lại vào thực đơn.`,
          ],
          fields,
          bullets: nutritionLines,
        },
      );
  }

  /** Số ngày trước ngày bán trú trở lại bắt đầu cảnh báo/nhắc việc còn thiếu. */
  const RESUME_WARN_DAYS = 2;

  /** Việc còn thiếu trước ngày bán trú trở lại của một đợt tạm dừng (rỗng = đã đủ). */
  async function resumeWarnings(db: Db, pause: PauseRow) {
    const row = await repo.find(db, pause.terminationId);
    if (!row) return null;
    if (!pause.resumeOn) return null;
    const resume = pause.resumeOn;
    const [affected, saved, candidates, facts] = await Promise.all([
      repo.affectedEntries(db, row),
      repo.replacements(db, row.id),
      repo.candidateEntries(db, row.schoolId, row.supplierId, row.effectiveOn),
      mealPauseRepository.resumeFacts(db, pause.schoolId, resume),
    ]);
    const mapped = new Set(saved.map((item) => item.fromEntryId));
    const missing = affected.filter(
      (entry) => !mapped.has(entry.id) && !autoTarget(entry, candidates),
    );
    const day = weekdayDate(resume);
    const lines = [
      ...(missing.length
        ? [
            `Còn ${missing.length} nguyên liệu của ${row.contract.supplier.name} chưa có nguyên liệu thay thế: ${missing
              .slice(0, 5)
              .map((entry) => `"${entry.Ingredient.name}"`)
              .join(
                ", ",
              )}${missing.length > 5 ? "…" : ""}. Ban Giám hiệu cần liên kết nhà cung cấp mới và chọn nguyên liệu thay thế.`,
          ]
        : []),
      ...(facts.approvedMenus === 0
        ? [`Thực đơn ${day} chưa được Ban Giám hiệu duyệt.`]
        : []),
      ...(facts.orders === 0 ? [`Chưa có đơn nguyên liệu cho ${day}.`] : []),
    ];
    return { resume, day, lines, supplier: row.contract.supplier.name };
  }

  const inResumeWindow = (resume: Date, today: Date) =>
    today >= addDays(resume, -RESUME_WARN_DAYS) && today <= resume;

  /** Nhắc mỗi sáng khi sắp bán trú trở lại mà còn thiếu việc. */
  async function remindResume(db: PrismaClient, today: Date) {
    const dayKey = formatIso(today);
    let sent = 0;
    for (const pause of await mealPauseRepository.windowPauses(db, today)) {
      try {
        const warning = await resumeWarnings(db, pause);
        if (
          !warning ||
          !warning.lines.length ||
          !inResumeWindow(warning.resume, today)
        )
          continue;
        await email(
          db,
          [
            ...(await repo.schoolRecipients(db, pause.schoolId)),
            ...(await repo.nutritionRecipients(db, pause.schoolId)),
          ],
          `${pause.id}:resume:${dayKey}`,
          {
            action: termLink(
              "Xem việc cần hoàn tất",
              "SCHOOL",
              pause.terminationId,
            ),
            subject: `[FoodPrint] Sắp bán trú trở lại (${warning.day}) nhưng còn việc chưa xong`,
            intro: [
              `Nhà trường sẽ ăn bán trú trở lại bình thường vào ${warning.day}. Hiện còn những việc dưới đây chưa xong, vui lòng hoàn tất trước ngày này để bữa ăn không bị gián đoạn.`,
            ],
            fields: [
              { label: "Trường", value: pause.school.name },
              { label: "Bán trú trở lại", value: warning.day },
            ],
            bullets: warning.lines,
          },
        );
        sent++;
      } catch {
        deps.logError(`Chưa xếp được email nhắc bán trú trở lại ${pause.id}.`);
      }
    }
    return sent;
  }

  /**
   * Cảnh báo cho BGH, nhân viên dinh dưỡng, Ban quản lý nguyên liệu (phía trường) và quản trị nhà cung cấp:
   * yêu cầu đang chờ và kết quả sau khi chấm dứt (30 ngày). Tắt (X) theo từng người.
   */
  async function notices(principal: AuthPrincipal) {
    const target = noticeTarget(principal);
    const db = await databaseOperation(deps.connect);
    const since = addDays(vietnamDate(deps.now()), -NOTICE_DAYS);
    if (target.side === "SUPPLIER") {
      const rows = repo.noticesForSupplier
        ? await repo.noticesForSupplier(
            db,
            target.supplierId,
            principal.id,
            since,
          )
        : [];
      const result = [];
      for (const row of rows) {
        const dismissedAt = row.noticeDismissals[0]?.dismissedAt ?? null;
        const schoolName = row.contract.school?.name || "Nhà trường";
        const lastDay = formatDay(row.effectiveOn);
        const common = {
          id: row.id,
          urgent: row.urgent,
          supplierName: schoolName,
          contractNumber: row.contract.number,
          effectiveOn: formatIso(row.effectiveOn),
        };
        if (row.status === "PENDING") {
          if (dismissedAt) continue;
          const initiatedBySchool = row.initiatedBy === "SCHOOL";
          result.push({
            ...common,
            stage: "PENDING" as const,
            title: row.urgent
              ? `${schoolName} chấm dứt khẩn hợp đồng`
              : initiatedBySchool
                ? `${schoolName} đề nghị hủy liên kết`
                : `Đang hủy liên kết với ${schoolName}`,
            message: row.urgent
              ? `Hợp đồng kết thúc ngay hôm nay (${lastDay}), sau khi bếp phân bổ suất ăn xong bữa cuối cùng trong ngày.`
              : initiatedBySchool && !row.acknowledgedAt
                ? `${schoolName} đã gửi đề nghị hủy liên kết (kết thúc sau ngày ${lastDay}). Vui lòng mở chi tiết và bấm "Đã nhận thông báo".`
                : `Hợp đồng kết thúc sau ngày ${lastDay}; các đơn đặt hàng mới sau ngày này không tiếp nhận thêm.`,
            items: [],
          });
          continue;
        }
        if (dismissedAt && row.completedAt && dismissedAt >= row.completedAt)
          continue;
        const outcome = row.outcome as unknown as TerminationOutcome | null;
        const items = [
          ...(outcome?.cancelledOrders ?? []).map(
            (no) => `Đơn ${no} đã được hủy.`,
          ),
          ...(outcome?.keptOrders ?? []).map(
            (no) => `Đơn ${no} đang giao/giữ lại cần xử lý tiếp.`,
          ),
        ];
        result.push({
          ...common,
          stage: "COMPLETED" as const,
          title: `Hợp đồng với ${schoolName} đã kết thúc`,
          message: `Hợp đồng kết thúc sau ngày ${lastDay}.`,
          items,
        });
      }
      return result;
    }

    const schoolId = target.schoolId;
    const rows = await repo.notices(db, schoolId, principal.id, since);
    const result = [];
    const today = vietnamDate(deps.now());
    for (const pause of await mealPauseRepository.activeOfSchool(
      db,
      schoolId,
      today,
    )) {
      const warning = await resumeWarnings(db, pause);
      if (
        !warning ||
        !warning.lines.length ||
        !inResumeWindow(warning.resume, today)
      )
        continue;
      result.push({
        id: pause.terminationId,
        urgent: true,
        supplierName: warning.supplier,
        contractNumber: null,
        effectiveOn: formatIso(pause.fromDate),
        stage: "RESUME" as const,
        title: `Sắp bán trú trở lại (${warning.day}) nhưng còn việc chưa xong`,
        message: `Trường sẽ ăn bán trú trở lại bình thường vào ${warning.day}. Cần hoàn tất các việc dưới đây trước ngày này.`,
        items: warning.lines,
      });
    }
    for (const row of rows) {
      const dismissedAt = row.noticeDismissals[0]?.dismissedAt ?? null;
      const supplier = row.contract.supplier.name;
      const common = {
        id: row.id,
        urgent: row.urgent,
        supplierName: supplier,
        contractNumber: row.contract.number,
        effectiveOn: formatIso(row.effectiveOn),
      };
      if (row.status === "PENDING") {
        if (dismissedAt) continue;
        const lastDay = formatDay(row.effectiveOn);
        result.push({
          ...common,
          stage: "PENDING" as const,
          title: row.urgent
            ? `Đang chấm dứt khẩn hợp đồng với ${supplier}`
            : `Đang hủy liên kết với ${supplier}`,
          message: `${
            row.urgent
              ? `Hợp đồng kết thúc ngay hôm nay (${lastDay}), sau khi bếp phân bổ suất ăn xong bữa cuối cùng trong ngày.`
              : `Hợp đồng kết thúc sau ngày ${lastDay}.`
          } Việc chọn nguyên liệu thay thế do Ban Giám hiệu thực hiện sau khi hợp đồng kết thúc và liên kết nhà cung cấp mới.`,
          items: [],
        });
        continue;
      }
      if (dismissedAt && row.completedAt && dismissedAt >= row.completedAt)
        continue;
      const outcome = row.outcome as unknown as TerminationOutcome | null;
      if (!outcome) continue;
      const items = mealLines(outcome, supplier);
      if (!items.length) continue;
      result.push({
        ...common,
        stage: "COMPLETED" as const,
        title: `Hợp đồng với ${supplier} đã kết thúc`,
        message: `Hợp đồng kết thúc sau ngày ${formatDay(row.effectiveOn)}. Món ăn, thực đơn và dị ứng của các lớp đã thay đổi như dưới đây. Việc chọn nguyên liệu thay thế (nếu cần) do Ban Giám hiệu thực hiện khi liên kết nhà cung cấp mới.`,
        items,
      });
    }
    return result;
  }

  /** Tắt cảnh báo (nút X) cho người dùng hiện tại. */
  async function dismissNotice(principal: AuthPrincipal, id: string) {
    const target = noticeTarget(principal);
    const db = await databaseOperation(deps.connect);
    const row = await repo.find(db, id);
    if (!row || !owns(target, row)) throw notFound();
    await repo.dismissNotice(db, id, principal.id, deps.now());
    return { id, dismissed: true };
  }

  /** Nhắc mỗi sáng: bên nhận chưa xác nhận; trường còn nguyên liệu chưa ghép. */
  async function remind(): Promise<number> {
    const now = deps.now();
    if (!isReminderHour(now)) return 0;
    const db = await deps.connect();
    const today = vietnamDate(now);
    const day = formatIso(today);
    let sent = await remindResume(db, today);
    const rows = await repo.reminderCandidates(
      db,
      addDays(today, -REPLACEMENT_REMINDER_AFTER_DAYS),
    );
    for (const row of rows) {
      try {
        // Ngày gửi yêu cầu đã có email báo; nhắc từ hôm sau (chấm dứt khẩn hoàn tất trong ngày nên không nhắc).
        if (vietnamDate(row.requestedAt).getTime() === today.getTime())
          continue;
        const side = row.initiatedBy as TerminationSide;
        if (row.status === "PENDING" && !row.acknowledgedAt) {
          const other = otherSide(side);
          await email(
            db,
            await recipientsOf(db, other, row),
            `${row.id}:ack:${day}`,
            {
              action: termLink("Mở và bấm Đã nhận thông báo", other, row.id),
              subject: `[FoodPrint] Nhắc: chưa bấm "Đã nhận thông báo" về việc chấm dứt hợp đồng giữa ${row.contract.school.name} và ${row.contract.supplier.name}`,
              intro: [
                `${SIDE_LABEL[side]} đã đề nghị hủy liên kết. Hợp đồng vẫn dùng được đến hết ngày ${formatDay(row.effectiveOn)}.`,
                `Lý do: ${row.reason}`,
                `Vui lòng vào FoodPrint, mở mục "Chấm dứt hợp đồng" và bấm "Đã nhận thông báo".`,
              ],
              fields: baseFields(row),
            },
          );
          sent++;
        }
      } catch {
        deps.logError(`Chưa xếp được email nhắc chấm dứt hợp đồng ${row.id}.`);
      }
    }
    return sent;
  }

  /**
   * Nguyên liệu chưa được ghép từ các hợp đồng đã chấm dứt có thể thay thế bằng mặt hàng của NCC mới liên kết.
   */
  async function opportunitiesForSupplier(
    principal: AuthPrincipal,
    supplierId: string,
  ) {
    const party = readParty(principal);
    if (party.side !== "SCHOOL")
      throw new HttpError(
        403,
        "Chỉ nhà trường được xem nguyên liệu cần thay thế.",
      );
    const db = await databaseOperation(deps.connect);
    const today = vietnamDate(deps.now());
    const [supplier, candidates, terminatedRows] = await Promise.all([
      repo.supplier(db, supplierId),
      repo.candidateEntriesForSupplier(db, party.schoolId, supplierId, today),
      repo.completedOfSchool(db, party.schoolId, supplierId),
    ]);
    if (!supplier) throw new HttpError(404, "Không tìm thấy nhà cung cấp.");
    if (!candidates.length || !terminatedRows.length)
      return {
        supplier: { id: supplier.id, name: supplier.name },
        candidates: candidates.map(entryView),
        terminations: [],
      };

    const terminations = [];
    for (const row of terminatedRows) {
      const [affected, saved] = await Promise.all([
        repo.affectedEntries(db, row),
        repo.replacements(db, row.id),
      ]);
      const applied = new Set(
        saved.filter((item) => item.appliedAt).map((item) => item.fromEntryId),
      );
      const unmapped = affected.filter((entry) => !applied.has(entry.id));
      if (!unmapped.length) continue;
      const stats = await repo.usage(
        db,
        party.schoolId,
        unmapped.map((entry) => entry.id),
      );
      const items = [];
      for (const entry of unmapped) {
        const compatible = candidates.filter(
          (candidate) =>
            sameHandling(candidate, entry) &&
            convertible(
              entry.Ingredient.defaultUnit,
              candidate.Ingredient.defaultUnit,
            ),
        );
        if (!compatible.length) continue;
        items.push({
          ...entryView(entry),
          dishCount: stats.dishes.get(entry.id) ?? 0,
          allergyCount: stats.allergies.get(entry.id) ?? 0,
          autoToEntryId: autoTarget(entry, compatible)?.id ?? null,
          suggestedToEntryId: suggestTarget(entry, compatible)?.id ?? null,
          compatibleCandidateIds: compatible.map((candidate) => candidate.id),
        });
      }
      if (!items.length) continue;
      terminations.push({
        id: row.id,
        contractNumber: row.contract.number,
        supplierId: row.supplierId,
        supplierName: row.contract.supplier.name,
        effectiveOn: formatIso(row.effectiveOn),
        unmappedTotal: unmapped.length,
        items,
      });
    }
    return {
      supplier: { id: supplier.id, name: supplier.name },
      candidates: candidates.map(entryView),
      terminations,
    };
  }

  return {
    request,
    withdraw,
    acknowledge,
    saveReplacements,
    detail,
    list,
    completeDue,
    remind,
    notices,
    opportunitiesForSupplier,
    dismissNotice,
    async runDue() {
      const done = await completeDue();
      await createMealPauseService({
        connect: deps.connect,
        now: deps.now,
      }).applyOpenPauses();
      await remind();
      return done;
    },
  };
}

function formatIso(day: Date) {
  return day.toISOString().slice(0, 10);
}

export const contractTerminationService = createContractTerminationService();
export type ContractTerminationService = ReturnType<
  typeof createContractTerminationService
>;
