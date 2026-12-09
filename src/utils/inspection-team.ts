/**
 * specs/simplified-inspection-result: đoàn kiểm tra mới lưu trong cột có sẵn
 * `food_safety_inspections.team_description` dưới dạng chuỗi JSON mảng
 * `[{ fullName, jobTitle }]` (không thêm bảng). Đợt cũ lưu mô tả tự do.
 */
export type InspectionTeamMember = { fullName: string; jobTitle: string };

export type InspectionTeam = {
  /** Thành viên theo thứ tự nhập; đợt cũ trả `[]`. */
  members: InspectionTeamMember[];
  /** Mô tả tự do của đợt cũ; đoàn mới trả `null`. */
  teamDescription: string | null;
};

const isMember = (value: unknown): value is InspectionTeamMember =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { fullName?: unknown }).fullName === "string" &&
  typeof (value as { jobTitle?: unknown }).jobTitle === "string";

export function serializeInspectionTeam(
  members: readonly InspectionTeamMember[],
): string {
  return JSON.stringify(
    members.map((member) => ({
      fullName: member.fullName,
      jobTitle: member.jobTitle,
    })),
  );
}

/** Chuỗi JSON mảng thành viên hợp lệ → `members`; mọi giá trị khác là mô tả tự do của đợt cũ. */
export function parseInspectionTeam(stored: string): InspectionTeam {
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return { members: [], teamDescription: stored };
  }
  if (Array.isArray(value) && value.length > 0 && value.every(isMember))
    return {
      members: value.map((member) => ({
        fullName: member.fullName,
        jobTitle: member.jobTitle,
      })),
      teamDescription: null,
    };
  return { members: [], teamDescription: stored };
}
