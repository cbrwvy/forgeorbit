import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ActivityJournalCore } from "../src/bun/activity-journal-core";
import { test, expect, type APIRequestContext, type E2EBackend } from "./fixtures";
import { gotoApp } from "./helpers";

function api(request: APIRequestContext, backend: E2EBackend) {
  return async (method: string, route: string, data?: unknown) => {
    const response = await request.fetch(backend.apiBase + route, {
      method, headers: { authorization: "Bearer " + backend.apiToken }, data,
    });
    expect(response.ok(), method + " " + route + " " + response.status()).toBe(true);
    return response.status() === 204 ? null : response.json();
  };
}

test.use({ viewport: { width: 1366, height: 820 } });

for (const locale of ["en", "ru"] as const) {
  const en = locale === "en";

  test("020/021/022 verified import, project repair and refusal after tampering " + locale, async ({ page, request, freshBackend: b }, info) => {
    const { createSyntheticProfile, ensureDir } = await import("../src/bun/fixtures/profile-activation-test-util");
    const { createBackupSnapshot } = await import("../src/bun/backup-manager");
    const id = (name: string) => page.getByTestId(name);
    const shot = (name: string) => page.screenshot({ path: info.outputPath("recovery-" + locale + "-" + name + ".png") });
    const temp = realpathSync(tmpdir());
    expect(dirname(realpathSync(b.dataDir))).toBe(temp);
    const managed = join(temp, "managed-profiles");
    if (existsSync(managed)) expect(realpathSync(managed)).toBe(managed);
    const name = "e2e-recovery-" + randomUUID();
    const destination = join(managed, name);
    expect(existsSync(destination)).toBe(false);
    const root = await mkdtemp(join(temp, "fo-recovery-"));
    try {
      const original = ensureDir(join(root, "previous"));
      const replacement = join(root, "replacement");
      const marker = "synthetic-only-" + randomUUID();
      const profile = createSyntheticProfile(join(root, "profile"), {
        seed(db) {
          db.run("INSERT INTO projects (path,name,added_at) VALUES (?, 'Orchard', 1)", [original]);
          db.run("UPDATE tasks SET workdir=?", [original]);
          db.run("INSERT INTO owner_trust_profile VALUES (1,'synthetic','test',0)");
          db.run("INSERT INTO harnesses (id,kind,label,env_json,created_at,updated_at) VALUES ('demo','claude-code','Demo',?,1,1)",
            [JSON.stringify({ LANG: "C", EXTRA: marker })]);
          new ActivityJournalCore(db, { notify: false }).record({
            eventType: "task.assignment.approved", actorType: "owner", actorId: "owner", projectPath: original,
            targetType: "task", taskId: "task-synthetic", targetId: "task-synthetic", idempotencyKey: "approved",
          });
        },
      });
      const source = new Database(profile.dbPath);
      const snapshot = await createBackupSnapshot({
        db: source, dataDir: profile.dataDir, destinationDir: ensureDir(join(root, "exports")),
      }).finally(() => source.close());
      expect(readFileSync(join(snapshot.path, "database.sqlite")).includes(marker)).toBe(false);
      await rename(original, replacement);
      await api(request, b)("PUT", "/preferences/locale", { value: locale });
      await gotoApp(page, b.bootBase, { newTaskPinned: false });
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await id("open-settings").click();
      await id("settings-nav-advanced").click();
      await id("backup-nav-tab-create").click();
      const coverage = id("backup-tab-create").getByText(en ? /New snapshots exclude/ : /Новые снимки исключают/);
      await expect(coverage).toContainText(en ? "prompt suggestion" : "подсказок");
      await coverage.scrollIntoViewIfNeeded();
      await shot("exclusions");
      await id("backup-nav-tab-restore").click();
      const selected = page.waitForResponse(r => r.url().endsWith("/backup/snapshots/select") && r.request().method() === "POST");
      await id("backup-snapshot-path-input").fill(snapshot.path);
      expect((await selected).ok()).toBe(true);
      await id("backup-verify-snapshot-button").click();
      const preview = id("backup-preview-security-status");
      await expect(preview).toContainText(en ? "filters provider environment" : "фильтрует переменные окружения", { timeout: 10_000 });
      await expect(id("backup-recovery-preview")).toContainText(en ? "Older snapshots" : "В старых снимках");
      await expect(id("backup-recovery-preview")).toContainText(en ? "before activation" : "до активации");
      await preview.scrollIntoViewIfNeeded();
      await shot("preview");
      await id("backup-destination-name").fill(name);
      await id("backup-restore-button").click();
      await page.getByRole("dialog", { name: en ? "Restore this snapshot?" : "Восстановить этот снимок?" })
        .getByRole("button", { name: en ? "Import Profile" : "Импорт профиля" }).click();
      await expect(id("profile-activation-inspect-failed")).toContainText("REQUIRES_EXTERNAL_RECOVERY", { timeout: 10_000 });
      await expect(id("profile-activation-prepare")).toBeDisabled();
      await id("candidate-relink-btn-orchard").click();
      await id("candidate-relink-input").fill(replacement);
      await expect(page.locator('[role="dialog"][aria-labelledby="candidate-relink-dialog-title"]')).toHaveCSS("opacity", "1");
      await shot("relink");
      await id("candidate-relink-submit").click();
      await expect(id("candidate-readiness-badge")).toHaveText(en ? "Ready for activation" : "Готов к активации");
      await expect(id("profile-activation-candidate")).not.toContainText(en ? "Requires external recovery" : "Требуется внешнее восстановление");
      await expect(id("candidate-relink-outcome")).toContainText(en ? "Brain memories moved: 0" : "Перенесено записей Brain: 0");
      await expect(id("candidate-relink-outcome")).not.toContainText("{");
      await expect(id("profile-activation-prepare")).toBeEnabled();
      await id("profile-activation-prepare").scrollIntoViewIfNeeded();
      await shot("ready");
      const candidate = await id("profile-activation-candidate-path").getAttribute("title");
      expect(realpathSync(candidate!)).toBe(destination);
      const file = join(destination, "agetor.sqlite");
      const copy = new Database(file, { readonly: true });
      try {
        expect(copy.query("SELECT sealed FROM owner_trust_profile").get()).toEqual({ sealed: 1 });
        expect(copy.query("SELECT workdir FROM tasks").get()).toEqual({ workdir: replacement });
        expect(copy.query("SELECT project_path FROM activity_events").get()).toEqual({ project_path: original });
      } finally { copy.close(); }
      const bytes = readFileSync(file);
      expect(bytes.includes(marker)).toBe(false);
      bytes[60] = bytes[60]! ^ 1;
      writeFileSync(file, bytes);
      await id("profile-activation-candidate").getByRole("button", { name: en ? "Inspect readiness" : "Проверить готовность" }).click();
      const failure = id("profile-activation-inspect-failed");
      await expect(failure).toContainText("RECOVERY_REPORT_HASH_MISMATCH");
      await expect(failure).toContainText(en ? "under a new name" : "под новым именем");
      await expect(id("candidate-readiness-badge")).toHaveText(en ? "Not ready" : "Не готово");
      await expect(id("profile-activation-prepare")).toBeDisabled();
      await failure.scrollIntoViewIfNeeded();
      await shot("reimport");
    } finally {
      await rm(root, { recursive: true, force: true });
      if (existsSync(destination) && realpathSync(destination) === destination) {
        await rm(destination, { recursive: true });
      }
    }
  });

  test("022/023/024 live project relink refreshes the board and isolates reused paths " + locale, async ({ page, request, freshBackend: b }, info) => {
    const call = api(request, b);
    const id = (name: string) => page.getByTestId(name);
    const project = (folder: string) => page.locator('[data-testid="project-nav-item"][data-path="' + folder + '"]');
    const shot = (name: string) => page.screenshot({ path: info.outputPath("project-" + locale + "-" + name + ".png") });
    const root = await mkdtemp(join(realpathSync(tmpdir()), "fo-moved-"));
    try {
      const before = join(root, "A");
      const after = join(root, "B");
      await mkdir(join(before, "src"), { recursive: true });
      await call("PUT", "/preferences/locale", { value: locale });
      await call("POST", "/projects", { path: before, name: "Orchard" });
      const title = "Nested orchard task";
      const task = await call("POST", "/tasks", {
        title, prompt: title, agent: "claude-code", column: "backlog", isolation: "none", workdir: join(before, "src"),
      });
      await call("POST", "/knowledge/documents", {
        ownerKind: "project", ownerId: before, title: "Orchard handover", content: "Only for Orchard",
      });
      expect(b.dataDir).toContain("agetor-e2e-");
      const db = new Database(join(b.dataDir, "agetor.sqlite"));
      try {
        new ActivityJournalCore(db, { notify: false }).record({
          eventType: "execution.reviewed", actorType: "owner", actorId: "owner", projectPath: before,
          targetType: "task", targetId: task.id, taskId: task.id, payload: { taskTitle: title }, idempotencyKey: "orchard",
        });
      } finally { db.close(); }
      expect((await call("GET", "/tasks/" + task.id)).ownerProjectPath).toBe(before);
      await rename(before, after);
      await gotoApp(page, b.bootBase, { newTaskPinned: false });
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await project(before).click();
      await expect(id("project-missing-folder-message")).toContainText("/A");
      await expect(id("project-missing-folder-message")).toHaveAttribute("title", before);
      await shot("missing");
      await id("relink-project-folder").click();
      await id("relink-folder-input").fill(after);
      await expect(page.locator('[role="dialog"][aria-labelledby="relink-dialog-title"]')).toHaveCSS("opacity", "1");
      await shot("move");
      await id("confirm-relink-project").click();
      await expect(project(after)).toBeVisible();
      await expect(project(before)).toHaveCount(0);
      await expect(id("project-header-name")).toHaveText("Orchard");
      await expect(page.getByRole("button", { name: title })).toBeVisible();
      expect(await call("GET", "/tasks/" + task.id)).toMatchObject({ ownerProjectPath: after, workdir: join(after, "src") });
      await shot("board");

      await mkdir(before);
      await call("POST", "/projects", { path: before, name: "Unrelated" });
      await page.reload();
      await project(before).click();
      await expect(id("project-header-name")).toHaveText("Unrelated");
      await id("project-page-overview").click();
      await expect(id("project-stat-total").locator("dd")).toHaveText("0");
      await id("project-more").click();
      await id("project-page-knowledge").click();
      await expect(id("knowledge-empty")).toBeVisible();
      await expect(id("knowledge-item")).toHaveCount(0);
      await project(after).click();
      await expect(id("project-header-name")).toHaveText("Orchard");
      await expect(page.getByRole("button", { name: title })).toBeVisible();
      await id("project-more").click();
      await id("project-page-knowledge").click();
      await expect(id("knowledge-item")).toContainText("Orchard handover");
      await shot("notes");
      await id("project-page-overview").click();
      await id("project-open-activity").click();
      await expect(id("activity-project-scope")).toContainText(after);
      const row = id("activity-event").filter({ hasText: title });
      await expect(row).toContainText("Orchard");
      await expect(row).not.toContainText("Unrelated");
      await row.scrollIntoViewIfNeeded();
      await shot("journal");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
