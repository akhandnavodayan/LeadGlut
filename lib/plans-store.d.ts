export type WorkspacePlanTier = {
  id: "payg" | "starter" | "pro" | "agency";
  name: string;
  priceInr: number;
  creditsInr: number;
  seatLimit: number;
  webhookLimit: number;
  removeWhatsappBranding?: boolean;
  badge: string;
  features: string[];
};

export type ActiveWorkspacePlan = {
  planId: "payg" | "starter" | "pro" | "agency";
  status: string;
  expiresAt: string | null;
  activatedAt: string | null;
  seatLimit: number;
  webhookLimit: number;
  creditsGrantedInr: number;
  removeWhatsappBranding?: boolean;
  billingMode?: "autopay" | "one_time" | null;
  subscriptionId?: string | null;
  autopayEnabled?: boolean;
  autopayStatus?: string | null;
  nextBillingAt?: string | null;
};

export declare const PLAN_CATALOG: WorkspacePlanTier[];
export declare function buildPlanCatalog(pricingSettings?: unknown): WorkspacePlanTier[];
export declare function getPlanDefinition(planId?: string, pricingSettings?: unknown): WorkspacePlanTier;
export declare function loadWorkspacePlan(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  now?: Date;
}): Promise<ActiveWorkspacePlan>;
export declare function activateWorkspacePlan(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  planId: string;
  orderId?: string | null;
  paymentId?: string | null;
  subscriptionId?: string | null;
  billingMode?: "autopay" | "one_time" | null;
  autopayEnabled?: boolean | null;
  autopayStatus?: string | null;
  nextBillingAt?: Date | string | number | null;
  durationDays?: number;
  now?: Date;
  pricingSettings?: unknown;
}): Promise<ActiveWorkspacePlan>;
export declare function updateWorkspaceAutopayState(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  subscriptionId?: string | null;
  autopayEnabled?: boolean;
  autopayStatus?: string;
  nextBillingAt?: Date | string | number | null;
  now?: Date;
}): Promise<ActiveWorkspacePlan | null>;
export declare function ensureRazorpayPlanId(params: {
  razorpay: {
    plans: {
      create: (payload: {
        period: "daily" | "weekly" | "monthly" | "yearly";
        interval: number;
        item: {
          name: string;
          amount: number;
          currency: string;
          description?: string;
        };
        notes?: Record<string, string | number>;
      }) => Promise<{ id?: string }>;
    };
  };
  plan: WorkspacePlanTier;
  credentialEpoch?: string;
  db?: unknown;
  mongoDb?: unknown;
  now?: Date;
}): Promise<string>;
