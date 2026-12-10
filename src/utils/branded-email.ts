/**
 * Giao diện email FoodPrint dạng lá thư (dùng cho mọi email của hệ thống): khung rộng tối đa 600px (680px
 * trên màn hình lớn), co theo màn hình và cao theo nội dung; logo + tên dự án căn giữa, lời chào, các trường
 * "Nhãn: giá trị" in đậm, khối mã OTP, danh sách, nút căn giữa (đầy khung trên điện thoại) và lời ký.
 * Dùng bảng + CSS inline (hiển thị đúng trên Gmail/Outlook) cùng media query cho điện thoại, máy tính bảng,
 * laptop và màn hình lớn. Mọi giá trị động đều được escape.
 */
import { readClientOrigin } from "../config/env";
import { cloudinaryImageUrl } from "./cloudinary";
import { EMAIL_LOGO_CID } from "./email-logo";

export const BRAND = {
  name: "FoodPrint",
  tagline: "Minh bạch bữa ăn học đường",
  primary: "#0a8066",
  primaryDark: "#065f4b",
  primarySoft: "#e8f5f1",
  text: "#0f172a",
  muted: "#64748b",
  border: "#e2e8f0",
  page: "#f1f5f4",
} as const;

/** Chiều rộng tối đa của khung thư (px) trên máy tính bảng và laptop; chiều cao theo nội dung. */
export const EMAIL_WIDTH = 600;
/** Chiều rộng tối đa trên màn hình lớn (từ 1024px). */
export const EMAIL_WIDTH_WIDE = 680;

/** Media query: điện thoại (≤480px) thu gọn lề, chữ; màn hình lớn (≥1024px) khung rộng hơn, chữ to hơn. */
const RESPONSIVE_CSS = `
@media only screen and (max-width:480px){
  .fp-outer{padding:12px 8px !important;}
  .fp-card{padding:24px 18px 20px !important;border-radius:14px !important;}
  .fp-p{font-size:15px !important;}
  .fp-brand{font-size:21px !important;}
  .fp-code{font-size:26px !important;letter-spacing:0.2em !important;}
  .fp-btn-table{width:100% !important;}
  .fp-btn{display:block !important;min-width:0 !important;padding:14px 12px !important;}
}
@media only screen and (min-width:1024px){
  .fp-frame{max-width:${EMAIL_WIDTH_WIDE}px !important;}
  .fp-card{padding:44px 52px 40px !important;}
  .fp-p{font-size:17px !important;}
  .fp-btn{font-size:17px !important;}
}`;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const multiline = (value: string) =>
  escapeHtml(value).replace(/\r?\n/g, "<br />");

function safeUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * Public ID ảnh logo trên Cloudinary (folder `foodprint/logo`, tên hiển thị `logo_foodprint`);
 * Cloudinary tự sinh public ID khi upload nên khác tên hiển thị.
 */
export const EMAIL_LOGO_CLOUDINARY_ID = "logo_ko2iaa";

/**
 * Link logo cho email: `EMAIL_LOGO_URL` (https) nếu có, sau đó logo trên Cloudinary (80×80 PNG cho
 * màn hình retina, hiển thị 40px); chưa cấu hình `CLOUDINARY_CLOUD_NAME` thì `null` → logo nhúng inline.
 */
export function readEmailLogoUrl(
  source: NodeJS.ProcessEnv = process.env,
): string | null {
  const url = safeUrl(source.EMAIL_LOGO_URL?.trim());
  if (url && url.startsWith("https://")) return url;
  return cloudinaryImageUrl(
    EMAIL_LOGO_CLOUDINARY_ID,
    { width: 80, height: 80, format: "png" },
    source,
  );
}

/** Trang chủ giao diện web FoodPrint (cổng FE, `CLIENT_URL`) cho nút trong email; cấu hình sai thì `null` (email bỏ nút). */
export function readEmailAppUrl(): string | null {
  try {
    return `${readClientOrigin()}/`;
  } catch {
    return null;
  }
}

