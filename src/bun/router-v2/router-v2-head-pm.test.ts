import { describe, expect, test, beforeEach, afterAll, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutionConfig } from "../../shared/project-execution.ts";

const profile = mkdtempSync(join(tmpdir(), "fo-head-route-"));
process.env.FORGEORBIT_DATA_DIR = process.env.AGETOR_DATA_DIR = profile;
process.env.AGETOR_USAGE_OFFLINE = "1";
process.env.AGETOR_CODEX_DRIVER = process.env.AGETOR_CLAUDE_DRIVER = "fake";
process.env.AGETOR_CODEX_BIN = process.env.AGETOR_CLAUDE_BIN = process.env.AGETOR_TMUX_BIN = "/bin/echo";
const { db, tasks, projects, harnesses, dataDir } = await import("../db.ts");
const { gatherScopedHeadContext, resolveHeadScope } = await import("../head-pm-scope.ts");
const { readHeadBoardDraft, saveHeadBoardDraft, resolveHeadBoardProposal } = await import("../head-board-proposals.ts");
const { EmployeeCore } = await import("../employee-core.ts");
const { AssignmentCore } = await import("../assignment-core.ts");
const { routerV2Service, RouterV2Service } = await import("./router-v2-service.ts");
const { createTask } = await import("../orchestrator.ts");

