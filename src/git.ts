import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The empty tree object, used to diff the first checkpoint against nothing. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function isGitRepo(cwd: string): boolean {
  try {
    git(cwd, ["rev-parse", "--git-dir"]);
    return true;
  } catch {
    return false;
  }
}

export function gitRoot(cwd: string): string | null {
  try {
    const root = git(cwd, ["rev-parse", "--show-toplevel"]);
    return root === "" ? null : root;
  } catch {
    return null;
  }
}

/** The current HEAD commit, or null in a repo with no commits yet. */
export function headCommit(cwd: string): string | null {
  try {
    const head = git(cwd, ["rev-parse", "--verify", "HEAD"]);
    return head === "" ? null : head;
  } catch {
    return null;
  }
}

/** The checkpoint `assay init` took after writing its own files, if any. */
export function baselineCommit(cwd: string): string | null {
  try {
    const commit = git(cwd, ["rev-parse", "--verify", "refs/assay/0"]);
    return commit === "" ? null : commit;
  } catch {
    return null;
  }
}

export interface Checkpoint {
  commit: string;
  tree: string;
}

/**
 * Capture the whole working tree (tracked and untracked, minus gitignored
 * files) as a commit on a hidden ref, without touching the user's index or
 * working tree. The index is built in a temporary file, so the user's own
 * staging area is never modified.
 */
export function createCheckpoint(
  cwd: string,
  turn: number,
  parentCommit: string | null,
  message = `assay turn ${turn}`,
): Checkpoint {
  const dir = mkdtempSync(join(tmpdir(), "assay-index-"));
  const indexFile = join(dir, "index");
  try {
    const env = { GIT_INDEX_FILE: indexFile };
    git(cwd, ["add", "-A"], env);
    const tree = git(cwd, ["write-tree"], env);
    const commitArgs = ["commit-tree", tree, "-m", message];
    if (parentCommit !== null) commitArgs.push("-p", parentCommit);
    const commit = git(cwd, commitArgs);
    git(cwd, ["update-ref", `refs/assay/${turn}`, commit]);
    return { commit, tree };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface FileChange {
  path: string;
  added: number;
  removed: number;
}

export interface DiffStat {
  files: FileChange[];
  linesAdded: number;
  linesRemoved: number;
}

const EMPTY_DIFF: DiffStat = { files: [], linesAdded: 0, linesRemoved: 0 };

/** Diff two checkpoint commits (or a tree) and count changed lines per file. */
export function diffCheckpoints(cwd: string, fromCommit: string | null, toCommit: string): DiffStat {
  const from = fromCommit ?? EMPTY_TREE;
  if (from === toCommit) return EMPTY_DIFF;
  let out: string;
  try {
    out = git(cwd, ["diff-tree", "-r", "--no-commit-id", "--numstat", from, toCommit]);
  } catch {
    return EMPTY_DIFF;
  }
  const files: FileChange[] = [];
  let linesAdded = 0;
  let linesRemoved = 0;
  for (const line of out.split("\n")) {
    if (line.trim() === "") continue;
    const [addedRaw, removedRaw, ...pathParts] = line.split("\t");
    const path = pathParts.join("\t");
    if (path === "") continue;
    const added = addedRaw === "-" ? 0 : Number.parseInt(addedRaw ?? "0", 10) || 0;
    const removed = removedRaw === "-" ? 0 : Number.parseInt(removedRaw ?? "0", 10) || 0;
    files.push({ path, added, removed });
    linesAdded += added;
    linesRemoved += removed;
  }
  return { files, linesAdded, linesRemoved };
}
