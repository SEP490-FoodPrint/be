export type MenuDecisionNotificationRequestDTO = {
  status: "APPROVED" | "REVISION_REQUIRED";
  feedback?: string | null;
  reviewerName?: string | null;
  reviewedAt: Date;
};

export type MenuSubmissionNotificationRequestDTO = {
  menuIds: string[];
  resubmitted?: boolean;
};
