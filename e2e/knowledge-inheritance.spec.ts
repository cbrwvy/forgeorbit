import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect, type APIRequestContext, type E2EBackend } from "./fixtures";
import { gotoApp } from "./helpers";

function auth(backend: E2EBackend): { authorization: string } {
  return { authorization: `Bearer ${backend.apiToken}` };
}

async function registerProject(request: APIRequestContext, backend: E2EBackend, name: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `fo011e-${name.replace(/\W+/g, "-")}-`));
  await mkdir(path.join(dir, "docs"), { recursive: true });
  await writeFile(path.join(dir, "docs/IDEA.md"), "# Idea\n");
  const res = await request.post(`${backend.apiBase}/projects`, { headers: auth(backend), data: { path: dir, name } });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()).path as string;
}

test("FO-011E project settings preview effective knowledge context", async ({ page, request, backend: b }) => {
  const projectPath = await registerProject(request, b, "Inherit");
  await gotoApp(page, b.bootBase);
  await page.locator(`[data-testid="project-nav-item"][data-path="${projectPath}"]`).click();
  await page.getByTestId("project-more").click(); await page.getByTestId("project-page-settings").click();
  await expect(page.getByTestId("project-knowledge-inheritance")).toBeVisible();
  await page.getByTestId("project-knowledge-effective-preview").click();
  await expect(page.getByTestId("project-knowledge-effective-list")).toBeVisible();
});

test("the project knowledge boundary follows the UI language", async ({ page, request, freshBackend: backend }) => {
  const projectPath = await registerProject(request, backend, "Boundary");
  await gotoApp(page, backend.bootBase);
  await page.locator(`[data-testid="project-nav-item"][data-path="${projectPath}"]`).click();
  await page.getByTestId("project-more").click();
  await page.getByTestId("project-page-knowledge").click();
  const note = page.getByTestId("knowledge-scope");
  await expect(note).toContainText("This page does not send notes to a model.");
  await page.keyboard.press("Alt+Shift+L");
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  await expect(note).toContainText("Эта страница не отправляет заметки модели");
  await expect(note).not.toContainText("A project manager may later receive");
  await expect(page.getByRole("region", { name: /Уведомления/ })).toBeAttached();
});
