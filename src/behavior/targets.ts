/**
 * Find the exported functions a turn changed, from the turn's git diff and a
 * light regex scan of each side. Functions added or removed in the turn are
 * listed with a skippedReason instead of being run.
 */
import { execFileSync } from "node:child_process";

const SOURCE_FILE = /\.(ts|js|mjs|cjs|tsx|jsx)$/;
const IGNORED_PATH = /(^|\/)(node_modules|dist|build|coverage|\.git)\//;
const DECL_RE =
  /^\s*export\s+(?:default\s+)?(?:(async)\s+)?(function\*?|class|const|let|var)\s+([A-Za-z0-9_$]+)/;
const DEFAULT_FN_RE = /^\s*export\s+default\s+(?:async\s+)?function\b/;

export interface ExportedFunction {
  name: string;
  kind: "function" | "class" | "const" | "let" | "var";
  isFunction: boolean;
  startLine: number;
  endLine: number;
  source: string;
}

function gitText(root: string, args: string[]): string {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 100 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return "";
  }
}

/** Strip string contents and line comments so braces in them are not counted. */
function scanLine(line: string, state: { quote: string | null }): string {
  let out = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? "";
    const next = line[i + 1] ?? "";
    if (state.quote !== null) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === state.quote) state.quote = null;
      continue;
    }
    if (c === "/" && next === "/") break;
    if (c === '"' || c === "'" || c === "`") {
      state.quote = c;
      out += " ";
      continue;
    }
    out += c;
  }
  return out;
}

/** Parse exported functions from a source file. */
export function parseExportedFunctions(source: string): Map<string, ExportedFunction> {
  const lines = source.split("\n");
  const found = new Map<string, ExportedFunction>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    let name: string;
    let kind: ExportedFunction["kind"];
    let header: string;
    const match = DECL_RE.exec(line);
    if (match !== null) {
      kind = match[2] as ExportedFunction["kind"];
      name = match[3] ?? "";
      header = match[0];
    } else if (DEFAULT_FN_RE.test(line)) {
      kind = "function";
      name = "default";
      header = line;
    } else {
      continue;
    }
    if (name === "" || found.has(name)) continue;

    // Find the end of the declaration.
    const quoteState: { quote: string | null } = { quote: null };
    let depth = 0;
    let started = false;
    let sawArrow = false;
    let endLine = i;
    const maxLine = Math.min(lines.length - 1, i + 400);
    for (let j = i; j <= maxLine; j++) {
      const cleaned = scanLine(lines[j] ?? "", quoteState);
      if (cleaned.includes("=>")) sawArrow = true;
      for (const c of cleaned) {
        if (c === "{") {
          depth++;
          started = true;
        } else if (c === "}") {
          depth--;
        }
      }
      endLine = j;
      const trimmed = cleaned.trimEnd();
      if (kind === "function" || kind === "class") {
        if (started && depth <= 0) break;
      } else {
        if (started && depth <= 0) {
          // Stop after the closing brace when the declaration ends there.
          if (/[;}]\s*$/.test(trimmed) || j === maxLine) break;
        } else if (!started && trimmed.endsWith(";")) {
          break;
        } else if (!started && sawArrow && /[;,]?\s*$/.test(trimmed) && j > i && trimmed !== "") {
          // An arrow expression body with no braces: keep going until ';'.
          if (trimmed.endsWith(";")) break;
        }
      }
    }

    const body = lines.slice(i, endLine + 1).join("\n");
    let isFunction = kind === "function";
    if (kind === "const" || kind === "let" || kind === "var") {
      const eq = body.indexOf("=");
      const rhs = eq === -1 ? "" : body.slice(eq + 1);
      const arrow = rhs.indexOf("=>");
      const firstBrace = rhs.indexOf("{");
      const fnKeyword = /^\s*(?:async\s+)?function\b/.test(rhs);
      isFunction = fnKeyword || (arrow !== -1 && (firstBrace === -1 || arrow < firstBrace));
    }
    found.set(name, {
      name,
      kind,
      isFunction,
      startLine: i + 1,
      endLine: endLine + 1,
      source: body,
    });
    i = endLine;
    void header;
  }
  return found;
}

