export function isLikelyMobilePhone(rawPhone: unknown): boolean;

export function selectPriorityWhatsAppLeads<
  T extends {
    phone?: string | null;
    contactStatus?: string | null;
    email?: string | null;
    instagram?: string | null;
    category?: string | null;
    location?: string | null;
  },
>(leads: T[], limit?: number): T[];
