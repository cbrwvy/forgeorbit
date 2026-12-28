import type { Database } from "bun:sqlite";

// Key names alone cannot establish that a value is safe to export. Keep
// only explicitly supported options with bounded, non-credential values.
const localeKeys = new Set(["LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "LC_TIME", "LC_NUMERIC"]);
const locale = /^(?:C|POSIX|[a-z]{2,3}(?:_[A-Z]{2})?)(?:\.(?:UTF-8|utf8))?$/;

function portableEnvironment(raw: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { return "{}"; } // Same effective environment as the legacy harness reader.
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "{}";
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") continue;
    if (localeKeys.has(key) && locale.test(value)) safe[key] = value;
    if (key === "CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION" && /^(true|false|0|1)$/.test(value)) safe[key] = value;
  }
  return JSON.stringify(safe);
}

/** Only call on the unpublished, private database copy. */
export function sanitizePortableHarnesses(copy: Database): void {
  if (!copy.query("SELECT 1 FROM pragma_table_info('harnesses') WHERE name='env_json'").get()) return;
  const rows = () => copy.query<{ id: string; env_json: string }, []>("SELECT id,env_json FROM harnesses").all();
  const changed = rows().filter(row => portableEnvironment(row.env_json) !== row.env_json);
  if (!changed.length) return;
  copy.run("PRAGMA secure_delete = ON");
  copy.transaction(() => {
    for (const row of changed) {
      copy.run("UPDATE harnesses SET env_json=? WHERE id=?", [portableEnvironment(row.env_json), row.id]);
    }
    if (rows().some(row => portableEnvironment(row.env_json) !== row.env_json)) {
      throw new Error("Failed to remove nonportable provider environment values.");
    }
  }).immediate();
  // Rebuild the file so deleted cells, overflow pages and freelist bytes
  // cannot carry the original values into the published snapshot.
  copy.run("VACUUM");
}