/**
 * Link tới một màn của web FoodPrint (gốc `CLIENT_URL` + đường dẫn FE, ví dụ `/school/menu-approval`);
 * cấu hình `CLIENT_URL` sai thì `null` (email bỏ nút).
 */
export function appLink(path: string): string | null {
  try {
    return `${readClientOrigin()}${path.startsWith("/") ? path : `/${path}`}`;
  } catch {
    return null;
  }
}

/** Nút đích tới màn `path` (mặc định trang chủ); thiếu `CLIENT_URL` hợp lệ thì `null` (email không có nút). */
export function appAction(
  label: string,
  path = "/",
): { label: string; url: string } | null {
  const url = appLink(path);
  return url ? { label, url } : null;
}

/** Một trường thông tin trong thư: nhãn in đậm; `block` đặt giá trị xuống dòng (nội dung dài). */
export interface LetterField {
  label: string;
  value: string;
  block?: boolean;
}

/** Nội dung một email dạng lá thư. */
export interface LetterEmail {
  /** Tiêu đề trang HTML (không hiển thị trong thân thư). */
  title: string;
  /** Dòng xem trước hiện trong hộp thư (ẩn trong thân email). */
  preheader: string;
  greeting: string;
  intro: string[];
  /** Mã dùng một lần (OTP) hiển thị lớn, căn giữa, ngay sau phần mở đầu. */
  code?: { label: string; value: string; note?: string };
  fields?: LetterField[];
  /** Danh sách gạch đầu dòng, ví dụ các khối chưa tạo thực đơn. */
  bullets?: string[];
  outro?: string[];
  /** Dòng phụ nhỏ, màu nhạt, ngay trên nút. */
  note?: string;
  /**
   * Nút dẫn vào web. Bỏ trống: tự thêm nút "Mở FoodPrint" tới trang chủ web (`CLIENT_URL`) để mọi email đều có đường vào
   * web; `null`: không có nút. Nên truyền `appLink(...)` tới đúng màn liên quan.
   */
  action?: { label: string; url: string } | null;
}

