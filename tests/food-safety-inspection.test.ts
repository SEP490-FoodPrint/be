import assert from "node:assert/strict";
import test from "node:test";
import {
  INITIAL_PERMISSIONS,
  INITIAL_ROLE_PERMISSIONS,
} from "../src/constants/permission-catalog";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import { allowedIncidentActions } from "../src/modules/food-safety-incident/food-safety-incident.service";
import type { FoodSafetyInspectionRepository } from "../src/modules/food-safety-inspection/food-safety-inspection.repository";
import {
  createFoodSafetyInspectionService,
  snapshotSupplierIds,
} from "../src/modules/food-safety-inspection/food-safety-inspection.service";
import {
  validateCloseFoodSafetyIncident,
  validatePlanFoodSafetyInspection,
  validateRecordFoodSafetyInspectionResult,
} from "../src/modules/food-safety-inspection/food-safety-inspection.validation";
import type { AuthPrincipal } from "../src/types/auth";
import type { EvidenceStorage } from "../src/utils/evidence-files";
import { HttpError } from "../src/utils/http-error";
import {
  parseInspectionTeam,
  serializeInspectionTeam,
} from "../src/utils/inspection-team";
import { RequestValidationError } from "../src/utils/request-validation";

const NOW = new Date("2026-11-22T03:00:00.000Z");
const unitId = "50000000-0000-4000-8000-000000000001";
const incidentId = "50000000-0000-4000-8000-000000000002";
const inspectionId = "50000000-0000-4000-8000-000000000003";
const supplierA = "50000000-0000-4000-8000-000000000004";
const supplierB = "50000000-0000-4000-8000-000000000005";
const schoolId = "50000000-0000-4000-8000-000000000006";

const officer: AuthPrincipal = {
  id: "50000000-0000-4000-8000-000000000010",
  username: "officer",
  fullName: "Cán bộ ATTP",
  roleId: "50000000-0000-4000-8000-000000000011",
  role: "COMMUNE_FOOD_SAFETY_OFFICER",
  orgType: "AUTHORITY",
  schoolId: null,
  supplierId: null,
  communeFoodSafetyUnitId: unitId,
  permissions: ["food_safety_incident.view", "food_safety_inspection.manage"],
};
const board: AuthPrincipal = {
  ...officer,
  id: "50000000-0000-4000-8000-000000000020",
  role: "SCHOOL_MANAGEMENT_BOARD",
  orgType: "SCHOOL",
  schoolId,
  communeFoodSafetyUnitId: null,
  permissions: [
    "food_safety_incident.forward",
    "food_safety_incident.manage",
    "food_safety_inspection.manage",
  ],
};

const status = (code: number) => (error: unknown) =>
  error instanceof HttpError && error.statusCode === code;
const invalid = (field: string) => (error: unknown) =>
  error instanceof RequestValidationError &&
  error.fields.some((item) => item.field === field);

function identityOf(principal: AuthPrincipal) {
  return {
    id: principal.id,
    username: principal.username,
    fullName: principal.fullName,
    status: "ACTIVE",
    roleId: principal.roleId,
    schoolId: principal.schoolId,
    supplierId: principal.supplierId,
    communeFoodSafetyUnitId: principal.communeFoodSafetyUnitId,
    Role: {
      code: principal.role,
      type: principal.orgType,
      rolePermissions: principal.permissions.map((code) => ({
        permission: { code, isActive: true },
      })),
    },
    permissionDenials: [],
  };
}

