import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect, type APIRequestContext, type E2EBackend, type Page } from "./fixtures";
import { gotoApp } from "./helpers";

/**
 * FO-011E: choosing knowledge notes for the Head of PM, reviewing them, and
 * the owner's one-message confirmation. The per-project manager knowledge
 * picker was retired with the Manager composer; the one current surface is the
 * Head dock's turn-access panel (`head-pm-knowledge`), which always targets the
 * portfolio manager. A project's notes are reachable only by selecting that
 * project's scope, and any note above company level needs a purpose. Every
 * agent is the fake codex driver (no real CLI, no AI quota); each test has its
 * own backend and data dir.
 */

test.describe.configure({ mode: "serial" });
test.use({
  backendEnv: {
    AGETOR_CODEX_DRIVER: "fake",
    AGETOR_CODEX_BIN: "/bin/echo",
    AGETOR_FAKE_MANAGER_DELAY_MS: "300",
    AGETOR_FAKE_PORTFOLIO_DELAY_MS: "300",
  },
});

const auth = (backend: E2EBackend) => ({ authorization: `Bearer ${backend.apiToken}` });

async function api(
  request: APIRequestContext,
  backend: E2EBackend,
  method: "get" | "post" | "put" | "patch" | "delete",
  route: string,
  data?: unknown,
  expected = 200,
): Promise<any> {
  const res = await request[method](`${backend.apiBase}${route}`, {
    headers: auth(backend),
    ...(data === undefined ? {} : { data }),
  });
  const text = await res.text();
  expect(res.status(), `${method} ${route}: ${text}`).toBe(expected);
  return text ? JSON.parse(text) : null;
}

async function enableCodex(request: APIRequestContext, backend: E2EBackend): Promise<void> {
  await api(request, backend, "patch", "/harnesses/codex", { enabled: true });
}

async function registerProject(request: APIRequestContext, backend: E2EBackend, name: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `fo011e-${name.replace(/\W+/g, "-")}-`));
  await api(request, backend, "post", "/projects", { path: dir, name });
  return dir;
}

async function addNote(
  request: APIRequestContext,
  backend: E2EBackend,
  ownerKind: string,
  ownerId: string,
  title: string,
  content: string,
  sensitive = false,
): Promise<{ id: string; revision: number }> {
  return api(request, backend, "post", "/knowledge/documents", { ownerKind, ownerId, title, content, sensitive }, 201);
}

/** The Head of PM's one-message permission — the only current knowledge surface. */
async function configureHead(request: APIRequestContext, backend: E2EBackend): Promise<void> {
  const pre = await api(request, backend, "post", "/project-interviews/preflight", { harness: "codex", model: "gpt-6.1-sol" });
  await api(request, backend, "put", "/portfolio-manager/config", {
    config: { harness: "codex", model: "gpt-6.1-sol", effort: "low", consentKey: pre.isolation.consentKey },
  });
}

async function configureManager(request: APIRequestContext, backend: E2EBackend, dir: string): Promise<void> {
  const pre = await api(request, backend, "post", "/project-interviews/preflight", { harness: "codex", model: "gpt-6.1-sol" });
  await api(request, backend, "put", "/project-manager/config", {
    path: dir,
    config: { harness: "codex", model: "gpt-6.1-sol", effort: "low", consentKey: pre.isolation.consentKey },
  });
}

async function transmissions(request: APIRequestContext, backend: E2EBackend, query = "managerKind=portfolio"): Promise<any[]> {
  const res = await request.get(`${backend.apiBase}/knowledge/context/transmissions?${query}`, { headers: auth(backend) });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { transmissions: any[] }).transmissions;
}

function countPosts(page: Page, needle: string): () => number {
  let count = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes(needle)) count += 1;
  });
  return () => count;
}

const picker = (page: Page) => page.getByTestId("head-pm-knowledge");
const rowFor = (page: Page, title: string) => picker(page).getByTestId("head-pm-knowledge-row").filter({ hasText: title });

