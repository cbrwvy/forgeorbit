import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decodeMemoryFile, encodeMemoryFile } from "../shared/brain/document.ts";
import { copyRevision } from "./brain-files.ts";
import { setForceLexicalEmbeddingsForTest } from "./brain-embeddings.ts";
import { openBrainStore, type BrainHooks, type BrainStore } from "./brain-store.ts";

let root: string;
let store: BrainStore;
let hooks: BrainHooks;
const open = () => openBrainStore(root, { isRegistered: () => true }, { hooks });
const reopen = () => {
  store.close();
  hooks = {};
  store = open();
};
const remember = () => store.create({ scopeKind: "company", title: "Guide", kind: "fact", content: "Original" }).memory;
const bytes = (id: string) => readFileSync(path.join(root, "memories", id + ".md"), "utf8");

beforeEach(() => {
  setForceLexicalEmbeddingsForTest(true);
  root = mkdtempSync(path.join(tmpdir(), "brain-durability-"));
  hooks = {};
  store = open();
});

afterEach(() => {
  store.close();
  setForceLexicalEmbeddingsForTest(false);
  rmSync(root, { recursive: true, force: true });
});

function coherent(id: string, revision: number, archived: boolean) {
  const status = archived ? "archived" : "active";
  const content = !archived && revision > 1 ? "Updated" : "Original";
  expect(store.read(id)).toMatchObject({ revision, status, content });
  expect(decodeMemoryFile(bytes(id))).toMatchObject({ ok: true, header: { id, revision, status }, body: content });
  const history = store.db!.query("SELECT revision, status FROM brain_revisions WHERE memory_id=? ORDER BY revision").all(id);
  expect(history).toEqual(revision === 1 ? [{ revision, status }] : [{ revision: 1, status: "active" }, { revision, status }]);
  expect(store.status().issues).toEqual([]);
}

for (const op of ["edit", "archive"] as const) {
  const change = (id: string) => op === "edit"
    ? store.update(id, { expectedRevision: 1, content: "Updated" })
    : store.archive(id, 1);

  test("010 " + op + " waits for write ownership before replacing any bytes", () => {
    const { id } = remember();
    const prior = bytes(id);
    const other = new Database(store.layout!.databasePath);
    other.run("BEGIN IMMEDIATE");
    try {
      expect(() => change(id)).toThrow();
      expect(bytes(id)).toBe(prior);
    } finally {
      other.run("ROLLBACK");
      other.close();
    }
    reopen();
    coherent(id, 1, false);
    change(id);
    coherent(id, 2, op === "archive");
    expect(readFileSync(path.join(root, "revisions", id, "1.md"), "utf8")).toBe(prior);
  });

  for (const stage of ["beforeRename", "afterRename", "beforeIndexCommit", "afterIndexCommit"] as const) {
    test("010 " + op + " recovers an interrupted " + stage, () => {
      const { id } = remember();
      const prior = bytes(id);
      hooks[stage] = () => { throw new Error("interrupted"); };
      expect(() => change(id)).toThrow("interrupted");
      reopen();
      if (stage === "afterIndexCommit") {
        coherent(id, 2, op === "archive");
        expect(() => change(id)).toThrow();
      } else {
        coherent(id, 1, false);
        expect(bytes(id)).toBe(prior);
        change(id);
      }
      reopen();
      coherent(id, 2, op === "archive");
      expect(readFileSync(path.join(root, "revisions", id, "1.md"), "utf8")).toBe(prior);
    });
  }

  for (const stage of ["afterRename", "afterIndexCommit"] as const) {
    test("010 " + op + " survives writer exit at " + stage, () => {
      const { id } = remember();
      const child = Bun.spawnSync({
        cmd: [process.execPath, "--no-env-file", "-e", `
          import { openBrainStore } from "./brain-store.ts";
          const store = openBrainStore(process.env.FIXTURE, { isRegistered: () => true }, {
            hooks: { [process.env.EXIT_AT]: () => process.exit(87) },
          });
          if (process.env.OP === "archive") store.archive(process.env.ID, 1);
          else store.update(process.env.ID, { expectedRevision: 1, content: "Updated" });
        `],
        cwd: import.meta.dir,
        env: { HOME: root, TMPDIR: root, FIXTURE: root, ID: id, EXIT_AT: stage, OP: op, BUN_CONFIG_NO_INSTALL: "1" },
      });
      expect(child.exitCode, child.stderr.toString()).toBe(87);
      reopen();
      if (stage === "afterRename") {
        coherent(id, 1, false);
        change(id);
      }
      reopen();
      coherent(id, 2, op === "archive");
    });
  }
}

test("010/022 project rebind rolls back every replaced file and refuses contested targets", () => {
  const create = (projectPath: string) => store.create({
    scopeKind: "project", projectPath, title: "Guide", kind: "fact", content: "Original",
  }).memory;
  const ids = [create("/fixture/old").id, create("/fixture/old").id];
  const before = ids.map(bytes);
  let changed = 0;
  hooks.afterRename = () => { if (++changed === 2) throw new Error("interrupted move"); };
  expect(() => store.rebindProjectScope("/fixture/old", "/fixture/new")).toThrow("interrupted move");
  expect(ids.map(bytes)).toEqual(before);
  reopen();
  expect(ids.map(id => store.read(id).scope.id)).toEqual(["/fixture/old", "/fixture/old"]);
  create("/fixture/new");
  expect(() => store.rebindProjectScope("/fixture/old", "/fixture/new")).toThrow();
  expect(ids.map(bytes)).toEqual(before);
});

test("010 legacy interrupted archive retains the proposed file and restores only a proven prior revision", () => {
  const { id } = remember();
  const original = bytes(id);
  copyRevision(store.layout!, id, 1, original);
  const old = decodeMemoryFile(original);
  if (!old.ok) throw Error(old.error);
  const next = encodeMemoryFile({ ...old.header, revision: 2, status: "archived", archivedAt: 99, updatedAt: 99 }, old.body);
  writeFileSync(path.join(root, "memories", id + ".md"), next);
  reopen();
  coherent(id, 1, false);
  const revisions = path.join(root, "revisions", id);
  const saved = readdirSync(revisions).find(file => file.startsWith("interrupted-"));
  expect(readFileSync(path.join(revisions, saved!), "utf8")).toBe(next);
  store.archive(id, 1);
  reopen();
  coherent(id, 2, true);
});

test("010/022 relink changes history scope without changing its reviewed body", () => {
  const { id } = store.create({ scopeKind: "project", projectPath: "/fixture/a", title: "Guide", kind: "fact", content: "Original" }).memory;
  store.update(id, { expectedRevision: 1, content: "Updated" });
  store.rebindProjectScope("/fixture/a", "/fixture/b");
  reopen();
  coherent(id, 2, false);
  expect(store.read(id).scope.id).toBe("/fixture/b");
  expect(decodeMemoryFile(readFileSync(path.join(root, "revisions", id, "1.md"), "utf8")))
    .toMatchObject({ header: { scopeId: "/fixture/b", revision: 1 }, body: "Original" });
});
