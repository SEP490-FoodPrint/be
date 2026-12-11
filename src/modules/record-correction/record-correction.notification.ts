import { createHash } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";
import {
  appAction,
  readEmailLogoUrl,
  renderLetterEmail,
} from "../../utils/branded-email";
import type { RecordCorrectionResponseDTO } from "./record-correction.response.dto";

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
