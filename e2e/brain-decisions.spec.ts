import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "./fixtures";
import { gotoApp } from "./helpers";

test.use({
  viewport: { width: 1366, height: 820 },
  backendEnv: { FORGEORBIT_EMBEDDING_MODEL_ROOT: "missing-brain-test-model" },
});

for (const locale of ["en", "ru"] as const) {
  test("Brain preserves edits and reports unavailable semantic search " + locale, async ({ page, request, freshBackend: backend }, info) => {
    const call = async (method: string, route: string, data?: unknown) => {
      const res = await request.fetch(backend.apiBase + route, {
        method, headers: { authorization: "Bearer " + backend.apiToken }, data,
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      return res.status() === 204 ? null : res.json();
    };
    const shot = (state: string) => page.screenshot({ path: info.outputPath("brain-" + locale + "-" + state + ".png") });
    const workdir = join(backend.dataDir, "memory-fixture");
    await mkdir(workdir);
    await call("PUT", "/preferences/locale", { value: locale });
    await call("POST", "/projects", { path: workdir, name: "Memory QA" });
    const task = await call("POST", "/tasks", {
      title: "Raise the SQLite busy timeout for the job queue",
      prompt: "Describe the lock timeout handling in the storage layer.",
      workdir, agent: "codex", isolation: "none", column: "review",
    });
    await call("PATCH", "/tasks/" + task.id, { column: "done" });
    const scope = "?scopeKind=project&projectPath=" + encodeURIComponent(workdir);
    await expect.poll(async () => (await call("GET", "/brain/candidates" + scope)).candidates.length).toBe(1);
    const candidate = (await call("GET", "/brain/candidates" + scope)).candidates[0];
    await gotoApp(page, backend.bootBase, { newTaskPinned: false });
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await page.getByTestId("project-nav-item").first().click();
    await page.getByTestId("project-more").click();
    await page.getByTestId("project-page-brain").click();
    await page.getByTestId("brain-tab-candidates").click();
    await page.getByTestId("brain-candidate").click();
    const title = locale === "en" ? "Reviewed queue timeout" : "Проверенное время ожидания";
    const text = locale === "en" ? "Keep the queue timeout at two seconds." : "Для очереди оставьте ожидание в две секунды.";
    const approvalPath = "/brain/candidates/" + candidate.id + "/approve";
    let postings = 0;
    page.on("request", req => { if (req.method() === "POST" && req.url().endsWith(approvalPath)) postings++; });
    await page.getByTestId("brain-title").fill(title);
    await page.getByTestId("brain-kind").selectOption("decision");
    await page.getByTestId("brain-content").fill(" ");
    await page.getByTestId("brain-approve").click();
    await expect(page.getByTestId("brain-form-error")).toContainText(locale === "en" ? "Your draft" : "Черновик");
    await expect(page.getByTestId("brain-title")).toHaveValue(title);
    await expect(page.getByTestId("brain-content")).toHaveValue(" ");
    await expect(page.getByTestId("brain-kind")).toHaveValue("decision");
    expect(postings).toBe(0);
    expect((await call("GET", "/brain/memories" + scope)).memories).toHaveLength(0);
    await page.getByTestId("brain-approve").scrollIntoViewIfNeeded();
    await shot("draft");

    await page.getByTestId("brain-content").fill(text);
    await page.getByTestId("brain-approve").click();
    await expect(page.getByTestId("brain-save")).toBeVisible();
    expect(postings).toBe(1);
    const reviewed = await call("GET", "/brain/candidates/" + candidate.id);
    expect(reviewed).toMatchObject({ title, kind: "decision", content: text, status: "approved", decisionReason: null });
    expect(await call("GET", "/brain/memories/" + reviewed.memoryId)).toMatchObject({ title, content: text, revision: 1 });
    await page.getByTestId("brain-tab-memories").click();
    await expect(page.getByTestId("brain-memory")).toContainText(title);
    const mode = page.getByTestId("brain-search-mode");
    await mode.selectOption("semantic");
    await page.getByTestId("brain-search").fill(title);
    await page.getByTestId("brain-search").press("Enter");
    await expect(page.getByTestId("brain-search-unavailable")).toContainText(locale === "en" ? "Semantic search is unavailable" : "Семантический поиск недоступен");
    await expect(page.getByTestId("brain-empty")).toHaveCount(0);
    await expect(page.getByTestId("brain-search-served-mode")).toHaveCount(0);
    await expect(page.getByTestId("brain-memory")).toHaveCount(0);
    await shot("semantic");
    await mode.selectOption("hybrid");
    await expect(page.getByTestId("brain-search-served-mode")).toContainText(locale === "en" ? "ran as lexical" : "выполнен лексически");
    await expect(page.getByTestId("brain-memory")).toContainText(title);
    await shot("hybrid");
    await mode.selectOption("lexical");
    await expect(page.getByTestId("brain-search-served-mode")).toHaveCount(0);
    await expect(page.getByTestId("brain-memory")).toContainText(title);
    await shot("lexical");
  });
}
