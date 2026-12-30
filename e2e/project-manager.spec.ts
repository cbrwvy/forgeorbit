import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect, type APIRequestContext, type E2EBackend, type Page } from "./fixtures";
import { gotoApp, putPreference } from "./helpers";

/**
 * FO-005A project manager tab. Every agent is the fake codex driver (no real
 * CLI, no AI quota). Each test gets a fresh backend so chats, proposals and
 * tasks never leak between tests.
 */

test.describe.configure({ mode: "serial" });
test.use({
  backendEnv: {
    AGETOR_CODEX_DRIVER: "fake",
    AGETOR_CODEX_BIN: "/bin/echo",
    AGETOR_FAKE_MANAGER_DELAY_MS: "300",
  },
});

function auth(backend: E2EBackend): { authorization: string } {
  return { authorization: `Bearer ${backend.apiToken}` };
}

async function enableCodex(request: APIRequestContext, backend: E2EBackend): Promise<void> {
  const res = await request.patch(`${backend.apiBase}/harnesses/codex`, { headers: auth(backend), data: { enabled: true } });
  expect(res.ok(), await res.text()).toBeTruthy();
}

async function registerProject(
  request: APIRequestContext,
  backend: E2EBackend,
  name: string,
  files: Record<string, string> = {},
): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `fo005-${name.replace(/\W+/g, "-")}-`));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text);
  }
  const res = await request.post(`${backend.apiBase}/projects`, { headers: auth(backend), data: { path: dir, name } });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()).path as string;
}

async function projectTasks(request: APIRequestContext, backend: E2EBackend, dir: string): Promise<any[]> {
  const res = await request.get(`${backend.apiBase}/tasks`, { headers: auth(backend) });
  return ((await res.json()) as any[]).filter((task) => task.workdir === dir);
}

/** Counts message posts, to prove nothing reaches an agent without Send. */
function countSends(page: Page): () => number {
  let sends = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/project-manager/messages")) sends += 1;
  });
  return () => sends;
}

async function openManager(page: Page, dir: string): Promise<void> {
  await page.locator(`[data-testid="project-nav-item"][data-path="${dir}"]`).click();
  await expect(page.getByTestId("project-header-name")).toBeVisible();
  await page.getByTestId("project-page-manager").click();
  await expect(page.getByTestId("manager-page")).toBeVisible();
}

/**
 * The Manager page is read-only since the unified Head of PM took over new
 * work: it renders the recorded conversation, proposals, decisions and turn
 * state, but has no composer. These scenarios arrange each historical
 * project-manager turn through the same documented core route the retired
 * composer called, then assert the current UI — including the live retry and
 * cancel controls the page still owns.
 */
async function arrangeTurn(
  request: APIRequestContext,
  backend: E2EBackend,
  dir: string,
  text: string,
): Promise<string> {
  const sent = await request.post(`${backend.apiBase}/project-manager/messages`, {
    headers: auth(backend),
    data: { path: dir, text },
  });
  expect(sent.status(), await sent.text()).toBe(202);
  return ((await sent.json()) as { turn: { id: string } }).turn.id;
}

async function awaitTurn(
  request: APIRequestContext,
  backend: E2EBackend,
  turnId: string,
  status: "succeeded" | "failed" | "cancelled" = "succeeded",
): Promise<void> {
  await expect.poll(async () => {
    const res = await request.get(`${backend.apiBase}/project-manager/turns/${turnId}`, { headers: auth(backend) });
    expect(res.ok(), await res.text()).toBeTruthy();
    return ((await res.json()) as { status: string }).status;
  }, { timeout: 30_000 }).toBe(status);
}

async function reloadManager(page: Page, dir: string): Promise<void> {
  await page.reload();
  await openManager(page, dir);
}

/** Arrange a settled turn, then re-read the page so it shows the record. */
async function sendAndRefresh(
  page: Page,
  request: APIRequestContext,
  backend: E2EBackend,
  dir: string,
  text: string,
  status: "succeeded" | "failed" = "succeeded",
): Promise<void> {
  await awaitTurn(request, backend, await arrangeTurn(request, backend, dir, text), status);
  await reloadManager(page, dir);
}

async function setUpAgent(page: Page): Promise<void> {
  // The harness list (with its CLI probes) can take a while on a busy machine.
  // The manager agent config moved into the collapsed "Legacy manager settings"
  // disclosure when the Head of PM took over new work; it still governs
  // recovering existing delegations.
  const legacySettings = page.getByTestId("manager-page").locator("details").filter({ hasText: "Legacy manager settings" });
  await expect(legacySettings).toBeVisible({ timeout: 20_000 });
  if (!(await legacySettings.evaluate((el) => (el as HTMLDetailsElement).open))) await legacySettings.locator("summary").click();
  await expect(page.getByTestId("manager-harness")).toHaveValue("codex", { timeout: 20_000 });
  await expect(page.getByTestId("manager-isolation")).toBeVisible();
  await expect(page.getByTestId("manager-connection")).toHaveText("Confirm the agent to start");
  await page.getByTestId("manager-consent").check();
  await expect(page.getByTestId("manager-connection")).toHaveText("Ready");
}

