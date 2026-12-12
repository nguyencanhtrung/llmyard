import { homedir } from "node:os";
import { sep } from "node:path";
import { styleText } from "node:util";
import type {
  ClusterConfig,
  ClusterDeleteResult,
  ClusterSetResult,
  DecideResult,
  DecisionsListResult,
  DoctorReport,
  ListReport,
  ProjectMutationResult,
  ProjectMvResult,
  PruneReport,
  ResolveResult,
  SyncReport,
  YardMutationResult,
} from "./types.js";
import { resolveYardRelative } from "./yard.js";

/** Shorten paths under $HOME to `~` for display. */
export function tildify(p: string): string {
  const home = homedir();
  if (!home || home === sep) return p;
  if (p === home) return "~";
  return p.startsWith(home + sep) ? "~" + p.slice(home.length) : p;
}

type Fmt = Parameters<typeof styleText>[0];
// styleText drops styles when stdout is not a TTY or NO_COLOR is set (FORCE_COLOR overrides).
const st = (fmt: Fmt, s: string): string => styleText(fmt, s);
const colorOn = (): boolean => st("bold", "x") !== "x";

// Palette (variant "tree"): each category has its own color; its elements reuse it.
const dim = (s: string) => st("dim", s);
const id = (s: string) => st(["bold", "green"], s);
const cluster = (s: string) => st("magenta", s);
const rule = (s: string) => st("yellow", s);
const branch = (s: string) => st("blue", s);
const ok = (s: string) => st("green", s);
const bad = (s: string) => st("red", s);
const none = (v: string | null | undefined, f: (s: string) => string = (s) => s) =>
  v ? f(v) : dim("-");

/** Path: cyan italic, clickable (OSC 8 file:// link) when color is on. */
function path(abs: string, label = tildify(abs)): string {
  const styled = st(["cyan", "italic"], label);
  return colorOn() ? `\x1b]8;;file://${encodeURI(abs)}\x1b\\${styled}\x1b]8;;\x1b\\` : styled;
}

function heading(glyph: string, color: Fmt, title: string, count?: number): string {
  return `${st(["bold", color].flat() as Fmt, `${glyph} ${title}`)}${count === undefined ? "" : " " + dim(`(${count})`)}`;
}

/** Tree children: `├─` / `└─` glyphs; continuation lines get `│`. */
function tree(items: string[][], indent = "  "): string[] {
  return items.flatMap((lines, i) => {
    const last = i === items.length - 1;
    return lines.map((l, j) => indent + dim(j > 0 ? (last ? "   " : "│  ") : last ? "└─ " : "├─ ") + l);
  });
}

const pad = (plain: string, width: number) => " ".repeat(Math.max(0, width - plain.length));

export function formatList(r: ListReport): string {
  const out = [`${heading("◆", "white", "Yard")}  ${path(r.yard)}`];
  out.push(
    ...tree([
      ...(r.email ? [[`${dim("email".padEnd(9))}  ${r.email}`]] : []),
      [`${dim("providers")}  ${r.providers.join(", ")}`],
    ]),
  );
  out.push(heading("▸", "yellow", "Rules", r.rules.length), ...tree(r.rules.map((x) => [rule(x)])));
  out.push(
    heading("▸", "magenta", "Clusters", r.clusters.length),
    ...tree(r.clusters.map((x) => [cluster(x), ...describeConfig(r.cluster_configs[x] ?? {}, "")])),
  );
  out.push(heading("▸", "green", "Projects", r.projects.length));
  const plain = r.projects.map((p) => p.id + (p.cluster ? ` @${p.cluster}` : ""));
  const w = Math.max(0, ...plain.map((s) => s.length)) + 2;
  out.push(
    ...tree(
      r.projects.map((p, i) => [
        id(p.id) + (p.cluster ? ` ${dim("@")}${cluster(p.cluster)}` : "") + pad(plain[i] ?? "", w) + path(p.path),
        ...projectOverrides(p, p.cluster ? r.cluster_configs[p.cluster] : undefined),
      ]),
    ),
  );
  return out.join("\n");
}

/**
 * Properties set on the project itself. Rules add to base + cluster rules (`+`);
 * email/wiki replace the cluster's value, flagged when they differ from it.
 */
function projectOverrides(p: ListReport["projects"][number], c: ClusterConfig | undefined): string[] {
  const over = (v: string, cv: string | undefined) =>
    p.cluster && cv !== undefined && cv !== v ? " " + dim(`(overrides ${p.cluster})`) : "";
  const out = [];
  if (p.rules?.length) out.push([`${dim("rules")}  ${dim("+")} ${p.rules.map(rule).join(dim(", "))}`]);
  if (p.email) out.push([`${dim("email")}  ${p.email}${over(p.email, c?.email)}`]);
  if (p.wiki) out.push([`${dim("wiki")}   ${path(p.wiki)}${over(p.wiki, c?.wiki)}`]);
  return tree(out, "");
}

