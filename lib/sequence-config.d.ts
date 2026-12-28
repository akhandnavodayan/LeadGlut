export type OutreachAutomationSettings = {
  smartFallbackEnabled: boolean;
  fallbackChannel: "sms" | "email" | "both";
  autoSequenceEnabled: boolean;
  step2DelayDays: number;
  step2Channel: "sms" | "email";
  step2Template: string;
  step3DelayDays: number;
  step3Channel: "email";
  step3Subject: string;
  step3Template: string;
  respectSendWindow: boolean;
  sendWindowStartHour: number;
  sendWindowEndHour: number;
  pauseAllOutreach: boolean;
  lowBalanceAlertRupees: number;
  emailAlertsEnabled: boolean;
};

export declare const DEFAULT_OUTREACH_AUTOMATION_SETTINGS: OutreachAutomationSettings;
export declare function normalizeOutreachAutomationSettings(raw?: unknown): OutreachAutomationSettings;
export declare function getCurrentIstHour(now?: Date): number;
export declare function isWithinSendWindow(settings: unknown, now?: Date): boolean;
