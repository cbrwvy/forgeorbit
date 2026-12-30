import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test, expect, type Locator } from "./fixtures";
import { gotoApp, gotoBoard, openNewTaskAdvanced, openSettingsGeneral } from "./helpers";

/**
 * E2E coverage for `IDENTIFIER_INPUT_PROPS` (docs/plans/remove-autocorrect-
 * from-pickers.md §5, TT2) — the shared `autocorrect="off"` /
 * `autocapitalize="off"` / `spellcheck="false"` / `autocomplete="off"` set
 * spread onto every identifier input so macOS/WebKit's text-correction
 * services stop mangling typed identifiers (project names, branch names,
 * harness ids).
 *
 * These assertions check DOM **attributes**, not autocorrect **behaviour**:
 * Chromium (this harness) doesn't apply macOS's system text-correction
 * services the way the packaged app's WKWebView does, so there's nothing to
 * observe behaviourally here — confirming the opt-out attribute is present
 * is the correct and complete e2e check; a manual pass in the packaged app
 * is the residual verification for the behaviour itself (see the plan's
 * §3.5 assumption).
 *
 * Modeled on e2e/font-size.spec.ts's harness (real Chromium + the real
 * per-worker headless Bun backend via the `backend` fixture, no mocked
 * fetches) and on how e2e/issue-task.spec.ts drives the Branch picker
 * (`BRANCH_PICKER_TITLE` trigger tooltip + `getByPlaceholder` on the
 * search box, ~L80-110 and ~L575-600 there).
 *
 * Covers, all inside the New Task left panel (`<aside>`, expanded by
 * default in a fresh browser context) unless noted:
 *  1. Project picker search box (`SearchSelect`, via `ProjectPicker`).
 *  2. Branch picker search box (`SearchSelect`, via `BranchPicker` inside
 *     `WorktreeOptions`).
 *  3. The branch-name input (`branch-name-input`, visible because Isolate
 *     defaults on).
 *  4. The Kanban filter bar's harness filter search box (`MultiSearchSelect`)
 *     — a sibling primitive to `SearchSelect`.
 *  5. Negative check: the Title input (a prose field) must NOT carry
 *     `autocorrect="off"` — pins the deliberate prose-vs-identifier split so
 *     a future "apply everywhere" change trips this test.
 *  6. Wave 3 — the New Task composer's Extensions picker search box
 *     (`ExtensionPicker.tsx`, `extension-picker-search`).
 *  7. Wave 3 — Settings → Git Integration's host input
 *     (`GitHubTokensSection.tsx`): carries the three correction attributes
 *     but deliberately NOT `autocomplete`, since it's paired with a
 *     `<datalist>` (`autoComplete={undefined}` after the spread — see
 *     identifier-input.ts's "one exception" paragraph).
 *  8. Wave 3 — the Settings additional-harness editor's Id/slug and Bin
 *     override inputs (`SettingsDialog.tsx`'s `Editor`).
 *
 * No sleeps/screenshots; `toBeVisible()` with `CONVERGE_TIMEOUT` is used
 * wherever a popover needs to render before assertions run.
 */

// Tooltip WorktreeOptions puts on the Branch picker trigger while isolated
// (the default state) — see WorktreeOptions.tsx. Mirrors
// e2e/issue-task.spec.ts's identical constant.
const BRANCH_PICKER_TITLE =
  "Base ref the worktree branches from. Pick the current branch row to use what's checked out at task start.";

// Tooltip ProjectPicker's trigger carries, set by NewTaskForm.tsx.
const PROJECT_PICKER_TITLE =
  "Pick the working directory the agent runs in. Add new ones with the folder picker at the bottom of the list.";

// Generous but bounded convergence timeout for popovers to render — mirrors
// issue-task.spec.ts's identical constant.
const CONVERGE_TIMEOUT = 20_000;

/** Asserts the full `IDENTIFIER_INPUT_PROPS` set is present on `locator`.
 *  React renders `spellCheck={false}` as the DOM string `"false"` (not the
 *  attribute's absence), so all four are checked as string values via
 *  `toHaveAttribute`. */