export function formatDoctor(r: DoctorReport): string {
  const out = [
    `${r.ok ? st(["bold", "green"], "✓ Yard OK") : st(["bold", "red"], "✗ Yard has issues")}  ${path(r.yard)}`,
    `${heading("▸", "cyan", "Tools")}  ${Object.entries(r.tools)
      .map(([name, has]) => `${name} ${has ? ok("✓") : bad("✗")}`)
      .join("  ")}`,
  ];
  if (r.findings.length === 0) {
    out.push(`${heading("▸", "cyan", "Findings", 0)}  ${dim("none")}`);
  } else {
    const w = Math.max(...r.findings.map((f) => f.code.length)) + 2;
    out.push(
      heading("▸", "cyan", "Findings", r.findings.length),
      ...tree(
        r.findings.map((f) => [
          `${f.severity === "error" ? bad("error  ") : st("yellow", "warning")}  ${dim(f.code)}${pad(f.code, w)}${f.message}`,
          ...(f.target ? [`${" ".repeat(9)}${path(f.target)}`] : []),
          ...(f.fix ? [`${" ".repeat(9)}${dim(`fix: ${f.fix}`)}`] : []),
        ]),
      ),
    );
  }
  return out.join("\n");
}

export function formatResolve(r: ResolveResult): string {
  const field = (k: string) => dim(k.padEnd(8));
  const missing = new Set(r.missing_rule_files);
  const rules = r.rule_files.length
    ? r.rule_files.map((f) => path(f) + (missing.has(f) ? " " + bad("(missing)") : ""))
    : [dim("-")];
  return [
    `${id(r.id)}${r.branch ? ` ${dim("on")} ${branch(r.branch)}` : ""}`,
    ...tree([
      [`${field("path")} ${path(r.path)}`],
      [`${field("cluster")} ${none(r.cluster, cluster)}`],
      [`${field("email")} ${none(r.email)}`],
      [`${field("wiki")} ${r.wiki ? path(r.wiki) : dim("-")}`],
      [`${field("rules")} ${rules[0]}`, ...rules.slice(1).map((x) => `${" ".repeat(8)} ${x}`)],
      [`${field("state")} ${path(r.state_dir)}`],
      [`${field("handoff")} ${r.handoff ? path(r.handoff) : dim("-")}`],
      [`${field("owner")} ${r.owner_file ? path(r.owner_file) : dim("-")}`],
    ]),
  ].join("\n");
}

export function formatPrune(r: PruneReport): string {
  const age = r.older_than_days !== null ? `, older than ${r.older_than_days}d` : "";
  const scanned = `${heading("▸", "yellow", "Prune")}  ${r.scanned} handoff${r.scanned === 1 ? "" : "s"} scanned${age}`;
  const orphans = r.candidates.filter((c) => c.orphaned);
  if (orphans.length === 0) return `${scanned}, ${ok("nothing to prune")}`;
  const head = r.applied
    ? `${scanned}, ${st("yellow", `${r.orphaned} orphaned`)}, ${r.deleted} deleted`
    : `${scanned}, ${st("yellow", `${r.orphaned} orphaned`)} ${dim("(dry-run)")}`;
  const idW = Math.max(...orphans.map((c) => c.project_id.length)) + 2;
  const fileW = Math.max(...orphans.map((c) => c.branch_key.length + 3)) + 2;
  const out = [
    head,
    ...tree(
      orphans.map((c) => [
        id(c.project_id) + pad(c.project_id, idW) + path(c.file, c.branch_key + ".md") +
          pad(c.branch_key + ".md", fileW) + dim(`${c.age_days}d`) +
          (r.applied ? "  " + (c.deleted ? bad("deleted") : dim("skipped")) : ""),
      ]),
    ),
  ];
  if (!r.applied) out.push(`${dim("→ run with")} ${st("bold", "--apply")} ${dim("to delete")}`);
  return out.join("\n");
}

const done = (s: string) => `${ok("✓")} ${s}`;

/** Cluster properties as tree lines; `indent` is the prefix before the tree glyphs. */
function describeConfig(c: ClusterConfig, indent = "  ", yardDir?: string): string[] {
  const out = [];
  if (c.rules) out.push([`${dim("rules")}  ${c.rules.length ? c.rules.map(rule).join(dim(", ")) : dim("(none)")}`]);
  if (c.email) out.push([`${dim("email")}  ${c.email}`]);
  if (c.wiki) out.push([`${dim("wiki")}   ${path(yardDir ? resolveYardRelative(yardDir, c.wiki) : c.wiki)}`]);
  return out.length ? tree(out, indent) : [indent + dim("└─ (no properties)")];
}