function fakeClient(actor: AuthPrincipal) {
  return {
    $transaction<T>(
      op: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> {
      return op({
        $queryRaw: () => Promise.resolve([]),
        user: { findUnique: () => Promise.resolve(identityOf(actor)) },
      } as unknown as Prisma.TransactionClient);
    },
  } as unknown as PrismaClient;
}

const inspectionRow = (state: "PLANNED" | "COMPLETED") => ({
  id: inspectionId,
  incidentId,
  status: state,
  teamDescription: JSON.stringify([
    { fullName: "Nguyễn Văn An", jobTitle: "Trưởng đoàn" },
  ]),
  scheduledAt: NOW,
  resultSummary: state === "COMPLETED" ? "Phát hiện thịt quá hạn" : null,
  overallConclusion: state === "COMPLETED" ? "SUPPLIER_AT_FAULT" : null,
  completedAt: state === "COMPLETED" ? NOW : null,
  createdAt: NOW,
  findings: [],
  attachments: [] as {
    id: string;
    stage: "INSPECTION_RESULT";
    storagePublicId: string;
    mimeType: string;
    sizeBytes: number;
    originalFilename: string;
    createdAt: Date;
  }[],
});

function setup(
  actor: AuthPrincipal,
  options: {
    incident?: { status: string; source?: string } | null;
    inspection?: { status: string } | null;
    counts?: { planned: number; completed: number };
    payloads?: unknown[];
    changed?: number;
    storage?: EvidenceStorage;
    assessmentError?: Error;
  } = {},
) {
  const calls: string[] = [];
  const saved: Record<string, unknown>[] = [];
  const moves: string[] = [];
  const resolvedAts: (Date | undefined)[] = [];
  const histories: Record<string, unknown>[] = [];
  const results: Record<string, unknown>[] = [];
  const attachments: unknown[] = [];
  const created: { teamDescription: string; scheduledAt: Date }[] = [];
  const teams: { teamDescription: string; at: Date }[] = [];
  const incident =
    options.incident === undefined
      ? { status: "AUTHORITY_ACKNOWLEDGED" }
      : options.incident;
  const repository = {
    connect: () => Promise.resolve(fakeClient(actor)),
    lockIncident: () => {
      calls.push("lock");
      return Promise.resolve();
    },
    findOfficerTarget: (_db: unknown, _id: string, unit: string) =>
      Promise.resolve(
        incident && unit === unitId
          ? {
              id: incidentId,
              schoolId,
              status: incident.status,
              source: incident.source ?? "PARENT_REPORT",
            }
          : null,
      ),
    countInspections: () =>
      Promise.resolve(options.counts ?? { planned: 0, completed: 1 }),
    createInspection: (
      _tx: unknown,
      data: { teamDescription: string; scheduledAt: Date },
    ) => {
      calls.push("create");
      created.push(data);
      return Promise.resolve({
        ...inspectionRow("PLANNED"),
        teamDescription: data.teamDescription,
        scheduledAt: data.scheduledAt,
      });
    },
    findInspection: () =>
      Promise.resolve(
        options.inspection === undefined
          ? { id: inspectionId, status: "PLANNED" }
          : options.inspection,
      ),
    updateTeam: (
      _tx: unknown,
      _id: string,
      data: { teamDescription: string; at: Date },
    ) => {
      calls.push("team");
      teams.push(data);
      return Promise.resolve(options.changed ?? 1);
    },
    recordResult: (
      _tx: unknown,
      _id: string,
      data: Record<string, unknown>,
    ) => {
      calls.push("result");
      results.push(data);
      return Promise.resolve(options.changed ?? 1);
    },
    addResultAttachments: (_tx: unknown, data: { files: unknown[] }) => {
      if (!data.files.length) return Promise.resolve();
      calls.push("attachments");
      attachments.push(data);
      return Promise.resolve();
    },
    readInspection: () =>
      Promise.resolve(
        teams.length
          ? {
              ...inspectionRow("PLANNED"),
              teamDescription: teams[teams.length - 1].teamDescription,
            }
          : inspectionRow("COMPLETED"),
      ),
    moveIncident: (
      _tx: unknown,
      _id: string,
      from: string,
      to: string,
      resolvedAt?: Date,
    ) => {
      moves.push(`${from}->${to}`);
      resolvedAts.push(resolvedAt);
      return Promise.resolve(1);
    },
    recordHistory: (_tx: unknown, data: Record<string, unknown>) => {
      histories.push(data);
      return Promise.resolve();
    },
    snapshotPayloads: () =>
      Promise.resolve(
        options.payloads ?? [{ suppliers: [{ id: supplierA, name: "A" }] }],
      ),
    suppliersByIds: (_db: unknown, ids: string[]) =>
      Promise.resolve(ids.map((id) => ({ id, name: id }))),
    schoolSuppliers: () => Promise.resolve([{ id: supplierB, name: "B" }]),
  };
  // Bộ ghi xác nhận mẫu lưu (specs/incident-sample-assessment) được test riêng.
  const assessments = {
    saveWithinTransaction: (_tx: unknown, input: Record<string, unknown>) => {
      calls.push("assessments");
      saved.push(input);
      return options.assessmentError
        ? Promise.reject(options.assessmentError)
        : Promise.resolve({ scope: {}, assessments: {} });
    },
  } as unknown as Parameters<typeof createFoodSafetyInspectionService>[4];
  const service = createFoodSafetyInspectionService(
    repository as unknown as FoodSafetyInspectionRepository,
    () => Promise.resolve(fakeClient(actor)),
    () => NOW,
    options.storage,
    assessments,
  );
  return {
    service,
    calls,
    moves,
    resolvedAts,
    histories,
    saved,
    results,
    attachments,
    created,
    teams,
  };
}

const plan = {
  members: [
    { fullName: "Nguyễn Văn An", jobTitle: "Trưởng đoàn" },
    { fullName: "Trần Thị Bình", jobTitle: "Cán bộ Trạm Y tế" },
  ],
};
const reportFile = {
  buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  size: 8,
  mimeType: "image/png",
  originalName: "bien-ban.png",
};
/** Body service đã qua validation; service test không upload nên `files` rỗng. */
const cookingBatchId = "50000000-0000-4000-8000-000000000030";
const dishId = "50000000-0000-4000-8000-000000000031";
const lotId = "50000000-0000-4000-8000-000000000032";
const schoolMealId = "50000000-0000-4000-8000-000000000033";
const result = {
  resultSummary: "Phát hiện thịt quá hạn sử dụng",
  sampleAssessments: [
    {
      cookingBatchId,
      dishId,
      status: "HAS_ISSUE" as const,
      ingredientLotIds: [lotId],
      description: "Mẫu thịt có mùi lạ, đã quá hạn",
    },
  ],
  mealAssessments: [] as {
    mealDate: string;
    schoolMealId: string;
    kitchenFaultDescription: string;
  }[],
  files: [],
};

void test("validation: plan (team members), result (required files, sample assessments, legacy fields rejected), close", () => {
  assert.deepEqual(
    validatePlanFoodSafetyInspection({
      members: [{ fullName: " Nguyễn Văn An ", jobTitle: " Trưởng đoàn " }],
    }),
    { members: [{ fullName: "Nguyễn Văn An", jobTitle: "Trưởng đoàn" }] },
  );
  const member = { fullName: "Nguyễn Văn An", jobTitle: "Trưởng đoàn" };
  for (const members of [
    [],
    undefined,
    "Nguyễn Văn An",
    Array(21).fill(member),
  ])
    assert.throws(
      () => validatePlanFoodSafetyInspection({ members }),
      invalid("members"),
    );
  assert.throws(
    () =>
      validatePlanFoodSafetyInspection({
        members: [member, { fullName: "  ", jobTitle: "Thành viên" }],
      }),
    invalid("members.1.fullName"),
  );
  assert.throws(
    () =>
      validatePlanFoodSafetyInspection({
        members: [{ fullName: "Trần Thị Bình", jobTitle: "x".repeat(151) }],
      }),
    invalid("members.0.jobTitle"),
  );
  assert.throws(
    () => validatePlanFoodSafetyInspection({ members: [{ fullName: "Bình" }] }),
    invalid("members.0.jobTitle"),
  );
  // Body cũ (mô tả tự do + thời điểm kiểm tra) không còn được nhận.
  for (const legacy of [
    { teamDescription: "Đoàn kiểm tra" },
    { scheduledAt: "2026-11-23T08:00:00+07:00" },
  ])
    assert.throws(
      () => validatePlanFoodSafetyInspection({ members: [member], ...legacy }),
      invalid(Object.keys(legacy)[0]),
    );
  const body = { ...result, files: [reportFile] };
  assert.deepEqual(validateRecordFoodSafetyInspectionResult(body), body);
  // multipart: xác nhận mẫu lưu và lỗi bếp là chuỗi JSON mảng; bỏ trống/chuỗi rỗng = [].
  const kitchen = {
    mealDate: "2026-11-20",
    schoolMealId,
    kitchenFaultDescription: "Thức ăn để nguội quá 4 giờ",
  };
  const parsed = validateRecordFoodSafetyInspectionResult({
    ...body,
    sampleAssessments: JSON.stringify(result.sampleAssessments),
    mealAssessments: JSON.stringify([kitchen]),
  });
  assert.deepEqual(parsed.sampleAssessments, result.sampleAssessments);
  assert.deepEqual(parsed.mealAssessments, [kitchen]);
  for (const value of [undefined, "", "[]"]) {
    const empty = validateRecordFoodSafetyInspectionResult({
      ...body,
      sampleAssessments: value,
      mealAssessments: value,
    });
    assert.deepEqual(empty.sampleAssessments, []);
    assert.deepEqual(empty.mealAssessments, []);
  }
  // File kết quả bắt buộc 1–5.
  assert.throws(
    () => validateRecordFoodSafetyInspectionResult({ ...body, files: [] }),
    invalid("files"),
  );
  assert.throws(
    () =>
      validateRecordFoodSafetyInspectionResult({
        ...body,
        files: Array.from({ length: 6 }, () => reportFile),
      }),
    invalid("files"),
  );
  assert.throws(
    () =>
      validateRecordFoodSafetyInspectionResult({
        ...body,
        sampleAssessments: "{sai",
      }),
    invalid("sampleAssessments"),
  );
  assert.throws(
    () =>
      validateRecordFoodSafetyInspectionResult({
        ...body,
        sampleAssessments: JSON.stringify([
          { cookingBatchId, dishId, status: "HAS_ISSUE" },
        ]),
      }),
    invalid("sampleAssessments.0.ingredientLotIds"),
  );
  // NCC vi phạm và nguyên nhân chọn tay không còn được nhận (specs/incident-sample-assessment).
  for (const legacy of [
    { atFaultSupplierIds: JSON.stringify([supplierA]) },
    {
      culprits: JSON.stringify([{ nodeType: "SUPPLIER", targetId: supplierB }]),
    },
  ])
    assert.throws(
      () => validateRecordFoodSafetyInspectionResult({ ...body, ...legacy }),
      invalid(Object.keys(legacy)[0]),
    );
  // Body cũ (kết luận chung, bảng đánh giá NCC) không còn được nhận.
  assert.throws(
    () =>
      validateRecordFoodSafetyInspectionResult({
        ...body,
        overallConclusion: "SUPPLIER_AT_FAULT",
      }),
    invalid("overallConclusion"),
  );
  assert.throws(
    () =>
      validateRecordFoodSafetyInspectionResult({
        ...body,
        findings: [{ supplierId: supplierA, finding: "AT_FAULT" }],
      }),
    invalid("findings"),
  );
  assert.throws(
    () =>
      validateRecordFoodSafetyInspectionResult({
        ...body,
        resultSummary: "ngắn",
      }),
    invalid("resultSummary"),
  );
  assert.deepEqual(validateCloseFoodSafetyIncident(undefined), {});
  assert.throws(
    () => validateCloseFoodSafetyIncident({ reason: "x" }),
    invalid("reason"),
  );
});

void test("catalog and actions: officer of the recipient unit plans and closes", () => {
  assert.ok(
    INITIAL_PERMISSIONS.some(
      (item) => item.code === "food_safety_inspection.manage",
    ),
  );
  assert.deepEqual(
    INITIAL_ROLE_PERMISSIONS.filter(
      ([, code]) => code === "food_safety_inspection.manage",
    ).map(([role]) => role),
    ["COMMUNE_FOOD_SAFETY_OFFICER"],
  );
  assert.deepEqual(
    allowedIncidentActions(officer, "AUTHORITY_ACKNOWLEDGED", unitId),
    ["PLAN_INSPECTION"],
  );
  assert.deepEqual(
    allowedIncidentActions(officer, "UNDER_INSPECTION", unitId),
    ["RECORD_INSPECTION_RESULT", "UPDATE_INSPECTION_TEAM"],
  );
  assert.deepEqual(
    allowedIncidentActions(officer, "INSPECTION_COMPLETED", unitId),
    ["CLOSE"],
  );
  assert.deepEqual(
    allowedIncidentActions(officer, "SUBMITTED_TO_AUTHORITY", unitId),
    [],
  );
  assert.deepEqual(
    allowedIncidentActions(officer, "INSPECTION_COMPLETED", schoolId),
    [],
  );
  assert.deepEqual(
    allowedIncidentActions(
      { ...officer, permissions: ["food_safety_incident.view"] },
      "INSPECTION_COMPLETED",
      unitId,
    ),
    [],
  );
});

void test("snapshot suppliers: union of payload suppliers, malformed entries ignored", () => {
  assert.deepEqual(
    snapshotSupplierIds([
      { suppliers: [{ id: supplierB }, { id: supplierA }] },
      { suppliers: [{ id: supplierA }, { name: "x" }, null] },
      { suppliers: "bad" },
      null,
    ]),
    [supplierA, supplierB],
  );
});

void test("inspection team: members round-trip as JSON; legacy free text stays teamDescription", () => {
  assert.deepEqual(parseInspectionTeam(serializeInspectionTeam(plan.members)), {
    members: plan.members,
    teamDescription: null,
  });
  for (const legacy of [
    "Đoàn kiểm tra liên ngành phường",
    "[]",
    "123",
    '[{"fullName":"An"}]',
    '{"fullName":"An","jobTitle":"Trưởng đoàn"}',
  ])
    assert.deepEqual(parseInspectionTeam(legacy), {
      members: [],
      teamDescription: legacy,
    });
});

void test("plan: acknowledged incident moves to UNDER_INSPECTION; other states and scopes rejected", async () => {
  const f = setup(officer);
  const planned = await f.service.plan(incidentId, plan, officer);
  assert.equal(planned.incidentStatus, "UNDER_INSPECTION");
  assert.deepEqual(f.calls, ["lock", "create"]);
  // Thành viên lưu dạng JSON trong team_description theo thứ tự nhập; thời điểm = lúc lập đoàn.
  assert.deepEqual(f.created, [
    {
      incidentId,
      teamDescription: JSON.stringify(plan.members),
      scheduledAt: NOW,
      createdByUserId: officer.id,
      at: NOW,
    },
  ]);
  assert.deepEqual(planned.inspection.members, plan.members);
  assert.equal(planned.inspection.teamDescription, null);
  assert.equal(planned.inspection.scheduledAt, NOW.toISOString());
  assert.deepEqual(f.moves, ["AUTHORITY_ACKNOWLEDGED->UNDER_INSPECTION"]);
  assert.equal(f.histories[0].toStatus, "UNDER_INSPECTION");

  // Mỗi hồ sơ một đoàn: đã có đoàn (UNDER_INSPECTION) thì không lập thêm.
  for (const state of [
    "SUBMITTED_TO_AUTHORITY",
    "UNDER_INSPECTION",
    "INSPECTION_COMPLETED",
    "CLOSED",
  ]) {
    const failing = setup(officer, { incident: { status: state } });
    await assert.rejects(
      failing.service.plan(incidentId, plan, officer),
      status(409),
    );
    assert.ok(!failing.calls.includes("create"));
  }
  await assert.rejects(
    setup(officer, { incident: null }).service.plan(incidentId, plan, officer),
    status(404),
  );
  await assert.rejects(
    setup(board).service.plan(incidentId, plan, board),
    status(403),
  );
  await assert.rejects(
    setup(officer).service.plan(incidentId, plan, {
      ...officer,
      permissions: ["food_safety_incident.view"],
    }),
    status(403),
  );
});

void test("update team: only while UNDER_INSPECTION and the team has no result", async () => {
  const underInspection = { incident: { status: "UNDER_INSPECTION" } };
  const edited = {
    members: [{ fullName: "Lê Văn Cường", jobTitle: "Trưởng đoàn" }],
  };
  const f = setup(officer, underInspection);
  const updated = await f.service.updateTeam(
    incidentId,
    inspectionId,
    edited,
    officer,
  );
  assert.equal(updated.incidentStatus, "UNDER_INSPECTION");
  assert.deepEqual(f.calls, ["lock", "team"]);
  assert.deepEqual(f.teams, [
    { teamDescription: JSON.stringify(edited.members), at: NOW },
  ]);
  assert.deepEqual(updated.inspection.members, edited.members);
  assert.deepEqual(f.moves, []);
  assert.deepEqual(f.histories, []);

  for (const [options, code] of [
    [{ incident: { status: "AUTHORITY_ACKNOWLEDGED" } }, 409],
    [{ incident: { status: "INSPECTION_COMPLETED" } }, 409],
    [{ incident: { status: "CLOSED" } }, 409],
    [{ ...underInspection, inspection: { status: "COMPLETED" } }, 409],
    [{ ...underInspection, changed: 0 }, 409],
    [{ ...underInspection, inspection: null }, 404],
    [{ incident: null }, 404],
  ] as const) {
    const failing = setup(officer, options);
    await assert.rejects(
      failing.service.updateTeam(incidentId, inspectionId, edited, officer),
      status(code),
    );
    assert.deepEqual(failing.histories, []);
  }
  await assert.rejects(
    setup(board, underInspection).service.updateTeam(
      incidentId,
      inspectionId,
      edited,
      board,
    ),
    status(403),
  );
});

void test("result: written once without a general conclusion, sample assessments saved in the same transaction, last result completes the incident", async () => {
  const underInspection = { incident: { status: "UNDER_INSPECTION" } };
  const last = setup(officer, underInspection);
  const done = await last.service.recordResult(
    incidentId,
    inspectionId,
    result,
    officer,
  );
  assert.equal(done.incidentStatus, "INSPECTION_COMPLETED");
  assert.deepEqual(last.calls, ["lock", "result", "assessments"]);
  assert.deepEqual(last.moves, ["UNDER_INSPECTION->INSPECTION_COMPLETED"]);
  assert.deepEqual(last.saved, [
    {
      incidentId,
      inspectionId,
      actorId: officer.id,
      at: NOW,
      mode: "RESULT",
      resultSummary: result.resultSummary,
      sampleAssessments: result.sampleAssessments,
      mealAssessments: [],
    },
  ]);
  assert.equal(last.results[0].resultSummary, result.resultSummary);
  assert.ok(!("overallConclusion" in last.results[0]));

  const more = setup(officer, {
    ...underInspection,
    counts: { planned: 1, completed: 1 },
  });
  assert.equal(
    (await more.service.recordResult(incidentId, inspectionId, result, officer))
      .incidentStatus,
    "UNDER_INSPECTION",
  );
  assert.deepEqual(more.moves, []);
  assert.deepEqual(more.calls, ["lock", "result", "assessments"]);

  // Lỗi của bộ ghi (thiếu mục, lô ngoài món, chế tài...) làm hỏng cả lần ghi kết quả.
  const rejected = setup(officer, {
    ...underInspection,
    assessmentError: new RequestValidationError([
      { field: "sampleAssessments.0.ingredientLotIds.0", message: "x" },
    ]),
  });
  await assert.rejects(
    rejected.service.recordResult(incidentId, inspectionId, result, officer),
    invalid("sampleAssessments.0.ingredientLotIds.0"),
  );

  for (const [options, code] of [
    [{ incident: { status: "AUTHORITY_ACKNOWLEDGED" } }, 409],
    [{ ...underInspection, inspection: null }, 404],
    [{ ...underInspection, inspection: { status: "COMPLETED" } }, 409],
    [{ ...underInspection, changed: 0 }, 409],
  ] as const) {
    const failing = setup(officer, options);
    await assert.rejects(
      failing.service.recordResult(incidentId, inspectionId, result, officer),
      status(code),
    );
    assert.ok(!failing.calls.includes("assessments"));
  }
});

void test("close: only INSPECTION_COMPLETED with every inspection completed; legacy exempt from having one", async () => {
  const completed = { incident: { status: "INSPECTION_COMPLETED" } };
  const f = setup(officer, completed);
  assert.deepEqual(
    await f.service.close(incidentId, { note: "Đã xử lý xong" }, officer),
    { id: incidentId, status: "CLOSED" },
  );
  assert.deepEqual(f.moves, ["INSPECTION_COMPLETED->CLOSED"]);
  assert.equal(f.histories[0].note, "Đã xử lý xong");
  // Thời điểm đóng hồ sơ được ghi cùng lúc chuyển CLOSED, khớp thời điểm trong lịch sử.
  assert.ok(f.resolvedAts[0] instanceof Date);
  assert.equal(f.resolvedAts[0], f.histories[0].at);

  await assert.rejects(
    setup(officer, {
      incident: { status: "UNDER_INSPECTION" },
    }).service.close(incidentId, {}, officer),
    status(409),
  );
  await assert.rejects(
    setup(officer, {
      ...completed,
      counts: { planned: 1, completed: 1 },
    }).service.close(incidentId, {}, officer),
    status(409),
  );
  await assert.rejects(
    setup(officer, {
      ...completed,
      counts: { planned: 0, completed: 0 },
    }).service.close(incidentId, {}, officer),
    status(409),
  );
  const legacy = setup(officer, {
    incident: { status: "INSPECTION_COMPLETED", source: "LEGACY_IMPORT" },
    counts: { planned: 0, completed: 0 },
  });
  await legacy.service.close(incidentId, {}, officer);
  assert.deepEqual(legacy.moves, ["INSPECTION_COMPLETED->CLOSED"]);
});

void test("supplier options: snapshot suppliers first, school relationships as fallback", async () => {
  assert.deepEqual(
    await setup(officer).service.getSupplierOptions(incidentId, officer),
    { source: "SNAPSHOT", items: [{ id: supplierA, name: supplierA }] },
  );
  assert.deepEqual(
    await setup(officer, { payloads: [] }).service.getSupplierOptions(
      incidentId,
      officer,
    ),
    { source: "SCHOOL_RELATIONSHIP", items: [{ id: supplierB, name: "B" }] },
  );
  await assert.rejects(
    setup(officer, { incident: null }).service.getSupplierOptions(
      incidentId,
      officer,
    ),
    status(404),
  );
});
