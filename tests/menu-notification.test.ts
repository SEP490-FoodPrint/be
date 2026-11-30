import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client";
import { renderLetterEmail } from "../src/utils/branded-email";
import {
  menuRecipients,
  notifyMenuDecision,
  queueMenuSubmissions,
  runMenuDeadlineReminders,
} from "../src/modules/menu-notification/menu-notification.service";
import { processEmailOutbox } from "../src/utils/email-outbox";

const SCHOOL = "11111111-1111-4111-8111-111111111111";
const MENU = "22222222-2222-4222-8222-222222222222";
const version = new Date("2026-11-20T03:00:00Z");
type Row = Record<string, unknown>;
// Evaluate bounded Prisma filter operators to exercise recipient/claim behavior.
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (key === "AND")
      return (Array.isArray(value) ? value : [value]).every((item) =>
        matches(row, item as Row),
      );
    if (key === "OR")
      return (value as Row[]).some((item) => matches(row, item));
    const actual = row[key];
    if (value === null || typeof value !== "object" || value instanceof Date)
      return value instanceof Date && actual instanceof Date
        ? +value === +actual
        : actual === value;
    const condition = value as Row;
    if ("in" in condition) return (condition.in as unknown[]).includes(actual);
    if ("lt" in condition) return (actual as number) < (condition.lt as number);
    if ("gt" in condition) return (actual as number) > (condition.gt as number);
    if ("some" in condition)
      return (actual as Row[]).some((item) =>
        matches(item, condition.some as Row),
      );
    if ("none" in condition)
      return !(actual as Row[]).some((item) =>
        matches(item, condition.none as Row),
      );
    return !!actual && matches(actual as Row, condition);
  });
}
function user(
  id: string,
  roleCode: string,
  permissions: string[],
  extra: Row = {},
) {
  return {
    id,
    schoolId: SCHOOL,
    status: "ACTIVE",
    roleCode,
    email: `${id}@example.com`,
    fullName: id,
    Role: {
      type: "SCHOOL",
      rolePermissions: permissions.map((code) => ({
        permission: { code, isActive: true },
      })),
    },
    permissionDenials: [],
    ...extra,
  };
}
type Email = {
  menuEventKey: string;
  recipientEmail: string;
  subject: string;
  text: string;
  html: string;
};
function harness() {
  const menus = [
    {
      id: MENU,
      title: "Thực đơn tuần 12",
      schoolId: SCHOOL,
      weekStartDate: new Date("2026-11-23"),
      submittedAt: version,
      status: "PENDING_APPROVAL",
      isSchoolWide: false,
      createdByUserId: "nutrition",
      School: { name: "Trường Minh Khai" },
      User: { fullName: "Người lập" },
      grades: [{ gradeId: "g1", grade: { name: "Khối 1" } }],
      menuReviewRecords: [] as { id: string }[],
    },
  ];
  const users = [
    user("board", "SCHOOL_MANAGEMENT_BOARD", [
      "menu.view",
      "menu.approve",
      "menu.review",
    ]),
    user("nutrition", "SCHOOL_NUTRITION_OFFICER", ["menu.view", "menu.create"]),
    user("kitchen", "SCHOOL_KITCHEN_STAFF", ["menu.view"]),
  ];
  const emails = new Map<string, Email>();
  const db = {
    weeklyMenu: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(menus.find((menu) => menu.id === where.id) ?? null),
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(
          menus.filter((menu) => matches(menu as unknown as Row, where)),
        ),
    },
    user: {
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(users.filter((row) => matches(row, where))),
    },
    emailOutbox: {
      createMany: ({
        data,
        skipDuplicates,
      }: {
        data: Email[];
        skipDuplicates: boolean;
      }) => {
        assert.equal(skipDuplicates, true);
        let count = 0;
        for (const row of data) {
          assert.ok(row.menuEventKey.length <= 255);
          if (!emails.has(row.menuEventKey)) {
            emails.set(row.menuEventKey, row);
            count++;
          }
        }
        return Promise.resolve({ count });
      },
    },
    schoolAcademicYear: {
      findMany: () =>
        Promise.resolve([
          { schoolId: SCHOOL, startDate: new Date("2026-09-07"), holidays: [] },
        ]),
    },
    school: { findUnique: () => Promise.resolve({ name: "Trường Minh Khai" }) },
  } as unknown as PrismaClient;
  return { db, emails, menus, users };
}
void test("branded email escapes feedback and excludes unsafe links", () => {
  const { html } = renderLetterEmail({
    title: "Thực đơn",
    preheader: "Thực đơn",
    greeting: "Kính gửi A,",
    intro: ["<script>x</script>"],
    action: { label: "Xem", url: "javascript:alert(1)" },
  });
  assert.match(html, /FoodPrint/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>|javascript:/);
});
void test("submission groups grades per recipient; repeats and concurrent enqueue are deduplicated", async () => {
  const h = harness();
  h.menus.push({
    ...h.menus[0],
    id: "other-menu",
    grades: [{ gradeId: "g2", grade: { name: "Khối 2" } }],
  });
  const input = { menuIds: h.menus.map((menu) => menu.id) };
  const counts = await Promise.all([
    queueMenuSubmissions(h.db, input),
    queueMenuSubmissions(h.db, { menuIds: [...input.menuIds].reverse() }),
  ]);
  assert.equal(
    counts.reduce((a, b) => a + b),
    1,
  );
  const mail = [...h.emails.values()][0];
  assert.equal(mail.recipientEmail, "board@example.com");
  assert.match(mail.subject, /mới chờ duyệt/);
  assert.match(mail.text, /Khối 1/);
  assert.match(mail.text, /Khối 2/);
  assert.match(mail.text, /Người lập/);
  assert.equal(await queueMenuSubmissions(h.db, input), 0);
  h.menus[0].submittedAt = new Date(+version + 1);
  assert.equal(
    await queueMenuSubmissions(h.db, { ...input, resubmitted: true }),
    1,
  );
  assert.match([...h.emails.values()][1].subject, /chỉnh sửa/);
});
void test("drafts, missing IDs and empty groups never queue submissions", async () => {
  const h = harness();
  h.menus[0].status = "DRAFT";
  for (const menuIds of [[], [MENU], ["missing"]])
    assert.equal(await queueMenuSubmissions(h.db, { menuIds }), 0);
  assert.equal(h.emails.size, 0);
});
void test("recipient scope excludes foreign, inactive, denied and non-board accounts", async () => {
  const h = harness();
  h.users.push(
    user("foreign", "SCHOOL_MANAGEMENT_BOARD", ["menu.view", "menu.approve"], {
      schoolId: "another",
    }),
    user("inactive", "SCHOOL_MANAGEMENT_BOARD", ["menu.view", "menu.approve"], {
      status: "INACTIVE",
    }),
    user(
      "denied-view",
      "SCHOOL_MANAGEMENT_BOARD",
      ["menu.view", "menu.approve"],
      {
        permissionDenials: [
          { schoolId: SCHOOL, permission: { code: "menu.view" } },
        ],
      },
    ),
    user(
      "denied-decision",
      "SCHOOL_MANAGEMENT_BOARD",
      ["menu.view", "menu.review"],
      {
        permissionDenials: [
          { schoolId: SCHOOL, permission: { code: "menu.review" } },
        ],
      },
    ),
    user("no-decision", "SCHOOL_MANAGEMENT_BOARD", ["menu.view"]),
    user("wrong-role", "SCHOOL_KITCHEN_STAFF", ["menu.view", "menu.approve"]),
  );
  assert.deepEqual(
    (await menuRecipients(h.db, SCHOOL, [], "BOARD")).map((row) => row.id),
    ["board"],
  );
});
void test("recipient addresses normalize, dedupe and reject invalid emails", async () => {
  const h = harness();
  h.users.push(
    user("duplicate", "SCHOOL_MANAGEMENT_BOARD", ["menu.view", "menu.review"], {
      email: " BOARD@example.com ",
    }),
    user("invalid", "SCHOOL_MANAGEMENT_BOARD", ["menu.view", "menu.review"], {
      email: "invalid",
    }),
  );
  assert.equal(await queueMenuSubmissions(h.db, { menuIds: [MENU] }), 1);
});
async function withTraceOrigin<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env.PUBLIC_TRACE_ORIGIN;
  process.env.PUBLIC_TRACE_ORIGIN = "https://foodprint.example.test";
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.PUBLIC_TRACE_ORIGIN;
    else process.env.PUBLIC_TRACE_ORIGIN = previous;
  }
}

