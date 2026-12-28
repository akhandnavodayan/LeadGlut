import { fetchWithTimeout, readApiJson, sanitizeUiError } from "./safe-fetch";

export type CustomAuthEmailType = "reset" | "verify";

export async function sendCustomAuthEmail(
  email: string,
  type: CustomAuthEmailType,
) {
  const response = await fetchWithTimeout("/api/auth/send-mail", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, type }),
  }, 12_000);

  const parsed = await readApiJson<{ message?: string }>(response);
  if (!parsed.ok) {
    throw new Error(
      sanitizeUiError(parsed.data.error, "The email could not be sent. Please try again later."),
    );
  }

  return parsed.data;
}
