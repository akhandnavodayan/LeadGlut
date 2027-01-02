import type { z } from "zod";

export { z } from "zod";

export declare function validatePayloadWithSchema<T extends z.ZodTypeAny>(
  raw: unknown,
  schema: T,
  options?: { fallbackMessage?: string },
):
  | { ok: true; data: z.infer<T> }
  | { ok: false; message: string; fieldErrors: Record<string, string> };

export declare const ContactFormSchema: z.ZodType<{
  name: string;
  email: string;
  subject: string;
  message: string;
  _hp?: string;
  _formLoadedAt?: number;
}>;
export declare const SendMailSchema: z.ZodType<{
  email: string;
  type: "reset" | "verify";
  _hp?: string;
}>;
export declare const EmailOtpSendSchema: z.ZodType<{
  _hp?: string;
}>;
export declare const EmailOtpVerifySchema: z.ZodType<{
  code: string;
}>;
export declare const CredentialsActionSchema: z.ZodType<{
  action: "change_password" | "change_email";
  newPassword?: string;
  newEmail?: string;
  twoFactorCode?: string;
}>;
export declare const SessionRevokeSchema: z.ZodType<{
  action?: "revoke_one" | "revoke_all";
  sessionId?: string;
}>;
export declare const PasskeyActionSchema: z.ZodType<{
  action: "register_options" | "register_verify" | "login_options" | "login_verify";
  label?: string;
  email?: string;
  challenge?: string;
  credentialId?: string;
  clientDataJSON?: string;
  attestationObject?: string;
  authenticatorData?: string;
  signature?: string;
  transports?: string[];
}>;
export declare const PasskeyDeleteSchema: z.ZodType<{
  credentialId: string;
}>;
export declare const TwoFactorPostSchema: z.ZodType<{
  action: string;
  code?: string;
  [key: string]: unknown;
}>;
export declare const PhoneOtpSchema: z.ZodType<{
  phoneNumber: string | number;
}>;
export declare const PhoneLoginOtpVerifySchema: z.ZodType<{
  phoneNumber: string | number;
  code: string;
}>;
export declare const RazorpayOrderSchema: z.ZodType<{
  amount: number;
  couponCode?: string;
}>;
export declare const RazorpayVerifySchema: z.ZodType<{
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}>;
export declare const CashfreeOrderSchema: z.ZodType<{
  amount: number;
  couponCode?: string;
}>;
export declare const CashfreeVerifySchema: z.ZodType<{
  orderId: string;
}>;
export declare const ManualUpiSubmitSchema: z.ZodType<{
  amountInr: number;
  utr: string;
  screenshotDataUrl?: string;
}>;
export declare const ManualUpiDecisionSchema: z.ZodType<{
  action: "approve" | "reject";
  rejectionReason?: string;
}>;
export declare const CouponRedeemSchema: z.ZodType<{
  code: string;
}>;
export declare const ReferralApplySchema: z.ZodType<{
  code: string;
}>;
export declare const ProfileUpdateSchema: z.ZodType<{
  displayName?: string;
  businessName?: string | null;
  photoUrl?: string | null;
  billingCompany?: string | null;
  gstin?: string | null;
  billingAddress?: string | null;
}>;
export declare const LeadPurchaseSchema: z.ZodType<{
  leadId: string;
}>;
export declare const LeadExportPostSchema: z.ZodType<{
  leadIds?: string[];
}>;
export declare const LeadsPatchSchema: z.ZodType<{
  leadId?: string;
  leadIds?: string[];
  crmStage?: string;
  crmNotes?: string | null;
  followUpAt?: string | null;
  lastCallOutcome?: string | null;
  logCall?: boolean;
  markReplyRead?: boolean;
  isFavorite?: boolean;
  expectedVersion?: number;
}>;
export declare const LeadsDeleteSchema: z.ZodType<{
  leadId?: string;
  leadIds?: string[];
}>;
export declare const LeadsPostSchema: z.ZodType<{
  action: "restore";
  leadIds: string[];
}>;
export declare const DiscoveryStartSchema: z.ZodType<{
  category?: string;
  city?: string;
  limit: number;
  mode?: "manual" | "auto" | "configured";
  autoSave?: boolean;
  idempotencyKey?: string;
}>;
export declare const AutomationSettingsSchema: z.ZodType<{
  enabled?: boolean;
  autoContact?: boolean;
  random?: boolean;
  dailyLimit: number;
  category?: string;
  city?: string;
  [key: string]: unknown;
}>;
export declare const ClientErrorPostSchema: z.ZodType<{
  message: string;
  stack?: string;
  route?: string;
  severity?: "error" | "warn" | "critical";
  version?: string;
}>;
export declare const ClientErrorPatchSchema: z.ZodType<{
  fingerprint: string;
  resolved?: boolean;
}>;
export declare const PushTokenSchema: z.ZodType<{
  token: string;
}>;
export declare const PopupDismissSchema: z.ZodType<{
  popupId: string;
}>;
export declare const MaintenanceUpdateSchema: z.ZodType<{
  fullWebsite?: boolean;
  blockLogin?: boolean;
  blockDashboard?: boolean;
  blockNewUsers?: boolean;
  message?: string;
}>;
export declare const InstagramFollowSchema: z.ZodType<{
  leadId: string;
  idempotencyKey: string;
}>;
export declare const GoogleMessagesAuthSchema: z.ZodType<{
  email?: string;
  password?: string;
  code?: string;
  reset?: boolean;
}>;
export declare const OutreachQueuePostSchema: z.ZodType<{
  action?: "pause" | "resume" | "cancel_queued" | "update_window" | "set_warmup";
  respectSendWindow?: boolean;
  sendWindowStartHour?: number;
  sendWindowEndHour?: number;
  channel?: "whatsapp" | "sms";
  warmupBypass?: boolean;
  [key: string]: unknown;
}>;
export declare const DndActionSchema: z.ZodType<{
  leadId?: string;
  phone?: string;
  email?: string;
  instagram?: string;
  reason?: string;
  contactKey?: string;
}>;
export declare const LeadAuditSchema: z.ZodType<{
  leadId: string;
  url?: string;
}>;
export declare const LeadQuotePostSchema: z.ZodType<{
  action: "create" | "mark_paid" | "mark_declined";
  leadId?: string;
  token?: string;
  title?: string;
  amountInr?: number;
  deliverables?: string[];
  upiId?: string;
  paymentLinkUrl?: string;
  notes?: string;
  validDays?: number;
}>;
export declare const OutreachInboxPostSchema: z.ZodType<{
  action: "mark_read" | "log_call";
  leadId: string;
  outcome?: string;
  notes?: string;
  followUpAt?: string | null;
  crmStage?: string;
}>;
export declare const BillingPlanPostSchema: z.ZodType<{
  action:
    | "create_plan_order"
    | "create_plan_subscription"
    | "verify_plan_subscription"
    | "cancel_autopay"
    | "set_low_balance_alert";
  planId?: "payg" | "starter" | "pro" | "agency";
  subscriptionId?: string;
  paymentId?: string;
  signature?: string;
  cancelImmediately?: boolean;
  lowBalanceAlertRupees?: number;
}>;
export declare const WebhookPostSchema: z.ZodType<{
  action: "create" | "test" | "delete";
  webhookId?: string;
  name?: string;
  url?: string;
  events?: string[];
}>;
export declare const OutreachPitchSchema: z.ZodType<{
  leadId?: string;
  channel?: "whatsapp" | "sms" | "email";
  tone?: "hinglish" | "english" | "hindi";
  lead?: {
    id?: string;
    name?: string;
    location?: string;
    category?: string;
    work?: string;
    website?: string;
    instagram?: string;
    rating?: number | null;
  };
}>;
export declare const AdminActionSchema: z.ZodType<{
  action: string;
  [key: string]: unknown;
}>;
export declare const AdminOtpSenderPostSchema: z.ZodType<{
  action?:
    | "set"
    | "use_admin_session"
    | "select_sender"
    | "pair_start"
    | "pair_step"
    | "disconnect"
    | "test_send";
  otpSenderUid?: string;
  senderKey?: string;
  phoneNumber?: string;
  email?: string;
  password?: string;
  code?: string;
  reset?: boolean;
}>;
export declare const TeamInviteDecisionSchema: z.ZodType<{
  token?: string;
  inviteId?: string;
  decision: "accept" | "decline";
}>;
export declare const GenericObjectBodySchema: z.ZodType<Record<string, unknown>>;
