export declare const THEME_INIT_SCRIPT: string;
export declare function computeScriptSha256(scriptText?: string): string;
export declare function resolveCspHeaderConfig(env?: Record<string, string | undefined>): {
  mode: "report-only" | "enforce";
  headerName: "Content-Security-Policy" | "Content-Security-Policy-Report-Only";
  headerValue: string;
  upgradeHeaderValue: string | null;
  themeHash: string;
};
