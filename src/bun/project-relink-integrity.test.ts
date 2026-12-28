import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync, realpathSync, renameSync } from "node:fs";
import path from "node:path";
import { ActivityJournalCore } from "./activity-journal-core.ts";
import {
  createSyntheticProfile, createVerifiedSnapshot, ensureDir, isolatedProbeEnv, makeRoot,
  runProbeSync, sha256Bytes, waitForOperation, type VerifiedSnapshot,
} from "./fixtures/profile-activation-test-util.ts";
import { ProfileActivationService } from "./profile-activation.ts";
import { relinkProject } from "./project-relink.ts";
import { KnowledgeCore } from "./knowledge-core.ts";
import { createKnowledgeFiles } from "./knowledge-files.ts";
import { setProjectInheritanceSettings } from "./knowledge-inheritance-store.ts";
import { InfraAutoService } from "./infra-auto/service.ts";
import { openBrainStore } from "./brain-store.ts";
import { effectiveKnowledgeForProject } from "./knowledge-effective.ts";
import { composeEffectiveKnowledgeLaunchPrompt, embedEffectiveKnowledgeBodies } from "../shared/knowledge/effective.ts";
import { decodeMemoryFile } from "../shared/brain/document.ts";

const hash = (file: string) => sha256Bytes(readFileSync(file));

function record(db: Database, folder: string, key: string) {
  new ActivityJournalCore(db, { notify: false }).record({
    eventType: "task.assignment.approved", actorType: "owner", actorId: "owner",
    targetType: "proposal", targetId: key, projectPath: folder, idempotencyKey: key, payload: { note: key },
  });
}

function seed(db: Database, folder: string, journal: boolean, binding: boolean) {
  db.run("INSERT INTO projects (path, name, added_at) VALUES (?, 'Alpha', 1000)", [folder]);
  db.run("UPDATE tasks SET workdir = ?", [folder]);
  db.run("INSERT INTO clusters (id, name, created_at, updated_at) VALUES ('c', 'Team', 1, 1)");
  db.run("INSERT INTO cluster_project_memberships VALUES (?, 'c', 1, 1)", [folder]);
  if (journal) record(db, folder, "original");
  if (binding) {
    new InfraAutoService(db, { git: () => { throw new Error("No git in this fixture"); } }).upsertBinding({
      clusterId: "c", projectPath: folder, role: "application", environment: "development",
      sourceBranch: "main", workflowName: "fixture.yml", adapter: "fake",
    }, "owner");
    db.run(`INSERT INTO infra_authorizations
      (id,kind,digest,project_path,environment,sha,channel,issued_at,expires_at,nonce)
      VALUES ('grant','git','digest',?,'push','sha','synthetic',1,9999999999999,'nonce')`, [folder]);
  }
}

function verify(db: Database, original: unknown[], before: string, after: string, binding: boolean) {
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.query("SELECT * FROM activity_events").all()).toEqual(original);
  const journal = new ActivityJournalCore(db, { notify: false });
  for (const [projectPath, count] of [[before, 0], [after, original.length]] as const) {
    expect(journal.count({ projectPath })).toBe(count);
    const events = journal.list({ projectPath }).events;
    expect(events).toHaveLength(count);
    for (const event of events) {
      expect(event.projectPath).toBe(before);
      expect(event.currentProjectPath).toBe(after);
      expect(journal.get(event.id)?.currentProjectPath).toBe(after);
    }
  }
  expect(db.query("SELECT workdir FROM tasks WHERE id='task-synthetic'").get()).toEqual({ workdir: after });
  expect(db.query("SELECT project_path FROM cluster_project_memberships").get()).toEqual({ project_path: after });
  if (binding) {
    expect(db.query("SELECT project_path FROM infra_bindings").get()).toEqual({ project_path: after });
    expect(db.query("SELECT project_path, revoked_at IS NOT NULL AS revoked FROM infra_authorizations").get())
      .toEqual({ project_path: before, revoked: 1 });
  }
}

