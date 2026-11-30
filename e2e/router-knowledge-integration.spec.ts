import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect, type APIRequestContext, type E2EBackend, type Page } from "./fixtures";
import { gotoApp, queryBackendScalar, openAllTasks } from "./helpers";

/**
 * Cross-feature acceptance: Employee assignment (FO-010C), model-router preview
 * (FO-009E) and the owner's one-message knowledge grant (FO-011E) next to each
 * other. The three are separate permissions: assigning a person, previewing a
 * resource and handing a note to a manager never start a run, and a preview
 * never spends a grant. Fake codex driver, own SQLite/HOME, no real CLI.
 *
 * The project-manager knowledge picker was retired with the Manager composer;
 * the one current surface is the Head dock's turn-access panel. It always
 * targets the portfolio manager, so a project-scope turn is what attaches a
 * project's notes — the independence contract this spec proves is unchanged:
 * a router preview never consumes the grant the Head was given.
 */

test.describe.configure({ mode: "serial" });
test.use({
  backendEnv: {
    AGETOR_CODEX_DRIVER: "fake",
    AGETOR_CODEX_BIN: "/bin/echo",
    AGETOR_FAKE_MANAGER_DELAY_MS: "300",
    AGETOR_FAKE_PORTFOLIO_DELAY_MS: "300",
  },
});

const auth = (backend: E2EBackend) => ({ authorization: `Bearer ${backend.apiToken}` });

async function call(request: APIRequestContext, backend: E2EBackend, method: "get" | "post" | "put" | "patch", route: string, data?: unknown, expected = 200) {
  const res = await request[method](`${backend.apiBase}${route}`, { headers: auth(backend), ...(data === undefined ? {} : { data }) });
  const text = await res.text();
  expect(res.status(), `${method} ${route}: ${text}`).toBe(expected);
  return text ? JSON.parse(text) : null;
}

/** The Head of PM's one-message permission — the only current knowledge surface. */
const grantsFor = async (request: APIRequestContext, backend: E2EBackend): Promise<any[]> =>
  (await call(request, backend, "get", "/knowledge/context/transmissions?managerKind=portfolio")).transmissions;

/**
 * The run panel opens on the Manager summary. The AI Resource Recommendation
 * (like the transcript and the composer) lives in the technical area behind
 * the header "Details" toggle.
 */
async function revealTechnical(page: Page) {
  const details = page.getByTestId("manager-task-details");
  if (!(await details.isVisible().catch(() => false))) return;
  if ((await details.getAttribute("aria-expanded")) !== "true") await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
}

async function readTask(page: Page, title: string): Promise<void> {
  await openAllTasks(page);
  await page.getByRole("button", { name: title }).click();
  await revealTechnical(page);
  await expect(page.getByTestId("ai-resource-recommendation")).toBeVisible();
}

const picker = (page: Page) => page.getByTestId("head-pm-knowledge");
const rowFor = (page: Page, title: string) =>
  picker(page).getByTestId("head-pm-knowledge-row").filter({ hasText: title });

async function openHead(page: Page): Promise<void> {
  if (!(await page.getByTestId("head-pm-panel").isVisible().catch(() => false))) {
    await page.getByTestId("head-pm-orb").click();
  }
  await expect(page.getByTestId("head-pm-panel")).toBeVisible();
  await expect(page.getByTestId("head-pm-composer")).toBeVisible();
}

async function openKnowledge(page: Page): Promise<void> {
  if (!(await page.getByTestId("head-pm-knowledge").isVisible().catch(() => false))) {
    await page.getByTestId("head-pm-turn-access-toggle").click();
    await expect(page.getByTestId("head-pm-turn-access-panel")).toBeVisible();
  }
  if (!(await page.getByTestId("head-pm-knowledge-panel").isVisible().catch(() => false))) {
    await page.getByTestId("head-pm-knowledge-toggle").click();
  }
  await expect(page.getByTestId("head-pm-knowledge-panel")).toBeVisible();
  await expect(page.getByTestId("head-pm-knowledge-loading")).toHaveCount(0);
}

/** Selects the project's note and confirms exactly one turn's permission. */
async function approveNote(page: Page, projectName: string, title: string): Promise<void> {
  const owner = picker(page).getByTestId("head-pm-knowledge-owner");
  if (await owner.isVisible().catch(() => false)) await owner.selectOption({ label: `Project · ${projectName}` });
  const row = rowFor(page, title);
  await row.getByTestId("head-pm-knowledge-check").check();
  const purpose = row.getByTestId("head-pm-knowledge-purpose");
  if (await purpose.isVisible().catch(() => false)) await purpose.fill("Independence check for the router preview");
  await page.getByTestId("head-pm-knowledge-preview-button").click();
  await expect(page.getByTestId("head-pm-knowledge-preview")).toContainText("rev 1");
  await page.getByTestId("head-pm-knowledge-approve").click();
  await expect(page.getByTestId("head-pm-knowledge-summary")).toContainText("1 note approved");
}

async function sendViaHead(page: Page, text: string): Promise<void> {
  await page.getByTestId("head-pm-composer").fill(text);
  await expect(page.getByTestId("head-pm-send")).toBeEnabled();
  await page.getByTestId("head-pm-send").click();
  await expect(page.getByTestId("head-pm-busy")).toBeVisible();
  await expect(page.getByTestId("head-pm-busy")).toHaveCount(0);
}

