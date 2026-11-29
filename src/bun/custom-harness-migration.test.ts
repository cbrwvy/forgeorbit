import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "./migrate.ts";
import { migrations } from "./migrations/index.ts";
import { captureTables, capturedRows, readCapturedTables } from "./test-support/schema-snapshot.ts";

/**
 * Regression for FO-PROVIDERS-SIMPLIFY01's migration 155.
 *
 * `155_custom_cli_harnesses` widens the `harnesses.kind` CHECK and rebuilds the
 * table (CREATE new / INSERT..SELECT / DROP old / RENAME). SQLite applies
 * `account_harness_bindings.harness_id REFERENCES harnesses(id) ON DELETE
 * CASCADE` to the implicit delete performed by DROP TABLE — even with
 * `PRAGMA foreign_keys = ON` inside the migration transaction — so a naive
 * rebuild silently erases every account↔harness binding, and through the
 * binding's own cascade its agent-profile associations too. That is data loss
 * on upgrade, not a schema change.
 *
 * This test plants one account bound to one harness plus a profile association
 * at migration 154, runs 155, and asserts every child row (and the harness's
 * own id/home/bin/enabled) is still there — while the new `custom` kind is
 * accepted.
 */
test("155 rebuild keeps account-harness bindings and profile associations verbatim", () => {
  const db = new Database(":memory:");
  try {
    db.run("PRAGMA foreign_keys = ON");
    const ids = migrations.map((m) => m.id);
    const at = ids.indexOf("155_custom_cli_harnesses");
    expect(at).toBeGreaterThan(0);
    expect(ids[at - 1]).toBe("154_recurring_tasks");

    migrate(db, migrations.slice(0, at));

    // One pre-existing custom-shaped harness is not possible yet (CHECK), so
    // seed a built-in one exactly as an installed profile would have it.
    // Built-in harness rows are seeded by an earlier migration; give one a
    // distinctive home/bin/env so the rebuild is proven to preserve them.
    db.run(
      `UPDATE harnesses SET home = '/Users/fixture/.claude', bin = '/usr/local/bin/claude', env_json = '{"A":"1"}', created_at = 5, updated_at = 5
       WHERE id = 'claude-code'`,
    );
    db.run(`INSERT INTO resource_accounts (id, provider, data) VALUES ('acct-1', 'fixture', '{"displayName":"Work"}')`);
    db.run(`INSERT INTO account_harness_bindings (account_id, harness_id, created_at) VALUES ('acct-1', 'claude-code', 7)`);
    db.run(
      `INSERT INTO agent_profiles (id, name, name_key, harness_id, model, created_at, updated_at)
       VALUES ('profile-1', 'Work', 'work', 'claude-code', 'opus-5.5', 8, 8)`,
    );
    db.run(
      `INSERT INTO account_profile_associations (profile_id, account_id, harness_id, created_at)
       VALUES ('profile-1', 'acct-1', 'claude-code', 9)`,
    );

    const captured = captureTables(db, ["harnesses", "account_harness_bindings", "account_profile_associations", "agent_profiles"]);
    const before = capturedRows(captured);

    expect(migrate(db, migrations)).toEqual(ids.slice(at));

    // 155 ADDS cli_config_json, so compare the columns that existed at 154 —
    // the point is that every pre-existing value survived verbatim.
    expect(readCapturedTables(db, captured)).toEqual(before);
    // …and the four child/identity rows are all still present, not reaped.
    expect(db.query("SELECT COUNT(*) AS n FROM account_harness_bindings").get()).toEqual({ n: 1 });
    expect(db.query("SELECT COUNT(*) AS n FROM account_profile_associations").get()).toEqual({ n: 1 });
    expect(db.query("SELECT COUNT(*) AS n FROM agent_profiles").get()).toEqual({ n: 1 });
    // The widened CHECK now accepts the new kind, and the new column exists.
    db.run(
      `INSERT INTO harnesses (id, kind, label, is_builtin, home, bin, env_json, created_at, updated_at, enabled)
       VALUES ('my-cli', 'custom', 'My CLI', 0, NULL, '/usr/local/bin/my-cli', '{}', 10, 10, 1)`,
    );
    expect(db.query("SELECT kind FROM harnesses WHERE id = 'my-cli'").get()).toEqual({ kind: "custom" });
    expect(db.query("PRAGMA table_info(harnesses)").all().map((c) => (c as { name: string }).name)).toContain("cli_config_json");
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