for (const journal of [true, false]) for (const binding of [true, false]) {
  const variation = `journal=${journal} binding=${binding}`;
  test(`022 live relink keeps journal bytes and revokes old authority · ${variation}`, () => {
    const scope = makeRoot("fo-relink-active-");
    try {
      const root = realpathSync(scope.root);
      const oldPath = ensureDir(path.join(root, "A"));
      const newPath = path.join(root, "B");
      const profile = createSyntheticProfile(path.join(root, "data"), { seed: db => seed(db, oldPath, journal, binding) });
      const db = new Database(profile.dbPath);
      try {
        db.run("PRAGMA foreign_keys=ON");
        const events = db.query("SELECT * FROM activity_events").all();
        renameSync(oldPath, newPath);
        relinkProject({ oldPath, newPath }, { db, dataDir: profile.dataDir });
        verify(db, events, oldPath, newPath, binding);
        ensureDir(oldPath);
        db.run("INSERT INTO projects (path,name,added_at) VALUES (?, 'Unrelated', 2)", [oldPath]);
        record(db, oldPath, "new");
        const c = new ActivityJournalCore(db, { notify: false });
        expect(c.list({ projectPath: oldPath }).events.map(event => event.targetId)).toEqual(["new"]);
        const third = path.join(root, "C");
        renameSync(newPath, third);
        relinkProject({ oldPath: newPath, newPath: third }, { db, dataDir: profile.dataDir });
        expect(c.count({ projectPath: third })).toBe(events.length);
        expect(c.count({ projectPath: newPath })).toBe(0);
        expect(c.count({ projectPath: oldPath })).toBe(1);
        expect(() => db.run("UPDATE activity_events SET project_path = NULL")).toThrow(/append-only/);
      } finally { db.close(); }
    } finally { scope.cleanup(); }
  });

  test(`022 managed import, preflight and rollback · ${variation}`, async () => {
    const scope = makeRoot("fo-relink-imported-");
    let snapshot: VerifiedSnapshot | undefined;
    try {
      const root = realpathSync(scope.root);
      const oldPath = ensureDir(path.join(root, "A"));
      const newPath = path.join(root, "B");
      const dataDir = path.join(root, "data");
      const marker = "synthetic-credential-relink-fixture";
      const combined = journal && binding;
      let memory = "";
      let events: unknown[] = [];
      const source = createSyntheticProfile(dataDir, {
        throughMigration: journal && !binding ? "155_custom_cli_harnesses" : undefined,
        seed(db) {
          seed(db, oldPath, journal, binding);
          events = db.query("SELECT * FROM activity_events").all();
          db.run("INSERT INTO owner_trust_profile VALUES (1,'test','machine',0)");
          const notes = new KnowledgeCore(db, createKnowledgeFiles(path.join(dataDir, "knowledge")));
          const note = notes.create({ owner: { kind: "project", id: oldPath }, title: "Private", description: "",
            category: "general", tags: [], sensitive: false, content: "Private project note" });
          notes.update(note.id, { expectedRevision: 1, content: "Edited private project note" });
          setProjectInheritanceSettings(db, oldPath, { acceptCompany: true }, 1);
          if (combined) {
            db.run("INSERT INTO harnesses (id,kind,label,env_json,created_at,updated_at) VALUES ('fixture','claude-code','Alias',?,1,1)",
              [JSON.stringify({ LANG: "C", ARBITRARY: marker })]);
            db.run(`INSERT INTO tasks (id,title,prompt,"column",agent,workdir,created_at,updated_at)
              VALUES ('sub', 'Nested', 'Private', 'backlog', 'claude-code', ?, 1, 2)`, [ensureDir(path.join(oldPath, "sub"))]);
            const brain = openBrainStore(path.join(dataDir, "brain"), { isRegistered: p => p === oldPath });
            try {
              memory = brain.create({ scopeKind: "project", projectPath: oldPath,
                title: "Decision", kind: "fact", content: "Initial scope" }).memory.id;
              brain.update(memory, { expectedRevision: 1, content: "Revised and private" });
            } finally { brain.close(); }
          }
        },
      });
      const sourceHash = hash(source.dbPath);
      snapshot = await createVerifiedSnapshot({ source, root, parent: path.join(root, "exports") });
      const { service, verificationId, snapshotPath } = snapshot;
      const exported = hash(path.join(snapshotPath, "database.sqlite"));
      expect(readFileSync(path.join(snapshotPath, "database.sqlite")).includes(marker)).toBe(false);
      await service.previewRestore(snapshotPath, verificationId);
      renameSync(oldPath, newPath);
      const operation = await waitForOperation(service,
        service.startRestore({ snapshotPath, verificationId, managed: true, destinationName: "candidate" }).id);
      expect(operation.state).toBe("completed");
      const candidatePath = operation.destinationPath!;
      const activation = new ProfileActivationService({ activeDataDir: dataDir, baseDataDir: dataDir });
      expect(activation.inspectCandidate(candidatePath).code).toBe("REQUIRES_EXTERNAL_RECOVERY");
      const candidateDb = path.join(candidatePath, "agetor.sqlite");
      expect(readFileSync(candidateDb).includes(marker)).toBe(false);
      const beforeMove = hash(candidateDb);
      expect(() => activation.relinkCandidateProject({ candidatePath, oldPath, newPath: dataDir + "/missing" })).toThrow();
      expect(hash(candidateDb)).toBe(beforeMove);
      expect(activation.relinkCandidateProject({ candidatePath, oldPath, newPath }).readiness).toBe("ready");
      expect(activation.inspectCandidate(candidatePath).ok).toBe(true);
      const db = new Database(candidateDb, { readonly: true });
      try {
        verify(db, events, oldPath, newPath, binding);
        expect(db.query("SELECT owner_id FROM knowledge_documents").get()).toEqual({ owner_id: newPath });
        expect(db.query("SELECT scope_id FROM knowledge_inheritance_settings").get()).toEqual({ scope_id: newPath });
        expect(db.query("SELECT sealed FROM owner_trust_profile").get()).toEqual({ sealed: 1 });
      } finally { db.close(); }
      expect(hash(path.join(snapshotPath, "database.sqlite"))).toBe(exported);
      expect(hash(source.dbPath)).toBe(sourceHash);
      const env = isolatedProbeEnv({ baseDataDir: dataDir });
      expect(runProbeSync("prepare", env, candidatePath).exitCode).toBe(0);
      expect(runProbeSync("open-db", env).json).toMatchObject({ dataDir: candidatePath });
      if (combined) {
        const active = new Database(candidateDb);
        try {
          ensureDir(path.join(oldPath, "sub"));
          active.run("INSERT INTO projects (path, name, added_at) VALUES (?, 'Unrelated', 10)", [oldPath]);
        } finally { active.close(); }
        expect(runProbeSync("open-db", env).json).toMatchObject({ dataDir: candidatePath, taskCount: 2 });
        const reopened = new Database(candidateDb, { readonly: true });
        const brain = openBrainStore(path.join(candidatePath, "brain"), { isRegistered: p => [oldPath, newPath].includes(p) });
        try {
          expect(brain.read(memory)).toMatchObject({ revision: 2, content: "Revised and private", scope: { id: newPath } });
          expect(reopened.query("SELECT workdir FROM tasks WHERE id='sub'").get()).toEqual({ workdir: path.join(newPath, "sub") });
          expect(reopened.query("SELECT env_json FROM harnesses WHERE id='fixture'").get()).toEqual({ env_json: '{"LANG":"C"}' });
          expect(reopened.query("SELECT sealed FROM owner_trust_profile").get()).toEqual({ sealed: 1 });
          verify(reopened, events, oldPath, newPath, true);
          const notes = new KnowledgeCore(reopened, createKnowledgeFiles(path.join(candidatePath, "knowledge")));
          for (const p of [oldPath, newPath]) {
            const bundle = effectiveKnowledgeForProject(reopened, notes, p)!;
            expect(bundle.snapshot.settings.acceptCompany).toBe(p === newPath);
            const prompt = embedEffectiveKnowledgeBodies(composeEffectiveKnowledgeLaunchPrompt(bundle.snapshot, "Task"), bundle.preview.documents);
            expect(prompt.includes("Edited private project note")).toBe(p === newPath);
          }
        } finally { brain.close(); reopened.close(); }
      }
      expect(runProbeSync("rollback", env).exitCode).toBe(0);
      expect(runProbeSync("startup", env).json).toMatchObject({ activeDataDir: dataDir });
      expect(hash(source.dbPath)).toBe(sourceHash);
    } finally {
      await snapshot?.service.dispose();
      scope.cleanup();
    }
  }, 60_000);
}

