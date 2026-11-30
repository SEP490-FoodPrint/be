import { createOnboardingController } from "../src/modules/auth/onboarding.controller";
import {
  reviewVersion,
  type ReviewRow,
} from "../src/modules/auth/registration-review";
import { RequestValidationError } from "../src/utils/request-validation";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import express from "express";
import { createHash, randomUUID } from "node:crypto";
import {
  validateOnboarding,
  readProfileBody,
} from "../src/modules/auth/onboarding.validation";
import {
  documentFormat,
  readDocuments,
  validateProfileFiles,
  MAX_DOCUMENT_BYTES,
  MAX_PROFILE_DOCUMENTS,
  documentStorage,
} from "../src/utils/onboarding-documents";
import { HttpError } from "../src/utils/http-error";
import { onboardingUpload } from "../src/middlewares/onboarding-upload.middleware";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import { createCsrfProtection } from "../src/middlewares/csrf.middleware";
import { startHttp } from "./helpers/http";
import { testAdmin } from "./helpers/authorization";

const invalid = (error: unknown) =>
  error instanceof HttpError && error.statusCode === 400;
const certification = {
  certificationType: "ATTP",
  certificateNo: "ATTP-001",
  issuedDate: "2024-02-29",
  expiryDate: "2026-12-31",
};
void test("Cloudinary download signatures are authenticated and expire; missing configuration fails closed without a network call", async (context) => {
  const names = [
    "CLOUDINARY_CLOUD_NAME",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET",
  ] as const;
  const previous = names.map((name) => process.env[name]);
  context.after(() =>
    names.forEach((name, index) => {
      const value = previous[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }),
  );
  const userId = randomUUID(),
    id = randomUUID();
  const document = {
    id,
    field: "legalDocument",
    publicId: `foodprint/onboarding/${userId}/${id}.pdf`,
    format: "pdf" as const,
    fileName: "a.pdf",
    bytes: 12,
  };
  for (const name of names) delete process.env[name];
  await assert.rejects(
    () => documentStorage.upload(userId, file("legalDocument")),
    (error: unknown) => error instanceof HttpError && error.statusCode === 503,
  );
  assert.throws(
    () => documentStorage.download(document),
    (error: unknown) => error instanceof HttpError && error.statusCode === 503,
  );
  process.env.CLOUDINARY_CLOUD_NAME = "foodprint-unit-test";
  process.env.CLOUDINARY_API_KEY = "unit-test-api-key";
  process.env.CLOUDINARY_API_SECRET = "unit-test-api-secret";
  const url = new URL(documentStorage.download(document));
  assert.equal(url.protocol, "https:");
  assert.match(url.pathname, /\/raw\/download$/);
  assert.equal(url.searchParams.get("type"), "authenticated");
  assert.equal(url.searchParams.get("public_id"), document.publicId);
  assert.equal(url.searchParams.get("attachment"), "false");
  const ttl =
    Number(url.searchParams.get("expires_at")) - Math.floor(Date.now() / 1000);
  assert(ttl > 0 && ttl <= 60);
  assert(url.searchParams.get("signature"));
  assert(!url.toString().includes("unit-test-api-secret"));
});
function file(
  fieldname: string,
  mimetype = "application/pdf",
  contents = "%PDF-1.7\nlocal test",
): Express.Multer.File {
  const buffer = Buffer.from(contents);
  return {
    fieldname,
    originalname: "certificate.pdf",
    encoding: "7bit",
    mimetype,
    buffer,
    size: buffer.length,
    stream: Readable.from(buffer),
    destination: "",
    filename: "",
    path: "",
  };
}

void test("school onboarding requires only name and rejects fields absent from the final Figma", () => {
  assert.deepEqual(validateOnboarding({ name: " Trường A " }, "SCHOOL"), {
    requestType: "SCHOOL",
    profileData: {
      name: "Trường A",
      email: null,
      phone: null,
      address: null,
      locationId: null,
    },
  });
  const full = validateOnboarding(
    {
      name: "A",
      email: " CONTACT@EXAMPLE.TEST ",
      phone: "0123",
      address: "Địa chỉ",
    },
    "SCHOOL",
  );
  assert.equal(full.profileData.email, "contact@example.test");
  for (const body of [
    {},
    { name: " " },
    { name: "A", websiteUrl: "https://example.test" },
    { name: "A", code: "S01" },
    { name: "A", schoolId: randomUUID() },
    { name: "A", status: "ACTIVE" },
    { name: "A", supportingDocuments: ["https://attacker.test/file"] },
    { name: "A", email: "invalid" },
  ])
    assert.throws(() => validateOnboarding(body, "SCHOOL"), invalid);
});

void test("supplier supports multiple optional certificates with unique numbers, required type/number and real calendar dates", () => {
  const minimal = validateOnboarding({ name: "Supplier" }, "SUPPLIER");
  assert.deepEqual(
    "certifications" in minimal.profileData &&
      minimal.profileData.certifications,
    [],
  );
  const full = validateOnboarding(
    {
      name: "Supplier",
      certifications: [
        certification,
        {
          ...certification,
          certificateNo: "ATTP-002",
          issuedDate: null,
          expiryDate: null,
        },
      ],
    },
    "SUPPLIER",
  );
  assert.equal(
    "certifications" in full.profileData &&
      full.profileData.certifications.length,
    2,
  );
  for (const certificates of [
    [{ certificateNo: "A" }],
    [{ certificationType: "ATTP" }],
    [certification, certification],
    [{ ...certification, issuedDate: "2025-02-29" }],
    [{ ...certification, issuedDate: "2026-12-32" }],
    [{ ...certification, issuedDate: "0000-01-01" }],
    [{ ...certification, expiryDate: "2023-01-01" }],
    [{ ...certification, documentUrl: "https://attacker.test" }],
    Array.from({ length: 21 }, (_, i) => ({
      ...certification,
      certificateNo: String(i),
    })),
  ])
    assert.throws(
      () =>
        validateOnboarding(
          { name: "A", certifications: certificates },
          "SUPPLIER",
        ),
      invalid,
    );
  assert.doesNotThrow(() =>
    validateOnboarding(
      {
        name: "A",
        certifications: [
          { ...certification, expiryDate: certification.issuedDate },
        ],
      },
      "SUPPLIER",
    ),
  );
});

void test("profile files are bounded and bound to one actual certificate; stored metadata cannot point at another account", () => {
  const profile = validateOnboarding(
    { name: "A", certifications: [certification] },
    "SUPPLIER",
  );
  assert.doesNotThrow(() =>
    validateProfileFiles([file("certificate_0")], profile),
  );
  assert.doesNotThrow(() =>
    validateProfileFiles(
      [file("certificate_0"), file("certificate_0")],
      profile,
    ),
  );
  assert.doesNotThrow(() =>
    validateProfileFiles(
      [file("legalDocument"), file("legalDocument")],
      validateOnboarding({ name: "School" }, "SCHOOL"),
    ),
  );
  for (const files of [
    [file("legalDocument")],
    [file("certificate_1")],
    Array.from({ length: MAX_PROFILE_DOCUMENTS + 1 }, () =>
      file("certificate_0"),
    ),
    [file("certificate_0", "application/pdf", "<html>fake PDF</html>")],
  ])
    assert.throws(() => validateProfileFiles(files, profile), invalid);
  assert.throws(
    () =>
      documentFormat({
        ...file("legalDocument"),
        size: MAX_DOCUMENT_BYTES + 1,
      }),
    (error: unknown) => error instanceof HttpError && error.statusCode === 413,
  );
  const userId = randomUUID(),
    id = randomUUID();
  const metadata = {
    id,
    field: "legalDocument",
    publicId: `foodprint/onboarding/${userId}/${id}.pdf`,
    format: "pdf",
    fileName: "a.pdf",
    bytes: 12,
  };
  assert.deepEqual(readDocuments([metadata], userId), [metadata]);
  assert.throws(
    () => readDocuments([metadata], randomUUID()),
    (error: unknown) => error instanceof HttpError && error.statusCode === 503,
  );
});

void test("multipart receives per-certificate files, enforces CSRF and rejects bad JSON, wrong MIME and oversized files", async (context) => {
  const app = express();
  app.use(createCsrfProtection("http://localhost:3001"));
  app.post("/submit", onboardingUpload, (req, res, next) => {
    try {
      const profile = validateOnboarding(
        readProfileBody(req.body as unknown, true),
        "SUPPLIER",
      );
      const files = Array.isArray(req.files) ? req.files : [];
      validateProfileFiles(files, profile);
      res.json({
        count: files.length,
        fields: files.map((item) => item.fieldname),
      });
    } catch (error) {
      next(error);
    }
  });
  app.use(globalErrorHandler);
  context.mock.method(console, "error", () => undefined);
  const http = await startHttp(app);
  context.after(() => http.close());
  function body(
    content = JSON.stringify({
      name: "A",
      certifications: [
        certification,
        { ...certification, certificateNo: "ATTP-002" },
      ],
    }),
  ) {
    const form = new FormData();
    form.set("profile", content);
    return form;
  }
  const form = body();
  form.set(
    "certificate_0",
    new Blob(["%PDF-1.7\nfirst"], { type: "application/pdf" }),
    "first.pdf",
  );
  form.set(
    "certificate_1",
    new Blob(["%PDF-1.7\nsecond"], { type: "application/pdf" }),
    "second.pdf",
  );
  form.append(
    "certificate_0",
    new Blob(["%PDF-1.7\nextra"], { type: "application/pdf" }),
    "extra.pdf",
  );
  const response = await http.request("/submit", {
    method: "POST",
    headers: { "X-CSRF-Protection": "1" },
    body: form,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    count: 3,
    fields: ["certificate_0", "certificate_1", "certificate_0"],
  });
  for (const count of [MAX_PROFILE_DOCUMENTS, MAX_PROFILE_DOCUMENTS + 1]) {
    const many = body();
    for (let index = 0; index < count; index++)
      many.append(
        "certificate_0",
        new Blob(["%PDF-1.7\nmulti-file boundary"], {
          type: "application/pdf",
        }),
        `${index}.pdf`,
      );
    const result = await http.request("/submit", {
      method: "POST",
      headers: { "X-CSRF-Protection": "1" },
      body: many,
    });
    assert.equal(result.status, count === MAX_PROFILE_DOCUMENTS ? 200 : 400);
  }
  assert.equal(
    (await http.request("/submit", { method: "POST", body: body() })).status,
    403,
  );
  assert.equal(
    (
      await http.request("/submit", {
        method: "POST",
        headers: { "X-CSRF-Protection": "1" },
        body: body("{"),
      })
    ).status,
    400,
  );
  const wrong = body();
  wrong.set(
    "certificate_0",
    new Blob(["<script>bad</script>"], { type: "text/html" }),
    "bad.html",
  );
  assert.equal(
    (
      await http.request("/submit", {
        method: "POST",
        headers: { "X-CSRF-Protection": "1" },
        body: wrong,
      })
    ).status,
    400,
  );
  const large = body();
  large.set(
    "certificate_0",
    new Blob([Buffer.alloc(MAX_DOCUMENT_BYTES + 1)], {
      type: "application/pdf",
    }),
    "large.pdf",
  );
  assert.equal(
    (
      await http.request("/submit", {
        method: "POST",
        headers: { "X-CSRF-Protection": "1" },
        body: large,
      })
    ).status,
    413,
  );
});

// These service tests inject a transaction/database and storage adapter; no real database or uploads.
import { createOnboardingService } from "../src/modules/auth/onboarding.service";
import { readSubmission } from "../src/modules/auth/onboarding-submission";
import type { PrismaClient } from "../src/generated/prisma/client";
import type { SessionUser } from "../src/types/session-user";
import type {
  OnboardingDocument,
  DocumentStorage,
} from "../src/utils/onboarding-documents";

async function approvalFixture(
  context: TestContext,
  requestType: "SCHOOL" | "SUPPLIER" = "SCHOOL",
  profileData: ReviewRow["profileData"] = { name: "Minh Khai" },
  existingCode?: string,
) {
  const actor = { ...testAdmin, permissions: ["registration.approve"] };
  const at = new Date("2026-10-31T08:00:00.000Z");
  const applicantUser = {
    id: randomUUID(),
    username: "applicant",
    fullName: "Applicant",
    email: "applicant@example.test",
    phone: null,
    status: "UNVERIFIED" as const,
    emailVerifiedAt: at,
  };
  const row: ReviewRow = {
    id: randomUUID(),
    code: "FP-REG-00001",
    requestType,
    status: "PENDING",
    applicantUserId: applicantUser.id,
    applicantUser,
    profileData,
    supportingDocuments: [],
    submittedAt: at,
    updatedAt: at,
    reviewedAt: null,
    reviewedByUserId: null,
    reviewedByUser: null,
    rejectionReason: null,
  };
  const createSchool = context.mock.fn(
    ({ data }: { data: { code: string } }) => {
      if (data.code === existingCode)
        return Promise.reject(
          Object.assign(new Error("Duplicate school code"), { code: "P2002" }),
        );
      return Promise.resolve({ id: randomUUID() });
    },
  );
  const supplierId = randomUUID();
  const createSupplier = context.mock.fn(() =>
    Promise.resolve({ id: supplierId }),
  );
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    user: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(
          where.id === actor.id
            ? {
                ...actor,
                status: "ACTIVE",
                Role: {
                  code: actor.role,
                  type: actor.orgType,
                  rolePermissions: actor.permissions.map((code) => ({
                    permission: { code, isActive: true },
                  })),
                },
                permissionDenials: [],
              }
            : {
                ...applicantUser,
                roleId: randomUUID(),
                schoolId: null,
                supplierId: null,
                communeFoodSafetyUnitId: null,
                RegistrationRequestAsApplicantUser: null,
                Role: {
                  type: requestType,
                  code:
                    requestType === "SCHOOL"
                      ? "SCHOOL_ADMINISTRATION"
                      : "INGREDIENT_SUPPLIER_ADMIN",
                },
              },
        ),
      update: context.mock.fn(() => Promise.resolve({ id: applicantUser.id })),
    },
    registrationRequest: {
      findUnique: () => Promise.resolve(row),
      update: ({ data }: { data: Partial<ReviewRow> }) =>
        Promise.resolve(Object.assign(row, data)),
    },
    school: { create: createSchool },
    supplier: { create: createSupplier },
    emailOutbox: {
      create: () => Promise.resolve({ id: randomUUID(), status: "PENDING" }),
    },
  };
  const db = {
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  } as unknown as PrismaClient;
  const controller = createOnboardingController(
    createOnboardingService(() => Promise.resolve(db), documentStorage, {
      prepareRegistrationSubmitted: () => Promise.resolve(null),
      prepareRegistrationApproved: () => Promise.resolve(null),
      scheduleAnchor: () => undefined,
    }),
  );
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.auth = actor;
    next();
  });
  app.post("/:id/approve", controller.approve);
  app.post("/:id/reject", controller.reject);
  app.use(globalErrorHandler);
  context.mock.method(console, "error", () => undefined);
  const http = await startHttp(app);
  context.after(() => http.close());
  return {
    row,
    createSchool,
    createSupplier,
    supplierId,
    activateApplicant: tx.user.update,
    review(
      decision: "approve" | "reject",
      fields: Record<string, unknown> = {},
    ) {
      return http.request(`/${row.id}/${decision}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedReviewVersion: reviewVersion(row),
          ...fields,
        }),
      });
    },
  };
}

void test("T15 TC1: approval trims the school code before creating the school", async (context) => {
  const fixture = await approvalFixture(context);
  const response = await fixture.review("approve", {
    schoolCode: "  thminhkhai  ",
  });
  assert.equal(response.status, 200);
  assert.equal(
    fixture.createSchool.mock.calls[0]?.arguments[0].data.code,
    "thminhkhai",
  );
  assert.equal(fixture.row.status, "APPROVED");
});

void test("T15 TC2: missing and blank school codes leave the application pending", async (context) => {
  const fixture = await approvalFixture(context);
  const missing = await fixture.review("approve");
  assert.equal(missing.status, 400);
  assert.partialDeepStrictEqual(missing.body, {
    message: "Nhập mã trường trước khi phê duyệt.",
  });
  const blank = await fixture.review("approve", { schoolCode: "   " });
  assert.equal(blank.status, 400);
  assert.partialDeepStrictEqual(blank.body, {
    error: {
      fields: [
        { field: "schoolCode", message: "Nhập mã trường trước khi phê duyệt." },
      ],
    },
  });
  assert.equal(fixture.createSchool.mock.callCount(), 0);
  assert.equal(fixture.activateApplicant.mock.callCount(), 0);
  assert.equal(fixture.row.status, "PENDING");
});

void test("T15 TC3: a duplicate school code returns ORGANIZATION_CONFLICT", async (context) => {
  const fixture = await approvalFixture(
    context,
    "SCHOOL",
    { name: "Minh Khai" },
    "duplicate",
  );
  const response = await fixture.review("approve", { schoolCode: "duplicate" });
  assert.equal(response.status, 409);
  assert.partialDeepStrictEqual(response.body, {
    error: { code: "ORGANIZATION_CONFLICT" },
  });
  assert.equal(fixture.activateApplicant.mock.callCount(), 0);
  assert.equal(fixture.row.status, "PENDING");
});

void test("T15 TC4: approval uses the administrator's code for a legacy school application", async (context) => {
  const fixture = await approvalFixture(context, "SCHOOL", {
    name: "Minh Khai",
    code: "abc",
  });
  const response = await fixture.review("approve", { schoolCode: "xyz" });
  assert.equal(response.status, 200);
  assert.equal(
    fixture.createSchool.mock.calls[0]?.arguments[0].data.code,
    "xyz",
  );
});

void test("T15 TC5: supplier approval succeeds without a school code and ignores a supplied code", async (context) => {
  for (const fields of [{}, { schoolCode: "unused" }]) {
    const fixture = await approvalFixture(context, "SUPPLIER");
    const response = await fixture.review("approve", fields);
    assert.equal(response.status, 200);
    assert.partialDeepStrictEqual(response.body, {
      data: { supplierId: fixture.supplierId, accountStatus: "ACTIVE" },
    });
    assert.equal(fixture.createSupplier.mock.callCount(), 1);
    assert.equal(fixture.createSchool.mock.callCount(), 0);
  }
});

void test("T15 TC6: approve validation rejects school codes longer than 80 characters after trimming", async (context) => {
  const fixture = await approvalFixture(context);
  const response = await fixture.review("approve", {
    schoolCode: "a".repeat(81),
  });
  assert.equal(response.status, 400);
  assert.partialDeepStrictEqual(response.body, {
    error: {
      fields: [
        { field: "schoolCode", message: "Trường chỉ nhận tối đa 80 ký tự" },
      ],
    },
  });
  assert.equal(fixture.createSchool.mock.callCount(), 0);
  assert.equal(
    (await fixture.review("approve", { schoolCode: ` ${"a".repeat(80)} ` }))
      .status,
    200,
  );
});

void test("T15: reject validation rejects the schoolCode field", async (context) => {
  const fixture = await approvalFixture(context);
  const response = await fixture.review("reject", {
    schoolCode: "xyz",
    rejectionReason: "Bổ sung thông tin",
  });
  assert.equal(response.status, 400);
  assert.partialDeepStrictEqual(response.body, {
    error: {
      fields: [{ field: "schoolCode", message: "Thông tin không hợp lệ" }],
    },
  });
  assert.equal(fixture.row.status, "PENDING");
});

function editFixture(
  status: "PENDING" | "REJECTED" | "APPROVED" | null = "PENDING",
) {
  const userId = randomUUID(),
    requestId = randomUUID(),
    documentId = randomUUID(),
    wardId = randomUUID(),
    inactiveWardId = randomUUID();
  const wards = new Map([
    [
      wardId,
      { id: wardId, code: "W-01", name: "Phường 1", level: 2, isActive: true },
    ],
    [
      inactiveWardId,
      {
        id: inactiveWardId,
        code: "W-02",
        name: "Phường 2",
        level: 2,
        isActive: false,
      },
    ],
  ]);
  const version = new Date("2026-10-31T08:00:00.000Z");
  const document: OnboardingDocument = {
    id: documentId,
    field: "certificate_1",
    publicId: `foodprint/onboarding/${userId}/${documentId}.pdf`,
    format: "pdf",
    fileName: "old.pdf",
    bytes: 12,
  };
  const row = {
    id: requestId,
    code: "FP-REG-00001",
    applicantUserId: userId,
    requestType: "SUPPLIER",
    status: status ?? "PENDING",
    profileData: {
      name: "Supplier",
      certifications: [{ certificationType: "ISO", certificateNo: "ISO-2" }],
    },
    supportingDocuments: [document],
    submittedAt: version,
    updatedAt: version,
    reviewedAt: null,
    rejectionReason: status === "REJECTED" ? "Bổ sung thông tin" : null,
  };
  const user: SessionUser = {
    id: userId,
    username: "applicant",
    fullName: "Applicant",
    email: "applicant@example.test",
    phone: null,
    roleId: randomUUID(),
    role: "INGREDIENT_SUPPLIER_ADMIN",
    orgType: "SUPPLIER",
    status: "UNVERIFIED",
    onboardingRequired: true,
    schoolId: null,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    registrationRequest: null,
    emailVerifiedAt: version,
  };
  const removed: string[] = [],
    uploaded: string[] = [];
  let writes = 0;
  let emailFailure = false;
  const notifications: {
    registrationId: string;
    recipientEmail: string;
    text: string;
  }[] = [];
  // Records proof hooks so these tests never depend on BLOCKCHAIN_ENABLED in .env.
  const proofEvents: { event: string; supportingDocuments?: unknown }[] = [];
  let lastWrite: Record<string, unknown> | null = null;
  const proofs = {
    prepareRegistrationSubmitted: (_tx: unknown, id: string) => {
      proofEvents.push({
        event: `submitted:${id}`,
        supportingDocuments: lastWrite?.supportingDocuments,
      });
      return Promise.resolve({ kind: "registrations" as const, id });
    },
    prepareRegistrationApproved: (_tx: unknown, id: string) => {
      proofEvents.push({ event: `approved:${id}` });
      return Promise.resolve({ kind: "registrations" as const, id });
    },
    scheduleAnchor: (ref: { id: string } | null) => {
      if (ref) proofEvents.push({ event: `scheduled:${ref.id}` });
    },
  };
  const storage: DocumentStorage = {
    upload(_id, file) {
      const id = randomUUID();
      uploaded.push(id);
      return Promise.resolve({
        ...document,
        id,
        field: file.fieldname,
        publicId: `foodprint/onboarding/${userId}/${id}.pdf`,
      });
    },
    remove(document) {
      removed.push(document.id);
      return Promise.resolve();
    },
    download() {
      return "https://example.test/download";
    },
  };
  let codeSequence = 0;
  const tx = {
    // Bộ đếm mã nghiệp vụ trả số thứ tự tăng dần; các truy vấn raw khác (khóa) trả rỗng.
    $queryRaw: (sql: TemplateStringsArray) =>
      Promise.resolve(
        sql.join("").includes("business_code_counters")
          ? [{ lastSequence: ++codeSequence }]
          : [],
      ),
    user: {
      findUnique: () =>
        Promise.resolve({
          ...user,
          Role: { code: user.role, type: user.orgType },
          RegistrationRequestAsApplicantUser: null,
        }),
    },
    location: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(
          wards.get(where.id as ReturnType<typeof randomUUID>) ?? null,
        ),
    },
    registrationRequest: {
      findUnique: () => Promise.resolve(status ? structuredClone(row) : null),
      findMany: () => Promise.resolve([]),
      create({ data }: { data: Record<string, unknown> }) {
        writes++;
        lastWrite = data;
        return Promise.resolve({ ...row, ...data, updatedAt: new Date() });
      },
      update({ data }: { data: Record<string, unknown> }) {
        assert(!("registrationNumber" in data));
        assert(!("registrationID" in data));
        assert(!("code" in data), "nộp lại/sửa hồ sơ không được đổi mã");
        writes++;
        lastWrite = data;
        return Promise.resolve({ ...row, ...data, updatedAt: new Date() });
      },
    },
    emailOutbox: {
      create({
        data,
      }: {
        data: { registrationId: string; recipientEmail: string; text: string };
      }) {
        if (emailFailure)
          return Promise.reject(new Error("Outbox unavailable"));
        notifications.push(data);
        return Promise.resolve({ id: randomUUID(), status: "PENDING" });
      },
    },
  };
  const db = {
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  } as unknown as PrismaClient;
  return {
    row,
    user,
    document,
    wardId,
    inactiveWardId,
    removed,
    uploaded,
    notifications,
    failEmail: () => {
      emailFailure = true;
    },
    storage,
    proofEvents,
    writes: () => writes,
    writtenProfile: () => lastWrite?.profileData,
    // Service thật (không bọc readSubmission) để gắn vào controller HTTP trong các test UTCID.
    onboarding: createOnboardingService(
      () => Promise.resolve(db),
      storage,
      proofs,
    ),
    service: {
      ...createOnboardingService(() => Promise.resolve(db), storage, proofs),
      submit(
        actor: SessionUser,
        body: unknown,
        files: Express.Multer.File[] = [],
      ) {
        return createOnboardingService(
          () => Promise.resolve(db),
          storage,
          proofs,
        ).submit(
          actor,
          // Mặc định chọn phường/xã đang hoạt động; test có thể ghi đè `locationId`.
          readSubmission(
            { locationId: wardId, ...(body as Record<string, unknown>) },
            actor.orgType === "SCHOOL" ? "SCHOOL" : "SUPPLIER",
          ),
          files,
        );
      },
    },
  };
}
const retainedBody = (fixture: ReturnType<typeof editFixture>) => ({
  name: "Updated supplier",
  certifications: [{ certificationType: "ISO", certificateNo: "ISO-2" }],
  retainedDocuments: [{ id: fixture.document.id, field: "certificate_0" }],
  expectedUpdatedAt: fixture.row.updatedAt.toISOString(),
});

void test("rejected edits keep the same application and remap retained certificate documents without reuploading", async () => {
  const fixture = editFixture("REJECTED");
  const result = await fixture.service.submit(
    fixture.user,
    retainedBody(fixture),
  );
  assert.equal(result.id, fixture.row.id);
  assert.equal(result.registrationID, "FP-REG-00001");
  assert.equal(result.status, "PENDING");
  assert.equal(result.profileData.name, "Updated supplier");
  assert.deepEqual(
    result.documents.map(({ id, field }) => ({ id, field })),
    [{ id: fixture.document.id, field: "certificate_0" }],
  );
  assert.equal(fixture.writes(), 1);
  assert.deepEqual(fixture.removed, []);
  assert.deepEqual(fixture.uploaded, []);
  assert.equal(fixture.notifications.length, 1);
});

void test("rejected edits still clear review outcomes and preserve selected stored files", async () => {
  const fixture = editFixture("REJECTED");
  const result = await fixture.service.submit(
    fixture.user,
    retainedBody(fixture),
  );
  assert.equal(result.status, "PENDING");
  assert.equal(result.rejectionReason, null);
  assert.equal(result.reviewedAt, null);
  assert.deepEqual(fixture.removed, []);
  assert.equal(fixture.notifications.length, 1);
  assert.equal(fixture.notifications[0]?.registrationId, fixture.row.id);
});

void test("first submission queues one email to the freshly loaded account rather than the form or stale session", async () => {
  const fixture = editFixture(null);
  const result = await fixture.service.submit(
    { ...fixture.user, email: "old-session@example.test" },
    {
      name: "Supplier",
      email: "organization@example.test",
      certifications: [],
    },
  );
  assert.equal(result.status, "PENDING");
  assert.equal(fixture.notifications.length, 1);
  assert.equal(fixture.notifications[0]?.recipientEmail, fixture.user.email);
  assert.match(result.registrationID, /^FP-RG-[0-9]{5}$/);
  assert.notEqual(result.registrationID, "FP-RG-00001");
  assert.match(
    fixture.notifications[0]?.text ?? "",
    new RegExp(result.registrationID),
  );
});

void test("submission outbox failure rejects the transaction and cleans only newly uploaded files", async () => {
  const fixture = editFixture("REJECTED");
  fixture.failEmail();
  await assert.rejects(
    fixture.service.submit(fixture.user, retainedBody(fixture), [
      file("certificate_0"),
    ]),
    (error: unknown) => error instanceof HttpError && error.statusCode === 503,
  );
  assert.deepEqual(fixture.removed, fixture.uploaded);
  assert.equal(fixture.notifications.length, 0);
  assert.ok(!fixture.removed.includes(fixture.document.id));
});

void test("school first submission also queues a pending confirmation without creating an organization", async () => {
  const fixture = editFixture(null);
  fixture.user.orgType = "SCHOOL";
  fixture.user.role = "SCHOOL_ADMINISTRATION";
  fixture.row.requestType = "SCHOOL";
  const result = await fixture.service.submit(fixture.user, { name: "School" });
  assert.equal(result.requestType, "SCHOOL");
  assert.equal(result.accountStatus, "UNVERIFIED");
  assert.equal(fixture.notifications.length, 1);
  assert.equal(fixture.notifications[0]?.recipientEmail, fixture.user.email);
});

void test("resubmitting a rejected school application preserves its legacy code in storage", async () => {
  const fixture = editFixture("REJECTED");
  fixture.user.orgType = "SCHOOL";
  fixture.user.role = "SCHOOL_ADMINISTRATION";
  Object.assign(fixture.row, {
    requestType: "SCHOOL",
    profileData: { name: "School", code: "LEGACY" },
  });
  const result = await fixture.service.submit(fixture.user, {
    name: "Updated school",
    expectedUpdatedAt: fixture.row.updatedAt.toISOString(),
  });
  assert.equal(result.status, "PENDING");
  assert.equal(result.profileData.name, "Updated school");
  assert.equal(Object.hasOwn(result.profileData, "code"), false);
  assert.partialDeepStrictEqual(fixture.writtenProfile(), {
    name: "Updated school",
    code: "LEGACY",
  });
});

void test("foreign document IDs and stale form versions fail before any upload or write", async () => {
  for (const mutation of [
    { retainedDocuments: [{ id: randomUUID(), field: "certificate_0" }] },
    { expectedUpdatedAt: "2026-10-30T08:00:00.000Z" },
  ]) {
    const fixture = editFixture("REJECTED");
    await assert.rejects(
      fixture.service.submit(fixture.user, {
        ...retainedBody(fixture),
        ...mutation,
      }),
      (error: unknown) =>
        error instanceof HttpError && [400, 409].includes(error.statusCode),
    );
    assert.equal(fixture.writes(), 0);
    assert.deepEqual(fixture.uploaded, []);
    assert.deepEqual(fixture.removed, []);
  }
});

void test("approved applications remain immutable and rejected edits append multiple files alongside retained files", async () => {
  const fixture = editFixture("APPROVED");
  await assert.rejects(
    fixture.service.submit(fixture.user, retainedBody(fixture)),
    (error: unknown) => error instanceof HttpError && error.statusCode === 409,
  );
  assert.equal(fixture.writes(), 0);
  const rejected = editFixture("REJECTED");
  const result = await rejected.service.submit(
    rejected.user,
    retainedBody(rejected),
    [file("certificate_0"), file("certificate_0")],
  );
  assert.equal(result.documents.length, 3);
  assert(
    result.documents.some((document) => document.id === rejected.document.id),
  );
  assert.equal(rejected.writes(), 1);
  assert.equal(rejected.uploaded.length, 2);
  assert.deepEqual(rejected.removed, []);
});

void test("submissions store each new file's SHA-256 and anchor the proof only after commit", async () => {
  const pending = editFixture("REJECTED");
  const upload = file("certificate_0");
  await pending.service.submit(pending.user, retainedBody(pending), [upload]);
  const [prepared, scheduled] = pending.proofEvents;
  assert.equal(prepared?.event, `submitted:${pending.row.id}`);
  assert.equal(scheduled?.event, `scheduled:${pending.row.id}`);
  const stored = prepared?.supportingDocuments as OnboardingDocument[];
  assert.equal(
    stored.find((document) => document.id !== pending.document.id)?.sha256,
    createHash("sha256").update(upload.buffer).digest("hex"),
  );
  // Documents uploaded before proofs existed keep no hash rather than a guessed one.
  assert.equal(
    stored.find((document) => document.id === pending.document.id)?.sha256,
    undefined,
  );

  const failing = editFixture("REJECTED");
  failing.failEmail();
  await assert.rejects(() =>
    failing.service.submit(failing.user, retainedBody(failing)),
  );
  assert.deepEqual(failing.proofEvents, []);
});

void test("retained plus new document limits are checked before uploads or writes", async () => {
  const fixture = editFixture("REJECTED");
  await assert.rejects(
    () =>
      fixture.service.submit(
        fixture.user,
        retainedBody(fixture),
        Array.from({ length: MAX_PROFILE_DOCUMENTS }, () =>
          file("certificate_0"),
        ),
      ),
    invalid,
  );
  assert.deepEqual(fixture.uploaded, []);
  assert.equal(fixture.writes(), 0);
  assert.deepEqual(fixture.removed, []);
});

void test("several distinct retained files can share a certificate field", () => {
  const ids = [randomUUID(), randomUUID()];
  const result = readSubmission(
    {
      name: "Supplier",
      locationId: randomUUID(),
      certifications: [{ certificationType: "ISO", certificateNo: "ISO" }],
      retainedDocuments: ids.map((id) => ({ id, field: "certificate_0" })),
    },
    "SUPPLIER",
  );
  assert.equal(result.retained.length, 2);
});

void test("explicitly removed documents are cleaned after the replacement commits", async () => {
  const fixture = editFixture("REJECTED");
  const result = await fixture.service.submit(fixture.user, {
    name: "Updated",
    certifications: [],
    retainedDocuments: [],
    expectedUpdatedAt: fixture.row.updatedAt.toISOString(),
  });
  assert.deepEqual(result.documents, []);
  assert.deepEqual(fixture.removed, [fixture.document.id]);
  assert.equal(fixture.writes(), 1);
});

void test("a concurrent update during upload rejects the edit and cleans only its newly uploaded asset", async () => {
  const fixture = editFixture("REJECTED");
  const upload = fixture.storage.upload.bind(fixture.storage);
  fixture.storage.upload = async (...args) => {
    const result = await upload(...args);
    fixture.row.updatedAt = new Date(fixture.row.updatedAt.getTime() + 1);
    return result;
  };
  await assert.rejects(
    fixture.service.submit(
      fixture.user,
      { ...retainedBody(fixture), retainedDocuments: [] },
      [file("certificate_0")],
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 409,
  );
  assert.equal(fixture.writes(), 0);
  assert.deepEqual(fixture.removed, fixture.uploaded);
  assert(!fixture.removed.includes(fixture.document.id));
});

void test("edit metadata cannot inject storage URLs, duplicate IDs/fields, wrong certificate indexes or invalid versions", () => {
  const id = randomUUID();
  for (const retainedDocuments of [
    [{ id, field: "certificate_1" }],
    [{ id, field: "certificate_0", publicId: "attacker" }],
    [
      { id, field: "certificate_0" },
      { id, field: "certificate_0" },
    ],
  ])
    assert.throws(
      () =>
        readSubmission(
          {
            name: "Supplier",
            certifications: [
              { certificationType: "ISO", certificateNo: "ISO" },
            ],
            retainedDocuments,
          },
          "SUPPLIER",
        ),
      invalid,
    );
  assert.throws(
    () =>
      readSubmission(
        { name: "School", expectedUpdatedAt: "invalid" },
        "SCHOOL",
      ),
    invalid,
  );
  assert.throws(
    () => readSubmission({ name: "School", status: "APPROVED" }, "SCHOOL"),
    invalid,
  );
});

void test("registration codes cannot be assigned at any strict input depth and errors never reflect values", () => {
  for (const key of ["registrationID", "registrationNumber"]) {
    for (const [body, expectedPath] of [
      [{ name: "Supplier", [key]: "private-marker" }, key],
      [
        {
          name: "Supplier",
          certifications: [
            {
              certificationType: "ISO",
              certificateNo: "ISO",
              [key]: "private-marker",
            },
          ],
        },
        "certifications.0." + key,
      ],
      [
        {
          name: "Supplier",
          certifications: [{ certificationType: "ISO", certificateNo: "ISO" }],
          retainedDocuments: [
            {
              id: randomUUID(),
              field: "certificate_0",
              [key]: "private-marker",
            },
          ],
        },
        "retainedDocuments.0." + key,
      ],
    ] as const) {
      assert.throws(
        () => readSubmission(body, "SUPPLIER"),
        (error: unknown) => {
          assert(error instanceof RequestValidationError);
          assert(error.fields.some((issue) => issue.field === expectedPath));
          assert(!JSON.stringify(error.fields).includes("private-marker"));
          return true;
        },
      );
    }
    assert.throws(
      () =>
        readProfileBody(
          {
            profile: JSON.stringify({ name: "Supplier" }),
            [key]: "private-marker",
          },
          true,
        ),
      invalid,
    );
    assert.throws(
      () =>
        readSubmission(
          readProfileBody(
            {
              profile: JSON.stringify({
                name: "Supplier",
                [key]: "private-marker",
              }),
            },
            true,
          ),
          "SUPPLIER",
        ),
      invalid,
    );
  }
  assert.throws(
    () =>
      readSubmission(
        {
          name: "",
          certifications: [
            {
              certificationType: "",
              certificateNo: "",
              registrationID: "private-marker",
            },
          ],
        },
        "SUPPLIER",
      ),
    (error: unknown) => {
      assert(error instanceof RequestValidationError);
      assert(error.fields.length >= 4);
      assert(!JSON.stringify(error.fields).includes("private-marker"));
      return true;
    },
  );
  assert.doesNotThrow(() =>
    readSubmission(
      { name: "registrationID is ordinary text", locationId: randomUUID() },
      "SUPPLIER",
    ),
  );
});

void test("HTTP rejects code assignment in JSON and multipart before any database access or cloud upload", async (context) => {
  context.mock.method(console, "error", () => undefined);
  const fixture = editFixture();
  let reads = 0;
  const service = createOnboardingService(() => {
    reads++;
    return Promise.reject(new Error("must not access database"));
  }, fixture.storage);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.sessionUser = fixture.user;
    next();
  });
  app.post("/", onboardingUpload, createOnboardingController(service).submit);
  app.use(globalErrorHandler);
  const http = await startHttp(app);
  context.after(() => http.close());
  const json = await http.request("/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Supplier",
      registrationID: "private-marker",
    }),
  });
  assert.equal(json.status, 400);
  assert(!JSON.stringify(json.body).includes("private-marker"));
  for (const outer of [true, false]) {
    const form = new FormData();
    form.append(
      "profile",
      JSON.stringify({
        name: "Supplier",
        certifications: [{ certificationType: "ISO", certificateNo: "ISO" }],
        ...(outer ? {} : { registrationID: "private-marker" }),
      }),
    );
    if (outer) form.append("registrationID", "private-marker");
    form.append(
      "certificate_0",
      new Blob(["%PDF-1.7 local"], { type: "application/pdf" }),
      "test.pdf",
    );
    const response = await http.request("/", { method: "POST", body: form });
    assert.equal(response.status, 400);
    assert(!JSON.stringify(response.body).includes("private-marker"));
  }
  assert.equal(reads, 0);
  assert.deepEqual(fixture.uploaded, []);
  assert.equal(fixture.writes(), 0);
});

void test("submission requires an active ward, stores it in the profile and returns the ward", async () => {
  const fixture = editFixture(null);
  const body = {
    name: "Supplier",
    certifications: [],
  };
  // Thiếu phường/xã bị chặn ở bước kiểm tra đầu vào (đồng bộ), trước mọi truy cập DB.
  assert.throws(
    () => fixture.service.submit(fixture.user, { ...body, locationId: null }),
    (error: unknown) =>
      error instanceof RequestValidationError &&
      error.fields.some((issue) => issue.field === "locationId"),
  );
  await assert.rejects(
    fixture.service.submit(fixture.user, {
      ...body,
      locationId: fixture.inactiveWardId,
    }),
    (error: unknown) =>
      error instanceof RequestValidationError &&
      error.fields.some((issue) => issue.field === "locationId"),
  );
  await assert.rejects(
    fixture.service.submit(fixture.user, {
      ...body,
      locationId: randomUUID(),
    }),
    (error: unknown) =>
      error instanceof RequestValidationError &&
      error.fields.some((issue) => issue.field === "locationId"),
  );
  assert.equal(fixture.writes(), 0);
  const result = await fixture.service.submit(fixture.user, body);
  assert.equal(result.profileData.locationId, fixture.wardId);
  assert.deepEqual(result.location, {
    id: fixture.wardId,
    code: "W-01",
    name: "Phường 1",
  });
});

// ---------------------------------------------------------------------------
// Unit test cho luồng nộp hồ sơ đăng ký theo ma trận UTCID (Condition/Confirm/Result).
// Mỗi UTC gửi một request HTTP thật tới `createOnboardingController(service).submit`
// gắn trên app Express tối giản + `globalErrorHandler`, nên lỗi được quan sát dưới dạng
// response HTTP trả về (không phải exception). Service dùng DB/storage/proof giả của
// `editFixture`; không gọi mạng ngoài, không cần PostgreSQL/Redis.
// Precondition chung: tài khoản UNVERIFIED chưa thuộc tổ chức, phường/xã đang hoạt động
// được chọn mặc định; `editFixture(null)` = chưa có hồ sơ (nộp lần đầu).
// ---------------------------------------------------------------------------
import type { TestContext } from "node:test";

type SubmitEnvelope = {
  success: boolean;
  statusCode: number;
  message: string;
  data?: {
    id: string;
    registrationID: string;
    requestType: string;
    status: string;
    accountStatus: string;
    rejectionReason: string | null;
    profileData: {
      name: string;
      email: string | null;
      certifications?: unknown[];
    };
  };
  error?: { code?: string; fields?: { field: string; message: string }[] };
};
const SUBMITTED = "Đã gửi hồ sơ; tài khoản chờ System Admin duyệt";
const INVALID_INPUT = "Thông tin chưa đúng. Kiểm tra lại.";

const supplierBody = (extra: Record<string, unknown> = {}) => ({
  name: "Công ty Thực phẩm ABC",
  email: "lienhe@abc.vn",
  certifications: [],
  ...extra,
});
const certificate = (no: string) => ({
  certificationType: "VSATTP",
  certificateNo: no,
  issuedDate: "2026-01-01",
  expiryDate: "2027-01-01",
});

/** POST JSON tới controller nộp hồ sơ; mặc định chọn phường/xã đang hoạt động. */
async function submitHttp(
  context: TestContext,
  fixture: ReturnType<typeof editFixture>,
  body: Record<string, unknown>,
  actor: SessionUser = fixture.user,
) {
  context.mock.method(console, "error", () => undefined);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.sessionUser = actor;
    next();
  });
  app.post(
    "/",
    onboardingUpload,
    createOnboardingController(fixture.onboarding).submit,
  );
  app.use(globalErrorHandler);
  const http = await startHttp(app);
  context.after(() => http.close());
  const response = await http.request("/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ locationId: fixture.wardId, ...body }),
  });
  return { status: response.status, body: response.body as SubmitEnvelope };
}
function expectCreated(response: Awaited<ReturnType<typeof submitHttp>>) {
  assert.equal(response.status, 201);
  assert.equal(response.body.success, true);
  assert.equal(response.body.statusCode, 201);
  assert.equal(response.body.message, SUBMITTED);
  assert(response.body.data);
  return response.body.data;
}
function expectFieldError(
  response: Awaited<ReturnType<typeof submitHttp>>,
  field: string,
  message: string,
) {
  assert.equal(response.status, 400);
  assert.equal(response.body.success, false);
  assert.equal(response.body.statusCode, 400);
  assert.equal(response.body.message, INVALID_INPUT);
  assert.equal(response.body.data, undefined);
  assert.deepEqual(response.body.error?.fields, [{ field, message }]);
}
function expectBusinessError(
  response: Awaited<ReturnType<typeof submitHttp>>,
  statusCode: number,
  message: string,
  code?: string,
) {
  assert.equal(response.status, statusCode);
  assert.equal(response.body.success, false);
  assert.equal(response.body.statusCode, statusCode);
  assert.equal(response.body.message, message);
  assert.equal(response.body.data, undefined);
  assert.deepEqual(response.body.error, code ? { code } : undefined);
}

void test("UTCID01 [N] submit: nhà cung cấp nộp lần đầu hợp lệ → 201 PENDING, cấp mã FP-RG, gửi 1 email", async (context) => {
  const fixture = editFixture(null);
  const data = expectCreated(
    await submitHttp(context, fixture, supplierBody()),
  );
  assert.equal(data.requestType, "SUPPLIER");
  assert.equal(data.status, "PENDING");
  assert.equal(data.accountStatus, "UNVERIFIED");
  assert.match(data.registrationID, /^FP-RG-[0-9]{5}$/);
  assert.equal(data.profileData.email, "lienhe@abc.vn");
  assert.equal(fixture.notifications.length, 1);
  assert.equal(fixture.writes(), 1);
});

void test("UTCID02 [N] submit: trường học nộp lần đầu hợp lệ → 201 PENDING, requestType SCHOOL", async (context) => {
  const fixture = editFixture(null);
  fixture.user.orgType = "SCHOOL";
  fixture.user.role = "SCHOOL_ADMINISTRATION";
  fixture.row.requestType = "SCHOOL";
  expectFieldError(
    await submitHttp(context, fixture, {
      name: "Trường Tiểu học A",
      code: "TH-A",
    }),
    "code",
    "Thông tin không hợp lệ",
  );
  assert.equal(fixture.writes(), 0);
  const data = expectCreated(
    await submitHttp(context, fixture, {
      name: "Trường Tiểu học A",
    }),
  );
  assert.equal(data.requestType, "SCHOOL");
  assert.equal(data.status, "PENDING");
  assert.equal(fixture.notifications.length, 1);
});

void test("UTCID03 [N] submit: nhà cung cấp kèm 1 chứng nhận hợp lệ → 201, lưu chứng nhận", async (context) => {
  const fixture = editFixture(null);
  const data = expectCreated(
    await submitHttp(
      context,
      fixture,
      supplierBody({ certifications: [certificate("VS-001")] }),
    ),
  );
  assert.equal(data.status, "PENDING");
  assert.deepEqual(data.profileData.certifications, [certificate("VS-001")]);
});

void test("UTCID04 [B] submit: tên dài đúng 255 ký tự → 201 hợp lệ", async (context) => {
  const fixture = editFixture(null);
  const name = "A".repeat(255);
  const data = expectCreated(
    await submitHttp(context, fixture, supplierBody({ name })),
  );
  assert.equal(data.profileData.name, name);
});

void test("UTCID05 [B] submit: tên dài 256 ký tự → 400 'Trường chỉ nhận tối đa 255 ký tự'", async (context) => {
  const fixture = editFixture(null);
  expectFieldError(
    await submitHttp(context, fixture, supplierBody({ name: "A".repeat(256) })),
    "name",
    "Trường chỉ nhận tối đa 255 ký tự",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID06 [A] submit: tên chỉ có khoảng trắng → 400 'Trường không được để trống'", async (context) => {
  const fixture = editFixture(null);
  expectFieldError(
    await submitHttp(context, fixture, supplierBody({ name: "   " })),
    "name",
    "Trường không được để trống",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID07 [A] submit: không chọn phường/xã → 400 'Vui lòng chọn phường/xã'", async (context) => {
  const fixture = editFixture(null);
  expectFieldError(
    await submitHttp(context, fixture, supplierBody({ locationId: null })),
    "locationId",
    "Vui lòng chọn phường/xã",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID08 [A] submit: phường/xã đã ngừng hoạt động → 400 'Địa bàn phải là phường/xã đang hoạt động'", async (context) => {
  const fixture = editFixture(null);
  expectFieldError(
    await submitHttp(
      context,
      fixture,
      supplierBody({ locationId: fixture.inactiveWardId }),
    ),
    "locationId",
    "Địa bàn phải là phường/xã đang hoạt động",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID09 [A] submit: email sai định dạng → 400 'Email liên hệ không hợp lệ'", async (context) => {
  const fixture = editFixture(null);
  expectFieldError(
    await submitHttp(context, fixture, supplierBody({ email: "abc" })),
    "email",
    "Email liên hệ không hợp lệ",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID10 [A] submit: trùng số chứng nhận → 400 'Số chứng nhận không được trùng trong hồ sơ'", async (context) => {
  const fixture = editFixture(null);
  expectFieldError(
    await submitHttp(
      context,
      fixture,
      supplierBody({
        certifications: [certificate("VS-001"), certificate("VS-001")],
      }),
    ),
    "certifications.1.certificateNo",
    "Số chứng nhận không được trùng trong hồ sơ",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID11 [B] submit: đúng 20 chứng nhận (tối đa) → 201 hợp lệ", async (context) => {
  const fixture = editFixture(null);
  const certifications = Array.from({ length: 20 }, (_, index) =>
    certificate(`VS-${index}`),
  );
  const data = expectCreated(
    await submitHttp(context, fixture, supplierBody({ certifications })),
  );
  assert.equal(data.profileData.certifications?.length, 20);
});

void test("UTCID12 [B] submit: 21 chứng nhận → 400 'Chứng nhận chỉ nhận tối đa 20 mục'", async (context) => {
  const fixture = editFixture(null);
  const certifications = Array.from({ length: 21 }, (_, index) =>
    certificate(`VS-${index}`),
  );
  expectFieldError(
    await submitHttp(context, fixture, supplierBody({ certifications })),
    "certifications",
    "Chứng nhận chỉ nhận tối đa 20 mục",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID13 [A] submit: tài khoản đã ACTIVE (không phải UNVERIFIED) → 403", async (context) => {
  const fixture = editFixture(null);
  expectBusinessError(
    await submitHttp(
      context,
      fixture,
      supplierBody(),
      // Ép kiểu có chủ đích: mô phỏng tài khoản đã kích hoạt gọi nhầm luồng nộp hồ sơ.
      { ...fixture.user, status: "ACTIVE" } as unknown as SessionUser,
    ),
    403,
    "Chỉ tài khoản chưa xác minh được nộp hồ sơ.",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID14 [A] submit: tài khoản đã thuộc một tổ chức → 409", async (context) => {
  const fixture = editFixture(null);
  expectBusinessError(
    await submitHttp(context, fixture, supplierBody(), {
      ...fixture.user,
      supplierId: randomUUID(),
    }),
    409,
    "Tài khoản đã thuộc một tổ chức.",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID15 [A] submit: hồ sơ PENDING sửa không kèm expectedUpdatedAt → 409 đang chờ duyệt", async (context) => {
  const fixture = editFixture("PENDING");
  expectBusinessError(
    await submitHttp(context, fixture, supplierBody()),
    409,
    "Hồ sơ đang chờ xét duyệt và không thể chỉnh sửa",
    "REGISTRATION_PENDING_LOCKED",
  );
  assert.equal(fixture.writes(), 0);
  assert.equal(fixture.notifications.length, 0);
});

void test("UTCID16 [A] submit: hồ sơ đã APPROVED → 409 không được chỉnh sửa", async (context) => {
  const fixture = editFixture("APPROVED");
  expectBusinessError(
    await submitHttp(
      context,
      fixture,
      supplierBody({ expectedUpdatedAt: fixture.row.updatedAt.toISOString() }),
    ),
    409,
    "Hồ sơ đã được duyệt và không còn được chỉnh sửa",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID17 [N] submit: hồ sơ REJECTED nộp lại hợp lệ → 201 về PENDING, giữ mã hồ sơ, gửi lại 1 email", async (context) => {
  const fixture = editFixture("REJECTED");
  const data = expectCreated(
    await submitHttp(
      context,
      fixture,
      supplierBody({ expectedUpdatedAt: fixture.row.updatedAt.toISOString() }),
    ),
  );
  assert.equal(data.id, fixture.row.id);
  assert.equal(data.registrationID, fixture.row.code);
  assert.equal(data.status, "PENDING");
  assert.equal(data.rejectionReason, null);
  assert.equal(fixture.writes(), 1);
  assert.equal(fixture.notifications.length, 1);
  assert.equal(fixture.notifications[0]?.registrationId, fixture.row.id);
});

void test("UTCID18 [A] submit: hồ sơ PENDING bị khóa trước khi tải tệp hoặc ghi dù expectedUpdatedAt đúng", async () => {
  const fixture = editFixture("PENDING");
  await assert.rejects(
    fixture.service.submit(fixture.user, retainedBody(fixture), [
      file("certificate_0"),
    ]),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.code === "REGISTRATION_PENDING_LOCKED" &&
      error.message === "Hồ sơ đang chờ xét duyệt và không thể chỉnh sửa",
  );
  assert.equal(fixture.writes(), 0);
  assert.deepEqual(fixture.uploaded, []);
  assert.deepEqual(fixture.removed, []);
  assert.equal(fixture.notifications.length, 0);
});

void test("UTCID19 [A] submit: hồ sơ REJECTED với expectedUpdatedAt cũ hơn bản hiện tại → 409", async (context) => {
  const fixture = editFixture("REJECTED");
  const stale = new Date(fixture.row.updatedAt.getTime() - 60_000);
  expectBusinessError(
    await submitHttp(
      context,
      fixture,
      supplierBody({ expectedUpdatedAt: stale.toISOString() }),
    ),
    409,
    "Hồ sơ đã thay đổi; tải lại trước khi chỉnh sửa",
  );
  assert.equal(fixture.writes(), 0);
  assert.equal(fixture.notifications.length, 0);
});

void test("UTCID20 [A] submit: chứng nhận có expiryDate trước issuedDate → 400 'Ngày hết hạn phải bằng hoặc sau ngày cấp'", async (context) => {
  const fixture = editFixture(null);
  expectFieldError(
    await submitHttp(
      context,
      fixture,
      supplierBody({
        certifications: [
          {
            ...certificate("VS-001"),
            issuedDate: "2026-06-01",
            expiryDate: "2026-05-31",
          },
        ],
      }),
    ),
    "certifications.0.expiryDate",
    "Ngày hết hạn phải bằng hoặc sau ngày cấp",
  );
  assert.equal(fixture.writes(), 0);
});

void test("UTCID21 [A] submit: body có trường lạ → 400 'Thông tin không hợp lệ'", async (context) => {
  const fixture = editFixture(null);
  expectFieldError(
    await submitHttp(context, fixture, supplierBody({ website: "abc.vn" })),
    "website",
    "Thông tin không hợp lệ",
  );
  assert.equal(fixture.writes(), 0);
});
