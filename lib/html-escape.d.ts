export function escapeHtml(raw: unknown): string;

export function safeHttpUrl(
  raw: unknown,
  options?: {
    fallback?: string;
    allowRelativePath?: boolean;
    allowBareDomain?: boolean;
  },
): string;

export function serializeJsonForScript(value: unknown): string;
