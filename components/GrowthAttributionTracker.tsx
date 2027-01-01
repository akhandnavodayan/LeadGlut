"use client";

import { useEffect } from "react";
import { captureBrowserGrowthAttribution } from "../lib/growth-attribution-core";

export function GrowthAttributionTracker() {
  useEffect(() => {
    captureBrowserGrowthAttribution();
  }, []);

  return null;
}
