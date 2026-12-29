import type { Metadata } from "next";
import { GlobalErrorReporter } from "../components/GlobalErrorReporter";
import { ToastViewport } from "../components/ToastViewport";
import "./globals.css";

export const metadata: Metadata = {
  title: "LeadGlut — Find your next customer",
  description: "Intent-led leads for ambitious teams.",
};

const themeInitScript = `
(function(){
  try {
    var m = localStorage.getItem('leadglut-theme') || 'system';
    var d = m === 'dark' || (m === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var t = d ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', t);
    document.documentElement.style.colorScheme = t;
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <GlobalErrorReporter />
        {children}
        <ToastViewport />
      </body>
    </html>
  );
}
