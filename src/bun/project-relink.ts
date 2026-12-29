/**
 * FO-PORTABLE-UI01: Project and Brain scope relinking core.
 *
 * Provides safe, verified external project relinking when an imported profile
 * contains projects whose external directories are missing on the destination machine.
 *
 * Guarantees:
 * - Selected directory must exist, be a directory, and not be a symbolic link.
 * - Resolves canonical realpath safely.
 * - Rejects system roots, application bundles, active/base data dirs, and sensitive folders.
 * - Rejects mappings that conflict with or duplicate another registered project.
 * - Transactionally updates SQLite references.
 * - Safely rebinds Brain project memory scopes without deleting, altering content,
 *   or leaking across projects. Company memories remain untouched.
 * - Idempotent operation.
 */

import { Database } from "bun:sqlite";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { resolveDataDir } from "./data-dir.ts";
import { projectMetaKey } from "../shared/project-wizard.ts";
import { buildRoots, classifyOne, isWithin, lexicalPath, nodeOwnershipFs } from "./project-workdir.ts";
import { invalidateRegistry } from "./project-registry-version.ts";
import { openBrainStore, brainDirectory, hasProposalPublication, type BrainStore } from "./brain-store.ts";

export class ProjectRelinkError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = "ProjectRelinkError";
  }
}

export interface RelinkProjectInput {
  oldPath: string;
  newPath: string;
}

export interface RelinkProjectResult {
  ok: true;
  oldPath: string;
  newPath: string;
  reboundBrainMemories: number;
}

export function validateProjectRelink(
  oldPathRaw: unknown,
  newPathRaw: unknown,
  db: Database,
  dataDir: string,
): { oldPath: string; newPath: string; realNewPath: string } {
  if (typeof oldPathRaw !== "string" || !oldPathRaw.trim()) {
    throw new ProjectRelinkError("oldPath is required", "INVALID_INPUT", 400);
  }
  if (typeof newPathRaw !== "string" || !newPathRaw.trim()) {
    throw new ProjectRelinkError("newPath is required", "INVALID_INPUT", 400);
  }

  if (!path.isAbsolute(oldPathRaw.trim()) || !path.isAbsolute(newPathRaw.trim())) {
    throw new ProjectRelinkError("Both project paths must be absolute.", "INVALID_INPUT", 400);
  }
  const oldPath = path.resolve(oldPathRaw.trim());
  const newPath = path.resolve(newPathRaw.trim());

  // 1. Verify oldPath is currently registered
  const projectRow = db.query<{ path: string; name: string }, [string]>(
    "SELECT path, name FROM projects WHERE path = ?;",
  ).get(oldPath);
  if (!projectRow) {
    throw new ProjectRelinkError(`Project is not registered: ${oldPath}`, "PROJECT_NOT_FOUND", 404);
  }

  // 2. Validate newPath
  let stat;
  try {
    stat = statSync(newPath);
  } catch {
    throw new ProjectRelinkError(`Selected directory does not exist: ${newPath}`, "DIRECTORY_NOT_FOUND", 400);
  }

  if (!stat.isDirectory()) {
    throw new ProjectRelinkError(`Selected path is not a directory: ${newPath}`, "NOT_A_DIRECTORY", 400);
  }

  // Refuse symlinks
  try {
    const lstat = lstatSync(newPath);
    if (lstat.isSymbolicLink()) {
      throw new ProjectRelinkError("Symbolic links are not permitted as project directories", "UNTRUSTED_SYMLINK", 400);
    }
  } catch (err) {
    if (err instanceof ProjectRelinkError) throw err;
    throw new ProjectRelinkError(`Could not inspect path: ${newPath}`, "PATH_INSPECTION_FAILED", 400);
  }

  let realNewPath: string;
  try {
    realNewPath = realpathSync(newPath);
  } catch {
    throw new ProjectRelinkError(`Could not resolve realpath for: ${newPath}`, "PATH_RESOLUTION_FAILED", 400);
  }

  // 3. Protected-path checks
  const protectedRoots = [
    "/",
    "/System",
    "/Library",
    "/Applications",
    "/usr",
    "/bin",
    "/sbin",
    "/var",
    "/private",
    "/Volumes",
  ];
  for (const root of protectedRoots) {
    if (realNewPath === root) {
      throw new ProjectRelinkError(`System directory is protected: ${root}`, "PROTECTED_PATH", 400);
    }
  }

  // Disallow inside .app bundles
  if (/\.app($|\/)/.test(realNewPath) || /\.app($|\/)/.test(newPath)) {
    throw new ProjectRelinkError("Application bundles cannot be used as project repositories", "PROTECTED_PATH", 400);
  }

  // Disallow inside active or base profile directories
  const home = homedir();
  const protectedDataCandidates = [
    dataDir,
    resolveDataDir(),
    process.env.FORGEORBIT_DATA_DIR,
    process.env.AGETOR_DATA_DIR,
    path.join(home, ".agetor"),
    path.join(home, "Library", "Application Support", "ForgeOrbit"),
    path.join(home, ".ssh"),
    path.join(home, ".codex"),
    path.join(home, ".claude"),
    path.join(home, ".config"),
  ];

  for (const candidate of protectedDataCandidates) {
    if (!candidate) continue;
    let realCandidate = candidate;
    try {
      realCandidate = realpathSync(candidate);
    } catch {
      /* not on disk */
    }
    if (isWithin(realCandidate, realNewPath)) {
      throw new ProjectRelinkError(`Selected path is protected: ${newPath}`, "PROTECTED_PATH", 400);
    }
  }

  // 4. Duplicate or conflicting project mapping detection
  interface OtherProjectRow { path: string; name: string }
  const otherProjects = db.query<OtherProjectRow, [string]>(
    "SELECT path, name FROM projects WHERE path != ?;",
  ).all(oldPath);

  for (const other of otherProjects) {
    if (path.resolve(other.path) === newPath) {
      throw new ProjectRelinkError(
        `Path is already assigned to project "${other.name}" (${other.path})`,
        "PROJECT_CONFLICT",
        409,
      );
    }
    let otherReal: string | null = null;
    try {
      otherReal = realpathSync(other.path);
    } catch {
      /* other project directory may not exist on disk */
    }
    if (otherReal && otherReal === realNewPath) {
      throw new ProjectRelinkError(
        `Directory already resolves to project "${other.name}" (${other.path})`,
        "PROJECT_CONFLICT",
        409,
      );
    }
  }

  return { oldPath, newPath, realNewPath };
}

