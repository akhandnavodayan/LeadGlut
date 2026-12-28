export function isAdminEmail(
  email: string | null | undefined,
  env?: NodeJS.ProcessEnv,
): boolean;

export function isVerifiedAdmin(
  user: {
    email?: string | null;
    email_verified?: boolean;
  } | null | undefined,
  env?: NodeJS.ProcessEnv,
): boolean;
