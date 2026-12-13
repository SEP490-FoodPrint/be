import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import express from "express";
import type { RequestHandler } from "express";
import {
  validateComplaintComment,
  validateComplaintReopen,
  validateComplaintResolve,
  validateCreateComplaint,
  validateFeedbackListQuery,
} from "../src/modules/feedback/feedback.validation";
import { createFeedbackRepository } from "../src/modules/feedback/feedback.repository";
import { createFeedbackService } from "../src/modules/feedback/feedback.service";
import { createFeedbackRouter } from "../src/modules/feedback/feedback.routes";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import { startHttp } from "./helpers/http";
import type { AuthPrincipal } from "../src/types/auth";
import { listScopes } from "../src/utils/resource-access";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import type { FeedbackRepository } from "../src/modules/feedback/feedback.repository";
import type { ComplaintTicketRepository } from "../src/modules/complaint-ticket/complaint-ticket.repository";
import type { EvidenceStorage } from "../src/utils/evidence-files";

const principal = (overrides: Partial<AuthPrincipal> = {}): AuthPrincipal => ({
  id: "10000000-0000-4000-8000-000000000001",
  username: "teacher",
  fullName: "Giáo viên",
  roleId: "10000000-0000-4000-8000-000000000002",
  role: "HOMEROOM_TEACHER",
  orgType: "SCHOOL",
  schoolId: "10000000-0000-4000-8000-000000000003",
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["meal_complaint.submit", "meal_complaint.view"],
  ...overrides,
});
const board = (overrides: Partial<AuthPrincipal> = {}) =>
  principal({
    id: "10000000-0000-4000-8000-000000000009",
    role: "SCHOOL_MANAGEMENT_BOARD",
    permissions: ["meal_complaint.view", "meal_complaint.respond"],
    ...overrides,
  });

void test("GVCN list scope is own MEAL complaints in own school", () => {
  const actor = principal();
  assert.deepEqual(listScopes.feedback(actor), {
    kind: "MEAL",
    mealComplaint: { is: { schoolId: actor.schoolId } },
    senderUserId: actor.id,
  });
});
void test("đại diện phụ huynh chỉ đọc đơn của mình", () => {
  const actor = principal({ role: "PARENTS_COMMITTEE" });
  assert.deepEqual(listScopes.feedback(actor), {
    kind: "MEAL",
    mealComplaint: { is: { schoolId: actor.schoolId } },
    senderUserId: actor.id,
  });
  assert.throws(() => listScopes.feedback({ ...actor, permissions: [] }), {
    statusCode: 403,
  });
});
void test("BGH list scope is school-wide", () => {
  const actor = board();
  assert.deepEqual(listScopes.feedback(actor), {
    kind: "MEAL",
    mealComplaint: { is: { schoolId: actor.schoolId } },
  });
});
void test("create rejects server-owned fields and HEALTH_ISSUE (Q21)", () => {
  const valid = {
    dailyMealPortionId: "10000000-0000-4000-8000-000000000020",
    complaintType: "MEAL_QUALITY",
    title: "Suất ăn có mùi lạ",
    description: "Suất ăn có mùi bất thường.",
  };
  assert.deepEqual(validateCreateComplaint(valid), valid);
  assert.equal(
    validateCreateComplaint({
      complaintType: "OTHER",
      title: "Góp ý chung về bếp ăn",
      description: "Mong nhà trường bổ sung thêm khay inox.",
    }).dailyMealPortionId,
    undefined,
  );
  assert.equal(
    validateCreateComplaint({ ...valid, dailyMealPortionId: "" })
      .dailyMealPortionId,
    undefined,
  );
  assert.equal(
    validateCreateComplaint({ ...valid, title: "  Cơm bị sống  " }).title,
    "Cơm bị sống",
  );
  for (const extra of [
    { senderUserId: principal().id },
    { status: "RESOLVED" },
    { code: "FP-MC-00001" },
    { title: undefined },
    { title: "Ngắn" },
    { title: "ạ".repeat(256) },
    { files: "not-a-file" },
  ])
    assert.throws(() => validateCreateComplaint({ ...valid, ...extra }), {
      statusCode: 400,
    });
  assert.throws(
    () => validateCreateComplaint({ ...valid, complaintType: "HEALTH_ISSUE" }),
    { statusCode: 400 },
  );
});
void test("ticket bodies trim content, require resolution text, reason optional", () => {
  assert.deepEqual(validateComplaintComment({ content: "  Xin chào  " }), {
    content: "Xin chào",
  });
  assert.throws(() => validateComplaintComment({ content: "   " }), {
    statusCode: 400,
  });
  assert.throws(() => validateComplaintResolve({}), { statusCode: 400 });
  assert.throws(() => validateComplaintResolve({ content: "x".repeat(5001) }), {
    statusCode: 400,
  });
  assert.deepEqual(validateComplaintReopen(undefined), {});
  assert.deepEqual(validateComplaintReopen({ reason: " Chưa ổn " }), {
    reason: "Chưa ổn",
  });
  assert.throws(() => validateComplaintReopen({ reason: "" }), {
    statusCode: 400,
  });
});
void test("list filters validate ticket statuses and range", () => {
  assert.deepEqual(
    validateFeedbackListQuery({
      page: "2",
      limit: "10",
      status: "IN_PROGRESS",
    }),
    { page: 2, limit: 10, status: "IN_PROGRESS" },
  );
  assert.throws(() =>
    validateFeedbackListQuery({ from: "2026-11-10", to: "2026-11-01" }),
  );
  for (const status of ["REJECTED", "SUBMITTED", "IN_REVIEW"])
    assert.throws(() => validateFeedbackListQuery({ status }));
});

