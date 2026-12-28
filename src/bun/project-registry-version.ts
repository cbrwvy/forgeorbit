import type { Database } from "bun:sqlite";

// Candidate relinks must never invalidate the active profile's ownership cache.
const generations = new WeakMap<Database, number>();
export const registryVersion = (db: Database) => generations.get(db) ?? 0;
export function invalidateRegistry(db: Database): void {
  generations.set(db, registryVersion(db) + 1);
}
