import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { atomicWriteFile } from "./fs-utils.js";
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
  if (!existsSync(filePath)) return "missing";
  const text = readFileSync(filePath, "utf8");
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

/** Idempotently insert or replace the llmyard managed block in a file. */
export function upsertManagedBlock(filePath: string): "created" | "updated" | "unchanged" {
  if (!existsSync(filePath)) {
    atomicWriteFile(filePath, `${MANAGED_BLOCK}\n`);
    return "created";
  }

  const text = readFileSync(filePath, "utf8");
  let blocks: Array<{ start: number; end: number }>;
  try {
    blocks = findBlocks(text);
  } catch {
    throw new Error(`Malformed managed block in ${filePath}: missing closing ${MANAGED_BLOCK_END}`);
  }

  if (blocks.length === 0) {
    const trimmed = text.trimEnd();
    const next = trimmed.length === 0 ? `${MANAGED_BLOCK}\n` : `${trimmed}\n\n${MANAGED_BLOCK}\n`;
    atomicWriteFile(filePath, next);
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
  atomicWriteFile(filePath, next);
  return "updated";
}

/** Remove the managed block from a file, unlinking if nothing else remains. */
export function removeManagedBlock(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  const text = readFileSync(filePath, "utf8");
  let blocks: Array<{ start: number; end: number }>;
  try {
    blocks = findBlocks(text);
  } catch {
    throw new Error(`Malformed managed block in ${filePath}: missing closing ${MANAGED_BLOCK_END}`);
  }
  if (blocks.length === 0) return false;

  let next = text;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!;
    next = `${next.slice(0, b.start)}${next.slice(b.end)}`;
  }

  const cleaned = next.replace(/\n{3,}/g, "\n\n").trim();
  if (cleaned.length === 0) {
    unlinkSync(filePath);
  } else {
    atomicWriteFile(filePath, `${cleaned}\n`);
  }
  return true;
}
