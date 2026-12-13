export interface SchoolAlertListItemDTO {
  id: string;
  code: string | null;
  incidentId: string;
  targetSchoolId: string;
  targetSchoolName: string | null;
  sentByName: string | null;
  matchLevel: string | null;
  contextSummary: unknown;
  message: string;
  status: "PENDING" | "SENT" | "FAILED";
  attemptedAt: string | null;
  sentAt: string | null;
  createdAt: string;
}

export interface SchoolAlertListResponseDTO {
  items: SchoolAlertListItemDTO[];
  pagination: { page: number; limit: number; hasNext: boolean };
}