async function openHead(page: Page): Promise<void> {
  if (!(await page.getByTestId("head-pm-panel").isVisible().catch(() => false))) {
    await page.getByTestId("head-pm-orb").click();
  }
  await expect(page.getByTestId("head-pm-panel")).toBeVisible();
  await expect(page.getByTestId("head-pm-composer")).toBeVisible();
  // The head cannot send until the owner confirmed its isolation summary; this
  // backend was configured up front, so no setup/consent note is shown.
  await expect(page.getByTestId("head-pm-consent")).toHaveCount(0);
  await expect(page.getByTestId("head-pm-setup")).toHaveCount(0);
}

async function selectScope(page: Page, scope: string): Promise<void> {
  const select = page.getByTestId("head-pm-scope");
  await expect(select).toBeVisible();
  await select.selectOption(scope);
  await expect(select).toHaveValue(scope);
}

async function openKnowledge(page: Page): Promise<void> {
  if (!(await page.getByTestId("head-pm-knowledge").isVisible().catch(() => false))) {
    await page.getByTestId("head-pm-turn-access-toggle").click();
    await expect(page.getByTestId("head-pm-turn-access-panel")).toBeVisible();
  }
  const toggle = page.getByTestId("head-pm-knowledge-toggle");
  if (!(await page.getByTestId("head-pm-knowledge-panel").isVisible().catch(() => false))) await toggle.click();
  await expect(page.getByTestId("head-pm-knowledge-panel")).toBeVisible();
  await expect(page.getByTestId("head-pm-knowledge-loading")).toHaveCount(0);
}

async function sendViaHead(page: Page, text: string): Promise<void> {
  await page.getByTestId("head-pm-composer").fill(text);
  await expect(page.getByTestId("head-pm-send")).toBeEnabled();
  await page.getByTestId("head-pm-send").click();
  await expect(page.getByTestId("head-pm-busy")).toBeVisible();
  await expect(page.getByTestId("head-pm-busy")).toHaveCount(0);
}

async function world(request: APIRequestContext, backend: E2EBackend) {
  await enableCodex(request, backend);
  const dir = await registerProject(request, backend, "ExampleApp");
  const other = await registerProject(request, backend, "Elsewhere");
  const company = await addNote(request, backend, "company", "company:forgeorbit", "Company conventions", "Use small commits.");
  const own = await addNote(request, backend, "project", dir, "ExampleApp decisions", "Ship the editor first.");
  const foreign = await addNote(request, backend, "project", other, "Elsewhere decisions", "FOREIGN_BODY");
  const secret = await addNote(request, backend, "project", dir, "Server access", "SENSITIVE_BODY", true);
  return { dir, other, company, own, foreign, secret };
}

