export type NetworkConnectionLike = {
  saveData?: boolean;
  effectiveType?: string;
} | null | undefined;

/**
 * Disable background route/module prefetching when the user enables Data Saver
 * (`navigator.connection.saveData`) or is on a constrained 2G connection.
 */
export function shouldPrefetchOnConnection(connection?: NetworkConnectionLike): boolean {
  const info =
    connection !== undefined
      ? connection
      : typeof navigator !== "undefined"
        ? ((navigator as Navigator & { connection?: NetworkConnectionLike }).connection ?? null)
        : null;
  if (!info) return true;
  if (info.saveData) return false;
  const effective = String(info.effectiveType || "").toLowerCase();
  if (effective === "slow-2g" || effective === "2g") return false;
  return true;
}

export function resolveNextPrefetchProp(connection?: NetworkConnectionLike): boolean | undefined {
  return shouldPrefetchOnConnection(connection) ? undefined : false;
}
