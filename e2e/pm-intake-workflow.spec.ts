import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect, type APIRequestContext, type E2EBackend, type Page } from "./fixtures";
import { gotoApp } from "./helpers";
import { FAKE_PM_INTAKE_MARKER } from "../src/bun/project-manager-fake.ts";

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

async function registerProject(request: APIRequestContext, backend: E2EBackend, name: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `fo-intake-${name.replace(/\W+/g, "-")}-`));
  await mkdir(path.join(dir, "docs"), { recursive: true });
  await writeFile(path.join(dir, "docs/IDEA.md"), "# Idea\n");
  const res = await request.post(`${backend.apiBase}/projects`, { headers: auth(backend), data: { path: dir, name } });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()).path as string;
}

async function enableCodex(request: APIRequestContext, backend: E2EBackend): Promise<void> {
  const res = await request.patch(`${backend.apiBase}/harnesses/codex`, { headers: auth(backend), data: { enabled: true } });
  expect(res.ok(), await res.text()).toBeTruthy();
}

async function openManager(page: Page, dir: string): Promise<void> {
  await page.locator(`[data-testid="project-nav-item"][data-path="${dir}"]`).click();
  await expect(page.getByTestId("project-header-name")).toBeVisible();
  await page.getByTestId("project-page-manager").click();
  await expect(page.getByTestId("manager-page")).toBeVisible();
}

async function setUpAgent(page: Page): Promise<void> {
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

test("backlog draft → admit → project inbox → ready without auto-run", async ({ page, request, freshBackend: backend }) => {
  test.slow();
  const dir = await registerProject(request, backend, "Intake");
  const create = await request.post(`${backend.apiBase}/tasks`, {
    headers: auth(backend),
    data: {
      title: "Intake draft task",
      prompt: "Work.\n\n## Acceptance criteria\n- ok",
      workdir: dir,
      agent: "codex",
      model: "gpt-6.1-sol",
      isolation: "none",
      column: "backlog",
    },
  });
  expect(create.ok()).toBeTruthy();
  const task = await create.json();

  const startBlocked = await request.post(`${backend.apiBase}/tasks/${task.id}/start`, { headers: auth(backend) });
  expect(startBlocked.status()).toBe(400);

  const admit = await request.post(`${backend.apiBase}/tasks/${task.id}/admit-inbox`, { headers: auth(backend) });
  expect(admit.ok()).toBeTruthy();
  expect((await admit.json()).column).toBe("inbox");

  await gotoApp(page, backend.bootBase);
  await openManager(page, dir);
  await page.getByTestId("manager-tab-inbox").click();
  await expect(page.getByTestId("manager-inbox-task-entry")).toHaveCount(1);

  const ready = await request.patch(`${backend.apiBase}/tasks/${task.id}`, {
    headers: auth(backend),
    data: { column: "ready" },
  });
  expect(ready.ok()).toBeTruthy();
});

test("PM chat promotes backlog when owner grants intake on the message", async ({ page, request, freshBackend: backend }) => {
  test.slow();
  await enableCodex(request, backend);
  const dir = await registerProject(request, backend, "PM promote");
  const create = await request.post(`${backend.apiBase}/tasks`, {
    headers: auth(backend),
    data: {
      title: "Promote me",
      prompt: "Work.\n\n## Acceptance criteria\n- ok",
      workdir: dir,
      agent: "codex",
      model: "gpt-6.1-sol",
      isolation: "none",
      column: "backlog",
    },
  });
  const task = await create.json();

  await gotoApp(page, backend.bootBase);
  await openManager(page, dir);
  await setUpAgent(page);
  // The Manager page is read-only since the Head of PM unification; the Owner's
  // intake grant and the anchored manager turn are the same documented core
  // routes the retired composer called. The UI still owns the result surface.
  const grantRes = await request.post(`${backend.apiBase}/project-manager/intake-grants`, { headers: auth(backend), data: { path: dir } });
  expect(grantRes.ok(), await grantRes.text()).toBeTruthy();
  const { grantId } = (await grantRes.json()) as { grantId: string };
  const sent = await request.post(`${backend.apiBase}/project-manager/messages`, { headers: auth(backend), data: { path: dir, text: `${FAKE_PM_INTAKE_MARKER} please admit`, intakeGrantId: grantId } });
  expect(sent.status(), await sent.text()).toBe(202);
  const { turn } = (await sent.json()) as { turn: { id: string } };
  await expect.poll(async () => {
    const res = await request.get(`${backend.apiBase}/project-manager/turns/${turn.id}`, { headers: auth(backend) });
    return ((await res.json()) as { status: string }).status;
  }, { timeout: 30_000 }).toBe("succeeded");

  const refreshed = await request.get(`${backend.apiBase}/tasks/${task.id}`, { headers: auth(backend) });
  expect((await refreshed.json()).column).toBe("inbox");
});
