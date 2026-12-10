import type { Prisma } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  withSchoolTransaction,
} from "../../utils/authorization";
import {
  getSchoolMonday,
  isoDateOnly,
  vietnamToday,
} from "../../utils/date-time";
import { HttpError } from "../../utils/http-error";
import {
  auditLogWriter,
  type AuditLogWriter,
} from "../audit-log/audit-log.service";
import {
  schoolBlockchainPolicyRepository,
  type PolicyRow,
  type SchoolBlockchainPolicyRepository,
} from "./school-blockchain-policy.repository";
import type { PolicyChangeRequestDTO } from "./school-blockchain-policy.request.dto";
import type {
  PolicyChangeDTO,
  SchoolBlockchainPolicyStateDTO,
} from "./school-blockchain-policy.response.dto";

export const POLICY_MANAGE_PERMISSION = "school_blockchain_policy.manage";
export const POLICY_VIEW_PERMISSION = "school_blockchain_policy.view";

const DAY_MS = 24 * 60 * 60 * 1000;
const OPEN_INCIDENT_MESSAGE =
  "Trường đang có sự cố an toàn thực phẩm chưa đóng. Chưa được tắt blockchain cho tới khi sự cố đóng.";

/** Bản ghi sắp được niêm phong; chính sách tra theo trường và ngày nghiệp vụ của nó. */
export type PolicySubject =
  | { kind: "delivery"; deliveryId: string }
  | { kind: "cooking-batch"; cookingBatchId: string }
  | { kind: "sample"; sampleId: string }
  | { kind: "school-day"; schoolId: string; date: string };

export interface PolicyDecision {
  /** false: trường tắt blockchain cho ngày nghiệp vụ này, không tạo bằng chứng. */
  record: boolean;
  /** Lần đổi đã quyết định; null khi trường chưa đổi lần nào (mặc định ghi). */
  policyId: string | null;
}

/** Bên blockchain hỏi trước khi tạo bằng chứng; chạy trong giao dịch nghiệp vụ. */
export interface ProofPolicyGate {
  decide(
    tx: Prisma.TransactionClient,
    subject: PolicySubject,
  ): Promise<PolicyDecision>;
  /**
   * Trường bật hay tắt ở ngày nghiệp vụ `day`, để giải thích vì sao một khâu không có
   * bằng chứng. UNKNOWN: không có lần đổi nào phủ ngày đó (trước BC-08).
   */
  stateAt(
    db: Prisma.TransactionClient,
    schoolId: string,
    day: Date,
  ): Promise<"ON" | "OFF" | "UNKNOWN">;
}

/**
 * Thứ Hai đầu tiên một lần đổi có thể có hiệu lực, sau khi BC-08 phát hành
 * (specs/blockchain-policy-coverage). Từ ngày này, trường chưa đổi lần nào được coi
 * là đang bật, nên công đoạn thiếu bằng chứng là "thiếu" thật. Trước ngày này hệ
 * thống chưa theo dõi chính sách, nên vẫn là "chưa xác định".
 */
export const POLICY_TRACKED_FROM = new Date("2026-12-14T00:00:00.000Z");

/** Thứ Hai kế tiếp sau `today` (ngày @db.Date theo giờ Việt Nam). */
export function nextMonday(today: Date): Date {
  return new Date(getSchoolMonday(today).getTime() + 7 * DAY_MS);
}

function changeStatus(
  row: PolicyRow,
  today: Date,
  currentId: string | null,
): PolicyChangeDTO["status"] {
  if (row.cancelledAt) return "CANCELLED";
  if (row.effectiveFrom > today) return "SCHEDULED";
  return row.id === currentId ? "CURRENT" : "PAST";
}

function changeOf(
  row: PolicyRow,
  today: Date,
  currentId: string | null,
): PolicyChangeDTO {
  return {
    id: row.id,
    enabled: row.blockchainEnabled,
    effectiveFrom: isoDateOnly(row.effectiveFrom),
    reason: row.reason,
    requestedBy: {
      id: row.requestedBy.id,
      fullName: row.requestedBy.fullName,
    },
    requestedAt: row.requestedAt.toISOString(),
    status: changeStatus(row, today, currentId),
    cancelledBy: row.cancelledBy
      ? { id: row.cancelledBy.id, fullName: row.cancelledBy.fullName }
      : null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
  };
}

function schoolOf(principal: AuthPrincipal) {
  if (principal.orgType !== "SCHOOL" || !principal.schoolId)
    throw new HttpError(
      403,
      "Chính sách blockchain chỉ xem trong phạm vi trường",
    );
  return principal.schoolId;
}

const onOff = (enabled: boolean) => (enabled ? "Bật" : "Tắt");
const dmy = (day: Date) => isoDateOnly(day).split("-").reverse().join("/");

