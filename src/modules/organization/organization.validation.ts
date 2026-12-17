import {
  paginationSchema,
  emptyQuerySchema,
  hasLocationSchema,
  idParamsSchema,
  parse,
} from "../../utils/directory-validation";
import { z } from "zod";
import { requestUuidSchema } from "../../utils/request-validation";
import { HttpError } from "../../utils/http-error";

export interface OrganizationValidationIssue {
  field: string;
  message: string;
}

export class OrganizationValidationError extends HttpError {
  constructor(
    public readonly fields: OrganizationValidationIssue[],
    message?: string,
  ) {
    super(400, message ?? fields[0]?.message ?? "Dữ liệu yêu cầu không hợp lệ");
  }
}

function mapZodIssues(issues: z.ZodIssue[]): OrganizationValidationIssue[] {
  const results: OrganizationValidationIssue[] = [];
  for (const issue of issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        results.push({
          field: key,
          message: `Tham số không được hỗ trợ: ${key}`,
        });
      }
    } else {
      results.push({
        field: issue.path.length ? issue.path.join(".") : "query",
        message: issue.message,
      });
    }
  }
  return results;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const cookingModeBodySchema = z.strictObject({
  cookingMode: z.enum(["SEPARATE_BY_LOT", "COMBINE_LOTS"], {
    error: "Chế độ nấu không hợp lệ",
  }),
});

export const batch1OrderModeBodySchema = z
  .strictObject({
    batch1OrderMode: z
      .enum(["WEEKLY_AUTO", "DAILY_MANUAL"], {
        error: "Cách nhập hàng Đợt 1 không hợp lệ",
      })
      .optional(),
    // specs/batch1-auto-send: hệ thống tự gửi đơn cho nhà cung cấp đúng mốc của BGH.
    supplyAutoSend: z
      .boolean({ error: "Nhập tự động phải là true hoặc false" })
      .optional(),
  })
  .refine(
    (body) =>
      body.batch1OrderMode !== undefined || body.supplyAutoSend !== undefined,
    { error: "Chọn cách nhập hàng Đợt 1 hoặc bật/tắt nhập tự động" },
  );

function sampleAmount(label: string) {
  return z
    .union([z.number(), z.string()], {
      error: `${label} phải là số hoặc chuỗi số thập phân`,
    })
    .transform((value) => String(value).trim())
    .refine(
      (value) =>
        /^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/.test(value) && Number(value) > 0,
      { error: `${label} phải lớn hơn 0 và có tối đa 3 chữ số thập phân` },
    );
}

export const samplePolicyBodySchema = z.strictObject({
  sampleGrams: sampleAmount("Lượng mẫu theo gam"),
  sampleMilliliters: sampleAmount("Lượng mẫu theo mililít"),
  // TASK-35: mức riêng của từng đơn vị đếm; đơn vị không gửi lên giữ nguyên mức đã lưu.
  countUnits: z
    .array(
      z.strictObject({
        unitId: requestUuidSchema,
        quantity: sampleAmount("Lượng mẫu theo đơn vị đếm"),
      }),
      { error: "Danh sách mức mẫu theo đơn vị đếm không hợp lệ" },
    )
    .max(200, { error: "Danh sách mức mẫu theo đơn vị đếm quá dài" })
    .refine(
      (items) =>
        new Set(items.map((item) => item.unitId)).size === items.length,
      { error: "Mỗi đơn vị đếm chỉ được khai báo một lần" },
    )
    .optional(),
});

function positiveIntegerQuery(name: string, fallback: number) {
  const message = `${name} phải là số nguyên dương`;
  return z
    .string({ error: message })
    .regex(/^[1-9]\d*$/, { error: message })
    .transform(Number)
    .refine(Number.isSafeInteger, {
      error: `${name} vượt giới hạn cho phép`,
    })
    .default(fallback);
}

export const organizationListQuerySchema = paginationSchema.safeExtend({
  search: z
    .string({ error: "Từ khóa phải là chuỗi" })
    .trim()
    .max(255, { error: "Từ khóa tối đa 255 ký tự" })
    .transform((v) => v || undefined)
    .optional(),
  status: z
    .enum(["ACTIVE", "INACTIVE"], { error: "Trạng thái không hợp lệ" })
    .optional(),
  hasLocation: hasLocationSchema,
});
export const organizationSummaryQuerySchema = emptyQuerySchema;
export const organizationDetailParamsSchema = idParamsSchema;
export const validateOrganizationSummaryQuery = (value: unknown) =>
  parse(organizationSummaryQuerySchema, value);
