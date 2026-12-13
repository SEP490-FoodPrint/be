import bcrypt from "bcryptjs";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import { withSchoolTransaction } from "../../utils/authorization";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import { readListPage } from "../../utils/list-query";
import { withReadTransaction } from "../../utils/read-transaction";
import { listScopes } from "../../utils/resource-access";
import {
  diffFields,
  type AuditFieldSpec,
} from "../audit-log/audit-log.catalog";
import {
  auditLogWriter,
  type AuditLogWriter,
} from "../audit-log/audit-log.service";
import {
  createUserRepository,
  type ListReader,
  type UserRepository,
} from "./user.repository";
import type {
  CreateSchoolAccountDTO,
  UpdateAccountStatusDTO,
  UpdateSchoolAccountDTO,
  UserListRequestDTO,
  UserSchoolRequestDTO,
} from "./user.request.dto";
import type {
  UserAccountDetailDTO,
  UserListResponseDTO,
  UserSchoolResponseDTO,
} from "./user.response.dto";

const SCHOOL_STAFF_MANAGE_PERMISSION = "school_user.manage";
const DEFAULT_INITIAL_PASSWORD = "123456";

function generateUsernameFromEmail(email: string): string {
  const prefix = email.split("@")[0].replace(/[^a-zA-Z0-9_]/g, "");
  return prefix.length >= 3 ? prefix : `user_${Date.now()}`;
}

