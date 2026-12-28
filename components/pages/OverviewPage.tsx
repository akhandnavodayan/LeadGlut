import { ReactNode } from "react";

export function OverviewPage({ children }: { children: ReactNode }) {
  return (
    <div className="dashboard-view macos-view overview-view" data-page="overview">
      {children}
    </div>
  );
}