test("select, review, confirm and send: nothing leaves before Send, and the permission is spent once", async ({ page, request, freshBackend: backend }) => {
  test.slow();
  const w = await world(request, backend);
  await configureHead(request, backend);
  const sends = countPosts(page, "/portfolio-manager/messages");
  const grants = countPosts(page, "/knowledge/context/grants");

  await gotoApp(page, backend.bootBase);
  await openHead(page);
  await selectScope(page, `project:${w.dir}`);
  await openKnowledge(page);
  await expect(page.getByTestId("head-pm-knowledge-search")).toBeFocused();
  // Nothing is attached by default.
  await expect(page.getByTestId("head-pm-knowledge-summary")).toHaveText("None selected");
  // Company notes are listed by default; another project's note is not reachable.
  await expect(picker(page).getByTestId("head-pm-knowledge-row")).toHaveCount(1);
  await expect(picker(page).getByTestId("head-pm-knowledge-group-company")).toContainText("Company conventions");
  await expect(page.getByText("Elsewhere decisions")).toHaveCount(0);
  // A project's notes appear only once its owner is named.
  await picker(page).getByTestId("head-pm-knowledge-owner").selectOption({ label: "Project · ExampleApp" });
  await expect(picker(page).getByTestId("head-pm-knowledge-row")).toHaveCount(3);
  await expect(page.getByText("Elsewhere decisions")).toHaveCount(0);
  await expect(picker(page).getByTestId("head-pm-knowledge-group-project")).toContainText("ExampleApp decisions");
  // The sensitive note is visible but can't be chosen.
  const secretRow = rowFor(page, "Server access");
  await expect(secretRow.getByTestId("head-pm-knowledge-check")).toBeDisabled();
  await expect(secretRow.getByTestId("head-pm-knowledge-reason")).toContainText("never sent");

  // Search narrows the list.
  await page.getByTestId("head-pm-knowledge-search").fill("conventions");
  await expect(picker(page).getByTestId("head-pm-knowledge-row")).toHaveCount(1);
  await page.getByTestId("head-pm-knowledge-search").fill("zzz-no-match");
  await expect(page.getByTestId("head-pm-knowledge-no-match")).toBeVisible();
  await page.getByTestId("head-pm-knowledge-search").fill("");

  await rowFor(page, "Company conventions").getByTestId("head-pm-knowledge-check").check();
  const ownRow = rowFor(page, "ExampleApp decisions");
  await ownRow.getByTestId("head-pm-knowledge-check").check();
  // A note above company level needs a purpose before it can be confirmed.
  await ownRow.getByTestId("head-pm-knowledge-purpose").fill("Check ExampleApp's open decisions");
  // Choosing is not consent: nothing was confirmed or sent.
  await expect(page.getByTestId("head-pm-knowledge-summary")).toHaveText("2 selected, not sent");
  await expect(page.getByTestId("head-pm-knowledge-approve")).toBeDisabled();
  expect(grants()).toBe(0);

  await page.getByTestId("head-pm-knowledge-preview-button").click();
  const preview = page.getByTestId("head-pm-knowledge-preview");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("Portfolio manager");
  await expect(preview.getByTestId("head-pm-knowledge-preview-item")).toHaveCount(2);
  await expect(preview).toContainText("rev 1");
  await expect(preview).toContainText("Purpose: Check ExampleApp's open decisions");
  await expect(page.getByTestId("head-pm-knowledge-budget")).toContainText("Unknown token estimate");
  await expect(page.getByTestId("head-pm-knowledge-budget")).toContainText("2 of 8 notes");
  expect(grants()).toBe(0);

  await page.getByTestId("head-pm-knowledge-approve").click();
  await expect(page.getByTestId("head-pm-knowledge-summary")).toHaveText("2 notes approved for the next message");
  await expect(page.getByTestId("head-pm-knowledge-panel")).toHaveCount(0);
  await expect(page.getByTestId("head-pm-knowledge-toggle")).toBeFocused();
  expect(grants()).toBe(1);
  expect(sends()).toBe(0);
  expect(await transmissions(request, backend)).toMatchObject([{ status: "approved" }]);

  await sendViaHead(page, "What should we do next?");
  expect(sends()).toBe(1);
  // The permission is spent: the picker is empty again.
  await expect(page.getByTestId("head-pm-knowledge-summary")).toHaveText("None selected");

  const audit = await transmissions(request, backend);
  expect(audit).toHaveLength(1);
  expect(audit[0]).toMatchObject({ status: "consumed" });
  expect(audit[0].items.map((item: any) => item.title).sort()).toEqual(["Company conventions", "ExampleApp decisions"]);
  expect(JSON.stringify(audit)).not.toContain("Use small commits.");

  // The next message carries nothing unless the owner confirms again.
  await sendViaHead(page, "And then?");
  expect(await transmissions(request, backend)).toHaveLength(1);
});

