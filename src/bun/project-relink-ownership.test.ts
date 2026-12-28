import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { realpathSync, renameSync, symlinkSync } from "node:fs";
import path from "node:path";
import { composeEffectiveKnowledgeLaunchPrompt, embedEffectiveKnowledgeBodies } from "../shared/knowledge/effective.ts";
import { projectMetaKey } from "../shared/project-wizard.ts";
import { DEFAULT_HANDSOFF_POLICY } from "../shared/handsoff.ts";
import { ensureDir, makeRoot } from "./fixtures/profile-activation-test-util.ts";
import { KnowledgeCore } from "./knowledge-core.ts";
import { createKnowledgeFiles } from "./knowledge-files.ts";
import { setProjectInheritanceSettings } from "./knowledge-inheritance-store.ts";
import { effectiveKnowledgeForProject } from "./knowledge-effective.ts";
import { relinkProject } from "./project-relink.ts";

const scope = makeRoot("fo-project-move-");
const root = realpathSync(scope.root);
const prior = [process.env.FORGEORBIT_DATA_DIR, process.env.AGETOR_DATA_DIR];
process.env.FORGEORBIT_DATA_DIR = process.env.AGETOR_DATA_DIR = path.join(root, "data");
const { db, projects, dataDir } = await import("./db.ts");
const { projectTasks } = await import("./project-ownership.ts");
const { registerProject } = await import("./project-register.ts");
if (dataDir !== path.join(root, "data")) throw new Error("Unexpected test profile");

afterAll(() => {
  db.close();
  scope.cleanup();
  for (const [i, key] of ["FORGEORBIT_DATA_DIR", "AGETOR_DATA_DIR"].entries()) {
    if (prior[i] === undefined) delete process.env[key];
    else process.env[key] = prior[i];
  }
});

function register(folder: string) {
  expect(registerProject({ path: ensureDir(folder), name: path.basename(folder), rejectDuplicate: true }).ok).toBe(true);
}

function task(id: string, dir: string) {
  db.run(`INSERT INTO tasks (id,title,prompt,"column",agent,workdir,created_at,updated_at)
    VALUES (?, 'Title','Private','backlog','claude-code',?,1,2)`, [id, ensureDir(dir)]);
}

const owned = (p: string, fresh = false) => projectTasks(p, { fresh }).map(t => t.id).sort();

test("023 notes, inheritance, preferences and descendant tasks stay private after a move and reuse", () => {
  const oldPath = path.join(root, "App");
  const newPath = path.join(root, "Renamed");
  const sibling = oldPath + "-neighbor";
  const nested = path.join(oldPath, "sub-project");
  for (const folder of [oldPath, sibling, nested]) register(folder);
  task("root", oldPath);
  task("sub", path.join(oldPath, "folder", "src"));
  task("sibling", sibling);
  task("nested", path.join(nested, "src"));
  const files = createKnowledgeFiles(path.join(dataDir, "knowledge"));
  const core = new KnowledgeCore(db, files);
  const note = core.create({ owner: { kind: "project", id: oldPath }, title: "Details",
    description: "", category: "general", tags: [], sensitive: false, content: "Prior text" });
  core.update(note.id, { expectedRevision: 1, content: "Distinctive private text" });
  const revisions = core.revisions(note.id);
  setProjectInheritanceSettings(db, oldPath, { acceptCompany: true }, 1);
  db.run("INSERT INTO preferences VALUES (?, 'description', 1)", [projectMetaKey(oldPath)]);
  db.run("INSERT INTO project_account_preferences VALUES (?, 'developer', 'preferred', 1)", [oldPath]);
  const policy = JSON.stringify({ ...DEFAULT_HANDSOFF_POLICY, enabled: false, maxFixRounds: 0 });
  db.run("INSERT INTO project_handsoff_policies VALUES (?, ?, 3, NULL, 1)", [oldPath, policy]);
  db.run("INSERT INTO runs (id,task_id,agent,status,started_at,ended_at,knowledge_snapshot) VALUES ('history','sub','claude-code','succeeded',1,2,?)", [oldPath]);
  const runs = db.query("SELECT * FROM runs").all();
  renameSync(oldPath, newPath);
  relinkProject({ oldPath, newPath }, { db, dataDir });
  register(oldPath);
  ensureDir(path.join(oldPath, "folder", "src"));
  expect(owned(oldPath, true)).toEqual([]);
  expect(owned(newPath, true)).toEqual(["root", "sub"]);
  expect(owned(sibling, true)).toEqual(["sibling"]);
  expect(owned(nested, true)).toEqual(["nested"]);
  const reopened = new Database(path.join(dataDir, "agetor.sqlite"), { readonly: true });
  try {
    for (const connection of [db, reopened]) {
      const notes = new KnowledgeCore(connection, files);
      expect(notes.revisions(note.id)).toEqual(revisions);
      expect(notes.read(note.id, 1).content).toBe("Prior text");
      expect(notes.read(note.id).content).toBe("Distinctive private text");
      expect(connection.query("SELECT * FROM runs").all()).toEqual(runs);
      expect(connection.query("SELECT project_path FROM project_account_preferences").all()).toEqual([{ project_path: newPath }]);
      expect(connection.query("SELECT project_path,policy_json,revision FROM project_handsoff_policies").all())
        .toEqual([{ project_path: newPath, policy_json: policy, revision: 3 }]);
      expect(connection.query("SELECT workdir FROM tasks WHERE id='sub'").get()).toEqual({ workdir: path.join(newPath, "folder", "src") });
      for (const project of [newPath, oldPath]) {
        const moved = project === newPath;
        expect(notes.list({ kind: "project", id: project }).documents.map(d => d.id)).toEqual(moved ? [note.id] : []);
        expect(connection.query("SELECT value FROM preferences WHERE key=?").get(projectMetaKey(project)))
          .toEqual(moved ? { value: "description" } : null);
        const result = effectiveKnowledgeForProject(connection, notes, project)!;
        expect(result.snapshot.settings.acceptCompany).toBe(moved);
        const prompt = embedEffectiveKnowledgeBodies(composeEffectiveKnowledgeLaunchPrompt(result.snapshot, "work"), result.preview.documents);
        expect(prompt.includes("Distinctive private text")).toBe(moved);
      }
    }
  } finally { reopened.close(); }
});