const NOW = new Date("2026-11-20T03:00:00.000Z");
const row = (overrides: Record<string, unknown> = {}) => ({
  id: "c1",
  code: "FP-MC-58213",
  title: "Khiếu nại suất ăn lớp 5A - Bữa trưa ngày 19/11/2026",
  description: "Mô tả",
  status: "IN_PROGRESS",
  senderUserId: principal().id,
  lastResolvedAt: null,
  resolvedCount: 0,
  closeReason: null,
  closedAt: null,
  submittedAt: new Date("2026-11-19T01:00:00Z"),
  updatedAt: new Date("2026-11-19T01:00:00Z"),
  senderUser: { id: principal().id, fullName: "GV" },
  mealComplaint: {
    schoolId: principal().schoolId,
    complaintType: "OTHER",
    DailyMealPortion: {
      id: "p1",
      mealDate: new Date("2026-11-19T00:00:00Z"),
      mealType: "LUNCH",
      schoolMeal: { code: "LUNCH" },
      Class: { id: "k1", name: "5A", academicYear: "2026-2027" },
      MealAllocation: null,
    },
  },
  comments: [{ authorSide: "REQUESTER" }],
  ...overrides,
});

void test("hai lớp trạng thái: người gửi thấy Đang xử lý, BGH thấy nhãn tin nhắn mới", async () => {
  const service = createFeedbackService(
    {
      ...createFeedbackRepository(),
      list: () => Promise.resolve([row()]),
    } as never,
    () => Promise.resolve({} as never),
    () => NOW,
  );
  const [forBoard] = (await service.getAll({ page: 1, limit: 20 }, board()))
    .items;
  assert.equal(forBoard.status, "IN_PROGRESS");
  assert.equal(forBoard.displayStatus, "IN_PROGRESS");
  assert.equal(forBoard.hasNewMessage, true);
  assert.deepEqual(forBoard.allowedActions, ["COMMENT", "RESOLVE"]);
  assert.equal(forBoard.code, "FP-MC-58213");

  const [forSender] = (
    await service.getAll({ page: 1, limit: 20 }, principal())
  ).items;
  assert.equal(forSender.hasNewMessage, false);
  assert.deepEqual(forSender.allowedActions, ["COMMENT"]);
});

