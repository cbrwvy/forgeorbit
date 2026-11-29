/**
 * Test-only helpers for schema-migration suites.
 *
 * A migration suite seeds a database at an older migration, snapshots the rows
 * it must not rewrite, then applies the remaining migrations. A raw
 * `SELECT *` comparison is only valid while no later migration adds a column to
 * those tables — which is exactly the thing that keeps changing as the schema
 * grows. These helpers capture the column list at the old version and re-read
 * ONLY those columns afterwards, so the assertion keeps its real meaning
 * ("the data was not rewritten") without pinning a historical column set.
 *
 * Plain `bun:sqlite` types only; nothing here is part of the runtime bundle.
 */
import type { Database } from "bun:sqlite";

export type Row = Record<string, unknown>;

export interface CapturedTable {
  columns: string[];
  rows: Row[];
}

export type CapturedTables = Record<string, CapturedTable>;

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Snapshot every named table's rows together with its current columns. */
export function captureTables(db: Database, tables: readonly string[]): CapturedTables {
  const out: CapturedTables = {};
  for (const table of tables) {
    const columns = (db.query(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string }[]).map((c) => c.name);
    const rows = db.query(`SELECT ${columns.map(quoteIdent).join(", ")} FROM ${quoteIdent(table)}`).all() as Row[];
    out[table] = { columns, rows };
  }
  return out;
}

/** Re-read the captured columns only, after later migrations may have added some. */
export function readCapturedTables(db: Database, captured: CapturedTables): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const [table, { columns }] of Object.entries(captured)) {
    out[table] = db.query(`SELECT ${columns.map(quoteIdent).join(", ")} FROM ${quoteIdent(table)}`).all() as Row[];
  }
  return out;
}

/** The captured rows themselves, shaped like `readCapturedTables`. */
export function capturedRows(captured: CapturedTables): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const [table, { rows }] of Object.entries(captured)) out[table] = rows;
  return out;
}

/** One row read back with exactly the columns it had before the migration. */
export function pickColumns(row: Row, columns: readonly string[]): Row {
  const out: Row = {};
  for (const column of columns) if (column in row) out[column] = row[column];
  return out;
}
