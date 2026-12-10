import assert from "node:assert/strict";
import test from "node:test";
import {
  appAction,
  appLink,
  renderLetterEmail,
  type LetterEmail,
} from "../src/utils/branded-email";
import {
  buildComplaintEmail,
  complaintPagePath,
} from "../src/utils/complaint-email";
import {
  buildProcessReminderEmail,
  type DueProcessReminder,
} from "../src/modules/school-time-window/process-reminder";
import { buildLotExpiryEmail } from "../src/modules/warehouse/lot-expiry-alert";

// Mọi email phải có nút dẫn vào web (link theo CLIENT_URL).
const ORIGIN = "https://app.foodprint.example";
const letter = (extra: Partial<LetterEmail> = {}): LetterEmail => ({
  title: "Tiêu đề",
  preheader: "Xem trước",
  greeting: "Kính gửi A,",
  intro: ["Nội dung"],
  ...extra,
});

function withClientUrl<T>(run: () => T): T {
  const before = process.env.CLIENT_URL;
  process.env.CLIENT_URL = ORIGIN;
  try {
    return run();
  } finally {
    if (before === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = before;
  }
}

void test("appLink / appAction ghép CLIENT_URL với đường dẫn của web", () =>
  withClientUrl(() => {
    assert.equal(
      appLink("/school/menu-approval"),
      `${ORIGIN}/school/menu-approval`,
    );
    assert.equal(appLink("school/overview"), `${ORIGIN}/school/overview`);
    assert.deepEqual(appAction("Mở", "/supplier/supply-orders"), {
      label: "Mở",
      url: `${ORIGIN}/supplier/supply-orders`,
    });
  }));

void test("email không khai báo nút vẫn có nút Mở FoodPrint tới trang chủ web", () =>
  withClientUrl(() => {
    const { html, text } = renderLetterEmail(letter());
    assert.match(
      html,
      /class="fp-btn" href="https:\/\/app\.foodprint\.example\/"/,
    );
    assert.match(html, />Mở FoodPrint</);
    assert.match(text, /Mở FoodPrint: https:\/\/app\.foodprint\.example\//);
  }));

void test("email có nút riêng thì dùng nút đó; action null thì không có nút", () =>
  withClientUrl(() => {
    const own = renderLetterEmail(
      letter({ action: appAction("Xem thực đơn", "/school/menu-planning") }),
    );
    assert.match(
      own.html,
      /href="https:\/\/app\.foodprint\.example\/school\/menu-planning"/,
    );
    assert.match(own.html, />Xem thực đơn</);
    assert.doesNotMatch(own.html, />Mở FoodPrint</);
    const none = renderLetterEmail(letter({ action: null }));
    assert.doesNotMatch(none.html, /class="fp-btn"/);
  }));

void test("link không phải http(s) bị bỏ, không rơi về nút mặc định", () => {
  const { html } = renderLetterEmail(
    letter({ action: { label: "Xấu", url: "javascript:alert(1)" } }),
  );
  assert.doesNotMatch(html, /class="fp-btn"/);
});

const reminder = (
  process: DueProcessReminder["process"],
  extra: Partial<DueProcessReminder> = {},
): DueProcessReminder => ({
  schoolId: "s",
  schoolName: "Trường A",
  process,
  schoolMealId: null,
  schoolMealName: null,
  minutesBefore: 30,
  occurrenceDate: new Date("2026-12-14T00:00:00.000Z"),
  minuteOfDay: 8 * 60,
  ...extra,
});

void test("email nhắc việc dẫn tới màn của từng quy trình", () =>
  withClientUrl(() => {
    const cases: [DueProcessReminder, string][] = [
      [reminder("MENU_SUBMISSION"), "/school/menu-planning"],
      [reminder("SUPPLY_REQUEST_BATCH_1"), "/school/ingredient-orders"],
      [reminder("SUPPLY_REQUEST_BATCH_2"), "/school/ingredient-orders"],
      [reminder("DELIVERY_RECEIPT_BATCH_1"), "/supplier/supply-orders"],
      [reminder("DELIVERY_RECEIPT_BATCH_2"), "/supplier/supply-orders"],
      [reminder("MEAL_ATTENDANCE"), "/school/daily-meal-confirmation"],
      [
        reminder("BATCH1_MEAL_ATTENDANCE", {
          attendanceMealDate: new Date("2026-12-15T00:00:00.000Z"),
        }),
        "/school/daily-meal-confirmation",
      ],
      [
        reminder("SUPPLY_REQUEST_BATCH_1", {
          weeklyRequestWeekStart: new Date("2026-12-21T00:00:00.000Z"),
        }),
        "/school/ingredient-orders",
      ],
      [reminder("MEAL"), "/"],
    ];
    for (const [item, path] of cases) {
      const { letter: mail } = buildProcessReminderEmail(item, "Nguyễn Văn A");
      assert.equal(mail.action?.url, `${ORIGIN}${path}`, item.process);
    }
  }));

void test("email khiếu nại mở thẳng trang đơn; thiếu appUrl thì không có nút", () => {
  assert.equal(complaintPagePath("MEAL", "c1"), "/school/meal-complaints/c1");
  assert.equal(
    complaintPagePath("AUTHORITY", "c2"),
    "/school/authority-complaints/c2",
  );
  assert.equal(complaintPagePath("MEAL"), "/");
  const base = {
    event: "CREATED" as const,
    kind: "MEAL" as const,
    code: "FP-MC-00001",
    title: "Suất ăn",
    description: "Nội dung",
    recipientName: "PH",
  };
  const withApp = buildComplaintEmail({
    ...base,
    appUrl: "https://app.foodprint.example/",
    complaintId: "abc",
  });
  assert.match(
    withApp.html,
    /href="https:\/\/app\.foodprint\.example\/school\/meal-complaints\/abc"/,
  );
  const without = buildComplaintEmail({ ...base, complaintId: "abc" });
  assert.doesNotMatch(without.html, /class="fp-btn"/);
});

void test("cảnh báo lô sắp hết hạn có nút tới màn kho", () => {
  const mail = buildLotExpiryEmail(
    { schoolId: "s", schoolName: "Trường A", lots: [] },
    new Date("2026-12-14T00:00:00.000Z"),
    "BQL",
    "https://app.foodprint.example/",
  );
  assert.equal(
    mail.action?.url,
    "https://app.foodprint.example/school/warehouse-management",
  );
  assert.equal(
    buildLotExpiryEmail(
      { schoolId: "s", schoolName: "Trường A", lots: [] },
      new Date("2026-12-14T00:00:00.000Z"),
      "BQL",
      null,
    ).action,
    null,
  );
});