test("pending proposals list in Project inbox, not on the kanban board", async ({ page, request, freshBackend: backend }) => {
  await enableCodex(request, backend);
  const dir = await registerProject(request, backend, "Inbox Lane", { "docs/IDEA.md": "# Inbox\n" });
  await gotoApp(page, backend.bootBase);
  await openManager(page, dir);
  await setUpAgent(page);
  await sendAndRefresh(page, request, backend, dir, "Break user authentication into tasks");
  await expect(page.getByTestId("manager-proposal")).toHaveAttribute("data-status", "pending");
  expect(await projectTasks(request, backend, dir)).toEqual([]);

  await page.getByTestId("manager-tab-inbox").click();
  await expect(page.getByTestId("manager-inbox-section")).toBeVisible();
  await expect(page.getByTestId("manager-inbox-entry")).toHaveCount(1);
  await expect(page.getByTestId("manager-inbox-badge")).toHaveText("1");

  await page.getByTestId("project-page-board").click();
  await expect(page.locator('[data-testid="task-card"]')).toHaveCount(0);
});

test("chat about the project, propose tasks, edit, approve into the backlog", async ({ page, request, freshBackend: backend }) => {
  // A long end-to-end flow (four turns, a reload); give it room on a busy machine.
  test.slow();
  await enableCodex(request, backend);
  const dir = await registerProject(request, backend, "Orbit Notes", {
    "docs/IDEA.md": "# Orbit Notes\n\nShared notes for teams.\n",
    "docs/PRD.md": "# PRD\n\n## Functional Requirements\n- FR-1: notes\n",
    ".env": "SECRET=1",
  });
  const sends = countSends(page);

  await gotoApp(page, backend.bootBase);
  await openManager(page, dir);
  await expect(page.getByTestId("manager-empty")).toBeVisible();
  await expect(page.getByTestId("manager-project-name")).toContainText("Orbit Notes");
  await expect(page.locator('[data-testid="manager-source"][data-source="idea"]')).toHaveAttribute("data-status", "included");
  await expect(page.locator('[data-testid="manager-source"][data-source="prd"]')).toHaveAttribute("data-status", "included");
  await setUpAgent(page);
  // Opening the tab and confirming the agent sends nothing.
  expect(sends()).toBe(0);

  await sendAndRefresh(page, request, backend, dir, "What is this project?");
  // The read-only page never posts a message of its own.
  expect(sends()).toBe(0);
  await expect(page.getByTestId("manager-reply").last()).toContainText("IDEA: docs/IDEA.md (Orbit Notes)");
  await expect(page.getByTestId("manager-reply").last()).toContainText("Backlog: 0 tasks");

  await sendAndRefresh(page, request, backend, dir, "Break user authentication into tasks");
  const proposal = page.getByTestId("manager-proposal");
  await expect(proposal).toHaveAttribute("data-status", "pending");
  await expect(proposal.getByTestId("manager-proposal-item")).toHaveCount(5);
  // Nothing exists before approval.
  expect(await projectTasks(request, backend, dir)).toEqual([]);

  const first = proposal.locator('[data-testid="manager-proposal-item"][data-item-id="i1"]');
  await first.getByTestId("manager-item-title").fill("Create the users table");
  await first.getByTestId("manager-item-priority").selectOption("low");
  const fourth = proposal.locator('[data-testid="manager-proposal-item"][data-item-id="i4"]');
  await fourth.getByTestId("manager-item-include").uncheck();
  await expect(proposal.getByTestId("manager-proposal-summary")).toContainText("Approve adds 4 tasks");
  // An emptied criteria list blocks approval.
  const second = proposal.locator('[data-testid="manager-proposal-item"][data-item-id="i2"]');
  const criteria = await second.getByTestId("manager-item-criteria").inputValue();
  await second.getByTestId("manager-item-criteria").fill("");
  await expect(proposal.getByTestId("manager-proposal-approve")).toBeDisabled();
  await second.getByTestId("manager-item-criteria").fill(criteria);

  await proposal.getByTestId("manager-proposal-approve").dblclick();
  await expect(proposal).toHaveAttribute("data-status", "approved");
  await expect(proposal.locator('[data-testid="manager-item-result"][data-result="created"]')).toHaveCount(4);
  await expect(proposal.locator('[data-testid="manager-item-result"][data-result="skipped"]')).toHaveCount(1);
  await expect(page.getByTestId("manager-decision")).toHaveCount(1);

  const tasks = await projectTasks(request, backend, dir);
  expect(tasks.map((task) => task.title).sort()).toEqual([
    "Add authentication tests",
    "Create the users table",
    "Implement registration",
    "Implement user login",
  ]);
  for (const task of tasks) {
    expect(task.column).toBe("backlog");
    expect(task.runId).toBeNull();
    expect(task.worktreePath).toBeNull();
  }
  expect(tasks.find((task) => task.title === "Create the users table").prompt).toContain("Priority: Low");

  // The next question sees the real backlog.
  await sendAndRefresh(page, request, backend, dir, "What should we do next?");
  await expect(page.getByTestId("manager-reply").last()).toContainText("Start with #");

  // History and proposal state survive a reload.
  await reloadManager(page, dir);
  await expect(page.locator('[data-testid="manager-message"][data-role="owner"]')).toHaveCount(3);
  await expect(page.getByTestId("manager-proposal")).toHaveAttribute("data-status", "approved");
  await expect(page.getByTestId("manager-connection")).toHaveText("Ready", { timeout: 20_000 });

  // Board shows the new backlog tasks.
  await page.getByTestId("project-page-board").click();
  await expect(page.getByTestId("manager-page")).toHaveCount(0);
  await expect(page.getByText("Create the users table", { exact: true })).toBeVisible();
});