export function formatClusterSet(r: ClusterSetResult): string {
  return [done(`Cluster ${cluster(r.cluster)} ${r.action}`), ...describeConfig(r.config, "  ", r.yard)].join("\n");
}

export function formatClusterDelete(r: ClusterDeleteResult): string {
  return r.deleted ? done(`Cluster ${cluster(r.cluster)} deleted`) : `Cluster ${cluster(r.cluster)} not found, nothing deleted`;
}

export function formatProjectMutation(r: ProjectMutationResult): string {
  const rows: string[][] = [];
  if (r.cluster) rows.push([`${dim("cluster")}  ${cluster(r.cluster)}`]);
  if (r.config.rules) rows.push([`${dim("rules")}    ${r.config.rules.length ? r.config.rules.map(rule).join(dim(", ")) : dim("(none)")}`]);
  if (r.config.email) rows.push([`${dim("email")}    ${r.config.email}`]);
  if (r.config.wiki) rows.push([`${dim("wiki")}     ${path(resolveYardRelative(r.yard, r.config.wiki))}`]);
  const body = rows.length ? tree(rows, "  ") : ["  " + dim("└─ (no properties)")];
  return [done(`Project ${id(r.id)} ${r.action}`), ...body].join("\n");
}

export function formatYardMutation(r: YardMutationResult): string {
  const out = [
    done(`Yard ${r.action}`),
    ...tree([
      [`${dim("email")}      ${none(r.email)}`],
      [`${dim("providers")}  ${r.providers.join(", ")}`],
    ]),
  ];
  if (r.providers_changed) {
    out.push(`${dim("→ run")} ${st("bold", "llmyard sync")} ${dim("to update managed blocks across attached repos")}`);
  }
  return out.join("\n");
}

export function formatProjectMv(r: ProjectMvResult): string {
  const label = r.old_id === r.id ? id(r.id) : `${id(r.old_id)} ${dim("→")} ${id(r.id)}`;
  return [
    done(`Project ${label} ${r.action}`),
    ...tree([
      [`${dim("path")}   ${path(r.path)}`],
      [`${dim("state")}  ${path(r.state_dir)}${r.state_moved ? ` ${dim("(moved)")}` : ""}`],
    ]),
  ].join("\n");
}

const DRY_EP_LABELS: Record<string, string> = {
  created: "would create",
  updated: "would update",
  edited: "would edit",
  deleted: "would delete",
  unchanged: "unchanged",
};

export function formatSync(r: SyncReport): string {
  const dry = r.dry_run;
  const syncedCount = r.projects.filter((p) => p.status === "synced").length;
  const errCount = r.projects.filter((p) => p.status === "error").length;
  const header = !r.ok
    ? `${bad("✗")} ${dry ? "Sync preview" : "Sync"} completed with ${errCount} error${errCount === 1 ? "" : "s"}`
    : dry
      ? `${heading("▸", "cyan", "Sync", r.projects.length)} ${dim(`(${syncedCount} would change, dry-run)`)}`
      : done(`Synced ${r.projects.length} project${r.projects.length === 1 ? "" : "s"} ${dim(`(${syncedCount} updated)`)}`);

  if (r.projects.length === 0) return header;

  const items = r.projects.map((p) => {
    const statusBadge =
      p.status === "error"
        ? bad("error")
        : p.status === "synced"
          ? ok(dry ? "would sync" : "synced")
          : dim("unchanged");
    if (p.status === "error") {
      return [`${id(p.id)}  ${statusBadge}  ${bad(p.error ?? "unknown error")}`];
    }
    const eps = Object.entries(p.entrypoints)
      .map(([file, stLabel]) => `${file} ${dim(`(${dry ? (DRY_EP_LABELS[stLabel] ?? stLabel) : stLabel})`)}`)
      .join(dim(", "));
    const lines = [`${id(p.id)}  ${statusBadge}  ${path(p.path)}`];
    if (eps) lines.push(`${dim("entrypoints")}  ${eps}`);
    if (p.git_email !== "skipped") {
      const emailLabel =
        p.git_email === "updated"
          ? dry
            ? `would set ${p.resolved_email}`
            : `updated → ${p.resolved_email}`
          : dim(`unchanged (${p.resolved_email})`);
      lines.push(`${dim("git email")}    ${emailLabel}`);
    }
    for (const wt of p.worktrees ?? []) {
      if (wt.status === "error") {
        lines.push(`${dim("worktree")}     ${path(wt.path)}  ${bad("error")}  ${bad(wt.error ?? "unknown error")}`);
      } else {
        const wtEps = Object.entries(wt.entrypoints)
          .map(([file, stLabel]) => `${file} ${dim(`(${dry ? (DRY_EP_LABELS[stLabel] ?? stLabel) : stLabel})`)}`)
          .join(dim(", "));
        lines.push(`${dim("worktree")}     ${path(wt.path)}  ${wtEps}`);
      }
    }
    return lines;
  });

  return [header, ...tree(items)].join("\n");
}

