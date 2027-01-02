"use strict";

const { z } = require("zod");

const trimmedString = (max = 200) => z.string().trim().min(1).max(max);

function validatePayloadWithSchema(raw, schema, options = {}) {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const message =
      options.fallbackMessage ||
      firstIssue?.message ||
      "Invalid request fields.";
    const fieldErrors = {};
    for (const issue of result.error.issues.slice(0, 8)) {
      const key = issue.path.join(".") || "_root";
      if (!fieldErrors[key]) {
        fieldErrors[key] = issue.message;
      }
    }
    return { ok: false, message, fieldErrors };
  }
  return { ok: true, data: result.data };
}

const ContactFormSchema = z
  .object({
    name: trimmedString(100),
    email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254),
    subject: trimmedString(160),
    message: trimmedString(4000),
    _hp: z.string().max(120).optional(),
    _formLoadedAt: z.number().finite().optional(),
  })
  .strict();

const SendMailSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("A valid email address and message type are required.").max(254),
    type: z.enum(["reset", "verify"], {
      message: "A valid email address and message type are required.",
    }),
    _hp: z.string().max(120).optional(),
  })
  .strict();

const EmailOtpSendSchema = z
  .object({
    _hp: z.string().max(120).optional(),
  })
  .strict();

const EmailOtpVerifySchema = z
  .object({
    code: z
      .string({ message: "Enter your 6-digit verification code." })
      .trim()
      .regex(/^\d{6}$/, "Verification code must be exactly 6 digits."),
  })
  .strict();

const CredentialsActionSchema = z
  .object({
    action: z.enum(["change_password", "change_email"]),
    newPassword: z.string().max(256).optional(),
    newEmail: z.string().trim().max(254).optional(),
    twoFactorCode: z.string().trim().max(32).optional(),
  })
  .strict();

const SessionRevokeSchema = z
  .object({
    action: z.enum(["revoke_one", "revoke_all"]).optional(),
    sessionId: z.string().trim().regex(/^[a-zA-Z0-9_-]{8,64}$/).optional(),
  })
  .strict();

const PasskeyActionSchema = z
  .object({
    action: z.enum(["register_options", "register_verify", "login_options", "login_verify"]),
    label: z.string().trim().max(80).optional(),
    email: z.string().trim().max(180).optional(),
    challenge: z.string().trim().min(16).max(200).optional(),
    credentialId: z.string().trim().min(12).max(500).optional(),
    clientDataJSON: z.string().trim().min(20).max(4000).optional(),
    attestationObject: z.string().trim().min(20).max(16000).optional(),
    authenticatorData: z.string().trim().min(20).max(4000).optional(),
    signature: z.string().trim().min(20).max(2000).optional(),
    transports: z.array(z.string().trim().max(40)).max(8).optional(),
  })
  .strict();

const PasskeyDeleteSchema = z
  .object({
    credentialId: z.string().trim().min(12).max(500),
  })
  .strict();

const TwoFactorPostSchema = z
  .object({
    action: trimmedString(40),
    code: z.string().trim().max(32).optional(),
  })
  .passthrough();

const PhoneOtpSchema = z
  .object({
    phoneNumber: z.union([z.string().trim().min(6).max(32), z.number()]),
  })
  .strict();

const PhoneLoginOtpVerifySchema = z
  .object({
    phoneNumber: z.union([z.string().trim().min(6).max(32), z.number()]),
    code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit login code."),
  })
  .strict();

const RazorpayOrderSchema = z
  .object({
    amount: z
      .number({ message: "Recharge must be between ₹1 and ₹10,000." })
      .int("Recharge must be between ₹1 and ₹10,000.")
      .min(1, "Recharge must be between ₹1 and ₹10,000.")
      .max(10_000, "Recharge must be between ₹1 and ₹10,000."),
    couponCode: z.string().trim().max(64).optional(),
  })
  .strict();