test("022/023 a paused workspace grant blocks path reuse until explicitly retired", () => {
  const oldPath = path.join(root, "Authorized");
  const newPath = path.join(root, "Changed");
  register(oldPath);
  const policy = JSON.stringify({ projects: [oldPath] });
  db.run(`INSERT INTO autonomy_policies VALUES
    ('test-policy', 1, 'paused', 'full-autonomy', 'workspace', 'company', NULL, ?, 'digest', 1, 2)`, [policy]);
  db.run(`INSERT INTO autonomy_activations VALUES
    ('test-grant', 'test-policy', 1, 'digest', 'owner', 1, 9999999999999, 'paused', '{}', 1, 2)`);
  renameSync(oldPath, newPath);
  const version = projects.version();
  expect(() => relinkProject({ oldPath, newPath }, { db, dataDir })).toThrow(/autonomy/);
  expect(projects.version()).toBe(version);
  expect(db.query("SELECT body_json, status FROM autonomy_policies WHERE id='test-policy'").get())
    .toEqual({ body_json: policy, status: "paused" });
  db.run("UPDATE autonomy_activations SET status='revoked' WHERE id='test-grant'");
  db.run("UPDATE autonomy_policies SET status='revoked' WHERE id='test-policy'");
  relinkProject({ oldPath, newPath }, { db, dataDir });
  expect(projects.get(newPath)?.path).toBe(newPath);
  expect(db.query("SELECT body_json, status FROM autonomy_policies WHERE id='test-policy'").get())
    .toEqual({ body_json: policy, status: "revoked" });
});

test("024 committed ownership is visible without a poll or TTL even with warmed roots", () => {
  const oldPath = path.join(root, "Warm");
  const newPath = path.join(root, "WarmMoved");
  register(oldPath);
  task("warm", oldPath);
  task("warm-sub", path.join(oldPath, "sub"));
  expect(owned(oldPath)).toEqual(["warm", "warm-sub"]);
  expect(owned(newPath)).toEqual([]);
  const version = projects.version();
  renameSync(oldPath, newPath);
  relinkProject({ oldPath, newPath }, { db, dataDir });
  expect(projects.version()).toBe(version + 1);
  expect(owned(newPath)).toEqual(["warm", "warm-sub"]);
  expect(owned(newPath)).toEqual(owned(newPath, true));
  register(oldPath);
  expect(owned(oldPath)).toEqual([]);
});

for (const reason of ["symlink escape", "unresolved descendant", "nested target", "unowned preference", "late SQL rejection"]) {
  test(`023/024 reject ${reason} without partial writes or stale owners`, () => {
    const oldPath = path.join(root, "old " + reason);
    const newPath = path.join(root, "new " + reason);
    register(oldPath);
    task(reason, path.join(oldPath, "sub"));
    if (reason === "symlink escape") {
      renameSync(path.join(oldPath, "sub"), path.join(root, "external"));
      symlinkSync(path.join(root, "external"), path.join(oldPath, "sub"));
    }
    if (reason === "unresolved descendant") renameSync(path.join(oldPath, "sub"), path.join(root, "missing"));
    if (reason === "unowned preference") setProjectInheritanceSettings(db, newPath, { acceptCompany: true }, 1);
    if (reason === "late SQL rejection") db.run("CREATE TEMP TRIGGER block_move BEFORE UPDATE ON cluster_project_memberships BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    if (reason === "late SQL rejection") {
      db.run("INSERT INTO clusters (id, name, created_at, updated_at) VALUES ('reject', 'Reject', 1, 1)");
      db.run("INSERT INTO cluster_project_memberships VALUES (?, 'reject', 1, 1)", [oldPath]);
    }
    renameSync(oldPath, newPath);
    if (reason === "nested target") register(path.join(newPath, "sub"));
    const version = projects.version();
    const cached = owned(oldPath);
    try {
      expect(() => relinkProject({ oldPath, newPath }, { db, dataDir })).toThrow();
      expect(projects.version()).toBe(version);
      expect(owned(oldPath)).toEqual(cached);
      expect(owned(newPath)).toEqual([]);
      expect(projects.get(newPath)).toBeNull();
      expect(projects.get(oldPath)?.path).toBe(oldPath);
      expect(db.query("SELECT workdir FROM tasks WHERE id = ?").get(reason)).toEqual({ workdir: path.join(oldPath, "sub") });
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      if (reason === "late SQL rejection") db.run("DROP TRIGGER block_move");
    }
  });
}