function conflict(message: string): never {
  throw new ProjectRelinkError(message, "PROJECT_CONFLICT", 409);
}

/** The old directory is often already gone. Prove the original owner using
 * the same lexical and real roots as the board, then verify the replacement
 * against the post-move registry. Never let a missing subfolder silently
 * become the root project or leave it waiting for reuse of the old path. */
function taskMoves(db: Database, oldPath: string, newPath: string): Map<string, string> {
  const registry = db.query<{ path: string }, []>("SELECT path FROM projects").all().map(p => p.path);
  const previous = buildRoots(registry, nodeOwnershipFs);
  const next = buildRoots(registry.map(p => p === oldPath ? newPath : p), nodeOwnershipFs);
  const moves = new Map<string, string>();
  for (const { workdir } of db.query<{ workdir: string }, []>("SELECT DISTINCT workdir FROM tasks").all()) {
    const lexical = lexicalPath(workdir);
    if (!lexical) continue;
    const original = classifyOne(previous, workdir, nodeOwnershipFs);
    const source = isWithin(oldPath, lexical) ? lexical : nodeOwnershipFs.realpath(lexical);
    if (!source || !isWithin(oldPath, source)) {
      if (isWithin(newPath, lexical) || (source && isWithin(newPath, source))) {
        const future = classifyOne(next, workdir, nodeOwnershipFs);
        if (future.kind !== "owned" || future.projectPath === newPath) {
          conflict("The destination already contains tasks. Resolve their project ownership before relinking.");
        }
      }
      continue;
    }
    if (original.kind !== "owned") conflict(`Cannot verify the original owner of task folder: ${workdir}`);
    if (original.projectPath !== oldPath) {
      if (isWithin(oldPath, original.projectPath)) continue; // a nested registration is independent
      conflict(`Conflicting task ownership: ${workdir}`);
    }
    const replacement = path.join(newPath, path.relative(oldPath, source));
    const canonical = nodeOwnershipFs.realpath(replacement);
    const future = classifyOne(next, replacement, nodeOwnershipFs);
    if (!canonical || !nodeOwnershipFs.isDirectory(replacement) || !isWithin(newPath, canonical)
        || future.kind !== "owned" || future.projectPath !== newPath) {
      conflict(`Cannot verify task folder after the move. Check the directory and nested project registrations: ${replacement}`);
    }
    moves.set(workdir, replacement);
  }
  return moves;
}

