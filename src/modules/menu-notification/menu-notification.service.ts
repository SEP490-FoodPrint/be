import { createHash } from "node:crypto";
import { readEmailConfig } from "../../config/email";
import { readPublicTraceOrigin } from "../../config/env";
import { getPrisma } from "../../utils/database";
import {
  calculateAcademicWeekNumber,
  getSchoolMonday,
} from "../../utils/date-time";
import { expandMenuHolidays } from "../../utils/menu-week";
import {
  menuNotificationRepository as repository,
  type MenuNotificationDb,
  type MenuEmailAudience,
} from "./menu-notification.repository";
import type {
  MenuDecisionNotificationRequestDTO,
  MenuSubmissionNotificationRequestDTO,
} from "./menu-notification.request.dto";
import type { MenuNotificationResultDTO } from "./menu-notification.response.dto";
import {
  readEmailLogoUrl,
  renderLetterEmail,
  type LetterEmail,
} from "../../utils/branded-email";

/**
 * Persist menu emails; the shared outbox worker sends only committed rows.
 * Provider outages never run inside the business transaction.
 */

type Logger = (message: string) => void;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const DAY_MS = 86400000;
const STALE_PENDING_MS = 48 * 3600000;
const ACTIVE_WEEK_PENDING_MS = 24 * 3600000;
const dmy = (date: Date) =>
  `${String(date.getUTCDate()).padStart(2, "0")}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${date.getUTCFullYear()}`;
const isoDate = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (date: Date, days: number) =>
  new Date(date.getTime() + days * DAY_MS);
/** Ngày hôm nay theo giờ Việt Nam (00:00 UTC của ngày đó). */
const vietnamDay = (now: Date) =>
  new Date(`${isoDate(new Date(now.getTime() + 7 * 3600000))}T00:00:00Z`);

/** Email đã cấu hình chưa (API key thật + địa chỉ gửi đã xác minh). */
export function emailConfigured(): boolean {
  try {
    readEmailConfig();
    return true;
  } catch {
    return false;
  }
}

function appLink(path: string): string | undefined {
  try {
    return `${readPublicTraceOrigin()}${path}`;
  } catch {
    return undefined;
  }
}

/** Người nhận: tài khoản đang hoạt động của trường có quyền tạo thực đơn, cộng người tạo thực đơn. */
export async function menuRecipients(
  db: MenuNotificationDb,
  schoolId: string,
  extraUserIds: string[] = [],
  audience: MenuEmailAudience = "NUTRITION",
) {
  const users = await repository.recipients(
    db,
    schoolId,
    audience,
    extraUserIds,
  );
  const seen = new Set<string>();
  return users.flatMap((user) => {
    const email = user.email;
    const key = email?.trim().toLowerCase();
    if (
      !key ||
      key.length > 254 ||
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(key) ||
      seen.has(key)
    )
      return [];
    seen.add(key);
    return [{ id: user.id, email: key, fullName: user.fullName }];
  });
}

async function queueToEach(
  recipients: { email: string; fullName: string }[],
  subject: string,
  build: (fullName: string) => LetterEmail,
  idempotencyKey: (email: string) => string,
  db: MenuNotificationDb,
) {
  const logoUrl = readEmailLogoUrl();
  let sent = 0;
  for (const recipient of recipients) {
    const { html, text } = renderLetterEmail(build(recipient.fullName), {
      logoUrl,
    });
    const result = await repository.queue(db, {
      menuEventKey: idempotencyKey(hash(recipient.email)),
      recipientEmail: recipient.email,
      subject: Array.from(subject).slice(0, 255).join(""),
      html,
      text,
    });
    sent += result.count;
  }
  return sent;
}

function menuScope(menu: {
  isSchoolWide: boolean;
  grades: { grade: { name: string } }[];
}) {
  if (menu.isSchoolWide) return "Toàn trường";
  return menu.grades.map((row) => row.grade.name).join(", ") || "Chưa gán khối";
}