export const validateOrganizationDetailParams = (value: unknown) =>
  parse(organizationDetailParamsSchema, value);

export const publicSchoolListQuerySchema = z
  .strictObject(
    {
      page: positiveIntegerQuery("page", 1),
      limit: positiveIntegerQuery("limit", 20).refine((value) => value <= 100, {
        error: "limit tối đa 100",
      }),
      search: z
        .string({ error: "Từ khóa tìm kiếm phải là chuỗi ký tự" })
        .max(100, { error: "Từ khóa tìm kiếm tối đa 100 ký tự" })
        .transform((val) => {
          const trimmed = val.trim();
          return trimmed.length > 0 ? trimmed : undefined;
        })
        .optional(),
      locationId: z
        .string({ error: "Phường/xã không hợp lệ." })
        .transform((val) => val.trim())
        .refine((val) => UUID_REGEX.test(val), {
          error: "Phường/xã không hợp lệ.",
        })
        .optional(),
      city: z
        .string({ error: "Tên thành phố phải là chuỗi ký tự" })
        .max(100, { error: "Tên thành phố tối đa 100 ký tự" })
        .transform((val) => {
          const trimmed = val.trim();
          return trimmed.length > 0 ? trimmed : undefined;
        })
        .optional(),
      district: z
        .string({ error: "Tên quận/huyện phải là chuỗi ký tự" })
        .max(100, { error: "Tên quận/huyện tối đa 100 ký tự" })
        .transform((val) => {
          const trimmed = val.trim();
          return trimmed.length > 0 ? trimmed : undefined;
        })
        .optional(),
    },
    {
      error: (issue) =>
        issue.code === "unrecognized_keys"
          ? "Tham số danh sách trường học không hợp lệ"
          : "Tham số danh sách trường học không hợp lệ",
    },
  )
  .refine(
    ({ page, limit }) =>
      !Number.isSafeInteger(page) ||
      !Number.isSafeInteger(limit) ||
      page < 1 ||
      limit < 1 ||
      limit > 100 ||
      (page - 1) * limit <= 2_147_483_647,
    {
      path: ["page"],
      error: "page vượt giới hạn phân trang",
    },
  );

export const schoolCodeSchema = z
  .string({ error: "Thiếu mã trường học" })
  .transform((val) => val.trim())
  .refine((val) => val.length > 0, { error: "Thiếu mã trường học" })
  .refine((val) => val.length <= 80, {
    error: "Mã trường học tối đa 80 ký tự",
  });

export const schoolIdSchema = z
  .string({ error: "Trường không hợp lệ." })
  .transform((val) => val.trim())
  .refine((val) => UUID_REGEX.test(val), {
    error: "Trường không hợp lệ.",
  });

export const publicDailyMenuQuerySchema = z.strictObject(
  {
    date: z
      .string({ error: "Ngày không hợp lệ." })
      .transform((val) => val.trim())
      .refine(
        (val) => {
          if (val === "") return true;
          if (!DATE_REGEX.test(val)) return false;
          const parsed = new Date(`${val}T00:00:00.000Z`);
          return !Number.isNaN(parsed.getTime());
        },
        { error: "Ngày không hợp lệ." },
      )
      .transform((val) => (val === "" ? undefined : val))
      .optional(),
    grade: z
      .string({ error: "Mã khối/nhóm không hợp lệ" })
      .transform((val) => val.trim())
      .transform((val) => (val === "" ? undefined : val))
      .optional(),
  },
  {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? "Tham số thực đơn ngày không hợp lệ"
        : "Tham số thực đơn ngày không hợp lệ",
  },
);

export const publicSchoolGradesQuerySchema = z.strictObject(
  {
    week: z
      .string({ error: "Ngày không hợp lệ." })
      .transform((val) => val.trim())
      .refine(
        (val) => {
          if (val === "") return true;
          if (!DATE_REGEX.test(val)) return false;
          const parsed = new Date(`${val}T00:00:00.000Z`);
          return !Number.isNaN(parsed.getTime());
        },
        { error: "Ngày không hợp lệ." },
      )
      .transform((val) => (val === "" ? undefined : val))
      .optional(),
  },
  { error: () => "Tham số danh sách khối không hợp lệ" },
);

