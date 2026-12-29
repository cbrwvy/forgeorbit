import { expect } from "@playwright/test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "./head-auto-fixture";
import { gotoApp, openExecutionPlans } from "./helpers";
import { writeCodexProfileFixture, writeSyntheticCodexProfile } from "./codex-profile-fixture";
import type { MissionRecord } from "../src/shared/orchestration/types";
import type { Run, Task } from "../src/shared/types";

const root = realpathSync(mkdtempSync(join(tmpdir(), "fo-mission-controls-")));
const home = join(root, "home");
mkdirSync(home);
test.use({
  productEnv: {
    HOME: home, AGETOR_CODEX_BIN: writeCodexProfileFixture(root, process.execPath),
    AGETOR_FAKE_CODEX_RESOLVE_DELAY_MS: "100", AGETOR_FAKE_QC_DELAY_MS: "50",
    FORGEORBIT_EMBEDDING_MODEL_ROOT: join(root, "absent"),
  },
});

for (const locale of ["en", "ru"] as const) {
  test(`${locale} policy history, rejected mission, blocked Reviewer and eligible completion survive reopen`, async ({ product, request, page }, info) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1280, height: 800 });
    const call = async <T = unknown>(method: string, route: string, data?: unknown, status = 200): Promise<T> => {
      const result = await request.fetch(product.apiBase + route, {
        method, data, headers: { authorization: `Bearer ${product.apiToken}` },
      });
      expect(result.status(), await result.text()).toBe(status);
      return status === 204 ? undefined as T : await result.json();
    };
    const screenshot = (name: string) => page.screenshot({ path: info.outputPath(`mission-${name}-${locale}.png`) });
    const project = join(product.dataDir, "notes");
    mkdirSync(project);
    writeFileSync(join(project, "README.md"), "Original\n");
    await call("PUT", "/preferences/locale", { value: locale }, 204);
    await call("POST", "/projects", { path: project, name: "Notes" });
    await call("PATCH", "/harnesses/codex", { enabled: true });
    const directory = mkdtempSync(join(home, "fixture-"));
    writeSyntheticCodexProfile(directory, "synthetic");
    const account = await call<{ accountId: string }>("POST", "/account-core/codex-profiles",
      { displayName: "Mission fixture", directory }, 201);
    const body = {
      mode: "full-autonomy", scopeKind: "project", scopeRef: project, projects: [project],
      specialistRoles: ["developer", "reviewer", "head"], providers: ["codex"], models: ["gpt-6.1-sol"],
      accounts: [account.accountId], maxConcurrentWorkers: 1, maxLaunches: 1, maxDurationMs: 300000,
      maxReworkAttempts: 1, expiresAt: Date.now() + 300000,
      permittedActions: ["create_task", "assign_specialist", "plan_task", "launch_task", "run_qc", "request_rework",
        "select_model", "complete_task", "update_mission_status", "coordinate_projects"],
      qc: { required: true, requireIndependentReviewer: true }, completion: { autoComplete: true, conditions: ["qc_pass"] },
    };
    const policies = "/api/autonomy/policies";
    type Created = { policy: { id: string } };
    const narrow = (await call<Created>("POST", policies, body)).policy.id;
    const v1 = (await call<{ activation: { id: string } }>("POST", `${policies}/${narrow}/activate`, {})).activation;
    await call("POST", `${policies}/${narrow}/revise`, body);
    const active = page.locator(`[data-policy-id="${narrow}"][data-revision="1"]`);
    const draft = page.locator(`[data-policy-id="${narrow}"][data-revision="2"]`);
    const openPolicy = async () => {
      await gotoApp(page, product.bootBase);
      await page.getByTestId("open-settings").click();
      await page.getByTestId("settings-nav-autonomy").click();
      await expect(active).toContainText(locale === "en" ? "Active" : "Активно");
      await expect(draft).toContainText(locale === "en" ? "Draft" : "Черновик");
      await expect(draft.getByTestId("autonomy-revoke")).toHaveCount(0);
    };
    await openPolicy();
    for (let cycle = 0; cycle < 2; cycle++) {
      await active.getByTestId("autonomy-pause").click();
      await expect(active).toContainText(locale === "en" ? "Paused" : "На паузе");
      if (!cycle) await screenshot("paused");
      await active.getByTestId("autonomy-resume").click();
      await expect(active).toHaveAttribute("data-status", "active");
      if (!cycle) {
        await page.goto("about:blank");
        await product.restart();
        await openPolicy();
      }
    }
    await active.scrollIntoViewIfNeeded();
    await screenshot("open");
    {
      using db = new Database(join(product.dataDir, "agetor.sqlite"), { readonly: true });
      const events = db.query<{ event_type: string }, [string]>(
        "SELECT event_type FROM activity_events WHERE target_id = ? AND event_type IN ('autonomy.policy.paused','autonomy.policy.resumed') ORDER BY sequence_id",
      ).all(v1.id);
      expect(events.map(row => row.event_type)).toEqual(["autonomy.policy.paused", "autonomy.policy.resumed",
        "autonomy.policy.paused", "autonomy.policy.resumed"]);
    }
    const broad = (await call<Created>("POST", policies, { ...body, scopeKind: "workspace", scopeRef: "workspace", maxLaunches: 8 })).policy.id;
    await call("POST", `${policies}/${broad}/activate`, {});
    await openExecutionPlans(page);
    const form = page.getByTestId("autonomy-mission-form");
    const submit = form.getByTestId("autonomy-mission-start");
    const recorded = locale === "en"
      ? "Recorded simulation. Live provider launches are unsupported in this mode."
      : "Воспроизведение записей. Запуск провайдера в этом режиме не поддерживается.";
    await expect(submit).toHaveAccessibleDescription(recorded);
    const fill = async (title: string, dependency?: string) => {
      await form.getByTestId("autonomy-mission-title").fill(title);
      await form.getByTestId("autonomy-mission-goal").fill("Review the notes");
      const first = `Alpha | ${project} | developer | - | - | Read the notes`;
      await form.getByTestId("autonomy-mission-tasks").fill(dependency
        ? first + `\nBeta | ${project} | developer | ${dependency} | - | Check the notes` : first);
    };
    const submitPlan = async (expected: number) => {
      const response = page.waitForResponse(r => r.url().endsWith("/api/autonomy/missions/prepare") && r.request().method() === "POST");
      await submit.click();
      const result = await response;
      expect(result.status(), await result.text()).toBe(expected);
      return result.json();
    };
    await fill("Rejected", "Missing");
    expect(await submitPlan(400)).toMatchObject({ code: "missing_mission_dependency", dependency: "Missing" });
    const error = page.getByTestId("autonomy-mission-error");
    await expect(error).toHaveText(locale === "en"
      ? "This mission needs a task named “Missing”. Add it or correct the dependency."
      : "В миссии нет задачи «Missing». Добавьте её или исправьте зависимость.");
    await error.scrollIntoViewIfNeeded();
    await screenshot("invalid");
    expect(await call<Task[]>("GET", "/tasks")).toEqual([]);
    expect((await call<{ missions: MissionRecord[] }>("GET", "/api/orchestration/missions")).missions).toEqual([]);

    const readMission = async (id: string) => (await call<{ mission: MissionRecord }>("GET", "/api/orchestration/missions/" + id)).mission;
    const taskRuns = (task: string) => call<Run[]>("GET", "/tasks/" + task + "/runs");
    await fill("Check budget");
    const refused = await submitPlan(200);
    expect(refused.policyId).toBe(broad);
    const id = refused.mission.id;
    const task = refused.mission.plan.tasks[0].taskId;
    await expect.poll(async () => (await readMission(id)).plan.tasks[0]?.blockedStage, { timeout: 20000 }).toBe("reviewer");
    await page.goto("about:blank");
    await product.restart();
    await gotoApp(page, product.bootBase);
    await openExecutionPlans(page);
    await expect(page.getByTestId("mission-execution-mode")).toHaveText(recorded);
    await page.getByTestId("tab-queue").click();
    const blocked = page.getByTestId("mission-task-" + task);
    await expect(blocked).toContainText(locale === "en" ? "start a manual review" : "запустите проверку вручную");
    await expect(blocked).not.toContainText("already consumed");
    const search = page.getByPlaceholder(locale === "en" ? "Search projects or tasks..." : "Поиск по проектам и задачам…");
    const phase = page.getByLabel(locale === "en" ? "All Phases" : "Все стадии");
    await search.fill("absent-task-in-this-queue");
    await expect(blocked).toHaveCount(0);
    await search.fill("");
    await expect(blocked).toBeVisible();
    await phase.selectOption("completed");
    await expect(blocked).toHaveCount(0);
    await phase.selectOption("blocked");
    await expect(blocked).toBeVisible();
    await phase.selectOption("all");
    await blocked.scrollIntoViewIfNeeded();
    await screenshot("blocked");
    expect(await taskRuns(task)).toHaveLength(1);
    expect((await call<Task[]>("GET", "/tasks")).find(item => item.id === task)?.column).toBe("review");

    await page.getByTestId("settings-nav-autonomy").click();
    await active.getByTestId("autonomy-revoke").click();
    await expect(active).toHaveCount(0);
    await expect(draft).toHaveAttribute("data-status", "draft");
    await openExecutionPlans(page);
    await fill("Eligible", "Alpha");
    const allowed = await submitPlan(200);
    expect(allowed.policyId).toBe(broad);
    await expect.poll(async () => (await readMission(allowed.mission.id)).status, { timeout: 25000 }).toBe("completed");
    await page.getByTestId("mission-select").selectOption(allowed.mission.id);
    await expect(page.getByTestId("mission-status")).toHaveText(locale === "en" ? "Completed" : "Завершена", { timeout: 10000 });
    await page.getByTestId("mission-status").scrollIntoViewIfNeeded();
    await screenshot("completed");
    const rows = await call<Task[]>("GET", "/tasks");
    for (const item of (await readMission(allowed.mission.id)).plan.tasks) {
      expect(await taskRuns(item.taskId)).toHaveLength(2);
      expect(rows.find(row => row.id === item.taskId)?.column).toBe("done");
    }
    expect(await taskRuns(task)).toHaveLength(1);
    expect(readFileSync(join(project, "README.md"), "utf8")).toBe("Original\n");

    // A plan snapshot does not contain the board or QC verdict. Recovery is
    // a separate action from accepting a completed review.
    const snapshot = await readMission(allowed.mission.id);
    const first = snapshot.plan.tasks[0]!;
    await page.getByTestId("tab-queue").click();
    const state = page.getByTestId("mission-task-state-" + first.taskId);
    await expect(state).toHaveText(locale === "en" ? "Completed" : "Завершена");
    await page.route("**/api/orchestration/missions", route => route.fulfill({ json: { missions: [snapshot] } }));
    first.phase = "awaiting_owner";
    first.recovery = "interrupted-launch";
    first.phaseReason = "Internal launch diagnostic";
    await expect(state).toContainText(locale === "en" ? "Launch interrupted" : "Запуск прерван", { timeout: 10000 });
    await expect(page.getByTestId("mission-task-" + first.taskId)).not.toContainText(first.phaseReason);
    first.recovery = "uncertain-outcome";
    await expect(state).toContainText(locale === "en" ? "Outcome unknown" : "Результат неизвестен", { timeout: 10000 });
  });
}
