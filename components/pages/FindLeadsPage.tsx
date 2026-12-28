import { ReactNode } from "react";

export function FindLeadsPage({ children }: { children: ReactNode }) {
  return (
    <div className="dashboard-view macos-view find-leads-view" data-page="find-leads">
      {children}
    </div>
  );
}
