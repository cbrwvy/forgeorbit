// The filesystem resolver is also used when relinking inactive profiles.
// Keep the active database and its cache out of that path.
import path from "node:path";
import { dataDir, projects, tasks } from "./db.ts";
import type { Task } from "../shared/types.ts";
import {
  buildRoots, classifyOne, isWithin, lexicalPath, nodeOwnershipFs,
  type OwnershipFs, type Roots, type TaskOwnership,
} from "./project-workdir.ts";
export {
  classifyWorkdir, classifyWorkdirs, isWithin, lexicalPath, nodeOwnershipFs, worktreeMainPath,
  type AmbiguousWorkdir, type OwnershipFs, type TaskOwnership, type WorkdirOwnership,
} from "./project-workdir.ts";

/* ────────────────────────────────────────────────────────────────────────── *
 * The registry-bound contract.
 * ────────────────────────────────────────────────────────────────────────── */

const CACHE_TTL_MS = 2000;

interface Cache {
  version: number;
  at: number;
  roots: Roots;
  results: Map<string, TaskOwnership>;
}

let cache: Cache | null = null;

function freshRoots(): Roots {
  return buildRoots(projects.list().map((project) => project.path), nodeOwnershipFs);
}

function cachedRoots(now: number): Cache {
  const version = projects.version();
  if (!cache || cache.version !== version || now - cache.at > CACHE_TTL_MS) {
    cache = { version, at: now, roots: freshRoots(), results: new Map() };
  }
  return cache;
}

/** Ownership of one workdir. `fresh` skips the cache (writes, launches). */
export function ownershipOf(workdir: string, opts: { fresh?: boolean } = {}): TaskOwnership {
  if (opts.fresh) return classifyOne(freshRoots(), workdir, nodeOwnershipFs);
  const current = cachedRoots(Date.now());
  let result = current.results.get(workdir);
  if (!result) {
    result = classifyOne(current.roots, workdir, nodeOwnershipFs);
    current.results.set(workdir, result);
  }
  return result;
}

export function ownerProjectOf(workdir: string, opts: { fresh?: boolean } = {}): string | null {
  const result = ownershipOf(workdir, opts);
  return result.kind === "owned" ? result.projectPath : null;
}

/**
 * Per-snapshot fresh ownership resolver: inspects project roots cleanly once
 * and memoizes distinct workdirs within the synchronous pass, avoiding O(P*T)
 * redundant root scans across multi-project / multi-task listings.
 */
export function createFreshOwnershipResolver(
  fs: OwnershipFs = nodeOwnershipFs,
): (workdir: string) => TaskOwnership {
  const roots = buildRoots(projects.list().map((project) => project.path), fs);
  const seen = new Map<string, TaskOwnership>();
  return (workdir: string) => {
    let result = seen.get(workdir);
    if (!result) {
      result = classifyOne(roots, workdir, fs);
      seen.set(workdir, result);
    }
    return result;
  };
}

export function taskInProject(task: Pick<Task, "workdir">, projectPath: string, opts: { fresh?: boolean } = {}): boolean {
  return ownerProjectOf(task.workdir, opts) === projectPath;
}

/** Board tasks (no pipeline steps) that belong to the project. */
export function projectTasks(projectPath: string, opts: { fresh?: boolean; list?: Task[] } = {}): Task[] {
  return (opts.list ?? tasks.list()).filter((task) => !task.pipelineParentId && taskInProject(task, projectPath, opts));
}

/** Every distinct workdir attributed to the project, the project path first.
 *  Feeds the SQL helpers that filter by `workdir IN (…)`. */
export function projectWorkdirs(projectPath: string, list: Pick<Task, "workdir">[] = tasks.list()): string[] {
  const out = [projectPath];
  for (const task of list) {
    if (!out.includes(task.workdir) && ownerProjectOf(task.workdir) === projectPath) out.push(task.workdir);
  }
  return out;
}

/** Derived fields the task routes add to a task (never stored). */
export function ownershipFields(workdir: string): { ownerProjectPath: string | null; projectOwnership: TaskOwnershipKind } {
  const result = ownershipOf(workdir);
  return {
    ownerProjectPath: result.kind === "owned" ? result.projectPath : null,
    projectOwnership: result.kind === "owned" ? result.via : result.kind === "ambiguous" ? "ambiguous" : result.reason === "symlink-escape" ? "symlink-escape" : "unattributed",
  };
}

export type TaskOwnershipKind = "exact" | "subfolder" | "worktree" | "ambiguous" | "symlink-escape" | "unattributed";

export type LaunchScopeCode = "task-outside-project" | "ownership-ambiguous" | "symlink-escape" | "workdir-missing" | "foreign-worktree" | "pipeline-step";

/**
 * The server-side check before a project-scoped launch (supervised
 * execution, batches): the task belongs to this project now (fresh), its
 * folder exists and really lies in the project, and a recorded worktree is
 * this task's own under the data dir — never another task's or a foreign
 * checkout.
 */
export function verifyLaunchScope(
  task: Pick<Task, "id" | "workdir" | "worktreePath" | "pipelineParentId">,
  projectPath: string,
  fs: OwnershipFs = nodeOwnershipFs,
): { ok: true } | { ok: false; code: LaunchScopeCode; reason: string } {
  if (task.pipelineParentId) return { ok: false, code: "pipeline-step", reason: "A pipeline step is started by its pipeline, not here." };
  const ownership = classifyOne(buildRoots(projects.list().map((project) => project.path), fs), task.workdir, fs);
  if (ownership.kind === "ambiguous") {
    return { ok: false, code: "ownership-ambiguous", reason: `The task's folder can't be attributed to one project: ${ownership.reason}` };
  }
  if (ownership.kind === "unattributed") {
    return ownership.reason === "symlink-escape"
      ? { ok: false, code: "symlink-escape", reason: "The task's folder resolves outside the project through a symlink." }
      : { ok: false, code: "task-outside-project", reason: "The task's folder is not part of this project." };
  }
  if (ownership.projectPath !== projectPath) {
    return { ok: false, code: "task-outside-project", reason: "The task belongs to another project." };
  }
  if (!fs.realpath(lexicalPath(task.workdir) ?? task.workdir)) {
    return { ok: false, code: "workdir-missing", reason: `The task's folder ${task.workdir} doesn't exist.` };
  }
  if (task.worktreePath) {
    const root = path.join(dataDir, "worktrees");
    const own = path.join(root, task.id);
    const lexical = lexicalPath(task.worktreePath);
    const canonical = lexical ? fs.realpath(lexical) : null;
    const canonicalOwn = (fs.realpath(root) ?? root) + path.sep + task.id;
    if (!lexical || !isWithin(own, lexical) || (canonical != null && !isWithin(canonicalOwn, canonical))) {
      return { ok: false, code: "foreign-worktree", reason: "The task's recorded worktree is not its own worktree." };
    }
  }
  return { ok: true };
}

export const __testing = {
  clearCache(): void {
    cache = null;
  },
};
