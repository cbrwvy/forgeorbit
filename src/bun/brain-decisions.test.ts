import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setForceLexicalEmbeddingsForTest, setTestMockEmbeddingGenerator } from "./brain-embeddings.ts";
import { openBrainStore, type BrainHooks, type BrainStore } from "./brain-store.ts";

const profile = mkdtempSync(path.join(tmpdir(), "brain-decisions-"));
process.env.FORGEORBIT_DATA_DIR = process.env.AGETOR_DATA_DIR = profile;
const { db, dataDir, projects } = await import("./db.ts");
const { relinkProject } = await import("./project-relink.ts");
const { brainHttp } = await import("./brain-http.ts");
const { approveExtractionCandidate, readExtractionCandidate, rejectExtractionCandidate, setBrainStoreGetter } = await import("./brain-extractor.ts");
const original = { title: "Original", kind: "fact", content: "Original body" };
const edited = { title: "Reviewed", kind: "decision", content: "Reviewed wording" } as const;
const body = JSON.stringify(edited);
let dir: string;
let store: BrainStore;
let hooks: BrainHooks;
const open = () => openBrainStore(dir, { isRegistered: () => true }, { decisions: db, hooks });
const reopen = () => { store.close(); hooks = {}; store = open(); };
function candidate(projectPath = "/fixture") {
  const id = crypto.randomUUID();
  db.run(`INSERT INTO brain_extraction_candidates (
    id, status, source_event_kind, source_event_id, source_record_ids_json, scope_kind, scope_id,
    title, kind, content, confidence, extraction_method, provenance_json, quality_json, related_memory_ids_json,
    created_at, updated_at)
    VALUES (?, 'candidate','completed_task',?, '["fixture"]','project',?,?,?,?,0.8,'heuristic','{}','{}','[]',1,1)`,
    [id, id, projectPath, original.title, original.kind, original.content]);
  return id;
}
const post = async (id: string, payload?: string, action = "approve", headers?: HeadersInit) => {
  const response = await brainHttp(new Request("http://127.0.0.1/brain/candidates/" + id + "/" + action, {
    method: "POST", body: payload, headers,
  }), true, { store });
  return { status: response.status, data: await response.json() };
};
const count = () => store.db!.query("SELECT id FROM brain_memories WHERE status='active' AND durability='committed'").all().length;

beforeEach(() => {
  setForceLexicalEmbeddingsForTest(true);
  dir = mkdtempSync(path.join(profile, "brain-"));
  hooks = {};
  store = open();
  setBrainStoreGetter(() => store);
});
afterEach(() => {
  setBrainStoreGetter(null);
  setTestMockEmbeddingGenerator(null);
  setForceLexicalEmbeddingsForTest(false);
  store.close();
});
afterAll(() => {
  db.close();
  rmSync(profile, { recursive: true, force: true });
});

test("011 approval and rejection have one winner, whichever starts first", async () => {
  const first = candidate();
  const [yes, no] = await Promise.all([post(first, body), post(first, "{}", "reject")]);
  expect([yes.status, no.status]).toEqual([201, 409]);
  const second = candidate();
  const [reject, approve] = await Promise.all([post(second, "{}", "reject"), post(second, body)]);
  expect([reject.status, approve.status]).toEqual([200, 409]);
  reopen();
  expect(readExtractionCandidate(first)).toMatchObject({ ...edited, status: "approved", decisionReason: null });
  expect(readExtractionCandidate(second)).toMatchObject({ status: "rejected", memoryId: null });
  expect(count()).toBe(1);
  const search = await store.searchReport({ scopeKind: "project", projectPath: "/fixture", text: "Reviewed", mode: "lexical" });
  expect(search.results.map(x => x.id)).toEqual([yes.data.memory.id]);
});

for (const lock of ["index", "application"]) {
  test("011 " + lock + " lock leaves approval unexposed and safely rejectable", async () => {
    const id = candidate();
    const other = new Database(lock === "index" ? store.layout!.databasePath : path.join(dataDir, "agetor.sqlite"));
    other.run("BEGIN IMMEDIATE");
    try {
      expect((await post(id, body)).status).toBeGreaterThanOrEqual(400);
    } finally {
      other.run("ROLLBACK");
      other.close();
    }
    expect(readExtractionCandidate(id)).toMatchObject({ ...original, status: "candidate", memoryId: null });
    expect(count()).toBe(0);
    rejectExtractionCandidate(id);
    reopen();
    expect((await post(id, body)).status).toBe(409);
    expect(count()).toBe(0);
    expect((await store.searchReport({ scopeKind: "project", projectPath: "/fixture", text: "Reviewed" })).total).toBe(0);
  });
}

