import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, type Page, type Locator, type APIRequestContext, type E2EBackend } from "./fixtures";
import { gotoApp } from "./helpers";

const title = "Inspect the project";
async function board(page: Page, request: APIRequestContext, b: E2EBackend, pinned: boolean, ru: boolean, assignee?: string) {
  const workdir = await mkdtemp(join(tmpdir(), "board-navigation-"));
  const headers = { authorization: "Bearer " + b.apiToken };
  for (const [route, data] of [
    ["/projects", { path: workdir, name: "Navigation" }],
    ["/tasks", { title, workdir, prompt: "Fixture", taskType: "bug", agent: "claude-code", model: "opus", mode: "auto", isolation: "none", column: "backlog" }],
  ] as const) {
    const res = await request.post(b.apiBase + route, { headers, data });
    expect(res.ok(), await res.text()).toBeTruthy();
    if (route === "/tasks" && assignee) {
      const employee = await request.post(b.apiBase + "/employees", {
        headers, data: { projectPath: workdir, name: assignee, jobTitle: "Developer" },
      });
      expect(employee.ok()).toBeTruthy();
      const assigned = await request.post(b.apiBase + "/task-assignments", {
        headers, data: { taskId: (await res.json()).id, employeeId: (await employee.json()).id },
      });
      expect(assigned.ok(), await assigned.text()).toBeTruthy();
    }
  }
  await gotoApp(page, b.bootBase, { newTaskPinned: pinned });
  await page.getByTestId("project-nav-item").first().click();
  await expect(page.getByTestId("task-card")).toHaveCount(1);
  if (ru) await page.keyboard.press("Alt+Shift+L");
  await expect(page.locator("html")).toHaveAttribute("lang", ru ? "ru" : "en");
  await page.evaluate(() => document.fonts.ready.then(() => true));
}

async function measure(target: Locator) {
  return target.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const center = document.elementFromPoint(x + width / 2, y + height / 2);
    const clip = el.parentElement!.getBoundingClientRect();
    return { x, y, width, height, hit: el.contains(center), parentHeight: clip.height };
  });
}

async function tabTo(page: Page, target: Locator, direction = "Tab") {
  for (let i = 0; i < 80; ++i) {
    if (await target.evaluate(el => document.activeElement === el)) break;
    await page.keyboard.press(direction);
  }
  await expect(target).toBeFocused();
  expect(await target.evaluate(el => el.matches(":focus-visible"))).toBe(true);
}