export function createUserService(
  read?: ListReader,
  repository?: UserRepository,
  run = withReadTransaction,
  connect: () => Promise<PrismaClient> = getPrisma,
  audit: AuditLogWriter = auditLogWriter,
) {
  const data = repository ?? createUserRepository(read);
  async function assertSingleActiveBgh(
    tx: Prisma.TransactionClient,
    schoolId: string,
    excludeUserId?: string,
  ) {
    if (
      await data.findActiveSchoolManagementBoard(tx, schoolId, excludeUserId)
    ) {
      throw new HttpError(
        409,
        "Mỗi trường chỉ có một tài khoản Ban Giám Hiệu đang hoạt động.",
      );
    }
  }
  /** Trường của tài khoản được ghi vào nhật ký (BC-07); mật khẩu không bao giờ có ở đây. */
  const accountFields: AuditFieldSpec[] = [
    { key: "fullName", label: "Họ tên" },
    { key: "email", label: "Email" },
    { key: "phone", label: "Số điện thoại" },
    { key: "roleName", label: "Vai trò" },
    { key: "status", label: "Trạng thái" },
  ];
  const accountOf = (user: {
    fullName: string;
    email: string | null;
    phone: string | null;
    status: string;
    Role: { name: string };
  }) => ({
    fullName: user.fullName,
    email: user.email,
    phone: user.phone,
    roleName: user.Role.name,
    status:
      user.status === "ACTIVE"
        ? "Đang hoạt động"
        : user.status === "INACTIVE"
          ? "Đã khoá"
          : user.status,
  });
  return {
    async getAll(
      query: UserListRequestDTO,
      principal: AuthPrincipal,
    ): Promise<UserListResponseDTO> {
      const scope = listScopes["user"](principal);
      const page = await readListPage(() => data.list(query, scope), query);
      return {
        items: page.items.map((row) => ({
          id: row.id,
          username: row.username,
          fullName: row.fullName,
          roleId: row.roleId,
          schoolId: row.schoolId,
          supplierId: row.supplierId,
          communeFoodSafetyUnitId: row.communeFoodSafetyUnitId,
          status: row.status,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
        pagination: page.pagination,
      };
    },
    async getBySchool(
      input: UserSchoolRequestDTO,
      principal: AuthPrincipal,
    ): Promise<UserSchoolResponseDTO> {
      const scope = listScopes["user"](principal);
      if (principal.orgType === "SUPPLIER")
        throw new HttpError(403, "Không có phạm vi tài khoản trường");
      const parent =
        principal.orgType === "SYSTEM"
          ? { kind: "system" as const }
          : {
              kind:
                principal.orgType === "SCHOOL"
                  ? ("school" as const)
                  : ("supplier" as const),
              id: principal.schoolId ?? principal.supplierId!,
            };
      return run(async (tx) => {
        const result = await data.schoolPage(
          tx,
          input.query,
          input.params.schoolId,
          scope,
          parent,
        );
        if (!result) throw new HttpError(404, "Không tìm thấy trường học");
        const items = result.items.map((row) => ({
          id: row.id,
          schoolId: row.schoolId,
          fullName: row.fullName,
          email: row.email,
          phone: row.phone ?? null,
          roleCode: row.Role.code,
          roleName: row.Role.name,
          status: row.status,
        }));
        const { page, limit } = input.query;
        return {
          items,
          pagination: {
            page,
            limit,
            total: result.total,
            hasNext: (page - 1) * limit + items.length < result.total,
          },
        };
      });
    },
    async getSchoolAccount(
      params: { schoolId: string; userId: string },
      principal: AuthPrincipal,
    ): Promise<UserAccountDetailDTO> {
      const db = await connect();
      return withSchoolTransaction(
        db,
        principal,
        SCHOOL_STAFF_MANAGE_PERMISSION,
        async (tx, _actor, schoolId) => {
          if (params.schoolId !== schoolId) {
            throw new HttpError(
              403,
              "Không có quyền quản lý tài khoản của trường này",
            );
          }
          const targetUser = await data.findSchoolUser(
            tx,
            schoolId,
            params.userId,
          );
          if (!targetUser) {
            throw new HttpError(
              404,
              "Không tìm thấy người dùng trong trường học này",
            );
          }
          if (targetUser.Role.code === "SCHOOL_ADMINISTRATION") {
            throw new HttpError(
              403,
              "Không thể truy cập tài khoản Quản trị trường",
            );
          }
          return {
            id: targetUser.id,
            schoolId: targetUser.schoolId,
            fullName: targetUser.fullName,
            email: targetUser.email,
            phone: targetUser.phone,
            roleCode: targetUser.Role.code,
            roleName: targetUser.Role.name,
            status: targetUser.status,
            createdAt: targetUser.createdAt.toISOString(),
            updatedAt: targetUser.updatedAt.toISOString(),
          };
        },
      );
    },
    async createSchoolAccount(
      input: CreateSchoolAccountDTO,
      principal: AuthPrincipal,
    ): Promise<UserAccountDetailDTO> {
      const db = await connect();
      return withSchoolTransaction(
        db,
        principal,
        SCHOOL_STAFF_MANAGE_PERMISSION,
        async (tx, actor, schoolId) => {
          if (input.params.schoolId !== schoolId) {
            throw new HttpError(
              403,
              "Không có quyền quản lý tài khoản của trường này",
            );
          }
          let targetRoleCode = input.body.roleCode;
          if (targetRoleCode === "INGREDIENT_MANAGEMENT") {
            targetRoleCode = "INGREDIENT_MANAGEMENT_DEPARTMENT";
          } else if (targetRoleCode === "SCHOOL_HEALTH_OFFICER") {
            targetRoleCode = "SCHOOL_NUTRITION_OFFICER";
          }
          const role = await data.findRoleByCode(tx, targetRoleCode);
          if (
            !role ||
            role.type !== "SCHOOL" ||
            role.code === "SCHOOL_ADMINISTRATION"
          ) {
            throw new HttpError(
              400,
              "Vai trò không hợp lệ cho nhân sự trường học",
            );
          }
          if (role.code === "SCHOOL_MANAGEMENT_BOARD") {
            await assertSingleActiveBgh(tx, schoolId);
          }
          const username =
            input.body.username?.trim() ||
            generateUsernameFromEmail(input.body.email);
          const existing = await data.findUserByEmailOrUsername(
            tx,
            input.body.email,
            username,
          );
          if (existing) {
            throw new HttpError(
              409,
              "Email hoặc tên đăng nhập đã tồn tại trong hệ thống",
            );
          }
          const rawPassword = input.body.password || DEFAULT_INITIAL_PASSWORD;
          const passwordHash = await bcrypt.hash(rawPassword, 12);
          const user = await data.createSchoolUser(tx, {
            fullName: input.body.fullName,
            email: input.body.email,
            phone: input.body.phone ?? null,
            username,
            passwordHash,
            roleId: role.id,
            roleCode: role.code,
            schoolId,
            status: "ACTIVE",
          });
          await audit.record(tx, actor, schoolId, {
            action: "CREATE",
            entityType: "SCHOOL_USER",
            entityId: user.id,
            entityCode: username,
            summary: `Tạo tài khoản ${user.fullName} (${user.Role.name})`,
            changes: diffFields(null, accountOf(user), accountFields),
          });
          return {
            id: user.id,
            schoolId: user.schoolId,
            fullName: user.fullName,
            email: user.email,
            phone: user.phone,
            roleCode: user.Role.code,
            roleName: user.Role.name,
            status: user.status,
            createdAt: user.createdAt.toISOString(),
            updatedAt: user.updatedAt.toISOString(),
          };
        },
      );
    },
    async updateSchoolAccount(
      input: UpdateSchoolAccountDTO,
      principal: AuthPrincipal,
    ): Promise<UserAccountDetailDTO> {
      const db = await connect();
      return withSchoolTransaction(
        db,
        principal,
        SCHOOL_STAFF_MANAGE_PERMISSION,
        async (tx, actor, schoolId) => {
          if (input.params.schoolId !== schoolId) {
            throw new HttpError(
              403,
              "Không có quyền quản lý tài khoản của trường này",
            );
          }
          const targetUser = await data.findSchoolUser(
            tx,
            schoolId,
            input.params.userId,
          );
          if (!targetUser) {
            throw new HttpError(
              404,
              "Không tìm thấy người dùng trong trường học này",
            );
          }
          if (targetUser.Role.code === "SCHOOL_ADMINISTRATION") {
            throw new HttpError(
              403,
              "Không thể thay đổi tài khoản Quản trị trường",
            );
          }
          let roleData: { roleId: string; roleCode: string } | undefined;
          if (
            input.body.roleCode &&
            input.body.roleCode !== targetUser.Role.code
          ) {
            let targetRoleCode = input.body.roleCode;
            if (targetRoleCode === "INGREDIENT_MANAGEMENT") {
              targetRoleCode = "INGREDIENT_MANAGEMENT_DEPARTMENT";
            } else if (targetRoleCode === "SCHOOL_HEALTH_OFFICER") {
              targetRoleCode = "SCHOOL_NUTRITION_OFFICER";
            }
            const role = await data.findRoleByCode(tx, targetRoleCode);
            if (
              !role ||
              role.type !== "SCHOOL" ||
              role.code === "SCHOOL_ADMINISTRATION"
            ) {
              throw new HttpError(
                400,
                "Vai trò không hợp lệ cho nhân sự trường học",
              );
            }
            if (role.code === "SCHOOL_MANAGEMENT_BOARD") {
              await assertSingleActiveBgh(tx, schoolId, input.params.userId);
            }
            roleData = { roleId: role.id, roleCode: role.code };
          }
          const updated = await data.updateSchoolUser(tx, input.params.userId, {
            ...(input.body.fullName ? { fullName: input.body.fullName } : {}),
            ...(input.body.phone !== undefined
              ? { phone: input.body.phone }
              : {}),
            ...(roleData ? roleData : {}),
          });
          const changes = diffFields(
            accountOf(targetUser),
            accountOf(updated),
            accountFields,
          );
          if (changes.length)
            await audit.record(tx, actor, schoolId, {
              action: "UPDATE",
              entityType: "SCHOOL_USER",
              entityId: updated.id,
              entityCode: updated.username,
              summary: `Sửa tài khoản ${updated.fullName}`,
              changes,
            });
          return {
            id: updated.id,
            schoolId: updated.schoolId,
            fullName: updated.fullName,
            email: updated.email,
            phone: updated.phone,
            roleCode: updated.Role.code,
            roleName: updated.Role.name,
            status: updated.status,
            createdAt: updated.createdAt.toISOString(),
            updatedAt: updated.updatedAt.toISOString(),
          };
        },
      );
    },
    async toggleAccountStatus(
      input: UpdateAccountStatusDTO,
      principal: AuthPrincipal,
    ): Promise<UserAccountDetailDTO> {
      const db = await connect();
      return withSchoolTransaction(
        db,
        principal,
        SCHOOL_STAFF_MANAGE_PERMISSION,
        async (tx, actor, schoolId) => {
          if (input.params.schoolId !== schoolId) {
            throw new HttpError(
              403,
              "Không có quyền quản lý tài khoản của trường này",
            );
          }
          const targetUser = await data.findSchoolUser(
            tx,
            schoolId,
            input.params.userId,
          );
          if (!targetUser) {
            throw new HttpError(
              404,
              "Không tìm thấy người dùng trong trường học này",
            );
          }
          if (targetUser.Role.code === "SCHOOL_ADMINISTRATION") {
            throw new HttpError(
              403,
              "Không thể thay đổi trạng thái tài khoản Quản trị trường",
            );
          }
          if (
            targetUser.Role.code === "SCHOOL_MANAGEMENT_BOARD" &&
            input.body.status === "ACTIVE"
          ) {
            await assertSingleActiveBgh(tx, schoolId, input.params.userId);
          }
          const updated = await data.updateSchoolUser(tx, input.params.userId, {
            status: input.body.status,
          });
          if (targetUser.status !== updated.status)
            await audit.record(tx, actor, schoolId, {
              action: "STATUS_CHANGE",
              entityType: "SCHOOL_USER",
              entityId: updated.id,
              entityCode: updated.username,
              summary: `${updated.status === "ACTIVE" ? "Mở khoá" : "Khoá"} tài khoản ${updated.fullName}`,
              changes: diffFields(
                accountOf(targetUser),
                accountOf(updated),
                accountFields,
              ),
            });
          return {
            id: updated.id,
            schoolId: updated.schoolId,
            fullName: updated.fullName,
            email: updated.email,
            phone: updated.phone,
            roleCode: updated.Role.code,
            roleName: updated.Role.name,
            status: updated.status,
            createdAt: updated.createdAt.toISOString(),
            updatedAt: updated.updatedAt.toISOString(),
          };
        },
      );
    },
  };
}
export const userService = createUserService();
export type UserService = ReturnType<typeof createUserService>;
