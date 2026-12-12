import { randomBytes } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, matchesGlob } from "node:path";
import { Document, parseDocument } from "yaml";
import { atomicWriteFile } from "./fs-utils.js";
import { listLocalBranches } from "./git.js";
import type {
  DecisionRecord,
  DecisionResumeItem,
  DecisionResumeSummary,
  DecisionStatus,
  DoctorFinding,
} from "./types.js";

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
export const DECISION_FILENAME_RE = /^(\d{8})-([a-z2-7]{6})-[a-z0-9-]+\.md$/;
const VALID_STATUSES = new Set<DecisionStatus>(["proposed", "accepted", "rejected"]);

export interface ParsedDecisionRaw {
  frontmatterRaw: string;
  body: string;
  record: Omit<DecisionRecord, "superseded_by">;
}

export interface LoadedDecisions {
  records: DecisionRecord[];
  active: DecisionRecord[];
  parseErrors: Array<{ file: string; message: string }>;
  syncConflicts: string[];
  ignoredFiles: string[];
}

/** Format a Date (default now) as YYYYMMDD and YYYY-MM-DD in UTC. */
export function formatDecisionDates(now = new Date()): { compact: string; iso: string } {
  const iso = now.toISOString().slice(0, 10);
  const compact = iso.replaceAll("-", "");
  return { compact, iso };
}

/** Generate a random 6-character base32 token. */
export function randomBase32Token(length = 6): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += BASE32_ALPHABET[bytes[i]! % BASE32_ALPHABET.length]!;
  }
  return out;
}

/** Slugify a decision title into a safe lowercase filename suffix. */
export function slugifyDecisionTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return slug || "decision";
}

/**
 * Create a new decision file atomically using temp-file + link() + unlink(),
 * retrying with a fresh 6-char base32 token on EEXIST.
 */
export function createDecisionFile(
  decisionsDir: string,
  title: string,
  renderContent: (id: string) => string,
  now = new Date(),
  tokenGenerator: () => string = () => randomBase32Token(6),
): { id: string; filePath: string } {
  mkdirSync(decisionsDir, { recursive: true });
  const { compact } = formatDecisionDates(now);
  const slug = slugifyDecisionTitle(title);

  for (let attempt = 0; attempt < 16; attempt++) {
    const token = tokenGenerator();
    const id = `${compact}-${token}`;
    const target = join(decisionsDir, `${id}-${slug}.md`);
    const tmp = join(decisionsDir, `.tmp.${process.pid}.${randomBytes(6).toString("hex")}`);
    const content = renderContent(id);
    try {
      writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
      linkSync(tmp, target);
      return { id, filePath: target };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") {
        continue;
      }
      throw err;
    } finally {
      try {
        unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
    }
  }
  throw new Error("Failed to allocate unique decision ID after 16 attempts");
}

/** Split markdown into frontmatter YAML text and body (preserving body byte-for-byte). */
function splitFrontmatter(raw: string): { frontmatterRaw: string; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(\r?\n[\s\S]*)?$/);
  if (!match) {
    throw new Error("Missing or malformed YAML frontmatter");
  }
  return {
    frontmatterRaw: match[1]!,
    body: match[2] ?? "",
  };
}

function extractSection(body: string, heading: string): string | null {
  const re = new RegExp(`^##\\s+${heading}\\s*\\r?\\n([\\s\\S]*?)(?=^##\\s+|(?![\\s\\S]))`, "m");
  const m = body.match(re);
  if (!m) return null;
  const trimmed = m[1]!.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => (typeof v === "string" ? v.trim() : String(v ?? "").trim()))
    .filter((v) => v.length > 0);
}

/**
 * Parse a decision markdown file with a lenient frontmatter parser:
 * unknown keys are ignored so newer schema fields remain compatible.
 */