for (const language of ["en", "ru"]) {
  for (const width of [1366, 1024]) {
    test("task disclosure and Open by pointer and keyboard " + language + " " + width, async ({ page, request, freshBackend: b }, info) => {
      await page.setViewportSize({ width, height: width === 1366 ? 820 : 700 });
      const assignee = language === "ru" ? "Анна Смирнова" : "Alex Morgan";
      await board(page, request, b, false, language === "ru", assignee);
      const card = page.getByTestId("task-card");
      await expect(card.getByTestId("task-card-assignee")).toBeVisible();
      await expect(card.getByTestId("task-card-assignee")).toHaveText(assignee);
      await expect(card.getByTestId("task-card-avatar")).toHaveAttribute("title", assignee);
      await expect(card.getByTestId("task-card-urgency")).toBeVisible();
      const details = card.locator("summary").first();
      const action = card.getByTestId("task-card-primary");
      const panel = page.locator("aside[aria-label='" + title + "']:not([inert])");
      const shot = "card-" + language + "-" + width;
      await details.scrollIntoViewIfNeeded();
      const boxes = await Promise.all([measure(details), measure(action)]);
      console.log(shot, JSON.stringify(boxes));
      await page.screenshot({ path: info.outputPath(shot + ".png") });
      for (const box of boxes) {
        expect(box.hit).toBe(true);
        expect(box.width).toBeGreaterThanOrEqual(28);
        expect(box.height).toBeGreaterThanOrEqual(28);
      }
      await expect(action).toHaveAccessibleName(language === "ru" ? "Открыть" : "Open");
      await details.click();
      await expect(card.getByTestId("task-estimate")).toBeVisible();
      await expect(card.getByTestId("task-card-meta")).toContainText("opus");
      await expect(panel).toHaveCount(0);
      await card.getByTestId("task-card-meta").scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(shot + "-expanded.png") });
      await details.click();
      await tabTo(page, action, "Shift+Tab");
      await page.keyboard.press("Enter");
      await expect(panel).toBeVisible();
      await expect(panel).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await tabTo(page, details);
      await page.keyboard.press("Enter");
      await expect(card.getByTestId("task-estimate")).toBeVisible();
      await expect(panel).toHaveCount(0);
      await action.click();
      await expect(panel).toBeVisible();
      await expect(panel).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await card.getByTestId("task-card-date").click();
      await expect(panel).toBeVisible();
    });
  }

  for (const pinned of [true, false]) {
    test("Dashboard stays under the pointer " + language + (pinned ? " pinned" : " sheet"), async ({ page, request, freshBackend: b }, info) => {
      await board(page, request, b, pinned, language === "ru");
      await page.getByTestId("workspace-company").click();
      const dashboard = page.getByTestId("company-tab-dashboard");
      const activity = page.getByTestId("company-tab-activity");
      for (const width of [1280, 1278, 1282]) {
        await page.setViewportSize({ width, height: 720 });
        await page.emulateMedia({ reducedMotion: width === 1282 ? "reduce" : "no-preference" });
        await activity.click();
        await expect(page.getByTestId("activity-journal")).toBeVisible();
        const refresh = page.getByTestId("company-refresh");
        await expect(refresh).toBeHidden();
        await expect(refresh).toBeDisabled();
        await page.mouse.move(1, 1);
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const start = await measure(dashboard);
        const x = start.x + start.width / 2, y = start.y + start.height / 2;
        await page.mouse.move(x, y);
        await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        await dashboard.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
        const hover = await measure(dashboard);
        const shot = "team-" + language + "-" + width + "-" + pinned;
        console.log(shot, JSON.stringify({ start, hover }));
        await page.screenshot({ path: info.outputPath(shot + ".png") });
        await page.mouse.click(x, y);
        await expect(page.getByTestId("company-dashboard")).toBeVisible();
        expect(hover).toEqual(start);
        await expect(refresh).toBeVisible();
        await expect(refresh).toBeEnabled();
        expect(await measure(dashboard)).toEqual(start);
        await page.mouse.click(x, y);
        await expect(dashboard).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("company-dashboard")).toBeVisible();
        expect(await measure(dashboard)).toEqual(start);
        await activity.click();
        await page.keyboard.press("Home");
        await expect(dashboard).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("company-dashboard")).toBeVisible();
      }
    });
  }

  test("Plan and execution keeps navigation reachable " + language, async ({ page, request, freshBackend: b }, info) => {
    await board(page, request, b, true, language === "ru");
    await page.getByTestId("project-page-manager").click();
    const tab = (id: string) => page.getByTestId("manager-tab-" + id);
    for (const [width, height] of [[1280, 720], [1024, 700], [1200, 800], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      await tab("plan").click();
      await tab("autonomy").click();
      const shot = "manager-" + language + "-" + width;
      const boxes = await Promise.all(["chat", "inbox", "plan", "autonomy"].map(id => measure(tab(id))));
      console.log(shot, JSON.stringify(boxes));
      await page.screenshot({ path: info.outputPath(shot + ".png") });
      for (const box of boxes) {
        expect(box.hit).toBe(true);
        expect(box.parentHeight).toBeGreaterThanOrEqual(box.height);
        expect(box.height).toBeGreaterThanOrEqual(28);
      }
      const panel = page.locator("#manager-panel-autonomy");
      await panel.locator(":scope > div").last().scrollIntoViewIfNeeded();
      await expect(panel.locator(":scope > div").last()).toBeInViewport();
      await tab("chat").click();
      for (const id of ["chat", "inbox", "plan", "autonomy"]) {
        if (id !== "chat") {
          await tabTo(page, tab(id));
          await page.keyboard.press("Enter");
        }
        await expect(tab(id)).toHaveAttribute("aria-selected", "true");
        await expect(page.locator("#manager-panel-" + id)).toBeVisible();
      }
    }
  });
}

for (const os of ["en-US", "ru-RU"]) {
  test.describe("Task date on " + os, () => {
    test.use({ locale: os, timezoneId: "UTC" });
    test("the app locale controls a mounted card's month and day", async ({ page, request, freshBackend: b }, info) => {
      const { Database } = await import("bun:sqlite");
      const stamp = Date.UTC(2025, 11, 28, 12);
      const first = os === "ru-RU" ? "en" : "ru";
      const saved = await request.put(b.apiBase + "/preferences/locale", {
        headers: { authorization: "Bearer " + b.apiToken }, data: { value: "en" },
      });
      expect(saved.ok()).toBeTruthy();
      await board(page, request, b, false, false);
      const db = new Database(join(b.dataDir, "agetor.sqlite"));
      try { db.run("UPDATE tasks SET updated_at=? WHERE title=?", [stamp, title]); } finally { db.close(); }
      await page.reload();
      const card = page.getByTestId("task-card");
      await expect(card).toBeVisible();
      if (first === "ru") await page.keyboard.press("Alt+Shift+L");
      await expect(page.locator("#splash")).toHaveCount(0);
      const mounted = await card.elementHandle();
      expect(await page.evaluate(() => navigator.language)).toBe(os);
      for (const lang of [first, first === "en" ? "ru" : "en"]) {
        await expect(page.locator("html")).toHaveAttribute("lang", lang);
        const expected = await page.evaluate(({ lang, stamp }) => new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : "en-US",
          { timeZone: "UTC", month: "short", day: "numeric" }).format(stamp), { lang, stamp });
        await expect(card.getByText(expected, { exact: true })).toBeVisible();
        expect(await mounted!.evaluate(el => el.isConnected)).toBe(true);
        await page.screenshot({ path: info.outputPath("date-" + os + "-" + lang + ".png") });
        if (lang === first) await page.keyboard.press("Alt+Shift+L");
      }
    });
  });
}