/** Called inside the submitting school transaction; group one request by week. */
export async function queueMenuSubmissions(
  db: MenuNotificationDb,
  input: MenuSubmissionNotificationRequestDTO,
): Promise<MenuNotificationResultDTO> {
  if (!input.menuIds.length) return 0;
  const menus = await repository.menus(db, [...new Set(input.menuIds)]);
  const groups = new Map<string, typeof menus>();
  for (const menu of menus) {
    if (!menu.submittedAt) continue;
    const key = `${menu.schoolId}/${isoDate(menu.weekStartDate)}`;
    const group = groups.get(key) ?? [];
    group.push(menu);
    groups.set(key, group);
  }
  let queued = 0;
  for (const [scope, group] of groups) {
    group.sort((a, b) => a.id.localeCompare(b.id));
    const first = group[0];
    const versions = hash(
      group
        .map((menu) => `${menu.id}/${menu.submittedAt?.toISOString() ?? ""}`)
        .join("|"),
    );
    const resubmitted =
      input.resubmitted ||
      group.some((menu) => menu.menuReviewRecords.length > 0);
    const subject = resubmitted
      ? "[FoodPrint] Thực đơn đã chỉnh sửa và gửi duyệt lại"
      : "[FoodPrint] Có thực đơn mới chờ duyệt";
    const link = appLink("/school/menu-approval");
    queued += await queueToEach(
      await menuRecipients(db, first.schoolId, [], "BOARD"),
      subject,
      (fullName) => ({
        title: subject,
        preheader: subject,
        greeting: `Kính gửi ${fullName},`,
        intro: [
          resubmitted
            ? "Thực đơn đã được chỉnh sửa và gửi lại. Vui lòng xem phiên bản mới và nhận xét hoặc phê duyệt."
            : "Có thực đơn vừa được gửi. Vui lòng xem và nhận xét hoặc phê duyệt.",
        ],
        fields: [
          { label: "Trường", value: first.School.name },
          {
            label: "Tuần",
            value: `${dmy(first.weekStartDate)} – ${dmy(addDays(first.weekStartDate, 4))}`,
          },
        ],
        bullets: group.map(
          (menu) =>
            `${menu.title || "Thực đơn tuần"} — ${menuScope(menu)} — ${menu.User.fullName}`,
        ),
        ...(link
          ? { action: { label: "Xem và duyệt thực đơn", url: link } }
          : {}),
      }),
      (email) => `menu-submission/${scope}/${versions}/${email}`,
      db,
    );
  }
  return queued;
}

/** Persist decision emails inside the approval transaction, before commit. */
export async function notifyMenuDecision(
  weeklyMenuId: string,
  decision: MenuDecisionNotificationRequestDTO,
  dependencies: { db?: MenuNotificationDb } = {},
): Promise<MenuNotificationResultDTO> {
  const db = dependencies.db ?? (await getPrisma());
  const menu = await repository.menu(db, weeklyMenuId);
  if (!menu) return 0;
  const recipients = await menuRecipients(db, menu.schoolId, [
    menu.createdByUserId,
  ]);
  const week = `${dmy(menu.weekStartDate)} – ${dmy(addDays(menu.weekStartDate, 4))}`;
  const approved = decision.status === "APPROVED";
  const title = menu.title || "Thực đơn tuần";
  const subject = approved
    ? `[FoodPrint] Thực đơn đã được duyệt: ${title}`
    : `[FoodPrint] Ban Giám hiệu yêu cầu chỉnh sửa: ${title}`;
  const link = appLink(
    approved
      ? `/school/menu-planning?week=${isoDate(menu.weekStartDate)}`
      : `/school/menu-planning/create?week=${isoDate(menu.weekStartDate)}&mode=edit&menuId=${menu.id}`,
  );
  const reviewedAt = new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(decision.reviewedAt);
  const details = [
    { label: "Thực đơn", value: title },
    { label: "Tuần", value: week },
    { label: "Áp dụng", value: menuScope(menu) },
    { label: "Trường", value: menu.School.name },
    { label: "Người duyệt", value: decision.reviewerName || "Ban Giám hiệu" },
    { label: "Thời gian", value: reviewedAt },
  ];
  let queued = await queueToEach(
    recipients,
    subject,
    (fullName) =>
      approved
        ? {
            title: subject,
            preheader: `${title} (${week}) đã được Ban Giám hiệu duyệt.`,
            greeting: `Kính gửi ${fullName},`,
            intro: ["Ban Giám hiệu đã duyệt thực đơn tuần sau:"],
            fields: [
              ...details,
              ...(decision.feedback
                ? [
                    {
                      label: "Ghi chú của Ban Giám hiệu",
                      value: decision.feedback,
                      block: true,
                    },
                  ]
                : []),
            ],
            outro: [
              "Nhà bếp có thể bắt đầu lên kế hoạch nguyên liệu và chế biến theo thực đơn này.",
            ],
            ...(link ? { action: { label: "Xem thực đơn", url: link } } : {}),
          }
        : {
            title: subject,
            preheader: `${title} (${week}) cần chỉnh sửa theo nhận xét của Ban Giám hiệu.`,
            greeting: `Kính gửi ${fullName},`,
            intro: ["Thực đơn tuần sau chưa được Ban Giám hiệu duyệt:"],
            fields: [
              ...details,
              {
                label: "Nhận xét của Ban Giám hiệu",
                value:
                  decision.feedback || "Ban Giám hiệu không ghi lý do cụ thể.",
                block: true,
              },
            ],
            outro: [
              "Vui lòng chỉnh sửa theo nhận xét rồi gửi duyệt lại trước hạn chót.",
            ],
            ...(link ? { action: { label: "Sửa thực đơn", url: link } } : {}),
          },
    (email) =>
      `menu-decision/${menu.id}/${decision.status}/${decision.reviewedAt.getTime()}/${email}`,
    db,
  );
  if (approved) {
    const kitchenSubject = `[FoodPrint] Thực đơn đã duyệt, sẵn sàng lập kế hoạch: ${title}`;
    const kitchenLink = appLink("/school/menu");
    queued += await queueToEach(
      await menuRecipients(db, menu.schoolId, [], "KITCHEN"),
      kitchenSubject,
      (fullName) => ({
        title: kitchenSubject,
        preheader: kitchenSubject,
        greeting: `Kính gửi ${fullName},`,
        intro: [
          "Ban Giám hiệu đã duyệt thực đơn. Nhà bếp có thể lên kế hoạch nguyên liệu và chế biến.",
        ],
        fields: details,
        ...(kitchenLink
          ? { action: { label: "Xem thực đơn", url: kitchenLink } }
          : {}),
      }),
      (email) =>
        `menu-kitchen/${menu.id}/${decision.reviewedAt.getTime()}/${email}`,
      db,
    );
  }
  return queued;
}

