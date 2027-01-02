export type DashboardFilterState = {
  tab?: string;
  q?: string;
  filter?: string;
  category?: string;
  stage?: string;
};

const VALID_TABS = new Set([
  "Overview",
  "Find leads",
  "Saved leads",
  "Outreach",
  "Wallet",
  "Refer & Earn",
  "Subscription",
  "Settings",
]);

const VALID_SAVED_FILTERS = new Set([
  "all",
  "ready",
  "starred",
  "whatsapp_sent",
  "ig_active",
  "replied",
  "followup",
  "won",
  "no_website",
]);

export function normalizeDashboardTab(rawTab: string | null | undefined): string | null {
  const value = String(rawTab || "").trim();
  if (!value) return null;
  for (const tab of VALID_TABS) {
    if (tab.toLowerCase() === value.toLowerCase()) return tab;
  }
  return null;
}

export function parseDashboardUrlFilters(search: string): DashboardFilterState {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const out: DashboardFilterState = {};

  const tab = normalizeDashboardTab(params.get("tab"));
  if (tab) out.tab = tab;

  const q = (params.get("q") || "").trim().slice(0, 120);
  if (q) out.q = q;

  const filterRaw = (params.get("filter") || "").trim().toLowerCase();
  if (VALID_SAVED_FILTERS.has(filterRaw)) out.filter = filterRaw;

  const category = (params.get("category") || "").trim().slice(0, 80);
  if (category) out.category = category;

  const stage = (params.get("stage") || "").trim().toLowerCase().slice(0, 40);
  if (stage) out.stage = stage;

  return out;
}

export function buildDashboardUrlSearch(
  currentSearch: string,
  state: DashboardFilterState,
): string {
  const params = new URLSearchParams(currentSearch.startsWith("?") ? currentSearch.slice(1) : currentSearch);
  const managedKeys = ["tab", "q", "filter", "category", "stage", "_cr"];
  for (const key of managedKeys) params.delete(key);

  const normalizedTab = normalizeDashboardTab(state.tab);
  if (normalizedTab && normalizedTab !== "Overview") {
    params.set("tab", normalizedTab);
  }
  const cleanQ = (state.q || "").trim().slice(0, 120);
  if (cleanQ) params.set("q", cleanQ);

  const cleanFilter = (state.filter || "").trim().toLowerCase();
  if (cleanFilter && cleanFilter !== "all" && VALID_SAVED_FILTERS.has(cleanFilter)) {
    params.set("filter", cleanFilter);
  }

  const cleanCategory = (state.category || "").trim().slice(0, 80);
  if (cleanCategory && cleanCategory.toLowerCase() !== "all") {
    params.set("category", cleanCategory);
  }

  const cleanStage = (state.stage || "").trim().toLowerCase().slice(0, 40);
  if (cleanStage && cleanStage !== "all") {
    params.set("stage", cleanStage);
  }

  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}
