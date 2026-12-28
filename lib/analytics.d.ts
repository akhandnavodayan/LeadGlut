export type ChannelMetric = {
  sent: number;
  inProgress: number;
  failed: number;
  replied?: number;
  deliveryRatePct: number;
};

export type BucketBreakdown = {
  name: string;
  total: number;
  contacted: number;
  replied: number;
  won: number;
};

export type DueFollowUpItem = {
  id: string;
  name: string;
  phone: string | null;
  category: string | null;
  location: string | null;
  crmStage: string;
  followUpAt: string;
  dueStatus: "overdue" | "today" | "upcoming";
  crmNotes: string;
};

export type OutreachAnalyticsResult = {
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
  channels: {
    whatsapp: ChannelMetric;
    sms: ChannelMetric;
    email: ChannelMetric;
    instagram: ChannelMetric;
  };
  roi: {
    totalSpentRupees: number;
    totalTopupRupees: number;
    avgCostPerSavedLead: number;
    costPerReply: number | null;
    costPerWon: number | null;
  };
  topCategories: BucketBreakdown[];
  topCities: BucketBreakdown[];
  dueFollowUps: DueFollowUpItem[];
};

export declare function computeOutreachAnalytics(params: {
  leads?: Array<Record<string, unknown>>;
  transactions?: Array<Record<string, unknown>>;
  nowMs?: number;
}): OutreachAnalyticsResult;
