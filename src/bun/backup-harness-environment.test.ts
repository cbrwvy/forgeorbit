import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { createBackupSnapshot, verifyBackupSnapshot } from "./backup-manager.ts";
import { restoreBackupSnapshot } from "./backup-restore.ts";
import {
  createSyntheticProfile, createVerifiedSnapshot, ensureDir, makeRoot,
  sha256Bytes, waitForOperation, type VerifiedSnapshot,
} from "./fixtures/profile-activation-test-util.ts";
import { ProfileActivationService } from "./profile-activation.ts";

const scope = makeRoot("fo-portable-env-");
const root = realpathSync(scope.root);
const prior = [process.env.FORGEORBIT_DATA_DIR, process.env.AGETOR_DATA_DIR];
process.env.FORGEORBIT_DATA_DIR = process.env.AGETOR_DATA_DIR = path.join(root, "live");
const { db, harnesses, dataDir } = await import("./db.ts");
if (dataDir !== path.join(root, "live")) throw new Error("Unexpected profile");

afterAll(() => {
  db.close();
  scope.cleanup();
  for (const [i, key] of ["FORGEORBIT_DATA_DIR", "AGETOR_DATA_DIR"].entries()) {
    if (prior[i] === undefined) delete process.env[key];
    else process.env[key] = prior[i];
  }
});

const marker = "synthetic-portability-canary";
const benign = { LANG: "en_US.UTF-8", LC_ALL: "C", CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "false" };
const overrides = {
  ANTHROPIC_API_KEY: marker + "-key", SESSION_TOKEN: marker + "-token",
  CUSTOM_VALUE: marker + "-arbitrary", LC_TIME: marker + "-invalid-locale",
  HUGE: (marker + "-spanning-pages").repeat(600),
};
const env = { ...overrides, ...benign };

function checkFiles(dir: string) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) checkFiles(file);
    else expect(readFileSync(file).includes(marker)).toBe(false);
  }
}

function checkRows(file: string, ids: string[]) {
  const database = new Database(file, { readonly: true });
  try {
    for (const id of ids) {
      const row = database.query<{ env_json: string; label: string }, [string]>("SELECT env_json, label FROM harnesses WHERE id=?").get(id)!;
      expect(JSON.parse(row.env_json)).toEqual(id === "malformed" ? {} : benign);
      expect(row.label).toBe(id);
    }
    expect(database.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(database.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
  } finally { database.close(); }
}

for (const mode of ["create", "update", "legacy"]) {
  test(`021 portable harness values · ${mode} · database bytes, metadata, preview and restore`, async () => {
    const home = ensureDir(path.join(root, mode));
    const legacy = mode === "legacy";
    const source = legacy ? createSyntheticProfile(path.join(home, "old"), {
      throughMigration: "119_native_computer_agent_grants",
      seed(database) {
        const insert = database.query(`INSERT INTO harnesses(id,kind,label,env_json,created_at,updated_at)
          VALUES (?, 'claude-code', ?, ?, 1, 1)`);
        insert.run(mode, mode, JSON.stringify(env));
        insert.run("malformed", "malformed", '{"unfinished":"' + marker);
      },
    }) : { dataDir, dbPath: path.join(dataDir, "agetor.sqlite") };
    if (!legacy) {
      harnesses.insert({ id: mode, kind: "claude-code", label: mode, env: mode === "create" ? env : {} });
      if (mode === "update") harnesses.update(mode, { env });
      expect(harnesses.get(mode)?.env).toEqual(env);
    }
    const before = sha256Bytes(readFileSync(source.dbPath));
    const beforeWal = !legacy && sha256Bytes(readFileSync(source.dbPath + "-wal"));
    const ids = legacy ? [mode, "malformed"] : [mode];
    let snapshot: VerifiedSnapshot | undefined;
    try {
      snapshot = await createVerifiedSnapshot({ source, root: home, parent: path.join(home, "snapshots") });
      const { service, snapshotPath, verificationId } = snapshot;
      const preview = await service.previewRestore(snapshotPath, verificationId);
      expect(preview.recovery.providerAuth.find(p => p.harnessId === mode)?.requiresAuthCheck).toBe(true);
      expect(JSON.stringify(preview)).not.toContain(marker);
      const restored = await waitForOperation(service, service.startRestore({
        snapshotPath, verificationId, managed: true, destinationName: mode + "-copy",
      }).id);
      expect(restored.state).toBe("completed");
      expect(JSON.stringify(restored)).not.toContain(marker);
      const folder = restored.destinationPath!;
      const activation = new ProfileActivationService({ activeDataDir: source.dataDir, baseDataDir: source.dataDir });
      expect(activation.inspectCandidate(folder).ok).toBe(true);
      checkFiles(snapshotPath);
      checkRows(path.join(snapshotPath, "database.sqlite"), ids);
      checkFiles(folder);
      checkRows(path.join(folder, "agetor.sqlite"), ids);
      expect(sha256Bytes(readFileSync(source.dbPath))).toBe(before);
      if (!legacy) {
        expect(beforeWal).toBe(sha256Bytes(readFileSync(source.dbPath + "-wal")));
        expect(harnesses.get(mode)?.env).toEqual(env);
      }
    } finally { await snapshot?.service.dispose(); }
  }, 30_000);
}

test("021 a verified older export loses unmanaged environment values only in the restored copy", async () => {
  const source = createSyntheticProfile(path.join(root, "older"));
  const older = new Database(source.dbPath);
  try {
    const snapshot = await createBackupSnapshot({
      db: older, dataDir: source.dataDir, destinationDir: ensureDir(path.join(root, "legacy-export")),
      // Model the prior exporter before it commits the manifest and digests.
      afterDatabaseBackup(folder) {
        const copy = new Database(path.join(folder, "database.sqlite"));
        try {
          copy.run("INSERT INTO harnesses(id,kind,label,env_json,created_at,updated_at) VALUES('prior','claude-code','prior',?,1,2)",
            [JSON.stringify(env)]);
        } finally { copy.close(); }
      },
    });
    expect((await verifyBackupSnapshot(snapshot.path)).ok).toBe(true);
    const original = path.join(snapshot.path, "database.sqlite");
    expect(readFileSync(original).includes(marker)).toBe(true);
    const before = sha256Bytes(readFileSync(original));
    const folder = path.join(root, "new-import");
    await restoreBackupSnapshot(snapshot.path, folder, { rebindInternalReferences: true });
    checkFiles(folder);
    checkRows(path.join(folder, "agetor.sqlite"), ["prior"]);
    expect(sha256Bytes(readFileSync(original))).toBe(before);
  } finally { older.close(); }
}, 30_000);
