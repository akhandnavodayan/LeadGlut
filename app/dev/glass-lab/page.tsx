import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "GlassSurface Lab (Dev Only)",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function DevGlassLabPage() {
  if (process.env.NODE_ENV === "production") {
    notFound();
  }

  const { GlassLabShowcase } = await import("../../../components/GlassLabShowcase");
  return <GlassLabShowcase />;
}
