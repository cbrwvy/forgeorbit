import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect, type APIRequestContext, type E2EBackend, type Locator, type Page } from "./fixtures";
import { gotoBoard } from "./helpers";

/**
 * E2E coverage for the task context menu (docs/plans/task-context-menu.md
 * §5 TT3) — right-click on a kanban card opening our own portaled HTML menu
 * (`src/mainview/components/ui/context-menu.tsx`, wired in `App.tsx`'s
 * `taskMenu` state + `buildTaskContextMenu`,
 * `src/mainview/lib/task-context-menu.ts`) — and the native-context-menu
 * suppression policy (`keepsNativeContextMenu` /
 * `NATIVE_CONTEXT_MENU_SELECTOR` in `src/mainview/lib/context-menu.ts`, D2
 * (b) in the plan). Drives Chromium against the real webview + real Bun
 * API/orchestrator (a per-worker instance from `e2e/fixtures.ts`'s `backend`
 * fixture), same idiom as `e2e/unread-indicator.spec.ts` and
 * `e2e/todo-progress.spec.ts`.
 *
 * `test.describe.configure({ mode: "parallel" })`: each test uses its own
 * test-scoped `freshBackend` with a private SQLite database. Case (e) creates
 * its own plain backlog task directly to assert that a task without assistant
 * messages shows neither read entry, eliminating the cross-test dependency on case (a).
 */
const FAKE_CLAUDE_TODOS_PROMPT_MARKER = "__agetor_fake_claude_todos__";

test.describe.configure({ mode: "parallel" });

interface TaskRow {
  id: string;
  title: string;
  branch: string | null;
}

/** Create a task via the API (mirrors `e2e/unread-indicator.spec.ts`'s
 *  `createAndStartFakeTodoTask`, minus the auto-start). Defaults to
 *  `isolation: "none"` — only case (f) needs a real worktree/branch. */
async function createTask(
  request: APIRequestContext,
  backend: E2EBackend,
  data: { title: string; prompt: string; workdir?: string; isolation?: "none" | "worktree"; column?: "backlog" | "inbox" | "ready" },
): Promise<TaskRow> {
  const auth = { authorization: `Bearer ${backend.apiToken}` };
  const res = await request.post(`${backend.apiBase}/tasks`, {
    headers: auth,
    data: { ...data, workdir: data.workdir ?? backend.dataDir, isolation: data.isolation ?? "none", column: data.column ?? "backlog" },
  });
  expect(res.ok(), `POST /tasks -> ${res.status()}: ${await res.text()}`).toBeTruthy();
  return (await res.json()) as TaskRow;
}

async function startTask(request: APIRequestContext, backend: E2EBackend, taskId: string): Promise<void> {
  const res = await request.post(`${backend.apiBase}/tasks/${taskId}/start`, {
    headers: { authorization: `Bearer ${backend.apiToken}` },
  });
  expect(res.ok(), `POST /tasks/${taskId}/start -> ${res.status()}: ${await res.text()}`).toBeTruthy();
}

async function deleteTask(request: APIRequestContext, backend: E2EBackend, taskId: string): Promise<void> {
  await request
    .delete(`${backend.apiBase}/tasks/${taskId}`, { headers: { authorization: `Bearer ${backend.apiToken}` } })
    .catch(() => { /* best-effort cleanup */ });
}

/** Create a task whose prompt embeds the fake driver's todos-scenario marker
 *  and start it — the only canned scenario that emits a genuine top-level
 *  `assistant` chunk, which is what bumps the unread watermark. Identical to
 *  `e2e/unread-indicator.spec.ts`'s helper of the same name. */
async function createAndStartFakeTodoTask(
  request: APIRequestContext,
  backend: E2EBackend,
  title: string,
): Promise<TaskRow> {
  const auth = { authorization: `Bearer ${backend.apiToken}` };
  const prompt = `${FAKE_CLAUDE_TODOS_PROMPT_MARKER} ${title}`;
  const createRes = await request.post(`${backend.apiBase}/tasks`, {
    headers: auth,
    data: { title, prompt, isolation: "none", workdir: backend.dataDir, column: "ready" },
  });
  expect(createRes.ok(), `POST /tasks -> ${createRes.status()}: ${await createRes.text()}`).toBeTruthy();
  const task = (await createRes.json()) as TaskRow;

  const startRes = await request.post(`${backend.apiBase}/tasks/${task.id}/start`, { headers: auth });
  expect(
    startRes.ok(),
    `POST /tasks/${task.id}/start -> ${startRes.status()}: ${await startRes.text()}`,
  ).toBeTruthy();

  return task;
}

