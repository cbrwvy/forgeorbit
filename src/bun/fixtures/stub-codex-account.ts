import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Give a local exec stub its own presence-only account. The real preflight
 * and process driver still run. Never consult a developer's login state. */
export function bindStubCodexAccount(db: Database, root: string, stub: string): () => void {
  if (process.env.AGETOR_CODEX_BIN !== stub || path.dirname(stub) !== root) {
    throw new Error("Expected the fixture's own Codex stub");
  }
  const previous = db.query<{ home: string | null }, []>("SELECT home FROM harnesses WHERE id = 'codex'").get();
  if (!previous) throw new Error("Missing built-in Codex harness");
  const home = mkdtempSync(path.join(root, "stub-account-"));
  mkdirSync(path.join(home, ".codex"), { mode: 0o700 });
  writeFileSync(path.join(home, ".codex", "auth.json"), JSON.stringify({ api_key: "fixture-only" }), { mode: 0o600 });
  db.run("UPDATE harnesses SET home = ? WHERE id = 'codex'", [home]);
  return () => {
    db.run("UPDATE harnesses SET home = ? WHERE id = 'codex' AND home = ?", [previous.home, home]);
  };
}