void test("lọc trạng thái: người gửi theo trạng thái hiển thị, BGH theo trạng thái thật", async () => {
  const seen: unknown[] = [];
  const service = createFeedbackService(
    {
      ...createFeedbackRepository(),
      list: (
        _db: unknown,
        _scope: unknown,
        _query: unknown,
        statuses?: unknown,
      ) => {
        seen.push(statuses);
        return Promise.resolve([]);
      },
    } as never,
    () => Promise.resolve({} as never),
    () => NOW,
  );
  const list = (status: string | undefined, actor: AuthPrincipal) =>
    service.getAll(
      { page: 1, limit: 20, ...(status ? { status: status as never } : {}) },
      actor,
    );
  await list("IN_PROGRESS", principal());
  await list("RESOLVED", principal({ role: "PARENTS_COMMITTEE" }));
  await list(undefined, principal());
  await list("IN_PROGRESS", board());
  await list("NEW", board());
  assert.deepEqual(seen, [
    ["NEW", "IN_PROGRESS", "REOPENED"],
    ["RESOLVED"],
    undefined,
    ["IN_PROGRESS"],
    ["NEW"],
  ]);
  for (const status of ["NEW", "REOPENED"])
    await assert.rejects(list(status, principal()), { statusCode: 400 });
  assert.equal(seen.length, 5);
});

void test("RESOLVED: người gửi có 48h để Hài lòng / Yêu cầu xử lý lại", async () => {
  const resolvedAt = new Date(NOW.getTime() - 47 * 3600 * 1000);
  const make = (lastResolvedAt: Date) =>
    createFeedbackService(
      {
        ...createFeedbackRepository(),
        findOne: () =>
          Promise.resolve(
            row({
              status: "RESOLVED",
              lastResolvedAt,
              resolvedCount: 1,
              attachments: [],
              comments: [],
            }),
          ),
      } as never,
      () => Promise.resolve({} as never),
      () => NOW,
    );
  const open = await make(resolvedAt).getOne("c1", principal());
  assert.equal(open.displayStatus, "RESOLVED");
  assert.deepEqual(open.allowedActions, ["SATISFY", "REOPEN"]);
  assert.equal(
    open.feedbackDeadlineAt,
    new Date(resolvedAt.getTime() + 48 * 3600 * 1000).toISOString(),
  );
  assert.deepEqual(open.comments, []);
  const expired = await make(new Date(NOW.getTime() - 48 * 3600 * 1000)).getOne(
    "c1",
    principal(),
  );
  assert.deepEqual(expired.allowedActions, []);
  const handlerView = await make(resolvedAt).getOne("c1", board());
  assert.deepEqual(handlerView.allowedActions, []);
});

// ---------------------------------------------------------------------------
// Unit test cho POST /api/meal-complaints (tạo khiếu nại bữa ăn) theo ma trận UTCID.
// Precondition chung: GVCN lớp 5A đủ quyền `meal_complaint.submit`, trường ACTIVE,
// hôm nay (NOW) lớp có suất trưa đã giao (DISTRIBUTED) và suất chiều đã chốt (FINALIZED).
// Mỗi UTC gửi một request HTTP thật qua `createFeedbackRouter` (auth giả gắn principal,
// middleware quyền, multer `files`, controller, validation, service) + `globalErrorHandler`;
// lỗi được quan sát là response HTTP. Repository, DB và lưu trữ tệp đều là bản giả.
// ---------------------------------------------------------------------------
const LUNCH_ID = "10000000-0000-4000-8000-000000000021";
const AFTERNOON_ID = "10000000-0000-4000-8000-000000000022";
const EXTRA_MEAL_ID = "10000000-0000-4000-8000-000000000023";
const CREATED_ID = "10000000-0000-4000-8000-000000000030";
const COMPLAINTS_PATH = "/api/meal-complaints";

function identityOf(actor: AuthPrincipal) {
  return {
    id: actor.id,
    username: actor.username,
    fullName: actor.fullName,
    status: "ACTIVE",
    roleId: actor.roleId,
    schoolId: actor.schoolId,
    supplierId: actor.supplierId,
    communeFoodSafetyUnitId: actor.communeFoodSafetyUnitId,
    Role: {
      code: actor.role,
      type: actor.orgType,
      rolePermissions: actor.permissions.map((code) => ({
        permission: { code, isActive: true },
      })),
    },
    permissionDenials: [],
  };
}