void test("revision feedback goes to nutrition; approval also queues kitchen", async () => {
  await withTraceOrigin(async () => {
    const h = harness();
    assert.equal(
      await notifyMenuDecision(
        MENU,
        {
          status: "REVISION_REQUIRED",
          feedback: "Thay món <tôm>",
          reviewedAt: version,
        },
        { db: h.db },
      ),
      1,
    );
    const revision = [...h.emails.values()][0];
    assert.equal(revision.recipientEmail, "nutrition@example.com");
    assert.match(revision.html, /Thay món &lt;tôm&gt;/);
    assert.match(
      revision.html,
      new RegExp(
        `/school/menu-planning/create\\?week=2026-11-23&amp;mode=edit&amp;menuId=${MENU}`,
      ),
    );
    assert.equal(
      await notifyMenuDecision(
        MENU,
        { status: "APPROVED", reviewedAt: new Date(+version + 1) },
        { db: h.db },
      ),
      2,
    );
    assert.equal(
      await notifyMenuDecision(
        MENU,
        { status: "APPROVED", reviewedAt: new Date(+version + 1) },
        { db: h.db },
      ),
      0,
    );
    assert.equal(
      [...h.emails.values()].filter(
        (mail) => mail.recipientEmail === "kitchen@example.com",
      ).length,
      1,
    );
  });
});
void test("reminders run Friday-Sunday after 08:00 Vietnam and remind pending board", async () => {
  const h = harness();
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-19T03:00:00Z"), {
      db: h.db,
    }),
    0,
  );
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-20T00:59:59Z"), {
      db: h.db,
    }),
    0,
  );
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-20T01:00:00Z"), {
      db: h.db,
    }),
    1,
  );
  assert.equal([...h.emails.values()][0].recipientEmail, "board@example.com");
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-20T05:00:00Z"), {
      db: h.db,
    }),
    0,
  );
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-21T01:00:00Z"), {
      db: h.db,
    }),
    1,
  );
});
void test("FR-015: Friday-Sunday sends no nutrition reminder for missing, draft or revision menus", async () => {
  const h = harness();
  const menu = h.menus.pop()!;
  // Tuần tới chưa có thực đơn: trước đây gửi "Nhắc tạo thực đơn dinh dưỡng".
  for (const now of [
    "2026-11-20T03:00:00Z",
    "2026-11-21T03:00:00Z",
    "2026-11-22T03:00:00Z",
  ])
    assert.equal(
      await runMenuDeadlineReminders(new Date(now), { db: h.db }),
      0,
    );
  h.menus.push({ ...menu, status: "DRAFT" });
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-20T03:00:00Z"), {
      db: h.db,
    }),
    0,
  );
  h.menus[0].status = "REVISION_REQUIRED";
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-21T03:00:00Z"), {
      db: h.db,
    }),
    0,
  );
  assert.equal(h.emails.size, 0);
});
void test("FR-015: Friday-Sunday still reminds the board about pending menus while nutrition gets nothing", async () => {
  const h = harness();
  // Cùng tuần tới có một bản nháp: trước đây dinh dưỡng cũng nhận "Nhắc hoàn thành và gửi duyệt".
  h.menus.push({
    ...h.menus[0],
    id: "33333333-3333-4333-8333-333333333333",
    title: "Bản nháp khối 2",
    status: "DRAFT",
    grades: [{ gradeId: "g2", grade: { name: "Khối 2" } }],
  });
  for (const [index, now] of [
    "2026-11-20T03:00:00Z",
    "2026-11-21T03:00:00Z",
    "2026-11-22T03:00:00Z",
  ].entries()) {
    assert.equal(
      await runMenuDeadlineReminders(new Date(now), { db: h.db }),
      1,
    );
    assert.equal(h.emails.size, index + 1);
  }
  for (const mail of h.emails.values()) {
    assert.equal(mail.recipientEmail, "board@example.com");
    assert.match(
      mail.menuEventKey,
      /^menu-reminder\/[^/]+\/2026-11-23\/board\//,
    );
    assert.doesNotMatch(mail.subject, /Nhắc tạo|Nhắc hoàn thành/);
  }
});
void test("closed school weeks have no reminders", async (t) => {
  const h = harness();
  t.mock.method(
    h.db.schoolAcademicYear,
    "findMany",
    () =>
      Promise.resolve([
        {
          schoolId: SCHOOL,
          startDate: new Date("2026-09-07"),
          holidays: [23, 24, 25, 26, 27].map((day) => ({
            date: `2026-11-${day}`,
          })),
        },
      ]) as never,
  );
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-20T03:00:00Z"), {
      db: h.db,
    }),
    0,
  );
});
void test("board gets daily overdue reminders on weekdays once pending passes threshold", async () => {
  const h = harness();
  // < 48h on future week (submitted Nov 20 03:00Z, checked Thu Nov 19 or Mon Nov 23? Let's test Mon Nov 23: >= 48h AND current active week!)
  h.menus[0].weekStartDate = new Date("2026-11-30");
  // Wait 24h on future week (Sat Nov 21 03:00Z would run Fri-Sun loop; check Tue Nov 24? Let's test Mon Nov 23 after > 48h vs < 48h):
  h.menus[0].submittedAt = new Date("2026-11-22T02:00:00Z"); // 25h old on Mon Nov 23 03:00Z -> < 48h for next week -> 0
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-23T03:00:00Z"), {
      db: h.db,
    }),
    0,
  );
  // Same age (25h) when already in current week (Mon Nov 23) -> >= 24h triggers reminder
  h.menus[0].weekStartDate = new Date("2026-11-23");
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-23T03:00:00Z"), {
      db: h.db,
    }),
    1,
  );
  // >= 48h on next week (Mon Nov 23 submitted, Thu Nov 26 checked) -> sends overdue reminder once per day
  const h2 = harness();
  h2.menus[0].weekStartDate = new Date("2026-11-30");
  h2.menus[0].submittedAt = new Date("2026-11-24T01:00:00Z");
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-26T02:00:00Z"), {
      db: h2.db,
    }),
    1,
  );
  assert.match([...h2.emails.values()][0].subject, /chờ xử lý/);
  assert.equal(
    await runMenuDeadlineReminders(new Date("2026-11-26T06:00:00Z"), {
      db: h2.db,
    }),
    0,
  );
});
function outboxHarness(source: "menu" | "registration" | "complaint" = "menu") {
  const row = {
    id: MENU,
    menuEventKey: source === "menu" ? "menu-event" : null,
    complaintId: source === "complaint" ? MENU : null,
    recipientEmail: "board@example.com",
    subject: "s",
    text: "t",
    html: "h",
    status: "PENDING",
    attempts: 0,
    firstAttemptAt: null as Date | null,
    lockedUntil: null as Date | null,
  };
  const db = {
    emailOutbox: {
      findUnique: () => Promise.resolve({ ...row }),
      findUniqueOrThrow: () => Promise.resolve({ ...row }),
      updateMany: ({ where, data }: { where: Row; data: Row }) => {
        if (!matches(row, where)) return Promise.resolve({ count: 0 });
        for (const [key, value] of Object.entries(data)) {
          if (key === "attempts" && typeof value === "object")
            row.attempts += (value as { increment: number }).increment;
          else Object.assign(row, { [key]: value });
        }
        return Promise.resolve({ count: 1 });
      },
    },
  } as unknown as PrismaClient;
  return { db, row };
}
void test("outbox retries same provider key and stops after acceptance", async () => {
  const h = outboxHarness();
  const keys: (string | undefined)[] = [];
  await assert.rejects(
    processEmailOutbox(h.db, MENU, (mail) => {
      keys.push(mail.idempotencyKey);
      return Promise.reject(new Error("network"));
    }),
  );
  assert.equal(h.row.status, "PENDING");
  assert.equal(h.row.attempts, 1);
  await processEmailOutbox(h.db, MENU, (mail) => {
    keys.push(mail.idempotencyKey);
    return Promise.resolve({ id: "provider-id" });
  });
  assert.equal(h.row.status, "ACCEPTED");
  assert.equal(h.row.attempts, 2);
  await processEmailOutbox(h.db, MENU, () => {
    throw new Error("must not send accepted email");
  });
  assert.deepEqual(keys, [`menu-email/${MENU}`, `menu-email/${MENU}`]);
});
void test("outbox stops after five failures and retains legacy source namespaces", async () => {
  const h = outboxHarness();
  for (let i = 0; i < 5; i++)
    await assert.rejects(
      processEmailOutbox(h.db, MENU, () =>
        Promise.reject(new Error("offline")),
      ),
    );
  assert.equal(h.row.status, "FAILED");
  assert.equal(h.row.attempts, 5);
  await processEmailOutbox(h.db, MENU, () => {
    throw new Error("must not retry exhausted email");
  });
  for (const source of ["registration", "complaint"] as const) {
    const old = outboxHarness(source);
    await processEmailOutbox(old.db, MENU, (mail) => {
      assert.equal(
        mail.idempotencyKey,
        `${source === "registration" ? "registration-review" : "complaint-email"}/${MENU}`,
      );
      return Promise.resolve({ id: "provider-id" });
    });
  }
});