function retirePathApprovals(db: Database, oldPath: string, newPath: string): void {
  const now = Date.now();
  // These approvals bind an exact directory. Never transfer them to a new
  // identity or leave them effective for a different project at the old path.
  if (db.query("SELECT 1 FROM improvement_activations WHERE scope='project' AND project_path IN (?,?) AND status='active'").get(oldPath, newPath)
      || db.query(`SELECT 1 FROM improvement_candidates WHERE scope='project' AND project_path IN (?,?)
        AND status IN ('observed','proposed','evaluating','evaluated','approved')`).get(oldPath, newPath)) {
    conflict("Roll back active project improvements and resolve pending improvement candidates before relinking.");
  }
  if (db.query("SELECT 1 FROM project_execution_batches WHERE project_path=? AND status IN ('approved','running','paused')").get(oldPath)
      || db.query("SELECT 1 FROM assignment_proposals WHERE project_path=? AND status='pending'").get(oldPath)) {
    conflict("Resolve pending assignments and stop active execution batches before relinking.");
  }
  // Policy digests cover exact project paths. Never rewrite one or silently
  // revoke a workspace policy that also governs unrelated projects.
  if (db.query(`SELECT 1 FROM autonomy_activations a
    JOIN autonomy_policies p ON p.id=a.policy_id AND p.revision=a.revision
    JOIN json_each(p.body_json, '$.projects') scope
    WHERE a.status IN ('active','paused') AND scope.value IN (?, ?) LIMIT 1`).get(oldPath, newPath)) {
    conflict("Revoke the autonomy policy covering this folder before relinking. For an import, revoke it in the source profile and export again.");
  }
  if (db.query("SELECT 1 FROM handsoff_runs WHERE project_path IN (?,?) AND finished_at IS NULL").get(oldPath, newPath)
      || db.query("SELECT 1 FROM project_permission_requests WHERE project_path IN (?,?) AND status='running'").get(oldPath, newPath)) {
    conflict("Finish or cancel the active project operation before relinking.");
  }
  if (db.query("SELECT 1 FROM project_permission_rules WHERE project_path=? AND revoked_at IS NULL").get(newPath)) {
    conflict("The destination has existing project permissions. Resolve them before relinking.");
  }
  if (db.query(`SELECT 1 FROM infra_plans WHERE project_path = ? AND state IN ('running','dispatched')`).get(oldPath)) {
    conflict("Finish or cancel the running infrastructure operation before relinking.");
  }
  // Digests, plans and audit records describe the original path. A new
  // location must never inherit an executable operation or a one-turn grant.
  db.run(`UPDATE infra_authorizations SET revoked_at = ?
    WHERE project_path = ? AND consumed_at IS NULL AND revoked_at IS NULL`, [now, oldPath]);
  db.run(`UPDATE infra_plans SET state = 'cancelled', updated_at = ?, failure_reason = 'Project moved. Prepare a new plan.'
    WHERE project_path = ? AND state IN ('configuration-verified', 'execution-authorized')`, [now, oldPath]);
  db.run(`UPDATE deployment_requests SET status = 'preflight_failed', approval_digest = NULL,
    execution_auth_digest = NULL, updated_at = ?, error_message = 'Project moved. Repeat preflight and approval.'
    WHERE project_path = ? AND status IN ('awaiting_owner','approved','dry_run_complete','dry_run_unsupported')`, [now, oldPath]);
  for (const table of ["knowledge_context_grants", "brain_context_grants", "browser_agent_grants", "native_computer_agent_grants"]) {
    db.run(`UPDATE ${table} SET status = 'revoked', settled_at = ? WHERE project_path = ? AND status = 'approved'`, [now, oldPath]);
  }
  for (const table of ["qc_recovery_grants", "review_test_authorizations"]) {
    db.run(`UPDATE ${table} SET status = 'invalidated', updated_at = ?
      WHERE project_path = ? AND status IN ('prepared','approved')`, [now, oldPath]);
  }
  db.run(`UPDATE pm_provider_recoveries SET status = 'cancelled', updated_at = ?
    WHERE project_path = ? AND status IN ('approved', 'applied')`, [now, oldPath]);
  db.run("UPDATE owner_trust_grants SET status='revoked' WHERE project_path=? AND status='issued'", [oldPath]);
  db.run(`UPDATE handsoff_launches SET status='released', updated_at=? WHERE status='reserved'
    AND authorization_id IN (SELECT id FROM handsoff_authorizations WHERE project_path=? AND status='active')`, [now, oldPath]);
  db.run("UPDATE handsoff_authorizations SET status='revoked', ended_at=? WHERE project_path=? AND status='active'", [now, oldPath]);
  db.run("UPDATE project_permission_requests SET status='expired' WHERE project_path=? AND status='pending'", [oldPath]);
  db.run("UPDATE project_permission_rules SET revoked_at=? WHERE project_path=? AND mode='allow' AND revoked_at IS NULL", [now, oldPath]);
}