test("cancel: a confirmed selection can be withdrawn and then nothing is attached", async ({ page, request, freshBackend: backend }) => {
  const w = await world(request, backend);
  await configureHead(request, backend);
  await gotoApp(page, backend.bootBase);
  await openHead(page);
  await selectScope(page, `project:${w.dir}`);
  await openKnowledge(page);
  await picker(page).getByTestId("head-pm-knowledge-owner").selectOption({ label: "Project · ExampleApp" });
  await rowFor(page, "ExampleApp decisions").getByTestId("head-pm-knowledge-check").check();
  await rowFor(page, "ExampleApp decisions").getByTestId("head-pm-knowledge-purpose").fill("Review the decisions");
  await page.getByTestId("head-pm-knowledge-preview-button").click();
  await page.getByTestId("head-pm-knowledge-approve").click();
  await expect(page.getByTestId("head-pm-knowledge-summary")).toContainText("1 note approved");
  await page.getByTestId("head-pm-knowledge-revoke").click();
  await expect(page.getByTestId("head-pm-knowledge-summary")).toHaveText("None selected");
  const audit = await transmissions(request, backend);
  expect(audit).toMatchObject([{ status: "revoked" }]);
});

test("a note edited after the preview is not confirmed: the owner is asked to review again", async ({ page, request, freshBackend: backend }) => {
  const w = await world(request, backend);
  await configureHead(request, backend);
  await gotoApp(page, backend.bootBase);
  await openHead(page);
  await selectScope(page, `project:${w.dir}`);
  await openKnowledge(page);
  await picker(page).getByTestId("head-pm-knowledge-owner").selectOption({ label: "Project · ExampleApp" });
  await rowFor(page, "ExampleApp decisions").getByTestId("head-pm-knowledge-check").check();
  await rowFor(page, "ExampleApp decisions").getByTestId("head-pm-knowledge-purpose").fill("Review the decisions");
  await page.getByTestId("head-pm-knowledge-preview-button").click();
  await expect(page.getByTestId("head-pm-knowledge-preview")).toContainText("rev 1");
  const edit = await request.patch(`${backend.apiBase}/knowledge/documents/${w.own.id}`, {
    headers: auth(backend),
    data: { expectedRevision: 1, content: "Changed after the owner looked." },
  });
  expect(edit.status()).toBe(200);
  await page.getByTestId("head-pm-knowledge-approve").click();
  await expect(page.getByTestId("head-pm-knowledge-error")).toBeVisible();
  await expect(page.getByTestId("head-pm-knowledge-issues")).toContainText("newer revision");
  await expect(page.getByTestId("head-pm-knowledge-summary")).not.toContainText("approved");
  // The preview is gone; reviewing again shows revision 2 and can be confirmed.
  await expect(page.getByTestId("head-pm-knowledge-preview")).toHaveCount(0);
  await page.getByTestId("head-pm-knowledge-preview-button").click();
  await expect(page.getByTestId("head-pm-knowledge-preview")).toContainText("rev 2");
  await page.getByTestId("head-pm-knowledge-approve").click();
  await expect(page.getByTestId("head-pm-knowledge-summary")).toContainText("1 note approved");
});

