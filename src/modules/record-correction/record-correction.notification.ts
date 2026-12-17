import { createHash } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";
import {
  appAction,
  readEmailLogoUrl,
  renderLetterEmail,
} from "../../utils/branded-email";
import { formatVietnamDateTime } from "../../utils/complaint-email";
import type {
  RecordCorrectionKind,
  RecordCorrectionResponseDTO,
} from "./record-correction.response.dto";

type Tx = Prisma.TransactionClient;

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function normalizeRecipients(
  users: { email: string | null; fullName: string }[],
) {
  const seen = new Set<string>();
  return users.flatMap((user) => {
    const key = user.email?.trim().toLowerCase();
    if (
      !key ||
      key.length > 254 ||
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(key) ||
      seen.has(key)
    )
      return [];
    seen.add(key);
    return [{ email: key, fullName: user.fullName }];
  });
}

function summarizeChangeLine(
  change: RecordCorrectionResponseDTO["changes"][number],
): string {
  const fromText = change.fromDisplay ?? change.from ?? "Trống";
  const toText = change.toDisplay ?? change.to ?? "Trống";
  const target = [change.label, change.dishName].filter(Boolean).join(" – ");
  return `${target ? `${target} · ` : ""}${change.fieldLabel}: ${fromText} → ${toText}`;
}

export type CorrectionNotificationTarget =
  | { schoolId: string; supplierId?: null }
  | { supplierId: string; schoolId?: null };

/**
 * Xếp email thông báo vào `email_outbox` trong cùng transaction khi tạo yêu cầu điều chỉnh
 * trạng thái PENDING:
 * - Quy trình nhà trường (`DELIVERY_INSPECTION`, `RETAINED_SAMPLE`, `MEAL_DISTRIBUTION`) -> BGH (`record_correction.approve`)
 * - Quy trình nhà cung cấp (`DELIVERY_DECLARATION`) -> Quản trị NCC (`supplier_delivery_correction.approve`)
 */
export async function queueRecordCorrectionNotification(
  tx: Tx,
  correction: RecordCorrectionResponseDTO,
  target: CorrectionNotificationTarget,
): Promise<number> {
  if (correction.status !== "PENDING") return 0;

  let orgName = "FoodPrint";
  let recipients: { email: string; fullName: string }[] = [];
  let actionPath = "/school/record-corrections";

  if (target.schoolId) {
    const schoolId = target.schoolId;
    const [school, users] = await Promise.all([
      tx.school.findUnique({ where: { id: schoolId }, select: { name: true } }),
      tx.user.findMany({
        where: {
          schoolId,
          status: "ACTIVE",
          Role: {
            type: "SCHOOL",
            rolePermissions: {
              some: {
                permission: {
                  code: "record_correction.approve",
                  isActive: true,
                },
              },
            },
          },
          permissionDenials: {
            none: {
              schoolId,
              permission: { code: "record_correction.approve" },
            },
          },
        },
        select: { email: true, fullName: true },
        orderBy: { id: "asc" },
      }),
    ]);
    orgName = school?.name ?? "Nhà trường";
    recipients = normalizeRecipients(users);
    actionPath = "/school/record-corrections";
  } else if (target.supplierId) {
    const supplierId = target.supplierId;
    const [supplier, users] = await Promise.all([
      tx.supplier.findUnique({
        where: { id: supplierId },
        select: { name: true },
      }),
      tx.user.findMany({
        where: {
          supplierId,
          status: "ACTIVE",
          OR: [
            { roleCode: ROLES.INGREDIENT_SUPPLIER_ADMIN },
            {
              Role: {
                rolePermissions: {
                  some: {
                    permission: {
                      code: "supplier_delivery_correction.approve",
                      isActive: true,
                    },
                  },
                },
              },
            },
          ],
          permissionDenials: {
            none: {
              supplierId,
              permission: { code: "supplier_delivery_correction.approve" },
            },
          },
        },
        select: { email: true, fullName: true },
        orderBy: { id: "asc" },
      }),
    ]);
    orgName = supplier?.name ?? "Nhà cung cấp";
    recipients = normalizeRecipients(users);
    actionPath = "/supplier/record-corrections";
  }

  if (!recipients.length) return 0;

  const subject =
    `[FoodPrint] Có yêu cầu điều chỉnh ${correction.kindLabel} chờ duyệt`.slice(
      0,
      255,
    );
  const action = appAction("Xem và duyệt điều chỉnh", actionPath);
  const logoUrl = readEmailLogoUrl();
  const bullets = correction.changes.slice(0, 5).map(summarizeChangeLine);
  if (correction.changes.length > 5) {
    bullets.push(`… và ${correction.changes.length - 5} thay đổi khác.`);
  }

  const rows = recipients.map((recipient) => {
    const { html, text } = renderLetterEmail(
      {
        title: subject,
        preheader: `${correction.requestedBy.fullName} gửi yêu cầu điều chỉnh ${correction.kindLabel}: ${correction.recordLabel}`,
        greeting: `Kính gửi ${recipient.fullName},`,
        intro: [
          `${correction.requestedBy.fullName} vừa gửi một yêu cầu điều chỉnh dữ liệu đã niêm phong và đang chờ bạn xem xét phê duyệt (hiệu lực trong vòng 2 ngày kể từ lúc niêm phong).`,
        ],
        fields: [
          { label: "Đơn vị", value: orgName },
          { label: "Quy trình", value: correction.kindLabel },
          { label: "Bản ghi", value: correction.recordLabel },
          { label: "Người gửi", value: correction.requestedBy.fullName },
          { label: "Lý do", value: correction.reason },
        ],
        bullets,
        action,
        outro: [
          "Dữ liệu chỉ được cập nhật và tạo bằng chứng blockchain phiên bản mới sau khi bạn phê duyệt.",
        ],
      },
      { logoUrl },
    );

    return {
      menuEventKey: `record-correction/${correction.id}/${hash(recipient.email)}`,
      recipientEmail: recipient.email,
      subject,
      html,
      text,
    };
  });

  const created = await tx.emailOutbox.createMany({
    data: rows,
    skipDuplicates: true,
  });
  return created.count;
}