function moveProjectRecords(db: Database, oldPath: string, newPath: string, brainIndex?: Database): void {
  // A publication waiting for acknowledgement must finish under the path
  // whose digest was recorded when the Owner approved it.
  if (db.query(`SELECT 1 FROM brain_approval_publications p
      JOIN brain_extraction_candidates c ON c.id=p.candidate_id
      WHERE p.published_at IS NULL AND c.scope_kind='project' AND c.scope_id=? LIMIT 1`).get(oldPath)) {
    conflict("A Brain approval is still being saved. Restart to finish it before relinking this project.");
  }
  // Proposal submissions also include the original scope in their request
  // digest. Hold the registry writer lock while checking both the live claim
  // and a receipt left behind by a writer that exited before finalization.
  const proposals = db.query<{ approval_request_id: string; approval_claim: string | null }, [string]>(
    `SELECT approval_request_id,approval_claim FROM brain_memory_proposals
     WHERE status='pending' AND scope_kind='project' AND scope_id=?`,
  ).all(oldPath);
  for (const proposal of proposals) {
    if (proposal.approval_claim !== null || (brainIndex && hasProposalPublication(brainIndex, proposal.approval_request_id))) {
      conflict("Finish the pending Brain proposal approval before relinking. For an import, finish it in the source profile and export again.");
    }
  }
  const tasks = taskMoves(db, oldPath, newPath);
  const active = db.query<{ workdir: string | null; employee: string | null; scope: string | null }, [string]>(
    `SELECT t.workdir, e.id AS employee, e.project_path AS scope FROM employee_task_assignments a
       LEFT JOIN tasks t ON t.id=a.task_id LEFT JOIN ai_employees e ON e.id=a.employee_id
      WHERE a.project_path=? AND a.status='active'`,
  ).all(oldPath);
  for (const row of active) {
    if (!row.workdir || !tasks.has(row.workdir) || !row.employee || row.scope !== oldPath) {
      conflict("Resolve the assignment whose project no longer matches its task or worker before relinking.");
    }
  }
  // Preserve measured history without letting a new occupant inherit its evidence.
  db.run(`INSERT OR IGNORE INTO relinked_improvement_observations (observation_id)
          SELECT id FROM improvement_observations WHERE project_path IN (?,?)`, [oldPath, newPath]);
  const beforeMeta = projectMetaKey(oldPath);
  const afterMeta = projectMetaKey(newPath);
  if (db.query("SELECT 1 FROM preferences WHERE key = ?").get(afterMeta)) {
    conflict("The destination already has project preferences. Resolve the conflict before relinking.");
  }
  const scopes = [
    ["knowledge_documents", "owner_id", "owner_kind='project'"],
    ["knowledge_inheritance_settings", "scope_id", "scope_kind='project'"],
    ["brain_extraction_candidates", "scope_id", "scope_kind='project'"],
    ["router_v2_policies", "scope_id", "1"],
  ] as const;
  for (const [table, key, scope] of scopes) {
    if (db.query(`SELECT 1 FROM ${table} WHERE ${scope} AND ${key}=? LIMIT 1`).get(newPath)) {
      conflict("The destination already contains project data. Resolve the conflict before relinking.");
    }
    db.run(`UPDATE ${table} SET ${key}=? WHERE ${scope} AND ${key}=?`, [newPath, oldPath]);
  }
  db.run("UPDATE preferences SET key=? WHERE key=?", [afterMeta, beforeMeta]);
  retirePathApprovals(db, oldPath, newPath);

  // Remember precisely the historical rows present at this move. Earlier
  // mappings follow the project via ON UPDATE CASCADE, even across A→B→C.
  db.run(`INSERT INTO project_relinked_activity (sequence_id, project_path)
    SELECT sequence_id, project_path FROM activity_events
    WHERE project_path=? AND sequence_id NOT IN (SELECT sequence_id FROM project_relinked_activity)`, [oldPath]);
  if (!db.query("UPDATE projects SET path=? WHERE path=? RETURNING path").get(newPath, oldPath)) {
    conflict("The project changed. Refresh the project list before relinking.");
  }
  for (const [before, after] of tasks) db.run("UPDATE tasks SET workdir=? WHERE workdir=?", [after, before]);

  // Both sides of a project-manager proposal must satisfy its scope CHECK in
  // the same statement. Immutable run snapshots and event payloads stay put.
  db.run(`UPDATE brain_memory_proposals SET
    source_project_path=CASE WHEN source_project_path=? THEN ? ELSE source_project_path END,
    scope_id=CASE WHEN scope_kind='project' AND scope_id=? THEN ? ELSE scope_id END
    WHERE source_project_path=? OR (scope_kind='project' AND scope_id=?)`, [oldPath, newPath, oldPath, newPath, oldPath, oldPath]);

  // Getters verify both the SQL scope and the root identity in serialized
  // plans. Only the live lookup key moves. Historical events and frozen
  // launch configurations remain byte-for-byte records of the original path.
  for (const table of ["project_manager_proposals", "project_execution_batches"]) {
    if (db.query(`SELECT 1 FROM ${table} WHERE project_path=? AND
        CASE WHEN json_valid(data) THEN json_extract(data,'$.projectPath') IS NOT ? ELSE 1 END`).get(oldPath, oldPath)) {
      conflict("Resolve inconsistent project plan records before relinking.");
    }
    db.run(`UPDATE ${table} SET data=json_set(data,'$.projectPath',?) WHERE project_path=?`, [newPath, oldPath]);
  }
  for (const table of [
    "employee_task_assignments", "assignment_proposals", "task_plan_queues", "improvement_fixtures",
    "cluster_project_memberships", "ai_employees", "project_managers", "project_rules",
    "environment_profiles", "infrastructure_project_links", "infrastructure_project_environments",
    "infrastructure_environment_links", "infra_bindings", "infra_task_gates", "project_account_preferences",
    "project_interviews", "project_manager_messages", "project_manager_proposals",
    "project_manager_decisions", "project_manager_executions", "project_execution_batches",
    "project_estimation", "portfolio_manager_delegations", "deployment_requests",
    "deployment_staging_integrations", "pm_orchestrated_workflows", "pm_orchestrated_batches",
    "recurring_templates", "recurring_occurrences", "project_handsoff_policies",
  ]) {
    if (db.query(`SELECT 1 FROM ${table} WHERE project_path = ? LIMIT 1`).get(newPath)) {
      conflict("The destination already has project records. Resolve the conflict before relinking.");
    }
    db.run(`UPDATE ${table} SET project_path = ? WHERE project_path = ?`, [newPath, oldPath]);
  }
  db.run("UPDATE infra_bindings SET depends_on_project_path=? WHERE depends_on_project_path=?", [newPath, oldPath]);
  db.run("UPDATE infra_task_gates SET upstream_project_path=? WHERE upstream_project_path=?", [newPath, oldPath]);
  db.run("UPDATE project_permission_rules SET project_path=? WHERE project_path=? AND mode='deny' AND revoked_at IS NULL", [newPath, oldPath]);

  if (db.query("PRAGMA foreign_key_check").get()) {
    throw new ProjectRelinkError("Foreign key integrity violation during relink.", "FOREIGN_KEY_VIOLATION", 500);
  }
}