export type SchoolBlockchainPolicyOptions = {
  repository?: SchoolBlockchainPolicyRepository;
  audit?: AuditLogWriter;
  now?: () => Date;
  systemEnabled?: () => boolean;
};

export function createSchoolBlockchainPolicyService(
  options: SchoolBlockchainPolicyOptions = {},
) {
  const repository = options.repository ?? schoolBlockchainPolicyRepository;
  const audit = options.audit ?? auditLogWriter;
  const now = options.now ?? (() => new Date());
  const systemEnabled =
    options.systemEnabled ?? (() => process.env.BLOCKCHAIN_ENABLED === "true");

  async function state(
    db:
      Prisma.TransactionClient | Awaited<ReturnType<typeof repository.connect>>,
    schoolId: string,
    principal: AuthPrincipal,
  ): Promise<SchoolBlockchainPolicyStateDTO> {
    const today = vietnamToday(now());
    const [rows, current, openIncidents] = await Promise.all([
      repository.list(db, schoolId),
      repository.at(db, schoolId, today),
      repository.countOpenIncidents(db, schoolId),
    ]);
    const currentRow = current
      ? (rows.find((row) => row.id === current.id) ?? null)
      : null;
    const scheduled =
      rows.find((row) => !row.cancelledAt && row.effectiveFrom > today) ?? null;
    return {
      systemEnabled: systemEnabled(),
      today: isoDateOnly(today),
      current: {
        enabled: current?.blockchainEnabled ?? true,
        since: currentRow ? isoDateOnly(currentRow.effectiveFrom) : null,
        isDefault: !current,
      },
      scheduled: scheduled ? changeOf(scheduled, today, null) : null,
      history: rows.map((row) => changeOf(row, today, current?.id ?? null)),
      nextEffectiveFrom: isoDateOnly(nextMonday(today)),
      canManage: principal.permissions.includes(POLICY_MANAGE_PERMISSION),
      offBlockedReason: openIncidents > 0 ? OPEN_INCIDENT_MESSAGE : null,
    };
  }

  /** Trường và ngày nghiệp vụ của bản ghi; null khi bản ghi không còn. */
  async function schoolDayOf(
    tx: Prisma.TransactionClient,
    subject: PolicySubject,
  ): Promise<{ schoolId: string; day: Date } | null> {
    switch (subject.kind) {
      case "school-day":
        return {
          schoolId: subject.schoolId,
          day: new Date(`${subject.date}T00:00:00.000Z`),
        };
      case "delivery": {
        const row = await repository.delivery(tx, subject.deliveryId);
        if (!row) return null;
        // Ngày giao là ngày nghiệp vụ: khai báo bấm trước vẫn theo tuần của ngày giao (D13).
        const at = row.expectedArrivalAt ?? row.receivedAt ?? row.createdAt;
        return { schoolId: row.schoolId, day: vietnamToday(at) };
      }
      case "cooking-batch": {
        const row = await repository.cookingBatch(tx, subject.cookingBatchId);
        return row ? { schoolId: row.schoolId, day: row.serviceDate } : null;
      }
      case "sample": {
        const row = await repository.sample(tx, subject.sampleId);
        return row
          ? {
              schoolId: row.CookingBatch.schoolId,
              day: row.CookingBatch.serviceDate,
            }
          : null;
      }
    }
  }

  return {
    async getMine(
      principal: AuthPrincipal,
    ): Promise<SchoolBlockchainPolicyStateDTO> {
      assertPermission(
        principal,
        POLICY_VIEW_PERMISSION,
        POLICY_MANAGE_PERMISSION,
      );
      const schoolId = schoolOf(principal);
      return state(await repository.connect(), schoolId, principal);
    },

    /**
     * Đặt lịch bật/tắt từ Thứ Hai tuần sau. Đã có lịch chờ thì lịch mới thay lịch cũ
     * (lịch cũ bị huỷ, vẫn còn trong lịch sử).
     */
    async requestChange(
      input: PolicyChangeRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SchoolBlockchainPolicyStateDTO> {
      return withSchoolTransaction(
        await repository.connect(),
        principal,
        POLICY_MANAGE_PERMISSION,
        async (tx, actor, schoolId) => {
          const today = vietnamToday(now());
          const effectiveFrom = nextMonday(today);
          const current = await repository.at(tx, schoolId, today);
          const currentEnabled = current?.blockchainEnabled ?? true;
          const scheduled = await repository.findScheduled(tx, schoolId, today);
          if (!scheduled && input.enabled === currentEnabled)
            throw new HttpError(
              400,
              `Trường đang ${currentEnabled ? "bật" : "tắt"} blockchain, không cần đổi.`,
            );
          if (scheduled && scheduled.blockchainEnabled === input.enabled)
            throw new HttpError(
              409,
              `Đã có lịch ${onOff(input.enabled).toLowerCase()} blockchain từ ${dmy(scheduled.effectiveFrom)}.`,
            );
          if (scheduled && input.enabled === currentEnabled)
            throw new HttpError(
              400,
              "Lịch đang chờ là lịch duy nhất làm đổi trạng thái. Muốn giữ nguyên thì huỷ lịch đó.",
            );
          if (
            !input.enabled &&
            (await repository.countOpenIncidents(tx, schoolId)) > 0
          )
            throw new HttpError(409, OPEN_INCIDENT_MESSAGE);
          if (scheduled) {
            await repository.cancel(tx, {
              id: scheduled.id,
              schoolId,
              after: today,
              userId: actor.id,
            });
            await audit.record(tx, actor, schoolId, {
              action: "WITHDRAW",
              entityType: "BLOCKCHAIN_POLICY",
              entityId: scheduled.id,
              summary: `Huỷ lịch ${onOff(scheduled.blockchainEnabled).toLowerCase()} blockchain từ ${dmy(scheduled.effectiveFrom)} để đặt lịch mới`,
              correlationId: scheduled.id,
            });
          }
          const row = await repository.create(tx, {
            schoolId,
            blockchainEnabled: input.enabled,
            effectiveFrom,
            reason: input.reason,
            requestedByUserId: actor.id,
          });
          await audit.record(tx, actor, schoolId, {
            action: "CONFIGURATION_CHANGE",
            entityType: "BLOCKCHAIN_POLICY",
            entityId: row.id,
            summary: `Đặt lịch ${onOff(input.enabled).toLowerCase()} blockchain từ ${dmy(effectiveFrom)}`,
            changes: [
              {
                field: "blockchainEnabled",
                label: `Ghi bằng chứng blockchain (từ ${dmy(effectiveFrom)})`,
                before: onOff(currentEnabled),
                after: onOff(input.enabled),
              },
            ],
            reason: input.reason,
            correlationId: row.id,
          });
          return state(tx, schoolId, actor);
        },
      );
    },

    async cancelChange(
      id: string,
      principal: AuthPrincipal,
    ): Promise<SchoolBlockchainPolicyStateDTO> {
      return withSchoolTransaction(
        await repository.connect(),
        principal,
        POLICY_MANAGE_PERMISSION,
        async (tx, actor, schoolId) => {
          const today = vietnamToday(now());
          const scheduled = await repository.findScheduled(tx, schoolId, today);
          if (!scheduled || scheduled.id !== id)
            throw new HttpError(
              404,
              "Không tìm thấy lịch đổi chưa có hiệu lực của trường",
            );
          const cancelled = await repository.cancel(tx, {
            id,
            schoolId,
            after: today,
            userId: actor.id,
          });
          if (cancelled !== 1)
            throw new HttpError(409, "Lịch đổi đã có hiệu lực hoặc đã huỷ.");
          await audit.record(tx, actor, schoolId, {
            action: "WITHDRAW",
            entityType: "BLOCKCHAIN_POLICY",
            entityId: id,
            summary: `Huỷ lịch ${onOff(scheduled.blockchainEnabled).toLowerCase()} blockchain từ ${dmy(scheduled.effectiveFrom)}`,
            correlationId: id,
          });
          return state(tx, schoolId, actor);
        },
      );
    },

    async stateAt(
      db: Prisma.TransactionClient,
      schoolId: string,
      day: Date,
    ): Promise<"ON" | "OFF" | "UNKNOWN"> {
      const policy = await repository.at(db, schoolId, day);
      // Chưa đổi lần nào: mặc định là ghi, nhưng chỉ từ khi hệ thống theo dõi chính sách.
      if (!policy) return day >= POLICY_TRACKED_FROM ? "ON" : "UNKNOWN";
      return policy.blockchainEnabled ? "ON" : "OFF";
    },

    /** Cổng cho bên blockchain (ProofPolicyGate). */
    async decide(
      tx: Prisma.TransactionClient,
      subject: PolicySubject,
    ): Promise<PolicyDecision> {
      const target = await schoolDayOf(tx, subject);
      if (!target) return { record: true, policyId: null };
      const policy = await repository.at(tx, target.schoolId, target.day);
      return policy
        ? { record: policy.blockchainEnabled, policyId: policy.id }
        : { record: true, policyId: null };
    },
  };
}

export type SchoolBlockchainPolicyService = ReturnType<
  typeof createSchoolBlockchainPolicyService
>;
export const schoolBlockchainPolicyService =
  createSchoolBlockchainPolicyService();
export const proofPolicyGate: ProofPolicyGate = schoolBlockchainPolicyService;
