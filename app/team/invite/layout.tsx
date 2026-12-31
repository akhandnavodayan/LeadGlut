import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Workspace Team Invitation",
  robots: { index: false, follow: false },
};

export default function TeamInviteLayout({ children }: { children: ReactNode }) {
  return children;
}
