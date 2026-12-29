import type { Collection, Db, Document } from "mongodb";

export declare class MongoStoreError extends Error {
  status: number;
  code: string;
  constructor(message: string, status?: number, code?: string);
}

export function isMongoConfigured(): boolean;
export function isMongoUnavailableError(error: unknown): boolean;
export function resetMongoClientCache(): void;
export function closeMongoClient(): Promise<void>;
export function ensureMongoIndexes(db: Db): Promise<void>;
export function mongoDb(): Promise<Db>;
export function mongoCollection<T extends Document = Document>(name: string): Promise<Collection<T>>;
export function tryMongoCollection<T extends Document = Document>(name: string): Promise<Collection<T> | null>;
export function pingMongoHealth(): Promise<{
  ok: boolean;
  configured: boolean;
  latencyMs: number | null;
  maxPoolSize?: number;
  error?: string;
}>;
