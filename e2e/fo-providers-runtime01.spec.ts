import { expect, test, type Locator, type Page } from "./fixtures";
import { gotoApp, putPreference } from "./helpers";

async function openSettings(page: Page): Promise<Locator> {
  await page.getByTestId("open-settings").click();
  const dialog = page.getByRole("dialog").filter({ has: page.locator("#settings-dialog-title") });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Providers + the collapsed "System diagnostics" disclosure holding the
 *  runtime matrix (FO-PROVIDERS-SIMPLIFY01). The section remounts when the
 *  Owner leaves General, so the disclosure is reopened on every visit. */
async function openSystemDiagnostics(page: Page, dialog: Locator): Promise<Locator> {
  await dialog.getByTestId("settings-nav-providers").click();
  await expect(dialog.getByTestId("providers-section")).toBeVisible();
  const details = dialog.getByTestId("providers-system-diagnostics");
  await expect(details).toBeVisible();
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await details.locator("summary").first().click();
  }
  const matrix = dialog.getByTestId("provider-runtime-matrix");
  await expect(matrix).toBeVisible();
  return matrix;
}

test("Owner inspects provider runtime readiness without starting a run", async ({ page, backend, request }) => {
  // The worker-scoped backend shares its `locale` preference with every spec
  // on this worker; pin English before mounting the app.
  await putPreference(request, backend, "locale", "en");
  await gotoApp(page, backend.bootBase);
  const dialog = await openSettings(page);
  let matrix = await openSystemDiagnostics(page, dialog);
  await expect(matrix.getByTestId("provider-runtime-codex")).toContainText("Not authorized");
  await expect(matrix.getByTestId("provider-runtime-cursor")).toContainText("Blocked");
  await expect(matrix.getByTestId("provider-runtime-deepseek-dsh")).toContainText("Blocked");
  await expect(matrix.getByTestId("provider-runtime-fx")).toContainText("Gateway account");
  await expect(matrix).not.toContainText("Connected");
  await dialog.getByTestId("settings-nav-general").click();
  await dialog.locator("#interface-language").selectOption("ru");
  matrix = await openSystemDiagnostics(page, dialog);
  await expect(matrix.getByTestId("provider-runtime-codex")).toContainText("Не разрешено");
  await expect(matrix.getByTestId("provider-runtime-cursor")).toContainText("Заблокировано");
  const tasks = await request.get(`${backend.apiBase}/tasks`, { headers: { authorization: `Bearer ${backend.apiToken}` } });
  expect(tasks.ok()).toBeTruthy();
  const body = await tasks.json();
  const rows = Array.isArray(body) ? body : body.tasks ?? [];
  expect(rows.every((task: { runId?: string | null }) => !task.runId)).toBe(true);
  const harnesses = await request.get(`${backend.apiBase}/harnesses`, { headers: { authorization: `Bearer ${backend.apiToken}` } });
  expect(harnesses.ok()).toBeTruthy();
  const payload = await harnesses.json() as { runtimeReadiness?: { providerId: string; executableNow: boolean; authorizedExecution: string }[] };
  expect(payload.runtimeReadiness?.every((row) => row.executableNow === false && row.authorizedExecution === "not-authorized")).toBe(true);
  expect(payload.runtimeReadiness?.map((row) => row.providerId).sort()).toEqual([
    "antigravity", "claude-code", "codex", "cursor", "deepseek-dsh", "fx", "gemini",
  ]);
});