/** Resume a committed project move before the registry or Brain is exposed.
 * An interrupted index transaction either rolled back in full or committed.
 * Accept only the recorded set of memories on one side of the move. */
export function recoverProjectRelink(db: Database, dataDir: string): void {
  if (!db.query("SELECT 1 FROM project_relink_recovery").get()) return;
  db.transaction(() => {
    const pending = db.query<{ old_path: string; new_path: string; memory_ids: string }, []>(
      "SELECT old_path, new_path, memory_ids FROM project_relink_recovery",
    ).get();
    if (!pending) return;
    const { old_path: from, new_path: to } = pending;
    const root = brainDirectory(dataDir);
    const blocked = "Cannot verify an interrupted project relink. Preserve the profile and restore the matching Brain files before retrying.";
    if (!db.query("SELECT 1 FROM projects WHERE path=?").get(to)
        || db.query("SELECT 1 FROM projects WHERE path=?").get(from)
        || !existsSync(path.join(root, "index.sqlite"))) conflict(blocked);
    const expected: string[] = JSON.parse(pending.memory_ids);
    if (!Array.isArray(expected) || !expected.length || new Set(expected).size !== expected.length) conflict(blocked);
    const brain = openBrainStore(root, { isRegistered: p => !!db.query("SELECT 1 FROM projects WHERE path=?").get(p) });
    try {
      const index = brain.db!;
      const ids = (folder: string) => index.query<{ id: string }, [string]>(
        "SELECT id FROM brain_memories WHERE scope_kind='project' AND scope_id=?",
      ).all(folder).map(row => row.id);
      const requireExact = (actual: readonly string[]) => {
        const seen = new Set(actual);
        if (seen.size !== expected.length || expected.some(id => !seen.has(id))) conflict(blocked);
      };
      if (ids(from).length) {
        // Compare under the writer lock before allowing the index commit.
        brain.rebindProjectScope(from, to, requireExact);
      }
      requireExact(ids(to));
      for (const id of expected) {
        if (brain.read(id).scope.id !== to) conflict(blocked);
      }
      db.run("DELETE FROM project_relink_recovery");
    } finally { brain.close(); }
  }).immediate();
}