interface UploadFile {
  name: string;
  type: string;
  content: Buffer;
}
interface ApiBody {
  success: boolean;
  statusCode: number;
  message: string;
  data?: {
    code: string;
    title: string;
    description: string;
    complaintType: string;
    status: string;
    meal: { className: string; mealType: string; allocationStatus: string };
    attachments: { fileName: string; mimeType: string; sizeBytes: number }[];
  };
  error?: { fields: { field: string; message: string }[] };
}

const pngFile = (name = "anh-bua-an.png"): UploadFile => ({
  name,
  type: "image/png",
  content: Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.from("png-body"),
  ]),
});
const pdfFile = (name = "bien-ban.pdf"): UploadFile => ({
  name,
  type: "application/pdf",
  content: Buffer.from("%PDF-1.4 bien ban"),
});

function createFixture(
  options: {
    actor?: AuthPrincipal;
    lunchStatus?: string;
    classes?: unknown[];
    schoolStatus?: string;
    extraMeal?: { code: string; name: string; sortOrder: number };
  } = {},
) {
  const actor = options.actor ?? principal();
  const created: Record<string, unknown>[] = [];
  const history: string[] = [];
  const uploads: string[] = [];
  const attachments: {
    complaintId: string;
    files: {
      publicId: string;
      mimeType: string;
      sizeBytes: number;
      fileName: string;
    }[];
  }[] = [];
  const emails: {
    complaintId: string;
    event: string;
    recipientEmail: string;
  }[] = [];
  const classes = options.classes ?? [
    {
      id: "k1",
      name: "5A",
      School: {
        schoolMeals: [
          { code: "LUNCH", name: "Bữa trưa", sortOrder: 10 },
          { code: "AFTERNOON", name: "Bữa xế", sortOrder: 30 },
          ...(options.extraMeal ? [options.extraMeal] : []),
        ],
      },
      dailyMealPortions: [
        {
          id: LUNCH_ID,
          mealType: "LUNCH",
          schoolMeal: { code: "LUNCH" },
          MealAllocation: { status: options.lunchStatus ?? "DISTRIBUTED" },
        },
        {
          id: AFTERNOON_ID,
          mealType: "AFTERNOON",
          schoolMeal: { code: "AFTERNOON" },
          MealAllocation: { status: "FINALIZED" },
        },
        ...(options.extraMeal
          ? [
              {
                id: EXTRA_MEAL_ID,
                mealType: "LUNCH",
                schoolMeal: { code: options.extraMeal.code },
                MealAllocation: { status: "DISTRIBUTED" },
              },
            ]
          : []),
      ],
    },
  ];
  const db = {
    $transaction: <T>(op: (tx: Prisma.TransactionClient) => Promise<T>) =>
      op({
        $queryRaw: () => Promise.resolve([]),
        school: {
          findUnique: () =>
            Promise.resolve({ status: options.schoolStatus ?? "ACTIVE" }),
        },
        user: { findUnique: () => Promise.resolve(identityOf(actor)) },
      } as unknown as Prisma.TransactionClient),
  } as unknown as PrismaClient;
  const repository = {
    ...createFeedbackRepository(),
    findMealOptions: () => Promise.resolve(classes),
    create: (_tx: unknown, data: Record<string, unknown>) => {
      created.push(data);
      return Promise.resolve({ id: CREATED_ID });
    },
    findOne: () => {
      const data = created[0] ?? {};
      const mealType =
        data.dailyMealPortionId === AFTERNOON_ID ? "AFTERNOON" : "LUNCH";
      return Promise.resolve(
        row({
          id: CREATED_ID,
          code: data.code,
          title: data.title,
          description: data.description,
          status: "NEW",
          senderUserId: actor.id,
          senderRoleCode: actor.role,
          submittedAt: NOW,
          updatedAt: NOW,
          mealComplaint: {
            schoolId: actor.schoolId,
            complaintType: data.complaintType,
            authorityEscalation: null,
            DailyMealPortion: {
              id: data.dailyMealPortionId,
              mealDate: new Date("2026-11-20T00:00:00Z"),
              mealType,
              schoolMeal:
                data.dailyMealPortionId === EXTRA_MEAL_ID
                  ? { code: options.extraMeal?.code }
                  : { code: mealType },
              Class: { id: "k1", name: "5A", academicYear: "2026-2027" },
              MealAllocation: {
                id: "a1",
                status: mealType === "LUNCH" ? "DISTRIBUTED" : "FINALIZED",
              },
            },
          },
          attachments: attachments
            .flatMap((item) => item.files)
            .map((file, index) => ({
              id: `att-${index + 1}`,
              storagePublicId: file.publicId,
              mimeType: file.mimeType,
              sizeBytes: file.sizeBytes,
              originalFilename: file.fileName,
              uploaderSide: "REQUESTER",
              createdAt: NOW,
            })),
          comments: [],
        }),
      );
    },
  } as unknown as FeedbackRepository;
  const tickets = {
    allocateCode: () => Promise.resolve("FP-MC-58213"),
    addAttachments: (
      _tx: unknown,
      input: (typeof attachments)[number] & { side: string },
    ) => {
      attachments.push(input);
      return Promise.resolve();
    },
    recordCreated: (_tx: unknown, id: string) => {
      history.push(id);
      return Promise.resolve();
    },
    findEmailRecipient: () =>
      Promise.resolve({
        kind: "MEAL",
        code: "FP-MC-58213",
        title: "Suất ăn có mùi lạ",
        description: "Suất ăn có mùi bất thường.",
        senderUser: {
          email: "gvcn@example.test",
          fullName: actor.fullName,
          status: "ACTIVE",
        },
        comments: [],
      }),
    queueEmail: (
      _tx: unknown,
      input: { complaintId: string; event: string; recipientEmail: string },
    ) => {
      emails.push(input);
      return Promise.resolve();
    },
  } as unknown as ComplaintTicketRepository;
  // Lưu trữ giả: không gọi Cloudinary, chỉ ghi lại publicId đã "upload".
  const storage = {
    upload: (_file: unknown, publicId: string) => {
      uploads.push(publicId);
      return Promise.resolve();
    },
    remove: () => Promise.resolve(),
    url: (publicId: string) => `https://example.test/${publicId}`,
  } as unknown as EvidenceStorage;
  const service = createFeedbackService(
    repository,
    () => Promise.resolve(db),
    () => NOW,
    tickets,
    storage,
  );
  return {
    actor,
    service,
    created,
    history,
    emails,
    uploads,
    attachments,
    /** Gửi `POST /api/meal-complaints` như client: JSON, hoặc multipart khi có tệp. */
    async post(
      context: TestContext,
      body: Record<string, string>,
      files: UploadFile[] = [],
      who: AuthPrincipal = actor,
    ) {
      context.mock.method(console, "error", () => undefined);
      const authHandler: RequestHandler = (req, _res, next) => {
        req.auth = who;
        next();
      };
      const app = express();
      app.use(express.json());
      app.use(COMPLAINTS_PATH, createFeedbackRouter(service, authHandler));
      app.use(globalErrorHandler);
      const http = await startHttp(app);
      try {
        let init: RequestInit;
        if (files.length) {
          const form = new FormData();
          for (const [key, value] of Object.entries(body))
            form.append(key, value);
          for (const file of files)
            form.append(
              "files",
              new Blob([new Uint8Array(file.content)], { type: file.type }),
              file.name,
            );
          init = { method: "POST", body: form };
        } else
          init = {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          };
        const response = await http.request(COMPLAINTS_PATH, init);
        return { status: response.status, body: response.body as ApiBody };
      } finally {
        await http.close();
      }
    },
  };
}
const complaintBody = (extra: Record<string, string> = {}) => ({
  dailyMealPortionId: LUNCH_ID,
  complaintType: "MEAL_QUALITY",
  title: "Suất ăn có mùi lạ",
  description: "Suất ăn có mùi bất thường.",
  ...extra,
});
const CREATED_MESSAGE = "Gửi khiếu nại thành công";
const validationResponse = (field: string, message: string) => ({
  success: false,
  statusCode: 400,
  message: "Thông tin chưa đúng. Kiểm tra lại.",
  error: { fields: [{ field, message }] },
});
const businessResponse = (statusCode: number, message: string) => ({
  success: false,
  statusCode,
  message,
});