/** Polls `GET /tasks/:id` until `unread` matches `expected` — same idiom as
 *  `e2e/unread-indicator.spec.ts`'s helper of the same name. */
async function waitForUnread(
  request: APIRequestContext,
  backend: E2EBackend,
  taskId: string,
  expected: boolean,
): Promise<void> {
  await expect(async () => {
    const res = await request.get(`${backend.apiBase}/tasks/${taskId}`, {
      headers: { authorization: `Bearer ${backend.apiToken}` },
    });
    expect(res.ok()).toBeTruthy();
    const task = (await res.json()) as { unread: boolean };
    expect(task.unread).toBe(expected);
  }).toPass({ timeout: 10_000 });
}

/** Polls `GET /tasks/:id` until `branch` is materialized — `startTask`
 *  creates the worktree/branch synchronously before the fake driver "runs",
 *  so this should resolve immediately, but polling avoids any race against
 *  the HTTP response landing before the DB write is visible to a fresh
 *  request. */
async function waitForBranch(request: APIRequestContext, backend: E2EBackend, taskId: string): Promise<string> {
  let branch: string | null = null;
  await expect(async () => {
    const res = await request.get(`${backend.apiBase}/tasks/${taskId}`, {
      headers: { authorization: `Bearer ${backend.apiToken}` },
    });
    expect(res.ok()).toBeTruthy();
    const task = (await res.json()) as { branch: string | null };
    expect(task.branch).not.toBeNull();
    branch = task.branch;
  }).toPass({ timeout: 15_000 });
  return branch!;
}

/** The run panel's slide-over `<aside>` — see `e2e/quote.spec.ts`'s
 *  identical helper for why `.last()` is the right pick (`NewTaskForm`'s
 *  sidebar is also an `<aside>`, mounted first in `App.tsx`'s JSX). */
function runPanel(page: Page): Locator {
  return page.locator("aside").last();
}
/** FO-UX02-D: the run panel opens on the Manager summary; reveal the
 *  technical details before asserting on the transcript composer. */
async function revealPanelDetails(panel: Locator): Promise<void> {
  if (!(await panel.getByTestId("send-textarea").isVisible().catch(() => false))) {
    const details = panel.getByTestId("manager-task-details");
    if (await details.isVisible().catch(() => false)) await details.click();
  }
  await expect(panel.getByTestId("send-textarea")).toBeVisible();
}


/** The New Task sidebar's prompt composer — the one surface case (h) needs
 *  to prove keeps the native context menu (it's editable text). */
function promptTextarea(page: Page): Locator {
  return page.getByTestId("new-task-panel").locator("textarea").first();
}

/** Scopes a locator to the board `TaskCard` for the given exact title —
 *  `TaskCard.tsx`'s root `<Card>` carries `cursor-grab` (drag handle
 *  styling, unique to board cards), so this can't accidentally match
 *  anything inside the run panel or the menu. Mirrors
 *  `e2e/unread-indicator.spec.ts`'s helper of the same name. */
function taskCard(page: Page, title: string): Locator {
  return page.locator('[data-testid="task-card"]').filter({ has: page.getByText(title, { exact: true }) });
}

function unreadDot(page: Page, title: string): Locator {
  return taskCard(page, title).locator('[aria-label="New messages"]');
}

/** The task context menu panel — `App.tsx` renders exactly one
 *  `<ContextMenu testId="task-context-menu" …>` for the whole board, so
 *  this locator is unambiguous regardless of which card opened it. */
function menu(page: Page): Locator {
  return page.locator('[data-testid="task-context-menu"]');
}

function menuItem(page: Page, action: string): Locator {
  return page.locator(`[data-testid="task-context-menu-${action}"]`);
}

/**
 * Bring a card fully into view and let `.kanban-scroll`'s horizontal scroll
 * settle before it gets right-clicked, so the click lands on a card that is
 * not moving (cards in the Review/Done columns start beyond the fixed 1280px
 * test viewport). This used to be load-bearing against the menu's old
 * close-on-any-`scroll` listener — Playwright's pre-click auto-scroll left
 * `scroll` events trailing the click by tens of ms, dismissing the menu it
 * had just opened. The menu now dismisses on user `wheel` only, so this is
 * purely about deterministic click coordinates.
 */
async function scrollCardIntoView(page: Page, title: string): Promise<void> {
  const card = taskCard(page, title);
  await card.evaluate((el) => el.scrollIntoView({ block: "nearest", inline: "center" }));
  await page.evaluate(async () => {
    const el = document.querySelector(".kanban-scroll");
    if (!el) return;
    let last = el.scrollLeft;
    let stable = 0;
    while (stable < 5) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (el.scrollLeft === last) {
        stable++;
      } else {
        stable = 0;
        last = el.scrollLeft;
      }
    }
  });
}