/** Màn hình người gửi làm việc với bản ghi; quy trình NCC có trang danh sách điều chỉnh riêng. */
const REQUESTER_PATHS: Record<RecordCorrectionKind, string> = {
  DELIVERY_DECLARATION: "/supplier/record-corrections",
  DELIVERY_INSPECTION: "/school/ingredient-inspection",
  RETAINED_SAMPLE: "/school/samples",
  MEAL_DISTRIBUTION: "/school/meal-allocation",
  COOKING_BATCH: "/school",
};

/**
 * Xếp email báo kết quả cho người gửi yêu cầu trong cùng transaction khi người duyệt
 * (BGH hoặc Quản trị NCC) duyệt hay từ chối. Từ chối thì kèm lý do của người duyệt.
 * Bỏ qua khi người gửi tự quyết định, đã ngừng hoạt động hoặc không có email hợp lệ.
 */
export type CorrectionDecisionContext = {
  /** Hạn cuối gửi lại yêu cầu (lúc niêm phong + thời hạn); `null` khi không xác định được. */
  resubmitUntil?: Date | null;
  now?: Date;
};

function resubmitLine(context: CorrectionDecisionContext): string {
  const until = context.resubmitUntil;
  if (!until)
    return "Dữ liệu giữ nguyên như lúc niêm phong. Nếu vẫn cần điều chỉnh, bạn có thể gửi yêu cầu mới trong thời hạn cho phép.";
  if (until.getTime() <= (context.now ?? new Date()).getTime())
    return "Dữ liệu giữ nguyên như lúc niêm phong. Đã hết thời hạn gửi yêu cầu điều chỉnh cho bản ghi này, vui lòng liên hệ Ban giám hiệu nếu vẫn cần thay đổi.";
  return `Dữ liệu giữ nguyên như lúc niêm phong. Nếu vẫn cần điều chỉnh, bạn có thể sửa và gửi yêu cầu mới trước ${formatVietnamDateTime(until)}.`;
}

export async function queueRecordCorrectionDecisionNotification(
  tx: Tx,
  correction: RecordCorrectionResponseDTO,
  context: CorrectionDecisionContext = {},
): Promise<number> {
  if (correction.status !== "APPROVED" && correction.status !== "REJECTED")
    return 0;
  if (
    !correction.decidedBy ||
    correction.decidedBy.id === correction.requestedBy.id
  )
    return 0;

  const requester = await tx.user.findFirst({
    where: { id: correction.requestedBy.id, status: "ACTIVE" },
    select: { email: true, fullName: true },
  });
  const [recipient] = normalizeRecipients(requester ? [requester] : []);
  if (!recipient) return 0;

  const approved = correction.status === "APPROVED";
  const decider = correction.decidedBy.fullName;
  const subject = (
    approved
      ? `[FoodPrint] Yêu cầu điều chỉnh ${correction.kindLabel} đã được duyệt`
      : `[FoodPrint] Yêu cầu điều chỉnh ${correction.kindLabel} bị từ chối`
  ).slice(0, 255);
  const fields = [
    { label: "Quy trình", value: correction.kindLabel },
    { label: "Bản ghi", value: correction.recordLabel },
    { label: "Lý do điều chỉnh", value: correction.reason },
    { label: approved ? "Người duyệt" : "Người từ chối", value: decider },
  ];
  if (!approved)
    fields.push({
      label: "Lý do từ chối",
      value: correction.decisionNote?.trim() || "Không ghi lý do",
    });
  const bullets = correction.changes.slice(0, 5).map(summarizeChangeLine);
  if (correction.changes.length > 5)
    bullets.push(`… và ${correction.changes.length - 5} thay đổi khác.`);

  const { html, text } = renderLetterEmail(
    {
      title: subject,
      preheader: approved
        ? `${decider} đã duyệt điều chỉnh ${correction.kindLabel}: ${correction.recordLabel}`
        : `${decider} đã từ chối điều chỉnh ${correction.kindLabel}: ${correction.recordLabel}`,
      greeting: `Kính gửi ${recipient.fullName},`,
      intro: [
        approved
          ? `${decider} đã duyệt yêu cầu điều chỉnh dữ liệu đã niêm phong mà bạn gửi.`
          : `${decider} đã từ chối yêu cầu điều chỉnh dữ liệu đã niêm phong mà bạn gửi.`,
      ],
      fields,
      bullets,
      action: appAction("Mở FoodPrint", REQUESTER_PATHS[correction.kind]),
      outro: [
        approved
          ? "Dữ liệu đã được cập nhật và bằng chứng blockchain phiên bản mới đang được ghi; bản trước vẫn được giữ trên blockchain."
          : resubmitLine(context),
      ],
    },
    { logoUrl: readEmailLogoUrl() },
  );

  const created = await tx.emailOutbox.createMany({
    data: [
      {
        menuEventKey: `record-correction/${correction.id}/decision/${hash(recipient.email)}`,
        recipientEmail: recipient.email,
        subject,
        html,
        text,
      },
    ],
    skipDuplicates: true,
  });
  return created.count;
}