const RazorpayVerifySchema = z
  .object({
    razorpay_order_id: trimmedString(200),
    razorpay_payment_id: trimmedString(200),
    razorpay_signature: z.string().trim().regex(/^[a-f\d]{64}$/i, "Invalid payment signature format."),
  })
  .strict();

const CashfreeOrderSchema = z
  .object({
    amount: z
      .number({ message: "Recharge must be between ₹1 and ₹10,000." })
      .int("Recharge must be between ₹1 and ₹10,000.")
      .min(1, "Recharge must be between ₹1 and ₹10,000.")
      .max(10_000, "Recharge must be between ₹1 and ₹10,000."),
    couponCode: z.string().trim().max(64).optional(),
  })
  .strict();

const CashfreeVerifySchema = z
  .object({
    orderId: trimmedString(120),
  })
  .strict();

const ManualUpiSubmitSchema = z
  .object({
    amountInr: z
      .number({ message: "Recharge amount must be a whole rupee amount between ₹1 and ₹10,000." })
      .int("Recharge amount must be a whole rupee amount between ₹1 and ₹10,000.")
      .min(1, "Recharge amount must be between ₹1 and ₹10,000.")
      .max(10_000, "Recharge amount must be between ₹1 and ₹10,000."),
    utr: z
      .string({ message: "UTR must be a 12-digit numeric reference number." })
      .trim()
      .regex(/^\d{12}$/, "UTR must be exactly 12 numeric digits (no spaces or letters)."),
    screenshotDataUrl: z.string().trim().max(1_100_000).optional(),
  })
  .strict();

const ManualUpiDecisionSchema = z
  .object({
    action: z.enum(["approve", "reject"]),
    rejectionReason: z.string().trim().max(280).optional(),
  })
  .strict();

const CouponRedeemSchema = z
  .object({
    code: trimmedString(64),
  })
  .strict();

const ReferralApplySchema = z
  .object({
    code: trimmedString(40),
  })
  .strict();

const ProfileUpdateSchema = z
  .object({
    displayName: z.string().max(120).optional(),
    businessName: z.union([z.string().max(120), z.null()]).optional(),
    photoUrl: z.union([z.string().max(500_000), z.null()]).optional(),
    billingCompany: z.union([z.string().max(160), z.null()]).optional(),
    gstin: z.union([z.string().max(32), z.null()]).optional(),
    billingAddress: z.union([z.string().max(300), z.null()]).optional(),
  })
  .strict();

const LeadPurchaseSchema = z
  .object({
    leadId: trimmedString(1500),
  })
  .strict();

const LeadExportPostSchema = z
  .object({
    leadIds: z.array(trimmedString(1500)).max(500).optional(),
  })
  .strict();

