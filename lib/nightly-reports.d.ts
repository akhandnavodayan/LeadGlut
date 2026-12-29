export type NightlyWorkspaceReport = {
  workspaceOwnerUid: string;
  dateKey: string;
  generatedAt: string;
  generatedAtMs: number;
  funnel: {
    totalSaved: number;
    contactedAny: number;
    repliedCount: number;
    interestedCount: number;
    wonCount: number;
    noWebsiteCount: number;
    socialOnlyCount: number;
    followupDueCount: number;
    contactRatePct: number;
    replyRatePct: number;
    winRatePct: number;
  };
  channels: Record<string, { sent: number; inProgress: number; failed: number; deliveryRatePct: number }>;
  roi: {
    totalSpentRupees: number;
    totalTopupRupees: number;
    avgCostPerSavedLead: number;
    costPerReply: number | null;
    costPerWon: number | null;
  };
  topCategories: Array<{ name: string; total: number; contacted: number; replied: number; won: number }>;
  topCities: Array<{ name: string; total: number; contacted: number; replied: number; won: number }>;
  csvSummary: string;
};

export function formatUtcDateKey(date?: Date | number): string;
export function buildNightlyReportCsv(report: Omit<NightlyWorkspaceReport, "csvSummary">): string;
export function buildNightlyReportPayload(input: {
  workspaceOwnerUid: string;
  leads?: Array<Record<string, unknown>>;
  transactions?: Array<Record<string, unknown>>;
  now?: Date;
}): NightlyWorkspaceReport;
export function persistNightlyReport(report: NightlyWorkspaceReport): Promise<NightlyWorkspaceReport | null>;
export function loadLatestNightlyReport(workspaceOwnerUid: string): Promise<NightlyWorkspaceReport | null>;
