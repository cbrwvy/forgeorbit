import { rmSync } from "node:fs";
import path from "node:path";
import { test, expect, type Locator, type Page } from "./fixtures";
import { gotoApp, putPreference } from "./helpers";
import { writeDeepSeekFixture } from "./deepseek-fixture";

/**
 * FO-PROVIDERS-SIMPLIFY01 replaced the per-diagnostic cards in Settings with
 * one card per service (`provider-card-<serviceId>`) plus a collapsed
 * "System diagnostics" runtime matrix. The old `provider-diagnostic-cursor` /
 * `deepseek-installation` test ids are retired with that surface, so this spec
 * asserts the same facts on the current one: DSH is *detected* but never an
 * authorized resource (no switch, no autonomous capability), and the runtime
 * matrix states Cursor's sandbox is Incompatible / Blocked and DSH containment
 * is incomplete. The API assertions below are unchanged.
 */

/** Settings is a modal opened from the always-present `open-settings` control;
 *  the test id keeps this locale-independent (the worker backend's `locale`
 *  preference is shared with every other spec in this worker). */
async function openSettings(page: Page): Promise<Locator> {
  await page.getByTestId("open-settings").click();
  const dialog = page.getByRole("dialog").filter({ has: page.locator("#settings-dialog-title") });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openProviders(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByTestId("settings-nav-providers").click();
  await expect(dialog.getByTestId("providers-section")).toBeVisible();
}

/** The runtime matrix is a native `<details>` under the service list. */
async function openSystemDiagnostics(dialog: Locator): Promise<Locator> {
  const details = dialog.getByTestId("providers-system-diagnostics");
  await expect(details).toBeVisible();
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await details.locator("summary").first().click();
  }
  return dialog.getByTestId("provider-runtime-matrix");
}

