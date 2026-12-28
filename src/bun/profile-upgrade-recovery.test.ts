import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openBrainStore } from "./brain-store.ts";
import { setForceLexicalEmbeddingsForTest } from "./brain-embeddings.ts";
import { migrate } from "./migrate.ts";
import { migrations } from "./migrations/index.ts";

function connect(file: string) {
  const db = new Database(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON");
  return db;
}

function schema(db: Database) {
  return db.query("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
}

function seedHistory(db: Database) {
  db.run(`INSERT INTO activity_events
    (id,event_type,project_path,actor_type,target_type,target_id,idempotency_key,payload_json,created_at)
    VALUES ('event','task.created','/fixture','owner','task','task','initial','{"title":"Original"}',1)`);
  db.run(`INSERT INTO task_quality_reviews
    (id,task_id,project_path,round,status,verdict,reviewer_harness,reviewer_model,saved_task_json,requested_at)
    VALUES ('review','task','/fixture',1,'complete','PASS','synthetic','model','{}',1)`);
  db.run(`INSERT INTO brain_extraction_candidates
    (id,status,source_event_kind,source_event_id,source_record_ids_json,scope_kind,scope_id,
     title,kind,content,confidence,extraction_method,provenance_json,quality_json,related_memory_ids_json,created_at,updated_at)
    VALUES ('decision','candidate','completed_task','event','["task"]','company','company','Decision',
      'fact','Original body',0.9,'heuristic','{}','{}','[]',1,1)`);
}

function seedLegacyAuthority(db: Database) {
  for (const [revision, status] of [[1, "active"], [2, "revoked"]] as const) {
    db.run(`INSERT INTO autonomy_policies
      (id,revision,status,mode,scope_kind,scope_ref,body_json,digest,created_at,updated_at)
      VALUES ('policy',?,?,'supervised','project','/fixture','{"projects":["/fixture"],"scopeKind":"project"}','digest',1,2)`, [revision, status]);
    db.run(`INSERT INTO autonomy_activations
      (id,policy_id,revision,digest,activated_by,activated_at,expires_at,status,provenance_json,created_at,updated_at)
      VALUES (?,'policy',?,'digest','owner',1,9999999999999,?,'{}',1,2)`, ["grant-" + revision, revision, status]);
  }
  for (const state of ["reserved", "released"]) {
    db.run(`INSERT INTO autonomy_action_reservations
      (id,activation_id,policy_id,revision,action,target_key,task_id,project_path,status,created_at,updated_at)
      VALUES (?,'grant-1','policy',1,'launch_task',?,?,'/fixture',?,2,2)`, [state, state, state, state]);
  }
}

test("a schema-155 WAL upgrade interrupted inside 158 resumes with closed grants, original history and one recoverable Brain approval", () => {
  const root = mkdtempSync(path.join(tmpdir(), "fo-upgrade-"));
  const file = path.join(root, "old.sqlite");
  let db = connect(file);
  const fresh = connect(path.join(root, "fresh.sqlite"));
  setForceLexicalEmbeddingsForTest(true);
  try {
    const start = migrations.findIndex(m => m.id === "156_autonomy_controls");
    expect(migrations[start - 1]?.id).toBe("155_custom_cli_harnesses");
    migrate(db, migrations.slice(0, start));
    seedHistory(db);
    seedLegacyAuthority(db);
    const history = db.query("SELECT * FROM activity_events").all();
    db.close();

    // Terminate inside the real migration transaction after SQL, before its ledger insert.
    // Earlier migrations must remain durable and the partial DDL must disappear.
    const child = spawnSync(process.execPath, ["--no-env-file", "-e", `
      import { Database } from "bun:sqlite";
      import { migrate } from "./migrate.ts";
      import { migrations } from "./migrations/index.ts";
      const db = new Database(process.env.UPGRADE_FIXTURE);
      db.run("PRAGMA foreign_keys=ON");
      migrate(db, migrations.map(m => m.id === "158_brain_decisions"
        ? { ...m, apply(d) {
            m.apply?.(d);
            if (d.query("SELECT count(*) AS n FROM brain_approval_publications").get().n === 0) process.exit(81);
          } }
        : m));
    `], { cwd: import.meta.dir, env: { ...process.env, UPGRADE_FIXTURE: file }, timeout: 3000 });
    db = connect(file);
    expect(child.status, child.stderr.toString()).toBe(81);
    expect(db.query("SELECT id FROM _migrations ORDER BY id DESC LIMIT 1").get()).toEqual({ id: "157_project_relink_history" });
    expect(db.query("SELECT name FROM sqlite_master WHERE name='brain_approval_publications'").get()).toBeNull();
    expect(migrate(db, migrations)).toEqual(migrations.slice(start + 2).map(m => m.id));
    migrate(fresh, migrations);
    seedHistory(fresh);
    expect(schema(db)).toEqual(schema(fresh));
    expect(db.query("SELECT id,status FROM autonomy_activations ORDER BY id").all()).toEqual([
      { id: "grant-1", status: "revoked" }, { id: "grant-2", status: "revoked" },
    ]);
    expect(db.query("SELECT id,status FROM autonomy_action_reservations ORDER BY id").all()).toEqual([
      { id: "released", status: "released" }, { id: "reserved", status: "cancelled" },
    ]);
    expect(db.query("SELECT activation_id FROM autonomy_action_coverage WHERE reservation_id='released' ORDER BY activation_id").all())
      .toEqual([{ activation_id: "grant-1" }, { activation_id: "grant-2" }]);
    expect(db.query("SELECT count(*) AS n FROM autonomy_recovery_journal WHERE kind='policy_superseded'").get()).toEqual({ n: 1 });

    for (const [name, core] of [["old", db], ["fresh", fresh]] as const) {
      expect(core.query("SELECT * FROM activity_events").all()).toEqual(history);
      expect(() => core.run("UPDATE activity_events SET project_path='/other'")).toThrow();
      expect(core.query("SELECT verdict,staged_fingerprint,staged_test_request_id FROM task_quality_reviews").get())
        .toEqual({ verdict: "PASS", staged_fingerprint: null, staged_test_request_id: null });

      // Simulate a committed approval whose separate Brain publication did not run.
      const memory = crypto.randomUUID();
      core.transaction(() => {
        core.run("UPDATE brain_extraction_candidates SET status='approved', memory_id=?, content='Reviewed body', decided_at=4 WHERE id='decision'", [memory]);
        core.run("INSERT INTO brain_approval_publications(candidate_id,memory_id,decided_at) VALUES ('decision',?,4)", [memory]);
      }).immediate();
      const filename = path.join(root, name + ".sqlite");
      core.close();
      for (let round = 0; round < 2; round++) {
        const reopened = connect(filename);
        try {
          expect(migrate(reopened, migrations)).toEqual([]);
          expect(reopened.query("PRAGMA foreign_key_check").all()).toEqual([]);
          expect(reopened.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
          const brain = openBrainStore(path.join(root, name), { isRegistered: () => true }, { decisions: reopened });
          try {
            expect(brain.read(memory)).toMatchObject({ content: "Reviewed body", revision: 1 });
            expect(brain.db!.query("SELECT id FROM brain_memories").all()).toEqual([{ id: memory }]);
            expect(reopened.query("SELECT memory_id FROM brain_approval_publications WHERE published_at IS NOT NULL").all()).toEqual([{ memory_id: memory }]);
          } finally { brain.close(); }
        } finally { reopened.close(); }
      }
    }
  } finally {
    setForceLexicalEmbeddingsForTest(false);
    db.close();
    fresh.close();
    rmSync(root, { recursive: true, force: true });
  }
});