// Exercise both sides of the project commit and again after the Brain
// commit. Exit the writer without running its catch or finally blocks.
for (const phase of ["afterRename", "beforeIndexCommit", "afterIndexCommit"]) {
  test(`022/023 recover interrupted relink at ${phase} before reusing a folder`, async () => {
    const fixture = makeRoot("fo-relink-interrupt-");
    try {
      const root = realpathSync(fixture.root);
      const oldPath = ensureDir(path.join(root, "A"));
      const newPath = path.join(root, "B");
      const dataDir = path.join(root, "data");
      const submission = { scopeKind: "project", projectPath: oldPath, requestId: "private-memory-request",
        title: "Private", kind: "fact", content: "Initial scope" } as const;
      let memory = "";
      const profile = createSyntheticProfile(dataDir, {
        seed(db) {
          seed(db, oldPath, true, false);
          db.run(`INSERT INTO tasks (id,title,prompt,"column",agent,workdir,created_at,updated_at)
            VALUES ('child','Nested','Private','backlog','claude-code',?,1,2)`, [ensureDir(path.join(oldPath, "src"))]);
          const notes = new KnowledgeCore(db, createKnowledgeFiles(path.join(dataDir, "knowledge")));
          notes.create({ owner: { kind: "project", id: oldPath }, title: "Private", description: "",
            category: "general", tags: [], sensitive: false, content: "Private note" });
          const brain = openBrainStore(path.join(dataDir, "brain"), { isRegistered: p => p === oldPath });
          try {
            memory = brain.create(submission).memory.id;
            brain.update(memory, { expectedRevision: 1, content: "Private decision" });
          } finally { brain.close(); }
        },
      });
      renameSync(oldPath, newPath);
      const env = isolatedProbeEnv({ baseDataDir: dataDir, extra: {
        PHASE: phase, OLD_FOLDER: oldPath, NEW_FOLDER: newPath, BUN_CONFIG_NO_INSTALL: "1",
      } });
      const child = Bun.spawnSync({
        cwd: import.meta.dir, env,
        cmd: [process.execPath, "--no-env-file", "-e", `
          import { db, dataDir } from "./db.ts";
          import { openBrainStore, brainDirectory } from "./brain-store.ts";
          import { relinkProject } from "./project-relink.ts";
          const { PHASE, OLD_FOLDER: oldPath, NEW_FOLDER: newPath } = process.env;
          const brainStore = openBrainStore(brainDirectory(dataDir), {
            isRegistered: p => !!db.query("SELECT 1 FROM projects WHERE path=?").get(p),
          }, { hooks: { [PHASE]: () => process.exit(87) } });
          relinkProject({ oldPath, newPath }, { db, dataDir, brainStore });
        `],
      });
      expect(child.exitCode, child.stderr.toString()).toBe(87);
      const app = new Database(profile.dbPath);
      const owner = app.query<{ path: string }, []>("SELECT path FROM projects").get()!.path;
      const reused = owner === oldPath ? newPath : oldPath;
      try {
        expect(owner).toBe(phase === "afterRename" ? oldPath : newPath);
        if (owner === oldPath) renameSync(newPath, oldPath);
        ensureDir(path.join(reused, "src"));
        if (owner === newPath) {
          expect(app.query("SELECT old_path,new_path,memory_ids FROM project_relink_recovery").get())
            .toEqual({ old_path: oldPath, new_path: newPath, memory_ids: JSON.stringify([memory]) });
          expect(() => app.run("INSERT INTO projects (path,name,added_at) VALUES (?, 'Unrelated', 2)", [reused]))
            .toThrow(/relink/);
          expect(() => app.run("UPDATE projects SET path=? WHERE path=?", [reused, owner])).toThrow(/relink/);
        }
      } finally { app.close(); }
      const indexFile = path.join(dataDir, "brain", "index.sqlite");
      const index = new Database(indexFile);
      try {
        expect(index.query("SELECT scope_id FROM brain_memories WHERE id=?").get(memory))
          .toEqual({ scope_id: phase === "afterIndexCommit" ? newPath : oldPath });
      } finally { index.close(); }
      if (phase === "beforeIndexCommit") {
        // Do not open an empty replacement index or release the old folder.
        renameSync(indexFile, indexFile + ".held");
        try {
          const blocked = runProbeSync("open-db", env);
          expect(blocked.exitCode).toBe(3);
          expect(blocked.error?.message).toContain("interrupted project relink");
        } finally { renameSync(indexFile + ".held", indexFile); }
      }
      const registered = Bun.spawnSync({
        cwd: import.meta.dir, env: { ...env, OWNER_PATH: owner, REUSED_PATH: reused },
        cmd: [process.execPath, "--no-env-file", "-e", `
          import { db } from "./db.ts";
          import { registerProject } from "./project-register.ts";
          import { projectTasks } from "./project-ownership.ts";
          const { OWNER_PATH: owner, REUSED_PATH: reused } = process.env;
          if (!registerProject({path: reused, name: "Unrelated", rejectDuplicate: true}).ok) throw Error("registration failed");
          for (const fresh of [false, true]) {
            const ids = projectTasks(owner, {fresh}).map(t => t.id).sort();
            if (ids.join(",") !== "child,task-synthetic" || projectTasks(reused, {fresh}).length) throw Error("wrong owner");
          }
          db.close();
        `],
      });
      expect(registered.exitCode, registered.stderr.toString()).toBe(0);
      expect(runProbeSync("open-db", env).exitCode).toBe(0);
      const reopened = new Database(profile.dbPath, { readonly: true });
      const brain = openBrainStore(path.join(dataDir, "brain"), {
        isRegistered: p => !!reopened.query("SELECT 1 FROM projects WHERE path=?").get(p),
      });
      try {
        const notes = new KnowledgeCore(reopened, createKnowledgeFiles(path.join(dataDir, "knowledge")));
        const journal = new ActivityJournalCore(reopened, { notify: false });
        for (const projectPath of [reused, owner]) {
          const original = projectPath === owner;
          const hits = await brain.searchReport({ scopeKind: "project", projectPath, text: "Private", mode: "lexical" });
          expect(hits.results.map(hit => hit.id)).toEqual(original ? [memory] : []);
          expect(notes.list({ kind: "project", id: projectPath }).documents).toHaveLength(original ? 1 : 0);
          const bundle = effectiveKnowledgeForProject(reopened, notes, projectPath)!;
          const prompt = embedEffectiveKnowledgeBodies(composeEffectiveKnowledgeLaunchPrompt(bundle.snapshot, "Task"), bundle.preview.documents);
          expect(prompt.includes("Private note")).toBe(original);
          expect(journal.count({ projectPath })).toBe(original ? 1 : 0);
        }
        expect(brain.read(memory)).toMatchObject({ revision: 2, content: "Private decision", scope: { id: owner } });
        if (owner === oldPath) {
          expect(brain.create(submission)).toMatchObject({ replayed: true, memory: { id: memory } });
        } else {
          // An exact retry from the unrelated project must not return B's latest private text.
          expect(() => brain.create(submission)).toThrow(/already used/);
          expect(() => brain.recallRequest(submission.requestId, submission)).toThrow(/already used/);
        }
        const prior = readFileSync(path.join(dataDir, "brain", "revisions", memory, "1.md"), "utf8");
        expect(decodeMemoryFile(prior)).toMatchObject({ header: { scopeId: owner, revision: 1 }, body: "Initial scope" });
        expect(reopened.query("SELECT * FROM project_relink_recovery").all()).toEqual([]);
        expect(reopened.query("SELECT workdir FROM tasks WHERE id='task-synthetic'").get()).toEqual({ workdir: owner });
        expect(reopened.query("SELECT workdir FROM tasks WHERE id='child'").get()).toEqual({ workdir: path.join(owner, "src") });
        expect(reopened.query("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally { brain.close(); reopened.close(); }
    } finally { fixture.cleanup(); }
  });
}