export const publicWeeklyMenuQuerySchema = z.strictObject(
  {
    week: z
      .string({ error: "Ngày không hợp lệ." })
      .transform((val) => val.trim())
      .refine(
        (val) => {
          if (val === "") return true;
          if (!DATE_REGEX.test(val)) return false;
          const parsed = new Date(`${val}T00:00:00.000Z`);
          return !Number.isNaN(parsed.getTime());
        },
        { error: "Ngày không hợp lệ." },
      )
      .transform((val) => (val === "" ? undefined : val))
      .optional(),
    grade: z
      .string({ error: "Mã khối/nhóm không hợp lệ" })
      .transform((val) => val.trim())
      .transform((val) => (val === "" ? undefined : val))
      .optional(),
    group: z
      .string({ error: "Mã nhóm bán trú không hợp lệ" })
      .transform((val) => val.trim())
      .transform((val) => (val === "" ? undefined : val))
      .optional(),
  },
  {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? "Tham số thực đơn tuần không hợp lệ"
        : "Tham số thực đơn tuần không hợp lệ",
  },
);

export function validateOrganizationListQuery(value: unknown) {
  const result = organizationListQuerySchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(mapZodIssues(result.error.issues));
  }
  return result.data;
}

export function validateCookingMode(value: unknown) {
  const result = cookingModeBodySchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(mapZodIssues(result.error.issues));
  }
  return result.data;
}

export function validateBatch1OrderMode(value: unknown) {
  const result = batch1OrderModeBodySchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(mapZodIssues(result.error.issues));
  }
  return result.data;
}

export function validateSamplePolicy(value: unknown) {
  const result = samplePolicyBodySchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(mapZodIssues(result.error.issues));
  }
  return result.data;
}

export function validatePublicSchoolQuery(value: unknown) {
  const result = publicSchoolListQuerySchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(mapZodIssues(result.error.issues));
  }
  return result.data;
}

export function validateSchoolCode(value: unknown): string {
  const result = schoolCodeSchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(
      mapZodIssues(result.error.issues),
      result.error.issues[0]?.message,
    );
  }
  return result.data;
}

export function validateSchoolId(value: unknown): string {
  const result = schoolIdSchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(
      mapZodIssues(result.error.issues),
      result.error.issues[0]?.message,
    );
  }
  return result.data;
}

export function validatePublicDailyMenuQuery(value: unknown) {
  const result = publicDailyMenuQuerySchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(mapZodIssues(result.error.issues));
  }
  return result.data;
}

export function validatePublicSchoolGradesQuery(value: unknown) {
  const result = publicSchoolGradesQuerySchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(mapZodIssues(result.error.issues));
  }
  return result.data;
}

export function validatePublicWeeklyMenuQuery(value: unknown) {
  const result = publicWeeklyMenuQuerySchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(mapZodIssues(result.error.issues));
  }
  return result.data;
}

const deliveryInspectionTierEnum = z.enum(["PRIMARY", "REQUIRED", "OPTIONAL"], {
  error: "Nhóm duyệt không hợp lệ",
});

export const deliveryInspectionRolesBodySchema = z
  .strictObject({
    roles: z
      .array(
        z.strictObject({
          roleCode: z.enum(
            [
              "SCHOOL_KITCHEN_STAFF",
              "INGREDIENT_MANAGEMENT_DEPARTMENT",
              "SCHOOL_NUTRITION_OFFICER",
            ],
            { error: "Bộ phận không thuộc danh sách được cấu hình" },
          ),
          tier: deliveryInspectionTierEnum,
        }),
      )
      .length(3, "Phải cấu hình đủ 3 bộ phận"),
  })
  .superRefine((value, ctx) => {
    const roleCodes = new Set<string>();
    let primaryCount = 0;

    value.roles.forEach((item, index) => {
      if (roleCodes.has(item.roleCode)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Mỗi bộ phận chỉ được khai báo một lần",
          path: ["roles", index, "roleCode"],
        });
      }
      roleCodes.add(item.roleCode);

      if (item.tier === "PRIMARY") {
        primaryCount++;
      }
    });

    if (primaryCount !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Phải chọn đúng một người duyệt chính",
        path: ["roles"],
      });
    }
  });

export function validateDeliveryInspectionRoles(value: unknown) {
  const result = deliveryInspectionRolesBodySchema.safeParse(value);
  if (!result.success) {
    throw new OrganizationValidationError(mapZodIssues(result.error.issues));
  }
  return result.data;
}
