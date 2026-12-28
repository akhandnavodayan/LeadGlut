import { ReactNode } from "react";

export function SettingsPage({ children }: { children: ReactNode }) {
  return (
    <div className="dashboard-view macos-view settings-view" data-page="settings">
      {children}
    </div>
  );
}
