import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect, type APIRequestContext, type E2EBackend, type Page } from "./fixtures";
import { gotoApp } from "./helpers";

test.describe.configure({ mode: "serial" });
test.use({
  backendEnv: {
    AGETOR_CODEX_DRIVER: "fake",
    AGETOR_CODEX_BIN: "/bin/echo",
    AGETOR_FAKE_MANAGER_DELAY_MS: "300",
  },
});

const headers = (backend: E2EBackend) => ({ authorization: `Bearer ${backend.apiToken}` });

async function api<T = any>(
  request: APIRequestContext,
  backend: E2EBackend,
  method: "get" | "post" | "put" | "patch" | "delete",
  route: string,
  data?: unknown,
  expected = 200,
): Promise<T> {
  const res = await request[method](`${backend.apiBase}${route}`, {
    headers: headers(backend),
    ...(data === undefined ? {} : { data }),
  });
  expect(res.status(), `${method} ${route}: ${await res.text()}`).toBe(expected);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

async function openCompany(page: Page): Promise<void> {
  await page.getByTestId("workspace-company").click();
  await expect(page.getByTestId("company-page")).toBeVisible();
}

/**
 * The Manager tab is read-only since the Head of PM unification: it renders the
 * recorded conversation and proposals but has no composer, and the old "Build
 * Team" runbook dialog is no longer mounted anywhere. The Head dock's project
 * scope is a different agent (scoped Head turns never feed the project
 * manager), so the project-manager team request is arranged through the same
 * core route the retired composer used. The hiring review itself is asserted
 * on the current Manager page.
 */
async function configureManager(request: APIRequestContext, backend: E2EBackend, dir: string): Promise<void> {
  const pre = await api(request, backend, "post", "/project-interviews/preflight", { harness: "codex", model: "gpt-6.1-sol" });
  await api(request, backend, "put", "/project-manager/config", {
    path: dir,
    config: { harness: "codex", model: "gpt-6.1-sol", effort: "low", consentKey: pre.isolation.consentKey },
  });
}

async function seedManagerTurn(request: APIRequestContext, backend: E2EBackend, dir: string, text: string): Promise<void> {
  const sent = await api(request, backend, "post", "/project-manager/messages", { path: dir, text }, 202);
  let status = "running";
  for (let attempt = 0; attempt < 400 && status === "running"; attempt++) {
    const turn = await api<{ status: string }>(request, backend, "get", `/project-manager/turns/${sent.turn.id}`);
    status = turn.status;
    if (status === "running") await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(status).toBe("succeeded");
}

async function openLegacySettings(page: Page): Promise<void> {
  const details = page.getByTestId("manager-page").locator("details").filter({ hasText: "Legacy manager settings" });
  await expect(details).toBeVisible({ timeout: 20_000 });
  if (!(await details.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await details.locator("summary").click();
  }
}

test("Project Manager Team Builder, Hiring Proposals, Owner Review, and Employee Creation", async ({
  page,
  request,
  freshBackend: backend,
}) => {
  test.slow();

  // 1. Pre-enable codex harness for manager test
  await api(request, backend, "patch", "/harnesses/codex", { enabled: true });

  // 2. Register project
  const dir = await mkdtemp(path.join(backend.dataDir, "fo014c-team-"));
  await mkdir(path.join(dir, "docs"), { recursive: true });
  await writeFile(path.join(dir, "docs/IDEA.md"), "# Team Builder App\n\nAI Team building application.\n");
  await writeFile(path.join(dir, "docs/PRD.md"), "# PRD\n\nRequirements for team building.\n");
  const proj = await api<{ path: string }>(request, backend, "post", "/projects", { path: dir, name: "Team Builder App" });
  expect(proj.path).toBe(dir);

  // 3. Arrange the project manager's team request, then open its recorded conversation.
  await configureManager(request, backend, dir);
  await seedManagerTurn(request, backend, dir, "Use the Startup MVP blueprint to build a team");
  await gotoApp(page, backend.bootBase);
  await page.locator(`[data-testid="project-nav-item"][data-path="${dir}"]`).click();
  await expect(page.getByTestId("project-header-name")).toBeVisible();
  await page.getByTestId("project-page-manager").click();
  await expect(page.getByTestId("manager-page")).toBeVisible();

  // 4. The current Manager page keeps the agent configuration in Legacy settings.
  await openLegacySettings(page);
  await expect(page.getByTestId("manager-harness")).toHaveValue("codex", { timeout: 20_000 });
  await expect(page.getByTestId("manager-consent")).toBeChecked();
  await expect(page.getByTestId("manager-connection")).toHaveText("Ready");

  // 5. The manager's reply carries the hiring proposal banner.
  await expect(page.getByTestId("message-hiring-proposals-banner")).toBeVisible();

  // 6. Hiring Proposals panel displays the pending specialists.
  await expect(page.getByTestId("hiring-proposals-container")).toBeVisible();
  await expect(page.getByTestId("hiring-proposal-card")).toHaveCount(2);

  // Inspect first proposal card (Devon - Frontend Developer)
  const devonCard = page.getByTestId("hiring-proposal-card").filter({ hasText: "Devon" });
  await expect(devonCard.getByTestId("proposal-name")).toHaveText("Devon");
  await expect(devonCard.getByTestId("proposal-title")).toHaveText("Senior Frontend Engineer");
  await expect(devonCard.getByTestId("proposal-slug")).toHaveText("engineering-frontend-developer");
  await expect(devonCard.getByTestId("proposal-status")).toHaveText("Pending Review");
  await expect(devonCard.getByTestId("proposal-justification")).toContainText("user interface with React");

  // 9. Inspect Prompt & Diff modal
  await devonCard.getByTestId("inspect-prompt-button").click();
  await expect(page.getByText("Comparison (Diff)")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();

  // 10. Approve Devon directly
  await devonCard.getByTestId("approve-proposal-button").click();
  await page.getByRole("button", { name: "Approve Hiring" }).click();
  await expect(page.getByTestId("hiring-action-status")).toContainText("Hired Devon");

  // Verify NO automatic task or run was started
  const tasks = await api<any[]>(request, backend, "get", "/tasks");
  expect(tasks.length).toBe(0);

  // 11. Reject second proposal (Blake)
  const blakeCard = page.getByTestId("hiring-proposal-card").filter({ hasText: "Blake" });
  await blakeCard.getByTestId("reject-proposal-button").click();
  await page.getByRole("button", { name: "Reject Proposal" }).click();
  await expect(page.getByTestId("hiring-action-status")).toContainText("Rejected proposal for Blake");

  // 12. Switch to Approved tab and verify Devon is marked Approved with View Employee
  await page.getByTestId("filter-tab-approved").click();
  const approvedDevonCard = page.getByTestId("hiring-proposal-card").filter({ hasText: "Devon" });
  await expect(approvedDevonCard.getByTestId("proposal-status")).toHaveText("Approved");

  // 13. Go to Company Page and verify Devon is now listed as an Employee with Professional Profile
  await openCompany(page);
  await expect(page.getByTestId("company-page")).toBeVisible();

  // Navigate to Staff tab
  await page.getByTestId("company-tab-staff").click();
  const devonStaffRow = page.locator('[data-testid="staff-row"]').filter({ hasText: "Devon" });
  await expect(devonStaffRow).toBeVisible();

  // Click Devon to open Employee Card
  await devonStaffRow.click();
  await expect(page.getByTestId("employee-card")).toBeVisible();
  await expect(page.getByTestId("employee-card-name")).toHaveText("Devon");

  // Check Professional Prompt tab
  await page.getByTestId("employee-tab-prompt").click();
  await expect(page.getByTestId("employee-professional-profile-tab")).toBeVisible();
  await expect(page.getByTestId("profile-title")).toHaveText("Senior Frontend Engineer");
  await expect(page.getByTestId("profile-revision-badge")).toHaveText("Rev 1");
  await expect(page.getByTestId("prompt-instructions-display")).toBeVisible();

  // 14. Responsive layout test at 390px mobile viewport
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("employee-card")).toBeVisible();

  // 15. Tablet viewport at 768px
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByTestId("employee-card")).toBeVisible();

  // 16. Desktop viewport at 1440px
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId("employee-card")).toBeVisible();
});