export function formatAttach(r: ResolveResult & { entrypoints: Record<string, string> }): string {
  const eps = Object.entries(r.entrypoints).map(([file, status]) => `${file} ${dim(`(${status})`)}`);
  return [
    done(`Attached ${id(r.id)} ${dim("→")} ${path(r.path)}${r.cluster ? ` ${dim("@")}${cluster(r.cluster)}` : ""}`),
    ...tree([[`${dim("entrypoints")}  ${eps.length ? eps.join(dim(", ")) : dim("(none)")}`]]),
  ].join("\n");
}

export function formatDetach(r: {
  id: string;
  dry_run?: boolean;
  removed_blocks: string[];
  deleted_files?: string[];
  worktrees_removed_blocks?: Array<{ path: string; removed: string[] }>;
  state_preserved: string | null;
  state_archived?: string | null;
}): string {
  const deleted = new Set(r.deleted_files ?? []);
  const dry = Boolean(r.dry_run);
  const files = r.removed_blocks.map(
    (f) => `${dim(deleted.has(f) ? (dry ? "would delete" : "deleted") : dry ? "would edit" : "edited")}  ${f}`,
  );
  const wtLines = (r.worktrees_removed_blocks ?? []).map(
    (w) => `${dim(dry ? "would clean worktree" : "cleaned worktree")}  ${path(w.path)} (${w.removed.join(", ")})`,
  );
  const stateLine =
    r.state_preserved !== null
      ? [`${dim("state kept")}  ${path(r.state_preserved)}`]
      : r.state_archived
        ? [`${dim(dry ? "would archive" : "state archived")}  ${path(r.state_archived)}`]
        : [`${dim(dry ? "would archive" : "state archived")}  ${dim("(no state dir)")}`];
  return [
    done(`${dry ? "Would detach" : "Detached"} ${id(r.id)}${dry ? " " + dim("(dry-run, nothing changed)") : ""}`),
    ...tree([
      ...files.map((x) => [x]),
      ...wtLines.map((x) => [x]),
      [`${dim("git email")}  left unchanged`],
      stateLine,
    ]),
  ].join("\n");
}

export function formatInit(r: { yard: string; created: string[] }): string {
  return r.created.length
    ? `${done(`Yard initialized at ${path(r.yard)}`)} ${dim(`(created ${r.created.length} entries)`)}`
    : `${done(`Yard already initialized at ${path(r.yard)}`)} ${dim("(nothing to create)")}`;
}

export function formatError(message: string): string {
  return `${styleText(["bold", "red"], "error:", { stream: process.stderr })} ${message}`;
}

export function formatDecide(r: DecideResult): string {
  const verb = r.action === "created" ? "Recorded" : "Updated";
  const area = r.area ? ` ${dim(`(${r.area})`)}` : "";
  const lines = [
    `${done(`${verb} ${id(r.id)}`)}${area} ${dim(`[${r.status}]`)} — ${r.title}`,
    `  ${path(r.file_path)}`,
  ];
  for (const w of r.warnings) {
    lines.push(`  ${styleText("yellow", "warning:")} ${w}`);
  }
  return lines.join("\n");
}

export function formatDecisions(r: DecisionsListResult, full = false): string {
  if (r.decisions.length === 0) {
    const scope = r.area_filter ? ` in area "${r.area_filter}"` : "";
    return `${dim(`No ${r.include_all ? "" : "active "}decisions for ${r.project_id}${scope}.`)}`;
  }
  const lines = [`${id(r.project_id)} ${dim(`(${r.decisions.length} decision${r.decisions.length === 1 ? "" : "s"})`)}`];
  for (const d of r.decisions) {
    const shortId = d.id.split("-")[1] ?? d.id;
    const area = d.area ? ` (${d.area})` : "";
    const sup = d.superseded_by.length > 0 ? ` [superseded by ${d.superseded_by.join(", ")}]` : "";
    lines.push(`- [${id(shortId)}]${area} ${d.title} ${dim(`[${d.status}]`)}${sup}`);
    if (full) {
      if (d.why) lines.push(`  why: ${d.why}`);
      if (d.rejected) lines.push(`  rejected: ${d.rejected}`);
      if (d.paths.length > 0) lines.push(`  paths: ${d.paths.join(", ")}`);
      if (d.origin_branch) lines.push(`  origin: ${d.origin_branch}${d.origin_head ? ` @ ${d.origin_head}` : ""}`);
    }
  }
  return lines.join("\n");
}
