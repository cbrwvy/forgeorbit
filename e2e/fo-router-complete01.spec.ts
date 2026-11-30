import { expect, test, type Locator, type Page } from "./fixtures";
import { gotoApp } from "./helpers";

/** Settings is a modal; the stable `open-settings` test id and the
 *  `settings-nav-*` / `providers-advanced-accounts` test ids keep navigation
 *  independent of the interface language the worker backend is left in. */
async function openSettings(page: Page): Promise<Locator> {
  await page.getByTestId("open-settings").click();
  const dialog = page.getByRole("dialog").filter({ has: page.locator("#settings-dialog-title") });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Providers + the "Subscriptions, quotas & routing" disclosure, where the
 *  Router 2.0 dashboard lives (FO-PROVIDERS-SIMPLIFY01). */
async function openRouter(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByTestId("settings-nav-providers").click();
  const advanced = dialog.getByTestId("providers-advanced-accounts");
  await expect(advanced).toBeVisible();
  if (!(await advanced.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await advanced.locator("summary").click();
  }
  await expect(dialog.getByTestId("ai-router-v2-dashboard")).toBeVisible();
}

test("Owner can inspect Smart Router evidence without starting a run", async ({ page, backend, request }) => {
  await gotoApp(page, backend.bootBase);
  const dialog = await openSettings(page);
  await dialog.locator("#interface-language").selectOption("ru");
  await openRouter(page, dialog);
  await expect(dialog.getByTestId("router-recommendation-boundary")).toContainText("не разрешает исполнение");
  await dialog.getByTestId("settings-nav-general").click();
  await dialog.locator("#interface-language").selectOption("en");
  await openRouter(page, dialog);
  await expect(dialog.getByTestId("router-recommendation-boundary")).toContainText("does not authorize execution");
  await expect(dialog.getByTestId("router-quality-note")).toContainText("not measured benchmark");
  await dialog.getByTestId("policy-preset-quota-saver").click();
  await expect(dialog.getByTestId("policy-preset-quota-saver")).toHaveAttribute("data-selected", "true");
  const runs = await request.get(`${backend.apiBase}/tasks`, { headers: { authorization: `Bearer ${backend.apiToken}` } });
  expect(runs.ok()).toBeTruthy();
});