interface LineChange {
  oldLines: Set<number>;
  newLines: Set<number>;
}

function parseDiffLines(diff: string): LineChange {
  const oldLines = new Set<number>();
  const newLines = new Set<number>();
  let oldNo = 0;
  let newNo = 0;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk !== null) {
      oldNo = Number.parseInt(hunk[1] ?? "0", 10);
      newNo = Number.parseInt(hunk[2] ?? "0", 10);
      continue;
    }
    if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("diff ") || line.startsWith("index ")) {
      continue;
    }
    if (line.startsWith("-")) {
      oldLines.add(oldNo);
      oldNo++;
    } else if (line.startsWith("+")) {
      newLines.add(newNo);
      newNo++;
    } else if (line.startsWith(" ")) {
      oldNo++;
      newNo++;
    }
  }
  return { oldLines, newLines };
}

function touches(startLine: number, endLine: number, lines: Set<number>): boolean {
  for (let line = startLine; line <= endLine; line++) {
    if (lines.has(line)) return true;
  }
  return false;
}

export interface ChangedFunction {
  file: string;
  name: string;
  existsBefore: boolean;
  existsAfter: boolean;
  beforeSource: string | null;
  afterSource: string | null;
  /** Set when the function exists on only one side and is not run. */
  skippedReason?: string;
}

export interface TargetScan {
  functions: ChangedFunction[];
}

export function isRunnable(fn: ChangedFunction): boolean {
  return fn.skippedReason === undefined && fn.existsBefore && fn.existsAfter;
}

/** List changed exported functions in .ts/.js files between two git trees. */
export function scanTargets(root: string, beforeTree: string, afterTree: string): TargetScan {
  if (beforeTree === afterTree) return { functions: [] };
  const changedFiles = gitText(root, ["diff-tree", "-r", "--name-only", "--no-commit-id", beforeTree, afterTree])
    .split("\n")
    .map((line) => line.trim())
    .filter((path) => path !== "" && SOURCE_FILE.test(path) && !IGNORED_PATH.test(path) && !path.endsWith(".d.ts"));

  const functions: ChangedFunction[] = [];
  for (const file of changedFiles) {
    const diff = gitText(root, ["diff", "-U0", beforeTree, afterTree, "--", file]);
    if (diff.trim() === "") continue;
    const changed = parseDiffLines(diff);
    const beforeText = gitText(root, ["show", `${beforeTree}:${file}`]);
    const afterText = gitText(root, ["show", `${afterTree}:${file}`]);
    const before = parseExportedFunctions(beforeText);
    const after = parseExportedFunctions(afterText);

    for (const [name, fn] of after) {
      if (!fn.isFunction) continue;
      const old = before.get(name);
      const newTouched = touches(fn.startLine, fn.endLine, changed.newLines);
      const oldTouched =
        old !== undefined && old.isFunction && touches(old.startLine, old.endLine, changed.oldLines);
      if (!newTouched && !oldTouched) continue;
      if (old === undefined || !old.isFunction) {
        functions.push({
          file,
          name,
          existsBefore: false,
          existsAfter: true,
          beforeSource: null,
          afterSource: fn.source,
          skippedReason: "added in this turn",
        });
      } else {
        functions.push({
          file,
          name,
          existsBefore: true,
          existsAfter: true,
          beforeSource: old.source,
          afterSource: fn.source,
        });
      }
    }
    for (const [name, fn] of before) {
      if (!fn.isFunction) continue;
      if (after.has(name) && after.get(name)?.isFunction === true) continue;
      if (!touches(fn.startLine, fn.endLine, changed.oldLines)) continue;
      functions.push({
        file,
        name,
        existsBefore: true,
        existsAfter: false,
        beforeSource: fn.source,
        afterSource: null,
        skippedReason: "removed in this turn",
      });
    }
  }
  functions.sort((a, b) => (a.file === b.file ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.file < b.file ? -1 : 1));
  return { functions };
}
