export declare const FORBIDDEN_PRIVILEGE_KEYS: Set<string>;
export declare const ALLOWED_TEAM_ASSIGNABLE_ROLES: Set<string>;

export declare const READABLE_FIELDS: {
  availableLead: string[];
  savedLeadOwner: string[];
  savedLeadTelecaller: string[];
  profile: string[];
};

export declare const WRITABLE_FIELDS: {
  profile: string[];
  leadCrm: string[];
  teamInvite: string[];
  teamInviteDecision: string[];
  teamAssign: string[];
};

export declare function pickAllowedFields<T extends Record<string, unknown>>(
  record: T | null | undefined,
  allowedKeys: string[],
): Record<string, unknown>;

export declare function projectAvailableLead(
  lead: Record<string, unknown>,
): Record<string, unknown>;

export declare function projectSavedLeadForRole(
  lead: Record<string, unknown>,
  role?: string,
): Record<string, unknown>;

export declare function projectProfileFields(
  profile: Record<string, unknown>,
): Record<string, unknown>;

export declare function findForbiddenWriteFields(
  rawBody: unknown,
  allowedWriteFields?: string[] | null,
  options?: { allowRoleKey?: boolean },
): string[];

export declare function assertNoPrivilegedFieldTampering(
  rawBody: unknown,
  allowedWriteFields?: string[] | null,
  options?: { allowRoleKey?: boolean },
): void;
