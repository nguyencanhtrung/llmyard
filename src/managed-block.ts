import { existsSync, lstatSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { atomicWriteFile, resolveSymlinkTarget } from "./fs-utils.js";
import { MANAGED_BLOCK, MANAGED_BLOCK_END, MANAGED_BLOCK_START } from "./types.js";

export type BlockState = "ok" | "missing" | "duplicate" | "mismatch" | "malformed";

function findBlocks(text: string): Array<{ start: number; end: number }> {
  const blocks: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf(MANAGED_BLOCK_START, cursor);
    if (start === -1) break;
    const endIdx = text.indexOf(MANAGED_BLOCK_END, start + MANAGED_BLOCK_START.length);
    if (endIdx === -1) {
      throw new Error("malformed");
    }
    blocks.push({ start, end: endIdx + MANAGED_BLOCK_END.length });
    cursor = endIdx + MANAGED_BLOCK_END.length;
  }
  return blocks;
}

/** Inspect managed block state inside an entrypoint file. */
export function inspectManagedBlock(filePath: string): BlockState {
  const targetPath = resolveSymlinkTarget(filePath);
  if (!existsSync(targetPath)) return "missing";
  if (statSync(targetPath).isDirectory()) {
    throw new Error(`Entrypoint ${filePath} is a directory`);
  }
  const text = readFileSync(targetPath, "utf8");
  let blocks: Array<{ start: number; end: number }>;
  try {
    blocks = findBlocks(text);
  } catch {
    return "malformed";
  }
  if (blocks.length === 0) return "missing";
  if (blocks.length > 1) return "duplicate";
  const only = blocks[0]!;
  const slice = text.slice(only.start, only.end);
  return slice === MANAGED_BLOCK ? "ok" : "mismatch";
}

/** Report what upsertManagedBlock would do without touching the file. */
export function previewManagedBlockUpsert(filePath: string): "create" | "update" | "unchanged" {
  const targetPath = resolveSymlinkTarget(filePath);
  if (!existsSync(targetPath)) return "create";
  if (statSync(targetPath).isDirectory()) {
    throw new Error(`Entrypoint ${filePath} is a directory`);
  }
  const text = readFileSync(targetPath, "utf8");
  let blocks: Array<{ start: number; end: number }>;
  try {
    blocks = findBlocks(text);
  } catch {
    throw new Error(`Malformed managed block in ${filePath}: missing closing ${MANAGED_BLOCK_END}`);
  }
  if (blocks.length === 0) return "update";
  if (blocks.length > 1) {
    throw new Error(`Duplicate managed blocks found in ${filePath}`);
  }
  return text.slice(blocks[0]!.start, blocks[0]!.end) === MANAGED_BLOCK ? "unchanged" : "update";
}

/** Idempotently insert or replace the llmyard managed block in a file. */
export function upsertManagedBlock(filePath: string): "created" | "updated" | "unchanged" {
  const targetPath = resolveSymlinkTarget(filePath);
  if (!existsSync(targetPath)) {
    atomicWriteFile(targetPath, `${MANAGED_BLOCK}\n`);
    return "created";
  }
  if (statSync(targetPath).isDirectory()) {
    throw new Error(`Entrypoint ${filePath} is a directory`);
  }

  const text = readFileSync(targetPath, "utf8");
  let blocks: Array<{ start: number; end: number }>;
  try {
    blocks = findBlocks(text);
  } catch {
    throw new Error(`Malformed managed block in ${filePath}: missing closing ${MANAGED_BLOCK_END}`);
  }

  if (blocks.length === 0) {
    const trimmed = text.trimEnd();
    const next = trimmed.length === 0 ? `${MANAGED_BLOCK}\n` : `${trimmed}\n\n${MANAGED_BLOCK}\n`;
    atomicWriteFile(targetPath, next);
    return "updated";
  }

  if (blocks.length > 1) {
    throw new Error(`Duplicate managed blocks found in ${filePath}`);
  }

  const only = blocks[0]!;
  if (text.slice(only.start, only.end) === MANAGED_BLOCK) {
    return "unchanged";
  }

  const next = `${text.slice(0, only.start)}${MANAGED_BLOCK}${text.slice(only.end)}`;
  atomicWriteFile(targetPath, next);
  return "updated";
}

interface BlockRemovalPlan {
  targetPath: string;
  isSymlink: boolean;
  next: string;
  /** True when nothing but the managed block was in the file. */
  empty: boolean;
}

function planManagedBlockRemoval(filePath: string): BlockRemovalPlan | null {
  const isSymlink = lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  const targetPath = resolveSymlinkTarget(filePath);
  if (!existsSync(targetPath)) return null;
  if (statSync(targetPath).isDirectory()) {
    throw new Error(`Entrypoint ${filePath} is a directory`);
  }
  const text = readFileSync(targetPath, "utf8");

  let blocks: Array<{ start: number; end: number }>;
  try {
    blocks = findBlocks(text);
  } catch {
    throw new Error(`Malformed managed block in ${filePath}: missing closing ${MANAGED_BLOCK_END}`);
  }
  if (blocks.length === 0) return null;

  let next = text;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!;
    let start = b.start;
    let end = b.end;
    if (end < next.length && next[end] === "\n") {
      end += 1;
    }
    const hasBefore = start > 0;
    const hasAfter = end < next.length;
    if (hasBefore && hasAfter) {
      // Keep a single blank-line separator (\n\n) between preceding and following user content.
      while (start > 2 && next[start - 1] === "\n" && next[start - 2] === "\n" && next[start - 3] === "\n") {
        start -= 1;
      }
    } else {
      while (start > 0 && next[start - 1] === "\n") {
        start -= 1;
      }
    }
    next = `${next.slice(0, start)}${next.slice(end)}`;
  }
  return { targetPath, isSymlink, next, empty: next.trim().length === 0 };
}

/** Report what removeManagedBlock would do without touching the file. */
export function previewManagedBlockRemoval(filePath: string): "none" | "edit" | "delete" {
  const plan = planManagedBlockRemoval(filePath);
  if (!plan) return "none";
  return plan.empty && !plan.isSymlink ? "delete" : "edit";
}

/** Remove only the managed block and its immediate surrounding separator, preserving symlinks and user formatting. */
export function removeManagedBlock(filePath: string): boolean {
  const plan = planManagedBlockRemoval(filePath);
  if (!plan) return false;
  if (plan.empty) {
    if (plan.isSymlink) {
      atomicWriteFile(plan.targetPath, "");
    } else {
      unlinkSync(plan.targetPath);
    }
  } else {
    atomicWriteFile(plan.targetPath, plan.next.endsWith("\n") ? plan.next : `${plan.next}\n`);
  }
  return true;
}
