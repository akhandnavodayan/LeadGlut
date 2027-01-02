export declare const CASHFREE_SANDBOX_BASE_URL: string;
export declare const CASHFREE_PRODUCTION_BASE_URL: string;
export declare const DEFAULT_CASHFREE_API_VERSION: string;

export declare class CashfreeGatewayError extends Error {
  status: number;
  code: string;
  constructor(message: string, status?: number, code?: string);
}

export interface CashfreePgConfig {
  provider: "manual_upi" | "razorpay" | "cashfree_test" | "cashfree_prod";
  active: boolean;
  environment: "sandbox" | "production";
  baseUrl: string;
  apiVersion: string;
  clientId: string;
  clientSecret: string;
  webhookSecrets: string[];
  configured: boolean;
  credentialEpoch: string;
}

export interface CashfreeSubscriptionsConfig {
  configured: boolean;
  activated: boolean;
  activationGuard: "ready" | "disabled" | "live_pending_activation";
  credentialSource: "subscriptions_env" | "pg_fallback" | "unconfigured";
  fallbackAllowed: boolean;
  environment: "sandbox" | "production";
  baseUrl: string;
  apiVersion: string;
  clientId: string;
  clientSecret: string;
  credentialEpoch: string;
  missingReason: string | null;
}

export interface CashfreeCustomerDetails {
  customerId: string;
  customerEmail?: string;
  customerPhone?: string;
  customerName?: string;
}

export interface CashfreeOrderResponse {
  order_id?: string;
  cf_order_id?: string | number;
  payment_session_id?: string;
  order_status?: string;
  order_amount?: number;
  order_currency?: string;
  order_tags?: Record<string, string>;
  [key: string]: unknown;
}

export interface CashfreePaymentRecord {
  cf_payment_id?: string | number;
  order_id?: string;
  payment_status?: string;
  payment_amount?: number;
  payment_currency?: string;
  payment_group?: string;
  [key: string]: unknown;
}

export interface CashfreeSubscriptionResponse {
  subscription_id?: string;
  cf_subscription_id?: string | number;
  subscription_status?: string;
  subscription_session_id?: string;
  authorization_details?: {
    authorization_status?: string;
    [key: string]: unknown;
  };
  next_schedule_date?: string;
  subscription_tags?: Record<string, string>;
  [key: string]: unknown;
}

export declare function resolveCashfreeEnvironment(
  env?: Record<string, string | undefined>,
): "sandbox" | "production";
export declare function assertCashfreeBaseUrl(
  rawUrl?: string,
  expectedEnvironment?: "sandbox" | "production",
): string;
export declare function assertSandboxBaseUrl(rawUrl?: string, fallback?: string): string;
export declare function getCashfreeCredentialEpoch(clientId?: string, clientSecret?: string): string;
export declare function sanitizeCashfreeText(raw: string): string;
export declare function getCashfreePgConfig(env?: Record<string, string | undefined>): CashfreePgConfig;
export declare function getCashfreeSubscriptionsConfig(
  env?: Record<string, string | undefined>,
  options?: { allowPgFallback?: boolean },
): CashfreeSubscriptionsConfig;
export declare function mapCashfreeGatewayError(
  statusCode?: number,
  payload?: unknown,
  err?: unknown,
  fallback?: string,
): CashfreeGatewayError;
export declare function createCashfreeOrder(
  params: {
    orderId: string;
    orderAmountInr: number;
    customerDetails: CashfreeCustomerDetails;
    orderMeta?: Record<string, unknown>;
    orderNote?: string;
    orderTags?: Record<string, unknown>;
  },
  options?: {
    config?: CashfreePgConfig;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<CashfreeOrderResponse>;
export declare const createCashfreeSandboxOrder: typeof createCashfreeOrder;
export declare function fetchCashfreeOrder(
  orderId: string,
  options?: {
    config?: CashfreePgConfig;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<CashfreeOrderResponse>;
export declare const fetchCashfreeSandboxOrder: typeof fetchCashfreeOrder;
export declare function fetchCashfreeOrderPayments(
  orderId: string,
  options?: {
    config?: CashfreePgConfig;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<CashfreePaymentRecord[]>;
export declare const fetchCashfreeSandboxOrderPayments: typeof fetchCashfreeOrderPayments;
export declare function verifyCashfreeWebhookSignature(params: {
  rawBody: string;
  timestamp: string;
  signature: string;
  secrets?: string[] | null;
  env?: Record<string, string | undefined>;
  maxAgeSeconds?: number | null;
  nowMs?: number;
}): { ok: boolean; reason?: string };
export declare function createCashfreeSubscriptionPlan(
  params: {
    planId: string;
    planName?: string;
    recurringAmountInr: number;
    maxAmountInr?: number | null;
    intervalType?: string;
    intervals?: number;
    note?: string;
  },
  options?: {
    config?: CashfreeSubscriptionsConfig;
    env?: Record<string, string | undefined>;
    allowPgFallback?: boolean;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<Record<string, unknown>>;
export declare function ensureCashfreeSubscriptionPlanId(options?: {
  plan: { id: string; name: string; priceInr: number };
  config?: CashfreeSubscriptionsConfig | null;
  db?: unknown;
  mongoDb?: unknown;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  allowPgFallback?: boolean;
}): Promise<string>;
export declare function createCashfreeUpiAutopaySubscription(
  params: {
    subscriptionId: string;
    planId: string;
    customerDetails: CashfreeCustomerDetails;
    authorizationAmountInr?: number | null;
    subscriptionMeta?: Record<string, unknown>;
    subscriptionTags?: Record<string, unknown>;
    expiryTime?: string | null;
  },
  options?: {
    config?: CashfreeSubscriptionsConfig;
    env?: Record<string, string | undefined>;
    allowPgFallback?: boolean;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<CashfreeSubscriptionResponse>;
export declare function fetchCashfreeSubscription(
  subscriptionId: string,
  options?: {
    config?: CashfreeSubscriptionsConfig;
    env?: Record<string, string | undefined>;
    allowPgFallback?: boolean;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<CashfreeSubscriptionResponse>;
export declare function cancelCashfreeSubscription(
  subscriptionId: string,
  options?: {
    config?: CashfreeSubscriptionsConfig;
    env?: Record<string, string | undefined>;
    allowPgFallback?: boolean;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<Record<string, unknown>>;