test("reject, invalid reply with retry, cancel, and separate chats per project", async ({ page, request, freshBackend: backend }) => {
  test.slow();
  await enableCodex(request, backend);
  const a = await registerProject(request, backend, "Alpha");
  const b = await registerProject(request, backend, "Beta");

  await gotoApp(page, backend.bootBase);
  await openManager(page, a);
  await expect(page.locator('[data-testid="manager-source"][data-source="idea"]')).toHaveAttribute("data-status", "missing");
  await setUpAgent(page);

  await sendAndRefresh(page, request, backend, a, "Break login into tasks");
  const proposal = page.getByTestId("manager-proposal");
  await proposal.getByTestId("manager-proposal-reject").click();
  await proposal.getByTestId("manager-proposal-reject-confirm").click();
  await expect(proposal).toHaveAttribute("data-status", "rejected");
  await expect(page.locator('[data-testid="manager-message"][data-role="system"]').last()).toContainText("No tasks were created");
  expect(await projectTasks(request, backend, a)).toEqual([]);

  await sendAndRefresh(page, request, backend, a, "tasks __fake_pm_garbage__", "failed");
  // The composer-area turn error/retry controls were retired with the composer;
  // the read-only history records the failed turn's state instead.
  await expect(page.locator('[data-testid="manager-message"][data-role="owner"][data-status="failed"]')).toHaveCount(1);

  // Leave Alpha before starting the slow turn. A full page reload inside
  // the cancellation window can outlast the fixture's running state.
  await openManager(page, b);
  await expect(page.getByTestId("manager-empty")).toBeVisible();
  const slowId = await arrangeTurn(request, backend, a, "__fake_pm_slow__ hello");
  await openManager(page, a);
  await expect(page.getByTestId("manager-cancel")).toBeVisible({ timeout: 20_000 });
  const cancellation = page.waitForResponse(response =>
    response.request().method() === "DELETE" &&
    response.url() === `${backend.apiBase}/project-manager/turns/${slowId}`
  );
  await page.getByTestId("manager-cancel").click();
  const cancelled = await cancellation;
  expect(cancelled.status()).toBe(200);
  expect(await cancelled.json()).toEqual({ cancelled: true });
  await awaitTurn(request, backend, slowId, "cancelled");
  await page.reload();
  await openManager(page, a);
  await expect(page.locator('[data-testid="manager-message"][data-role="owner"][data-status="cancelled"]')).toHaveCount(1);

  await sendAndRefresh(page, request, backend, a, "What is this project?");
  await expect(page.getByTestId("manager-reply").last()).toContainText("Project Alpha.");

  await page.locator(`[data-testid="project-nav-item"][data-path="${b}"]`).click();
  await page.getByTestId("project-page-manager").click();
  await expect(page.getByTestId("manager-empty")).toBeVisible();
  // A project's consent is its own.
  await expect(page.getByTestId("manager-connection")).toHaveText("Confirm the agent to start", { timeout: 20_000 });
});

test("manager tab holds up in dark mode, reduced motion and a narrow window", async ({ page, request, freshBackend: backend }) => {
  await enableCodex(request, backend);
  const dir = await registerProject(request, backend, "Narrow");
  await putPreference(request, backend, "theme", "dark");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gotoApp(page, backend.bootBase);
  await openManager(page, dir);
  await setUpAgent(page);
  await sendAndRefresh(page, request, backend, dir, "What is this project?");
  const sidebar = page.getByRole("button", { name: "Collapse project sidebar" });
  if (await sidebar.count()) await sidebar.click();
  const taskPanel = page.getByRole("button", { name: "Collapse new task panel" });
  if (await taskPanel.count()) await taskPanel.click();
  await page.setViewportSize({ width: 390, height: 760 });
  await expect(page.getByTestId("manager-page")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
  const fits = await page.getByTestId("manager-page").evaluate((node) => node.scrollWidth <= node.clientWidth + 1);
  expect(fits).toBe(true);
  // The recorded reply is readable at a compact width.
  await expect(page.getByTestId("manager-reply").last()).toContainText("Project Narrow.");
});