async function expectIdentifierInput(locator: Locator): Promise<void> {
  await expect(locator).toHaveAttribute("autocorrect", "off");
  await expect(locator).toHaveAttribute("autocapitalize", "off");
  await expect(locator).toHaveAttribute("spellcheck", "false");
  await expect(locator).toHaveAttribute("autocomplete", "off");
}

/** Variant of `expectIdentifierInput` for the one documented exception in
 *  identifier-input.ts: an input paired with a `<datalist>` spreads
 *  `IDENTIFIER_INPUT_PROPS` and then sets `autoComplete={undefined}` right
 *  after it (React omits an `undefined` prop entirely, rather than
 *  rendering `autocomplete="off"`) so the datalist keeps suggesting. The
 *  three correction attributes still apply; `autocomplete` must be absent,
 *  not merely a different value. */
async function expectIdentifierInputNoAutocomplete(locator: Locator): Promise<void> {
  await expect(locator).toHaveAttribute("autocorrect", "off");
  await expect(locator).toHaveAttribute("autocapitalize", "off");
  await expect(locator).toHaveAttribute("spellcheck", "false");
  await expect(locator).not.toHaveAttribute("autocomplete");
}

// Distinctive, worker-unique project name for the Extensions-picker test
// below — searched for and clicked explicitly rather than relying on
// ProjectPicker's `autoSelectFirst`, since the `backend` fixture is
// worker-scoped and other spec files sharing this worker may have already
// registered their own projects (see e2e/issue-task.spec.ts's file header
// for the identical concern around `openGitDialog`).
const EXTENSIONS_TEST_PROJECT_NAME = "e2e-identifier-inputs-project";