export function parseDecisionMarkdown(filePath: string, raw: string): ParsedDecisionRaw {
  const { frontmatterRaw, body } = splitFrontmatter(raw);
  const doc = parseDocument(frontmatterRaw);
  if (doc.errors.length > 0) {
    throw new Error(`Invalid YAML frontmatter: ${doc.errors[0]!.message}`);
  }
  const obj = doc.toJS();
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("Frontmatter must be a YAML mapping");
  }
  const data = obj as Record<string, unknown>;

  const id = typeof data["id"] === "string" ? data["id"].trim() : "";
  const title = typeof data["title"] === "string" ? data["title"].trim() : "";
  const statusRaw = typeof data["status"] === "string" ? data["status"].trim() : "";
  if (!id) throw new Error("Missing required field: id");
  if (!title) throw new Error("Missing required field: title");
  if (!VALID_STATUSES.has(statusRaw as DecisionStatus)) {
    throw new Error(`Invalid status "${statusRaw}" (expected proposed | accepted | rejected)`);
  }

  const area =
    typeof data["area"] === "string" && data["area"].trim().length > 0
      ? data["area"].trim()
      : null;
  const created =
    typeof data["created"] === "string" && data["created"].trim().length > 0
      ? data["created"].trim()
      : null;
  const statusChanged =
    typeof data["status_changed"] === "string" && data["status_changed"].trim().length > 0
      ? data["status_changed"].trim()
      : null;
  const originBranch =
    typeof data["origin_branch"] === "string" && data["origin_branch"].trim().length > 0
      ? data["origin_branch"].trim()
      : null;
  const originHead =
    typeof data["origin_head"] === "string" && data["origin_head"].trim().length > 0
      ? data["origin_head"].trim()
      : null;

  const why = extractSection(body, "Why") ?? "";
  const rejected = extractSection(body, "Rejected Alternatives");

  return {
    frontmatterRaw,
    body,
    record: {
      id,
      file_path: filePath,
      title,
      status: statusRaw as DecisionStatus,
      created,
      status_changed: statusChanged,
      area,
      paths: normalizeStringArray(data["paths"]),
      origin_branch: originBranch,
      origin_head: originHead,
      supersedes: normalizeStringArray(data["supersedes"]),
      why,
      rejected,
      body: body.trim(),
    },
  };
}

/**
 * Update `status` and `status_changed` in-place via atomicWriteFile,
 * preserving unknown frontmatter keys and keeping the markdown body byte-for-byte unchanged.
 */
export function updateDecisionStatus(
  filePath: string,
  newStatus: DecisionStatus,
  dateStr = formatDecisionDates().iso,
): DecisionRecord {
  const raw = readFileSync(filePath, "utf8");
  const parsed = parseDecisionMarkdown(filePath, raw);
  const doc = parseDocument(parsed.frontmatterRaw);
  doc.set("status", newStatus);
  doc.set("status_changed", dateStr);
  const nextYaml = doc.toString().trimEnd();
  const nextContent = `---\n${nextYaml}\n---${parsed.body}`;
  atomicWriteFile(filePath, nextContent);
  return {
    ...parsed.record,
    status: newStatus,
    status_changed: dateStr,
    superseded_by: [],
  };
}

/** Render a new decision markdown file. */
export function renderDecisionMarkdown(input: {
  id: string;
  title: string;
  status: DecisionStatus;
  created: string;
  statusChanged: string;
  area: string | null;
  paths: string[];
  originBranch: string | null;
  originHead: string | null;
  supersedes: string[];
  why: string;
  rejected: string | null;
}): string {
  const doc = new Document({});
  doc.set("id", input.id);
  doc.set("title", input.title);
  doc.set("status", input.status);
  doc.set("created", input.created);
  doc.set("status_changed", input.statusChanged);
  if (input.area) doc.set("area", input.area);
  if (input.paths.length > 0) doc.set("paths", input.paths);
  if (input.originBranch) doc.set("origin_branch", input.originBranch);
  if (input.originHead) doc.set("origin_head", input.originHead);
  if (input.supersedes.length > 0) doc.set("supersedes", input.supersedes);

  const sections = [`## Why\n${input.why.trim()}`];
  if (input.rejected && input.rejected.trim().length > 0) {
    sections.push(`## Rejected Alternatives\n${input.rejected.trim()}`);
  }
  return `---\n${doc.toString().trimEnd()}\n---\n${sections.join("\n\n")}\n`;
}