test("assigned task: router preview and knowledge grant stay independent and start nothing", async ({ page, request, freshBackend: backend }) => {
  test.slow();
  const dir = await mkdtemp(path.join(tmpdir(), "fo009e-integration-"));
  await call(request, backend, "post", "/projects", { path: dir, name: "Integration" });
  await call(request, backend, "patch", "/harnesses/codex", { enabled: true });

  const worker = await call(request, backend, "post", "/employees", { name: "Ada Worker", jobTitle: "QA Engineer", projectPath: dir }, 201);
  const task = await call(request, backend, "post", "/tasks", {
    title: "Router integration task",
    prompt: "Preview only.",
    isolation: "none",
    workdir: dir,
    // The router preview (and the supervised-execution review) is offered for a
    // Ready task; a Backlog card is a draft and renders neither section.
    column: "ready",
  });
  await call(request, backend, "post", "/task-assignments", { taskId: task.id, employeeId: worker.id }, 201);

  const note = await call(request, backend, "post", "/knowledge/documents", {
    ownerKind: "project", ownerId: dir, title: "Integration notes", content: "Prefer small steps.", sensitive: false,
  }, 201);
  const note2 = await call(request, backend, "post", "/knowledge/documents", {
    ownerKind: "project", ownerId: dir, title: "Second notes", content: "Keep logs short.", sensitive: false,
  }, 201);

  // Arrange: configure the Head of PM (the fake codex driver) so the owner can
  // confirm a grant and spend it with one message.
  const preflight = await call(request, backend, "post", "/project-interviews/preflight", { harness: "codex", model: "gpt-6.1-sol" });
  await call(request, backend, "put", "/portfolio-manager/config", {
    config: { harness: "codex", model: "gpt-6.1-sol", effort: "low", consentKey: preflight.isolation.consentKey },
  });

  const snapshot = async () => ({
    task: await call(request, backend, "get", `/tasks/${task.id}`),
    employee: await call(request, backend, "get", `/employees/${worker.id}`),
    assignment: await call(request, backend, "get", `/task-assignments/task?taskId=${task.id}`),
  });
  const before = await snapshot();
  const routerLaunches: string[] = [];
  const posts: string[] = [];
  page.on("request", (req) => {
    if (req.method() !== "POST") return;
    const p = new URL(req.url()).pathname;
    posts.push(p);
    if (/\/start|usage\/refresh|quota-refresh|open-terminal|switch/.test(p)) routerLaunches.push(p);
  });
  const grantPosts = () => posts.filter((p) => p === "/knowledge/context/grants").length;

  // 1. Task Details: router preview with the assigned worker shown, no start.
  await gotoApp(page, backend.bootBase);
  await readTask(page, "Router integration task");
  const section = page.getByTestId("ai-resource-recommendation");
  await section.locator("> summary").click();
  await expect(section.getByTestId("router-employee")).toContainText("Ada Worker");
  await expect(section.getByTestId("router-employee")).toContainText("Assignment revision");
  await section.getByTestId("find-ai-resource").click();
  await expect(section.getByTestId("router-result")).toBeVisible();
  // No verified evidence in a fresh isolated core: nothing may read as verified.
  await expect(section.getByTestId("router-verified")).toHaveCount(0);
  await expect(section.getByRole("button", { name: /start|launch|switch account/i })).toHaveCount(0);

  const afterPreview = await snapshot();
  expect(afterPreview.task).toEqual(before.task);
  expect(afterPreview.employee).toEqual(before.employee);
  expect(afterPreview.assignment).toEqual(before.assignment);
  // The employee still has no resource binding; the recommendation is not stored on it.
  expect(afterPreview.employee.runtimeBinding.status).toBe("none");
  expect(afterPreview.employee.id).toBe(worker.id);
  expect(afterPreview.assignment.assignment.revision).toBe(before.assignment.assignment.revision);
  expect(queryBackendScalar(backend, "SELECT COUNT(*) AS n FROM runs")).toBe(0);

  // 2. Head of PM: confirm a one-message grant for this project; the turn is a fake driver.
  await page.getByRole("button", { name: "Close task details" }).click();
  await openHead(page);
  const scope = page.getByTestId("head-pm-scope");
  await expect(scope).toBeVisible();
  await scope.selectOption(`project:${dir}`);
  await expect(scope).toHaveValue(`project:${dir}`);
  await openKnowledge(page);
  await approveNote(page, "Integration", "Integration notes");
  expect(await grantsFor(request, backend)).toMatchObject([{ status: "approved" }]);

  await sendViaHead(page, "Summarize where this project stands.");
  const consumed = await grantsFor(request, backend);
  expect(consumed).toHaveLength(1);
  expect(consumed[0]).toMatchObject({ status: "consumed" });
  expect(grantPosts()).toBe(1);

  // 3. A second approved grant stays untouched by a router preview.
  await openKnowledge(page);
  await approveNote(page, "Integration", "Second notes");
  expect((await grantsFor(request, backend)).map((g) => g.status).sort()).toEqual(["approved", "consumed"]);

  // A router preview from Task Details must not touch the pending grant.
  await page.getByTestId("head-pm-close").click();
  await readTask(page, "Router integration task");
  const again = page.getByTestId("ai-resource-recommendation");
  if (!(await again.evaluate((node) => (node as HTMLDetailsElement).open))) await again.locator("> summary").click();
  await again.getByTestId("find-ai-resource").click();
  await expect(again.getByTestId("router-result")).toBeVisible();

  expect((await grantsFor(request, backend)).map((g) => g.status).sort()).toEqual(["approved", "consumed"]);
  expect(grantPosts()).toBe(2);
  expect(await snapshot()).toEqual(before);

  // 4. Nothing ran anywhere.
  expect(routerLaunches).toEqual([]);
  expect(queryBackendScalar(backend, "SELECT COUNT(*) AS n FROM runs")).toBe(0);
  expect(note.id).not.toBe(note2.id);
});