export function relinkProject(
  input: RelinkProjectInput,
  deps: { db: Database; dataDir: string; brainStore?: BrainStore },
): RelinkProjectResult {
  const { db } = deps;
  const { oldPath, realNewPath: newPath } = validateProjectRelink(input.oldPath, input.newPath, db, deps.dataDir);
  if (oldPath === newPath) return { ok: true, oldPath, newPath, reboundBrainMemories: 0 };
  if (isWithin(oldPath, newPath) || isWithin(newPath, oldPath)) conflict("The old and new project folders overlap.");
  if (db.inTransaction) conflict("Finish the current transaction before relinking.");

  const brainDir = brainDirectory(deps.dataDir);
  const brain = deps.brainStore ?? (existsSync(path.join(brainDir, "index.sqlite"))
    ? openBrainStore(brainDir, { isRegistered: p => p === oldPath || p === newPath || !!db.query("SELECT 1 FROM projects WHERE path=?").get(p) })
    : undefined);
  let reboundBrainMemories = 0;
  let committed = false;
  try {
    db.run("PRAGMA foreign_keys = ON");
    db.run("BEGIN IMMEDIATE");
    if (db.query("SELECT 1 FROM project_relink_recovery").get()) conflict("Restart to finish the pending project relink first.");
    db.run("PRAGMA defer_foreign_keys = ON");
    moveProjectRecords(db, oldPath, newPath, brain?.db);
    // Commit the registry and the recovery receipt together, while Brain
    // still holds its write lock and can undo a rejected project commit.
    const commitProject = (ids: readonly string[]) => {
      if (ids.length) db.run("INSERT INTO project_relink_recovery VALUES (1, ?, ?, ?)", [oldPath, newPath, JSON.stringify(ids)]);
      db.run("COMMIT");
      committed = true;
      invalidateRegistry(db);
    };
    if (brain) reboundBrainMemories = brain.rebindProjectScope(oldPath, newPath, commitProject).reboundCount;
    else commitProject([]);
    if (!committed) conflict("Brain did not prepare the project move.");
    if (reboundBrainMemories) {
      db.run("DELETE FROM project_relink_recovery WHERE old_path=? AND new_path=?", [oldPath, newPath]);
    }
  } catch (error) {
    if (db.inTransaction) db.run("ROLLBACK");
    if (committed) conflict("Project moved. Restart to finish recovering its Brain memories before reusing the old folder.");
    throw error;
  } finally {
    if (!deps.brainStore) brain?.close();
  }
  return { ok: true, oldPath, newPath, reboundBrainMemories };
}