const LeadsPatchSchema = z
  .object({
    leadId: trimmedString(1500).optional(),
    leadIds: z.array(trimmedString(1500)).max(500).optional(),
    crmStage: z.string().max(40).optional(),
    crmNotes: z.union([z.string().max(2500), z.null()]).optional(),
    followUpAt: z.union([z.string().max(64), z.null()]).optional(),
    lastCallOutcome: z.union([z.string().max(40), z.null()]).optional(),
    logCall: z.boolean().optional(),
    markReplyRead: z.boolean().optional(),
    isFavorite: z.boolean().optional(),
    expectedVersion: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();

const LeadsDeleteSchema = z
  .object({
    leadId: trimmedString(1500).optional(),
    leadIds: z.array(trimmedString(1500)).max(500).optional(),
  })
  .strict();

const LeadsPostSchema = z
  .object({
    action: z.literal("restore"),
    leadIds: z.array(trimmedString(1500)).min(1).max(500),
  })
  .strict();

const DiscoveryStartSchema = z
  .object({
    category: z.string().max(120).optional(),
    city: z.string().max(120).optional(),
    limit: z.number().int().min(1).max(1000),
    mode: z.enum(["manual", "auto", "configured"]).optional(),
    autoSave: z.boolean().optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

const AutomationSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    autoContact: z.boolean().optional(),
    random: z.boolean().optional(),
    dailyLimit: z.number().int().min(1).max(20),
    category: z.string().max(120).optional(),
    city: z.string().max(120).optional(),
  })
  .strict();

const ClientErrorPostSchema = z
  .object({
    message: trimmedString(500),
    stack: z.string().max(8000).optional(),
    route: z.string().max(240).optional(),
    severity: z.enum(["error", "warn", "critical"]).optional(),
    version: z.string().max(48).optional(),
  })
  .strict();

const ClientErrorPatchSchema = z
  .object({
    fingerprint: trimmedString(128),
    resolved: z.boolean().optional(),
  })
  .strict();

const PushTokenSchema = z
  .object({
    token: z.string().trim().min(20).max(4096),
  })
  .strict();

const PopupDismissSchema = z
  .object({
    popupId: trimmedString(160),
  })
  .strict();

const MaintenanceUpdateSchema = z
  .object({
    fullWebsite: z.boolean().optional(),
    blockLogin: z.boolean().optional(),
    blockDashboard: z.boolean().optional(),
    blockNewUsers: z.boolean().optional(),
    message: z.string().max(300).optional(),
  })
  .strict();

const InstagramFollowSchema = z
  .object({
    leadId: trimmedString(1500),
    idempotencyKey: z.string().trim().regex(/^[A-Za-z0-9._:-]{8,128}$/),
  })
  .strict();

const GoogleMessagesAuthSchema = z
  .object({
    email: z.string().max(254).optional(),
    password: z.string().max(512).optional(),
    code: z.string().max(64).optional(),
    reset: z.boolean().optional(),
  })
  .strict();

const OutreachQueuePostSchema = z
  .object({
    action: z.enum(["pause", "resume", "cancel_queued", "update_window", "set_warmup"]).optional(),
    respectSendWindow: z.boolean().optional(),
    sendWindowStartHour: z.number().int().min(0).max(23).optional(),
    sendWindowEndHour: z.number().int().min(0).max(23).optional(),
    channel: z.enum(["whatsapp", "sms"]).optional(),
    warmupBypass: z.boolean().optional(),
  })
  .strict();

const DndActionSchema = z
  .object({
    leadId: trimmedString(1500).optional(),
    phone: trimmedString(64).optional(),
    email: trimmedString(254).optional(),
    instagram: trimmedString(120).optional(),
    reason: trimmedString(64).optional(),
    contactKey: trimmedString(200).optional(),
  })
  .strict();

const LeadAuditSchema = z
  .object({
    leadId: trimmedString(1500),
    url: trimmedString(500).optional(),
  })
  .strict();

const LeadQuotePostSchema = z
  .object({
    action: z.enum(["create", "mark_paid", "mark_declined"]).default("create"),
    leadId: trimmedString(1500).optional(),
    token: trimmedString(128).optional(),
    title: trimmedString(140).optional(),
    amountInr: z.coerce.number().min(100).max(500000).optional(),
    deliverables: z.array(trimmedString(140)).max(10).optional(),
    upiId: trimmedString(120).optional(),
    paymentLinkUrl: trimmedString(500).optional(),
    notes: trimmedString(600).optional(),
    validDays: z.coerce.number().int().min(1).max(60).optional(),
  })
  .strict();

const OutreachInboxPostSchema = z
  .object({
    action: z.enum(["mark_read", "log_call"]),
    leadId: trimmedString(1500),
    outcome: trimmedString(40).optional(),
    notes: trimmedString(600).optional(),
    followUpAt: trimmedString(64).nullable().optional(),
    crmStage: trimmedString(32).optional(),
  })
  .strict();

const BillingPlanPostSchema = z
  .object({
    action: z.enum([
      "create_plan_order",
      "create_plan_subscription",
      "verify_plan_subscription",
      "cancel_autopay",
      "set_low_balance_alert",
    ]),
    planId: z.enum(["payg", "starter", "pro", "agency"]).optional(),
    subscriptionId: trimmedString(80).optional(),
    paymentId: trimmedString(80).optional(),
    signature: z
      .string()
      .trim()
      .regex(/^[a-f\d]{64}$/i, "Invalid Razorpay signature format.")
      .optional(),
    cancelImmediately: z.boolean().optional(),
    lowBalanceAlertRupees: z.coerce.number().int().min(0).max(5000).optional(),
  })
  .strict();

const WebhookPostSchema = z
  .object({
    action: z.enum(["create", "test", "delete"]),
    webhookId: trimmedString(80).optional(),
    name: trimmedString(80).optional(),
    url: trimmedString(500).optional(),
    events: z.array(trimmedString(48)).max(10).optional(),
  })
  .strict();

const OutreachPitchSchema = z
  .object({
    leadId: trimmedString(1500).optional(),
    channel: z.enum(["whatsapp", "sms", "email"]).optional(),
    tone: z.enum(["hinglish", "english", "hindi"]).optional(),
    lead: z
      .object({
        id: trimmedString(1500).optional(),
        name: trimmedString(180).optional(),
        location: trimmedString(180).optional(),
        category: trimmedString(120).optional(),
        work: trimmedString(120).optional(),
        website: trimmedString(400).optional(),
        instagram: trimmedString(300).optional(),
        rating: z.number().min(0).max(5).nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const AdminActionSchema = z
  .object({
    action: trimmedString(64),
  })
  .passthrough();

const AdminOtpSenderPostSchema = z
  .object({
    action: z
      .enum([
        "set",
        "use_admin_session",
        "select_sender",
        "pair_start",
        "pair_step",
        "disconnect",
        "test_send",
      ])
      .optional(),
    otpSenderUid: trimmedString(128).optional(),
    senderKey: trimmedString(64).optional(),
    phoneNumber: trimmedString(32).optional(),
    email: trimmedString(254).optional(),
    password: z.string().max(256).optional(),
    code: trimmedString(64).optional(),
    reset: z.boolean().optional(),
  })
  .strict();

const TeamInviteDecisionSchema = z
  .object({
    token: trimmedString(256).optional(),
    inviteId: trimmedString(120).optional(),
    decision: z.enum(["accept", "decline"]),
  })
  .strict()
  .refine(
    (data) => Boolean(data.token || data.inviteId),
    { message: "Either invite token or inviteId is required." },
  );

const GenericObjectBodySchema = z.record(z.string(), z.unknown());

module.exports = {
  z,
  validatePayloadWithSchema,
  ContactFormSchema,
  SendMailSchema,
  EmailOtpSendSchema,
  EmailOtpVerifySchema,
  CredentialsActionSchema,
  PasskeyActionSchema,
  PasskeyDeleteSchema,
  SessionRevokeSchema,
  TwoFactorPostSchema,
  PhoneOtpSchema,
  PhoneLoginOtpVerifySchema,
  RazorpayOrderSchema,
  RazorpayVerifySchema,
  CashfreeOrderSchema,
  CashfreeVerifySchema,
  ManualUpiSubmitSchema,
  ManualUpiDecisionSchema,
  CouponRedeemSchema,
  ReferralApplySchema,
  ProfileUpdateSchema,
  LeadPurchaseSchema,
  LeadExportPostSchema,
  LeadsPatchSchema,
  LeadsDeleteSchema,
  LeadsPostSchema,
  DiscoveryStartSchema,
  AutomationSettingsSchema,
  ClientErrorPostSchema,
  ClientErrorPatchSchema,
  PushTokenSchema,
  PopupDismissSchema,
  MaintenanceUpdateSchema,
  InstagramFollowSchema,
  GoogleMessagesAuthSchema,
  OutreachQueuePostSchema,
  OutreachPitchSchema,
  DndActionSchema,
  LeadAuditSchema,
  LeadQuotePostSchema,
  OutreachInboxPostSchema,
  BillingPlanPostSchema,
  WebhookPostSchema,
  AdminActionSchema,
  AdminOtpSenderPostSchema,
  TeamInviteDecisionSchema,
  GenericObjectBodySchema,
};
