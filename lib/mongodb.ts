import type { Collection, Db, Document } from "mongodb";
import {
  MongoStoreError,
  ensureMongoIndexes,
  isMongoConfigured,
  isMongoUnavailableError,
  mongoCollection as rawMongoCollection,
  mongoDb as rawMongoDb,
  resetMongoClientCache,
  tryMongoCollection as rawTryMongoCollection,
} from "./mongo-client";

export {
  MongoStoreError,
  ensureMongoIndexes,
  isMongoConfigured,
  isMongoUnavailableError,
  resetMongoClientCache,
};

export async function mongoDb(): Promise<Db> {
  return rawMongoDb();
}

export async function mongoCollection<T extends Document = Document>(
  name: string,
): Promise<Collection<T>> {
  return rawMongoCollection<T>(name);
}

export async function tryMongoCollection<T extends Document = Document>(
  name: string,
): Promise<Collection<T> | null> {
  return rawTryMongoCollection<T>(name);
}
