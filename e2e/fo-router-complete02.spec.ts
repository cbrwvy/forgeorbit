import { expect, test, type Locator, type Page } from "./fixtures";
import { gotoApp, openExecutionPlans } from "./helpers";

async function openSettings(page: Page): Promise<Locator> {
  await page.getByTestId("open-settings").click();
  const dialog = page.getByRole("dialog").filter({ has: page.locator("#settings-dialog-title") });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Providers + the "Subscriptions, quotas & routing" disclosure that hosts
 *  the Router 2.0 dashboard (FO-PROVIDERS-SIMPLIFY01). */
async function openRouter(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByTestId("settings-nav-providers").click();
  const advanced = dialog.getByTestId("providers-advanced-accounts");
  await expect(advanced).toBeVisible();
  if (!(await advanced.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await advanced.locator("summary").click();
  }
  await expect(dialog.getByTestId("ai-router-v2-dashboard")).toBeVisible();
}

test("Owner inspects Router policy and fallback boundary without starting a run", async ({ page, freshBackend: backend, request }) => {
  await gotoApp(page, backend.bootBase);
  const dialog = await openSettings(page);
  await dialog.locator("#interface-language").selectOption("ru");
  await openRouter(page, dialog);
  await expect(dialog.getByTestId("router-recommendation-boundary")).toContainText("не разрешает исполнение");
  await expect(dialog.getByTestId("router-fallback-boundary")).toContainText("не дает права на исполнение");
  await dialog.getByTestId("settings-nav-general").click();
  await dialog.locator("#interface-language").selectOption("en");
  await openRouter(page, dialog);
  await expect(dialog.getByTestId("router-recommendation-boundary")).toContainText("does not authorize execution");
  await expect(dialog.getByTestId("router-fallback-boundary")).toContainText("not execution authority");
  await dialog.getByTestId("policy-preset-fastest").click();
  await expect(dialog.getByTestId("policy-preset-fastest")).toHaveAttribute("data-selected", "true");
  await page.keyboard.press("Escape");
  await openExecutionPlans(page);
  await expect(page.getByTestId("mission-control-page")).toBeVisible();
  const tasks = await request.get(`${backend.apiBase}/tasks`, { headers: { authorization: `Bearer ${backend.apiToken}` } });
  expect(tasks.ok()).toBeTruthy();
  const body = await tasks.json();
  const rows = Array.isArray(body) ? body : body.tasks ?? [];
  expect(rows.every((task: { runId?: string | null }) => !task.runId)).toBe(true);
});
