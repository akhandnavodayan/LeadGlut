import { NextRequest, NextResponse } from "next/server";
import type { z } from "zod";
import {
  z as zodRuntime,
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
} from "./validation-schemas-core";

export {
  zodRuntime as z,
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

export async function parseJsonWithSchema<T extends z.ZodTypeAny>(
  request: NextRequest,
  schema: T,
  options?: { fallbackMessage?: string },
): Promise<
  | { ok: true; data: z.infer<T> }
  | { ok: false; response: NextResponse }
> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: options?.fallbackMessage || "Invalid JSON request body.",
          code: "INVALID_JSON",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }

  const validated = validatePayloadWithSchema(raw, schema, options);
  if (!validated.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: validated.message,
          code: "VALIDATION_ERROR",
          fieldErrors: validated.fieldErrors,
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }

  return { ok: true, data: validated.data as z.infer<T> };
}