for (const stage of ["afterApprovalDecision", "afterPendingInsert", "afterFileWrite", "afterPublication"] as const) {
  test("011 interruption at " + stage + " resumes exactly the reviewed payload", async () => {
    const id = candidate();
    hooks[stage] = () => { throw new Error("interrupted"); };
    await expect(approveExtractionCandidate(id, edited)).rejects.toThrow("interrupted");
    reopen();
    const approved = readExtractionCandidate(id)!;
    expect(approved).toMatchObject({ ...edited, status: "approved", decisionReason: null });
    expect(store.read(approved.memoryId!)).toMatchObject(edited);
    expect((await post(id, body)).data.memory.id).toBe(approved.memoryId);
    expect((await post(id, JSON.stringify({ content: "Changed" }))).status).toBe(409);
    expect((await post(id, "{}", "reject")).status).toBe(409);
    reopen();
    expect(count()).toBe(1);
    expect(store.db!.query("SELECT * FROM brain_revisions").all()).toHaveLength(1);
    expect(db.query("SELECT * FROM brain_approval_publications WHERE candidate_id=? AND published_at IS NOT NULL").all(id)).toHaveLength(1);
  });
}

test("011/023 relink waits for a published approval to be acknowledged under its original scope", async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "brain-move-")));
  const oldPath = path.join(root, "A"), newPath = path.join(root, "B");
  try {
    mkdirSync(newPath);
    projects.upsert(oldPath, "Original");
    const id = candidate(oldPath);
    hooks.afterPublication = () => { throw new Error("interrupted"); };
    await expect(approveExtractionCandidate(id, edited)).rejects.toThrow("interrupted");
    const memoryId = readExtractionCandidate(id)!.memoryId!;
    const move = () => relinkProject({ oldPath, newPath }, { db, dataDir, brainStore: store });
    expect(move).toThrow(/Brain approval/);
    expect(projects.get(oldPath)).not.toBeNull();
    expect(projects.get(newPath)).toBeNull();
    expect(readExtractionCandidate(id)).toMatchObject({ status: "approved", scopeId: oldPath, memoryId });
    expect(store.read(memoryId)).toMatchObject({ ...edited, scope: { id: oldPath } });
    reopen();
    expect(db.query("SELECT 1 FROM brain_approval_publications WHERE candidate_id=? AND published_at IS NOT NULL").get(id)).toBeTruthy();
    expect(move().reboundBrainMemories).toBe(1);
    reopen();
    expect(readExtractionCandidate(id)).toMatchObject({ status: "approved", scopeId: newPath, memoryId });
    expect((await post(id, body)).data.memory).toMatchObject({ ...edited, id: memoryId, scope: { id: newPath } });
    expect(count()).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("011 one slow embedding starts only after the durable decision", async () => {
  const id = candidate();
  let calls = 0;
  let seen = "";
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  setTestMockEmbeddingGenerator(async () => {
    calls++;
    seen = readExtractionCandidate(id)!.status;
    await barrier;
    return [1, ...Array(383).fill(0)];
  });
  const publishing = approveExtractionCandidate(id, edited);
  try {
    expect(seen).toBe("approved");
    expect(() => rejectExtractionCandidate(id)).toThrow();
    expect(count()).toBe(1);
  } finally {
    release();
  }
  const approved = await publishing;
  expect(calls).toBe(1);
  expect((await approveExtractionCandidate(id, edited)).memory.id).toBe(approved.memory.id);
  expect(calls).toBe(1);
  expect(store.getEmbeddingStatus().indexedCount).toBe(1);
});

test("011 legacy pending and rejected extractions stay quarantined across reopen", async () => {
  const pending = candidate();
  const rejected = candidate();
  rejectExtractionCandidate(rejected);
  const stranded = [pending, rejected].map(requestId => store.createFromExtraction({
    scopeKind: "project", projectPath: "/fixture", requestId, ...edited,
  }, {
    source: "automatic-extraction", approval: "explicit", approvedBy: "owner", sourceEventKind: "completed_task",
    sourceRecordIds: ["fixture"], extractionMethod: "heuristic", confidence: 0.8, note: "Legacy extraction",
  }).memory.id);
  expect(count()).toBe(2);
  reopen();
  reopen();
  expect(count()).toBe(0);
  for (const id of stranded) expect(() => store.read(id)).toThrow();
  expect((await store.searchReport({ scopeKind: "project", projectPath: "/fixture", text: "Reviewed" })).total).toBe(0);
  expect((await post(rejected, body)).status).toBe(409);
  expect((await post(pending, body)).status).toBe(201);
  reopen();
  expect(count()).toBe(1);
  expect(store.db!.query("SELECT * FROM brain_memories WHERE durability='pending'").all()).toHaveLength(2);
});

test("011 interrupted approval resumes in a second process with one request, file and revision", async () => {
  const id = candidate();
  const child = Bun.spawnSync({
    cmd: [process.execPath, "--no-env-file", "-e", `
      import { db } from "./db.ts";
      import { openBrainStore } from "./brain-store.ts";
      import { approveExtractionCandidate } from "./brain-extractor.ts";
      const store = openBrainStore(process.env.FIXTURE, { isRegistered: () => true }, {
        decisions: db, hooks: { afterFileWrite: () => process.exit(86) },
      });
      await approveExtractionCandidate(process.env.ID, JSON.parse(process.env.EDIT), store);
    `],
    cwd: import.meta.dir,
    env: {
      HOME: profile, TMPDIR: profile, FIXTURE: dir, ID: id, EDIT: body, FORGEORBIT_DATA_DIR: profile, AGETOR_DATA_DIR: profile,
      FORGEORBIT_EMBEDDING_MODEL_ROOT: path.join(profile, "absent"), BUN_CONFIG_NO_INSTALL: "1", HF_HUB_OFFLINE: "1",
    },
  });
  expect(child.exitCode, child.stderr.toString()).toBe(86);
  reopen();
  const candidateRow = readExtractionCandidate(id)!;
  expect(candidateRow).toMatchObject({ ...edited, status: "approved", decisionReason: null });
  expect((await post(id, body)).data.memory).toMatchObject({ ...edited, id: candidateRow.memoryId });
  expect(store.db!.query("SELECT * FROM brain_requests").all()).toHaveLength(1);
  expect(store.db!.query("SELECT * FROM brain_revisions").all()).toHaveLength(1);
  expect(count()).toBe(1);
});

for (const [name, payload, code] of [
  ["malformed", '{"title":', 400], ["null", "null", 400], ["array", "[]", 400], ["unknown", '{"contents":"oops"}', 400],
  ["invalid title", '{"title":" "}', 400], ["invalid kind", '{"kind":"bad"}', 400],
  ["null content", '{"content":null}', 400], ["blank content", '{"content":" "}', 400],
  ["100001 bytes", JSON.stringify({ content: "я".repeat(50_000) + "a" }), 400],
  ["200001 bytes", body.padEnd(200_001), 413],
] as const) {
  test("012 rejects " + name + " without mutating either store", async () => {
    const id = candidate();
    const before = readExtractionCandidate(id);
    expect((await post(id, payload)).status).toBe(code);
    expect(readExtractionCandidate(id)).toEqual(before);
    expect(count()).toBe(0);
  });
}

test("012 truncated request fails even when the received prefix is valid JSON", async () => {
  const id = candidate();
  expect((await post(id, "{}", "approve", { "Content-Length": "99" })).status).toBe(400);
  expect(readExtractionCandidate(id)).toMatchObject({ ...original, status: "candidate" });
  expect(count()).toBe(0);
});

test("012 omitted edits, exact limit bytes and reviewed whitespace survive restart", async () => {
  for (const payload of [undefined, "{}"]) {
    const id = candidate();
    expect((await post(id, payload)).data.memory).toMatchObject(original);
  }
  const id = candidate();
  const reviewed = { ...edited, content: " " + "я".repeat(49_999) + "\n" };
  const encoded = JSON.stringify(reviewed);
  const exact = encoded + " ".repeat(200_000 - Buffer.byteLength(encoded));
  const response = await post(id, exact);
  expect(response.status).toBe(201);
  expect((await post(id, exact)).data.memory.id).toBe(response.data.memory.id);
  expect((await post(id, body)).status).toBe(409);
  reopen();
  expect(readExtractionCandidate(id)).toMatchObject(reviewed);
  expect(store.read(response.data.memory.id)).toMatchObject(reviewed);
  expect(count()).toBe(3);
});
