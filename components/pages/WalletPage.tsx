import { ReactNode } from "react";

export function WalletPage({ children }: { children: ReactNode }) {
  return (
    <div className="dashboard-view macos-view wallet-page" data-page="wallet">
      {children}
    </div>
  );
}