test("moving the project to another cluster voids a confirmed cluster note at send time", async ({ page, request, freshBackend: backend }) => {
  test.slow();
  await enableCodex(request, backend);
  await configureHead(request, backend);
  const dir = await registerProject(request, backend, "Mover");
  const mk = async (name: string) => {
    const cluster = await api(request, backend, "post", "/clusters", { name }, 201);
    return cluster.id as string;
  };
  const oldCluster = await mk("Old cluster");
  const newCluster = await mk("New cluster");
  await api(request, backend, "post", `/clusters/${oldCluster}/projects`, { projectPath: dir }, 201);
  await addNote(request, backend, "cluster", oldCluster, "Old cluster agreement", "OLD_CLUSTER_BODY");

  // The current Head surface: a project-scope turn can never reach a cluster note.
  await gotoApp(page, backend.bootBase);
  await openHead(page);
  await selectScope(page, `project:${dir}`);
  await openKnowledge(page);
  await expect(page.getByText("Old cluster agreement")).toHaveCount(0);

  // The retired project-manager surface still enforces the same rule in the
  // core: a confirmed cluster note is refused once the project leaves it.
  const target = { managerKind: "project", projectPath: dir };
  const eligible = await api(
    request, backend, "get",
    `/knowledge/context/eligible?managerKind=project&projectPath=${encodeURIComponent(dir)}&ownerKind=cluster&ownerId=${oldCluster}`,
  );
  const note = eligible.documents.find((entry: any) => entry.document.title === "Old cluster agreement").document;
  const preview = await api(request, backend, "post", "/knowledge/context/preview", { ...target, documents: [{ id: note.id }] });
  // A grant must confirm exactly what the preview saw: take the canonical
  // revision/sha256 pair from the preview items (not from the eligible
  // wrapper, whose nested document record omits the hash).
  const approved = await api(request, backend, "post", "/knowledge/context/grants", {
    ...target,
    documents: preview.items.map((item: any) => ({ id: item.id, revision: item.revision, sha256: item.sha256 })),
    previewKey: preview.previewKey,
    confirm: true,
  }, 201);
  expect(approved.grantId).toBeTruthy();

  const moved = await request.post(`${backend.apiBase}/clusters/${newCluster}/projects/move`, { headers: auth(backend), data: { projectPath: dir } });
  expect(moved.status()).toBe(200);

  await configureManager(request, backend, dir);
  const rejected = await request.post(`${backend.apiBase}/project-manager/messages`, {
    headers: auth(backend),
    data: { path: dir, text: "Use the cluster notes", knowledgeGrantId: approved.grantId },
  });
  expect(rejected.status()).toBe(409);
  expect((await rejected.json()).knowledgeRejected).toBe(true);
  expect(await transmissions(request, backend, `managerKind=project&projectPath=${encodeURIComponent(dir)}`)).toMatchObject([{ status: "rejected" }]);
  // No manager turn ran and no owner message was stored.
  const state = await (await request.get(`${backend.apiBase}/project-manager?path=${encodeURIComponent(dir)}`, { headers: auth(backend) })).json();
  expect(state.messages).toEqual([]);
});

test("keyboard: toggle, search focus, space to choose, Escape closes and returns focus", async ({ page, request, freshBackend: backend }) => {
  const w = await world(request, backend);
  await configureHead(request, backend);
  await gotoApp(page, backend.bootBase);
  await openHead(page);
  await selectScope(page, `project:${w.dir}`);
  await openKnowledge(page);
  const toggle = page.getByTestId("head-pm-knowledge-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("head-pm-knowledge-panel")).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("head-pm-knowledge-search")).toBeFocused();
  // Portfolio scope exposes an owner picker between the search and the list.
  await page.keyboard.press("Tab");
  await expect(picker(page).getByTestId("head-pm-knowledge-owner")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(picker(page).getByTestId("head-pm-knowledge-check").first()).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("head-pm-knowledge-summary")).toHaveText("1 selected, not sent");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("head-pm-knowledge-panel")).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});