void test("TC19-28 lựa chọn và khiếu nại theo mã bữa của suất nguồn", async (context) => {
  const fixture = createFixture({
    extraMeal: { code: "MEAL_3", name: "Bữa sáng", sortOrder: 20 },
  });
  const [klass] = (await fixture.service.mealOptions(fixture.actor)).classes;
  assert.deepEqual(
    klass.meals.map(({ mealType, mealName }) => [mealType, mealName]),
    [
      ["LUNCH", "Bữa trưa"],
      ["MEAL_3", "Bữa sáng"],
      ["AFTERNOON", "Bữa xế"],
    ],
  );
  assert.equal(klass.lunch?.dailyMealPortionId, LUNCH_ID);
  assert.equal(klass.afternoon?.dailyMealPortionId, AFTERNOON_ID);
  assert.equal(klass.meals[1].dailyMealPortionId, EXTRA_MEAL_ID);
  const response = await fixture.post(
    context,
    complaintBody({ dailyMealPortionId: EXTRA_MEAL_ID }),
  );
  assert.equal(response.status, 201);
  assert.equal(fixture.created[0]?.dailyMealPortionId, EXTRA_MEAL_ID);
  assert.equal(response.body.data?.meal.mealType, "MEAL_3");
});

void test("UTCID01 [N] create: GVCN gửi MEAL_QUALITY cho suất trưa đã giao → 201, tạo khiếu nại FP-MC, ghi lịch sử, gửi email", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(context, complaintBody());
  assert.equal(response.status, 201);
  assert.equal(response.body.success, true);
  assert.equal(response.body.statusCode, 201);
  assert.equal(response.body.message, CREATED_MESSAGE);
  const data = response.body.data;
  assert.equal(data?.code, "FP-MC-58213");
  assert.equal(data?.complaintType, "MEAL_QUALITY");
  assert.equal(data?.status, "NEW");
  assert.equal(data?.meal.className, "5A");
  assert.equal(data?.meal.mealType, "LUNCH");
  assert.deepEqual(data?.attachments, []);
  assert.deepEqual(fixture.created[0], {
    code: "FP-MC-58213",
    title: "Suất ăn có mùi lạ",
    description: "Suất ăn có mùi bất thường.",
    senderUserId: fixture.actor.id,
    senderRoleCode: "HOMEROOM_TEACHER",
    schoolId: fixture.actor.schoolId,
    dailyMealPortionId: LUNCH_ID,
    complaintType: "MEAL_QUALITY",
  });
  assert.deepEqual(fixture.history, [CREATED_ID]);
  assert.equal(fixture.emails.length, 1);
  assert.equal(fixture.emails[0]?.event, "CREATED");
  assert.equal(fixture.uploads.length, 0);
});

