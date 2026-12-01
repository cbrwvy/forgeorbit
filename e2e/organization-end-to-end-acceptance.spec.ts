import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test, expect, api, sql, registerProject, projectPage, managerMessage, type AcceptanceBackend } from "./organization-acceptance-fixture";
import { gotoApp, revealRunDetails } from "./helpers";
import type { APIRequestContext } from "@playwright/test";

const attemptList = (r: APIRequestContext, b: AcceptanceBackend, id: string) => api(r, b, "GET", `/employee-execution/attempts?taskId=${id}`);
const runList = (r: APIRequestContext, b: AcceptanceBackend, id: string) => api(r, b, "GET", `/tasks/${id}/runs`);
const turns = (r: APIRequestContext, b: AcceptanceBackend, id: string) => api(r, b, "GET", `/employee-execution/runs/${id}/turns`);
const scope = (dir: string) => `projectPath=${encodeURIComponent(dir)}`;

test.use({ actionTimeout: 12_000 });

test("FO-012C recovered PM-created Task: bound Head, PM hiring, explicit isolation, one Run, Turns, journal and restart", async ({ page, request, companyBackend: b }, info) => {
  test.setTimeout(150_000);
  const pageErrors: string[] = [], writes: string[] = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.route("**/*", route => /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(route.request().url()) ? route.continue() : route.abort());
  page.on("request", r => { if (!["GET", "HEAD", "OPTIONS"].includes(r.method())) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  const blank = await registerProject(request, b, "Blank");
  const dir = await registerProject(request, b, "Company Orbit", true);
  const cluster = await api(request, b, "POST", "/clusters", { name: "Acceptance Cluster" }, 201);
  await api(request, b, "POST", `/clusters/${cluster.id}/projects`, { projectPath: dir }, 201);
  const { employee: head } = await api(request, b, "PUT", "/employees/head", { name: "Morgan Acceptance" }, 201);
  const { employee: pm } = await api(request, b, "POST", "/employees/project-managers", { projectPath: dir }, 201);
  await api(request, b, "PATCH", "/harnesses/codex", { enabled: true });
  await api(request, b, "PATCH", "/harnesses/claude-code", { enabled: true });
  const preflight = await api(request, b, "POST", "/project-interviews/preflight", { harness: "codex", model: "gpt-6.1-sol" });
  const config = { harness: "codex", model: "gpt-6.1-sol", effort: "low", consentKey: preflight.isolation.consentKey };
  await api(request, b, "PUT", "/portfolio-manager/config", { config });
  await api(request, b, "PUT", "/project-manager/config", { path: dir, config });
  const note = await api(request, b, "POST", "/knowledge/documents", { ownerKind: "company", ownerId: "company:forgeorbit", title: "Acceptance conventions", content: "FO012C_PRIVATE_KNOWLEDGE: Review is not Done." }, 201);

  await gotoApp(page, b.bootBase);
  await page.getByTestId("workspace-company").click();
  await expect(page.getByTestId("head-binding-bind")).toBeEnabled();
  await page.getByTestId("head-binding-bind").focus(); await page.keyboard.press("Enter");
  await page.getByRole("dialog").getByRole("button", { name: "Confirm binding" }).click();
  await expect(page.getByTestId("head-binding-status")).toContainText("Bound");
  await page.getByTestId("head-binding-open-manager").click();
  await expect(page.getByTestId("portfolio-manager-head")).toContainText(head.id);
  await managerMessage(request, b, dir, "portfolio-manager", "Delegate to Company Orbit");
  // Re-mount the read-only history so it re-reads the settled turn.
  await page.getByTestId("portfolio-tab-overview").click();
  await page.getByTestId("portfolio-tab-manager").click();
  const beforeDelegation = await api(request, b, "GET", "/portfolio-manager");
  const delegation = beforeDelegation.delegations[0];
  expect(delegation.attribution.head.employeeId).toBe(head.id);
  expect((await api(request, b, "GET", `/project-manager?path=${encodeURIComponent(dir)}`)).messages).toEqual([]);
  expect(sql(b, "SELECT id FROM runs")).toEqual([]);
  const delegationCard = page.getByTestId("portfolio-delegation");
  await delegationCard.getByTestId("portfolio-delegation-approve").click();
  await page.getByRole("dialog").getByRole("button", { name: "Send request" }).click();
  await expect(delegationCard).toHaveAttribute("data-status", "answered");
  const delegated = await api(request, b, "GET", `/project-manager?path=${encodeURIComponent(dir)}`);
  expect(delegated.messages[0].delegationId).toBe(delegation.id);
  expect(delegated.messages[0].portfolioAttribution).toEqual(delegation.attribution);
  await delegationCard.getByTestId("portfolio-delegation-open").click();

  // The canonical fake PM interprets the delegated blocked/waiting task request
  // as task proposals. Use that actual reply, without creating a duplicate plan.
  const taskProposal = page.getByTestId("manager-proposal");
  await expect(taskProposal).toHaveAttribute("data-status", "pending");
  expect(await api(request, b, "GET", "/tasks")).toEqual([]);
  await taskProposal.getByTestId("manager-proposal-approve").click();
  await expect(taskProposal).toHaveAttribute("data-status", "approved");
  const createdTasks = await api(request, b, "GET", "/tasks");
  expect(createdTasks).toHaveLength(2);
  expect(createdTasks.every((t: any) => t.workdir === dir)).toBe(true);
  expect(createdTasks.every((t: any) => t.isolation === "none")).toBe(true);
  // Keep the original PM-created root task (not the dependent second step) through assignment, Run and restart.
  const rootTask = createdTasks.find((t: any) => /First step/i.test(t.title)) ?? createdTasks[createdTasks.length - 1];
  const task = await api(request, b, "PATCH", `/tasks/${rootTask.id}`, { column: "ready", agent: "claude-code", model: "opus", mode: "auto" });
  for (const other of createdTasks.filter((t: any) => t.id !== rootTask.id)) await api(request, b, "PATCH", `/tasks/${other.id}`, { column: "blocked" });
  expect(task.id).toBe(rootTask.id);

  // The Team Builder / runbook dialog was retired with the unified Head; the
  // same team request is recorded as a manager turn and its hiring proposals
  // are reviewed on the read-only Manager page (see e2e/team-builder.spec.ts).
  await managerMessage(request, b, dir, "manager", "Use the Startup MVP blueprint to build a team");
  await projectPage(page, dir, "manager");
  await expect(page.getByTestId("hiring-proposal-card")).toHaveCount(2);
  expect(sql(b, "SELECT id FROM ai_employees WHERE kind = 'worker'")).toEqual([]);
  const devon = page.getByTestId("hiring-proposal-card").filter({ hasText: "Devon" });
  await devon.getByTestId("inspect-prompt-button").click();
  await expect(page.getByText("Comparison (Diff)")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await devon.getByTestId("approve-proposal-button").click();
  await page.getByRole("button", { name: "Approve Hiring", exact: true }).click();
  await expect(page.getByTestId("hiring-action-status")).toContainText("Hired Devon");
  const blake = page.getByTestId("hiring-proposal-card").filter({ hasText: "Blake" });
  await blake.getByTestId("reject-proposal-button").click();
  await page.getByRole("button", { name: "Reject Proposal", exact: true }).click();
  const hires = await api(request, b, "GET", `/hiring-proposals?${scope(dir)}`);
  const hired = hires.proposals.find((p: any) => p.status === "approved");
  expect(hired).toBeTruthy();
  const employee = sql(b, "SELECT * FROM ai_employees WHERE kind = 'worker'")[0];
  expect(employee.id).toMatch(/^[0-9a-f-]{36}$/);
  const profile = await api(request, b, "GET", `/employees/${employee.id}/professional-profile`);
  expect(JSON.stringify(profile)).toContain("engineering-frontend-developer");
  expect(sql(b, "SELECT id FROM runs")).toEqual([]);

  await managerMessage(request, b, dir, "manager", "Assign the open task to a worker");
  await projectPage(page, dir, "manager");
  const assignmentCard = page.getByTestId("assignment-proposal");
  await expect(assignmentCard).toHaveCount(1);
  const assignmentProposals = await api(request, b, "GET", `/assignment-proposals?${scope(dir)}`);
  const proposed = assignmentProposals.proposals[0];
  expect(proposed.taskId).toBe(task.id);
  expect((await api(request, b, "GET", `/task-assignments/task?taskId=${task.id}`)).assignment).toBeNull();
  if (await assignmentCard.getByTestId("pm-executor-load").isVisible().catch(() => false)) {
    await assignmentCard.getByTestId("pm-executor-load").click();
    await assignmentCard.getByTestId("pm-executor-consent").check();
  }
  await assignmentCard.getByTestId("assignment-proposal-approve").focus(); await page.keyboard.press("Enter");
  await expect(page.getByTestId("assignment-proposals-status")).toContainText("Nothing was started");
  const { assignment } = await api(request, b, "GET", `/task-assignments/task?taskId=${task.id}`);
  expect(assignment.employeeId).toBe(employee.id);
  expect(await runList(request, b, task.id)).toEqual([]);

  // Independent Knowledge authorization is consumed only by the next PM turn.
  // The retired manager-knowledge-toggle was replaced by the unified Head dock;
  // arrange the explicit preview + grant through the documented knowledge-context
  // route and verify single-turn consumption on the project manager.
  const preview = await api(request, b, "POST", "/knowledge/context/preview", {
    managerKind: "project",
    projectPath: dir,
    documents: [{ id: note.id }],
  });
  expect(preview.canApprove).toBe(true);
  expect(preview.items).toHaveLength(1);
  const granted = await api(request, b, "POST", "/knowledge/context/grants", {
    managerKind: "project",
    projectPath: dir,
    documents: preview.items.map((d: { id: string; revision: number; sha256: string; purpose?: string }) => ({
      id: d.id,
      revision: d.revision,
      sha256: d.sha256,
      ...(d.purpose ? { purpose: d.purpose } : {}),
    })),
    previewKey: preview.previewKey,
    confirm: true,
  }, 201);
  const grants = sql(b, "SELECT * FROM knowledge_context_grants"); expect(grants).toHaveLength(1);
  expect(granted.grantId).toBe(grants[0]!.id);
  await managerMessage(request, b, dir, "manager", "Summarize the approved conventions", { knowledgeGrantId: grants[0]!.id });
  await projectPage(page, dir, "manager");
  expect(sql(b, "SELECT status FROM knowledge_context_grants")[0].status).toBe("consumed");
  const consumed = sql(b, "SELECT * FROM knowledge_context_grants");
  await managerMessage(request, b, dir, "manager", "Summarize again without attachments");
  await projectPage(page, dir, "manager");
  expect(sql(b, "SELECT * FROM knowledge_context_grants")).toEqual(consumed);

  await projectPage(page, dir, "board");
  await page.locator('[data-testid="task-card"]').filter({ has: page.getByText(task.title, { exact: true }) }).click();
  const panel = page.locator("aside").last();
  if (!(await panel.getByTestId("ai-resource-recommendation").isVisible().catch(() => false))) {
    const details = panel.getByTestId("manager-task-details");
    if (await details.isVisible().catch(() => false)) await details.click();
  }
  const router = page.getByTestId("ai-resource-recommendation");
  await router.locator(":scope > summary").click(); await router.getByTestId("find-ai-resource").click();
  await expect(router.getByTestId("router-no-verified")).toBeVisible();
  expect(sql(b, "SELECT * FROM knowledge_context_grants")).toEqual(consumed);
  expect(await runList(request, b, task.id)).toEqual([]);
  // FO-UI01: retain Router while opening Execution; no collapse workaround.
  const execution = page.getByTestId("employee-execution");
  await execution.locator(":scope > summary").click();
  await expect(router).toHaveAttribute("open", "");
  await expect(execution).toHaveAttribute("open", "");
  await page.getByTestId("employee-execution-harness").selectOption("claude-code");
  await page.getByTestId("employee-execution-prepare").click();
  await expect(page.getByTestId("employee-execution-outcome")).toHaveAttribute("data-outcome", "prepared");
  await page.getByTestId("employee-execution-run").click();
  await expect(page.getByTestId("employee-run-dialog")).toBeVisible();
  expect(await runList(request, b, task.id)).toEqual([]);
  await expect(page.getByTestId("employee-run-isolation")).toContainText("none");
  await expect(page.getByTestId("employee-run-isolation")).toContainText("No Git worktree isolation");
  await page.keyboard.press("Alt+Shift+L");
  await expect(page.getByTestId("employee-run-isolation")).toContainText("Без изоляции Git worktree");
  await page.keyboard.press("Alt+Shift+L");
  const startRequest = page.waitForRequest(r => /\/attempts\/[^/]+\/start$/.test(new URL(r.url()).pathname));
  await page.getByTestId("employee-run-confirm").focus(); await page.keyboard.press("Enter");
  const sentStart = await startRequest;
  await expect.poll(async () => (await attemptList(request, b, task.id)).attempts[0]?.finishedAt).toBeTruthy();
  const attempt = (await attemptList(request, b, task.id)).attempts[0];
  expect(attempt).toMatchObject({ employee: { id: employee.id }, projectPath: dir, phase: "completed", result: "succeeded", actual: { accountId: null, model: null } });
  expect(attempt.professional.binding.revision).toBe(1);
  expect(attempt.professional.payloadStatus).toBe("included");
  const replay = await request.post(sentStart.url(), { headers: { authorization: `Bearer ${b.apiToken}` }, data: sentStart.postDataJSON() });
  expect(replay.status()).toBe(200); expect((await replay.json()).replayed).toBe(true);
  const runId = attempt.runId, firstTurns = await turns(request, b, runId);
  expect(JSON.stringify(sql(b, `SELECT data FROM run_events WHERE run_id = '${runId}'`))).not.toContain("FO012C_PRIVATE_KNOWLEDGE");
  expect(firstTurns.turns).toHaveLength(1);
  const turnPanel = page.getByTestId("employee-run-status").getByTestId("professional-turns");
  await turnPanel.locator("summary").first().click();
  await turnPanel.getByRole("textbox", { name: "Professional follow-up message" }).fill("Owner approves the follow-up — Привет");
  await turnPanel.getByTestId("professional-follow-up").click();
  await expect(turnPanel.getByTestId("professional-turn-confirm")).toBeDisabled();
  await api(request, b, "PUT", `/employees/${employee.id}/professional-profile`, { expectedRevision: 1, promptMarkdown: "# New active revision\nFO012C_NEW_PROFILE" });
  await turnPanel.getByRole("checkbox").check(); await turnPanel.getByTestId("professional-turn-confirm").click();
  await expect.poll(async () => (await turns(request, b, runId)).turns.at(-1).observed_run_status).toBe("succeeded");
  const review = (await api(request, b, "POST", `/employee-execution/runs/${runId}/turn-reviews`, { prompt: "Concurrent single-use follow-up", idempotencyKey: "fo012c-concurrent" })).turn;
  const submitBody = { revision: review.revision, idempotencyKey: review.idempotency_key, confirm: true, acknowledgeUsage: true };
  const races = await Promise.all([api(request, b, "POST", `/employee-execution/turns/${review.id}/submit`, submitBody), api(request, b, "POST", `/employee-execution/turns/${review.id}/submit`, submitBody)]);
  expect(races.filter(r => r.replayed)).toHaveLength(1);
  await expect.poll(async () => (await turns(request, b, runId)).turns.at(-1).observed_run_status).toBe("succeeded");
  const history = await turns(request, b, runId);
  expect(history.turns.map((t: any) => t.turn_number)).toEqual([1, 2, 3]);
  const sha = createHash("sha256").update(JSON.stringify(attempt.professional.binding)).digest("hex");
  expect(history.turns.every((t: any) => t.snapshot_sha256 === sha && t.session_id === history.turns[0].session_id)).toBe(true);
  expect(await runList(request, b, task.id)).toHaveLength(1);
  expect((await api(request, b, "POST", `/runs/${runId}/input`, { line: "Unapproved bypass" })).delivered).toBe(false);
  await page.getByRole("button", { name: "Close task details", exact: true }).click();

  await page.getByTestId("workspace-company").click(); await page.getByTestId("company-tab-staff").click();
  await page.getByTestId("staff-row").filter({ hasText: "Devon" }).click();
  await expect(page.getByTestId("employee-card-profession")).toContainText("active prompt revision 2");
  const entry = page.getByTestId("execution-history-entry").first(); await entry.locator("summary").first().click();
  await expect(entry.getByTestId("professional-attribution")).toHaveAttribute("data-revision", "1");
  await expect(entry).toContainText(runId);
  await page.getByTestId("company-tab-activity").click();
  await expect(page.getByTestId("activity-loading")).toHaveText("");
  const records = (await api(request, b, "GET", `/activity?${scope(dir)}&limit=100`)).events;
  const eventTypes = records.map((e: any) => e.eventType);
  for (const type of ["employee.hired", "task.proposal.created", "task.assignment.proposed", "task.assignment.approved", "employee.assigned", "execution.reviewed", "execution.approved", "execution.started", "run.completed", "turn.proposed", "turn.approved", "turn.submitted"]) expect(eventTypes).toContain(type);
  expect(records.filter((e: any) => e.eventType === "employee.hired").map((e: any) => [e.actorType, e.employeeId])).toContainEqual(["owner", employee.id]);
  expect(records.filter((e: any) => e.eventType === "turn.submitted")).toHaveLength(2);
  expect(JSON.stringify(records)).not.toContain("FO012C_PRIVATE_KNOWLEDGE");
  expect(JSON.stringify(records)).not.toContain("FO012C_NEW_PROFILE");
  const eventIds = await page.getByTestId("activity-event").evaluateAll(nodes => nodes.map(n => n.getAttribute("data-id")));
  await page.keyboard.press("Alt+Shift+L");
  await expect(page.getByTestId("company-tab-activity")).toHaveText("Журнал активности");
  expect(await page.getByTestId("activity-event").evaluateAll(nodes => nodes.map(n => n.getAttribute("data-id")))).toEqual(eventIds);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await expect.poll(() => page.locator("html").evaluate(n => n.classList.contains("dark"))).toBe(theme === "dark");
    for (const width of [390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath(`company-chain-ru-${theme}-${width}.png`) });
    }
  }
  await page.keyboard.press("Alt+Shift+L"); await page.setViewportSize({ width: 1440, height: 900 });
  const runEvent = page.locator('[data-event-type="run.completed"]').first(); await runEvent.locator("summary").click();
  await runEvent.getByRole("button", { name: "Open task / Run history", exact: true }).click();
  await revealRunDetails(page.locator("aside").last());
  await expect(page.getByTestId("runs-list")).toBeVisible();
  await page.getByRole("button", { name: "Close task details", exact: true }).click();
  const beforeRestart = { turns: await turns(request, b, runId), runs: await runList(request, b, task.id), events: sql(b, "SELECT * FROM activity_events ORDER BY sequence_id"), profile: await api(request, b, "GET", `/employees/${employee.id}/professional-profile`) };
  await b.restart(); await page.reload();
  expect((await turns(request, b, runId)).turns).toEqual(beforeRestart.turns.turns);
  expect(await runList(request, b, task.id)).toEqual(beforeRestart.runs);
  expect(await api(request, b, "GET", `/tasks/${task.id}`)).toMatchObject({ id: rootTask.id, isolation: "none", runId });
  expect(sql(b, "SELECT * FROM activity_events ORDER BY sequence_id")).toEqual(beforeRestart.events);
  expect(await api(request, b, "GET", `/employees/${employee.id}/professional-profile`)).toEqual(beforeRestart.profile);
  expect((await api(request, b, "GET", "/portfolio-manager/head-binding")).status).toBe("bound");
  expect(sql(b, "PRAGMA foreign_key_check")).toEqual([]);
  expect(sql(b, "PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
  expect(sql(b, "SELECT id FROM _migrations ORDER BY rowid").map((m: { id: string }) => m.id)).toContain("092_company_activity_journal");
  expect((await api(request, b, "GET", `/activity?${scope(blank)}`)).events).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(writes.filter(w => /\/tasks\/[^/]+\/(start|cancel)$|\/usage\/refresh|\/account-core\//.test(w))).toEqual([]);
  expect(await readFile(path.join(b.dataDir, "backend.log"), "utf8")).not.toMatch(/SQLITE_ERROR|SQLITE_BUSY|FO012C_PRIVATE_KNOWLEDGE/);
  await info.attach("canonical-company-chain", { body: JSON.stringify({ verdict: "OFFLINE_SCOPED_PASS_WITH_KNOWN_ISSUES", pmCreatedTasks: createdTasks, dir, blank, cluster: cluster.id, head: head.id, pm: pm.id, employee: employee.id, hiringProposal: hired.id, delegation: delegation.id, assignment, pmCreatedTask: task.id, runId, attempt, turns: history, events: records, writes }, null, 2), contentType: "application/json" });
});

test("FO-012C actual journal producers recover missed SSE pages without synthetic events", async ({ page, request, companyBackend: b }, info) => {
  test.setTimeout(90_000);
  await gotoApp(page, b.bootBase); await page.getByTestId("workspace-company").click(); await page.getByTestId("company-tab-activity").click();
  await expect(page.getByTestId("activity-empty")).toBeVisible();
  const employee = await api(request, b, "POST", "/employees", { name: "Journal lifecycle", jobTitle: "QA" }, 201);
  await api(request, b, "DELETE", `/employees/${employee.id}`);
  await expect(page.getByTestId("activity-event")).toHaveCount(1);
  await page.context().setOffline(true);
  // Actual Chromium transport failure/reconnect; no dispatched UI events or SQL writes.
  await expect(page.getByTestId("activity-offline")).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < 55; i++) {
    await api(request, b, "POST", `/employees/${employee.id}/unarchive`, {});
    await api(request, b, "DELETE", `/employees/${employee.id}`);
  }
  const durable = (await api(request, b, "GET", "/activity?limit=100")).events;
  expect(durable).toHaveLength(100);
  await page.context().setOffline(false);
  await expect(page.getByTestId("activity-offline")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("activity-event")).toHaveCount(111);
  const sequences = await page.getByTestId("activity-event").evaluateAll(nodes => nodes.map(n => Number(n.getAttribute("data-sequence"))));
  expect(new Set(sequences).size).toBe(111); expect(sequences).toEqual([...sequences].sort((a, b) => b - a));
  const first = await api(request, b, "GET", "/activity?limit=7");
  const next = await api(request, b, "GET", `/activity?limit=7&cursor=${first.nextCursor}`);
  expect(first.events).toHaveLength(7); expect(next.events).toHaveLength(7);
  expect(next.events[0].sequenceId).toBeLessThan(first.events.at(-1).sequenceId);
  await info.attach("real-producer-reconnect", { body: JSON.stringify({ count: sequences.length, sequences, first, next }, null, 2), contentType: "application/json" });
});

test.describe("crash at actual HTTP submission boundary", () => {
  test.use({ companyEnv: { AGETOR_FAKE_CLAUDE_SPAWN_DELAY_MS: "1500" } });
  test("FO-012C prepared delivery becomes Indeterminate across SIGKILL and never automatically resubmits", async ({ request, companyBackend: b }, info) => {
    test.setTimeout(60_000);
    const dir = await registerProject(request, b, "Crash");
    const employee = await api(request, b, "POST", "/employees", { name: "Crash professional", jobTitle: "Engineer", projectPath: dir }, 201);
    await api(request, b, "POST", `/employees/${employee.id}/professional-profile`, { catalogRoleSlug: "engineering-backend-architect", promptMarkdown: "# Frozen crash revision" });
    const task = await api(request, b, "POST", "/tasks", { title: "Crash boundary", prompt: "Initial completed work", workdir: dir, column: "ready", isolation: "none", agent: "claude-code", model: "opus", mode: "auto" });
    await api(request, b, "POST", "/task-assignments", { taskId: task.id, employeeId: employee.id }, 201);
    const review = await api(request, b, "POST", "/employee-execution/reviews", { taskId: task.id, harnessId: "claude-code" });
    expect(review.blockingErrors).toEqual([]);
    await api(request, b, "POST", `/employee-execution/attempts/${review.attempt.id}/start`, { revision: review.attempt.revision, confirm: true, acknowledgeUsage: true });
    await expect.poll(async () => (await attemptList(request, b, task.id)).attempts[0]?.finishedAt).toBeTruthy();
    const attempt = (await attemptList(request, b, task.id)).attempts[0], runId = attempt.runId;
    const turn = (await api(request, b, "POST", `/employee-execution/runs/${runId}/turn-reviews`, { prompt: "Unknown delivery must not be resent", idempotencyKey: "fo012c-crash" })).turn;
    const body = { revision: turn.revision, idempotencyKey: turn.idempotency_key, confirm: true, acknowledgeUsage: true };
    const interrupted = request.post(`${b.apiBase}/employee-execution/turns/${turn.id}/submit`, { headers: { authorization: `Bearer ${b.apiToken}` }, data: body }).then(r => r.status(), () => "connection-interrupted");
    await expect.poll(() => sql(b, `SELECT status FROM employee_execution_turns WHERE id = '${turn.id}'`)[0].status, { intervals: [10, 20, 50] }).toBe("prepared");
    await b.restart(true); await interrupted;
    const recovered = await turns(request, b, runId);
    expect(recovered.turns.at(-1).status).toBe("indeterminate");
    expect(recovered.turns.at(-1).observed_run_status).not.toBe("succeeded");
    for (let i = 0; i < 2; i++) {
      const reconciled = await api(request, b, "POST", `/employee-execution/attempts/${attempt.id}/reconcile`, {});
      expect(reconciled.outcome).toBe("indeterminate");
    }
    const replay = await api(request, b, "POST", `/employee-execution/turns/${turn.id}/submit`, body);
    expect(replay.replayed).toBe(true); expect(replay.turn.status).toBe("indeterminate");
    await b.restart();
    expect((await turns(request, b, runId)).turns.at(-1)).toEqual(recovered.turns.at(-1));
    expect(await runList(request, b, task.id)).toHaveLength(1);
    const events = (await api(request, b, "GET", `/activity?${scope(dir)}&limit=100`)).events;
    expect(events.filter((e: any) => e.eventType === "delivery.indeterminate" && e.turnId === turn.id)).toHaveLength(1);
    expect(events.filter((e: any) => e.eventType === "turn.submitted" && e.turnId === turn.id)).toHaveLength(0);
    expect(sql(b, "PRAGMA foreign_key_check")).toEqual([]);
    await info.attach("actual-crash-recovery", { body: JSON.stringify({ task: task.id, runId, attempt, recovered, events }, null, 2), contentType: "application/json" });
  });
});

test("FO-012C independent approvals, stale revisions, reassignment and project isolation over HTTP", async ({ request, companyBackend: b }, info) => {
  const dir = await registerProject(request, b, "Authority A"), otherDir = await registerProject(request, b, "Authority B");
  const a = await api(request, b, "POST", "/employees", { name: "Worker A", jobTitle: "Engineer", projectPath: dir }, 201);
  const replacement = await api(request, b, "POST", "/employees", { name: "Worker replacement", jobTitle: "Engineer", projectPath: dir }, 201);
  const foreign = await api(request, b, "POST", "/employees", { name: "Worker B", jobTitle: "Engineer", projectPath: otherDir }, 201);
  for (const worker of [a, replacement]) await api(request, b, "POST", `/employees/${worker.id}/professional-profile`, { catalogRoleSlug: "engineering-backend-architect", promptMarkdown: `# Frozen ${worker.name}` });
  const task = await api(request, b, "POST", "/tasks", { title: "Protected authority", prompt: "FO012C_TASK_PRIVATE", workdir: dir, column: "ready", isolation: "none", agent: "claude-code", model: "opus", mode: "auto" });
  const unauth = await request.post(b.apiBase + "/employee-execution/reviews", { data: "invalid-json" }); expect(unauth.status()).toBe(401);
  const queryToken = await request.get(b.apiBase + `/activity?token=${b.apiToken}`); expect(queryToken.status()).toBe(401);
  await api(request, b, "POST", "/activity", { eventType: "run.completed" }, 405);
  await api(request, b, "POST", "/employee-execution/preflight", { taskId: task.id, harnessId: "claude-code", accountId: "invented-account" }, 400);
  await api(request, b, "POST", "/task-assignments", { taskId: task.id, employeeId: foreign.id }, 409);
  expect((await api(request, b, "GET", `/task-assignments/task?taskId=${task.id}`)).assignment).toBeNull();
  const missingAssignment = await api(request, b, "POST", "/employee-execution/reviews", { taskId: task.id, harnessId: "claude-code" });
  expect(missingAssignment.attempt).toBeNull(); expect(missingAssignment.blockingErrors.length).toBeGreaterThan(0);
  const { assignment } = await api(request, b, "POST", "/task-assignments", { taskId: task.id, employeeId: a.id }, 201);
  const first = (await api(request, b, "POST", "/employee-execution/reviews", { taskId: task.id, harnessId: "claude-code" })).attempt;
  expect(first).toBeTruthy();
  await api(request, b, "POST", `/employee-execution/attempts/${first.id}/start`, { revision: first.revision, confirm: false, acknowledgeUsage: true }, 400);
  await api(request, b, "POST", `/tasks/${task.id}/start`, {}, 400);
  expect(await runList(request, b, task.id)).toEqual([]);
  await api(request, b, "PUT", `/employees/${a.id}/professional-profile`, { expectedRevision: 1, promptMarkdown: "# Changed before approval" });
  await api(request, b, "POST", `/employee-execution/attempts/${first.id}/start`, { revision: first.revision, confirm: true, acknowledgeUsage: true }, 409);
  expect(await runList(request, b, task.id)).toEqual([]);
  const second = (await api(request, b, "POST", "/employee-execution/reviews", { taskId: task.id, harnessId: "claude-code" })).attempt;
  expect(second.professional.binding.revision).toBe(2);
  const reassigned = await api(request, b, "POST", "/task-assignments/reassign", { taskId: task.id, employeeId: replacement.id, expectedRevision: assignment.revision });
  await api(request, b, "POST", "/task-assignments/reassign", { taskId: task.id, employeeId: a.id, expectedRevision: assignment.revision }, 409);
  await b.restart();
  await api(request, b, "POST", `/employee-execution/attempts/${second.id}/start`, { revision: second.revision, confirm: true, acknowledgeUsage: true }, 409);
  expect(await runList(request, b, task.id)).toEqual([]);
  const current = await api(request, b, "POST", "/employee-execution/reviews", { taskId: task.id, harnessId: "claude-code", expectedAssignmentRevision: reassigned.assignment.revision });
  expect(current.attempt.employee.id).toBe(replacement.id);
  expect(current.preflight.canonicalProject.path).toBe(dir);
  const body = { revision: current.attempt.revision, confirm: true, acknowledgeUsage: true };
  const confirmed = await Promise.all([api(request, b, "POST", `/employee-execution/attempts/${current.attempt.id}/start`, body), api(request, b, "POST", `/employee-execution/attempts/${current.attempt.id}/start`, body)]);
  expect(confirmed.filter(r => r.replayed)).toHaveLength(1);
  await expect.poll(async () => (await attemptList(request, b, task.id)).attempts[0].finishedAt).toBeTruthy();
  expect(await runList(request, b, task.id)).toHaveLength(1);
  expect((await api(request, b, "GET", `/activity?${scope(otherDir)}`)).events).toEqual([]);
  const history = await attemptList(request, b, task.id);
  expect(history.attempts.find((r: any) => r.id === second.id).employee.id).toBe(a.id);
  expect(sql(b, "PRAGMA foreign_key_check")).toEqual([]);
  await info.attach("independent-authority-chain", { body: JSON.stringify({ dir, otherDir, task: task.id, originalEmployee: a.id, replacement: replacement.id, assignment, reassigned, history }, null, 2), contentType: "application/json" });
});
