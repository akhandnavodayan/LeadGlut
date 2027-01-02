import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "LeadGlut — Lead Discovery & CRM",
    short_name: "LeadGlut",
    description: "Find verified business leads, send compliant WhatsApp/SMS/Email outreach, and close deals.",
    start_url: "/",
    display: "standalone",
    background_color: "#f5f4fb",
    theme_color: "#5b4cf5",
    orientation: "portrait-primary",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/icon-48.png",
        sizes: "48x48",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-96.png",
        sizes: "96x96",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/apple-icon",
        sizes: "180x180",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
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