type PendingMenuRow = Awaited<
  ReturnType<typeof repository.pendingMenus>
>[number];

async function queueBoardPendingReminder(
  db: MenuNotificationDb,
  input: {
    schoolId: string;
    schoolName: string;
    weekStartDate: Date;
    pending: PendingMenuRow[];
    today: Date;
    overdue: boolean;
  },
): Promise<number> {
  const subject = input.overdue
    ? "[FoodPrint] Nhắc duyệt thực đơn đang chờ xử lý"
    : "[FoodPrint] Nhắc xem và duyệt thực đơn tuần tới";
  const link = appLink("/school/menu-approval");
  return queueToEach(
    await menuRecipients(db, input.schoolId, [], "BOARD"),
    subject,
    (fullName) => ({
      title: subject,
      preheader: subject,
      greeting: `Kính gửi ${fullName},`,
      intro: [
        input.overdue
          ? "Có thực đơn đã gửi chờ duyệt lâu hoặc sắp đến tuần áp dụng. Vui lòng xem và nhận xét hoặc phê duyệt."
          : "Tuần tới còn thực đơn chờ xử lý. Vui lòng xem và nhận xét hoặc phê duyệt.",
      ],
      fields: [
        { label: "Trường", value: input.schoolName },
        {
          label: "Tuần",
          value: `${dmy(input.weekStartDate)} – ${dmy(addDays(input.weekStartDate, 4))}`,
        },
      ],
      bullets: input.pending.map(
        (menu) => `${menu.title || "Thực đơn"} (${menuScope(menu)})`,
      ),
      ...(link
        ? { action: { label: "Xem thực đơn chờ duyệt", url: link } }
        : {}),
    }),
    (email) =>
      `menu-reminder/${input.schoolId}/${isoDate(input.weekStartDate)}/board/${isoDate(input.today)}/${email}`,
    db,
  );
}

function isFullWeekHoliday(
  years: Awaited<ReturnType<typeof repository.academicYears>>,
  schoolId: string,
  monday: Date,
): boolean {
  const mondayIso = isoDate(monday);
  const friday = addDays(monday, 4);
  const fridayIso = isoDate(friday);
  return years.some((year) => {
    const endDate = (year as { endDate?: Date }).endDate;
    return (
      year.schoolId === schoolId &&
      year.startDate <= friday &&
      (!endDate || endDate >= monday) &&
      expandMenuHolidays(year.holidays, mondayIso, fridayIso).length >= 5
    );
  });
}

