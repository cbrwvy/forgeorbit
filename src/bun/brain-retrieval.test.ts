import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setForceLexicalEmbeddingsForTest, setTestMockEmbeddingGenerator } from "./brain-embeddings.ts";
import { openBrainStore, type BrainStore } from "./brain-store.ts";

let root: string;
let store: BrainStore;
const projectPath = "/fixture/alpha";
const registered = new Set<string>();
const open = () => openBrainStore(root, { isRegistered: p => registered.has(p) });
const reopen = () => { store.close(); store = open(); };
const remember = (title: string, project?: string) => store.create({
  scopeKind: project ? "project" : "company", projectPath: project, title, kind: "fact", content: "Needle text",
}).memory.id;
const file = (id: string) => path.join(root, "memories", id + ".md");
const vector = () => [1, ...Array(383).fill(0)];
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "brain-retrieval-"));
  registered.add(projectPath);
  registered.add("/fixture/beta");
  setForceLexicalEmbeddingsForTest(true);
  store = open();
});
afterEach(() => {
  store.close();
  registered.clear();
  setForceLexicalEmbeddingsForTest(false);
  setTestMockEmbeddingGenerator(null);
  rmSync(root, { recursive: true, force: true });
});

for (const mode of ["lexical", "hybrid", "semantic"] as const) {
  test("013 " + mode + " verifies registration, bytes and scope before ranking", async () => {
    const missing = remember("Needle missing");
    const corrupt = remember("Needle corrupt", projectPath);
    const moved = remember("Needle moved", projectPath);
    const healthy = remember("Needle intact", projectPath);
    const shared = remember("Needle inherited");
    unlinkSync(file(missing));
    writeFileSync(file(corrupt), readFileSync(file(corrupt), "utf8") + "x");
    writeFileSync(file(moved), readFileSync(file(moved), "utf8").replace(projectPath, "/fixture/beta"));
    reopen();
    setTestMockEmbeddingGenerator(vector);
    const query = { scopeKind: "project", text: "Needle", projectPath, mode } as const;
    const result = await store.searchReport({ ...query, inheritCompany: true });
    expect(result.total).toBe(2);
    expect(result.results.map(r => r.id).sort()).toEqual([healthy, shared].sort());
    expect((await store.searchReport({ ...query, projectPath: "/fixture/beta" })).total).toBe(0);
    expect((await store.searchReport({ scopeKind: "company", text: "Needle", mode })).results.map(r => r.id)).toEqual([shared]);
    registered.delete(projectPath);
    await expect(store.searchReport(query)).rejects.toThrow("not registered");
    registered.add(projectPath);
    expect((await store.searchReport(query)).results.map(r => r.id)).toEqual([healthy]);
  });
}

test("013 index changes during asynchronous generation cannot leave stale hits", async () => {
  const stale = remember("Needle stale", projectPath);
  remember("Needle uncached", projectPath);
  let changed = 0;
  setTestMockEmbeddingGenerator((text) => {
    if (text.includes("uncached") && !changed) {
      changed++;
      const writer = open();
      writer.archive(stale, 1);
      writer.close();
    }
    return vector();
  });
  const query = { scopeKind: "project", projectPath, text: "Needle", mode: "hybrid" } as const;
  const report = await store.searchReport(query);
  expect(changed).toBe(1);
  expect(report.results.map(r => r.id)).not.toContain(stale);
  expect(report.total).toBe(1);
  setTestMockEmbeddingGenerator(() => { registered.delete(projectPath); return vector(); });
  await expect(store.searchReport(query)).rejects.toThrow("not registered");
});

test("013 a committed edit or scope move during generation cannot leak the old snippet", async () => {
  const id = remember("Needle disputed", projectPath);
  const query = { scopeKind: "project", projectPath, text: "Needle", mode: "hybrid" } as const;
  let changed = false;
  setTestMockEmbeddingGenerator(text => {
    if (!changed && text.includes("disputed")) {
      changed = true;
      const other = open();
      other.update(id, { expectedRevision: 1, content: "Only the replacement text" });
      other.close();
    }
    return vector();
  });
  const edited = await store.searchReport(query);
  expect(edited.total).toBe(1);
  expect(edited.results[0]).toMatchObject({ id, revision: 2, snippet: "Only the replacement text" });
  setTestMockEmbeddingGenerator(() => {
    const other = open();
    other.rebindProjectScope(projectPath, "/fixture/beta");
    other.close();
    return vector();
  });
  expect((await store.searchReport(query)).total).toBe(0);
  reopen();
  setTestMockEmbeddingGenerator(vector);
  expect((await store.searchReport({ ...query, projectPath: "/fixture/beta" })).total).toBe(1);
});

test("014 coverage follows current compatible vectors through edit, archive and failed rebuild", async () => {
  const status = (indexedCount: number, activeCount: number, coveragePercent: number) =>
    expect(store.getEmbeddingStatus()).toMatchObject({ indexedCount, activeCount, coveragePercent });
  setTestMockEmbeddingGenerator(vector);
  status(0, 0, 100);
  const first = remember("Archived");
  const second = remember("Keep");
  await store.rebuildEmbeddings();
  status(2, 2, 100);
  store.archive(first, 1);
  status(1, 1, 100);
  setTestMockEmbeddingGenerator(null);
  store.update(second, { expectedRevision: 1, content: "New revision" });
  expect(await store.rebuildEmbeddings()).toEqual({ total: 1, embedded: 0, failed: 1 });
  reopen();
  setTestMockEmbeddingGenerator(vector);
  status(0, 1, 0);
  for (const invalid of ["model='other'", "dimension=2", "content_sha256='stale'", "vector_json='[]'"]) {
    await store.rebuildEmbeddings();
    status(1, 1, 100);
    store.db!.run("UPDATE brain_embeddings SET " + invalid + " WHERE memory_id=? AND revision=2", [second]);
    status(0, 1, 0);
  }
  await store.rebuildEmbeddings();
  reopen();
  status(1, 1, 100);
  unlinkSync(file(second));
  status(0, 0, 100);
});

test("015 semantic unavailability is distinct from hybrid fallback and lexical matches", async () => {
  const query = { scopeKind: "company", text: "Exact title" } as const;
  const id = remember(query.text);
  expect(await store.searchReport({ ...query, mode: "semantic" })).toEqual({ mode: "semantic-unavailable", total: 0, results: [] });
  for (const mode of ["hybrid", "lexical"] as const) {
    const report = await store.searchReport({ ...query, mode });
    expect(report).toMatchObject({ mode: "lexical", total: 1 });
    expect(report.results[0]?.id).toBe(id);
  }
  setTestMockEmbeddingGenerator(vector);
  expect(await store.searchReport({ ...query, mode: "semantic" })).toMatchObject({ mode: "semantic", total: 1 });
});
