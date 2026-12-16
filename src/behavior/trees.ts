/**
 * Materialize the before and after trees of a turn into two temp directories,
 * so the harness can load modules from each side without touching the user's
 * working tree.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface MaterializedTrees {
  beforeDir: string;
  afterDir: string;
  cleanup: () => void;
}

/** Extract a git tree (or commit) into `destDir`. */
function extractTree(root: string, treeish: string, destDir: string): void {
  const archive = execFileSync("git", ["archive", treeish], {
    cwd: root,
    maxBuffer: 200 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const untar = spawnSync("tar", ["-x", "-C", destDir], {
    input: archive,
    stdio: ["pipe", "ignore", "pipe"],
  });
  if (untar.status !== 0) {
    const message = untar.stderr?.toString("utf8").trim() ?? "tar failed";
    throw new Error(`Could not extract tree ${treeish}: ${message}`);
  }
}

function linkNodeModules(root: string, destDir: string): void {
  const modules = join(root, "node_modules");
  if (existsSync(modules) && !existsSync(join(destDir, "node_modules"))) {
    symlinkSync(modules, join(destDir, "node_modules"), "dir");
  }
}

/**
 * Create two temp dirs holding the before and after trees. The repo's
 * node_modules is symlinked into each so modules can resolve dependencies.
 * Always call cleanup() in a finally block.
 */
export function materializeTrees(
  root: string,
  beforeTree: string,
  afterTree: string,
): MaterializedTrees {
  const beforeDir = mkdtempSync(join(tmpdir(), "assay-before-"));
  const afterDir = mkdtempSync(join(tmpdir(), "assay-after-"));
  const cleanup = (): void => {
    for (const dir of [beforeDir, afterDir]) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best effort.
      }
    }
  };
  try {
    extractTree(root, beforeTree, beforeDir);
    extractTree(root, afterTree, afterDir);
    linkNodeModules(root, beforeDir);
    linkNodeModules(root, afterDir);
  } catch (error) {
    cleanup();
    throw error;
  }
  return { beforeDir, afterDir, cleanup };
}
