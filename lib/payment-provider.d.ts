export type PaymentsProvider = "manual_upi" | "razorpay" | "cashfree_test" | "cashfree_prod";

export interface ManualUpiConfig {
  provider: PaymentsProvider;
  enabled: boolean;
  upiId: string;
  payeeName: string;
  configured: boolean;
}

export function getPaymentsProvider(env?: Record<string, string | undefined>): PaymentsProvider;
export function getManualUpiConfig(env?: Record<string, string | undefined>): ManualUpiConfig;
export function isCashfreeTestEnabled(env?: Record<string, string | undefined>): boolean;
export function isCashfreeProdEnabled(env?: Record<string, string | undefined>): boolean;
export function isCashfreeEnabled(env?: Record<string, string | undefined>): boolean;