test("installed DSH is visible with an honest execution blocker in EN/RU; never becomes a resource", async ({ page, backend, request }) => {
  const app = writeDeepSeekFixture(backend.dataDir);
  const headers = { authorization: `Bearer ${backend.apiToken}` };
  const payload = async () => (await page.request.get(`${backend.apiBase}/harnesses`, { headers })).json();
  const first = await payload();
  expect(first.installations[0]).toMatchObject({ status: "execution-unsupported", version: "0.2.1-rc.5", models: [], executionSupported: false });
  expect(first.installations[0].executionPolicy).toMatchObject({status: "blocked", protocol: "headless-jsonl", blockers: ["filesystem-read-scope", "filesystem-write-scope", "hard-link-alias", "inherited-file-descriptor", "setsid-descendant", "component-boot"]});
  expect(first.providerDiagnostics.find((item: { id: string }) => item.id === "cursor")).toMatchObject({ executable: false, runtimeCompatible: false, realInferenceVerified: false, sandboxCompatibility: "incompatible" });
  expect(first.providerDiagnostics.find((item: { id: string }) => item.id === "deepseek-dsh")).toMatchObject({ executable: false, authentication: "unknown", quota: "unknown" });
  expect(first.harnesses.some((h: { id: string }) => h.id === "deepseek-dsh")).toBe(false);

  // Pin the store's locale: the worker-shared backend may have been left in
  // Russian by an earlier spec, which would change every English string here.
  await putPreference(request, backend, "locale", "en");
  await gotoApp(page, backend.bootBase);
  const dialog = await openSettings(page);
  await openProviders(page, dialog);

  // The DSH installation is detected as a service card — not an account.
  const card = page.getByTestId("provider-card-deepseek");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("provider-card-status-deepseek")).toContainText("Detected");
  // No switch: it is never enabled as an authorized resource. (The unified
  // card does offer a manual "Connect" for the detected CLI — a custom-CLI
  // registration, manual-only by capability — but merely displaying the card
  // registers nothing, asserted against the API below.)
  expect(await card.getByRole("switch").count()).toBe(0);
  await expect(card.getByTestId("provider-card-switch-deepseek")).toHaveCount(0);
  // No autonomous Developer/Reviewer capability chip.
  await expect(card.getByText("Autonomous", { exact: true })).toHaveCount(0);

  // Expanded card: the honest containment blocker and the detected version.
  await card.getByTestId("provider-card-toggle-deepseek").click();
  await expect(card).toContainText("Isolated autonomous Developer/Reviewer runs stay blocked until kernel containment is verified.");
  await expect(card.getByTestId("provider-diagnostics-deepseek")).toContainText("0.2.1-rc.5");
  await expect(card).not.toContainText("Verified ready");

  // System diagnostics: Cursor is Blocked/Incompatible with an ambient login,
  // and DSH containment is incomplete. Neither is presented as Connected.
  const matrix = await openSystemDiagnostics(dialog);
  const cursor = matrix.getByTestId("provider-runtime-cursor");
  await expect(cursor).toBeVisible();
  await expect(cursor).toContainText("Blocked");
  await expect(cursor).toContainText("Incompatible");
  await expect(cursor).toContainText("Ambient login only. A different account is not substituted.");
  await expect(cursor).toContainText("Cursor's nested sandbox cannot start under the Seatbelt.");
  await expect(cursor).not.toContainText("Verified ready");
  const dsh = matrix.getByTestId("provider-runtime-deepseek-dsh");
  await expect(dsh).toContainText("Blocked");
  await expect(dsh).toContainText("DSH containment is incomplete. No DSH process is started.");
  await expect(dsh).toContainText("No account adapter.");
  await expect(dsh).not.toContainText("Verified ready");

  // Russian: same blocker and the same never-a-resource state.
  await page.keyboard.press("Alt+Shift+l");
  await expect(card.getByTestId("provider-card-status-deepseek")).toContainText("Обнаружен");
  await expect(card).toContainText("Изолированный автономный режим Developer/Reviewer ограничен до подтверждения изоляции ядра.");
  await expect(cursor).toContainText("Заблокировано");
  await expect(cursor).toContainText("Несовместимо");
  await expect(cursor).toContainText("Вложенная песочница Cursor не запускается под Seatbelt.");
  await expect(dsh).toContainText("Изоляция DSH неполная. Процесс DSH не запускается.");
  await expect(dsh).toContainText("Адаптера аккаунта нет.");
  await page.screenshot({ path: test.info().outputPath("deepseek-ru.png") });
  await page.keyboard.press("Alt+Shift+l");
  await expect(card.getByTestId("provider-card-status-deepseek")).toContainText("Detected");

  // Reload exercises backend rediscovery and UI persistence without creating registry rows.
  await page.reload();
  const reloaded = await openSettings(page);
  await openProviders(page, reloaded);
  const reloadedCard = page.getByTestId("provider-card-deepseek");
  await expect(reloadedCard.getByTestId("provider-card-status-deepseek")).toContainText("Detected");
  await reloadedCard.getByTestId("provider-card-toggle-deepseek").click();
  await expect(reloadedCard).toContainText("Isolated autonomous Developer/Reviewer runs stay blocked until kernel containment is verified.");
  expect((await payload()).harnesses).toEqual(first.harnesses);
  const invalid = await page.request.post(`${backend.apiBase}/harnesses`, { headers, data: { id: "deepseek-dsh", kind: "deepseek", label: "DeepSeek" } });
  expect(invalid.status()).toBe(400);
  for (const kind of ["claude-code", "codex", "fx"]) {
    const alias = await page.request.post(`${backend.apiBase}/harnesses`, { headers, data: { id: "deepseek-dsh", kind, label: "DeepSeek" } });
    expect(alias.status()).toBe(400);
    expect(await alias.text()).toContain("cannot alias another harness");
  }
  // Removing the task-owned fixture updates the existing metadata endpoint.
  rmSync(app, { recursive: true });
  expect((await payload()).installations[0].status).toBe("missing");
});