/**
 * Nhắc thực đơn tuần tới vào Thứ Sáu–Chủ nhật (sau 8h ICT) cho dinh dưỡng và Ban Giám hiệu,
 * đồng thời nhắc hằng ngày (sau 8h ICT) nếu thực đơn chờ duyệt lâu hoặc đã vào tuần áp dụng.
 */
export async function runMenuDeadlineReminders(
  now: Date = new Date(),
  dependencies: { db?: MenuNotificationDb } = {},
): Promise<MenuNotificationResultDTO> {
  if (new Date(now.getTime() + 7 * 3600000).getUTCHours() < 8) return 0;
  const today = vietnamDay(now);
  const weekday = today.getUTCDay(); // 0 = Chủ nhật
  const db = dependencies.db ?? (await getPrisma());
  const thisMonday = getSchoolMonday(today);
  const nextMonday = addDays(thisMonday, 7);
  const remindedBoardWeeks = new Set<string>();
  const closedWeeks = new Set<string>();
  let sent = 0;

  if ([5, 6, 0].includes(weekday)) {
    const deadline = addDays(nextMonday, -1);
    const daysLeft = Math.round(
      (deadline.getTime() - today.getTime()) / DAY_MS,
    );
    const years = await repository.academicYears(
      db,
      nextMonday,
      addDays(nextMonday, 4),
    );
    for (const year of years) {
      const weekKey = `${year.schoolId}/${isoDate(nextMonday)}`;
      const holidays = expandMenuHolidays(
        year.holidays,
        isoDate(nextMonday),
        isoDate(addDays(nextMonday, 4)),
      );
      if (holidays.length >= 5) {
        closedWeeks.add(weekKey);
        continue; // Cả tuần nghỉ: không cần thực đơn
      }
      const [grades, menus, school] = await Promise.all([
        repository.grades(db, year.schoolId),
        repository.weekMenus(db, year.schoolId, nextMonday),
        repository.school(db, year.schoolId),
      ]);
      const covered = new Set(
        menus.flatMap((menu) => menu.grades.map((row) => row.gradeId)),
      );
      const missing = menus.some((menu) => menu.isSchoolWide)
        ? []
        : grades
            .filter((grade) => !covered.has(grade.id))
            .map((grade) => grade.name);
      const unfinished = menus
        .filter(
          (menu) =>
            menu.status === "DRAFT" || menu.status === "REVISION_REQUIRED",
        )
        .map(
          (menu) =>
            `${menu.title || "Thực đơn"} (${menuScope(menu)}) – ${menu.status === "DRAFT" ? "bản nháp chưa gửi duyệt" : "cần chỉnh sửa theo BGH"}`,
        );
      const needCreate = menus.length === 0 || missing.length > 0;
      const pending = menus.filter(
        (menu) => menu.status === "PENDING_APPROVAL",
      );
      if (pending.length) {
        remindedBoardWeeks.add(weekKey);
        sent += await queueBoardPendingReminder(db, {
          schoolId: year.schoolId,
          schoolName: school?.name || "",
          weekStartDate: nextMonday,
          pending,
          today,
          overdue: false,
        });
      }
      if (!needCreate && !unfinished.length) continue;

      const weekNumber = calculateAcademicWeekNumber(
        nextMonday,
        year.startDate,
      );
      const week = `${dmy(nextMonday)} – ${dmy(addDays(nextMonday, 4))}`;
      const remaining =
        daysLeft <= 0 ? "hôm nay là hạn chót" : `còn ${daysLeft} ngày`;
      const recipients = await menuRecipients(db, year.schoolId);
      const subject = needCreate
        ? `[FoodPrint] Nhắc tạo thực đơn dinh dưỡng tuần ${weekNumber} (${remaining})`
        : `[FoodPrint] Nhắc hoàn thành và gửi duyệt thực đơn tuần ${weekNumber} (${remaining})`;
      const bullets = [
        ...(menus.length === 0
          ? ["Chưa có thực đơn nào cho tuần này"]
          : missing.map((name) => `${name}: chưa tạo thực đơn`)),
        ...unfinished,
      ];
      const link = appLink(
        `/school/menu-planning/create?week=${isoDate(nextMonday)}&mode=${needCreate ? "create" : "complete"}`,
      );
      sent += await queueToEach(
        recipients,
        subject,
        (fullName) => ({
          title: subject,
          preheader: `Thực đơn tuần ${week} cần tạo và gửi duyệt trước hết Chủ nhật ${dmy(deadline)}.`,
          greeting: `Kính gửi ${fullName},`,
          intro: [
            needCreate
              ? "Thực đơn của tuần tới chưa được tạo đầy đủ. Vui lòng tạo thực đơn và gửi Ban Giám hiệu duyệt trước hạn chót."
              : "Thực đơn của tuần tới chưa được gửi duyệt. Vui lòng hoàn thành và gửi Ban Giám hiệu duyệt trước hạn chót.",
          ],
          fields: [
            { label: "Tuần", value: `Tuần ${weekNumber} (${week})` },
            { label: "Trường", value: school?.name || "" },
            {
              label: "Hạn chót",
              value: `Hết Chủ nhật ${dmy(deadline)} (${remaining})`,
            },
          ],
          bullets,
          note: "Sau hạn chót, thực đơn tuần sẽ bị khoá chỉnh sửa trừ khi Ban Giám hiệu yêu cầu chỉnh sửa.",
          ...(link
            ? {
                action: {
                  label: needCreate ? "Tạo thực đơn" : "Hoàn thành thực đơn",
                  url: link,
                },
              }
            : {}),
        }),
        (email) =>
          `menu-reminder/${year.schoolId}/${isoDate(nextMonday)}/nutrition/${isoDate(today)}/${email}`,
        db,
      );
    }
  }

  const allPending = await repository.pendingMenus(db, addDays(thisMonday, -1));
  const stalePending = allPending.filter((menu) => {
    if (!menu.submittedAt) return false;
    const waitMs = now.getTime() - menu.submittedAt.getTime();
    return (
      waitMs >= STALE_PENDING_MS ||
      (menu.weekStartDate.getTime() <= thisMonday.getTime() &&
        waitMs >= ACTIVE_WEEK_PENDING_MS)
    );
  });
  if (!stalePending.length) return sent;

  const grouped = new Map<string, PendingMenuRow[]>();
  for (const menu of stalePending) {
    const key = `${menu.schoolId}/${isoDate(menu.weekStartDate)}`;
    if (closedWeeks.has(key) || remindedBoardWeeks.has(key)) continue;
    const list = grouped.get(key) ?? [];
    list.push(menu);
    grouped.set(key, list);
  }
  if (!grouped.size) return sent;

  const weekDates = [...grouped.values()].map((list) => list[0].weekStartDate);
  const minMonday = new Date(Math.min(...weekDates.map((d) => d.getTime())));
  const maxFriday = addDays(
    new Date(Math.max(...weekDates.map((d) => d.getTime()))),
    4,
  );
  const years = await repository.academicYears(db, minMonday, maxFriday);
  for (const group of grouped.values()) {
    group.sort((a, b) => a.id.localeCompare(b.id));
    const first = group[0];
    if (isFullWeekHoliday(years, first.schoolId, first.weekStartDate)) continue;
    sent += await queueBoardPendingReminder(db, {
      schoolId: first.schoolId,
      schoolName: first.School.name,
      weekStartDate: first.weekStartDate,
      pending: group,
      today,
      overdue: true,
    });
  }
  return sent;
}

/** Chạy nhắc hạn mỗi giờ; mỗi ngày gửi một lần sau 8 giờ sáng (giờ Việt Nam). */
export function startMenuReminderScheduler(
  dependencies: { intervalMs?: number; log?: Logger } = {},
) {
  const log = dependencies.log ?? console.warn;
  let lastRunDay = "";
  let running = false;
  const tick = () => {
    const now = new Date();
    const vn = new Date(now.getTime() + 7 * 3600000);
    const day = isoDate(vn);
    if (running || vn.getUTCHours() < 8 || lastRunDay === day) return;
    running = true;
    runMenuDeadlineReminders(now)
      .then(() => {
        lastRunDay = day;
      })
      .catch(() => log("Chưa chạy được nhắc hạn thực đơn, sẽ thử lại sau."))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, dependencies.intervalMs ?? 60 * 60 * 1000);
  tick();
  return () => clearInterval(timer);
}
