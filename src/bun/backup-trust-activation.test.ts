import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  createSyntheticProfile,
  createVerifiedSnapshot,
  isolatedProbeEnv,
  makeRoot,
  runProbeSync,
  sha256Bytes,
  waitForOperation,
  type VerifiedSnapshot,
} from "./fixtures/profile-activation-test-util.ts";
import { migrations } from "./migrations/index.ts";
import { ProfileActivationService } from "./profile-activation.ts";
import { RESTORE_RECOVERY_FILENAME, syncFile } from "./backup-core.ts";
import { restoreBackupSnapshot } from "./backup-restore.ts";

const hash = (file: string) => sha256Bytes(readFileSync(file));

function inspectTrust(file: string, initialized: boolean, enrolled: boolean) {
  const db = new Database(file, { readonly: true });
  try {
    if (initialized) expect(db.query("SELECT sealed FROM owner_trust_profile").get()).toEqual({ sealed: 1 });
    if (enrolled) {
      expect(db.query("SELECT authority_state FROM owner_trust_enrollments").all()).toEqual([{ authority_state: "restored-inactive" }]);
      expect(db.query("SELECT status FROM owner_trust_grants").all()).toEqual([{ status: "revoked" }]);
      expect(db.query("SELECT status FROM owner_trust_challenges").all()).toEqual([{ status: "expired" }]);
    }
    expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
    expect(db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  } finally {
    db.close();
  }
}

async function importManaged(snapshot: VerifiedSnapshot, name: string) {
  const { service, snapshotPath, verificationId } = snapshot;
  const preview = await service.previewRestore(snapshotPath, verificationId);
  expect(preview.recovery.readiness).toBe("ready");
  const operation = await waitForOperation(service, service.startRestore({
    snapshotPath, verificationId, managed: true, destinationName: name,
  }).id);
  expect(operation.state).toBe("completed");
  expect(operation.restore?.activationReadiness).toBe("ready");
  return operation;
}

for (const schema of ["119_native_computer_agent_grants", "136_owner_trust", undefined]) {
  for (const state of schema?.startsWith("119") ? ["absent"] : ["absent", "initialized", "enrolled"]) {
    test(`020 managed activation, reopen and rollback · ${schema ?? "current WAL"} · ${state}`, async () => {
      const scope = makeRoot("fo-trust-restore-");
      let snapshot: VerifiedSnapshot | undefined;
      let writer: Database | undefined;
      try {
        const root = realpathSync(scope.root);
        const source = createSyntheticProfile(path.join(root, "source"), {
          throughMigration: schema,
          seed(db) {
            if (state === "absent") return;
            db.run("INSERT INTO owner_trust_profile VALUES (1, 'fixture', 'machine', 0)");
            if (state !== "enrolled") return;
            db.run(`INSERT INTO owner_trust_enrollments
              (id, trust_class, application_identity, public_key_spki, key_protection, authority_state, created_at, label)
              VALUES ('enrollment', 'production', 'synthetic', 'public-fixture', 'secure-enclave-user-presence', 'active', 1, 'Fixture')`);
            db.run("INSERT INTO owner_trust_challenges VALUES ('challenge', 'h', 'n', 'd', 'o', 'enrollment', 3, NULL, 'open', 1)");
            db.run("INSERT INTO owner_trust_grants VALUES ('grant', 'challenge', 'enrollment', 'd', 'o', 'issued', 3, NULL, 'task', 'mission', 'project', 1)");
          },
        });
        if (!schema) {
          writer = new Database(source.dbPath);
          writer.run("PRAGMA journal_mode = WAL");
          writer.run("UPDATE tasks SET title = 'In WAL'");
        }
        const before = hash(source.dbPath);
        const walBefore = writer && hash(source.dbPath + "-wal");
        snapshot = await createVerifiedSnapshot({ source, root, parent: path.join(root, "exports") });
        const snapshotDb = path.join(snapshot.snapshotPath, "database.sqlite");
        const exported = hash(snapshotDb);
        const base = createSyntheticProfile(path.join(root, "base"), { tasks: [] });
        const service = new ProfileActivationService({ activeDataDir: base.dataDir, baseDataDir: base.dataDir });
        let restored = await importManaged(snapshot, "first");
        if (!schema && state === "initialized") {
          const first = restored.destinationPath!;
          const file = path.join(first, "agetor.sqlite");
          const bytes = readFileSync(file);
          bytes[60] = bytes[60]! ^ 1; // user_version, no damage to SQLite structure
          writeFileSync(file, bytes);
          expect(service.inspectCandidate(first).ok).toBe(false);
          expect(service.inspectCandidate(first).code).toBe("RECOVERY_REPORT_HASH_MISMATCH");
          expect(() => service.prepareActivation({ candidatePath: first })).toThrow();
          const verified = await waitForOperation(snapshot.service, snapshot.service.startVerify(snapshot.snapshotPath).id);
          expect(verified.verify?.ok).toBe(true);
          restored = await importManaged({ ...snapshot, verificationId: verified.id }, "replacement");
          expect(hash(file)).toBe(sha256Bytes(bytes));
        }
        const candidate = restored.destinationPath!;
        const file = path.join(candidate, "agetor.sqlite");
        expect(restored.restore?.databaseSha256).toBe(hash(file));
        expect(service.inspectCandidate(candidate).ok).toBe(true);
        inspectTrust(file, state !== "absent", state === "enrolled");
        const env = isolatedProbeEnv({ baseDataDir: base.dataDir });
        expect(runProbeSync("prepare", env, candidate).exitCode).toBe(0);
        for (const _ of [1, 2]) {
          const open = runProbeSync("open-db", env);
          expect(open.exitCode).toBe(0);
          expect(open.json).toMatchObject({ dataDir: candidate, migrations: migrations.length, taskCount: 1 });
          inspectTrust(file, state !== "absent", state === "enrolled");
        }
        expect(runProbeSync("rollback", env).exitCode).toBe(0);
        expect(runProbeSync("open-db", env).json).toMatchObject({ dataDir: base.dataDir, taskCount: 0 });
        expect(hash(snapshotDb)).toBe(exported);
        expect(hash(source.dbPath)).toBe(before);
        if (writer) expect(walBefore).toBe(hash(source.dbPath + "-wal"));
      } finally {
        writer?.close();
        await snapshot?.service.dispose();
        scope.cleanup();
      }
    }, 60_000);
  }
}

test("020 a rejected Owner seal aborts publication and preserves the source", async () => {
  const scope = makeRoot("fo-seal-denied-");
  let snapshot: VerifiedSnapshot | undefined;
  try {
    const root = realpathSync(scope.root);
    const source = createSyntheticProfile(path.join(root, "source"), {
      seed(db) {
        db.run("INSERT INTO owner_trust_profile VALUES (1, 'fixture', 'machine', 0)");
        db.run("CREATE TRIGGER reject_seal BEFORE UPDATE ON owner_trust_profile BEGIN SELECT RAISE(ABORT, 'fixture seal refusal'); END");
      },
    });
    const before = hash(source.dbPath);
    snapshot = await createVerifiedSnapshot({ source, root, parent: path.join(root, "exports") });
    const destination = path.join(root, "rejected");
    await expect(restoreBackupSnapshot(snapshot.snapshotPath, destination)).rejects.toThrow();
    expect(existsSync(destination)).toBe(false);
    expect(hash(source.dbPath)).toBe(before);
  } finally {
    await snapshot?.service.dispose();
    scope.cleanup();
  }
}, 30_000);

test("020 a recovery report sync failure after sealing publishes nothing", async () => {
  const scope = makeRoot("fo-seal-storage-");
  let snapshot: VerifiedSnapshot | undefined;
  try {
    const root = realpathSync(scope.root);
    const source = createSyntheticProfile(path.join(root, "source"), {
      seed(db) { db.run("INSERT INTO owner_trust_profile VALUES (1, 'fixture', 'machine', 0)"); },
    });
    const before = hash(source.dbPath);
    snapshot = await createVerifiedSnapshot({ source, root, parent: path.join(root, "exports") });
    const destination = path.join(root, "refused");
    let attempts = 0;
    await expect(restoreBackupSnapshot(snapshot.snapshotPath, destination, {
      fs: { syncFile(file) {
        if (path.basename(file) !== RESTORE_RECOVERY_FILENAME) return syncFile(file);
        attempts++;
        throw new Error("fixture storage unavailable");
      } },
    })).rejects.toThrow(/persist the recovery report/);
    expect(attempts).toBe(1);
    expect(existsSync(destination)).toBe(false);
    expect(hash(source.dbPath)).toBe(before);
  } finally {
    await snapshot?.service.dispose();
    scope.cleanup();
  }
}, 30_000);
