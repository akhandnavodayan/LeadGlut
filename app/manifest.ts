import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "LeadGlut — Lead Discovery & CRM",
    short_name: "LeadGlut",
    description: "Find verified business leads, send compliant WhatsApp/SMS/Email outreach, and close deals.",
    start_url: "/",
    display: "standalone",
    background_color: "#f4f6f8",
    theme_color: "#0f172a",
    orientation: "portrait-primary",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/apple-icon",
        sizes: "180x180",
        type: "image/png",
        purpose: "any",
      },
    ],
    shortcuts: [
      {
        name: "Find Leads",
        short_name: "Find",
        url: "/?tab=find",
      },
      {
        name: "Saved Leads & CRM",
        short_name: "Saved",
        url: "/?tab=saved",
      },
    ],
  };
}