void test("UTCID02 [N] create: Ban đại diện phụ huynh gửi FOOD_HYGIENE → 201", async (context) => {
  const fixture = createFixture({
    actor: principal({ role: "PARENTS_COMMITTEE" }),
  });
  const response = await fixture.post(
    context,
    complaintBody({ complaintType: "FOOD_HYGIENE" }),
  );
  assert.equal(response.status, 201);
  assert.equal(response.body.success, true);
  assert.equal(response.body.message, CREATED_MESSAGE);
  assert.equal(response.body.data?.complaintType, "FOOD_HYGIENE");
  assert.equal(response.body.data?.status, "NEW");
  assert.equal(fixture.created[0]?.senderRoleCode, "PARENTS_COMMITTEE");
});

void test("UTCID03 [N] create: loại OTHER cho suất chiều đã chốt (FINALIZED) → 201", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({ dailyMealPortionId: AFTERNOON_ID, complaintType: "OTHER" }),
  );
  assert.equal(response.status, 201);
  assert.equal(response.body.message, CREATED_MESSAGE);
  assert.equal(response.body.data?.complaintType, "OTHER");
  assert.equal(response.body.data?.meal.mealType, "AFTERNOON");
  assert.equal(response.body.data?.meal.allocationStatus, "FINALIZED");
});

void test("UTCID04 [B] create: tiêu đề đúng 5 ký tự → 201", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({ title: "Cơm s" }),
  );
  assert.equal(response.status, 201);
  assert.equal(response.body.message, CREATED_MESSAGE);
  assert.equal(response.body.data?.title, "Cơm s");
});

