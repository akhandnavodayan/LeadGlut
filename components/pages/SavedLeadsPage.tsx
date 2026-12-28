import { ReactNode } from "react";

export function SavedLeadsPage({ children }: { children: ReactNode }) {
  return (
    <div className="dashboard-view macos-view saved-leads-view" data-page="saved-leads">
      {children}
    </div>
  );
}
