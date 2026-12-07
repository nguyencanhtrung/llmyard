import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Document, parseDocument } from "yaml";
import { atomicWriteFile, canonicalPath, expandHome } from "./fs-utils.js";
import {
  CLUSTER_KEYS,
  DEFAULT_PROVIDERS,
  PROJECT_KEYS,
  PROVIDER_ENTRYPOINTS,
  YARD_KEYS,
  type DoctorFinding,
  type ProjectConfig,
  type ResolveResult,
  type YardConfig,
} from "./types.js";

export interface LoadedYard {
  doc: Document;
  config: YardConfig;
  findings: DoctorFinding[];
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  context: string,
  findings: DoctorFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      findings.push({
        code: "unknown_key",
        severity: "error",
        message: `Unknown key "${key}" in ${context}`,
        target: context,
      });
    }
  }
}

function asStringArray(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  return val.filter((v): v is string => typeof v === "string");
}

/** Load and validate yard.yaml while preserving comments via Document API. */
export function loadYard(yardDir: string): LoadedYard {
  const yardFile = join(yardDir, "yard.yaml");
  if (!existsSync(yardFile)) {
    throw new Error(`yard.yaml not found in ${yardDir}. Run "llmyard init" first.`);
  }

  const rawText = readFileSync(yardFile, "utf8");
  const doc = parseDocument(rawText);
  const findings: DoctorFinding[] = [];

  for (const err of doc.errors) {
    findings.push({
      code: "yaml_syntax",
      severity: "error",
      message: err.message,
      target: yardFile,
    });
  }

  const raw = doc.toJS() as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid yard.yaml in ${yardDir}: root must be a YAML mapping.`);
  }

  const root = raw as Record<string, unknown>;
  checkUnknownKeys(root, YARD_KEYS, "yard.yaml", findings);

  if (root["version"] !== 1) {
    findings.push({
      code: "invalid_version",
      severity: "error",
      message: `yard.yaml version must be 1 (got ${String(root["version"])})`,
      target: yardFile,
    });
  }

  const providers = asStringArray(root["providers"]);
  if (root["providers"] !== undefined && !providers) {
    findings.push({
      code: "invalid_providers",
      severity: "error",
      message: "yard.yaml providers must be a list of strings",
      target: yardFile,
    });
  }

  const clustersObj =
    root["clusters"] && typeof root["clusters"] === "object" && !Array.isArray(root["clusters"])
      ? (root["clusters"] as Record<string, unknown>)
      : undefined;

  if (root["clusters"] !== undefined && !clustersObj) {
    findings.push({
      code: "invalid_clusters",
      severity: "error",
      message: "yard.yaml clusters must be a mapping",
      target: yardFile,
    });
  }

  if (clustersObj) {
    for (const [name, value] of Object.entries(clustersObj)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        findings.push({
          code: "invalid_cluster",
          severity: "error",
          message: `Cluster "${name}" must be a mapping`,
          target: `clusters.${name}`,
        });
        continue;
      }
      checkUnknownKeys(value as Record<string, unknown>, CLUSTER_KEYS, `clusters.${name}`, findings);
    }
  }

  const projectsRaw = Array.isArray(root["projects"]) ? root["projects"] : [];
  if (root["projects"] !== undefined && !Array.isArray(root["projects"])) {
    findings.push({
      code: "invalid_projects",
      severity: "error",
      message: "yard.yaml projects must be a list",
      target: yardFile,
    });
  }

  const projects: ProjectConfig[] = [];
  for (let i = 0; i < projectsRaw.length; i++) {
    const item = projectsRaw[i] as unknown;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      findings.push({
        code: "invalid_project",
        severity: "error",
        message: `Project entry at index ${i} must be a mapping`,
        target: `projects[${i}]`,
      });
      continue;
    }
    const p = item as Record<string, unknown>;
    const label = typeof p["id"] === "string" ? `projects[${p["id"]}]` : `projects[${i}]`;
    checkUnknownKeys(p, PROJECT_KEYS, label, findings);
    if (typeof p["id"] !== "string" || typeof p["path"] !== "string") {
      findings.push({
        code: "missing_project_fields",
        severity: "error",
        message: `Project entry ${label} requires string "id" and "path"`,
        target: label,
      });
      continue;
    }
    projects.push({
      id: p["id"],
      path: p["path"],
      cluster: typeof p["cluster"] === "string" ? p["cluster"] : undefined,
      rules: asStringArray(p["rules"]),
      wiki: typeof p["wiki"] === "string" ? p["wiki"] : undefined,
      email: typeof p["email"] === "string" ? p["email"] : undefined,
    });
  }

  const config: YardConfig = {
    version: typeof root["version"] === "number" ? root["version"] : 1,
    providers,
    email: typeof root["email"] === "string" ? root["email"] : undefined,
    clusters: clustersObj as YardConfig["clusters"],
    projects,
  };

  return { doc, config, findings };
}

/** Save yard.yaml atomically while preserving YAML comments. */
export function saveYard(yardDir: string, doc: Document): void {
  atomicWriteFile(join(yardDir, "yard.yaml"), doc.toString());
}

/** Resolve a Yard-relative or ~-prefixed path into a canonical absolute path. */
export function resolveYardRelative(yardDir: string, targetPath: string): string {
  const expanded = expandHome(targetPath);
  const abs = resolve(yardDir, expanded);
  return canonicalPath(abs);
}

/** Get unique entrypoint filenames for enabled providers. */
export function getEnabledEntrypoints(config: YardConfig): string[] {
  const enabled = config.providers ?? [...DEFAULT_PROVIDERS];
  const seen = new Set<string>();
  const entrypoints: string[] = [];
  for (const provider of enabled) {
    const file = PROVIDER_ENTRYPOINTS[provider];
    if (file && !seen.has(file)) {
      seen.add(file);
      entrypoints.push(file);
    }
  }
  return entrypoints;
}

/** Resolve effective rules, state_dir, wiki, and email for a project. */
export function resolveProjectConfig(
  yardDir: string,
  config: YardConfig,
  project: ProjectConfig,
  cwd: string,
): ResolveResult {
  const cluster = project.cluster ? config.clusters?.[project.cluster] : undefined;
  const ruleNames = ["base", ...(cluster?.rules ?? []), ...(project.rules ?? [])];
  const seen = new Set<string>();
  const ruleFiles: string[] = [];
  for (const name of ruleNames) {
    if (!seen.has(name)) {
      seen.add(name);
      ruleFiles.push(join(yardDir, "rules", `${name}.md`));
    }
  }

  const rawWiki = project.wiki ?? cluster?.wiki ?? null;
  const wiki = rawWiki ? resolveYardRelative(yardDir, rawWiki) : null;
  const email = project.email ?? cluster?.email ?? config.email ?? null;

  return {
    id: project.id,
    path: resolveYardRelative(yardDir, project.path),
    cwd: canonicalPath(cwd),
    cluster: project.cluster ?? null,
    rule_files: ruleFiles,
    state_dir: join(yardDir, "state", project.id),
    wiki,
    email,
  };
}
