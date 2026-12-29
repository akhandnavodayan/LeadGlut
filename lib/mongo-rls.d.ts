export declare class MongoRlsError extends Error {
  status: number;
  code: string;
  constructor(message?: string, status?: number, code?: string);
}

export type MongoRlsPolicy = {
  mode: string;
  ownerField?: string;
  ownerFields?: string[];
  description: string;
};

export declare const MONGO_RLS_POLICIES: Readonly<Record<string, MongoRlsPolicy>>;

export declare function getCollectionRlsPolicy(collectionName: string): MongoRlsPolicy | null;
export declare function listMongoCollectionPolicies(): Record<string, MongoRlsPolicy>;
export declare function assertMongoRlsCoverage(collectionNames: string[]): boolean;
export declare function buildTenantPredicate(
  collectionName: string,
  actorUid: string,
  options?: {
    isAdmin?: boolean;
    assignedOnly?: boolean;
    actorEmail?: string | null;
    intent?: "marketplace" | "owned";
    exactCode?: string;
  },
): Record<string, unknown>;
export declare function scopeMongoFilter(
  collectionName: string,
  actorUid: string,
  baseFilter?: Record<string, unknown>,
  options?: {
    isAdmin?: boolean;
    assignedOnly?: boolean;
    actorEmail?: string | null;
    intent?: "marketplace" | "owned";
    exactCode?: string;
  },
): Record<string, unknown>;
export declare function canReadOwnedRecord(
  doc: Record<string, unknown> | null | undefined,
  actorUid: string,
  ownerFields?: string[],
): boolean;
