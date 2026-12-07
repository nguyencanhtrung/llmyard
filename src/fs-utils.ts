import { mkdirSync, realpathSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
  const raw = explicit ?? process.env["LLMYARD_HOME"] ?? join(homedir(), ".llmyard");
  return canonicalPath(raw);
}

/** Write a file atomically via a sibling temporary file and rename. */
export function atomicWriteFile(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp.${process.pid}.${randomBytes(6).toString("hex")}`);
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}