describe("Router 2.0 — Head of PM Integration", () => {
  let testProject: string;
  beforeEach(() => {
    testProject = mkdtempSync(join(profile, "project-"));
    projects.upsert(testProject, "Test Project Head");
    harnesses.setEnabled("codex", true);
    harnesses.setEnabled("claude-code", true);
  });

  afterAll(() => {
    db.close();
    rmSync(profile, { recursive: true, force: true });
  });

  test("gatherScopedHeadContext includes Router 2.0 active policy and task recommendations", () => {
    // Insert a test task
    const taskId = "task-head-route-1";
    db.run(
      "INSERT OR REPLACE INTO tasks (id, title, prompt, column, agent, workdir, created_at, updated_at) VALUES (?, ?, 'Prompt text', 'ready', 'codex', ?, ?, ?)",
      [taskId, "Implement Secure Auth Module", testProject, Date.now(), Date.now()],
    );

    const resolved = resolveHeadScope({ kind: "task", id: taskId });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const scope = resolved.value;

    const ctx = gatherScopedHeadContext(scope);
    expect(ctx.context.projects.length).toBeGreaterThan(0);
    const pLines = ctx.context.projects[0]!.lines;

    // Verify Router 2.0 policy is disclosed
    expect(pLines.some((l) => l.includes("Router 2.0 policy:"))).toBe(true);

    // Verify recommendations for Developer and Reviewer are present
    expect(pLines.some((l) => l.includes("Router 2.0 recommended developer:"))).toBe(true);
    expect(pLines.some((l) => l.includes("Router 2.0 recommended reviewer:"))).toBe(true);
  });

  test("Applying plan_execution board proposal records router decision without starting worker", async () => {
    const taskId = crypto.randomUUID();
    const now = Date.now();
    db.run("INSERT OR REPLACE INTO tasks (id, title, prompt, workdir, agent, column, isolation, created_at, updated_at) VALUES (?, ?, 'Prompt text', ?, 'codex', 'ready', 'none', ?, ?)", [
      taskId,
      "Architecture Review Task",
      testProject,
      now,
      now,
    ]);

    const dev = new EmployeeCore(db).createWorker({ name: "Dev Specialist", jobTitle: "Developer", projectPath: testProject });
    new AssignmentCore(db).assign(taskId, dev.id);

    const messageId = "msg-plan-1";
    const resolved = resolveHeadScope({ kind: "project", path: testProject });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const scope = resolved.value;

    saveHeadBoardDraft(messageId, scope, {
      kind: "plan_execution",
      taskId,
      title: "Architecture Review Task",
      employeeId: dev.id,
      employeeName: dev.name,
      harnessId: "codex",
      model: "gpt-6.1-sol",
      mode: "auto",
    });

    const applyRes = await resolveHeadBoardProposal(messageId, { confirm: true }, "approve");
    expect(applyRes.ok).toBe(true);
    if (applyRes.ok) {
      expect(applyRes.value.status).toBe("applied");
    }

    // Verify decision was recorded in router_v2_decisions
    const decisions = routerV2Service.listDecisions(10);
    const found = decisions.find((d) => d.taskId === taskId);
    expect(found).toBeDefined();
    expect(found?.selectedHarnessId).toBe("codex");
    expect(found?.selectedModelId).toBe("gpt-6.1-sol");

    // Verify no worker was started (task remains in ready column or review attempt in awaiting-approval)
    const task = tasks.get(taskId);
    expect(task?.column).toBe("ready");
  });

  function reopen(id: string) {
    const reopened = new Database(join(dataDir, "agetor.sqlite"), { readonly: true });
    try { return new RouterV2Service(reopened).listDecisions().find(row => row.id === id); }
    finally { reopened.close(); }
  }

  async function plan(harnessId: string, model?: string, clearTaskModel = false) {
    const result = await createTask({
      title: "Prepare a fixture", prompt: "Review this fixture.", agent: "codex", model: "gpt-6-astra",
      mode: "auto", column: "ready", isolation: "none", workdir: testProject,
    });
    if ("error" in result) throw new Error(result.error);
    const taskId = result.task.id;
    if (clearTaskModel) db.run("UPDATE tasks SET model=NULL WHERE id=?", [taskId]);
    const employee = new EmployeeCore(db).createWorker({ name: "Fixture Developer", jobTitle: "Developer", projectPath: testProject });
    new AssignmentCore(db).assign(taskId, employee.id);
    const resolved = resolveHeadScope({ kind: "project", path: testProject });
    if (!resolved.ok) throw new Error(resolved.error);
    const scope = resolved.value;
    const action = { kind: "plan_execution", taskId, employeeId: employee.id, harnessId, model };
    const parsed = readHeadBoardDraft("<head_board_action>" + JSON.stringify(action) + "</head_board_action>", gatherScopedHeadContext(scope), false);
    if (!parsed.ok || !parsed.value) throw new Error("Invalid proposal");
    const messageId = crypto.randomUUID();
    saveHeadBoardDraft(messageId, scope, parsed.value);
    const before = db.query("SELECT COUNT(*) n FROM runs").get();
    const outcome = await resolveHeadBoardProposal(messageId, { confirm: true }, "approve");
    expect(outcome).toMatchObject({ ok: true, value: { status: "applied" } });
    expect(db.query("SELECT COUNT(*) n FROM runs").get()).toEqual(before);
    expect(tasks.get(taskId)?.column).toBe("ready");
    const review = db.query<{ config_json: string; status: string; run_id: string | null }, [string]>(
      "SELECT config_json,status,run_id FROM employee_executions WHERE task_id=?",
    ).get(taskId)!;
    expect(review).toMatchObject({ status: "awaiting-approval", run_id: null });
    const config = JSON.parse(review.config_json) as ExecutionConfig;
    const decision = routerV2Service.listDecisions().find(row => row.taskId === taskId)!;
    expect(decision).toMatchObject({
      selectedHarnessId: config.harness, selectedModelId: config.model, selectedMode: config.mode,
      selectedAccountId: null, authority: "recommendation", actualAttribution: null,
    });
    expect(reopen(decision.id)).toEqual(decision);
    return { config, decision };
  }

  for (const [label, harnessId, pin, expected] of [
    ["unchanged", "codex", undefined, "gpt-6-astra"],
    ["switch", "claude-code", undefined, "opus-5.5"],
    ["pinned", "claude-code", "sonnet-5.5", "sonnet-5.5"],
    ["missing task model", "claude-code", undefined, "opus-5.5"],
  ] as const) {
    test("018 " + label + " uses the exact review and normal evidence without launching", async () => {
      const { decision, config } = await plan(harnessId, pin, label === "missing task model");
      expect(config.model).toBe(expected);
      const candidate = routerV2Service.evaluateTaskSync({
        taskId: decision.taskId!, projectId: testProject, role: "developer",
      }).all.find(row => row.harnessId === harnessId && row.accountId === null && row.mode === config.mode && row.modelId === config.model);
      expect(candidate?.scores.latency.evidence).toBe("unknown");
      expect(decision.evaluation).toEqual(candidate!);
      expect(decision.evaluationStatus).toBe("evaluated");
    });
  }

  test("018 missing candidate stays unevaluated even if other resources are eligible", async () => {
    const others = routerV2Service.gatherCandidatesSync().filter(c => c.modelId !== "opus-5.5");
    expect(others.length).toBeGreaterThan(0);
    const catalog = spyOn(routerV2Service, "gatherCandidatesSync").mockReturnValue(others);
    try {
      const { decision } = await plan("claude-code", "opus-5.5");
      expect(decision.evaluation).toBeNull();
      expect(decision.evaluationStatus).toBe("unevaluated");
    } finally { catalog.mockRestore(); }
  });

  test("018 latency requires measured durations, and legacy warnings leave history bytes untouched", async () => {
    // Stored status fixtures only. No provider activity is performed or measured.
    const at = Date.now() - 60_000;
    const source = crypto.randomUUID();
    db.run(`INSERT INTO tasks (id,title,prompt,workdir,agent,column,isolation,created_at,updated_at)
      VALUES (?,'Base','fixture',?,'codex','ready','none',?,?)`, [source, testProject, at, at]);
    function sample(duration: number | null, synthetic = false) {
      const run = crypto.randomUUID();
      const end = duration === null ? null : at + duration;
      db.run("INSERT INTO runs(id,task_id,agent,status,started_at,ended_at) VALUES (?,?,'codex','succeeded',?,?)", [run, source, at, end]);
      db.run("INSERT INTO run_events(run_id,stream,data,ts) VALUES (?,'status',?,?)", [run,
        JSON.stringify({ kind: "execution-identity", executionType: synthetic ? "synthetic" : "real-provider", model: "gpt-6-astra" }), at]);
      db.run(`INSERT INTO employee_executions (id,task_id,task_title,project_path,employee_id,employee_name,assignment_id,
        assignment_revision,status,requested_harness_id,requested_model,requested_policy,requested_mode,inputs_key,
        task_fingerprint,config_json,review_json,created_at,updated_at,expires_at,approved_at,run_id,actual_harness_id,
        actual_model,result,started_at,finished_at)
        VALUES (?,?,'Base',?,'fixture','Fixture','assignment',1,'started','codex','gpt-6-astra','balanced','auto','k',
        'f','{}','{}',?,?,?, ?,?,'codex','gpt-6-astra','succeeded',?,?)`,
      [crypto.randomUUID(), source, testProject, at, at, at + 10, at, run, at, end]);
    }
    sample(3_000);
    sample(null);
    sample(null);
    sample(800, true);
    const partial = await plan("codex");
    expect(partial.decision.evaluation?.scores.latency.evidence).toBe("unknown");
    sample(4_000);
    sample(5_000);
    const { decision } = await plan("codex");
    expect(decision.evaluation?.scores.latency).toMatchObject({ evidence: "verified", measuredLatencyMs: 4_000 });
    const old = structuredClone(decision.evaluation!);
    old.selectionReasons = ["Head of PM proposed specialist execution plan"];
    old.readiness = "verified-ready";
    old.scores.quality = { score: 85, evidence: "configured", detail: "Head proposal execution" };
    old.scores.latency = { score: 80, evidence: "verified", detail: "Verified latency" };
    old.scores.history = { score: 80, evidence: "unknown", detail: "Cold-start", runCount: 0 };
    old.scores.totalScore = 82;
    const legacy = routerV2Service.recordDecision({ ...decision, evaluation: old });
    const raw = () => db.query("SELECT * FROM router_v2_decisions WHERE id=?").get(legacy.id);
    const before = raw();
    expect(reopen(legacy.id)).toMatchObject({ evaluationStatus: "legacy-unverified", evaluation: null, actualAttribution: null });
    expect(raw()).toEqual(before);
    expect(reopen(decision.id)).toEqual(decision);
  });
});
