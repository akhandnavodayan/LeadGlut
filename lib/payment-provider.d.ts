export type PaymentsProvider = "manual_upi" | "razorpay";

export interface ManualUpiConfig {
  provider: PaymentsProvider;
  enabled: boolean;
  upiId: string;
  payeeName: string;
  configured: boolean;
}

export function getPaymentsProvider(env?: Record<string, string | undefined>): PaymentsProvider;
export function getManualUpiConfig(env?: Record<string, string | undefined>): ManualUpiConfig;
