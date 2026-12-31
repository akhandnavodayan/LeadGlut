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
};

export declare const PLAN_CATALOG: WorkspacePlanTier[];
export declare function getPlanDefinition(planId?: string): WorkspacePlanTier;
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
  durationDays?: number;
  now?: Date;
}): Promise<ActiveWorkspacePlan>;