test("empty and error states are explicit", async ({ page, request, freshBackend: backend }) => {
  await enableCodex(request, backend);
  await configureHead(request, backend);
  const dir = await registerProject(request, backend, "Lonely");
  await gotoApp(page, backend.bootBase);
  await openHead(page);
  await selectScope(page, `project:${dir}`);
  await openKnowledge(page);
  await expect(page.getByTestId("head-pm-knowledge-empty")).toBeVisible();
  await expect(page.getByTestId("head-pm-knowledge-preview-button")).toBeDisabled();
  await expect(page.getByTestId("head-pm-knowledge-summary")).toHaveText("None selected");
  // A failing listing shows an alert instead of an empty list.
  await page.route("**/knowledge/context/eligible**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Knowledge operation failed."}' }));
  // Close and open again: every opening reads the scope anew.
  await page.getByTestId("head-pm-knowledge-toggle").click();
  await page.getByTestId("head-pm-knowledge-toggle").click();
  await expect(page.getByTestId("head-pm-knowledge-error")).toContainText("Knowledge operation failed.");
});

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [390, 768, 1024, 1440]) {
    test(`layout: ${colorScheme} at ${width}px has no horizontal overflow and keeps controls reachable`, async ({ page, request, freshBackend: backend }) => {
      const w = await world(request, backend);
      await configureHead(request, backend);
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 900 });
      await gotoApp(page, backend.bootBase);
      await openHead(page);
      await selectScope(page, `project:${w.dir}`);
      await openKnowledge(page);
      await rowFor(page, "Company conventions").getByTestId("head-pm-knowledge-check").check();
      await page.getByTestId("head-pm-knowledge-preview-button").click();
      await expect(page.getByTestId("head-pm-knowledge-preview")).toBeVisible();
      await page.getByTestId("head-pm-knowledge-approve").scrollIntoViewIfNeeded();
      await expect(page.getByTestId("head-pm-knowledge-approve")).toBeVisible();
      const overflow = await picker(page).evaluate((element) => element.scrollWidth - element.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      const colors = await picker(page).evaluate((element) => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, color: getComputedStyle(element.querySelector("button")!).color };
      });
      expect(colors.background).not.toBe("rgba(0, 0, 0, 0)");
      expect(colors.color).not.toBe(colors.background);
    });
  }
}

test("Head of PM: company notes by default; a project's note needs its scope, its owner named and a purpose", async ({ page, request, freshBackend: backend }) => {
  test.slow();
  await enableCodex(request, backend);
  const exampleProject = await registerProject(request, backend, "ExampleApp");
  await addNote(request, backend, "company", "company:forgeorbit", "Portfolio rules", "Keep Review distinct from Done.");
  await addNote(request, backend, "project", exampleProject, "ExampleApp decisions", "EXAMPLE_APP_BODY");
  await configureHead(request, backend);
  const sends = countPosts(page, "/portfolio-manager/messages");

  await gotoApp(page, backend.bootBase);
  await openHead(page);
  await selectScope(page, `project:${exampleProject}`);
  const box = page.getByTestId("head-pm-knowledge");
  await openKnowledge(page);
  await expect(page.getByTestId("head-pm-knowledge-summary")).toHaveText("None selected");
  // Company notes are the default; a project's notes require its scope + owner.
  await expect(box.getByTestId("head-pm-knowledge-row")).toHaveCount(1);
  await expect(box).toContainText("Portfolio rules");
  await expect(box).not.toContainText("ExampleApp decisions");
  await box.getByTestId("head-pm-knowledge-owner").selectOption({ label: "Project · ExampleApp" });
  await expect(box.getByTestId("head-pm-knowledge-row")).toHaveCount(2);
  const row = box.getByTestId("head-pm-knowledge-row").filter({ hasText: "ExampleApp decisions" });
  await row.getByTestId("head-pm-knowledge-check").check();
  await box.getByTestId("head-pm-knowledge-preview-button").click();
  await expect(box.getByTestId("head-pm-knowledge-issues")).toContainText("Say why");
  await expect(box.getByTestId("head-pm-knowledge-approve")).toBeDisabled();
  await row.getByTestId("head-pm-knowledge-purpose").fill("Check ExampleApp's open decisions");
  await box.getByTestId("head-pm-knowledge-preview-button").click();
  await expect(box.getByTestId("head-pm-knowledge-preview")).toContainText("Purpose: Check ExampleApp's open decisions");
  await box.getByTestId("head-pm-knowledge-approve").click();
  await expect(page.getByTestId("head-pm-knowledge-summary")).toContainText("1 note approved");
  expect(sends()).toBe(0);

  await sendViaHead(page, "Review my portfolio");
  expect(sends()).toBe(1);
  await expect(page.getByTestId("head-pm-knowledge-summary")).toHaveText("None selected");
  const audit = await transmissions(request, backend);
  expect(audit).toMatchObject([{ status: "consumed" }]);
});