void test("UTCID05 [B] create: tiêu đề 4 ký tự → 400 'Tiêu đề tối thiểu 5 ký tự'", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({ title: "Cơmm" }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(
    response.body,
    validationResponse("title", "Tiêu đề tối thiểu 5 ký tự"),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID06 [B] create: tiêu đề đúng 255 ký tự → 201", async (context) => {
  const fixture = createFixture();
  const title = "ạ".repeat(255);
  const response = await fixture.post(context, complaintBody({ title }));
  assert.equal(response.status, 201);
  assert.equal(response.body.message, CREATED_MESSAGE);
  assert.equal(response.body.data?.title, title);
});

void test("UTCID07 [B] create: tiêu đề 256 ký tự → 400 'Tiêu đề chỉ nhận tối đa 255 ký tự'", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({ title: "ạ".repeat(256) }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(
    response.body,
    validationResponse("title", "Tiêu đề chỉ nhận tối đa 255 ký tự"),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID08 [B] create: nội dung đúng 10 ký tự → 201", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({ description: "Cơm bị sốn" }),
  );
  assert.equal(response.status, 201);
  assert.equal(response.body.message, CREATED_MESSAGE);
  assert.equal(response.body.data?.description, "Cơm bị sốn");
});

void test("UTCID09 [B] create: nội dung 9 ký tự → 400 'Nội dung tối thiểu 10 ký tự'", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({ description: "Cơm bị số" }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(
    response.body,
    validationResponse("description", "Nội dung tối thiểu 10 ký tự"),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID10 [A] create: loại HEALTH_ISSUE → 400, vấn đề sức khỏe gửi qua báo cáo sự cố", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({ complaintType: "HEALTH_ISSUE" }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(
    response.body,
    validationResponse(
      "complaintType",
      "Loại khiếu nại không hợp lệ; vấn đề sức khỏe gửi qua báo cáo sự cố",
    ),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID11 [A] create: dailyMealPortionId không phải UUID → 400 'Mục đã chọn không hợp lệ.'", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({ dailyMealPortionId: "abc" }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(
    response.body,
    validationResponse("dailyMealPortionId", "Mục đã chọn không hợp lệ."),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID12 [A] create: Ban giám hiệu được cấp quyền meal_complaint.submit vẫn không được gửi khiếu nại → 403 theo vai trò", async (context) => {
  // Có quyền nên qua được middleware; service chặn theo vai trò người gửi.
  const fixture = createFixture({
    actor: board({
      permissions: [
        "meal_complaint.view",
        "meal_complaint.respond",
        "meal_complaint.submit",
      ],
    }),
  });
  const response = await fixture.post(context, complaintBody());
  assert.equal(response.status, 403);
  assert.deepEqual(
    response.body,
    businessResponse(403, "Vai trò không được phép gửi khiếu nại"),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID13 [A] create: GVCN thiếu quyền meal_complaint.submit → 403", async (context) => {
  const fixture = createFixture({
    actor: principal({ permissions: ["meal_complaint.view"] }),
  });
  const response = await fixture.post(context, complaintBody());
  assert.equal(response.status, 403);
  assert.deepEqual(
    response.body,
    businessResponse(403, "Bạn không có quyền thực hiện thao tác này"),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID14 [A] create: suất ăn không thuộc lớp/hôm nay → 404", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({
      dailyMealPortionId: "10000000-0000-4000-8000-000000000099",
    }),
  );
  assert.equal(response.status, 404);
  assert.deepEqual(
    response.body,
    businessResponse(404, "Suất ăn không thuộc phạm vi được gửi hôm nay"),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID15 [A] create: bữa ăn chưa xác nhận giao (ALLOCATED) → 409", async (context) => {
  const fixture = createFixture({ lunchStatus: "ALLOCATED" });
  const response = await fixture.post(context, complaintBody());
  assert.equal(response.status, 409);
  assert.deepEqual(
    response.body,
    businessResponse(409, "Bữa ăn chưa được xác nhận giao"),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID16 [A] create: GVCN chưa được phân công chủ nhiệm → 404", async (context) => {
  const fixture = createFixture({ classes: [] });
  const response = await fixture.post(context, complaintBody());
  assert.equal(response.status, 404);
  assert.deepEqual(
    response.body,
    businessResponse(
      404,
      "Chưa có phân công chủ nhiệm trong niên khóa hiện tại",
    ),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID17 [A] create: trường không còn hoạt động → 409", async (context) => {
  const fixture = createFixture({ schoolStatus: "INACTIVE" });
  const response = await fixture.post(context, complaintBody());
  assert.equal(response.status, 409);
  assert.deepEqual(
    response.body,
    businessResponse(409, "Trường không còn hoạt động"),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID18 [B] create: nội dung đúng 2000 ký tự → 201", async (context) => {
  const fixture = createFixture();
  const description = "ạ".repeat(2000);
  const response = await fixture.post(context, complaintBody({ description }));
  assert.equal(response.status, 201);
  assert.equal(response.body.message, CREATED_MESSAGE);
  assert.equal(response.body.data?.description, description);
  assert.equal(fixture.created.length, 1);
});

void test("UTCID19 [B] create: nội dung 2001 ký tự → 400 theo field description", async (context) => {
  const fixture = createFixture();
  const response = await fixture.post(
    context,
    complaintBody({ description: "ạ".repeat(2001) }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(
    response.body,
    validationResponse("description", "Giá trị không hợp lệ"),
  );
  assert.equal(fixture.created.length, 0);
});

void test("UTCID20 [N] create: kèm 1 tệp PNG hợp lệ (multipart) → 201, tệp được lưu vào khiếu nại", async (context) => {
  const fixture = createFixture();
  const file = pngFile();
  const response = await fixture.post(context, complaintBody(), [file]);
  assert.equal(response.status, 201);
  assert.equal(response.body.message, CREATED_MESSAGE);
  assert.equal(response.body.data?.code, "FP-MC-58213");
  assert.deepEqual(
    response.body.data?.attachments.map(
      ({ fileName, mimeType, sizeBytes }) => ({
        fileName,
        mimeType,
        sizeBytes,
      }),
    ),
    [
      {
        fileName: "anh-bua-an.png",
        mimeType: "image/png",
        sizeBytes: file.content.length,
      },
    ],
  );
  assert.equal(fixture.uploads.length, 1);
  assert.match(
    fixture.uploads[0] ?? "",
    new RegExp(`^foodprint/complaints/${fixture.actor.id}/[0-9a-f-]+\\.png$`),
  );
  assert.equal(fixture.attachments.length, 1);
  assert.equal(fixture.attachments[0]?.complaintId, CREATED_ID);
  assert.equal(fixture.attachments[0]?.files[0]?.publicId, fixture.uploads[0]);
});

void test("UTCID21 [B] create: kèm đúng 5 tệp (tối đa) → 201", async (context) => {
  const fixture = createFixture();
  const files = [
    pngFile("anh-1.png"),
    pngFile("anh-2.png"),
    pngFile("anh-3.png"),
    pdfFile("bien-ban-1.pdf"),
    pdfFile("bien-ban-2.pdf"),
  ];
  const response = await fixture.post(context, complaintBody(), files);
  assert.equal(response.status, 201);
  assert.equal(response.body.message, CREATED_MESSAGE);
  assert.deepEqual(
    response.body.data?.attachments.map((item) => item.fileName),
    files.map((file) => file.name),
  );
  assert.equal(fixture.uploads.length, 5);
  assert.equal(fixture.attachments[0]?.files.length, 5);
});

void test("UTCID22 [B] create: kèm 6 tệp → 400 'Chỉ được đính kèm tối đa 5 tệp'", async (context) => {
  const fixture = createFixture();
  const files = Array.from({ length: 6 }, (_, index) =>
    pngFile(`anh-${index + 1}.png`),
  );
  const response = await fixture.post(context, complaintBody(), files);
  assert.equal(response.status, 400);
  assert.deepEqual(
    response.body,
    validationResponse("files", "Chỉ được đính kèm tối đa 5 tệp"),
  );
  assert.equal(fixture.uploads.length, 0);
  assert.equal(fixture.created.length, 0);
});
