"use strict";

const OWNER_ONLY_TABS = new Set(["Wallet", "Refer & Earn", "Subscription"]);
const MANAGER_ALLOWED_TABS = ["Overview", "Find leads", "Saved leads", "Settings"];
const TELECALLER_ALLOWED_TABS = ["Overview", "Saved leads", "Settings"];
const OWNER_ALLOWED_TABS = [
  "Overview",
  "Find leads",
  "Saved leads",
  "Wallet",
  "Refer & Earn",
  "Subscription",
  "Settings",
];

const TELECALLER_ALLOWED_SETTINGS_TABS = ["general", "billing"];
const MANAGER_ALLOWED_SETTINGS_TABS = ["general", "outreach", "integrations", "billing"];
const OWNER_ALLOWED_SETTINGS_TABS = ["general", "outreach", "integrations", "billing"];

function getEffectiveWorkspaceRole(workspace) {
  if (!workspace || typeof workspace !== "object") return "owner";
  if (!workspace.isSubAccount) return "owner";
  const role = String(workspace.role || "").trim().toLowerCase();
  if (role === "telecaller" || role === "manager") return role;
  return "owner";
}

function getAllowedTabsForWorkspace(workspace) {
  const role = getEffectiveWorkspaceRole(workspace);
  if (workspace && workspace.isSubAccount) {
    if (role === "telecaller") return TELECALLER_ALLOWED_TABS.slice();
    if (role === "manager") return MANAGER_ALLOWED_TABS.slice();
  }
  return OWNER_ALLOWED_TABS.slice();
}

function isTabAllowedForWorkspace(tab, workspace) {
  if (typeof tab !== "string" || !tab.trim()) return false;
  return getAllowedTabsForWorkspace(workspace).includes(tab);
}

function clampTabForWorkspace(requestedTab, workspace, fallbackTab = "Saved leads") {
  const allowed = getAllowedTabsForWorkspace(workspace);
  if (typeof requestedTab === "string" && allowed.includes(requestedTab)) {
    return {
      tab: requestedTab,
      clamped: false,
      allowedTabs: allowed,
    };
  }
  const safeFallback = allowed.includes(fallbackTab) ? fallbackTab : allowed[0] || "Overview";
  return {
    tab: safeFallback,
    clamped: true,
    allowedTabs: allowed,
  };
}

function resolveDashboardTabState(requestedTab, workspace, options = {}) {
  const resolved = options.resolved !== false;
  if (!resolved) {
    return {
      ready: false,
      tab: null,
      clamped: false,
      allowedTabs: [],
    };
  }
  const raw = typeof requestedTab === "string" && requestedTab.trim()
    ? requestedTab.trim()
    : (options.defaultTab || "Overview");
  const decision = clampTabForWorkspace(raw, workspace, options.fallbackTab || "Saved leads");
  return {
    ready: true,
    tab: decision.tab,
    clamped: decision.clamped && Boolean(requestedTab),
    allowedTabs: decision.allowedTabs,
  };
}

function getAllowedSettingsTabsForWorkspace(workspace) {
  const role = getEffectiveWorkspaceRole(workspace);
  if (workspace && workspace.isSubAccount) {
    if (role === "telecaller") return TELECALLER_ALLOWED_SETTINGS_TABS.slice();
    if (role === "manager") return MANAGER_ALLOWED_SETTINGS_TABS.slice();
  }
  return OWNER_ALLOWED_SETTINGS_TABS.slice();
}

function clampSettingsTabForWorkspace(requestedSubTab, workspace) {
  const allowed = getAllowedSettingsTabsForWorkspace(workspace);
  if (typeof requestedSubTab === "string" && allowed.includes(requestedSubTab)) {
    return requestedSubTab;
  }
  return allowed[0] || "general";
}

function getWorkspaceCapabilities(workspace) {
  const isSubAccount = Boolean(workspace && workspace.isSubAccount);
  const role = getEffectiveWorkspaceRole(workspace);
  const isOwner = !isSubAccount && role === "owner";
  const isManager = isSubAccount && role === "manager";
  const isTelecaller = isSubAccount && role === "telecaller";
  return {
    role,
    isSubAccount,
    isOwner,
    isManager,
    isTelecaller,
    canViewDiscoveryPool: isOwner || isManager,
    canDiscoverLeads: isOwner || isManager,
    canViewWallet: isOwner,
    canManageBilling: isOwner,
    canManageIntegrations: isOwner,
    canManageTeam: isOwner,
    canManageAutomation: isOwner || isManager,
    canManageTemplates: isOwner || isManager,
    canExportLeads: isOwner || isManager,
  };
}

module.exports = {
  OWNER_ONLY_TABS,
  OWNER_ALLOWED_TABS,
  MANAGER_ALLOWED_TABS,
  TELECALLER_ALLOWED_TABS,
  TELECALLER_ALLOWED_SETTINGS_TABS,
  MANAGER_ALLOWED_SETTINGS_TABS,
  OWNER_ALLOWED_SETTINGS_TABS,
  getEffectiveWorkspaceRole,
  getAllowedTabsForWorkspace,
  isTabAllowedForWorkspace,
  clampTabForWorkspace,
  resolveDashboardTabState,
  getAllowedSettingsTabsForWorkspace,
  clampSettingsTabForWorkspace,
  getWorkspaceCapabilities,
};