/** Right-clicks a card by its exact title (after settling any horizontal
 *  board scroll — see `scrollCardIntoView`). `.first()` resolves the
 *  `CardTitle` (renders before the card's own prompt-preview paragraph in
 *  DOM order) over any later text match — same idiom as
 *  `e2e/quote.spec.ts`'s `openTask`, just with `button: "right"`. */
async function rightClickCard(page: Page, title: string): Promise<void> {
  await scrollCardIntoView(page, title);
  await page.getByText(title, { exact: true }).first().click({ button: "right" });
}

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
}

/** One throwaway git repo with a single empty commit — enough for
 *  `isolation: "worktree"` task creation to pin a `baseRef` (needs a
 *  resolvable `HEAD`) and for `POST /tasks/:id/start` to materialize a real
 *  worktree + branch. `--allow-empty` skips writing any tracked file since
 *  case (f) only needs a branch name, not real diff content. Mirrors
 *  `e2e/pr-merged-state.spec.ts`'s `initRepo` (`commit.gpgsign false` avoids
 *  hanging on a machine with commit signing configured). */
async function initGitRepo(parentDir: string = tmpdir()): Promise<string> {
  const dir = await mkdtemp(path.join(parentDir, "agetor-e2e-ctxmenu-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "e2e@example.com"]);
  git(dir, ["config", "user.name", "e2e"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "init"]);
  return dir;
}

test.describe("task context menu", () => {
  test("opens with the expected menu entries for a backlog task, focuses the first item", async ({
    page,
    request,
    freshBackend: backend,
  }) => {
    const title = `ctxmenu-a ${randomUUID()}`;
    await createTask(request, backend, { title, prompt: title, workdir: backend.dataDir });

    await gotoBoard(page, backend.bootBase);
    await rightClickCard(page, title);

    const panel = menu(page);
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("role", "menu");

    // A fresh, never-started, isolation="none" backlog task: only Open,
    // Run, View changes, Open in Finder, and Delete apply — no branch, no
    // PR, no active run, not in review/done, no assistant messages yet.
    for (const action of ["open", "admit-inbox", "diff", "open-in-finder", "delete"]) {
      await expect(menuItem(page, action)).toBeVisible();
    }
    for (const action of [
      "stop",
      "mark-done",
      "archive",
      "unarchive",
      "view-pr",
      "mark-read",
      "mark-unread",
      "copy-branch",
      "copy-worktree-path",
    ]) {
      await expect(menuItem(page, action)).toHaveCount(0);
    }

    const items = panel.locator('[role="menuitem"]');
    await expect(items).toHaveCount(5);
    await expect(items.last()).toHaveAttribute("data-testid", "task-context-menu-delete");

    await expect(menuItem(page, "open")).toBeFocused();
  });

  test("Escape and an outside click both close the menu", async ({ page, request, freshBackend: backend }) => {
    const title = `ctxmenu-b ${randomUUID()}`;
    await createTask(request, backend, { title, prompt: title, workdir: backend.dataDir });

    await gotoBoard(page, backend.bootBase);

    await rightClickCard(page, title);
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeHidden();

    await rightClickCard(page, title);
    await expect(menu(page)).toBeVisible();
    // The corner of the rounded workspace is outside its hit area.
    const heading = page.getByRole("heading", { name: "Backlog", exact: true });
    await expect(heading).toBeVisible();
    await expect(heading).toContainText("Backlog");
    await expect(heading.locator("span").last()).toHaveText("1");
    await heading.click();
    await expect(menu(page)).toBeHidden();
  });

  test("right-clicking a second card moves the menu to it", async ({ page, request, freshBackend: backend }) => {
    const titleA = `ctxmenu-c-a ${randomUUID()}`;
    const titleB = `ctxmenu-c-b ${randomUUID()}`;
    await createTask(request, backend, { title: titleA, prompt: titleA, workdir: backend.dataDir });
    await createTask(request, backend, { title: titleB, prompt: titleB, workdir: backend.dataDir });

    await gotoBoard(page, backend.bootBase);

    await rightClickCard(page, titleA);
    await expect(menu(page)).toBeVisible();

    await rightClickCard(page, titleB);
    // The outside-contextmenu capture listener (ui/context-menu.tsx) closes
    // the menu for A and TaskCard B's own bubble-phase handler reopens it
    // for B within the same batch — there is only ever one menu instance.
    await expect(menu(page)).toBeVisible();
    await expect(menu(page)).toHaveCount(1);

    await menuItem(page, "open").click();
    const panel = runPanel(page);
    await revealPanelDetails(panel);
    await expect(panel.getByText(titleB, { exact: true }).first()).toBeVisible();
  });

  test("Open details opens the run panel for the right-clicked task", async ({ page, request, freshBackend: backend }) => {
    const title = `ctxmenu-d ${randomUUID()}`;
    await createTask(request, backend, { title, prompt: title, workdir: backend.dataDir });

    await gotoBoard(page, backend.bootBase);
    await rightClickCard(page, title);
    await menuItem(page, "open").click();

    const panel = runPanel(page);
    await revealPanelDetails(panel);
    await expect(panel.getByText(title, { exact: true }).first()).toBeVisible();
  });

  test("Mark as unread / Mark as read toggle the board's unread dot", async ({ page, request, freshBackend: backend }) => {
    const title = `ctxmenu-e ${randomUUID()}`;
    const task = await createAndStartFakeTodoTask(request, backend, title);
    await waitForUnread(request, backend, task.id, true);

    // Mark seen directly (equivalent to opening + closing the run panel,
    // which is what a real user would do) so the task starts this scenario
    // caught up.
    const seenRes = await request.post(`${backend.apiBase}/tasks/${task.id}/seen`, {
      headers: { authorization: `Bearer ${backend.apiToken}` },
    });
    expect(seenRes.ok()).toBeTruthy();
    await waitForUnread(request, backend, task.id, false);

    await gotoBoard(page, backend.bootBase);

    // Caught up + has an assistant message -> "Mark as unread" offered,
    // "Mark as read" is not.
    await rightClickCard(page, title);
    await expect(menuItem(page, "mark-unread")).toBeVisible();
    await expect(menuItem(page, "mark-read")).toHaveCount(0);
    await menuItem(page, "mark-unread").click();

    await expect(unreadDot(page, title)).toBeVisible();
    await waitForUnread(request, backend, task.id, true);

    // Unread -> "Mark as read" offered, "Mark as unread" is not.
    await rightClickCard(page, title);
    await expect(menuItem(page, "mark-read")).toBeVisible();
    await expect(menuItem(page, "mark-unread")).toHaveCount(0);
    await menuItem(page, "mark-read").click();

    await expect(unreadDot(page, title)).toBeHidden();
    await waitForUnread(request, backend, task.id, false);

    // A task with NO assistant messages at all (a plain backlog task) must
    // show neither read entry — `hasAssistantMessages` gates
    // "Mark as unread", and it was never marked unread in the first place.
    const plainBacklogTitle = `ctxmenu-e-plain ${randomUUID()}`;
    await createTask(request, backend, { title: plainBacklogTitle, prompt: plainBacklogTitle, workdir: backend.dataDir });
    await rightClickCard(page, plainBacklogTitle);
    await expect(menuItem(page, "mark-read")).toHaveCount(0);
    await expect(menuItem(page, "mark-unread")).toHaveCount(0);
  });

  test("Copy branch name copies the branch and shows a toast", async ({ page, context, request, freshBackend: backend }) => {
    const repoDir = await initGitRepo(backend.dataDir);
    let taskId: string | null = null;
    try {
      const title = `ctxmenu-f ${randomUUID()}`;
      const task = await createTask(request, backend, {
        title,
        prompt: title,
        workdir: repoDir,
        isolation: "worktree",
        // Started below; a Backlog draft would be refused by admission.
        column: "ready",
      });
      taskId = task.id;
      await startTask(request, backend, task.id);
      const branch = await waitForBranch(request, backend, task.id);

      // Chromium supports granting clipboard permissions on the context;
      // WebKit (agetor's real target) does not have an equivalent
      // Playwright API, which is exactly why the toast is the primary
      // assertion below and the clipboard read is best-effort.
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await gotoBoard(page, backend.bootBase);

      await rightClickCard(page, title);
      await menuItem(page, "copy-branch").click();

      await expect(page.getByText("Copied branch name")).toBeVisible();

      try {
        const clip = await page.evaluate(() => navigator.clipboard.readText());
        expect(clip).toBe(branch);
      } catch {
        // Clipboard read unsupported/denied in this context — the toast
        // assertion above already proves the copy path ran.
      }
    } finally {
      if (taskId) await deleteTask(request, backend, taskId);
      await rm(repoDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("Delete… asks for confirmation before removing the task", async ({ page, request, freshBackend: backend }) => {
    const title = `ctxmenu-g ${randomUUID()}`;
    await createTask(request, backend, { title, prompt: title, workdir: backend.dataDir });

    await gotoBoard(page, backend.bootBase);
    await rightClickCard(page, title);
    await menuItem(page, "delete").click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(`Delete "${title}"?`)).toBeVisible();

    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    // Cancelled, not confirmed — the card is still on the board.
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  });

  test("keyboard: arrows/Home/End move focus, Enter activates the focused entry, Tab closes and restores focus", async ({
    page,
    request,
    freshBackend: backend,
  }) => {
    const title = `ctxmenu-kb ${randomUUID()}`;
    const dir = await mkdtemp(path.join(backend.dataDir, "ctxmenu-kb-"));
    const registered = await request.post(`${backend.apiBase}/projects`, {
      headers: { authorization: `Bearer ${backend.apiToken}` },
      data: { path: dir, name: "Keyboard board" },
    });
    expect(registered.ok(), await registered.text()).toBeTruthy();
    const task = await createTask(request, backend, { title, prompt: title, workdir: dir });

    await gotoBoard(page, backend.bootBase);
    const search = page.getByLabel(/search tasks/i);
    await search.focus();
    await rightClickCard(page, title);
    await expect(menuItem(page, "open")).toBeFocused();

    // Roving focus over the fresh-backlog entry order from case (a) —
    // open, admit-inbox, diff, open-in-finder, delete: Down → second, End → last,
    // Home → first, Up from the first wraps to the last.
    await page.keyboard.press("ArrowDown");
    await expect(menuItem(page, "admit-inbox")).toBeFocused();
    await page.keyboard.press("End");
    await expect(menuItem(page, "delete")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(menuItem(page, "open")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(menuItem(page, "delete")).toBeFocused();

    // Tab closes without activating anything and restores the search box
    // that had focus; right-click does not focus the card.
    await page.keyboard.press("Tab");
    await expect(menu(page)).toBeHidden();
    await expect(search).toBeFocused();

    // Enter activates the FOCUSED entry, not the first one: Down lands on
    // Admit to project inbox, and the task leaves Backlog.
    await rightClickCard(page, title);
    await expect(menuItem(page, "open")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menuItem(page, "admit-inbox")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu(page)).toBeHidden();
    await expect(async () => {
      const res = await request.get(`${backend.apiBase}/tasks/${task.id}`, {
        headers: { authorization: `Bearer ${backend.apiToken}` },
      });
      expect(res.ok()).toBeTruthy();
      const row = (await res.json()) as { column: string };
      expect(row.column).not.toBe("backlog");
    }).toPass({ timeout: 10_000 });
  });

  test("suppresses the native context menu everywhere except editable text, and opens our own menu on a task card", async ({
    page,
    request,
    freshBackend: backend,
  }) => {
    const title = `ctxmenu-h ${randomUUID()}`;
    await createTask(request, backend, { title, prompt: title, workdir: backend.dataDir });

    await gotoBoard(page, backend.bootBase);

    // Dispatching a real, cancelable `contextmenu` MouseEvent and reading
    // back `defaultPrevented` proves the actual suppression policy ran
    // (AppInner's document-level listener + TaskCard's own preventDefault),
    // not a stand-in for it.
    const bodyPrevented = await page.evaluate(() => {
      const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      document.body.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(bodyPrevented).toBe(true);

    const textarea = promptTextarea(page);
    await expect(textarea).toBeVisible();
    const textareaPrevented = await textarea.evaluate((el) => {
      const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(textareaPrevented).toBe(false);

    // Selected read-only text: the native menu is the only mouse path to
    // Copy / Look Up there, so the suppressor lets it through while a
    // non-empty selection exists — and suppresses again once it collapses.
    // A column header is plain, selectable text (cards are `select-none`).
    const heading = page.locator("main h2").first();
    await expect(heading).toBeVisible();
    const withSelection = await heading.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      const selectedText = sel.toString();
      const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      document.body.dispatchEvent(ev);
      const prevented = ev.defaultPrevented;
      sel.removeAllRanges();
      const after = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      document.body.dispatchEvent(after);
      return { selectedText, prevented, preventedAfterCollapse: after.defaultPrevented };
    });
    expect(withSelection.selectedText.trim().length).toBeGreaterThan(0);
    expect(withSelection.prevented).toBe(false);
    expect(withSelection.preventedAfterCollapse).toBe(true);

    const card = taskCard(page, title);
    const cardPrevented = await card.evaluate((el) => {
      const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(cardPrevented).toBe(true);

    // The same dispatched event is also a real right-click as far as React
    // is concerned (it bubbles to the delegated root listener), so it
    // should have opened the menu too.
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeHidden();
  });
});
