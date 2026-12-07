import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";

/** Expand leading `~` or `~/` against the user's home directory. */
export function expandHome(inputPath: string): string {
  if (inputPath === "~") return homedir();
  if (inputPath.startsWith("~/")) {
    return join(homedir(), inputPath.slice(2));
  }
  return inputPath;
}

/** Resolve path via realpath if it exists, otherwise path.resolve. */
export function canonicalPath(inputPath: string): string {
  const abs = resolve(expandHome(inputPath));
  if (existsSync(abs)) {
    return realpathSync(abs);
  }
  return abs;
}

/** Resolve Yard root from explicit flag, $LLMYARD_HOME, or ~/.llmyard. */
export function resolveYardHome(explicit?: string): string {
  const raw = explicit || process.env["LLMYARD_HOME"] || join(homedir(), ".llmyard");
  return canonicalPath(raw);
}

/**
 * Resolve a path component-by-component following symlinks physically (matching kernel namei),
 * including dangling symlinks and `..` segments following a symlinked directory.
 */
export function resolveSymlinkTarget(filePath: string): string {
  const abs = resolve(filePath);
  const parsed = parse(abs);
  const root = parsed.root || sep;
  const queue = abs.slice(root.length).split(sep).filter(Boolean);
  const resolved: string[] = [];
  let hops = 0;

  while (queue.length > 0) {
    const seg = queue.shift()!;
    if (seg === "." || seg === "") continue;
    if (seg === "..") {
      resolved.pop();
      continue;
    }

    resolved.push(seg);
    const candidate = join(root, ...resolved);
    const st = lstatSync(candidate, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) {
      hops += 1;
      if (hops > 40) {
        throw new Error(`Too many symlink levels resolving ${filePath}`);
      }
      const linkTarget = readlinkSync(candidate);
      const linkParts = linkTarget.split(/[\\/]/).filter(Boolean);
      if (isAbsolute(linkTarget)) {
        resolved.length = 0;
      } else {
        resolved.pop();
      }
      queue.unshift(...linkParts);
    }
  }

  return join(root, ...resolved);
}

/** Write a file atomically via a sibling temp file, preserving symlinks and file mode. */
export function atomicWriteFile(filePath: string, content: string): void {
  const target = resolveSymlinkTarget(filePath);
  const existingMode = existsSync(target) ? statSync(target).mode & 0o7777 : null;
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp.${process.pid}.${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tmp, content, "utf8");
    if (existingMode !== null) {
      chmodSync(tmp, existingMode);
    }
    renameSync(tmp, target);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

/** Check whether target path is equal to or inside root path. */
export function isPathInside(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Check whether an executable command exists on PATH. */
export function isCommandOnPath(name: string): boolean {
  const pathEnv = process.env["PATH"] ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      // continue searching
    }
  }
  return false;
}
