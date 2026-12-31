export type WorkspaceRoleLike = "owner" | "manager" | "telecaller";

export type WorkspaceContextLike = {
  role?: WorkspaceRoleLike | string;
  isSubAccount?: boolean;
  ownerBusinessName?: string | null;
} | null | undefined;

export type DashboardTabClampResult = {
  tab: string;
  clamped: boolean;
  allowedTabs: string[];
};

export type DashboardTabStateResult = {
  ready: boolean;
  tab: string | null;
  clamped: boolean;
  allowedTabs: string[];
};

export type WorkspaceCapabilities = {
  role: WorkspaceRoleLike;
  isSubAccount: boolean;
  isOwner: boolean;
  isManager: boolean;
  isTelecaller: boolean;
  canViewDiscoveryPool: boolean;
  canDiscoverLeads: boolean;
  canViewWallet: boolean;
  canManageBilling: boolean;
  canManageIntegrations: boolean;
  canManageTeam: boolean;
  canManageAutomation: boolean;
  canManageTemplates: boolean;
  canExportLeads: boolean;
};

export declare const OWNER_ONLY_TABS: Set<string>;
export declare const OWNER_ALLOWED_TABS: string[];
export declare const MANAGER_ALLOWED_TABS: string[];
export declare const TELECALLER_ALLOWED_TABS: string[];

export declare function getEffectiveWorkspaceRole(workspace: WorkspaceContextLike): WorkspaceRoleLike;
export declare function getAllowedTabsForWorkspace(workspace: WorkspaceContextLike): string[];
export declare function isTabAllowedForWorkspace(tab: string, workspace: WorkspaceContextLike): boolean;
export declare function clampTabForWorkspace(
  requestedTab: string | null | undefined,
  workspace: WorkspaceContextLike,
  fallbackTab?: string,
): DashboardTabClampResult;
export declare function resolveDashboardTabState(
  requestedTab: string | null | undefined,
  workspace: WorkspaceContextLike,
  options?: { resolved?: boolean; defaultTab?: string; fallbackTab?: string },
): DashboardTabStateResult;
export declare function getAllowedSettingsTabsForWorkspace(workspace: WorkspaceContextLike): string[];
export declare function clampSettingsTabForWorkspace(
  requestedSubTab: string | null | undefined,
  workspace: WorkspaceContextLike,
): "general" | "outreach" | "integrations" | "billing";
export declare function getWorkspaceCapabilities(workspace: WorkspaceContextLike): WorkspaceCapabilities;