/** Load all decision records from `<stateDir>/decisions/` and compute `superseded_by` at read time. */
export function loadProjectDecisions(stateDir: string): LoadedDecisions {
  const dir = join(stateDir, "decisions");
  if (!existsSync(dir)) {
    return { records: [], active: [], parseErrors: [], syncConflicts: [], ignoredFiles: [] };
  }

  const entries = readdirSync(dir).sort();
  const parseErrors: Array<{ file: string; message: string }> = [];
  const syncConflicts: string[] = [];
  const ignoredFiles: string[] = [];
  const rawRecords: Array<Omit<DecisionRecord, "superseded_by">> = [];

  for (const name of entries) {
    if (name.startsWith(".tmp.")) continue;
    const fullPath = join(dir, name);
    if (name.includes(".sync-conflict")) {
      syncConflicts.push(fullPath);
      continue;
    }
    if (!DECISION_FILENAME_RE.test(name)) {
      if (name.endsWith(".md")) {
        ignoredFiles.push(fullPath);
      }
      continue;
    }
    try {
      const raw = readFileSync(fullPath, "utf8");
      rawRecords.push(parseDecisionMarkdown(fullPath, raw).record);
    } catch (err) {
      parseErrors.push({
        file: fullPath,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const supersededMap = new Map<string, string[]>();
  for (const rec of rawRecords) {
    if (rec.status !== "accepted") continue;
    for (const target of rec.supersedes) {
      const list = supersededMap.get(target) ?? [];
      list.push(rec.id);
      supersededMap.set(target, list);
    }
  }

  const records: DecisionRecord[] = rawRecords
    .map((rec) => ({
      ...rec,
      superseded_by: supersededMap.get(rec.id) ?? [],
    }))
    .sort((a, b) => (b.created ?? "").localeCompare(a.created ?? "") || b.id.localeCompare(a.id));

  const active = records.filter(
    (rec) => rec.status !== "rejected" && rec.superseded_by.length === 0,
  );

  return { records, active, parseErrors, syncConflicts, ignoredFiles };
}

/**
 * Resolve a decision by exact ID, full ID prefix, or unique prefix of the 6-char base32 token.
 */
export function resolveDecisionId(records: DecisionRecord[], query: string): DecisionRecord {
  const q = query.trim();
  if (!q) {
    throw new Error("Decision ID cannot be empty");
  }

  const exact = records.find((r) => r.id === q);
  if (exact) return exact;

  const matches = records.filter((r) => {
    if (r.id.startsWith(q)) return true;
    const token = r.id.split("-")[1] ?? "";
    return token.startsWith(q);
  });

  if (matches.length === 0) {
    throw new Error(`Decision "${q}" not found`);
  }
  if (matches.length > 1) {
    const ids = matches.map((m) => m.id).slice(0, 5).join(", ");
    throw new Error(`Ambiguous decision ID "${q}" (matches: ${ids})`);
  }
  return matches[0]!;
}

function normalizeRelPath(p: string): string {
  return p.replace(/^\.\//, "").replaceAll("\\", "/");
}

function matchesAnyPathGlob(changedFiles: string[], globs: string[]): boolean {
  if (changedFiles.length === 0 || globs.length === 0) return false;
  for (const rawFile of changedFiles) {
    const file = normalizeRelPath(rawFile);
    for (const rawGlob of globs) {
      const glob = normalizeRelPath(rawGlob);
      if (matchesGlob(file, glob)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Select active decisions for `llmyard resume` using T1 (path-matched), T2 (recency),
 * and T4 (non-truncatable overflow area counts), plus `(unmerged: <branch>)` annotations.
 */
export function selectDecisionsForResume(input: {
  active: DecisionRecord[];
  changedFiles: string[];
  currentBranch: string | null;
  localBranches: Set<string>;
  mergedBranches: Set<string>;
  brief: boolean;
  unrecordedHandoffCount?: number;
}): DecisionResumeSummary {
  const { active, changedFiles, currentBranch, localBranches, mergedBranches, brief } = input;
  const unrecordedCount = input.unrecordedHandoffCount ?? 0;
  const nudgeLines = unrecordedCount > 0 ? 1 : 0;
  const maxBodyLines = Math.max(0, (brief ? 7 : 19) - nudgeLines); // +1 header line = 8 (--brief) or 20 (default)
  const maxT1 = brief ? 3 : 8;

  const t1: DecisionRecord[] = [];
  for (const rec of active) {
    if (matchesAnyPathGlob(changedFiles, rec.paths)) {
      t1.push(rec);
    }
  }

  const willOverflow = active.length > maxBodyLines;
  const itemBudget = willOverflow ? Math.max(0, maxBodyLines - 1) : active.length;

  const selected: Array<{ record: DecisionRecord; tier: "T1" | "T2" }> = [];
  const selectedIds = new Set<string>();

  for (const rec of t1.slice(0, Math.min(maxT1, itemBudget))) {
    selected.push({ record: rec, tier: "T1" });
    selectedIds.add(rec.id);
  }

  for (const rec of active) {
    if (selected.length >= itemBudget) break;
    if (selectedIds.has(rec.id)) continue;
    selected.push({ record: rec, tier: "T2" });
    selectedIds.add(rec.id);
  }

  const areaCounts = new Map<string, number>();
  for (const rec of active) {
    if (selectedIds.has(rec.id)) continue;
    const area = rec.area ?? "general";
    areaCounts.set(area, (areaCounts.get(area) ?? 0) + 1);
  }

  const overflow_areas = [...areaCounts.entries()]
    .map(([area, count]) => ({ area, count }))
    .sort((a, b) => b.count - a.count || a.area.localeCompare(b.area));

  const items: DecisionResumeItem[] = selected.map(({ record, tier }) => {
    const origin = record.origin_branch;
    const isUnmerged =
      origin !== null &&
      origin !== currentBranch &&
      localBranches.has(origin) &&
      !mergedBranches.has(origin);
    return {
      id: record.id,
      title: record.title,
      status: record.status,
      area: record.area,
      tier,
      unmerged_branch: isUnmerged ? origin : null,
    };
  });

  return {
    total_active: active.length,
    items,
    overflow_areas,
    unrecorded_handoff_count: input.unrecordedHandoffCount ?? 0,
    hidden_count: 0,
    hidden_reason: null,
  };
}

/** Count `- D: <title>` lines in branch handoff that are not yet recorded as active decisions. */
export function countUnrecordedHandoffDecisions(
  handoffContent: string | null,
  active: DecisionRecord[],
): number {
  if (!handoffContent) return 0;
  const knownTitles = new Set(active.map((r) => r.title.trim().toLowerCase()));
  let count = 0;
  for (const line of handoffContent.split(/\r?\n/)) {
    const match = line.match(/^\s*-\s+D:\s+(.+)$/);
    if (!match) continue;
    const title = match[1]!.trim().toLowerCase();
    if (title.length > 0 && !knownTitles.has(title)) {
      count += 1;
    }
  }
  return count;
}

/** Format a single decision resume line for rendering and per-record Gitleaks scanning. */
export function formatDecisionResumeLine(item: DecisionResumeItem): string {
  const shortId = item.id.split("-")[1] ?? item.id;
  const safeTitle = item.title.replace(/\s+/g, " ").trim();
  const areaTag = item.area ? ` (${item.area.replace(/\s+/g, " ").trim()})` : "";
  const statusTag = item.status === "proposed" ? " [proposed]" : "";
  const unmergedTag = item.unmerged_branch ? ` (unmerged: ${item.unmerged_branch})` : "";
  return `- [${shortId}]${areaTag} ${safeTitle}${statusTag}${unmergedTag}`;
}

function levenshtein(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (__, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
    }
  }
  return dp[a.length]![b.length]!;
}

/** Audit project decisions for integrity issues (used by `llmyard doctor`). */
export function auditDecisionsForDoctor(
  projectId: string,
  stateDir: string,
  repoPath: string,
): DoctorFinding[] {
  const findings: DoctorFinding[] = [];
  const { records, parseErrors, syncConflicts, ignoredFiles } = loadProjectDecisions(stateDir);

  for (const err of parseErrors) {
    findings.push({
      code: "invalid_decision_frontmatter",
      severity: "error",
      message: `Project "${projectId}" invalid decision ${basename(err.file)}: ${err.message}`,
      target: err.file,
    });
  }

  for (const conflict of syncConflicts) {
    findings.push({
      code: "decision_sync_conflict",
      severity: "warning",
      message: `Project "${projectId}" sync conflict file in decisions/: ${basename(conflict)}`,
      target: conflict,
      fix: `inspect and remove ${conflict}`,
    });
  }

  for (const ignored of ignoredFiles) {
    findings.push({
      code: "decision_invalid_filename",
      severity: "warning",
      message: `Project "${projectId}" ignored non-conforming decision filename: ${basename(ignored)}`,
      target: ignored,
    });
  }

  const byId = new Map<string, DecisionRecord>();
  const duplicateIds = new Set<string>();
  for (const rec of records) {
    const fileMatch = basename(rec.file_path).match(DECISION_FILENAME_RE);
    if (fileMatch) {
      const expectedPrefix = `${fileMatch[1]}-${fileMatch[2]}`;
      if (rec.id !== expectedPrefix) {
        findings.push({
          code: "decision_id_filename_mismatch",
          severity: "error",
          message: `Project "${projectId}" decision ${basename(rec.file_path)} frontmatter id "${rec.id}" does not match filename prefix "${expectedPrefix}"`,
          target: rec.file_path,
        });
      }
    }
    if (byId.has(rec.id)) {
      if (!duplicateIds.has(rec.id)) {
        duplicateIds.add(rec.id);
        findings.push({
          code: "duplicate_decision_id",
          severity: "error",
          message: `Project "${projectId}" duplicate decision id "${rec.id}"`,
          target: rec.file_path,
        });
      }
    } else {
      byId.set(rec.id, rec);
    }
  }
  const successors = new Map<string, string[]>();

  for (const rec of records) {
    for (const target of rec.supersedes) {
      if (!byId.has(target)) {
        findings.push({
          code: "missing_supersedes_target",
          severity: "warning",
          message: `Project "${projectId}" decision "${rec.id}" supersedes missing target "${target}"`,
          target: rec.file_path,
        });
      } else if (rec.status !== "rejected") {
        const list = successors.get(target) ?? [];
        list.push(rec.id);
        successors.set(target, list);
      }
    }
  }

  for (const [target, sucs] of successors.entries()) {
    if (sucs.length > 1) {
      findings.push({
        code: "supersede_fork",
        severity: "warning",
        message: `Project "${projectId}" decision "${target}" has ${sucs.length} active successors (${sucs.join(", ")})`,
        target: byId.get(target)?.file_path,
      });
    }
  }

  // Detect supersede cycles via DFS.
  const visitState = new Map<string, "visiting" | "visited">();
  const reportedCycles = new Set<string>();
  const dfs = (id: string, stack: string[]): void => {
    visitState.set(id, "visiting");
    const rec = byId.get(id);
    if (rec) {
      for (const next of rec.supersedes) {
        if (!byId.has(next)) continue;
        const st = visitState.get(next);
        if (st === "visiting") {
          const cycleKey = [...stack, next].sort().join(",");
          if (!reportedCycles.has(cycleKey)) {
            reportedCycles.add(cycleKey);
            findings.push({
              code: "supersede_cycle",
              severity: "error",
              message: `Project "${projectId}" supersede cycle involving "${id}" -> "${next}"`,
              target: rec.file_path,
            });
          }
        } else if (!st) {
          dfs(next, [...stack, next]);
        }
      }
    }
    visitState.set(id, "visited");
  };
  for (const rec of records) {
    if (!visitState.has(rec.id)) dfs(rec.id, [rec.id]);
  }

  // Warn on single-use areas when >= 4 active decisions exist, and near-duplicate areas.
  const areaCounts = new Map<string, number>();
  for (const rec of records) {
    if (rec.status === "rejected" || rec.superseded_by.length > 0) continue;
    if (rec.area) areaCounts.set(rec.area, (areaCounts.get(rec.area) ?? 0) + 1);
  }
  const areas = [...areaCounts.keys()].sort();
  if (records.length >= 4) {
    for (const area of areas) {
      if (areaCounts.get(area) === 1) {
        findings.push({
          code: "single_use_area",
          severity: "warning",
          message: `Project "${projectId}" has single-use decision area "${area}"`,
          target: join(stateDir, "decisions"),
        });
      }
    }
  }
  for (let i = 0; i < areas.length; i++) {
    for (let j = i + 1; j < areas.length; j++) {
      const a = areas[i]!;
      const b = areas[j]!;
      if (levenshtein(a.toLowerCase(), b.toLowerCase()) <= 2 && Math.min(a.length, b.length) >= 4) {
        findings.push({
          code: "near_duplicate_area",
          severity: "warning",
          message: `Project "${projectId}" has near-duplicate decision areas "${a}" and "${b}"`,
          target: join(stateDir, "decisions"),
        });
      }
    }
  }

  // Warn on unresolved proposed decisions whose origin_branch was deleted locally.
  const localBranches = listLocalBranches(repoPath);
  if (localBranches) {
    const branchSet = new Set(localBranches);
    for (const rec of records) {
      if (
        rec.status === "proposed" &&
        rec.superseded_by.length === 0 &&
        rec.origin_branch &&
        !branchSet.has(rec.origin_branch)
      ) {
        findings.push({
          code: "decision_deleted_origin_branch",
          severity: "warning",
          message: `Project "${projectId}" proposed decision "${rec.id}" came from deleted branch "${rec.origin_branch}"`,
          target: rec.file_path,
          fix: `llmyard decide --status accepted ${rec.id} (or: llmyard decide --drop ${rec.id})`,
        });
      }
    }
  }

  return findings;
}
