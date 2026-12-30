export type ProspectScoreTier = "hot" | "warm" | "standard";

export type PoolIntentFilterKey =
  | "all"
  | "hot"
  | "no_website"
  | "mobile_ready"
  | "has_instagram"
  | "low_rating";

export type LeadProspectScore = {
  score: number;
  tier: ProspectScoreTier;
  websiteTag: string;
  websiteLabel: string;
  insecureHttp: boolean;
  hasPhone: boolean;
  hasEmail: boolean;
  hasInstagram: boolean;
  hasRating: boolean;
  rating: number | null;
  badges: string[];
};

export declare function computeLeadProspectScore(lead?: {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  instagram?: string | null;
  website?: string | null;
  rating?: number | null;
  reviews?: number | null;
  reviewCount?: number | null;
}): LeadProspectScore;

export declare function matchesPoolIntentFilter(
  lead?: Parameters<typeof computeLeadProspectScore>[0],
  filterKey?: PoolIntentFilterKey | string,
): boolean;