test.describe("identifier inputs opt out of autocorrect", () => {
  test("New Task panel: Project picker, Branch picker, and branch-name input all carry the opt-out set", async ({
    page,
    freshBackend: backend,
  }) => {
    // A shared worker may still list a project whose directory was removed
    // by another spec. Give this picker its own repository with a real HEAD.
    const cwd = path.join(backend.dataDir, "branch-picker");
    mkdirSync(cwd);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
    execFileSync("git", [
      "-c", "user.name=e2e", "-c", "user.email=e2e@example.com",
      "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "Initial commit",
    ], { cwd });
    const registered = await page.request.post(`${backend.apiBase}/projects`, {
      headers: { authorization: `Bearer ${backend.apiToken}` },
      data: { path: cwd },
    });
    expect(registered.ok()).toBe(true);
    await gotoApp(page, backend.bootBase);

    const newTaskPanel = page.getByTestId("new-task-panel");
    await expect(newTaskPanel).toBeVisible();
    // FO-UX02-D: project/branch/worktree controls live under "Advanced".
    await openNewTaskAdvanced(newTaskPanel);

    // 1. Project picker search box.
    const projectTrigger = newTaskPanel.getByTitle(PROJECT_PICKER_TITLE);
    await projectTrigger.click();
    const projectSearch = newTaskPanel.getByPlaceholder("Search projects…");
    await expect(projectSearch).toBeVisible({ timeout: CONVERGE_TIMEOUT });
    await expectIdentifierInput(projectSearch);
    await page.keyboard.press("Escape");
    await expect(projectSearch).toBeHidden();

    // 2. Branch picker search box, inside worktree-options.
    const worktreeOptions = newTaskPanel.getByTestId("worktree-options");
    await expect(worktreeOptions).toBeVisible();
    await expect(worktreeOptions.getByTestId("isolate-toggle")).toBeChecked();
    const branchTrigger = worktreeOptions.getByTitle(BRANCH_PICKER_TITLE);
    await branchTrigger.click();
    const branchSearch = worktreeOptions.getByPlaceholder("Search branches…");
    await expect(branchSearch).toBeVisible({ timeout: CONVERGE_TIMEOUT });
    await expectIdentifierInput(branchSearch);
    await page.keyboard.press("Escape");
    await expect(branchSearch).toBeHidden();

    // 3. Branch-name input — visible because Isolate defaults on.
    const branchNameInput = worktreeOptions.getByTestId("branch-name-input");
    await expect(branchNameInput).toBeVisible();
    await expectIdentifierInput(branchNameInput);

    // 5 (negative check). The Title input is prose, not an identifier — it
    // must NOT have picked up the opt-out.
    const titleInput = newTaskPanel.getByPlaceholder("Short description");
    await expect(titleInput).toBeVisible();
    await expect(titleInput).not.toHaveAttribute("autocorrect", "off");
  });

  test("Kanban filter bar: harness filter search box carries the opt-out set", async ({ page, backend }) => {
    await gotoBoard(page, backend.bootBase);

    // The harness filter sits in the board's collapsed "Details" filter
    // disclosure (FO-UX02-E); open it first.
    const technicalFilters = page.getByTestId("board-technical-filters");
    if (!(await technicalFilters.evaluate((el) => (el as HTMLDetailsElement).open))) {
      await technicalFilters.locator("summary").click();
    }
    // "All harnesses" is the MultiSearchSelect trigger's empty-state label
    // (KanbanFilters.tsx) — a plain <button>, not inside the New Task panel,
    // so no extra scoping is needed. The New Task panel's own placeholder
    // "Search projects…" collides with the filter bar's repo filter, which
    // is why this spec never asserts on that placeholder unscoped.
    const harnessTrigger = page.getByRole("button", { name: "All harnesses", exact: true });
    await harnessTrigger.click();
    const harnessSearch = page.getByPlaceholder("Search harnesses…");
    await expect(harnessSearch).toBeVisible({ timeout: CONVERGE_TIMEOUT });
    await expectIdentifierInput(harnessSearch);
    await page.keyboard.press("Escape");
    await expect(harnessSearch).toBeHidden();
  });

  test("New Task panel: Extensions picker search box carries the opt-out set", async ({ page, backend }) => {
    // The Extensions trigger lives in the Advanced composer and is disabled
    // until the New Task panel has a non-empty workdir (PromptComposer: `disabled={disabled ||
    // !workdir.trim()}`), so a project must be registered and selected
    // first. A directory under the worker's own `dataDir` is unrelated to
    // this repo checkout, so pointing a project at it can't touch a real git
    // worktree — this test never starts a task. Its own subdirectory, not
    // `dataDir` itself: `projects.upsert` keeps the FIRST name a path was
    // registered under, and sibling specs sharing this worker's backend
    // (fx-interactions, fx-recovery) register paths too.
    // (Named by a hash, not the project name itself: the picker trigger
    // labels the auto-selected project by its path's basename, which would
    // then also match the row locator below.)
    const projectDir = path.join(
      backend.dataDir,
      "e2e-projects",
      createHash("sha1").update(EXTENSIONS_TEST_PROJECT_NAME).digest("hex").slice(0, 12),
    );
    mkdirSync(projectDir, { recursive: true });
    const projectRes = await page.request.post(`${backend.apiBase}/projects`, {
      headers: { authorization: `Bearer ${backend.apiToken}` },
      data: { path: projectDir, name: EXTENSIONS_TEST_PROJECT_NAME },
    });
    expect(projectRes.ok()).toBeTruthy();

    await gotoApp(page, backend.bootBase);
    // FO-UX02-D: the Extensions key row and composer live under "Advanced".
    await openNewTaskAdvanced(page.locator("aside").filter({ hasText: "New task" }));

    const newTaskPanel = page.locator("aside").filter({ hasText: "New task" });
    await expect(newTaskPanel).toBeVisible();

    // Pick this test's project explicitly rather than relying on
    // ProjectPicker's `autoSelectFirst` (most-recently-used project) — see
    // EXTENSIONS_TEST_PROJECT_NAME's doc comment above.
    const projectTrigger = newTaskPanel.getByTitle(PROJECT_PICKER_TITLE);
    await projectTrigger.click();
    const projectSearch = newTaskPanel.getByPlaceholder("Search projects…");
    await expect(projectSearch).toBeVisible({ timeout: CONVERGE_TIMEOUT });
    await projectSearch.fill(EXTENSIONS_TEST_PROJECT_NAME);
    const projectRow = newTaskPanel.locator("button").filter({ hasText: EXTENSIONS_TEST_PROJECT_NAME });
    await expect(projectRow).toBeVisible({ timeout: CONVERGE_TIMEOUT });
    await projectRow.click();
    await expect(projectSearch).toBeHidden();

    // 6. Extensions picker search box. Its trigger label is "MCP · Skills ·
    // Plugins · Prompts" (ExtensionPicker.tsx) — the test id is more
    // robust than the label text, and is already used the same way by
    // e2e/issue-task.spec.ts and e2e/resolve-conflicts.spec.ts.
    const extTrigger = newTaskPanel.getByTestId("extension-picker-trigger");
    await expect(extTrigger).toBeEnabled({ timeout: CONVERGE_TIMEOUT });
    await extTrigger.click();
    const extSearch = newTaskPanel.getByTestId("extension-picker-search");
    await expect(extSearch).toBeVisible({ timeout: CONVERGE_TIMEOUT });
    await expectIdentifierInput(extSearch);

    // The Extensions popover is a `data-popover-open` carrier that closes
    // itself on Escape (see ExtensionPicker.tsx and CLAUDE.md's carrier
    // list) — regression guard mirroring the Project/Branch pickers above.
    await page.keyboard.press("Escape");
    await expect(extSearch).toBeHidden();
  });

  test("Settings → Git Integration: host input carries the identifier set but not autocomplete", async ({
    page,
    backend,
  }) => {
    await gotoApp(page, backend.bootBase);
    const dialog = await openSettingsGeneral(page);

    // 7. GitHubTokensSection stays mounted across sections (kept alive so an
    // in-progress edit survives switching tabs) but is hidden until "Git
    // Integration" is the active section — see SETTINGS_SECTIONS in
    // src/mainview/lib/settings-dialog-view.ts.
    await dialog.getByRole("button", { name: "Tools and access", exact: true }).click();
    const hostInput = dialog.getByPlaceholder("github.com / gitlab.com / bitbucket.org");
    await expect(hostInput).toBeVisible({ timeout: CONVERGE_TIMEOUT });
    await expectIdentifierInputNoAutocomplete(hostInput);
  });

  test("Settings harness editor: Id/slug and Bin override inputs carry the opt-out set", async ({
    page,
    backend,
  }) => {
    await gotoApp(page, backend.bootBase);
    const dialog = await openSettingsGeneral(page);

    await dialog.getByRole("button", { name: "AI providers and accounts", exact: true }).click();
    // FO-PROVIDERS-SIMPLIFY01: harness registration is the custom-CLI form
    // under "Add CLI".
    const addButton = dialog.getByTestId("add-cli-button");
    await expect(addButton).toBeEnabled({ timeout: CONVERGE_TIMEOUT });
    await addButton.click();

    const view = dialog.getByTestId("add-cli-view");
    await expect(view).toBeVisible({ timeout: CONVERGE_TIMEOUT });
    await view.getByTestId("add-cli-tab-custom").click();
    // 8. The custom CLI's identifier fields: the binary command, its args and
    // the advanced identifier fields. Its NAME is a display label (prose), so
    // it deliberately keeps the prose split — assert that too.
    const nameInput = view.getByTestId("custom-cli-name");
    await expect(nameInput).toBeVisible({ timeout: CONVERGE_TIMEOUT });
    await expect(nameInput).not.toHaveAttribute("autocorrect", "off");
    const binInput = view.getByTestId("custom-cli-bin");
    await expect(binInput).toBeVisible();
    await expectIdentifierInput(binInput);
    await expectIdentifierInput(view.getByTestId("custom-cli-args"));
  });
});

// Wave 4 — the rule widened from "identifier inputs" to "identifier inputs
// AND search/filter boxes" (a corrected query just finds nothing), so the
// Kanban bar's free-text box opts out too. It's always mounted on the board,
// so no popover to open.
test.describe("search/filter boxes opt out of autocorrect", () => {
  test("Kanban free-text filter box carries the opt-out set", async ({ page, backend }) => {
    await gotoBoard(page, backend.bootBase);
    await expectIdentifierInput(page.getByPlaceholder("Search tasks…"));
  });
});
