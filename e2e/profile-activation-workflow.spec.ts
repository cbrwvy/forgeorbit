import { test, expect } from "./fixtures";
import { gotoApp } from "./helpers";

/**
 * Backup & Recovery is the `backup` subsection of Settings → Advanced
 * (FO-UX-SIMPLIFY02-M4). Its restore tab is labelled "Import Profile" and
 * carries the stable `backup-nav-tab-restore` test id; the profile activation
 * panel is rendered inside it.
 */
test("Backup & Recovery restore tab exposes profile activation panel", async ({ page, backend }) => {
  await gotoApp(page, backend.bootBase);
  await page.getByTestId("open-settings").click();
  const dialog = page.getByRole("dialog").filter({ has: page.locator("#settings-dialog-title") });
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("settings-nav-advanced").click();
  await expect(dialog.getByTestId("settings-section-advanced")).toBeVisible();
  await dialog.getByTestId("backup-nav-tab-restore").click();
  await expect(page.getByTestId("profile-activation-panel")).toBeVisible();
  await expect(page.getByTestId("profile-activation-active")).toBeVisible();
});