export function renderLetterEmail(
  email: LetterEmail,
  options: { logoUrl?: string | null; year?: number } = {},
): { html: string; text: string } {
  const year = options.year ?? new Date().getFullYear();
  const action =
    email.action === undefined
      ? (() => {
          const url = readEmailAppUrl();
          return url ? { label: "Mở FoodPrint", url } : null;
        })()
      : email.action;
  const actionUrl = safeUrl(action?.url);
  // Link logo (Cloudinary / `EMAIL_LOGO_URL`) từ `readEmailLogoUrl`; không có thì nhúng inline (`cid:`, mailer đính kèm).
  const logoSrc = options.logoUrl
    ? escapeHtml(options.logoUrl)
    : `cid:${EMAIL_LOGO_CID}`;
  const paragraphStyle = `margin:0 0 16px;font-size:16px;line-height:1.65;color:${BRAND.text};`;
  const paragraph = (value: string) =>
    `<p class="fp-p" style="${paragraphStyle}">${multiline(value)}</p>`;
  const fieldsHtml = (email.fields ?? [])
    .map(
      (field) =>
        `<p class="fp-p" style="${paragraphStyle}"><strong>${escapeHtml(field.label)}:</strong>${field.block ? "<br />" : " "}${multiline(field.value)}</p>`,
    )
    .join("");
  const codeHtml = email.code
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px;">
            <tr><td align="center" style="padding:20px 16px;background:${BRAND.primarySoft};border-radius:12px;">
              <div style="font-size:13px;font-weight:700;color:${BRAND.muted};">${escapeHtml(email.code.label)}</div>
              <div class="fp-code" style="margin-top:8px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:34px;line-height:1.2;font-weight:800;letter-spacing:0.3em;color:${BRAND.primaryDark};">${escapeHtml(email.code.value)}</div>
              ${email.code.note ? `<div style="margin-top:8px;font-size:13px;line-height:1.5;color:${BRAND.muted};">${escapeHtml(email.code.note)}</div>` : ""}
            </td></tr>
          </table>`
    : "";
  const bulletsHtml = email.bullets?.length
    ? `<ul class="fp-p" style="margin:0 0 16px;padding-left:22px;font-size:16px;line-height:1.65;color:${BRAND.text};">${email.bullets.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
    : "";
  const actionHtml =
    actionUrl && action
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 22px;">
            <tr><td align="center">
              <table role="presentation" class="fp-btn-table" cellpadding="0" cellspacing="0" style="margin:0 auto;">
                <tr><td align="center" bgcolor="${BRAND.primary}" style="border-radius:12px;background:${BRAND.primary};">
                  <a class="fp-btn" href="${escapeHtml(actionUrl)}" target="_blank" rel="noopener" style="display:inline-block;min-width:260px;padding:15px 32px;font-size:16px;font-weight:700;line-height:1.4;color:#ffffff;text-decoration:none;border-radius:12px;text-align:center;">${escapeHtml(action.label)}</a>
                </td></tr>
              </table>
            </td></tr>
          </table>`
      : "";

  const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="x-apple-disable-message-reformatting" />
<style>${RESPONSIVE_CSS}</style>
<title>${escapeHtml(email.title)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.page};font-family:'Inter','Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${BRAND.text};">
  <div style="display:none;mso-hide:all;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(email.preheader)}</div>
  <table role="presentation" class="fp-outer" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.page};padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" class="fp-frame" width="${EMAIL_WIDTH}" cellpadding="0" cellspacing="0" style="width:100%;max-width:${EMAIL_WIDTH}px;">
        <tr><td class="fp-card" style="background:#ffffff;border:1px solid ${BRAND.border};border-radius:16px;padding:36px 40px 32px;">
          <table role="presentation" align="center" cellpadding="0" cellspacing="0" style="margin:0 auto 28px;"><tr>
            <td style="vertical-align:middle;"><img src="${logoSrc}" width="48" height="48" alt="${BRAND.name}" style="display:block;width:48px;height:48px;border:0;" /></td>
            <td style="vertical-align:middle;padding-left:12px;">
              <div class="fp-brand" style="font-size:24px;line-height:1.15;font-weight:800;color:${BRAND.primaryDark};letter-spacing:-0.01em;">${BRAND.name}</div>
              <div style="font-size:12px;line-height:1.4;color:${BRAND.muted};">${BRAND.tagline}</div>
            </td>
          </tr></table>
          ${paragraph(email.greeting)}
          ${email.intro.map(paragraph).join("")}
          ${codeHtml}
          ${fieldsHtml}
          ${bulletsHtml}
          ${(email.outro ?? []).map(paragraph).join("")}
          ${email.note ? `<p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:${BRAND.muted};">${multiline(email.note)}</p>` : ""}
          ${actionHtml}
          <p class="fp-p" style="margin:0;font-size:16px;line-height:1.65;color:${BRAND.text};">Trân trọng,<br />${BRAND.name}.</p>
        </td></tr>
        <tr><td style="padding:20px 8px;text-align:center;font-size:12px;line-height:1.6;color:${BRAND.muted};">
          Email tự động từ hệ thống ${BRAND.name}, vui lòng không trả lời email này.<br />
          &copy; ${year} ${BRAND.name} · ${BRAND.tagline}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const text = [
    email.greeting,
    "",
    ...email.intro.flatMap((item) => [item, ""]),
    ...(email.code
      ? [
          `${email.code.label}: ${email.code.value}`,
          ...(email.code.note ? [email.code.note] : []),
          "",
        ]
      : []),
    ...(email.fields ?? []).flatMap((field) => [
      field.block
        ? `${field.label}:\n${field.value}`
        : `${field.label}: ${field.value}`,
      "",
    ]),
    ...(email.bullets?.length
      ? [...email.bullets.map((item) => `- ${item}`), ""]
      : []),
    ...(email.outro ?? []).flatMap((item) => [item, ""]),
    ...(email.note ? [email.note, ""] : []),
    ...(actionUrl && action ? [`${action.label}: ${actionUrl}`, ""] : []),
    "Trân trọng,",
    `${BRAND.name}.`,
    "",
    `Email tự động từ hệ thống ${BRAND.name}, vui lòng không trả lời.`,
  ].join("\n");

  return { html, text };
}
